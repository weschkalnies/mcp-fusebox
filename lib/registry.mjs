// MCP directory: the GitHub MCP Registry (https://github.com/mcp), sorted by GitHub stars.
import fs from 'node:fs';
import path from 'node:path';
import { paths, UserError, tr } from './settings.mjs';
import { wrapNpx } from './platform.mjs';
import { categorize } from './categories.mjs';
import { loadExtras } from './extras.mjs';

const API = 'https://api.mcp.github.com/v0.1/servers';
const MAX_AGE = 24 * 3600 * 1000;
const FORMAT = 2; // of the cache file; older ones are loaded again
const RECOMMENDED = [
  'io.github.upstash/context7', 'microsoft/playwright-mcp', 'io.github.ChromeDevTools/chrome-devtools-mcp', 'io.github.github/github-mcp-server',
  'oraios/serena', 'com.figma.mcp/mcp', 'firecrawl/firecrawl-mcp-server', 'makenotion/notion-mcp-server',
  'com.supabase/mcp', 'io.github.getsentry/sentry-mcp', 'com.stripe/mcp', 'com.atlassian/atlassian-mcp-server',
];
let cache = null; // { at, complete, items }
let loading = null;
let lastError = null;
const file = () => path.join(paths().home, 'registry-cache.json');

function slim({ server: s }) {
  const gh = s._meta?.['io.modelcontextprotocol.registry/publisher-provided']?.github ?? {};
  const title = s.title || gh.displayName || s.name.split('/').pop();
  return {
    id: s.name, title, description: s.description ?? '',
    categories: categorize({ title, id: s.name, description: s.description, topics: gh.topics }),
    stars: gh.stargazerCount ?? null, owner: gh.nameWithOwner?.split('/')[0] ?? s.name.split('/')[0],
    avatar: gh.ownerAvatarUrl?.startsWith('https://avatars.githubusercontent.com/') ? gh.ownerAvatarUrl : null,
    link: [s.repository?.url, s.websiteUrl].find((u) => /^https:\/\//.test(u ?? '')) ?? null,
    packages: s.packages ?? [], remotes: s.remotes ?? [],
  };
}

async function fetchPage(cursor, limit = 100) {
  const url = new URL(API);
  url.searchParams.set('limit', String(limit));
  if (cursor) url.searchParams.set('cursor', cursor);
  const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return res.json();
}

/** The registry sometimes rejects a cursor it has just handed out. A different page size yields another, valid one. */
async function nextPage(cursor, previous) {
  try { return await fetchPage(cursor); } catch (e) {
    if (e.status !== 400 || !cursor) throw e;
    for (const limit of [97, 83, 61]) {
      try { return await fetchPage((await fetchPage(previous, limit)).metadata?.nextCursor); } catch (again) { if (again.status !== 400) throw again; }
    }
    throw e;
  }
}

export async function load() {
  const extras = await loadExtras();
  const items = new Map();
  let cursor;
  let previous;
  for (let page = 0; page < 60; page++) {
    const data = await nextPage(cursor, previous);
    for (const s of data.servers) items.set(s.server.name, slim(s));
    previous = cursor;
    cursor = data.metadata?.nextCursor;
    if (!cache?.complete) cache = { at: Date.now(), complete: false, items: merge(items, extras) };
    if (!cursor) break;
  }
  cache = { format: FORMAT, at: Date.now(), complete: true, items: merge(items, extras) };
  fs.mkdirSync(paths().home, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file(), JSON.stringify(cache), { mode: 0o600 });
}

/** Our additions step back as soon as the registry lists the same repository. */
function merge(items, extras) {
  const list = [...items.values()];
  const repo = (link) => link?.toLowerCase().replace(/(\.git)?\/?$/, '');
  const known = new Set(list.map((i) => repo(i.link)));
  return [...list, ...extras.filter((e) => !known.has(repo(e.link)))];
}

async function ready() {
  if (!cache) { try { cache = JSON.parse(fs.readFileSync(file(), 'utf8')); if (cache.format !== FORMAT) cache.complete = false; } catch { /* no cache yet */ } }
  if (!loading && (!cache?.complete || Date.now() - cache.at > MAX_AGE)) {
    lastError = null;
    loading = load().catch((e) => { lastError = e; }).finally(() => { loading = null; });
  }
  while (!cache && loading) await Promise.race([loading, new Promise((r) => setTimeout(r, 100))]);
  if (!cache) throw new UserError(tr('The MCP directory cannot be reached ({reason}).', { reason: lastError?.message ?? '?' }));
}

const view = (i) => ({ ...i, packages: undefined, remotes: undefined, variants: variants(i), suggestedName: suggestName(i) });

export async function search(q = '', offset = 0, category = '', limit = 48) {
  await ready();
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const rank = (i) => (words.every((w) => `${i.title} ${i.id}`.toLowerCase().includes(w)) ? 0 : 1);
  let hits = cache.items.filter((i) => { const t = `${i.title} ${i.id} ${i.description}`.toLowerCase(); return words.every((w) => t.includes(w)) && (!category || i.categories?.includes(category)); });
  hits.sort((a, b) => (words.length ? rank(a) - rank(b) : 0) || (b.stars ?? -1) - (a.stars ?? -1));
  return {
    total: hits.length, complete: cache.complete, loading: !!loading,
    items: hits.slice(offset, offset + limit).map(view),
    recommended: words.length || category || offset ? [] : RECOMMENDED.map((id) => cache.items.find((i) => i.id === id)).filter(Boolean).map(view),
  };
}

export async function find(id) {
  await ready();
  const item = cache.items.find((i) => i.id === id);
  if (!item) throw new UserError(tr('This MCP is not in the directory.'));
  return view(item);
}

export async function packagesOf(id) {
  await ready();
  return cache.items.find((i) => i.id === id)?.packages ?? [];
}

function suggestName(i) {
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^|-)(mcp|server)(?=-|$)/g, '').replace(/^-+|-+$/g, '').slice(0, 40);
  return slug(i.title) || slug(i.id.split('/').pop()) || slug(i.owner) || 'mcp';
}

// ---------- Directory entry -> Claude configuration ----------
// Placeholders are written as {{id}} and filled in when installing.
function fieldCollector() {
  const fields = new Map();
  const add = (name, meta = {}) => {
    const old = fields.get(name);
    fields.set(name, {
      name, description: old?.description || meta.description || '', required: !!(old?.required || meta.isRequired),
      secret: !!(old?.secret || meta.isSecret), default: old?.default ?? meta.default ?? '', choices: meta.choices ?? old?.choices,
    });
    return `{{${name}}}`;
  };
  // "Bearer {TOKEN}" -> separate fields; without a pattern the whole value is asked for.
  const value = (name, meta) => {
    if (typeof meta.value !== 'string') return add(name, meta);
    return meta.value.replace(/\{([A-Za-z_][\w-]*)\}/g, (_, v) => add(v, { isRequired: meta.isRequired, isSecret: meta.isSecret, ...meta.variables?.[v] }));
  };
  return { fields, value };
}

function argList(args = [], col) {
  const out = [];
  for (const [i, a] of args.entries()) {
    if (a.value === undefined && !a.isRequired && a.default === undefined) continue; // optional: can be added later in the editor
    const label = a.valueHint || a.name || 'argument';
    if (a.type === 'named') {
      // Some entries write "--from" and its value as two separate arguments.
      const valueFollows = args[i + 1]?.type === 'positional' && args[i + 1].value !== undefined;
      if (a.value === undefined && a.default === undefined && (a.format === 'boolean' || valueFollows)) { out.push(a.name); continue; }
      const v = col.value(label.replace(/^-+/, ''), a);
      out.push(...(v === '' ? [a.name] : [a.name, v]));
    } else out.push(col.value(label, a));
  }
  return out;
}

const RUNNERS = { npm: 'npx', pypi: 'uvx', oci: 'docker' };

export function variants(item, windows) {
  const list = [];
  for (const r of item.remotes) {
    const type = { 'streamable-http': 'http', http: 'http', sse: 'sse' }[r.type];
    if (!type || !r.url) continue;
    const col = fieldCollector();
    const config = { type, url: col.value('url', { value: r.url, variables: r.variables, isRequired: true }) };
    const headers = Object.fromEntries((r.headers ?? []).map((h) => [h.name, col.value(h.name, { ...h, variables: { ...r.variables, ...h.variables } })]));
    if (Object.keys(headers).length) config.headers = headers;
    let host = '';
    try { host = ` (${new URL(r.url.replace(/[{}]/g, '')).host}${item.remotes.length > 1 ? new URL(r.url.replace(/[{}]/g, '')).pathname : ''})`; } catch { /* the address is a placeholder */ }
    list.push({ label: `${tr('Online service')}${host}`, config, fields: [...col.fields.values()] });
  }
  for (const p of item.packages) {
    const command = RUNNERS[p.registryType];
    if (!command || !p.identifier || (p.transport?.type ?? 'stdio') !== 'stdio') continue;
    const col = fieldCollector();
    const runtime = argList(p.runtimeArguments, col);
    const own = argList(p.packageArguments, col);
    const env = Object.fromEntries((p.environmentVariables ?? []).map((e) => [e.name, col.value(e.name, e)]));
    const version = p.version?.replace(/^v(?=\d)/, '');
    let args;
    if (command === 'npx') args = [...new Set(['-y', ...runtime.filter((a) => a !== '--yes')]), version ? `${p.identifier}@${version}` : p.identifier, ...own];
    else if (command === 'uvx') args = runtime.includes('--from') ? [...runtime.filter((a) => a !== `${p.identifier}@${version}`), ...own] : [...runtime, version ? `${p.identifier}@${version}` : p.identifier, ...own];
    else {
      const image = p.identifier.includes(':') || !p.version ? p.identifier : `${p.identifier}:${p.version}`;
      const base = runtime[0] === 'run' ? runtime : ['run', '-i', '--rm', ...runtime];
      // Move "-e NAME=<input>" to env so keys do not show up in the command line.
      base.forEach((a, n) => {
        const m = base[n - 1] === '-e' && /^(\w+)=(.*\{\{.*)$/.exec(a);
        if (m) { base[n] = m[1]; env[m[1]] = m[2]; }
      });
      const flags = Object.keys(env).filter((n) => !base.some((a) => a === n || a.startsWith(`${n}=`))).flatMap((n) => ['-e', n]);
      args = [...base.filter((a) => a !== image), ...flags, image, ...own];
    }
    const config = { type: 'stdio', command, args, ...(Object.keys(env).length && { env }) };
    list.push({ label: tr('Local with {command}', { command }), config: wrapNpx(config, windows), fields: [...col.fields.values()] });
  }
  return list;
}

export function fill(variant, values = {}) {
  const get = (n) => String(values[n] ?? '').trim();
  for (const f of variant.fields) if (f.required && !get(f.name)) throw new UserError(tr('Please enter a value for “{name}”.', { name: f.name }));
  // Returns undefined when a placeholder was left empty.
  const sub = (s) => { let empty = false; const r = s.replace(/\{\{([^}]+)\}\}/g, (_, n) => { const v = get(n); if (!v) empty = true; return v; }); return empty ? undefined : r; };
  const map = (m) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, sub(v)]).filter(([, v]) => v !== undefined));
  const c = structuredClone(variant.config);
  if (c.url) c.url = sub(c.url);
  if (c.args) c.args = c.args.map(sub).filter((a) => a !== undefined);
  for (const k of ['env', 'headers']) if (c[k]) { c[k] = map(c[k]); if (!Object.keys(c[k]).length) delete c[k]; }
  // Docker: keep "-e NAME" only for variables that are set.
  if (c.command === 'docker') for (let i = c.args.length - 2; i >= 0; i--) {
    if (c.args[i] === '-e' && variant.config.env?.[c.args[i + 1]] !== undefined && !c.env?.[c.args[i + 1]]) c.args.splice(i, 2);
  }
  return c;
}
