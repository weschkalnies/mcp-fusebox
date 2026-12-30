// Startet bzw. kontaktiert einen MCP kurz, zählt die Tools und schätzt den Kontextbedarf.
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { UserError } from './store.mjs';

const TIMEOUT = 60000;
const PROTOCOL = '2025-06-18';
const expand = (s) => s.replace(/\$\{([A-Za-z_]\w*)(?::-([^}]*))?\}/g, (_, n, d) => process.env[n] ?? d ?? '');
const expandMap = (m = {}) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, expand(v)]));

function stdio(config, cwd, signal) {
  const child = spawn(expand(config.command), (config.args ?? []).map(expand), {
    cwd, env: { ...process.env, ...expandMap(config.env) }, stdio: ['pipe', 'pipe', 'pipe'], detached: true,
  });
  const waiting = new Map();
  let err = '';
  let dead = null;
  const fail = (e) => { dead = e; for (const w of waiting.values()) w.reject(e); waiting.clear(); };
  child.stderr.on('data', (d) => { err = (err + d).slice(-600); });
  child.stdin.on('error', () => {});
  child.on('error', (e) => fail(new UserError(e.code === 'ENOENT' ? `Programm nicht gefunden: ${config.command}` : e.message)));
  child.on('exit', (code) => fail(new UserError(`Der MCP hat sich beendet (Code ${code}). ${err.trim().split('\n').slice(-3).join(' ')}`.trim())));
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    let m; try { m = JSON.parse(line); } catch { return; }
    const w = waiting.get(m.id);
    if (!w || m.method) return;
    waiting.delete(m.id);
    m.error ? w.reject(new UserError(m.error.message)) : w.resolve(m.result);
  });
  const send = (o) => child.stdin.write(JSON.stringify(o) + '\n');
  signal.addEventListener('abort', () => fail(new UserError('Keine Antwort innerhalb von 60 Sekunden.')));
  return {
    request: (msg) => new Promise((resolve, reject) => { if (dead) return reject(dead); waiting.set(msg.id, { resolve, reject }); send(msg); }),
    notify: async (msg) => send(msg),
    close: () => {
      const kill = (s) => { try { process.kill(-child.pid, s); } catch { /* schon beendet */ } };
      if (child.pid) { kill('SIGTERM'); setTimeout(() => kill('SIGKILL'), 2000).unref(); }
    },
  };
}

function http(config, signal) {
  let session;
  const post = async (msg) => {
    const headers = { ...expandMap(config.headers), 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    if (session) headers['mcp-session-id'] = session;
    if (msg.method !== 'initialize') headers['mcp-protocol-version'] = PROTOCOL;
    let res;
    try { res = await fetch(expand(config.url), { method: 'POST', headers, body: JSON.stringify(msg), signal }); } catch (e) {
      throw new UserError(signal.aborted ? 'Keine Antwort innerhalb von 60 Sekunden.' : `Keine Verbindung: ${e.cause?.message ?? e.message}`);
    }
    session = res.headers.get('mcp-session-id') ?? session;
    if (res.status === 401 || res.status === 403) throw new UserError('Anmeldung nötig. Einschalten und dann in Claude Code mit /mcp anmelden.');
    if (!res.ok) throw new UserError(`Der Server antwortet mit HTTP ${res.status}.`);
    return res;
  };
  const done = (m) => { if (m.error) throw new UserError(m.error.message); return m.result; };
  return {
    request: async (msg) => {
      const res = await post(msg);
      if (!res.headers.get('content-type')?.includes('text/event-stream')) return done(await res.json());
      let buf = '';
      const decoder = new TextDecoder();
      for await (const chunk of res.body) {
        buf = (buf + decoder.decode(chunk, { stream: true })).replace(/\r\n/g, '\n');
        for (let i; (i = buf.indexOf('\n\n')) >= 0;) {
          const data = buf.slice(0, i).split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
          buf = buf.slice(i + 2);
          let m; try { m = JSON.parse(data); } catch { continue; }
          if (m.id === msg.id) return done(m);
        }
      }
      throw new UserError('Der Server hat die Verbindung ohne Antwort beendet.');
    },
    notify: async (msg) => { await (await post(msg)).body?.cancel(); },
    close: () => {},
  };
}

export async function probe(name, config, cwd) {
  const type = config.type ?? 'stdio';
  if (type !== 'stdio' && type !== 'http') throw new UserError(`Der Test unterstützt den Typ „${type}“ nicht.`);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT);
  const conn = type === 'stdio' ? stdio(config, cwd, ctl.signal) : http(config, ctl.signal);
  try {
    let id = 1;
    const init = await conn.request({ jsonrpc: '2.0', id: id++, method: 'initialize', params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'mcpm', version: '1.0.0' } } });
    await conn.notify({ jsonrpc: '2.0', method: 'notifications/initialized' });
    const tools = [];
    if (init.capabilities?.tools) {
      for (let cursor, page = 0; page < 50; page++) {
        const r = await conn.request({ jsonrpc: '2.0', id: id++, method: 'tools/list', params: cursor ? { cursor } : {} });
        tools.push(...r.tools);
        if (!(cursor = r.nextCursor)) break;
      }
    }
    // Beim Sitzungsstart lädt Claude Code Tool-Namen und (gekürzte) Server-Anweisungen.
    const start = tools.map((t) => `mcp__${name}__${t.name}\n`).join('').length + Math.min(init.instructions?.length ?? 0, 4096);
    return { ok: true, at: new Date().toISOString(), tools: tools.length, tokens: Math.round(start / 4), fullTokens: Math.round(JSON.stringify(tools).length / 4) };
  } catch (e) {
    if (e instanceof UserError) return { ok: false, at: new Date().toISOString(), error: e.message.slice(0, 500) };
    throw e;
  } finally { clearTimeout(timer); ctl.abort(); conn.close(); }
}
