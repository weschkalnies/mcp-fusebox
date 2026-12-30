// Paths and user settings. Both live outside the project folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { replaceFile, slashes } from './platform.mjs';
import { translator, languages } from '../public/i18n.js';

const HOME = os.homedir();
/** The version is kept in package.json only. */
export const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
export class UserError extends Error {}

export const paths = () => {
  const home = process.env.FUSEBOX_HOME || path.join(process.env.XDG_CONFIG_HOME || path.join(HOME, '.config'), 'mcp-fusebox');
  return {
    claude: process.env.CLAUDE_CONFIG_DIR ? path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json') : path.join(HOME, '.claude.json'),
    home,
    catalog: path.join(home, 'catalog.json'),
    settings: path.join(home, 'settings.json'),
    backups: path.join(home, 'backups'),
  };
};

const THEMES = ['system', 'light', 'dark'];

export function getSettings() {
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(paths().settings, 'utf8')) ?? {}; } catch { /* missing or broken: defaults */ }
  return {
    language: Object.hasOwn(languages, saved.language ?? '') ? saved.language : 'en',
    theme: THEMES.includes(saved.theme) ? saved.theme : 'system',
    projectsDir: typeof saved.projectsDir === 'string' ? saved.projectsDir : slashes(HOME),
  };
}

/** Translates a message into the language chosen in the settings. */
export const tr = (key, vars) => translator(getSettings().language)(key, vars);

export function saveSettings({ language, theme, projectsDir }) {
  if (!Object.hasOwn(languages, language ?? '') || !THEMES.includes(theme)) throw new UserError(tr('Invalid request.'));
  if (typeof projectsDir !== 'string' || !path.isAbsolute(projectsDir)) throw new UserError(tr('Please enter a full folder path.'));
  if (!fs.statSync(projectsDir, { throwIfNoEntry: false })?.isDirectory()) throw new UserError(tr('Folder not found: {dir}', { dir: projectsDir }));
  const p = paths();
  fs.mkdirSync(p.home, { recursive: true, mode: 0o700 });
  const tmp = `${p.settings}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ language, theme, projectsDir: slashes(path.resolve(projectsDir)) }, null, 2) + '\n', { mode: 0o600 });
  replaceFile(tmp, p.settings);
}
