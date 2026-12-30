// Run with: npm test
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../lib/store.mjs';
import { variants, fill } from '../lib/registry.mjs';
import { isNewer, pinned } from '../lib/updates.mjs';
import { probe } from '../lib/probe.mjs';

import { WINDOWS, cmdLine, projectEntry, programOf, slashes, wrapNpx } from '../lib/platform.mjs';

// Keys of new projects are written with forward slashes on Windows too.
const join = (...p) => slashes(path.join(...p));

function setup() {
  const dir = slashes(fs.mkdtempSync(join(os.tmpdir(), 'fusebox-')));
  process.env.CLAUDE_CONFIG_DIR = join(dir, 'claude');
  process.env.FUSEBOX_HOME = join(dir, 'home');
  const a = join(dir, 'a'), b = join(dir, 'b');
  for (const d of [process.env.CLAUDE_CONFIG_DIR, join(a, '.git'), join(a, 'sub'), b]) fs.mkdirSync(d, { recursive: true });
  const cfg = {
    numStartups: 7,
    mcpServers: { one: { type: 'stdio', command: 'one', args: [], env: { KEY: 'secret' } }, two: { type: 'http', url: 'https://x.test/mcp', headers: { Authorization: 'secret' } } },
    projects: { [a]: { lastCost: 1 }, [b]: { mcpServers: { local: { type: 'stdio', command: 'l' } }, disabledMcpServers: ['one', 'claude.ai Kahoot!'] } },
  };
  const file = join(process.env.CLAUDE_CONFIG_DIR, '.claude.json');
  fs.writeFileSync(file, JSON.stringify(cfg));
  return { a, b, cfg, read: () => JSON.parse(fs.readFileSync(file, 'utf8')), file };
}
const row = (s, n) => s.servers.find((x) => x.name === n);

test('migrate, switch per project, restore the original state', () => {
  const { a, b, cfg, read, file } = setup();
  assert.deepEqual(store.migrate(), ['one', 'two']);
  assert.deepEqual(read().mcpServers, {});
  if (!WINDOWS) assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(row(store.getState(b), 'local').on, true);

  store.setInProject(join(a, 'sub'), ['one'], true); // subfolder -> Git root
  assert.deepEqual(read().projects[a].mcpServers.one, cfg.mcpServers.one);
  assert.equal(row(store.getState(b), 'one').on, false);
  store.setInProject(b, ['one'], true); // the old entry in the disabled list is lifted
  assert.deepEqual(read().projects[b].disabledMcpServers, ['claude.ai Kahoot!']);
  store.setInProject(a, ['one'], false);
  assert.equal(row(store.getState(a), 'one').on, false);

  const now = read(); now.numStartups = 99; fs.writeFileSync(file, JSON.stringify(now));
  store.restore('original');
  const r = read();
  assert.deepEqual(r.mcpServers, cfg.mcpServers);
  assert.deepEqual(r.projects[b], cfg.projects[b]);
  assert.deepEqual(r.projects[a].mcpServers, {});
  assert.equal(r.numStartups, 99, 'unrelated settings stay');
  assert.equal(fs.existsSync(`${file}.lock`), false);
});

test('always on with an exception in one project', () => {
  const { a, b, read } = setup();
  store.setInProject(a, ['two'], false);
  assert.deepEqual(read().projects[a].disabledMcpServers, ['two']);
  assert.equal(row(store.getState(a), 'two').on, false);
  assert.equal(row(store.getState(b), 'two').on, true);
  store.setInProject(a, ['two'], true);
  assert.equal(row(store.getState(a), 'two').on, true);
});

test('a differing project entry survives off/on', () => {
  const { a, b, read } = setup();
  store.setInProject(a, ['local'], true);
  const c = read(); c.projects[a].mcpServers.local.command = 'anders';
  fs.writeFileSync(store.paths().claude, JSON.stringify(c));
  store.setInProject(a, ['local'], false);
  store.setInProject(a, ['local'], true);
  assert.equal(read().projects[a].mcpServers.local.command, 'anders');
  assert.equal(read().projects[b].mcpServers.local.command, 'l');
});

test('credentials never leave the core and survive editing', () => {
  const { a, read } = setup();
  const s = store.getState(a);
  assert.ok(!JSON.stringify(s).includes('secret'));
  store.updateServer('one', { config: { ...row(s, 'one').config, args: ['x'] }, group: 'Test' });
  assert.equal(read().mcpServers.one.env.KEY, 'secret');
  assert.deepEqual(read().mcpServers.one.args, ['x']);
});

test('a broken Claude configuration is not overwritten', () => {
  const { a, file } = setup();
  fs.writeFileSync(file, '{broken');
  assert.throws(() => store.setInProject(a, ['one'], true), store.UserError);
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
});

test('removing deletes everywhere', () => {
  const { b, read } = setup();
  store.removeServer('one');
  assert.equal(read().mcpServers.one, undefined);
  assert.deepEqual(read().projects[b].disabledMcpServers, ['claude.ai Kahoot!']);
});

test('directory entries become configurations', () => {
  const item = {
    remotes: [{ type: 'streamable-http', url: 'https://x.test/mcp', headers: [{ name: 'Authorization', value: 'Bearer {TOKEN}', variables: { TOKEN: { isSecret: true } } }] }],
    packages: [
      { registryType: 'npm', identifier: '@x/y', version: '1.2.3', transport: { type: 'stdio' }, environmentVariables: [{ name: 'KEY', isRequired: true }] },
      { registryType: 'oci', identifier: 'ghcr.io/x/y:1', transport: { type: 'stdio' }, environmentVariables: [{ name: 'A' }, { name: 'B' }] },
    ],
  };
  const [remote, npm, oci] = variants(item, false);
  assert.deepEqual(fill(variants(item, true)[1], { KEY: 'k' }), { type: 'stdio', command: 'cmd', args: ['/c', 'npx', '-y', '@x/y@1.2.3'], env: { KEY: 'k' } });
  assert.deepEqual(fill(remote), { type: 'http', url: 'https://x.test/mcp' });
  assert.equal(fill(remote, { TOKEN: 't' }).headers.Authorization, 'Bearer t');
  assert.throws(() => fill(npm), store.UserError);
  assert.deepEqual(fill(npm, { KEY: 'k' }), { type: 'stdio', command: 'npx', args: ['-y', '@x/y@1.2.3'], env: { KEY: 'k' } });
  assert.deepEqual(fill(oci, { B: '2' }).args, ['run', '-i', '--rm', '-e', 'B', 'ghcr.io/x/y:1']);
});

test('categories come from title, description and topics', async () => {
  const { categorize, categoryIds } = await import('../lib/categories.mjs');
  assert.deepEqual(categorize({ title: 'FreeCAD', id: 'io.github.someone/freecad-mcp' }), ['cad']); // "io.github" is not a topic
  assert.deepEqual(categorize({ title: 'X', description: 'Control a browser with Playwright' }), ['browser']);
  assert.deepEqual(categorize({ title: 'X', topics: ['linux'] }), []);
  assert.deepEqual(categorize({ title: 'X', topics: ['linux', 'ssh'] }), ['system']);
  const { EXTRAS } = await import('../lib/extras.mjs');
  for (const e of EXTRAS) { assert.ok(categoryIds.includes(e.category)); variants({ remotes: [], packages: e.packages }); }
  const app = fs.readFileSync(join(import.meta.dirname, '../public/app.js'), 'utf8');
  for (const id of categoryIds) assert.match(app, new RegExp(`\\b${id}: tr\\(`));
  const [ssh] = variants({ remotes: [], packages: EXTRAS.find((e) => e.title === 'SSH').packages }, false);
  assert.deepEqual(fill(ssh, { host: 'h', username: 'u', privateKey: 'k' }).args, ['-y', '@fangjunjie/ssh-mcp-server@2.0.4', '--host', 'h', '--username', 'u', '--privateKey', 'k']);
});

test('a rejected page of the directory is worked around', async (t) => {
  setup();
  const { load, search } = await import('../lib/registry.mjs');
  const entry = (name) => ({ server: { name, description: 'Blender' } });
  t.mock.method(globalThis, 'fetch', async (u) => {
    const url = new URL(u);
    if (url.host === 'api.github.com') return new Response('{}', { status: 403 });
    const cursor = url.searchParams.get('cursor');
    if (cursor === 'bad') return new Response('Invalid cursor parameter', { status: 400 });
    if (cursor === 'good') return Response.json({ servers: [entry('a/two')], metadata: {} });
    return Response.json({ servers: [entry('a/one')], metadata: { nextCursor: url.searchParams.get('limit') === '100' ? 'bad' : 'good' } });
  });
  await load();
  const r = await search('', 0, 'cad');
  assert.ok(['a/one', 'a/two', 'neka-nat/freecad-mcp'].every((id) => r.items.some((i) => i.id === id)));
  assert.equal(r.complete, true);
});

test('probe counts tools', async () => {
  const code = `require('readline').createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l);if(!m.id)return;
    const result=m.method==='initialize'?{capabilities:{tools:{}},instructions:'x'.repeat(400)}:{tools:[{name:'a'},{name:'b'}]};
    console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result}))})`;
  const r = await probe('p', { command: process.execPath, args: ['-e', code] }, os.tmpdir());
  assert.equal(r.tools, 2);
  assert.ok(r.tokens >= 100);
  assert.equal((await probe('p', { command: 'does-not-exist' }, os.tmpdir())).ok, false);
});

test('detect and compare versions', () => {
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

test('an update changes the version everywhere', () => {
  const { a, read } = setup();
  store.addServer('u', { command: 'npx', args: ['-y', 'p@1.0.0'] });
  store.setInProject(a, ['u'], true);
  store.setAlways(['u'], true);
  store.replaceArg('u', 'p@1.0.0', 'p@1.1.0', 'Update');
  assert.deepEqual(read().projects[a].mcpServers.u.args, ['-y', 'p@1.1.0']);
  assert.deepEqual(read().mcpServers.u.args, ['-y', 'p@1.1.0']);
  assert.deepEqual(store.getConfig('u').args, ['-y', 'p@1.1.0']);
});

test('template: new projects only, once only', () => {
  const { a, read } = setup();
  const dir = join(path.dirname(a), 'cad');
  fs.mkdirSync(join(dir, 'alt'), { recursive: true });
  store.migrate();
  store.saveTemplate(dir, ['one', 'two']);
  assert.deepEqual(store.applyTemplates(), []);
  const neu = join(dir, 'neu');
  fs.mkdirSync(neu);
  assert.deepEqual(store.applyTemplates(), [neu]);
  assert.deepEqual(Object.keys(read().projects[neu].mcpServers), ['one', 'two']);
  assert.equal(read().projects[join(dir, 'alt')], undefined);
  store.setInProject(neu, ['one'], false);
  assert.deepEqual(store.applyTemplates(), []);
  assert.deepEqual(Object.keys(read().projects[neu].mcpServers), ['two']);
  store.saveTemplate(dir, ['one'], { existing: true });
  assert.ok(read().projects[join(dir, 'alt')].mcpServers.one);
  store.removeServer('one');
  assert.deepEqual(store.getState().templates[0].names, []);
});

test('a template inside a Git repository is refused', () => {
  const { a } = setup();
  assert.throws(() => store.saveTemplate(join(a, 'sub'), ['one']), /Git repository/);
  assert.throws(() => store.saveTemplate(a, ['one']), /Git repository/);
});

test('template with all subfolders', () => {
  const { a, read } = setup();
  const dir = join(path.dirname(a), 'cad');
  const mk = (...p) => { const d = join(dir, ...p); fs.mkdirSync(d, { recursive: true }); return d; };
  mk('alt', 'teil'); mk('repo', '.git'); mk('repo', 'src');
  store.migrate();
  store.saveTemplate(dir, ['one']);
  store.saveTemplate(dir, ['one'], { deep: true }); // added later: existing folders stay off
  assert.deepEqual(store.applyTemplates(), []);
  const neu = [mk('alt', 'neu'), mk('gruppe'), mk('gruppe', 'x')];
  mk('repo', 'mehr'); mk('alt', 'node_modules', 'y'); mk('alt', 'venv-a', 'lib');
  assert.deepEqual(store.applyTemplates().sort(), neu.sort());

  const tief = mk('alt', 'neu', 'druck');
  assert.deepEqual(store.applyTemplates(), [tief]);

  assert.equal(store.saveTemplate(dir, ['two'], { deep: true, existing: true }).count, 7);
  assert.ok(read().projects[join(dir, 'alt', 'teil')].mcpServers.two);
  assert.equal(read().projects[join(dir, 'repo', 'src')], undefined);
});

test('every text has a German translation and none is left over', async () => {
  const { de } = await import('../public/i18n.js');
  const root = join(import.meta.dirname, '..');
  const files = ['bin', 'lib', 'public'].flatMap((d) => fs.readdirSync(join(root, d)).filter((f) => /\.(mjs|js|html)$/.test(f) && f !== 'i18n.js').map((f) => join(root, d, f)));
  const code = files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const used = new Set([
    ...[...code.matchAll(/\btr\((?:[^'()]*\? )?'([^'\n]+)'(?: : '([^'\n]+)')?/g)].flatMap((m) => [m[1], m[2]]),
    ...[...code.matchAll(/data-t(?: hidden)?>([^<]+)</g)].map((m) => m[1]),
    ...[...code.matchAll(/aria-label="([^"]+)"[^>]* data-t-label/g)].map((m) => m[1]),
  ].filter(Boolean));
  assert.deepEqual([...used].filter((k) => !Object.hasOwn(de, k)), []);
  assert.deepEqual(Object.keys(de).filter((k) => !code.includes(k)), []);
  const vars = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const [en, text] of Object.entries(de)) assert.deepEqual(vars(text), vars(en), en);
});

test('settings are validated and change the language', async () => {
  const { a } = setup();
  const { saveSettings, getSettings, tr } = await import('../lib/settings.mjs');
  assert.equal(getSettings().language, 'en');
  assert.throws(() => saveSettings({ language: 'xx', theme: 'dark', projectsDir: a }));
  assert.throws(() => saveSettings({ language: 'de', theme: 'dark', projectsDir: '/does/not/exist' }));
  saveSettings({ language: 'de', theme: 'dark', projectsDir: a });
  assert.deepEqual(getSettings(), { language: 'de', theme: 'dark', projectsDir: a });
  assert.equal(tr('Always on'), 'Immer aktiv');
});

test('Windows: folders and commands', () => {
  assert.equal(slashes('c:\\Users\\me\\app', true), 'C:/Users/me/app');
  assert.equal(slashes('/home/me/a\\b', false), '/home/me/a\\b');
  const projects = { 'C:/Users/me/app': { mcpServers: {} }, 'c:\\Users\\me\\app': { hasTrustDialogAccepted: true }, 'D:\\x': {} };
  assert.equal(projectEntry(projects, 'C:/Users/me/app', true), 'c:\\Users\\me\\app'); // the one Claude Code uses
  assert.equal(projectEntry(projects, 'D:/x', true), 'D:\\x');
  assert.equal(projectEntry(projects, 'D:/new', true), 'D:/new');
  const npx = wrapNpx({ command: 'npx', args: ['-y', 'a@1.0.0'] }, true);
  assert.deepEqual(npx, { command: 'cmd', args: ['/c', 'npx', '-y', 'a@1.0.0'] });
  assert.equal(programOf(npx), 'npx');
  assert.equal(pinned(npx).version, '1.0.0');
  assert.equal(cmdLine('C:\\a b\\npx.cmd', ['x&y', 'a"b']), '""C:\\a b\\npx.cmd" ^"x^&y^" ^"a\\^"b^""');
});

test('Windows: MCPs behind .cmd files can be measured', { skip: !WINDOWS }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fuse box & '));
  fs.writeFileSync(path.join(dir, 'server.js'), `require('readline').createInterface({input:process.stdin}).on('line',l=>{const m=JSON.parse(l);if(!m.id)return;
    console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result:m.method==='initialize'?{capabilities:{tools:{}}}:{tools:process.argv.slice(2).map(name=>({name}))}}))})`);
  fs.writeFileSync(path.join(dir, 'fakemcp.cmd'), `@"${process.execPath}" "%~dp0server.js" %*\r\n`);
  const old = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${old}`;
  try {
    const r = await probe('p', { command: 'fakemcp', args: ['one two', 'a&b', '100%'] }, os.tmpdir());
    assert.equal(r.error, undefined);
    assert.equal(r.tools, 3);
  } finally { process.env.PATH = old; }
});

test('autostart files', async () => {
  const { launchAgent, windowsScript } = await import('../lib/autostart.mjs');
  const plist = launchAgent(4477, '/opt/a & b/node');
  assert.match(plist, /<string>\/opt\/a &amp; b\/node<\/string>/);
  assert.match(plist, /<string>4477<\/string>/);
  assert.match(windowsScript(4477, "C:\\it's\\node.exe"), /-FilePath 'C:\\it''s\\node\.exe'/);
  const check = (cmd, args) => execFileSync(cmd, args, { stdio: 'pipe' });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fusebox-')), 'check');
  if (process.platform === 'darwin') { fs.writeFileSync(file, plist); check('plutil', ['-lint', file]); }
  if (WINDOWS && process.env.CI) { // only checks the syntax
    const { POWERSHELL } = await import('../lib/pick.mjs');
    for (const text of [windowsScript(4477).slice(1), POWERSHELL]) {
      fs.writeFileSync(file, text);
      check('powershell.exe', ['-NoProfile', '-Command', `[void][scriptblock]::Create((Get-Content -Raw -LiteralPath '${file}'))`]);
    }
  }
  if (process.platform === 'darwin') {
    const { APPLESCRIPT } = await import('../lib/pick.mjs');
    check('osacompile', ['-o', `${file}.scpt`, '-e', APPLESCRIPT]);
  }
});

test('the current version is in the changelog', () => {
  const root = path.join(import.meta.dirname, '..');
  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.ok(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8').includes(`\n## ${version}\n`), `add "## ${version}" to CHANGELOG.md`);
});

test('new credentials are saved, half replaced dots are refused', () => {
  setup();
  store.addServer('web', { type: 'http', url: 'https://x.test', headers: { Authorization: 'Bearer old' } });
  const config = (Authorization) => ({ config: { type: 'http', url: 'https://x.test', headers: { Authorization } } });
  assert.throws(() => store.updateServer('web', config('Bearer ••••••')), store.UserError);
  assert.throws(() => store.updateServer('web', config('new•')), store.UserError);
  store.updateServer('web', config('Bearer new'));
  store.updateServer('web', config('••••••'));
  assert.equal(store.getConfig('web').headers.Authorization, 'Bearer new');
});

test('editing names the projects that keep their own entry', () => {
  const { a, b, read, file } = setup();
  store.addServer('web', { command: 'x', env: { KEY: 'old' } });
  store.setInProject(a, ['web'], true);
  store.setInProject(b, ['web'], true);
  const cfg = read(); cfg.projects[b].mcpServers.web.env.KEY = 'own'; fs.writeFileSync(file, JSON.stringify(cfg));
  assert.deepEqual(store.updateServer('web', { config: { command: 'x', env: { KEY: 'new' } } }), [b]);
  assert.equal(read().projects[a].mcpServers.web.env.KEY, 'new');
  assert.equal(read().projects[b].mcpServers.web.env.KEY, 'own');
  store.setInProject(b, ['web'], false); // the difference is remembered for the next time
  assert.deepEqual(store.updateServer('web', { config: { command: 'x', env: { KEY: 'newer' } } }), [b]);
});

test('restored backups are listed with local time', () => {
  const { a } = setup();
  store.setInProject(a, ['two'], false);
  const { id, at } = store.listSnapshots().find((s) => s.id !== 'original');
  store.restore(id);
  const local = new Date(at).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' });
  assert.ok(store.listSnapshots().some((s) => s.reason === `Restore backup from ${local}`));
  const file = join(process.env.FUSEBOX_HOME, 'backups', `${id}.json`);
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), reason: ['Restore backup from {date}', { date: at.slice(0, 16).replace('T', ' ') }] }));
  assert.equal(store.listSnapshots().find((s) => s.id === id).reason, `Restore backup from ${local}`);
});
