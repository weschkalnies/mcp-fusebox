// Beobachtet die Ordner der Vorlagen, damit MCPs schon vor dem ersten "claude" im neuen Projekt an sind.
import fs from 'node:fs';
import { applyTemplates, templateDirs } from './store.mjs';

const RESCAN = 30000; // fängt später eingehängte Laufwerke ab
const PAUSE = 400; // Abstand zwischen zwei Durchläufen, falls viele Dateien entstehen
const MAX_WATCHERS = 4000;

export function watchTemplates() {
  const watchers = new Map();
  let timer = null;
  let last = 0;
  const drop = (d) => { watchers.get(d)?.close(); watchers.delete(d); };
  const soon = (event) => {
    if (event !== 'rename' || timer) return; // nur Anlegen, Löschen, Umbenennen
    timer = setTimeout(sync, Math.max(5, last + PAUSE - Date.now()));
  };
  function sync() {
    clearTimeout(timer);
    timer = null;
    try {
      // Nach neuen Beobachtern noch einmal suchen, falls dazwischen Ordner entstanden sind.
      for (let round = 0, added = true; added && round < 5; round++) {
        for (const p of applyTemplates()) console.log(`Vorlage angewendet: ${p}`);
        added = false;
        const dirs = new Set(templateDirs());
        for (const d of watchers.keys()) if (!dirs.has(d)) drop(d);
        for (const d of dirs) {
          if (watchers.has(d) || watchers.size >= MAX_WATCHERS) continue;
          try { watchers.set(d, fs.watch(d, soon).on('error', () => drop(d))); added = true; } catch { /* Ordner gerade nicht da */ }
        }
      }
    } catch (e) { console.error(`Vorlagen: ${e.message}`); }
    last = Date.now();
  }
  const interval = setInterval(sync, RESCAN);
  sync();
  return { sync, close: () => { clearInterval(interval); clearTimeout(timer); for (const d of [...watchers.keys()]) drop(d); } };
}
