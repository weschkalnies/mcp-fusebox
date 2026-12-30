import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as store from './store.mjs';
import { UserError, saveSettings, tr } from './settings.mjs';
import * as registry from './registry.mjs';
import { watchTemplates } from './watch.mjs';
import { pickFolder } from './pick.mjs';
import { probe } from './probe.mjs';
import { checkUpdates, applyUpdate } from './updates.mjs';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const FILES = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'], '/icon.svg': ['icon.svg', 'image/svg+xml'], '/i18n.js': ['i18n.js', 'text/javascript'], '/theme.js': ['theme.js', 'text/javascript'], '/icons.js': ['icons.js', 'text/javascript'], '/vendor/basecoat.css': ['vendor/basecoat.css', 'text/css'], '/vendor/albert-sans.woff2': ['vendor/albert-sans.woff2', 'font/woff2'] };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; font-src 'self'; img-src 'self' data: https://avatars.githubusercontent.com; form-action 'none'; base-uri 'none'; frame-ancestors 'none'";

const names = (v) => { if (!Array.isArray(v) || !v.length || !v.every((n) => typeof n === 'string')) throw new UserError(tr('An MCP name is missing.')); return v; };

const get = {
  '/api/state': (q) => store.getState(q.get('project') || undefined),
  '/api/registry': (q) => registry.search(q.get('q') ?? '', Math.max(0, Number(q.get('offset')) || 0), q.get('category') ?? ''),
  '/api/updates': () => checkUpdates(),
  '/api/snapshots': () => store.listSnapshots(),
};

const post = {
  '/api/switch': (b) => store.setInProject(b.project, names(b.names), b.on === true),
  '/api/always': (b) => store.setAlways(names(b.names), b.on === true),
  '/api/add': (b) => store.addServer(b.name, b.config, { group: String(b.group ?? '') }),
  '/api/update': (b) => ({ kept: store.updateServer(b.name, { config: b.config, group: b.group }) }),
  '/api/upgrade': (b) => applyUpdate(b.name),
  '/api/pick-folder': (b) => pickFolder(b.start),
  '/api/remove': (b) => store.removeServer(b.name),
  '/api/template': (b) => { const r = store.saveTemplate(b.dir, names(b.names), { existing: b.existing === true, deep: b.deep === true }); watcher?.sync(); return r; },
  '/api/template-remove': (b) => { store.removeTemplate(b.dir); watcher?.sync(); },
  '/api/settings': (b) => saveSettings(b),
  '/api/restore': (b) => store.restore(String(b.id)),
  '/api/test': async (b) => {
    const cwd = b.project && fs.existsSync(b.project) ? b.project : process.env.HOME;
    const result = await probe(b.name, store.getConfig(b.name, b.project), cwd);
    store.saveTest(b.name, result);
    return result;
  },
  '/api/install': async (b) => {
    const item = await registry.find(b.id);
    const variant = item.variants[b.variant];
    if (!variant) throw new UserError(tr('This MCP cannot be installed automatically.'));
    store.addServer(b.name, registry.fill(variant, b.values), { source: { id: item.id, link: item.link, avatar: item.avatar } });
  },
};

async function body(req) {
  let text = '';
  for await (const c of req) { text += c; if (text.length > 1e6) throw new UserError(tr('Invalid request.')); }
  try { return JSON.parse(text); } catch { throw new UserError(tr('Invalid request.')); }
}

let watcher = null;

export function createServer() {
  const server = http.createServer(async (req, res) => {
    const send = (code, data) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(JSON.stringify(data ?? null)); };
    try {
      // Other websites must not read or switch anything here (CSRF, DNS rebinding).
      const port = req.socket.localPort;
      const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
      if (!hosts.includes(req.headers.host)) return send(403, { error: 'Access denied.' });
      if (req.headers.origin && !hosts.some((h) => req.headers.origin === `http://${h}`)) return send(403, { error: 'Access denied.' });

      const url = new URL(req.url, `http://${req.headers.host}`);
      if (req.method === 'GET' && Object.hasOwn(FILES, url.pathname)) {
        const [file, type] = FILES[url.pathname];
        res.writeHead(200, { 'content-type': type.startsWith('font/') ? type : `${type}; charset=utf-8`, 'content-security-policy': CSP, 'cache-control': 'no-cache', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' });
        return res.end(fs.readFileSync(path.join(PUBLIC, file)));
      }
      if (req.method === 'GET' && Object.hasOwn(get, url.pathname)) return send(200, await get[url.pathname](url.searchParams));
      if (req.method === 'POST' && Object.hasOwn(post, url.pathname)) {
        if (!req.headers['content-type']?.startsWith('application/json')) return send(415, { error: 'JSON expected.' });
        return send(200, await post[url.pathname](await body(req)));
      }
      send(404, { error: 'Not found.' });
    } catch (e) {
      if (!(e instanceof UserError)) console.error(e);
      send(e instanceof UserError ? 400 : 500, { error: e.message });
    }
  });
  server.on('listening', () => { watcher = watchTemplates(); });
  server.on('close', () => { watcher?.close(); watcher = null; });
  return server;
}
