import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../lib/store.mjs';
import { variants, fill } from '../lib/registry.mjs';
import { isNewer, pinned } from '../lib/updates.mjs';
import { probe } from '../lib/probe.mjs';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpm-'));
  process.env.CLAUDE_CONFIG_DIR = path.join(dir, 'claude');
  process.env.MCPM_HOME = path.join(dir, 'home');
  const a = path.join(dir, 'a'), b = path.join(dir, 'b');
  for (const d of [process.env.CLAUDE_CONFIG_DIR, path.join(a, '.git'), path.join(a, 'sub'), b]) fs.mkdirSync(d, { recursive: true });
  const cfg = {
    numStartups: 7,
    mcpServers: { one: { type: 'stdio', command: 'one', args: [], env: { KEY: 'geheim' } }, two: { type: 'http', url: 'https://x.test/mcp', headers: { Authorization: 'geheim' } } },
    projects: { [a]: { lastCost: 1 }, [b]: { mcpServers: { local: { type: 'stdio', command: 'l' } }, disabledMcpServers: ['one', 'claude.ai Kahoot!'] } },
  };
  const file = path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json');
  fs.writeFileSync(file, JSON.stringify(cfg));
  return { a, b, cfg, read: () => JSON.parse(fs.readFileSync(file, 'utf8')), file };
}
const row = (s, n) => s.servers.find((x) => x.name === n);

test('migrieren, projektweise schalten, Ursprungszustand', () => {
  const { a, b, cfg, read, file } = setup();
  assert.deepEqual(store.migrate(), ['one', 'two']);
  assert.deepEqual(read().mcpServers, {});
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(row(store.getState(b), 'local').on, true);

  store.setInProject(path.join(a, 'sub'), ['one'], true); // Unterordner -> Git-Wurzel
  assert.deepEqual(read().projects[a].mcpServers.one, cfg.mcpServers.one);
  assert.equal(row(store.getState(b), 'one').on, false);
  store.setInProject(b, ['one'], true); // alte Sperre wird aufgehoben
  assert.deepEqual(read().projects[b].disabledMcpServers, ['claude.ai Kahoot!']);
  store.setInProject(a, ['one'], false);
  assert.equal(row(store.getState(a), 'one').on, false);

  const now = read(); now.numStartups = 99; fs.writeFileSync(file, JSON.stringify(now));
  store.restore('original');
  const r = read();
  assert.deepEqual(r.mcpServers, cfg.mcpServers);
  assert.deepEqual(r.projects[b], cfg.projects[b]);
  assert.deepEqual(r.projects[a].mcpServers, {});
  assert.equal(r.numStartups, 99, 'fremde Einstellungen bleiben');
  assert.equal(fs.existsSync(`${file}.lock`), false);
});

test('immer aktiv mit Ausnahme in einem Projekt', () => {
  const { a, b, read } = setup();
  store.setInProject(a, ['two'], false);
  assert.deepEqual(read().projects[a].disabledMcpServers, ['two']);
  assert.equal(row(store.getState(a), 'two').on, false);
  assert.equal(row(store.getState(b), 'two').on, true);
  store.setInProject(a, ['two'], true);
  assert.equal(row(store.getState(a), 'two').on, true);
});

test('abweichender Projekteintrag überlebt Aus/An', () => {
  const { a, b, read } = setup();
  store.setInProject(a, ['local'], true);
  const c = read(); c.projects[a].mcpServers.local.command = 'anders';
  fs.writeFileSync(store.paths().claude, JSON.stringify(c));
  store.setInProject(a, ['local'], false);
  store.setInProject(a, ['local'], true);
  assert.equal(read().projects[a].mcpServers.local.command, 'anders');
  assert.equal(read().projects[b].mcpServers.local.command, 'l');
});

test('Zugangsdaten verlassen den Kern nicht und bleiben beim Bearbeiten erhalten', () => {
  const { a, read } = setup();
  const s = store.getState(a);
  assert.ok(!JSON.stringify(s).includes('geheim'));
  store.updateServer('one', { config: { ...row(s, 'one').config, args: ['x'] }, group: 'Test' });
  assert.equal(read().mcpServers.one.env.KEY, 'geheim');
  assert.deepEqual(read().mcpServers.one.args, ['x']);
});

test('kaputte Claude-Konfiguration wird nicht überschrieben', () => {
  const { a, file } = setup();
  fs.writeFileSync(file, '{kaputt');
  assert.throws(() => store.setInProject(a, ['one'], true), store.UserError);
  assert.equal(fs.readFileSync(file, 'utf8'), '{kaputt');
});

test('Entfernen löscht überall', () => {
  const { b, read } = setup();
  store.removeServer('one');
  assert.equal(read().mcpServers.one, undefined);
  assert.deepEqual(read().projects[b].disabledMcpServers, ['claude.ai Kahoot!']);
});

test('Verzeichniseinträge werden zu Konfigurationen', () => {
  const [remote, npm, oci] = variants({
    remotes: [{ type: 'streamable-http', url: 'https://x.test/mcp', headers: [{ name: 'Authorization', value: 'Bearer {TOKEN}', variables: { TOKEN: { isSecret: true } } }] }],
    packages: [
      { registryType: 'npm', identifier: '@x/y', version: '1.2.3', transport: { type: 'stdio' }, environmentVariables: [{ name: 'KEY', isRequired: true }] },
      { registryType: 'oci', identifier: 'ghcr.io/x/y:1', transport: { type: 'stdio' }, environmentVariables: [{ name: 'A' }, { name: 'B' }] },
    ],
  });
  assert.deepEqual(fill(remote), { type: 'http', url: 'https://x.test/mcp' });
  assert.equal(fill(remote, { TOKEN: 't' }).headers.Authorization, 'Bearer t');
  assert.throws(() => fill(npm), store.UserError);
  assert.deepEqual(fill(npm, { KEY: 'k' }), { type: 'stdio', command: 'npx', args: ['-y', '@x/y@1.2.3'], env: { KEY: 'k' } });
  assert.deepEqual(fill(oci, { B: '2' }).args, ['run', '-i', '--rm', '-e', 'B', 'ghcr.io/x/y:1']);
});

test('Probe zählt Tools', async () => {
  const code = `require('readline').createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l);if(!m.id)return;
    const result=m.method==='initialize'?{capabilities:{tools:{}},instructions:'x'.repeat(400)}:{tools:[{name:'a'},{name:'b'}]};
    console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result}))})`;
  const r = await probe('p', { command: process.execPath, args: ['-e', code] }, os.tmpdir());
  assert.equal(r.tools, 2);
  assert.ok(r.tokens >= 100);
  assert.equal((await probe('p', { command: 'gibt-es-nicht' }, os.tmpdir())).ok, false);
});

test('Versionen erkennen und vergleichen', () => {
  assert.equal(isNewer('1.10.0', '1.9.9'), true);
  assert.equal(isNewer('1.0', '1.0.0'), false);
  assert.equal(isNewer('2.0.0-beta.1', '1.0.0'), false);
  assert.equal(isNewer('1.2.0', '1.2.0-beta'), true);
  assert.equal(isNewer(undefined, '1.0.0'), false);
  assert.deepEqual(pinned({ command: 'npx', args: ['-y', '@x/y@1.2.3'] }), { kind: 'npm', arg: '@x/y@1.2.3', pkg: '@x/y', version: '1.2.3' });
  assert.equal(pinned({ command: 'npx', args: ['-y', '@x/y@latest'] }), null);
  assert.equal(pinned({ command: '/usr/bin/uvx', args: ['a-b@0.1'] }).pkg, 'a-b');
  assert.equal(pinned({ command: 'docker', args: ['run', '-p', '127.0.0.1:80:80', 'ghcr.io/x/y:2.4.2'] }).version, '2.4.2');
});

test('Update ändert die Version überall', () => {
  const { a, read } = setup();
  store.addServer('u', { command: 'npx', args: ['-y', 'p@1.0.0'] });
  store.setInProject(a, ['u'], true);
  store.setAlways(['u'], true);
  store.replaceArg('u', 'p@1.0.0', 'p@1.1.0', 'Update');
  assert.deepEqual(read().projects[a].mcpServers.u.args, ['-y', 'p@1.1.0']);
  assert.deepEqual(read().mcpServers.u.args, ['-y', 'p@1.1.0']);
  assert.deepEqual(store.getConfig('u').args, ['-y', 'p@1.1.0']);
});

test('Vorlage: nur neue Projekte, nur einmal', () => {
  const { a, read } = setup();
  const dir = path.join(path.dirname(a), 'cad');
  fs.mkdirSync(path.join(dir, 'alt'), { recursive: true });
  store.migrate();
  store.saveTemplate(dir, ['one', 'two']);
  assert.deepEqual(store.applyTemplates(), []);
  const neu = path.join(dir, 'neu');
  fs.mkdirSync(neu);
  assert.deepEqual(store.applyTemplates(), [neu]);
  assert.deepEqual(Object.keys(read().projects[neu].mcpServers), ['one', 'two']);
  assert.equal(read().projects[path.join(dir, 'alt')], undefined);
  store.setInProject(neu, ['one'], false);
  assert.deepEqual(store.applyTemplates(), []);
  assert.deepEqual(Object.keys(read().projects[neu].mcpServers), ['two']);
  store.saveTemplate(dir, ['one'], { existing: true });
  assert.ok(read().projects[path.join(dir, 'alt')].mcpServers.one);
  store.removeServer('one');
  assert.deepEqual(store.getState().templates[0].names, []);
});

test('Vorlage im Git-Repository wird abgelehnt', () => {
  const { a } = setup();
  assert.throws(() => store.saveTemplate(path.join(a, 'sub'), ['one']), /Git-Repository/);
  assert.throws(() => store.saveTemplate(a, ['one']), /Git-Repository/);
});

test('Vorlage mit allen Unterverzeichnissen', () => {
  const { a, read } = setup();
  const dir = path.join(path.dirname(a), 'cad');
  const mk = (...p) => { const d = path.join(dir, ...p); fs.mkdirSync(d, { recursive: true }); return d; };
  mk('alt', 'teil'); mk('repo', '.git'); mk('repo', 'src');
  store.migrate();
  store.saveTemplate(dir, ['one']);
  store.saveTemplate(dir, ['one'], { deep: true }); // nachträglich: Vorhandenes bleibt aus
  assert.deepEqual(store.applyTemplates(), []);
  const neu = [mk('alt', 'neu'), mk('gruppe'), mk('gruppe', 'x')];
  mk('repo', 'mehr'); mk('alt', 'node_modules', 'y'); mk('alt', 'venv-a', 'lib');
  assert.deepEqual(store.applyTemplates().sort(), neu.sort());

  const tief = mk('alt', 'neu', 'druck');
  assert.deepEqual(store.applyTemplates(), [tief]);

  assert.equal(store.saveTemplate(dir, ['two'], { deep: true, existing: true }).count, 7);
  assert.ok(read().projects[path.join(dir, 'alt', 'teil')].mcpServers.two);
  assert.equal(read().projects[path.join(dir, 'repo', 'src')], undefined);
});
