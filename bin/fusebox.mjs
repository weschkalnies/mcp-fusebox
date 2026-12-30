#!/usr/bin/env node
import path from 'node:path';
import { MAC, WINDOWS, openBrowser } from '../lib/platform.mjs';
import * as store from '../lib/store.mjs';
import { getSettings, tr, UserError, VERSION } from '../lib/settings.mjs';
import { probe } from '../lib/probe.mjs';

const HELP = {
  en: `fusebox – manage MCP servers for Claude Code

  fusebox                       open the interface in the browser
  fusebox list                  MCPs and their state in the current project
  fusebox on <name…>            turn on in the current project
  fusebox off <name…>           turn off in the current project
  fusebox always <name…>        on in all projects
  fusebox not-always <name…>    no longer on everywhere
  fusebox test <name>           start it, count tools, estimate context
  fusebox updates               look for new versions
  fusebox update <name…>        switch to the new version
  fusebox add <name> <json>     put a custom MCP into the catalog
  fusebox remove <name>         delete from the catalog and all projects
  fusebox migrate               move all global MCPs into the catalog and turn them off
  fusebox template <folder> <name…>   new projects in this folder start with these MCPs
                                      (--deep: in all subfolders too)
  fusebox template-off <folder>       remove a template
  fusebox autostart on|off      start the interface at login
  fusebox backups               list backups
  fusebox reset [backup]        restore the original state (or a backup)

  --project <folder>            another project than the current folder
  --port <number>               port of the interface (default 4477)
  --no-open                     do not open the browser
  --version                     show the version

Changes apply from the next session ("claude --continue" resumes the conversation).`,
  de: `fusebox – MCPs für Claude Code verwalten

  fusebox                       Oberfläche im Browser öffnen
  fusebox list                  MCPs und ihr Zustand im aktuellen Projekt
  fusebox on <name…>            im aktuellen Projekt einschalten
  fusebox off <name…>           im aktuellen Projekt ausschalten
  fusebox always <name…>        in allen Projekten aktiv
  fusebox not-always <name…>    nicht mehr überall aktiv
  fusebox test <name>           starten, Tools zählen, Kontext schätzen
  fusebox updates               nach neuen Versionen suchen
  fusebox update <name…>        auf die neue Version umstellen
  fusebox add <name> <json>     eigenen MCP in den Katalog legen
  fusebox remove <name>         aus Katalog und allen Projekten löschen
  fusebox migrate               alle globalen MCPs in den Katalog legen und ausschalten
  fusebox template <ordner> <name…>   neue Projekte in diesem Ordner starten mit diesen MCPs
                                      (--deep: auch in allen Unterverzeichnissen)
  fusebox template-off <ordner>       Vorlage entfernen
  fusebox autostart on|off      Oberfläche bei der Anmeldung starten
  fusebox backups               Sicherungen anzeigen
  fusebox reset [sicherung]     Ursprungszustand (oder eine Sicherung) wiederherstellen

  --project <ordner>            anderes Projekt als den aktuellen Ordner
  --port <nummer>               Port der Oberfläche (Standard 4477)
  --no-open                     Browser nicht öffnen
  --version                     Version anzeigen

Änderungen gelten ab der nächsten Sitzung ("claude --continue" setzt das Gespräch fort).`,
}[getSettings().language];

const args = process.argv.slice(2);
const flag = (n) => { const i = args.indexOf(n); return i < 0 ? undefined : args.splice(i, 2)[1]; };
const noOpen = args.includes('--no-open') && !!args.splice(args.indexOf('--no-open'), 1);
const deep = args.includes('--deep') && !!args.splice(args.indexOf('--deep'), 1);
const project = flag('--project') ?? process.cwd();
const port = Number(flag('--port') ?? 4477);
const [cmd = 'ui', ...rest] = args;
const need = () => { if (!rest.length) throw new UserError(tr('A name is missing. Example: {example}', { example: `fusebox ${cmd} blender` })); return rest; };
const NEXT = tr('Applies from the next Claude session.');

async function ui() {
  const url = `http://127.0.0.1:${port}/`;
  const open = () => { if (!noOpen) openBrowser(url); };
  const { createServer } = await import('../lib/server.mjs');
  const server = createServer();
  server.on('error', async (e) => {
    if (e.code !== 'EADDRINUSE') throw e;
    const ours = await fetch(`${url}api/state`).then((r) => r.json()).then((s) => !!s.files?.catalog, () => false);
    if (!ours) { console.error(tr('Port {port} is in use. Choose another one: {example}', { port, example: `fusebox --port ${port + 1}` })); process.exit(1); }
    console.log(tr('Already running: {url}', { url })); open();
  });
  server.listen(port, '127.0.0.1', () => { console.log(`MCP Fuse Box: ${url}\n${tr('Stop with Ctrl+C')}`);
    if (MAC || WINDOWS) console.log(tr('Support for {system} is experimental.', { system: MAC ? 'macOS' : 'Windows' }));
    open(); });
}

const commands = {
  ui,
  help: () => console.log(HELP),
  version: () => console.log(VERSION),
  list: () => {
    const s = store.getState(project);
    console.log(`${tr('Project')}: ${s.project}\n`);
    if (s.templates.length) console.log(`${tr('Templates')}:\n${s.templates.map((t) => `  ${t.dir}${t.deep ? ` (${tr('all subfolders')})` : ''}: ${t.names.join(', ')}`).join('\n')}\n`);
    for (const m of s.servers) console.log(`${m.on ? '●' : '○'} ${m.name.padEnd(24)}${m.always ? tr('always on') : m.on ? tr('on') : tr('off')}${m.group ? `  [${m.group}]` : ''}`);
  },
  on: () => console.log(`${tr('On: {names} in {dir}', { dir: store.setInProject(project, need(), true), names: rest.join(', ') })}\n${NEXT}`),
  off: () => console.log(`${tr('Off: {names} in {dir}', { dir: store.setInProject(project, need(), false), names: rest.join(', ') })}\n${NEXT}`),
  always: () => { store.setAlways(need(), true); console.log(`${tr('Always on: {names}', { names: rest.join(', ') })}\n${NEXT}`); },
  'not-always': () => { store.setAlways(need(), false); console.log(`${tr('No longer always on: {names}', { names: rest.join(', ') })}\n${NEXT}`); },
  test: async () => {
    const [name] = need();
    const r = await probe(name, store.getConfig(name, project), project);
    store.saveTest(name, r);
    if (!r.ok) throw new UserError(r.error);
    console.log(tr('{name}: {tools} tools, ~{tokens} tokens at session start', { name, tools: r.tools, tokens: r.tokens }));
  },
  template: () => {
    const [dir, ...names] = need();
    if (!names.length) throw new UserError(tr('A name is missing. Example: {example}', { example: 'fusebox template ~/projects/web playwright lighthouse' }));
    console.log(tr('New projects in {dir} start with: {names}', { dir: store.saveTemplate(dir, names, { deep }).dir, names: names.join(', ') }));
  },
  'template-off': () => { need().forEach((d) => store.removeTemplate(path.resolve(d))); console.log(tr('Template removed: {dir}', { dir: rest.join(', ') })); },
  autostart: async () => {
    if (!['on', 'off'].includes(rest[0])) throw new UserError('fusebox autostart on | fusebox autostart off');
    const { autostart } = await import('../lib/autostart.mjs');
    autostart(rest[0] === 'on', port);
    console.log(rest[0] === 'on' ? `${tr('Autostart on')}: http://127.0.0.1:${port}/` : tr('Autostart off'));
  },
  updates: async () => {
    const { checkUpdates } = await import('../lib/updates.mjs');
    const r = await checkUpdates();
    for (const u of r.updates) console.log(`${u.name}: ${u.from} → ${u.to}`);
    if (r.failed.length) console.log(tr('Could not check (no connection): {names}', { names: r.failed.join(', ') }));
    if (!r.updates.length) console.log(tr('No updates. Checked MCPs with a fixed version: {n}', { n: r.checked }));
  },
  update: async () => {
    const { applyUpdate } = await import('../lib/updates.mjs');
    for (const n of need()) { const u = await applyUpdate(n); console.log(`${n}: ${u.from} → ${u.to}`); }
    console.log(NEXT);
  },
  add: () => {
    let config; try { config = JSON.parse(rest[1]); } catch { throw new UserError(tr('The configuration is not valid JSON.')); }
    store.addServer(rest[0], config); console.log(tr('{name} is in the catalog and still off.', { name: rest[0] }));
  },
  remove: () => { need().forEach(store.removeServer); console.log(tr('Removed: {name}', { name: rest.join(', ') })); },
  migrate: () => { const n = store.migrate(); console.log(n.length ? tr('Moved into the catalog and turned off: {names}', { names: n.join(', ') }) : tr('There are no global MCPs.')); },
  backups: () => { for (const b of store.listSnapshots()) console.log(`${b.id}\n    ${new Date(b.at).toLocaleString(getSettings().language)}  ${b.reason}`); },
  reset: () => { store.restore(rest[0] ?? 'original'); console.log(`${tr('Restored.')}\n${NEXT}`); },
};

try {
  const run = ['-h', '--help'].includes(cmd) ? commands.help : ['-v', '--version'].includes(cmd) ? commands.version : Object.hasOwn(commands, cmd) ? commands[cmd] : null;
  if (!run) throw new UserError(`${tr('Unknown command “{name}”.', { name: cmd })}\n\n${HELP}`);
  await run();
} catch (e) {
  if (!(e instanceof UserError)) throw e;
  console.error(e.message);
  process.exitCode = 1;
}
