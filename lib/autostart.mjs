// Autostart unter Linux: systemd-Benutzerdienst und Eintrag im Startmenü. Pfade werden beim Einrichten ermittelt.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UserError } from './store.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = os.homedir();
const SERVICE = path.join(process.env.XDG_CONFIG_HOME || path.join(HOME, '.config'), 'systemd/user/mcpm.service');
const DESKTOP = path.join(process.env.XDG_DATA_HOME || path.join(HOME, '.local/share'), 'applications/mcpm.desktop');
const quote = (s) => `"${s.replace(/[\\"]/g, '\\$&').replace(/%/g, '%%')}"`;
const systemctl = (...args) => execFileSync('systemctl', ['--user', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });

function nodePath() {
  // Das Node des Systems überlebt Versionswechsel von fnm oder nvm.
  try {
    if (parseInt(execFileSync('/usr/bin/node', ['--version'], { encoding: 'utf8' }).slice(1), 10) >= 20) return '/usr/bin/node';
  } catch { /* nicht vorhanden */ }
  return process.execPath;
}

export function files(port) {
  const url = `http://127.0.0.1:${port}/`;
  // npx und uvx müssen für "Messen" auffindbar sein.
  const dirs = [path.join(HOME, '.local/bin'), path.join(HOME, '.local/share/fnm/aliases/default/bin'), path.dirname(process.execPath), '/usr/local/bin', '/usr/bin'];
  return {
    service: `[Unit]
Description=MCP-Verwaltung für Claude Code (${url})
PartOf=graphical-session.target
After=graphical-session.target
StartLimitIntervalSec=0

[Service]
ExecStart=${quote(nodePath())} ${quote(path.join(ROOT, 'bin/mcpm.mjs'))} --no-open --port ${port}
WorkingDirectory=%h
Environment=${quote(`PATH=${[...new Set(dirs)].join(':')}`)}
# Läuft mcpm schon in einem Terminal, wartet der Dienst, bis der Port frei ist.
Restart=always
RestartSec=10

[Install]
WantedBy=graphical-session.target
`,
    desktop: `[Desktop Entry]
Type=Application
Name=MCP-Verwaltung
Comment=MCPs für Claude Code verwalten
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

export function autostart(on, port) {
  if (process.platform !== 'linux') throw new UserError('Der Autostart wird nur unter Linux mit systemd unterstützt.');
  try {
    if (on) {
      const f = files(port);
      put(SERVICE, f.service);
      put(DESKTOP, f.desktop);
      systemctl('daemon-reload');
      systemctl('enable', 'mcpm.service');
      systemctl('restart', 'mcpm.service');
    } else {
      if (fs.existsSync(SERVICE)) systemctl('disable', '--now', 'mcpm.service');
      fs.rmSync(SERVICE, { force: true });
      fs.rmSync(DESKTOP, { force: true });
      systemctl('daemon-reload');
    }
  } catch (e) { throw new UserError(`systemd meldet einen Fehler: ${String(e.stderr ?? e.message).trim()}`); }
}
