import { icons } from './icons.js';

const $ = (s) => document.querySelector(s);
const dialog = $('#dialog');
const num = new Intl.NumberFormat('de-DE');
let state;
let updates = new Map();
let project = localStorage.getItem('project') || '';

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (['value', 'checked', 'disabled', 'indeterminate'].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = icons[name]; // feste Daten aus icons.js
  return svg;
}
for (const el of document.querySelectorAll('[data-icon]')) el.prepend(icon(el.dataset.icon));

const dark = matchMedia('(prefers-color-scheme: dark)');
const theme = () => document.documentElement.classList.toggle('dark', dark.matches);
dark.addEventListener('change', theme);
theme();

/** Knopf im Stil der Bibliothek. */
const btn = (props, label, symbol) => h('button', { type: 'button', ...props, class: `btn ${props.class ?? ''}` }, symbol && icon(symbol), label);
const outline = { 'data-variant': 'outline' };
const small = { 'data-variant': 'outline', 'data-size': 'sm' };

/** Logo aus dem Verzeichnis, sonst Anfangsbuchstabe in einer aus dem Namen abgeleiteten Farbe. */
function tile(name, avatar) {
  if (avatar) return h('span', { class: 'tile' }, h('img', { src: avatar, alt: '', loading: 'lazy' }));
  const el = h('span', { class: 'tile', 'aria-hidden': 'true' }, name[0].toUpperCase());
  el.style.setProperty('--hue', [...name].reduce((n, c) => (n * 31 + c.codePointAt(0)) % 360, 7));
  return el;
}

async function api(path, data) {
  const res = await fetch(path, data && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) })
    .catch(() => { throw new Error('Das Tool läuft nicht mehr. Bitte „mcpm“ neu starten.'); });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error);
  return json;
}

let toastTimer;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.hidePopover(); t.showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.hidePopover(), 6000);
}

/** Aktion ausführen, danach immer den echten Zustand neu laden. */
async function act(fn, message) {
  try { await fn(); if (message) toast(message); return true; } catch (e) { toast(e.message); return false; } finally { await refresh().catch(() => {}); }
}

// ---------- Schalter ----------
async function refresh() {
  try { state = await api(`/api/state?project=${encodeURIComponent(project)}`); } catch (e) {
    if (!project) throw e;
    project = ''; // gemerkter Ordner existiert nicht mehr
    state = await api('/api/state');
  }
  if (!state.project && state.projects.length) { project = state.projects[0].path; state = await api(`/api/state?project=${encodeURIComponent(project)}`); }
  project = state.project ?? '';
  localStorage.setItem('project', project);
  renderProjects();
  renderSwitches();
  renderTemplates();
}

function renderProjects() {
  const parents = Map.groupBy(state.projects, (p) => p.path.slice(0, p.path.lastIndexOf('/')) || '/');
  $('#project').replaceChildren(...[...parents].map(([dir, list]) => h('optgroup', { label: dir },
    list.map((p) => h('option', { value: p.path }, `${p.path.split('/').slice(-2).join('/')}${p.active ? ` (${p.active} an)` : ''}`)))));
  $('#project').value = project;
}

const toggle = (props) => h('input', { type: 'checkbox', role: 'switch', switch: true, class: 'input', ...props });
const NEXT = 'Gilt ab der nächsten Claude-Sitzung.';
const setHere = (names, on) => act(() => api('/api/switch', { project, names, on }), `${names.join(', ')} ${on ? 'an' : 'aus'}. ${NEXT}`);
const setAlways = (names, on) => act(() => api('/api/always', { names, on }), `${names.join(', ')} ${on ? 'ist jetzt in allen Projekten an' : 'ist nicht mehr überall an'}. ${NEXT}`);

function serverRow(s) {
  const context = s.test?.ok ? h('span', { title: `${s.test.tools} Tools` }, `ca. ${num.format(s.test.tokens)} Token`)
    : btn({ 'data-variant': 'ghost', 'data-size': 'sm', 'aria-label': `${s.name} messen`, onclick: (e) => test(s.name, e.currentTarget) }, 'Messen', 'gauge');
  const edit = () => editDialog(state.servers.find((x) => x.name === s.name));
  const update = updates.get(s.name);
  return h('tr', {},
    h('th', { scope: 'row' }, h('div', { class: 'mcp' }, tile(s.name, s.source?.avatar), h('span', { class: 'info' }, h('button', { type: 'button', class: 'name', onclick: edit }, s.name),
      update && btn({ ...small, class: 'update', title: `Bisher ${update.from}`, 'aria-label': `${s.name} auf ${update.to} aktualisieren`, onclick: () => upgrade(update) }, `Update auf ${update.to}`, 'update'),
      s.missing && h('span', { class: 'error' }, `Programm fehlt: ${s.missing}`),
      s.test && !s.test.ok && h('span', { class: 'error' }, s.test.error)))),
    h('td', { class: 'num' }, context),
    h('td', { class: 'sw' }, toggle({ checked: s.on, disabled: !project, 'aria-label': `${s.name} in diesem Projekt`, onchange: (e) => setHere([s.name], e.target.checked) })),
    h('td', { class: 'sw' }, toggle({ checked: s.always, 'aria-label': `${s.name} immer aktiv`, onchange: (e) => setAlways([s.name], e.target.checked) })),
    h('td', { class: 'edit' }, btn({ 'data-variant': 'ghost', 'data-size': 'icon', 'aria-label': `${s.name} bearbeiten`, onclick: edit }, null, 'settings')));
}

function groupBody(title, list, rows, symbol = 'layers') {
  const on = list.filter((s) => s.on).length;
  return h('tbody', {},
    h('tr', { class: 'group' }, h('th', { scope: 'rowgroup' }, h('span', { class: 'group-title' }, icon(symbol), title)), h('td', { class: 'num' }),
      h('td', { class: 'sw' }, toggle({ checked: on === list.length, indeterminate: on > 0 && on < list.length, disabled: !project, 'aria-label': `Gruppe ${title} in diesem Projekt`, onchange: (e) => setHere(list.map((s) => s.name), e.target.checked) })),
      h('td', { class: 'sw' }), h('td', { class: 'edit' })), rows);
}

function renderSwitches() {
  const always = state.servers.filter((s) => s.always);
  const groups = Map.groupBy(state.servers.filter((s) => !s.always), (s) => s.group);
  const sorted = [...groups].sort(([a], [b]) => !a - !b || a.localeCompare(b, 'de'));
  const bodies = [];
  if (always.length) bodies.push(groupBody('Immer aktiv', always, always.map(serverRow), 'pin'));
  for (const [name, list] of sorted) bodies.push(groupBody(name || (sorted.length > 1 ? 'Ohne Gruppe' : 'Bei Bedarf'), list, list.map(serverRow)));
  if (state.connectors.length) {
    bodies.push(groupBody('Connectors aus deinem Claude-Konto', state.connectors, state.connectors.map((c) => h('tr', {},
      h('th', { scope: 'row' }, h('div', { class: 'mcp' }, tile(c.name.replace(/^claude\.ai /, '')), h('span', { class: 'info' }, c.name.replace(/^claude\.ai /, '')))), h('td', { class: 'num' }),
      h('td', { class: 'sw' }, toggle({ checked: c.on, disabled: !project, 'aria-label': `${c.name} in diesem Projekt`, onchange: (e) => setHere([c.name], e.target.checked) })),
      h('td', { class: 'sw' }), h('td', { class: 'edit' }))), 'plug'));
  }
  const table = $('#switches');
  // Nur Schalterstellungen geändert: vorhandene Schalter umstellen, damit sie weich laufen.
  const layout = JSON.stringify([bodies.map((b) => [...b.rows].map((r) => r.cells[0].textContent)), state.servers.map((s) => [s.test, s.source]), !project]);
  if (layout === shownLayout) {
    for (const input of bodies.flatMap((b) => [...b.querySelectorAll('input')])) {
      const old = table.querySelector(`input[aria-label="${CSS.escape(input.ariaLabel)}"]`);
      old.checked = input.checked;
      old.indeterminate = input.indeterminate;
    }
  } else {
    const animate = shownLayout && document.startViewTransition && !dialog.open && !$('#view-schalter').hidden;
    shownLayout = layout;
    if (animate) document.startViewTransition(() => replaceRows(table, bodies)); else replaceRows(table, bodies);
  }
  renderBudget();
}

let shownLayout = '';
function replaceRows(table, bodies) {
  const focused = table.contains(document.activeElement) && document.activeElement.getAttribute('aria-label');
  table.querySelectorAll('tbody').forEach((b) => b.remove());
  table.append(...bodies);
  for (const row of table.querySelectorAll('tbody tr')) row.style.viewTransitionName = `z-${[...row.cells[0].textContent].map((c) => c.codePointAt(0).toString(36)).join('')}`;
  if (focused) table.querySelector(`[aria-label="${CSS.escape(focused)}"]`)?.focus();
}

function renderBudget() {
  const active = state.servers.filter((s) => s.on);
  const measured = active.filter((s) => s.test?.ok);
  $('#budget').textContent = measured.length
    ? `Beim Start einer Sitzung in diesem Projekt: ca. ${num.format(measured.reduce((n, s) => n + s.test.tokens, 0))} Token für ${measured.length === active.length ? 'die aktiven MCPs' : `${measured.length} von ${active.length} aktiven MCPs (Rest noch nicht gemessen)`}, ohne Connectors.` : '';
}

async function loadUpdates() {
  const r = await api('/api/updates');
  updates = new Map(r.updates.map((u) => [u.name, u]));
  renderSwitches();
}

const upgrade = (u) => act(async () => { await api('/api/upgrade', { name: u.name }); updates.delete(u.name); }, `${u.name}: ${u.from} → ${u.to}. ${NEXT}`);

async function test(name, button) {
  button.disabled = true;
  button.lastChild.textContent = 'Misst …';
  let r;
  await act(async () => { r = await api('/api/test', { name, project }); });
  if (r) toast(r.ok ? `${name}: ${r.tools} Tools, ca. ${num.format(r.tokens)} Token beim Sitzungsstart` : `${name}: ${r.error}`);
}

$('#project').addEventListener('change', (e) => { project = e.target.value; refresh().catch((err) => toast(err.message)); });

// ---------- Dialoge ----------
function openDialog(title, content, onsubmit) {
  const error = h('p', { class: 'error', role: 'alert' });
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault();
    error.textContent = '';
    try { await onsubmit?.(new FormData(form)); dialog.close(); } catch (err) { error.textContent = err.message; }
  } }, ...content.slice(0, -1), error, content.at(-1));
  dialog.replaceChildren(h('h1', { id: 'dialog-title' }, title), form);
  dialog.showModal();
}
const cancel = () => btn({ ...outline, onclick: () => dialog.close() }, 'Abbrechen');
const submit = (label) => btn({ type: 'submit' }, label);
const field = (label, input, hint) => h('label', { class: 'row' }, h('span', {}, label), input, hint && h('small', {}, hint));
/** Pfadfeld mit Knopf für den Ordnerdialog des Desktops. */
function folderField(label, props) {
  const input = h('input', { class: 'input', required: true, autocomplete: 'off', ...props });
  const pick = btn({ ...outline, onclick: async () => {
    pick.disabled = true;
    try { const dir = await api('/api/pick-folder', { start: input.value.trim() || state.projectsDir }); if (dir) input.value = dir; } catch (e) { toast(e.message); }
    pick.disabled = false;
    pick.focus();
  } }, 'Auswählen', 'folderOpen');
  return h('div', { class: 'folder' }, field(label, input), !props.readonly && pick);
}
const parse = (text) => { try { return JSON.parse(text); } catch { throw new Error('Die Konfiguration ist kein gültiges JSON.'); } };
const groupField = (value = '') => [
  field('Gruppe', h('input', { class: 'input', name: 'group', value, list: 'groups', autocomplete: 'off' })),
  h('datalist', { id: 'groups' }, [...new Set(state.servers.map((s) => s.group).filter(Boolean))].map((g) => h('option', { value: g }))),
];

function editDialog(s) {
  const others = s.usedIn.filter((p) => p !== project);
  openDialog(s.name, [
    ...groupField(s.group),
    field('Konfiguration', h('textarea', { class: 'textarea', name: 'config', rows: 11, spellcheck: 'false', value: JSON.stringify(s.config, null, 2) }), Object.keys({ ...s.config.env, ...s.config.headers }).length ? 'Zugangsdaten sind verdeckt und bleiben erhalten, solange du die Punkte stehen lässt.' : undefined),
    s.test?.ok && h('p', {}, `${s.test.tools} Tools. Beim Sitzungsstart ca. ${num.format(s.test.tokens)} Token, mit allen Beschreibungen ca. ${num.format(s.test.fullTokens)}.`),
    others.length > 0 && !s.always && h('p', {}, `Auch an in: ${others.join(', ')}`),
    s.source?.link && h('p', {}, h('a', { href: s.source.link, target: '_blank', rel: 'noreferrer' }, 'Projektseite')),
    h('div', { class: 'actions' },
      btn({ ...outline, class: 'danger', onclick: () => removeDialog(s) }, 'Entfernen', 'trash'),
      btn({ ...outline, onclick: (e) => { const b = e.currentTarget; test(s.name, b).then(() => dialog.close()); } }, s.test ? 'Neu messen' : 'Messen', 'gauge'),
      cancel(), submit('Speichern')),
  ], async (f) => { await api('/api/update', { name: s.name, group: f.get('group'), config: parse(f.get('config')) }); await refresh(); });
}

function removeDialog(s) {
  openDialog(`${s.name} entfernen?`, [
    h('p', {}, s.usedIn.length ? `Der MCP wird aus dem Katalog und aus ${s.usedIn.length} Projekten gelöscht.` : 'Der MCP wird aus dem Katalog gelöscht.'),
    h('div', { class: 'actions' }, btn({ ...outline, autofocus: true, onclick: () => dialog.close() }, 'Behalten'), btn({ ...outline, type: 'submit', class: 'danger-now danger' }, 'Entfernen', 'trash')),
  ], async () => { await api('/api/remove', { name: s.name }); await refresh(); });
}

$('#add-server').addEventListener('click', () => openDialog('Eigener MCP', [
  field('Name', h('input', { class: 'input', name: 'name', required: true, pattern: '[A-Za-z0-9_\\-]+', autocomplete: 'off', autofocus: true })),
  ...groupField(),
  field('Konfiguration', h('textarea', { class: 'textarea', name: 'config', rows: 9, spellcheck: 'false', value: JSON.stringify({ type: 'stdio', command: 'npx', args: ['-y', 'paketname'] }, null, 2) }), 'Für Online-Dienste: {"type": "http", "url": "https://…"}'),
  h('div', { class: 'actions' }, cancel(), submit('Anlegen')),
], async (f) => {
  let config = parse(f.get('config'));
  // Aus Anleitungen kopierte Blöcke mit "mcpServers" auspacken.
  if (config?.mcpServers) config = Object.values(config.mcpServers)[0];
  await api('/api/add', { name: f.get('name'), group: f.get('group'), config });
  await refresh();
}));

$('#add-project').addEventListener('click', () => openDialog('Anderer Ordner', [
  folderField('Ordner', { name: 'path', value: state.projectsDir, autofocus: true }),
  h('div', { class: 'actions' }, cancel(), submit('Öffnen')),
], async (f) => { const s = await api(`/api/state?project=${encodeURIComponent(f.get('path').trim())}`); project = s.project; await refresh(); }));

// ---------- Vorlagen ----------
function renderTemplates() {
  // Seite und laufender Dienst können nach einem Update verschieden alt sein.
  $('#add-template').disabled = !state.templates;
  if (!state.templates) {
    $('#templates').replaceChildren(h('li', { class: 'empty-row' }, 'Es läuft noch eine ältere Version von mcpm. Bitte im Terminal mit Strg+C beenden und diese Seite nach 10 Sekunden neu laden.'));
    return;
  }
  $('#templates').replaceChildren(...(state.templates.length ? state.templates.map((t) => h('li', {}, h('span', { class: 'tile' }, icon('folder')), h('div', { class: 'head' }, t.dir), h('p', {}, `${t.names.join(', ') || 'Keine MCPs'}${t.deep ? ', in allen Unterverzeichnissen' : ''}`),
    h('span', { class: 'act' }, btn({ ...small, 'aria-label': `Vorlage ${t.dir} bearbeiten`, onclick: () => templateDialog(t) }, 'Bearbeiten', 'pencil'))))
    : [h('li', { class: 'empty-row' }, 'Eine Vorlage schaltet in jedem neuen Projekt eines Ordners die gewählten MCPs automatisch ein.')]));
}

function templateDialog(t) {
  const check = (props, label) => h('label', { class: 'check' }, h('input', { type: 'checkbox', class: 'input', ...props }), label);
  openDialog(t ? 'Vorlage bearbeiten' : 'Neue Vorlage', [
    folderField('Neue Projekte in diesem Ordner', { name: 'dir', readonly: !!t, value: t?.dir ?? state.projectsDir, autofocus: !t }),
    h('fieldset', {}, h('legend', {}, 'starten mit'), state.servers.map((s) => check({ name: 'names', value: s.name, checked: !!t?.names.includes(s.name) }, s.name))),
    check({ name: 'deep', checked: !!t?.deep }, 'Alle Unterverzeichnisse einbeziehen'),
    check({ name: 'existing' }, 'Auch in vorhandenen Projekten einschalten'),
    h('div', { class: 'actions' },
      t && btn({ ...outline, class: 'danger', onclick: async () => { if (await act(() => api('/api/template-remove', { dir: t.dir }), 'Vorlage entfernt. Eingeschaltete MCPs bleiben an.')) dialog.close(); } }, 'Entfernen', 'trash'),
      cancel(), submit('Speichern')),
  ], async (f) => {
    const names = f.getAll('names');
    if (!names.length) throw new Error('Bitte mindestens einen MCP auswählen.');
    const r = await api('/api/template', { dir: f.get('dir'), names, existing: f.has('existing'), deep: f.has('deep') });
    await refresh();
    toast(r.count ? `Gespeichert und in ${r.count} vorhandenen Ordnern eingeschaltet. ${NEXT}` : 'Gespeichert.');
  });
}
$('#add-template').addEventListener('click', () => templateDialog());

// ---------- Verzeichnis ----------
let shown = 0;
let query = 0;
const items = new Map();

function installButton(item) {
  if (state.servers.some((s) => s.source?.id === item.id)) return h('span', { class: 'done' }, icon('check'), 'Installiert');
  if (!item.variants.length) return item.link ? h('a', { class: 'btn', ...small, href: item.link, target: '_blank', rel: 'noreferrer' }, icon('external'), 'Anleitung') : '';
  return btn({ ...small, 'aria-label': `${item.title} installieren`, onclick: () => install(item) }, 'Installieren', 'download');
}
const slot = (item) => h('span', { class: 'act', 'data-id': item.id }, installButton(item));
const avatar = (i) => tile(i.title, i.avatar);
const title = (i) => (i.link ? h('a', { href: i.link, target: '_blank', rel: 'noreferrer' }, i.title) : i.title);
const stars = (i) => h('span', { class: 'stars' }, i.stars !== null && [icon('star'), num.format(i.stars)]);

async function loadDirectory(reset) {
  const mine = ++query;
  if (reset) shown = 0;
  if (reset && !items.size) $('#all').replaceChildren(...Array.from({ length: 6 }, () => h('li', { class: 'wait' })));
  let r;
  try { r = await api(`/api/registry?q=${encodeURIComponent($('#q').value.trim())}&offset=${shown}`); } catch (e) { if (mine === query) $('#all').replaceChildren(h('li', { class: 'empty-row' }, e.message)); return; }
  if (mine !== query) return;
  for (const i of [...r.items, ...r.recommended]) items.set(i.id, i);
  if (reset) {
    $('#recommended-wrap').hidden = !r.recommended.length;
    $('#recommended').replaceChildren(...r.recommended.map((i) => h('li', {}, h('div', { class: 'head' }, avatar(i), title(i)), h('p', {}, i.description), h('div', { class: 'foot' }, stars(i), slot(i)))));
    $('#all').replaceChildren();
  }
  const searching = $('#q').value.trim();
  $('#all-title').textContent = searching ? `${num.format(r.total)} Treffer` : 'Alle, nach GitHub-Sternen';
  $('#all').append(...r.items.map((i) => h('li', {}, avatar(i), h('div', { class: 'head' }, title(i)), h('p', {}, i.description), stars(i), slot(i))));
  shown += r.items.length;
  $('#more').hidden = shown >= r.total;
  // Beim ersten Mal lädt der Server das Verzeichnis noch nach.
  if (!r.complete && r.loading) setTimeout(() => { if (mine === query && scrollY < 200) loadDirectory(true); }, 2500);
}

function freeName(base) {
  const taken = new Set(state.servers.map((s) => s.name));
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
  return name;
}

async function doInstall(item, variant, name, values) {
  await api('/api/install', { id: item.id, variant, name, values });
  await refresh();
  for (const el of document.querySelectorAll('[data-id]')) el.replaceChildren(installButton(items.get(el.dataset.id)));
  toast(`${name} ist im Katalog und noch aus.`);
}

function install(item) {
  const name = freeName(item.suggestedName);
  if (item.variants.length === 1 && !item.variants[0].fields.length) return doInstall(item, 0, name, {}).catch((e) => toast(e.message));

  const box = h('div', { class: 'fields' });
  const select = h('select', { class: 'select', name: 'variant', onchange: () => draw() }, item.variants.map((v, i) => h('option', { value: i }, v.label)));
  const draw = () => {
    const v = item.variants[select.value];
    box.replaceChildren(
      ...v.fields.map((f) => field(f.required ? f.name : `${f.name} (optional)`,
        h('input', { class: 'input', name: `v:${f.name}`, type: f.secret ? 'password' : 'text', required: f.required, value: String(f.default ?? ''), autocomplete: 'off' }), f.description)),
      h('pre', {}, v.config.url ?? [v.config.command, ...v.config.args].join(' ')));
  };
  draw();
  openDialog(`${item.title} installieren`, [
    field('Name', h('input', { class: 'input', name: 'name', value: name, required: true, pattern: '[A-Za-z0-9_\\-]+', autocomplete: 'off' })),
    item.variants.length > 1 ? field('Ausführung', select) : null, box,
    h('div', { class: 'actions' }, cancel(), submit('Installieren')),
  ], (f) => doInstall(item, Number(select.value), f.get('name'), Object.fromEntries([...f].filter(([k]) => k.startsWith('v:')).map(([k, v]) => [k.slice(2), v]))));
}

let typing;
$('#q').addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(() => loadDirectory(true), 200); });
$('#more').addEventListener('click', () => loadDirectory(false));

// ---------- Sicherungen ----------
async function loadSnapshots() {
  const list = await api('/api/snapshots');
  const date = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
  $('#snapshots').replaceChildren(...(list.length ? list.map((s) => h('li', {}, h('span', { class: 'tile' }, icon(s.id === 'original' ? 'pin' : 'sicherungen')), h('div', { class: 'head' }, s.id === 'original' ? 'Ursprungszustand' : s.reason.startsWith('Vor ') ? s.reason : `Vor „${s.reason}“`), h('p', {}, date.format(new Date(s.at))),
    h('span', { class: 'act' }, btn({ ...small, onclick: () => restoreDialog(s) }, 'Wiederherstellen', 'restore')))) : [h('li', { class: 'empty-row' }, 'Noch keine Sicherungen. Vor jeder Änderung wird automatisch eine angelegt.')]));
  $('#files').textContent = `Ablage: ${state.files.backups}`;
}

function restoreDialog(s) {
  openDialog(s.id === 'original' ? 'Ursprungszustand wiederherstellen?' : 'Sicherung wiederherstellen?', [
    h('p', {}, `Immer aktiv sind danach: ${s.always.join(', ') || 'keine'}. Die Schalter aller Projekte springen auf den damaligen Stand. Der Katalog bleibt.`),
    h('div', { class: 'actions' }, btn({ ...outline, autofocus: true, onclick: () => dialog.close() }, 'Abbrechen'), submit('Wiederherstellen')),
  ], async () => { await api('/api/restore', { id: s.id }); await refresh(); await loadSnapshots(); toast(`Wiederhergestellt. ${NEXT}`); });
}

// ---------- Navigation ----------
async function route() {
  const view = ['vorlagen', 'verzeichnis', 'sicherungen'].find((v) => location.hash === `#${v}`) ?? 'schalter';
  for (const s of document.querySelectorAll('main > section')) s.hidden = s.id !== `view-${view}`;
  for (const a of document.querySelectorAll('nav a')) a.hash === `#${view}` ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
  if (view === 'verzeichnis' && !shown) await loadDirectory(true);
  if (view === 'sicherungen') await loadSnapshots();
}
const start = () => route().catch((e) => toast(e.message));
window.addEventListener('hashchange', start);
// Beim Zurückkehren ins Fenster Änderungen aus Terminal oder Claude Code übernehmen.
window.addEventListener('focus', () => { if (!dialog.open) refresh().catch(() => {}); });
refresh().then(() => { start(); loadUpdates().catch(() => {}); }, (e) => toast(e.message));
