// Briefly starts or contacts an MCP, counts its tools and estimates the context it takes.
import readline from 'node:readline';
import { UserError, tr } from './settings.mjs';
import { start, stop } from './platform.mjs';

const TIMEOUT = 60000;
const PROTOCOL = '2025-06-18';
const expand = (s) => s.replace(/\$\{([A-Za-z_]\w*)(?::-([^}]*))?\}/g, (_, n, d) => process.env[n] ?? d ?? '');
const expandMap = (m = {}) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, expand(v)]));

function stdio(config, cwd, signal) {
  const child = start(expand(config.command), (config.args ?? []).map(expand), {
    cwd, env: { ...process.env, ...expandMap(config.env) }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const waiting = new Map();
  let err = '';
  let dead = null;
  const fail = (e) => { dead = e; for (const w of waiting.values()) w.reject(e); waiting.clear(); };
  child.stderr.on('data', (d) => { err = (err + d).slice(-600); });
  child.stdin.on('error', () => {});
  child.on('error', (e) => fail(new UserError(e.code === 'ENOENT' ? tr('Program not found: {command}', { command: config.command }) : e.message)));
  child.on('exit', (code) => fail(new UserError(`${tr('The MCP exited (code {code}).', { code })} ${err.trim().split('\n').slice(-3).join(' ')}`.trim())));
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    let m; try { m = JSON.parse(line); } catch { return; }
    const w = waiting.get(m.id);
    if (!w || m.method) return;
    waiting.delete(m.id);
    m.error ? w.reject(new UserError(m.error.message)) : w.resolve(m.result);
  });
  const send = (o) => child.stdin.write(JSON.stringify(o) + '\n');
  signal.addEventListener('abort', () => fail(new UserError(tr('No answer within 60 seconds.'))));
  return {
    request: (msg) => new Promise((resolve, reject) => { if (dead) return reject(dead); waiting.set(msg.id, { resolve, reject }); send(msg); }),
    notify: async (msg) => send(msg),
    close: () => stop(child),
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
      throw new UserError(signal.aborted ? tr('No answer within 60 seconds.') : tr('No connection: {reason}', { reason: e.cause?.message ?? e.message }));
    }
    session = res.headers.get('mcp-session-id') ?? session;
    if (res.status === 401 || res.status === 403) throw new UserError(tr('Sign-in required. Turn it on, then sign in with /mcp in Claude Code.'));
    if (!res.ok) throw new UserError(tr('The server answers with HTTP {status}.', { status: res.status }));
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
      throw new UserError(tr('The server closed the connection without an answer.'));
    },
    notify: async (msg) => { await (await post(msg)).body?.cancel(); },
    close: () => {},
  };
}

export async function probe(name, config, cwd) {
  const type = config.type ?? 'stdio';
  if (type !== 'stdio' && type !== 'http') throw new UserError(tr('Measuring does not support the type “{type}”.', { type }));
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT);
  const conn = type === 'stdio' ? stdio(config, cwd, ctl.signal) : http(config, ctl.signal);
  try {
    let id = 1;
    const init = await conn.request({ jsonrpc: '2.0', id: id++, method: 'initialize', params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'mcp-fusebox', version: '1.0.0' } } });
    await conn.notify({ jsonrpc: '2.0', method: 'notifications/initialized' });
    const tools = [];
    if (init.capabilities?.tools) {
      for (let cursor, page = 0; page < 50; page++) {
        const r = await conn.request({ jsonrpc: '2.0', id: id++, method: 'tools/list', params: cursor ? { cursor } : {} });
        tools.push(...r.tools);
        if (!(cursor = r.nextCursor)) break;
      }
    }
    // At session start Claude Code loads tool names and (truncated) server instructions.
    const start = tools.map((t) => `mcp__${name}__${t.name}\n`).join('').length + Math.min(init.instructions?.length ?? 0, 4096);
    return { ok: true, at: new Date().toISOString(), tools: tools.length, tokens: Math.round(start / 4), fullTokens: Math.round(JSON.stringify(tools).length / 4) };
  } catch (e) {
    if (e instanceof UserError) return { ok: false, at: new Date().toISOString(), error: e.message.slice(0, 500) };
    throw e;
  } finally { clearTimeout(timer); ctl.abort(); conn.close(); }
}
