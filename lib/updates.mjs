// Looks for newer versions of MCPs with a fixed version (npx, uvx, docker). Never installs by itself.
import * as store from './store.mjs';
import { UserError, tr } from './settings.mjs';
import { programOf } from './platform.mjs';
import { packagesOf } from './registry.mjs';

const MAX_AGE = 12 * 3600 * 1000;
const cache = new Map();

const parts = (v) => /^v?(\d+(?:\.\d+)*)(.*)$/.exec(v ?? '');
export function isNewer(next, current) {
  const a = parts(next), b = parts(current);
  if (!a || !b || a[2]) return false; // do not offer prereleases
  const x = a[1].split('.').map(Number), y = b[1].split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return b[2] !== ''; // 1.2.0 is newer than 1.2.0-beta
}

/** The argument with a fixed version, e.g. "@x/y@1.2.3" or "ghcr.io/x/y:1.2.3". */
export function pinned(config) {
  const kind = { npx: 'npm', uvx: 'pypi', docker: 'oci' }[programOf(config)?.split(/[\\/]/).pop().replace(/\.(exe|cmd)$/i, '')];
  if (!kind) return null;
  const re = kind === 'npm' ? /^((?:@[\w.-]+\/)?[\w.-]+)@(v?\d[\w.+-]*)$/ : kind === 'pypi' ? /^([\w.-]+(?:\[[\w,.-]+\])?)(?:@|==)(v?\d[\w.+-]*)$/ : /^([\w.-]+(?::\d+)?(?:\/[\w.-]+)+):(v?\d[\w.+-]*)$/;
  for (const arg of config.args ?? []) {
    const m = re.exec(arg);
    if (m) return { kind, arg, pkg: m[1], version: m[2] };
  }
  return null;
}

async function latest(pin, source) {
  if (pin.kind === 'oci') {
    const found = (source ? await packagesOf(source.id) : []).find((p) => p.registryType === 'oci' && p.identifier.startsWith(`${pin.pkg}:`));
    return found?.identifier.slice(pin.pkg.length + 1);
  }
  const url = pin.kind === 'npm' ? `https://registry.npmjs.org/${pin.pkg.replace('/', '%2f')}/latest` : `https://pypi.org/pypi/${pin.pkg.replace(/\[.*/, '')}/json`;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < MAX_AGE) return hit.version;
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (res.status === 404) return undefined; // private or removed package
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const version = pin.kind === 'npm' ? data.version : data.info?.version;
  cache.set(url, { at: Date.now(), version });
  return version;
}

export async function checkUpdates() {
  const pins = store.listConfigs().map((s) => ({ ...s, pin: pinned(s.config) })).filter((s) => s.pin);
  const failed = [];
  const updates = (await Promise.all(pins.map(async ({ name, source, pin }) => {
    try {
      const to = await latest(pin, source);
      return isNewer(to, pin.version) ? { name, from: pin.version, to, arg: pin.arg } : null;
    } catch { failed.push(name); return null; }
  }))).filter(Boolean);
  return { checked: pins.length, updates, failed };
}

export async function applyUpdate(name) {
  const u = (await checkUpdates()).updates.find((x) => x.name === name);
  if (!u) throw new UserError(tr('There is no update for “{name}”.', { name }));
  store.replaceArg(name, u.arg, u.arg.slice(0, -u.from.length) + u.to, ['Update: {name} {from} → {to}', { name, from: u.from, to: u.to }]);
  return u;
}
