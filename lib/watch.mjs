// Watches template folders so MCPs are on before the first "claude" in a new project.
import fs from 'node:fs';
import { applyTemplates, templateDirs } from './store.mjs';

const RESCAN = 30000; // catches drives that are mounted later
const PAUSE = 400; // gap between two runs when many files appear
const MAX_WATCHERS = 4000;

export function watchTemplates() {
  const watchers = new Map();
  let timer = null;
  let last = 0;
  const drop = (d) => { watchers.get(d)?.close(); watchers.delete(d); };
  const soon = (event) => {
    if (event !== 'rename' || timer) return; // only create, delete, rename
    timer = setTimeout(sync, Math.max(5, last + PAUSE - Date.now()));
  };
  function sync() {
    clearTimeout(timer);
    timer = null;
    try {
      // Search again after adding watchers, in case folders appeared in between.
      for (let round = 0, added = true; added && round < 5; round++) {
        for (const p of applyTemplates()) console.log(`Template applied: ${p}`);
        added = false;
        const dirs = new Set(templateDirs());
        for (const d of watchers.keys()) if (!dirs.has(d)) drop(d);
        for (const d of dirs) {
          if (watchers.has(d) || watchers.size >= MAX_WATCHERS) continue;
          try { watchers.set(d, fs.watch(d, soon).on('error', () => drop(d))); added = true; } catch { /* folder is not there right now */ }
        }
      }
    } catch (e) { console.error(`Templates: ${e.message}`); }
    last = Date.now();
  }
  const interval = setInterval(sync, RESCAN);
  sync();
  return { sync, close: () => { clearInterval(interval); clearTimeout(timer); for (const d of [...watchers.keys()]) drop(d); } };
}
