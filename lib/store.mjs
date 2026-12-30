// Katalog + Schreibzugriff auf die Claude-Code-Konfiguration.
//
// Ein MCP ist in einem Projekt aktiv, wenn er global ("user scope") oder im Projekt
// ("local scope") eingetragen ist und nicht in disabledMcpServers des Projekts steht.
// Alles andere liegt nur im Katalog, den Claude Code nicht kennt.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const HOME = os.homedir();
export const paths = () => {
  const home = process.env.MCPM_HOME || path.join(process.env.XDG_CONFIG_HOME || path.join(HOME, '.config'), 'mcpm');
  return {
    claude: process.env.CLAUDE_CONFIG_DIR ? path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json') : path.join(HOME, '.claude.json'),
    home,
    catalog: path.join(home, 'catalog.json'),
    settings: path.join(home, 'settings.json'),
    backups: path.join(home, 'backups'),
  };
};

/** Startordner für die Ordnerauswahl, einstellbar in settings.json als "projectsDir". */
const projectsDir = () => readJson(paths().settings, {}).projectsDir ?? HOME;

export class UserError extends Error {}
const MASK = '••••••';
const KEEP_BACKUPS = 40;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clone = (v) => structuredClone(v);
const isConnector = (name) => name.startsWith('claude.ai ');
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function readJson(file, fallback) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw e;
  }
  try { return JSON.parse(text); } catch { throw new UserError(`${file} enthält kein gültiges JSON. Es wurde nichts geändert.`); }
}

function writeJson(file, data) {
  let target = file;
  try { target = fs.realpathSync(file); } catch { /* neue Datei */ }
  const tmp = `${target}.tmp.${process.pid}.${Math.random().toString(16).slice(2)}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, target);
  } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

// Dieselbe Sperre, die Claude Code selbst benutzt: ein Ordner "<datei>.lock".
function withLock(file, fn) {
  let real = file;
  try { real = fs.realpathSync(file); } catch { /* neue Datei */ }
  const lock = `${real}.lock`;
  const until = Date.now() + 8000;
  for (;;) {
    try { fs.mkdirSync(lock); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const age = Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (age > 15000) { fs.rmSync(lock, { recursive: true, force: true }); continue; }
      if (Date.now() > until) throw new UserError('Die Claude-Konfiguration ist gerade gesperrt. Bitte noch einmal versuchen.');
      sleep(60);
    }
  }
  try { return fn(); } finally { fs.rmSync(lock, { recursive: true, force: true }); }
}

function ensureHome() {
  const p = paths();
  fs.mkdirSync(p.backups, { recursive: true, mode: 0o700 });
  return p;
}

// ---------- Projekte ----------
const rootCache = new Map();
/** Claude Code legt lokale MCPs unter der Git-Wurzel ab, ohne Git unter dem Ordner selbst. */
export function projectKey(dir) {
  let abs = path.resolve(dir);
  if (rootCache.has(abs)) return rootCache.get(abs);
  let key = abs;
  for (let d = abs; ; d = path.dirname(d)) {
    const st = fs.statSync(path.join(d, '.git'), { throwIfNoEntry: false });
    if (st?.isDirectory()) { key = d; break; }
    if (st?.isFile()) { // Worktree oder Submodul
      key = d;
      try {
        const common = execFileSync('git', ['-C', d, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
        if (path.basename(common) === '.git') key = path.dirname(common);
      } catch { /* bleibt d */ }
      break;
    }
    if (d === path.dirname(d)) break;
  }
  rootCache.set(abs, key);
  return key;
}

function checkProject(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new UserError('Bitte einen vollständigen Ordnerpfad angeben.');
  if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new UserError(`Ordner nicht gefunden: ${dir}`);
  return projectKey(dir);
}

const projectOf = (cfg, key) => ((cfg.projects ??= {})[key] ??= {});

// ---------- Sicherungen ----------
function takeSnapshot(cfg, reason) {
  const projects = {};
  for (const [k, v] of Object.entries(cfg.projects ?? {})) {
    if (Object.keys(v.mcpServers ?? {}).length || v.disabledMcpServers?.length) {
      projects[k] = { mcpServers: v.mcpServers ?? {}, disabledMcpServers: v.disabledMcpServers ?? [] };
    }
  }
  return { at: new Date().toISOString(), reason, user: cfg.mcpServers ?? {}, projects };
}

function saveSnapshot(cfg, reason) {
  const p = ensureHome();
  const original = path.join(p.backups, 'original.json');
  if (!fs.existsSync(original)) {
    writeJson(original, takeSnapshot(cfg, 'Ursprungszustand'));
    fs.copyFileSync(p.claude, path.join(p.backups, 'original-claude.json'));
    fs.chmodSync(path.join(p.backups, 'original-claude.json'), 0o600);
  }
  const snap = takeSnapshot(cfg, reason);
  let id = snap.at.replace(/[:.]/g, '-');
  while (fs.existsSync(path.join(p.backups, `${id}.json`))) id += 'x';
  writeJson(path.join(p.backups, `${id}.json`), snap);
  const old = fs.readdirSync(p.backups).filter((f) => /^\d{4}-.*\.json$/.test(f)).sort().reverse().slice(KEEP_BACKUPS);
  for (const f of old) fs.rmSync(path.join(p.backups, f));
}

export function listSnapshots() {
  const { backups } = ensureHome();
  return fs.readdirSync(backups)
    .filter((f) => f === 'original.json' || /^\d{4}-.*\.json$/.test(f))
    .map((f) => {
      const s = readJson(path.join(backups, f));
      return { id: f.slice(0, -5), at: s.at, reason: s.reason, always: Object.keys(s.user), projects: Object.keys(s.projects).length };
    })
    .sort((a, b) => (b.id === 'original') - (a.id === 'original') || b.at.localeCompare(a.at));
}

// ---------- Lesen und Ändern ----------
const loadCatalog = () => readJson(paths().catalog, { version: 1, servers: {} });
const loadClaude = () => readJson(paths().claude, {});

/** MCPs, die an diesem Tool vorbei angelegt wurden ("claude mcp add"), in den Katalog aufnehmen. */
function adopt(cat, cfg) {
  let changed = false;
  const add = (name, config) => {
    if (Object.hasOwn(cat.servers, name)) return;
    cat.servers[name] = { config: clone(config), group: '', addedAt: new Date().toISOString() };
    changed = true;
  };
  for (const [n, c] of Object.entries(cfg.mcpServers ?? {})) add(n, c);
  for (const p of Object.values(cfg.projects ?? {})) for (const [n, c] of Object.entries(p.mcpServers ?? {})) add(n, c);
  return changed;
}

/** Einzige Stelle, die schreibt: sperren, frisch lesen, sichern, ändern, atomar ersetzen. */
function change(reason, fn) {
  const p = ensureHome();
  return withLock(p.catalog, () => withLock(p.claude, () => {
    const cfg = loadClaude();
    const cat = loadCatalog();
    adopt(cat, cfg);
    const before = JSON.stringify(cfg);
    const orig = clone(cfg);
    const result = fn(cfg, cat);
    // Zuerst der Katalog, damit eine Konfiguration nie an beiden Orten fehlt.
    writeJson(p.catalog, cat);
    if (JSON.stringify(cfg) !== before) {
      saveSnapshot(orig, reason);
      writeJson(p.claude, cfg);
    }
    return result;
  }));
}

const known = (cat, name) => {
  if (!Object.hasOwn(cat.servers, name)) throw new UserError(`„${name}“ ist nicht im Katalog.`);
  return cat.servers[name];
};

const without = (list, name) => (list ?? []).filter((n) => n !== name);

function switchOne(cfg, cat, key, name, on) {
  const proj = projectOf(cfg, key);
  if (!isConnector(name)) {
    const entry = known(cat, name);
    const isUser = Object.hasOwn(cfg.mcpServers ?? {}, name);
    if (on && !isUser && !Object.hasOwn(proj.mcpServers ?? {}, name)) {
      (proj.mcpServers ??= {})[name] = clone(entry.overrides?.[key] ?? entry.config);
    }
    if (!on && Object.hasOwn(proj.mcpServers ?? {}, name)) {
      // Weicht der Projekteintrag vom Katalog ab, für dieses Projekt merken.
      const current = proj.mcpServers[name];
      if (same(current, entry.config)) delete entry.overrides?.[key];
      else (entry.overrides ??= {})[key] = clone(current);
      delete proj.mcpServers[name];
    }
    if (!isUser) on = true; // ohne globalen Eintrag braucht es keine Sperre
  }
  const rest = without(proj.disabledMcpServers, name);
  if (!on) rest.push(name);
  if (rest.length || proj.disabledMcpServers) proj.disabledMcpServers = rest;
}

export function setInProject(dir, names, on) {
  const key = checkProject(dir);
  change(`${on ? 'An' : 'Aus'}: ${names.join(', ')} in ${key}`, (cfg, cat) => names.forEach((n) => switchOne(cfg, cat, key, n, on)));
  return key;
}

export function setAlways(names, on) {
  change(`${on ? 'Immer aktiv' : 'Nicht mehr immer aktiv'}: ${names.join(', ')}`, (cfg, cat) => {
    for (const name of names) {
      const entry = known(cat, name);
      if (on) (cfg.mcpServers ??= {})[name] ??= clone(entry.config);
      else if (cfg.mcpServers && Object.hasOwn(cfg.mcpServers, name)) {
        entry.config = clone(cfg.mcpServers[name]);
        delete cfg.mcpServers[name];
      }
    }
  });
}

export function validateName(name) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(name) || name === '__proto__') throw new UserError('Der Name darf nur Buchstaben, Ziffern, - und _ enthalten.');
}

export function validateConfig(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) throw new UserError('Die Konfiguration muss ein JSON-Objekt sein.');
  const strMap = (v) => v === undefined || (v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'string'));
  const type = c.type ?? 'stdio';
  if (type === 'stdio') {
    if (typeof c.command !== 'string' || !c.command) throw new UserError('Es fehlt „command“.');
    if (c.args !== undefined && !(Array.isArray(c.args) && c.args.every((a) => typeof a === 'string'))) throw new UserError('„args“ muss eine Liste von Texten sein.');
  } else if (['http', 'sse', 'ws'].includes(type)) {
    if (typeof c.url !== 'string' || !/^(https?|wss?):\/\//.test(c.url)) throw new UserError('Es fehlt eine gültige „url“.');
  } else throw new UserError(`Unbekannter Typ „${type}“.`);
  if (!strMap(c.env) || !strMap(c.headers)) throw new UserError('„env“ und „headers“ dürfen nur Texte enthalten.');
}

export function addServer(name, config, { group = '', source } = {}) {
  validateName(name);
  validateConfig(config);
  change(`Neu im Katalog: ${name}`, (_cfg, cat) => {
    if (Object.hasOwn(cat.servers, name)) throw new UserError(`„${name}“ gibt es schon.`);
    cat.servers[name] = { config, group, ...(source && { source }), addedAt: new Date().toISOString() };
  });
}

const mask = (config) => {
  const c = clone(config);
  for (const k of ['env', 'headers']) for (const n of Object.keys(c[k] ?? {})) c[k][n] = MASK;
  return c;
};

function unmask(config, old) {
  const c = clone(config);
  for (const k of ['env', 'headers']) {
    for (const [n, v] of Object.entries(c[k] ?? {})) {
      if (v !== MASK) continue;
      if (old[k]?.[n] === undefined) throw new UserError(`Bitte einen Wert für „${n}“ eintragen.`);
      c[k][n] = old[k][n];
    }
  }
  return c;
}

export function updateServer(name, { config, group }) {
  if (config) validateConfig(config);
  change(`Bearbeitet: ${name}`, (cfg, cat) => {
    const entry = known(cat, name);
    if (group !== undefined) entry.group = String(group).trim().slice(0, 60);
    if (!config) return;
    const old = entry.config;
    const next = unmask(config, old);
    if (same(old, next)) return;
    entry.config = next;
    delete entry.test;
    if (cfg.mcpServers && Object.hasOwn(cfg.mcpServers, name)) cfg.mcpServers[name] = clone(next);
    for (const p of Object.values(cfg.projects ?? {})) {
      if (same(p.mcpServers?.[name], old)) p.mcpServers[name] = clone(next); // abweichende Projekteinträge bleiben
    }
  });
}

export const listConfigs = () => Object.entries(loadCatalog().servers).map(([name, e]) => ({ name, config: e.config, source: e.source }));

/** Tauscht ein Argument überall aus, wo dieser MCP eingetragen ist (Katalog, global, Projekte). */
export function replaceArg(name, from, to, reason) {
  change(reason, (cfg, cat) => {
    const entry = known(cat, name);
    const all = [entry.config, ...Object.values(entry.overrides ?? {}), cfg.mcpServers?.[name], ...Object.values(cfg.projects ?? {}).map((p) => p.mcpServers?.[name])];
    for (const c of all) if (c?.args) c.args = c.args.map((a) => (a === from ? to : a));
    delete entry.test;
  });
}

export function removeServer(name) {
  change(`Entfernt: ${name}`, (cfg, cat) => {
    known(cat, name);
    delete cat.servers[name];
    for (const t of cat.templates ?? []) t.names = without(t.names, name);
    if (cfg.mcpServers) delete cfg.mcpServers[name];
    for (const p of Object.values(cfg.projects ?? {})) {
      if (p.mcpServers) delete p.mcpServers[name];
      if (p.disabledMcpServers?.includes(name)) p.disabledMcpServers = without(p.disabledMcpServers, name);
    }
  });
}

// ---------- Vorlagen ----------
const MAX_DEPTH = 10;
const MAX_FOLDERS = 1000; // jeder Ordner ist ein Eintrag in ~/.claude.json
const TOOL_DIR = /^(\..*|node_modules|__pycache__|site-packages|s?venv([-_.].*)?|dist|build|target|vendor)$/;
const OWN_KEYS = new Set(['mcpServers', 'disabledMcpServers']);

/**
 * Ordner, für die eine Vorlage gilt: Map(Projekt -> übergeordneter Ordner) und die dabei gelesenen Ordner.
 * Mit "deep" sind es alle Unterverzeichnisse außer technischen. In Git-Repositories genügt die Wurzel,
 * weil Claude Code deren Eintrag im ganzen Repository verwendet.
 */
function scan(cfg, { dir, deep }) {
  const found = new Map();
  const walked = [];
  const below = (p, d) => p.startsWith(`${d}/`);
  // Von diesem Tool angelegte Einträge sagen nichts darüber, ob dort mit Claude gearbeitet wurde.
  const used = Object.entries(cfg.projects ?? {}).filter(([, v]) => Object.keys(v).some((k) => !OWN_KEYS.has(k))).map(([k]) => k);
  const walk = (d, depth) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    walked.push(d);
    for (const e of entries) {
      if (found.size >= MAX_FOLDERS) return;
      if (!e.isDirectory() || TOOL_DIR.test(e.name)) continue;
      const child = path.join(d, e.name);
      if (fs.existsSync(path.join(child, 'pyvenv.cfg'))) continue;
      found.set(child, d);
      if (deep && depth < MAX_DEPTH && !fs.existsSync(path.join(child, '.git'))) walk(child, depth + 1);
    }
  };
  walk(dir, 1);
  for (const p of used) {
    if (!below(p, dir) || !fs.existsSync(p)) continue;
    const key = projectKey(p);
    if (below(key, dir) && !found.has(key)) found.set(key, null);
  }
  return { found, walked };
}

function applyTo(cfg, cat, template, keys) {
  for (const key of keys) for (const n of template.names) if (Object.hasOwn(cat.servers, n)) switchOne(cfg, cat, key, n, true);
}

export function saveTemplate(rawDir, names, { existing = false, deep = false } = {}) {
  if (typeof rawDir !== 'string') throw new UserError('Bitte einen Ordner angeben.');
  const dir = path.resolve(rawDir.trim().replace(/^~(?=\/|$)/, HOME) || '-');
  if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new UserError(`Ordner nicht gefunden: ${dir}`);
  rootCache.clear();
  const root = projectKey(dir);
  if (root !== dir || fs.existsSync(path.join(dir, '.git'))) throw new UserError(`${root} ist ein Git-Repository. Dort teilen sich alle Unterordner dieselben MCPs. Schalte sie direkt in diesem Projekt ein.`);
  const count = change(`Vorlage für ${dir}`, (cfg, cat) => {
    names.forEach((n) => known(cat, n));
    const { found, walked } = scan(cfg, { dir, deep });
    if (deep && found.size >= MAX_FOLDERS) throw new UserError(`${dir} hat mehr als ${MAX_FOLDERS} Unterverzeichnisse. Bitte einen kleineren Ordner wählen oder „Alle Unterverzeichnisse“ weglassen.`);
    let t = (cat.templates ??= []).find((x) => x.dir === dir);
    if (!t) cat.templates.push(t = { dir });
    // Vorhandenes gilt als bekannt, auch wenn "deep" erst später dazukommt.
    Object.assign(t, { deep, names: [...new Set(names)], seen: [...new Set([...(t.seen ?? []), ...found.keys()])], walked });
    if (existing) applyTo(cfg, cat, t, found.keys());
    return existing ? found.size : 0;
  });
  return { dir, count };
}

export function removeTemplate(dir) {
  change(`Vorlage entfernt: ${dir}`, (_cfg, cat) => { cat.templates = (cat.templates ?? []).filter((t) => t.dir !== dir); });
}

/** Schaltet Vorlagen in neuen Projekten ein, je Projekt genau einmal. Späteres Ausschalten bleibt also. */
export function applyTemplates() {
  rootCache.clear();
  const now = loadClaude();
  if (!(loadCatalog().templates ?? []).some((t) => { const seen = new Set(t.seen); return [...scan(now, t).found.keys()].some((k) => !seen.has(k)); })) return [];
  const done = [];
  change('Vorlage in neuem Projekt', (cfg, cat) => {
    for (const t of cat.templates ?? []) {
      if (!fs.existsSync(t.dir)) continue; // Laufwerk nicht eingehängt: nichts vergessen
      const { found, walked } = scan(cfg, t);
      const seen = new Set(t.seen);
      const before = new Set(t.walked ?? [t.dir]);
      const keys = [];
      for (const [key, parent] of found) {
        if (seen.has(key)) continue;
        // Wird ein alter Ordner erstmals durchsucht, ist sein Inhalt nicht neu.
        if (parent === null || before.has(parent) || keys.includes(parent)) keys.push(key);
      }
      applyTo(cfg, cat, t, keys);
      t.seen = [...new Set([...t.seen, ...found.keys()])].filter((k) => fs.existsSync(k));
      t.walked = walked;
      done.push(...keys);
    }
  });
  return done;
}

/** Alle Ordner, in denen ein neues Projekt auftauchen kann. */
export function templateDirs() {
  const cfg = loadClaude();
  return [...new Set((loadCatalog().templates ?? []).flatMap((t) => scan(cfg, t).walked))];
}

/** Stellt nur die MCP-Einträge wieder her. Verlauf, Projekte und Einstellungen bleiben unberührt. */
export function restore(id) {
  if (!/^(original|\d{4}-[\dTZx-]+)$/.test(id)) throw new UserError('Unbekannte Sicherung.');
  const file = path.join(paths().backups, `${id}.json`);
  if (!fs.existsSync(file)) throw new UserError('Diese Sicherung gibt es nicht.');
  const snap = readJson(file);
  change(`Vor dem Zurücksetzen auf ${snap.reason}`, (cfg, cat) => {
    cfg.mcpServers = clone(snap.user);
    for (const key of new Set([...Object.keys(cfg.projects ?? {}), ...Object.keys(snap.projects)])) {
      const want = snap.projects[key];
      if (!want && !cfg.projects?.[key]) continue;
      const proj = projectOf(cfg, key);
      if (want || proj.mcpServers) proj.mcpServers = clone(want?.mcpServers ?? {});
      if (want || proj.disabledMcpServers) proj.disabledMcpServers = clone(want?.disabledMcpServers ?? []);
    }
    adopt(cat, cfg);
  });
}

export function saveTest(name, test) {
  const p = ensureHome();
  withLock(p.catalog, () => {
    const cat = loadCatalog();
    if (Object.hasOwn(cat.servers, name)) { cat.servers[name].test = test; writeJson(p.catalog, cat); }
  });
}

export function getConfig(name, dir) {
  const cat = loadCatalog();
  const cfg = loadClaude();
  adopt(cat, cfg);
  return (dir && cfg.projects?.[projectKey(dir)]?.mcpServers?.[name]) || known(cat, name).config;
}

function commandMissing(c) {
  if ((c.type ?? 'stdio') !== 'stdio' || c.command.includes('$')) return false;
  if (c.command.includes('/')) return !fs.existsSync(c.command);
  return !(process.env.PATH ?? '').split(':').some((d) => d && fs.existsSync(path.join(d, c.command)));
}

export function getState(dir) {
  rootCache.clear();
  const p = ensureHome();
  const cfg = loadClaude();
  const cat = loadCatalog();
  if (adopt(cat, cfg)) withLock(p.catalog, () => { const c = loadCatalog(); if (adopt(c, cfg)) writeJson(p.catalog, c); });

  const byKey = new Map();
  for (const raw of Object.keys(cfg.projects ?? {})) {
    if (!fs.existsSync(raw)) continue;
    const key = projectKey(raw);
    if (byKey.has(key)) continue;
    byKey.set(key, cfg.projects[key] ?? {});
  }
  const key = dir ? checkProject(dir) : null;
  if (key && !byKey.has(key)) byKey.set(key, cfg.projects?.[key] ?? {});

  const user = cfg.mcpServers ?? {};
  const active = (proj, n) => (Object.hasOwn(user, n) || Object.hasOwn(proj.mcpServers ?? {}, n)) && !proj.disabledMcpServers?.includes(n);
  const names = Object.keys(cat.servers).sort((a, b) => a.localeCompare(b, 'de'));
  const current = key ? byKey.get(key) : {};

  const connectors = new Set(cfg.claudeAiMcpEverConnected ?? []);
  for (const pr of byKey.values()) for (const n of pr.disabledMcpServers ?? []) if (isConnector(n)) connectors.add(n);

  return {
    project: key,
    projectsDir: projectsDir(),
    projects: [...byKey].map(([k, v]) => ({ path: k, active: names.filter((n) => active(v, n)).length })).sort((a, b) => a.path.localeCompare(b.path, 'de')),
    servers: names.map((name) => {
      const e = cat.servers[name];
      return {
        name, group: e.group ?? '', source: e.source, test: e.test,
        config: mask(e.config),
        always: Object.hasOwn(user, name),
        on: key ? active(current, name) : false,
        usedIn: [...byKey].filter(([, v]) => active(v, name)).map(([k]) => k),
        missing: commandMissing(e.config) ? e.config.command : undefined,
      };
    }),
    templates: (cat.templates ?? []).map((t) => ({ dir: t.dir, names: t.names, deep: !!t.deep })),
    connectors: [...connectors].sort().map((name) => ({ name, on: !current.disabledMcpServers?.includes(name) })),
    files: { catalog: p.catalog, backups: p.backups, claude: p.claude },
  };
}

/** Übernimmt alle globalen MCPs in den Katalog und schaltet sie überall aus. */
export function migrate() {
  const names = Object.keys(loadClaude().mcpServers ?? {});
  if (names.length) setAlways(names, false);
  return names;
}
