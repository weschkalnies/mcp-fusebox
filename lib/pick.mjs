// Opens the folder dialog of the desktop. The browser itself never reveals full paths.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UserError, tr } from './settings.mjs';
import { MAC, WINDOWS, slashes } from './platform.mjs';

let open = null;

const run = (cmd, args, env) => new Promise((resolve, reject) => {
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, ...env } });
  open = child;
  let out = '', err = '';
  child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err = (err + d).slice(-300); });
  child.on('error', reject);
  child.on('close', (code, signal) => {
    if (open === child) open = null;
    if (code === 0) resolve(out.replace(/\r?\n$/, '') || null);
    else if (signal || (code === 1 && (!MAC || err.includes('-128')))) resolve(null); // cancelled
    else reject(new UserError(`${tr('The folder dialog could not be opened.')} ${err.trim()}`));
  });
});

// Title and folder are passed separately, never as part of the script.
export const APPLESCRIPT = `on run argv
  tell me to activate
  return POSIX path of (choose folder with prompt (item 1 of argv) default location (POSIX file (item 2 of argv)))
end run`;
export const POWERSHELL = `$ErrorActionPreference = 'Stop'
try {
  [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
  Add-Type -AssemblyName System.Windows.Forms
  $owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }
  $dialog = New-Object System.Windows.Forms.FolderBrowserDialog -Property @{ Description = $env:FUSEBOX_TITLE; SelectedPath = $env:FUSEBOX_START }
  if ($dialog.ShowDialog($owner) -eq 'OK') { [Console]::Out.Write($dialog.SelectedPath) }
} catch { [Console]::Error.Write($_); exit 2 }`;

function dialogs(title, dir) {
  if (MAC) return [['osascript', ['-e', APPLESCRIPT, title, dir]]];
  if (WINDOWS) return [['powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(POWERSHELL, 'utf16le').toString('base64')], { FUSEBOX_TITLE: title, FUSEBOX_START: dir }]];
  return [['kdialog', ['--title', title, '--getexistingdirectory', dir]], ['zenity', ['--file-selection', '--directory', `--title=${title}`, `--filename=${dir}/`]]];
}

/** Returns the chosen path, or null when cancelled. */
export async function pickFolder(start) {
  open?.kill(); // never two dialogs at once
  let dir = typeof start === 'string' && path.isAbsolute(start) ? path.resolve(start) : os.homedir();
  while (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() && dir !== path.dirname(dir)) dir = path.dirname(dir);
  for (const [cmd, args, env] of dialogs(tr('Choose folder'), dir)) {
    try {
      const chosen = await run(cmd, args, env);
      return chosen && slashes(path.resolve(chosen)); // macOS adds a slash at the end
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  throw new UserError(tr('No folder dialog found. Please type the path.'));
}
