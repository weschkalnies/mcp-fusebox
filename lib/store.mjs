// Catalog and write access to the Claude Code configuration.
//
// An MCP is active in a project when it is registered globally ("user scope") or in the
// project ("local scope") and not listed in disabledMcpServers of the project.
// Everything else only sits in the catalog, which Claude Code does not know.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { paths, UserError, getSettings, tr, VERSION } from './settings.mjs';
import { WINDOWS, findProgram, programOf, projectEntry, replaceFile, slashes, sleep } from './platform.mjs';

const HOME = os.homedir();

export { paths, UserError };
const MASK = '••••••';
const KEEP_BACKUPS = 40;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clone = (v) => structuredClone(v);
const isConnector = (name) => name.startsWith('claude.ai ');

function readJson(file, fallback) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw e;
  }
  try { return JSON.parse(text); } catch { throw new UserError(tr('{file} is not valid JSON. Nothing was changed.', { file })); }
}

function writeJson(file, data) {
  let target = file;
  try { target = fs.realpathSync(file); } catch { /* new file */ }
  const tmp = `${target}.tmp.${process.pid}.${Math.random().toString(16).slice(2)}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    replaceFile(tmp, target);
  } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}

// The same lock Claude Code uses itself: a folder "<file>.lock".
function withLock(file, fn) {
  let real = file;
  try { real = fs.realpathSync(file); } catch { /* new file */ }
  const lock = `${real}.lock`;
  const until = Date.now() + 8000;
  for (;;) {
    try { fs.mkdirSync(lock); break; } catch (e) {
      if (e.code !== 'EEXIST' && !(WINDOWS && e.code === 'EPERM')) throw e; // EPERM: the old lock is just being deleted
      const age = Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (age > 15000) { fs.rmSync(lock, { recursive: true, force: true }); continue; }
      if (Date.now() > until) throw new UserError(tr('The Claude configuration is locked right now. Please try again.'));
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

// ---------- Projects ----------
const rootCache = new Map();
/** Claude Code stores local MCPs under the Git root, or under the folder itself without Git. */
export function projectKey(dir) {
  let abs = path.resolve(dir);
  if (rootCache.has(abs)) return rootCache.get(abs);
  let key = abs;
  for (let d = abs; ; d = path.dirname(d)) {
    const st = fs.statSync(path.join(d, '.git'), { throwIfNoEntry: false });
    if (st?.isDirectory()) { key = d; break; }
    if (st?.isFile()) { // worktree or submodule
      key = d;
      try {
        const common = execFileSync('git', ['-C', d, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
        if (path.basename(common) === '.git') key = path.dirname(common);
      } catch { /* stays d */ }
      break;
    }
    if (d === path.dirname(d)) break;
  }
  key = slashes(key);
  rootCache.set(abs, key);
  return key;
}

function checkProject(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new UserError(tr('Please enter a full folder path.'));
  if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new UserError(tr('Folder not found: {dir}', { dir }));
  return projectKey(dir);
}

const projectOf = (cfg, key) => ((cfg.projects ??= {})[projectEntry(cfg.projects, key)] ??= {});
const lookUp = (cfg, key) => cfg.projects?.[projectEntry(cfg.projects, key)];

// ---------- Backups ----------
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
    writeJson(original, takeSnapshot(cfg, ['Original state']));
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

/** Dates are stored in UTC and shown in local time. Version 1.0.1 and older wrote "2026-12-30 14:09". */
function localDate(vars) {
  if (!vars?.date) return vars;
  const date = new Date(/^[\d-]+ [\d:]+$/.test(vars.date) ? `${vars.date.replace(' ', 'T')}Z` : vars.date);
  return { ...vars, date: date.toLocaleString(getSettings().language, { dateStyle: 'medium', timeStyle: 'short' }) };
}

export function listSnapshots() {
  const { backups } = ensureHome();
  return fs.readdirSync(backups)
    .filter((f) => f === 'original.json' || /^\d{4}-.*\.json$/.test(f))
    .map((f) => {
      const s = readJson(path.join(backups, f));
      return { id: f.slice(0, -5), at: s.at, reason: Array.isArray(s.reason) ? tr(s.reason[0], localDate(s.reason[1])) : s.reason, always: Object.keys(s.user), projects: Object.keys(s.projects).length };
    })
    .sort((a, b) => (b.id === 'original') - (a.id === 'original') || b.at.localeCompare(a.at));
}

// ---------- Reading and changing ----------
const loadCatalog = () => readJson(paths().catalog, { version: 1, servers: {} });
const loadClaude = () => readJson(paths().claude, {});

/** Adopts MCPs that were added without this tool ("claude mcp add") into the catalog. */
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

/** The only place that writes: lock, read fresh, back up, change, replace atomically. */
function change(reason, fn) {
  const p = ensureHome();
  return withLock(p.catalog, () => withLock(p.claude, () => {
    const cfg = loadClaude();
    const cat = loadCatalog();
    adopt(cat, cfg);
    const before = JSON.stringify(cfg);
    const orig = clone(cfg);
    const result = fn(cfg, cat);
    // Catalog first, so a configuration is never missing in both places.
    writeJson(p.catalog, cat);
    if (JSON.stringify(cfg) !== before) {
      saveSnapshot(orig, reason);
      writeJson(p.claude, cfg);
    }
    return result;
  }));
}

const known = (cat, name) => {
  if (!Object.hasOwn(cat.servers, name)) throw new UserError(tr('“{name}” is not in the catalog.', { name }));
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
      // Remember a project entry that differs from the catalog.
      const current = proj.mcpServers[name];
      if (same(current, entry.config)) delete entry.overrides?.[key];
      else (entry.overrides ??= {})[key] = clone(current);
      delete proj.mcpServers[name];
    }
    if (!isUser) on = true; // without a global entry there is nothing to disable
  }
  const rest = without(proj.disabledMcpServers, name);
  if (!on) rest.push(name);
  if (rest.length || proj.disabledMcpServers) proj.disabledMcpServers = rest;
}

export function setInProject(dir, names, on) {
  const key = checkProject(dir);
  change([on ? 'On: {names} in {dir}' : 'Off: {names} in {dir}', { names: names.join(', '), dir: key }], (cfg, cat) => names.forEach((n) => switchOne(cfg, cat, key, n, on)));
  return key;
}

export function setAlways(names, on) {
  change([on ? 'Always on: {names}' : 'No longer always on: {names}', { names: names.join(', ') }], (cfg, cat) => {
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
  if (typeof name !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(name) || name === '__proto__') throw new UserError(tr('The name may only contain letters, digits, - and _.'));
}

export function validateConfig(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) throw new UserError(tr('The configuration must be a JSON object.'));
  const strMap = (v) => v === undefined || (v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'string'));
  const type = c.type ?? 'stdio';
  if (type === 'stdio') {
    if (typeof c.command !== 'string' || !c.command) throw new UserError(tr('“command” is missing.'));
    if (c.args !== undefined && !(Array.isArray(c.args) && c.args.every((a) => typeof a === 'string'))) throw new UserError(tr('“args” must be a list of strings.'));
  } else if (['http', 'sse', 'ws'].includes(type)) {
    if (typeof c.url !== 'string' || !/^(https?|wss?):\/\//.test(c.url)) throw new UserError(tr('A valid “url” is missing.'));
  } else throw new UserError(tr('Unknown type “{type}”.', { type }));
  if (!strMap(c.env) || !strMap(c.headers)) throw new UserError(tr('“env” and “headers” may only contain strings.'));
}

export function addServer(name, config, { group = '', source } = {}) {
  validateName(name);
  validateConfig(config);
  change(['Added to catalog: {name}', { name }], (_cfg, cat) => {
    if (Object.hasOwn(cat.servers, name)) throw new UserError(tr('“{name}” already exists.', { name }));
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
      if (v !== MASK && v.includes(MASK[0])) throw new UserError(tr('Please replace the dots in “{name}” completely.', { name: n }));
      if (v !== MASK) continue;
      if (old[k]?.[n] === undefined) throw new UserError(tr('Please enter a value for “{name}”.', { name: n }));
      c[k][n] = old[k][n];
    }
  }
  return c;
}

/** Returns the projects that keep their own entry because it differs from the catalog. */
export function updateServer(name, { config, group }) {
  if (config) validateConfig(config);
  return change(['Edited: {name}', { name }], (cfg, cat) => {
    const entry = known(cat, name);
    if (group !== undefined) entry.group = String(group).trim().slice(0, 60);
    if (!config) return [];
    const old = entry.config;
    const next = unmask(config, old);
    if (same(old, next)) return [];
    entry.config = next;
    delete entry.test;
    if (cfg.mcpServers && Object.hasOwn(cfg.mcpServers, name)) cfg.mcpServers[name] = clone(next);
    for (const p of Object.values(cfg.projects ?? {})) {
      if (same(p.mcpServers?.[name], old)) p.mcpServers[name] = clone(next); // project entries that differ stay
    }
    const own = [...Object.entries(entry.overrides ?? {}), ...Object.entries(cfg.projects ?? {}).map(([k, p]) => [k, p.mcpServers?.[name]])];
    return [...new Set(own.filter(([, c]) => c && !same(c, next)).map(([k]) => k))];
  });
}

export const listConfigs = () => Object.entries(loadCatalog().servers).map(([name, e]) => ({ name, config: e.config, source: e.source }));

/** Replaces an argument wherever this MCP is registered (catalog, global, projects). */
export function replaceArg(name, from, to, reason) {
  change(reason, (cfg, cat) => {
    const entry = known(cat, name);
    const all = [entry.config, ...Object.values(entry.overrides ?? {}), cfg.mcpServers?.[name], ...Object.values(cfg.projects ?? {}).map((p) => p.mcpServers?.[name])];
    for (const c of all) if (c?.args) c.args = c.args.map((a) => (a === from ? to : a));
    delete entry.test;
  });
}

export function removeServer(name) {
  change(['Removed: {name}', { name }], (cfg, cat) => {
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

// ---------- Templates ----------
const MAX_DEPTH = 10;
const MAX_FOLDERS = 1000; // every folder is an entry in ~/.claude.json
const TOOL_DIR = /^(\..*|node_modules|__pycache__|site-packages|s?venv([-_.].*)?|dist|build|target|vendor)$/;
const OWN_KEYS = new Set(['mcpServers', 'disabledMcpServers']);

/**
 * Folders a template applies to: Map(project -> parent folder), plus the folders read on the way.
 * "deep" covers all subfolders except technical ones. In Git repositories the root is enough
 * because Claude Code uses its entry in the whole repository.
 */
function scan(cfg, { dir, deep }) {
  const found = new Map();
  const walked = [];
  const below = (p, d) => p.startsWith(`${d}/`);
  // Entries made by this tool do not say whether Claude was ever used there.
  const used = Object.entries(cfg.projects ?? {}).filter(([, v]) => Object.keys(v).some((k) => !OWN_KEYS.has(k))).map(([k]) => k);
  const walk = (d, depth) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    walked.push(d);
    for (const e of entries) {
      if (found.size >= MAX_FOLDERS) return;
      if (!e.isDirectory() || TOOL_DIR.test(e.name)) continue;
      const child = slashes(path.join(d, e.name));
      if (fs.existsSync(path.join(child, 'pyvenv.cfg'))) continue;
      found.set(child, d);
      if (deep && depth < MAX_DEPTH && !fs.existsSync(path.join(child, '.git'))) walk(child, depth + 1);
    }
  };
  walk(dir, 1);
  for (const p of used) {
    if (!below(slashes(p), dir) || !fs.existsSync(p)) continue;
    const key = projectKey(p);
    if (below(key, dir) && !found.has(key)) found.set(key, null);
  }
  return { found, walked };
}

function applyTo(cfg, cat, template, keys) {
  for (const key of keys) for (const n of template.names) if (Object.hasOwn(cat.servers, n)) switchOne(cfg, cat, key, n, true);
}

export function saveTemplate(rawDir, names, { existing = false, deep = false } = {}) {
  if (typeof rawDir !== 'string') throw new UserError(tr('Please enter a full folder path.'));
  const dir = slashes(path.resolve(rawDir.trim().replace(/^~(?=[\\/]|$)/, HOME) || '-'));
  if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new UserError(tr('Folder not found: {dir}', { dir }));
  rootCache.clear();
  const root = projectKey(dir);
  if (root !== dir || fs.existsSync(path.join(dir, '.git'))) throw new UserError(tr('{dir} is a Git repository. All its subfolders share the same MCPs. Turn them on in that project directly.', { dir: root }));
  const count = change(['Template for {dir}', { dir }], (cfg, cat) => {
    names.forEach((n) => known(cat, n));
    const { found, walked } = scan(cfg, { dir, deep });
    if (deep && found.size >= MAX_FOLDERS) throw new UserError(tr('{dir} has more than {max} subfolders. Choose a smaller folder or leave out “Include all subfolders”.', { dir, max: MAX_FOLDERS }));
    let t = (cat.templates ??= []).find((x) => x.dir === dir);
    if (!t) cat.templates.push(t = { dir });
    // Existing folders count as known, even when "deep" is added later.
    Object.assign(t, { deep, names: [...new Set(names)], seen: [...new Set([...(t.seen ?? []), ...found.keys()])], walked });
    if (existing) applyTo(cfg, cat, t, found.keys());
    return existing ? found.size : 0;
  });
  return { dir, count };
}

export function removeTemplate(dir) {
  change(['Template removed: {dir}', { dir }], (_cfg, cat) => { cat.templates = (cat.templates ?? []).filter((t) => t.dir !== slashes(dir)); });
}

/** Applies templates to new projects, exactly once each. Turning something off later sticks. */
export function applyTemplates() {
  rootCache.clear();
  const now = loadClaude();
  if (!(loadCatalog().templates ?? []).some((t) => { const seen = new Set(t.seen); return [...scan(now, t).found.keys()].some((k) => !seen.has(k)); })) return [];
  const done = [];
  change(['Template in a new project'], (cfg, cat) => {
    for (const t of cat.templates ?? []) {
      if (!fs.existsSync(t.dir)) continue; // drive not mounted: forget nothing
      const { found, walked } = scan(cfg, t);
      const seen = new Set(t.seen);
      const before = new Set(t.walked ?? [t.dir]);
      const keys = [];
      for (const [key, parent] of found) {
        if (seen.has(key)) continue;
        // When an old folder is searched for the first time, its content is not new.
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

/** All folders where a new project can show up. */
export function templateDirs() {
  const cfg = loadClaude();
  return [...new Set((loadCatalog().templates ?? []).flatMap((t) => scan(cfg, t).walked))];
}

/** Restores MCP entries only. History, projects and settings stay untouched. */
export function restore(id) {
  if (!/^(original|\d{4}-[\dTZx-]+)$/.test(id)) throw new UserError(tr('There is no such backup.'));
  const file = path.join(paths().backups, `${id}.json`);
  if (!fs.existsSync(file)) throw new UserError(tr('There is no such backup.'));
  const snap = readJson(file);
  change(id === 'original' ? ['Restore original state'] : ['Restore backup from {date}', { date: snap.at }], (cfg, cat) => {
    cfg.mcpServers = clone(snap.user);
    for (const key of new Set([...Object.keys(cfg.projects ?? {}), ...Object.keys(snap.projects)])) {
      const want = snap.projects[key];
      if (!want && !cfg.projects?.[key]) continue;
      const proj = ((cfg.projects ??= {})[key] ??= {});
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
  return (dir && lookUp(cfg, projectKey(dir))?.mcpServers?.[name]) || known(cat, name).config;
}

function commandMissing(c) {
  if ((c.type ?? 'stdio') !== 'stdio' || c.command.includes('$')) return false;
  return !findProgram(programOf(c));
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
    byKey.set(key, lookUp(cfg, key) ?? {});
  }
  const key = dir ? checkProject(dir) : null;
  if (key && !byKey.has(key)) byKey.set(key, lookUp(cfg, key) ?? {});

  const user = cfg.mcpServers ?? {};
  const active = (proj, n) => (Object.hasOwn(user, n) || Object.hasOwn(proj.mcpServers ?? {}, n)) && !proj.disabledMcpServers?.includes(n);
  const names = Object.keys(cat.servers).sort((a, b) => a.localeCompare(b, 'de'));
  const current = key ? byKey.get(key) : {};

  const connectors = new Set(cfg.claudeAiMcpEverConnected ?? []);
  for (const pr of byKey.values()) for (const n of pr.disabledMcpServers ?? []) if (isConnector(n)) connectors.add(n);

  return {
    project: key,
    version: VERSION,
    settings: getSettings(),
    projects: [...byKey].map(([k, v]) => ({ path: k, active: names.filter((n) => active(v, n)).length })).sort((a, b) => a.path.localeCompare(b.path, 'de')),
    servers: names.map((name) => {
      const e = cat.servers[name];
      return {
        name, group: e.group ?? '', source: e.source, test: e.test,
        config: mask(e.config),
        always: Object.hasOwn(user, name),
        on: key ? active(current, name) : false,
        usedIn: [...byKey].filter(([, v]) => active(v, name)).map(([k]) => k),
        missing: commandMissing(e.config) ? programOf(e.config) : undefined,
      };
    }),
    templates: (cat.templates ?? []).map((t) => ({ dir: t.dir, names: t.names, deep: !!t.deep })),
    connectors: [...connectors].sort().map((name) => ({ name, on: !current.disabledMcpServers?.includes(name) })),
    files: { catalog: p.catalog, backups: p.backups, claude: p.claude },
  };
}

/** Moves all global MCPs into the catalog and turns them off everywhere. */
export function migrate() {
  const names = Object.keys(loadClaude().mcpServers ?? {});
  if (names.length) setAlways(names, false);
  return names;
}
