// Öffnet den Ordnerdialog des Desktops. Der Browser selbst gibt keine vollständigen Pfade heraus.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UserError } from './store.mjs';

const TITLE = 'Ordner auswählen';
let open = null;

const run = (cmd, args) => new Promise((resolve, reject) => {
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  open = child;
  let out = '', err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err = (err + d).slice(-300); });
  child.on('error', reject);
  child.on('close', (code, signal) => {
    if (open === child) open = null;
    if (code === 0) resolve(out.replace(/\n$/, ''));
    else if (code === 1 || signal) resolve(null); // abgebrochen
    else reject(new UserError(`Der Ordnerdialog ließ sich nicht öffnen. ${err.trim()}`));
  });
});

/** Liefert den gewählten Pfad oder null bei Abbruch. */
export async function pickFolder(start) {
  open?.kill(); // nie zwei Dialoge gleichzeitig
  let dir = typeof start === 'string' && path.isAbsolute(start) ? path.resolve(start) : os.homedir();
  while (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) dir = path.dirname(dir);
  for (const [cmd, args] of [['kdialog', ['--title', TITLE, '--getexistingdirectory', dir]], ['zenity', ['--file-selection', '--directory', `--title=${TITLE}`, `--filename=${dir}/`]]]) {
    try { return await run(cmd, args); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  throw new UserError('Kein Ordnerdialog gefunden (kdialog oder zenity). Bitte den Pfad eintippen.');
}
