// Everything that differs between Linux, macOS and Windows. The last two are experimental.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const WINDOWS = process.platform === 'win32';
export const MAC = process.platform === 'darwin';

/** One spelling per folder: forward slashes and an upper-case drive letter on Windows, unchanged elsewhere. */
export const slashes = (p, windows = WINDOWS) => (windows ? p.replaceAll('\\', '/').replace(/^[a-z]:/, (d) => d.toUpperCase()) : p);
const fold = (p, windows) => (windows ? slashes(p, true).toLowerCase() : p);

/**
 * The key under which Claude Code already knows a folder. On Windows it may be written with "\" or "/";
 * an entry that Claude Code itself has used wins over one that only holds MCPs.
 */
export function projectEntry(projects = {}, key, windows = WINDOWS) {
  if (!windows) return key;
  const own = (k) => Object.keys(projects[k]).every((n) => n === 'mcpServers' || n === 'disabledMcpServers');
  const hits = Object.keys(projects).filter((k) => fold(k, true) === fold(key, true));
  return hits.find((k) => !own(k)) ?? hits[0] ?? key;
}

export function openBrowser(url) {
  const [cmd, args] = WINDOWS ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : [MAC ? 'open' : 'xdg-open', [url]];
  spawn(cmd, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
}

/** Full path of a program, or null. Windows also tries the endings from PATHEXT (npx is npx.cmd there). */
export function findProgram(command) {
  const names = WINDOWS && !path.extname(command) ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').map((e) => command + e.toLowerCase()) : [command];
  const dirs = /[\\/]/.test(command) ? [''] : (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const d of dirs) for (const n of names) {
    const file = d ? path.join(d, n) : n;
    if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
  }
  return null;
}

/** Claude Code on Windows starts npx through "cmd /c". */
export const wrapNpx = (config, windows = WINDOWS) => (windows && config.command === 'npx' ? { ...config, command: 'cmd', args: ['/c', 'npx', ...config.args] } : config);
export const programOf = (config) => (/^cmd(\.exe)?$/i.test(config.command ?? '') && /^\/c$/i.test(config.args?.[0] ?? '') && config.args[1] ? config.args[1] : config.command);

// Node does not start .cmd files directly. Quoting follows the rules of cmd.exe.
const META = /([()\][%!^"`<>&|;, *?])/g;
const quoteArg = (a) => `"${a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`.replace(META, '^$1');
export const cmdLine = (file, args) => `"${[`"${file}"`, ...args.map(quoteArg)].join(' ')}"`;

export function start(command, args, options) {
  if (!WINDOWS) return spawn(command, args, { ...options, detached: true });
  const file = findProgram(command) ?? command;
  if (/\.(cmd|bat)$/i.test(file)) return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmdLine(path.normalize(file), args)], { ...options, windowsHide: true, windowsVerbatimArguments: true });
  return spawn(file, args, { ...options, windowsHide: true });
}

/** Ends a program started with start(), including everything it started itself. */
export function stop(child) {
  if (!child.pid) return;
  if (WINDOWS) { spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill()); return; }
  const kill = (s) => { try { process.kill(-child.pid, s); } catch { /* already gone */ } };
  kill('SIGTERM');
  setTimeout(() => kill('SIGKILL'), 2000).unref();
}

export const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Atomic replace. Windows refuses while another program has the file open for a moment. */
export function replaceFile(tmp, target) {
  for (let n = 0; ; n++) {
    try { fs.renameSync(tmp, target); return; } catch (e) {
      if (!WINDOWS || n >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
      sleep(50);
    }
  }
}
