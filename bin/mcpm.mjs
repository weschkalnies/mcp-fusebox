#!/usr/bin/env node
import { spawn } from 'node:child_process';
import path from 'node:path';
import * as store from '../lib/store.mjs';
import { probe } from '../lib/probe.mjs';

const HELP = `mcpm – MCPs für Claude Code verwalten

  mcpm                       Oberfläche im Browser öffnen
  mcpm list                  MCPs und ihr Zustand im aktuellen Projekt
  mcpm on <name…>            im aktuellen Projekt einschalten
  mcpm off <name…>           im aktuellen Projekt ausschalten
  mcpm always <name…>        in allen Projekten aktiv
  mcpm not-always <name…>    nicht mehr überall aktiv
  mcpm test <name>           starten, Tools zählen, Kontext schätzen
  mcpm updates               nach neuen Versionen suchen
  mcpm update <name…>        auf die neue Version umstellen
  mcpm add <name> <json>     eigenen MCP in den Katalog legen
  mcpm remove <name>         aus Katalog und allen Projekten löschen
  mcpm migrate               alle globalen MCPs in den Katalog legen und ausschalten
  mcpm template <ordner> <name…>   neue Projekte in diesem Ordner starten mit diesen MCPs
                                   (--deep: auch in allen Unterverzeichnissen)
  mcpm template-off <ordner>       Vorlage entfernen
  mcpm autostart on|off      Oberfläche bei der Anmeldung starten (Linux, systemd)
  mcpm backups               Sicherungen anzeigen
  mcpm reset [sicherung]     Ursprungszustand (oder eine Sicherung) wiederherstellen

  --project <ordner>         anderes Projekt als den aktuellen Ordner
  --port <nummer>            Port der Oberfläche (Standard 4477)
  --no-open                  Browser nicht öffnen

Änderungen gelten ab der nächsten Sitzung ("claude --continue" setzt das Gespräch fort).`;

const args = process.argv.slice(2);
const flag = (n) => { const i = args.indexOf(n); return i < 0 ? undefined : args.splice(i, 2)[1]; };
const noOpen = args.includes('--no-open') && !!args.splice(args.indexOf('--no-open'), 1);
const deep = args.includes('--deep') && !!args.splice(args.indexOf('--deep'), 1);
const project = flag('--project') ?? process.cwd();
const port = Number(flag('--port') ?? 4477);
const [cmd = 'ui', ...rest] = args;
const need = () => { if (!rest.length) throw new store.UserError(`Es fehlt ein Name. Beispiel: mcpm ${cmd} blender`); return rest; };
const NEXT = 'Gilt ab der nächsten Claude-Sitzung.';

async function ui() {
  const url = `http://127.0.0.1:${port}/`;
  const open = () => { if (!noOpen) spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref(); };
  const { createServer } = await import('../lib/server.mjs');
  const server = createServer();
  server.on('error', async (e) => {
    if (e.code !== 'EADDRINUSE') throw e;
    const ours = await fetch(`${url}api/state`).then((r) => r.json()).then((s) => !!s.files?.catalog, () => false);
    if (!ours) { console.error(`Port ${port} ist belegt. Anderen Port wählen: mcpm --port 4478`); process.exit(1); }
    console.log(`Läuft schon: ${url}`); open();
  });
  server.listen(port, '127.0.0.1', () => { console.log(`MCP-Verwaltung: ${url}\nBeenden mit Strg+C`); open(); });
}

const commands = {
  ui,
  help: () => console.log(HELP),
  list: () => {
    const s = store.getState(project);
    console.log(`Projekt: ${s.project}\n`);
    if (s.templates.length) console.log(`Vorlagen:\n${s.templates.map((t) => `  ${t.dir}${t.deep ? ' (alle Unterverzeichnisse)' : ''}: ${t.names.join(', ')}`).join('\n')}\n`);
    for (const m of s.servers) console.log(`${m.on ? '●' : '○'} ${m.name.padEnd(24)}${m.always ? 'immer aktiv' : m.on ? 'an' : 'aus'}${m.group ? `  [${m.group}]` : ''}`);
  },
  on: () => console.log(`An in ${store.setInProject(project, need(), true)}: ${rest.join(', ')}\n${NEXT}`),
  off: () => console.log(`Aus in ${store.setInProject(project, need(), false)}: ${rest.join(', ')}\n${NEXT}`),
  always: () => { store.setAlways(need(), true); console.log(`Immer aktiv: ${rest.join(', ')}\n${NEXT}`); },
  'not-always': () => { store.setAlways(need(), false); console.log(`Nicht mehr immer aktiv: ${rest.join(', ')}\n${NEXT}`); },
  test: async () => {
    const [name] = need();
    const r = await probe(name, store.getConfig(name, project), project);
    store.saveTest(name, r);
    if (!r.ok) throw new store.UserError(r.error);
    console.log(`${name}: ${r.tools} Tools, ca. ${r.tokens} Token beim Sitzungsstart`);
  },
  template: () => {
    const [dir, ...names] = need();
    if (!names.length) throw new store.UserError('Beispiel: mcpm template ~/projekte/web playwright lighthouse');
    console.log(`Neue Projekte in ${store.saveTemplate(dir, names, { deep }).dir} starten mit: ${names.join(', ')}`);
  },
  'template-off': () => { need().forEach((d) => store.removeTemplate(path.resolve(d))); console.log(`Vorlage entfernt: ${rest.join(', ')}`); },
  autostart: async () => {
    if (!['on', 'off'].includes(rest[0])) throw new store.UserError('Bitte „mcpm autostart on“ oder „mcpm autostart off“ eingeben.');
    const { autostart } = await import('../lib/autostart.mjs');
    autostart(rest[0] === 'on', port);
    console.log(rest[0] === 'on' ? `Autostart an: http://127.0.0.1:${port}/` : 'Autostart aus.');
  },
  updates: async () => {
    const { checkUpdates } = await import('../lib/updates.mjs');
    const r = await checkUpdates();
    for (const u of r.updates) console.log(`${u.name}: ${u.from} → ${u.to}`);
    if (r.failed.length) console.log(`Nicht prüfbar (keine Verbindung): ${r.failed.join(', ')}`);
    if (!r.updates.length) console.log(`Keine Updates. Geprüft: ${r.checked} MCPs mit fester Version.`);
  },
  update: async () => {
    const { applyUpdate } = await import('../lib/updates.mjs');
    for (const n of need()) { const u = await applyUpdate(n); console.log(`${n}: ${u.from} → ${u.to}`); }
    console.log(NEXT);
  },
  add: () => {
    let config; try { config = JSON.parse(rest[1]); } catch { throw new store.UserError('Bitte die Konfiguration als JSON angeben.'); }
    store.addServer(rest[0], config); console.log(`Im Katalog: ${rest[0]} (aus)`);
  },
  remove: () => { need().forEach(store.removeServer); console.log(`Entfernt: ${rest.join(', ')}`); },
  migrate: () => { const n = store.migrate(); console.log(n.length ? `In den Katalog gelegt und ausgeschaltet: ${n.join(', ')}` : 'Es gibt keine globalen MCPs.'); },
  backups: () => { for (const b of store.listSnapshots()) console.log(`${b.id}\n    ${new Date(b.at).toLocaleString('de-DE')}  ${b.reason}`); },
  reset: () => { store.restore(rest[0] ?? 'original'); console.log(`Wiederhergestellt: ${rest[0] ?? 'Ursprungszustand'}\n${NEXT}`); },
};

try {
  const run = ['-h', '--help'].includes(cmd) ? commands.help : Object.hasOwn(commands, cmd) ? commands[cmd] : null;
  if (!run) throw new store.UserError(`Unbekannter Befehl „${cmd}“.\n\n${HELP}`);
  await run();
} catch (e) {
  if (!(e instanceof store.UserError)) throw e;
  console.error(e.message);
  process.exitCode = 1;
}
