// Starts the interface at login: systemd and a start menu entry on Linux, launchd on macOS, a Run entry on Windows.
// Paths are resolved when it is set up.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UserError, paths, tr } from './settings.mjs';
import { MAC, sleep } from './platform.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = os.homedir();
const SCRIPT = path.join(ROOT, 'bin', 'fusebox.mjs');
const LABEL = 'mcp-fusebox';
const SERVICE = path.join(process.env.XDG_CONFIG_HOME || path.join(HOME, '.config'), 'systemd/user/fusebox.service');
const DESKTOP = path.join(process.env.XDG_DATA_HOME || path.join(HOME, '.local/share'), 'applications/fusebox.desktop');
const quote = (s) => `"${s.replace(/[\\"]/g, '\\$&').replace(/%/g, '%%')}"`;
const quiet = (cmd, args) => execFileSync(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
const systemctl = (...args) => quiet('systemctl', ['--user', ...args]);

function nodePath() {
  // The system Node survives version switches by fnm or nvm.
  for (const node of MAC ? ['/opt/homebrew/bin/node', '/usr/local/bin/node'] : ['/usr/bin/node']) {
    try { if (parseInt(execFileSync(node, ['--version'], { encoding: 'utf8' }).slice(1), 10) >= 22) return node; } catch { /* not there */ }
  }
  return process.execPath;
}

export function files(port) {
  const url = `http://127.0.0.1:${port}/`;
  // npx and uvx must be found for "Measure".
  const dirs = [path.join(HOME, '.local/bin'), path.join(HOME, '.local/share/fnm/aliases/default/bin'), path.dirname(process.execPath), '/usr/local/bin', '/usr/bin'];
  return {
    service: `[Unit]
Description=MCP Fuse Box for Claude Code (${url})
PartOf=graphical-session.target
After=graphical-session.target
StartLimitIntervalSec=0

[Service]
ExecStart=${quote(nodePath())} ${quote(SCRIPT)} --no-open --port ${port}
WorkingDirectory=%h
Environment=${quote(`PATH=${[...new Set(dirs)].join(':')}`)}
# If fusebox already runs in a terminal, the service waits until the port is free.
Restart=always
RestartSec=10

[Install]
WantedBy=graphical-session.target
`,
    desktop: `[Desktop Entry]
Type=Application
Name=MCP Fuse Box
Comment=Manage MCP servers for Claude Code
Comment[de]=MCPs für Claude Code verwalten
Exec=xdg-open ${url}
Icon=${path.join(ROOT, 'public/icon.svg')}
Categories=Development;
`,
  };
}

function put(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, text, { mode: 0o644 });
}

const xml = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
export function launchAgent(port, node = nodePath()) {
  const dirs = [path.join(HOME, '.local/bin'), path.dirname(node), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
  const strings = (list) => list.map((s) => `<string>${xml(s)}</string>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array>${strings([node, SCRIPT, '--no-open', '--port', String(port)])}</array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml([...new Set(dirs)].join(':'))}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
</dict></plist>
`;
}

// The script starts Node without a window. Its registry entry stays short enough for Windows (260 characters).
const ps = (s) => `'${s.replaceAll("'", "''")}'`;
export const windowsScript = (port, node = process.execPath) => `\uFEFFStart-Process -WindowStyle Hidden -FilePath ${ps(node)} -ArgumentList ${ps(`"${SCRIPT}" --no-open --port ${port}`)}\r\n`;

const systems = {
  linux: (on, port) => {
    if (on) {
      const f = files(port);
      put(SERVICE, f.service);
      put(DESKTOP, f.desktop);
      systemctl('daemon-reload');
      systemctl('enable', 'fusebox.service');
      systemctl('restart', 'fusebox.service');
    } else {
      if (fs.existsSync(SERVICE)) systemctl('disable', '--now', 'fusebox.service');
      fs.rmSync(SERVICE, { force: true });
      fs.rmSync(DESKTOP, { force: true });
      systemctl('daemon-reload');
    }
  },
  darwin: (on, port) => {
    const domain = `gui/${process.getuid()}`;
    const plist = path.join(HOME, 'Library/LaunchAgents', `${LABEL}.plist`);
    try { quiet('launchctl', ['bootout', `${domain}/${LABEL}`]); } catch { /* was not running */ }
    if (!on) { fs.rmSync(plist, { force: true }); return; }
    put(plist, launchAgent(port));
    for (let n = 0; ; n++) { // the old one may need a moment to end
      try { quiet('launchctl', ['bootstrap', domain, plist]); return; } catch (e) { if (n >= 10) throw e; sleep(500); }
    }
  },
  win32: (on, port) => {
    const script = path.join(paths().home, 'autostart.ps1');
    const run = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
    if (!on) {
      if (fs.existsSync(script)) quiet('reg', ['delete', run, '/v', LABEL, '/f']);
      fs.rmSync(script, { force: true });
      return;
    }
    put(script, windowsScript(port));
    const args = ['-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File'];
    quiet('reg', ['add', run, '/v', LABEL, '/t', 'REG_SZ', '/d', `powershell.exe ${args.join(' ')} "${script}"`, '/f']);
    quiet('powershell.exe', [...args, script]);
  },
};

export function autostart(on, port) {
  const system = systems[process.platform];
  if (!system) throw new UserError(tr('Autostart is not supported on this system.'));
  try { system(on, port); } catch (e) { throw new UserError(tr('Autostart could not be changed: {reason}', { reason: String(e.stderr || e.message).trim() })); }
}
