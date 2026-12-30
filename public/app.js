import { icons } from './icons.js';
import { translator, languages } from './i18n.js';

const $ = (s) => document.querySelector(s);
const dialog = $('#dialog');
const lang = localStorage.getItem('language') in languages ? localStorage.getItem('language') : 'en';
const tr = translator(lang);
const num = new Intl.NumberFormat(lang);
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
  svg.innerHTML = icons[name]; // constant data from icons.js
  return svg;
}
document.documentElement.lang = lang;
for (const el of document.querySelectorAll('[data-t]')) el.textContent = tr(el.textContent);
for (const el of document.querySelectorAll('[data-t-label]')) {
  el.ariaLabel = tr(el.ariaLabel);
  if (el.placeholder) el.placeholder = tr(el.placeholder);
}
for (const el of document.querySelectorAll('[data-icon]')) el.prepend(icon(el.dataset.icon));


/** Button in the style of the library. */
const btn = (props, label, symbol) => h('button', { type: 'button', ...props, class: `btn ${props.class ?? ''}` }, symbol && icon(symbol), label);
const outline = { 'data-variant': 'outline' };
const small = { 'data-variant': 'outline', 'data-size': 'sm' };

/** Logo from the directory, otherwise the first letter in a colour derived from the name. */
function tile(name, avatar) {
  if (avatar) return h('span', { class: 'tile' }, h('img', { src: avatar, alt: '', loading: 'lazy' }));
  const el = h('span', { class: 'tile', 'aria-hidden': 'true' }, name[0].toUpperCase());
  el.style.setProperty('--hue', [...name].reduce((n, c) => (n * 31 + c.codePointAt(0)) % 360, 7));
  return el;
}

async function api(path, data) {
  const res = await fetch(path, data && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) })
    .catch(() => { throw new Error(tr('MCP Fuse Box is not running any more. Please start “fusebox” again.')); });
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

/** Run an action, then always reload the real state. */
async function act(fn, message) {
  try { await fn(); if (message) toast(message); return true; } catch (e) { toast(e.message); return false; } finally { await refresh().catch(() => {}); }
}

// ---------- Switches ----------
async function refresh() {
  try { state = await api(`/api/state?project=${encodeURIComponent(project)}`); } catch (e) {
    if (!project) throw e;
    project = ''; // the remembered folder no longer exists
    state = await api('/api/state');
  }
  if (!state.project && state.projects.length) { project = state.projects[0].path; state = await api(`/api/state?project=${encodeURIComponent(project)}`); }
  project = state.project ?? '';
  localStorage.setItem('project', project);
  if (state.settings.language !== lang) { // changed here or in another window
    localStorage.setItem('language', state.settings.language);
    location.reload();
    return;
  }
  window.setTheme(state.settings.theme);
  renderProjects();
  renderSwitches();
  renderTemplates();
}

function renderProjects() {
  const parents = Map.groupBy(state.projects, (p) => p.path.slice(0, p.path.lastIndexOf('/')) || '/');
  $('#project').replaceChildren(...[...parents].map(([dir, list]) => h('optgroup', { label: dir },
    list.map((p) => h('option', { value: p.path }, `${p.path.split('/').slice(-2).join('/')}${p.active ? ` (${tr('{n} on', { n: p.active })})` : ''}`)))));
  $('#project').value = project;
}

const toggle = (props) => h('input', { type: 'checkbox', role: 'switch', switch: true, class: 'input', ...props });
const NEXT = tr('Applies from the next Claude session.');
const setHere = (names, on) => act(() => api('/api/switch', { project, names, on }), `${tr(on ? '{names} on.' : '{names} off.', { names: names.join(', ') })} ${NEXT}`);
const setAlways = (names, on) => act(() => api('/api/always', { names, on }), `${tr(on ? '{names}: now on in all projects.' : '{names}: no longer on everywhere.', { names: names.join(', ') })} ${NEXT}`);

function serverRow(s) {
  const context = s.test?.ok ? h('span', { title: tr('{n} tools', { n: s.test.tools }) }, tr('~{n} tokens', { n: num.format(s.test.tokens) }))
    : btn({ 'data-variant': 'ghost', 'data-size': 'sm', 'aria-label': tr('Measure {name}', { name: s.name }), onclick: (e) => test(s.name, e.currentTarget) }, tr('Measure'), 'gauge');
  const edit = () => editDialog(state.servers.find((x) => x.name === s.name));
  const update = updates.get(s.name);
  return h('tr', {},
    h('th', { scope: 'row' }, h('div', { class: 'mcp' }, tile(s.name, s.source?.avatar), h('span', { class: 'info' }, h('button', { type: 'button', class: 'name', onclick: edit }, s.name),
      update && btn({ ...small, class: 'update', title: tr('Currently {version}', { version: update.from }), 'aria-label': tr('Update {name} to {version}', { name: s.name, version: update.to }), onclick: () => upgrade(update) }, tr('Update to {version}', { version: update.to }), 'update'),
      s.missing && h('span', { class: 'error' }, tr('Program not found: {command}', { command: s.missing })),
      s.test && !s.test.ok && h('span', { class: 'error' }, s.test.error)))),
    h('td', { class: 'num' }, context),
    h('td', { class: 'sw' }, toggle({ checked: s.on, disabled: !project, 'aria-label': tr('{name} in this project', { name: s.name }), onchange: (e) => setHere([s.name], e.target.checked) })),
    h('td', { class: 'sw' }, toggle({ checked: s.always, 'aria-label': tr('{name} always on', { name: s.name }), onchange: (e) => setAlways([s.name], e.target.checked) })),
    h('td', { class: 'edit' }, btn({ 'data-variant': 'ghost', 'data-size': 'icon', 'aria-label': tr('Edit {name}', { name: s.name }), onclick: edit }, null, 'settings')));
}

function groupBody(title, list, rows, symbol = 'layers') {
  const on = list.filter((s) => s.on).length;
  return h('tbody', {},
    h('tr', { class: 'group' }, h('th', { scope: 'rowgroup' }, h('span', { class: 'group-title' }, icon(symbol), title)), h('td', { class: 'num' }),
      h('td', { class: 'sw' }, toggle({ checked: on === list.length, indeterminate: on > 0 && on < list.length, disabled: !project, 'aria-label': tr('Group {name} in this project', { name: title }), onchange: (e) => setHere(list.map((s) => s.name), e.target.checked) })),
      h('td', { class: 'sw' }), h('td', { class: 'edit' })), rows);
}

function renderSwitches() {
  const always = state.servers.filter((s) => s.always);
  const groups = Map.groupBy(state.servers.filter((s) => !s.always), (s) => s.group);
  const sorted = [...groups].sort(([a], [b]) => !a - !b || a.localeCompare(b, 'de'));
  const bodies = [];
  if (always.length) bodies.push(groupBody(tr('Always on'), always, always.map(serverRow), 'pin'));
  for (const [name, list] of sorted) bodies.push(groupBody(name || (sorted.length > 1 ? tr('Ungrouped') : tr('On demand')), list, list.map(serverRow)));
  if (state.connectors.length) {
    bodies.push(groupBody(tr('Connectors from your Claude account'), state.connectors, state.connectors.map((c) => h('tr', {},
      h('th', { scope: 'row' }, h('div', { class: 'mcp' }, tile(c.name.replace(/^claude\.ai /, '')), h('span', { class: 'info' }, c.name.replace(/^claude\.ai /, '')))), h('td', { class: 'num' }),
      h('td', { class: 'sw' }, toggle({ checked: c.on, disabled: !project, 'aria-label': tr('{name} in this project', { name: c.name }), onchange: (e) => setHere([c.name], e.target.checked) })),
      h('td', { class: 'sw' }), h('td', { class: 'edit' }))), 'plug'));
  }
  const table = $('#switch-table');
  // Only switch positions changed: update the existing switches so they move smoothly.
  const layout = JSON.stringify([bodies.map((b) => [...b.rows].map((r) => r.cells[0].textContent)), state.servers.map((s) => [s.test, s.source]), !project]);
  if (layout === shownLayout) {
    for (const input of bodies.flatMap((b) => [...b.querySelectorAll('input')])) {
      const old = table.querySelector(`input[aria-label="${CSS.escape(input.ariaLabel)}"]`);
      old.checked = input.checked;
      old.indeterminate = input.indeterminate;
    }
  } else {
    const animate = shownLayout && document.startViewTransition && !dialog.open && !$('#view-switches').hidden;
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
    ? tr(measured.length === active.length ? 'Starting a session in this project takes ~{tokens} tokens for the active MCPs, without connectors.' : 'Starting a session in this project takes ~{tokens} tokens for {n} of {all} active MCPs (the rest is not measured yet), without connectors.', { tokens: num.format(measured.reduce((n, s) => n + s.test.tokens, 0)), n: measured.length, all: active.length }) : '';
}

async function loadUpdates() {
  const r = await api('/api/updates');
  updates = new Map(r.updates.map((u) => [u.name, u]));
  renderSwitches();
}

const upgrade = (u) => act(async () => { await api('/api/upgrade', { name: u.name }); updates.delete(u.name); }, `${u.name}: ${u.from} → ${u.to}. ${NEXT}`);

async function test(name, button) {
  button.disabled = true;
  button.lastChild.textContent = tr('Measuring …');
  let r;
  await act(async () => { r = await api('/api/test', { name, project }); });
  if (r) toast(r.ok ? tr('{name}: {tools} tools, ~{tokens} tokens at session start', { name, tools: r.tools, tokens: num.format(r.tokens) }) : `${name}: ${r.error}`);
}

$('#project').addEventListener('change', (e) => { project = e.target.value; refresh().catch((err) => toast(err.message)); });

// ---------- Dialogs ----------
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
const cancel = () => btn({ ...outline, onclick: () => dialog.close() }, tr('Cancel'));
const submit = (label) => btn({ type: 'submit' }, label);
const field = (label, input, hint) => h('label', { class: 'row' }, h('span', {}, label), input, hint && h('small', {}, hint));
/** Path field with a button for the folder dialog of the desktop. */
function folderField(label, props) {
  const input = h('input', { class: 'input', required: true, autocomplete: 'off', ...props });
  const pick = btn({ ...outline, onclick: async () => {
    pick.disabled = true;
    try { const dir = await api('/api/pick-folder', { start: input.value.trim() || state.settings.projectsDir }); if (dir) input.value = dir; } catch (e) { toast(e.message); }
    pick.disabled = false;
    pick.focus();
  } }, tr('Choose'), 'folderOpen');
  return h('div', { class: 'folder' }, field(label, input), !props.readonly && pick);
}
const parse = (text) => { try { return JSON.parse(text); } catch { throw new Error(tr('The configuration is not valid JSON.')); } };
const groupField = (value = '') => [
  field(tr('Group'), h('input', { class: 'input', name: 'group', value, list: 'groups', autocomplete: 'off' })),
  h('datalist', { id: 'groups' }, [...new Set(state.servers.map((s) => s.group).filter(Boolean))].map((g) => h('option', { value: g }))),
];

function editDialog(s) {
  const others = s.usedIn.filter((p) => p !== project);
  openDialog(s.name, [
    ...groupField(s.group),
    field(tr('Configuration'), h('textarea', { class: 'textarea', name: 'config', rows: 11, spellcheck: 'false', value: JSON.stringify(s.config, null, 2) }), Object.keys({ ...s.config.env, ...s.config.headers }).length ? tr('Saved values in env and headers, such as tokens, are shown as dots. Leave the dots to keep a value, or replace them completely with a new one.') : undefined),
    s.test?.ok && h('p', {}, tr('{tools} tools. ~{tokens} tokens at session start, ~{full} with all descriptions.', { tools: s.test.tools, tokens: num.format(s.test.tokens), full: num.format(s.test.fullTokens) })),
    others.length > 0 && !s.always && h('p', {}, tr('Also on in: {dirs}', { dirs: others.join(', ') })),
    s.source?.link && h('p', {}, h('a', { href: s.source.link, target: '_blank', rel: 'noreferrer' }, tr('Project page'))),
    h('div', { class: 'actions' },
      btn({ ...outline, class: 'danger', onclick: () => removeDialog(s) }, tr('Remove'), 'trash'),
      btn({ ...outline, onclick: (e) => { const b = e.currentTarget; test(s.name, b).then(() => dialog.close()); } }, s.test ? tr('Measure again') : tr('Measure'), 'gauge'),
      cancel(), submit(tr('Save'))),
  ], async (f) => {
    const { kept } = await api('/api/update', { name: s.name, group: f.get('group'), config: parse(f.get('config')) });
    await refresh();
    toast(kept?.length ? tr('Saved in the catalog. These projects keep their own, different entry: {dirs}', { dirs: kept.join(', ') }) : `${tr('Saved.')} ${NEXT}`);
  });
}

function removeDialog(s) {
  openDialog(tr('Remove {name}?', { name: s.name }), [
    h('p', {}, s.usedIn.length ? tr('The MCP is deleted from the catalog and from every project that uses it ({n}).', { n: s.usedIn.length }) : tr('The MCP is deleted from the catalog.')),
    h('div', { class: 'actions' }, btn({ ...outline, autofocus: true, onclick: () => dialog.close() }, tr('Keep')), btn({ ...outline, type: 'submit', class: 'danger-now danger' }, tr('Remove'), 'trash')),
  ], async () => { await api('/api/remove', { name: s.name }); await refresh(); });
}

$('#add-server').addEventListener('click', () => openDialog(tr('Custom MCP'), [
  field('Name', h('input', { class: 'input', name: 'name', required: true, pattern: '[A-Za-z0-9_\\-]+', autocomplete: 'off', autofocus: true })),
  ...groupField(),
  field(tr('Configuration'), h('textarea', { class: 'textarea', name: 'config', rows: 9, spellcheck: 'false', value: JSON.stringify({ type: 'stdio', command: 'npx', args: ['-y', 'package-name'] }, null, 2) }), tr('For online services: {"type": "http", "url": "https://…"}')),
  h('div', { class: 'actions' }, cancel(), submit(tr('Add'))),
], async (f) => {
  let config = parse(f.get('config'));
  // Unwrap "mcpServers" blocks copied from instructions.
  if (config?.mcpServers) config = Object.values(config.mcpServers)[0];
  await api('/api/add', { name: f.get('name'), group: f.get('group'), config });
  await refresh();
}));

$('#add-project').addEventListener('click', () => openDialog(tr('Other folder'), [
  folderField(tr('Folder'), { name: 'path', value: state.settings.projectsDir, autofocus: true }),
  h('div', { class: 'actions' }, cancel(), submit(tr('Open'))),
], async (f) => { const s = await api(`/api/state?project=${encodeURIComponent(f.get('path').trim())}`); project = s.project; await refresh(); }));

// ---------- Templates ----------
function renderTemplates() {
  $('#template-list').replaceChildren(...(state.templates.length ? state.templates.map((t) => h('li', {}, h('span', { class: 'tile' }, icon('folder')), h('div', { class: 'head' }, t.dir), h('p', {}, tr(t.deep ? '{names}, in all subfolders' : '{names}', { names: t.names.join(', ') || tr('No MCPs') })),
    h('span', { class: 'act' }, btn({ ...small, 'aria-label': tr('Edit {name}', { name: t.dir }), onclick: () => templateDialog(t) }, tr('Edit'), 'pencil'))))
    : [h('li', { class: 'empty-row' }, tr('A template turns on the chosen MCPs in every new project of a folder.'))]));
}

function templateDialog(t) {
  const check = (props, label) => h('label', { class: 'check' }, h('input', { type: 'checkbox', class: 'input', ...props }), label);
  openDialog(t ? tr('Edit template') : tr('New template'), [
    folderField(tr('New projects in this folder'), { name: 'dir', readonly: !!t, value: t?.dir ?? state.settings.projectsDir, autofocus: !t }),
    h('fieldset', {}, h('legend', {}, tr('start with')), state.servers.map((s) => check({ name: 'names', value: s.name, checked: !!t?.names.includes(s.name) }, s.name))),
    check({ name: 'deep', checked: !!t?.deep }, tr('Include all subfolders')),
    check({ name: 'existing' }, tr('Also turn on in existing projects')),
    h('div', { class: 'actions' },
      t && btn({ ...outline, class: 'danger', onclick: async () => { if (await act(() => api('/api/template-remove', { dir: t.dir }), tr('Template removed. MCPs that are on stay on.'))) dialog.close(); } }, tr('Remove'), 'trash'),
      cancel(), submit(tr('Save'))),
  ], async (f) => {
    const names = f.getAll('names');
    if (!names.length) throw new Error(tr('Please choose at least one MCP.'));
    const r = await api('/api/template', { dir: f.get('dir'), names, existing: f.has('existing'), deep: f.has('deep') });
    await refresh();
    toast(r.count ? `${tr('Saved and turned on in existing folders ({n}).', { n: r.count })} ${NEXT}` : tr('Saved.'));
  });
}
$('#add-template').addEventListener('click', () => templateDialog());

// ---------- Directory ----------
const CATEGORIES = {
  '': tr('All'), cad: tr('CAD & 3D'), image: tr('Images & video'), browser: tr('Browser & web data'), system: tr('System & Linux'),
  development: tr('Development'), cloud: tr('Cloud & servers'), data: tr('Databases & analytics'), office: tr('Office & communication'),
  search: tr('Research'), marketing: tr('Marketing'), finance: tr('Finance'), audio: tr('Audio'), security: tr('Security'), memory: tr('AI memory'),
};
$('#categories').append(...Object.entries(CATEGORIES).map(([value, label]) => h('label', {}, h('input', { type: 'radio', name: 'category', value, checked: !value, onchange: () => loadDirectory(true) }), label)));

let shown = 0;
let query = 0;
const items = new Map();

function installButton(item) {
  if (state.servers.some((s) => s.source?.id === item.id)) return h('span', { class: 'done' }, icon('check'), tr('Installed'));
  if (!item.variants.length) return item.link ? h('a', { class: 'btn', ...small, href: item.link, target: '_blank', rel: 'noreferrer' }, icon('external'), tr('Instructions')) : '';
  return btn({ ...small, 'aria-label': tr('Install {name}', { name: item.title }), onclick: () => install(item) }, tr('Install'), 'download');
}
const slot = (item) => h('span', { class: 'act', 'data-id': item.id }, installButton(item));
const avatar = (i) => tile(i.title, i.avatar);
const title = (i) => [i.link ? h('a', { href: i.link, target: '_blank', rel: 'noreferrer' }, i.title) : i.title, i.extra && h('span', { class: 'extra', title: tr('Not in the GitHub MCP Registry, added by MCP Fuse Box') }, tr('Addition'))];
const stars = (i) => h('span', { class: 'stars' }, i.stars !== null && [icon('star'), num.format(i.stars)]);

async function loadDirectory(reset) {
  const mine = ++query;
  if (reset) shown = 0;
  if (reset && !items.size) $('#all').replaceChildren(...Array.from({ length: 6 }, () => h('li', { class: 'wait' })));
  const category = $('#categories :checked').value;
  let r;
  try { r = await api(`/api/registry?q=${encodeURIComponent($('#q').value.trim())}&category=${category}&offset=${shown}`); } catch (e) { if (mine === query) $('#all').replaceChildren(h('li', { class: 'empty-row' }, e.message)); return; }
  if (mine !== query) return;
  for (const i of [...r.items, ...r.recommended]) items.set(i.id, i);
  if (reset) {
    $('#recommended-wrap').hidden = !r.recommended.length;
    $('#recommended').replaceChildren(...r.recommended.map((i) => h('li', {}, h('div', { class: 'head' }, avatar(i), ...title(i)), h('p', {}, i.description), h('div', { class: 'foot' }, stars(i), slot(i)))));
    $('#all').replaceChildren();
  }
  const searching = $('#q').value.trim() || category;
  $('#all-title').textContent = searching ? tr('{n} results', { n: num.format(r.total) }) : tr('All, by GitHub stars');
  $('#all').append(...r.items.map((i) => h('li', {}, avatar(i), h('div', { class: 'head' }, ...title(i)), h('p', {}, i.description), stars(i), slot(i))));
  shown += r.items.length;
  $('#more').hidden = shown >= r.total;
  // On first use the server is still loading the directory.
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
  toast(tr('{name} is in the catalog and still off.', { name }));
}

function install(item) {
  const name = freeName(item.suggestedName);
  if (item.variants.length === 1 && !item.variants[0].fields.length) return doInstall(item, 0, name, {}).catch((e) => toast(e.message));

  const box = h('div', { class: 'fields' });
  const select = h('select', { class: 'select', name: 'variant', onchange: () => draw() }, item.variants.map((v, i) => h('option', { value: i }, v.label)));
  const draw = () => {
    const v = item.variants[select.value];
    box.replaceChildren(
      ...v.fields.map((f) => field(f.required ? f.name : `${f.name} (${tr('optional')})`,
        h('input', { class: 'input', name: `v:${f.name}`, type: f.secret ? 'password' : 'text', required: f.required, value: String(f.default ?? ''), autocomplete: 'off' }), f.description)),
      h('pre', {}, v.config.url ?? [v.config.command, ...v.config.args].join(' ')));
  };
  draw();
  openDialog(tr('Install {name}', { name: item.title }), [
    field('Name', h('input', { class: 'input', name: 'name', value: name, required: true, pattern: '[A-Za-z0-9_\\-]+', autocomplete: 'off' })),
    item.variants.length > 1 ? field(tr('Variant'), select) : null, box,
    h('div', { class: 'actions' }, cancel(), submit(tr('Install'))),
  ], (f) => doInstall(item, Number(select.value), f.get('name'), Object.fromEntries([...f].filter(([k]) => k.startsWith('v:')).map(([k, v]) => [k.slice(2), v]))));
}

let typing;
$('#q').addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(() => loadDirectory(true), 200); });
$('#more').addEventListener('click', () => loadDirectory(false));

// ---------- Backups ----------
async function loadSnapshots() {
  const list = await api('/api/snapshots');
  const date = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' });
  $('#snapshots').replaceChildren(...(list.length ? list.map((s) => h('li', {}, h('span', { class: 'tile' }, icon(s.id === 'original' ? 'pin' : 'backups')), h('div', { class: 'head' }, s.id === 'original' ? tr('Original state') : tr('Before “{change}”', { change: s.reason })), h('p', {}, date.format(new Date(s.at))),
    h('span', { class: 'act' }, btn({ ...small, onclick: () => restoreDialog(s) }, tr('Restore'), 'restore')))) : [h('li', { class: 'empty-row' }, tr('No backups yet. One is made automatically before every change.'))]));
  $('#files').textContent = tr('Stored in {dir}', { dir: state.files.backups });
}

function restoreDialog(s) {
  openDialog(s.id === 'original' ? tr('Restore the original state?') : tr('Restore this backup?'), [
    h('p', {}, tr('Always on afterwards: {names}. The switches of all projects return to that state. The catalog stays.', { names: s.always.join(', ') || tr('none') })),
    h('div', { class: 'actions' }, btn({ ...outline, autofocus: true, onclick: () => dialog.close() }, tr('Cancel')), submit(tr('Restore'))),
  ], async () => { await api('/api/restore', { id: s.id }); await refresh(); await loadSnapshots(); toast(`${tr('Restored.')} ${NEXT}`); });
}

// ---------- Settings ----------
$('#settings').addEventListener('click', () => {
  const now = state.settings;
  const pick = (name, options) => h('select', { class: 'select', name }, Object.entries(options).map(([value, label]) => h('option', { value, selected: value === now[name] }, label)));
  openDialog(tr('Settings'), [
    field(tr('Language'), pick('language', languages)),
    field(tr('Appearance'), pick('theme', { system: tr('Same as system'), light: tr('Light'), dark: tr('Dark') })),
    folderField(tr('Projects folder'), { name: 'projectsDir', value: now.projectsDir }),
    h('div', { class: 'actions' }, cancel(), submit(tr('Save'))),
    h('p', { class: 'about' }, h('a', { href: 'https://github.com/weschkalnies/mcp-fusebox', target: '_blank', rel: 'noreferrer' }, `MCP Fuse Box ${state.version ?? ''}`),
      h('a', { href: 'https://buymeacoffee.com/weschkalnies', target: '_blank', rel: 'noreferrer' }, icon('coffee'), tr('Buy me a coffee'))),
  ], async (f) => { await api('/api/settings', Object.fromEntries(f)); await refresh(); });
});

// ---------- Navigation ----------
async function route() {
  const view = ['templates', 'directory', 'backups'].find((v) => location.hash === `#${v}`) ?? 'switches';
  for (const s of document.querySelectorAll('main > section')) s.hidden = s.id !== `view-${view}`;
  for (const a of document.querySelectorAll('nav a')) a.hash === `#${view}` ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
  if (view === 'directory' && !shown) await loadDirectory(true);
  if (view === 'backups') await loadSnapshots();
}
const start = () => route().catch((e) => toast(e.message));
window.addEventListener('hashchange', start);
// Pick up changes from the terminal or Claude Code when returning to the window.
window.addEventListener('focus', () => { if (!dialog.open) refresh().catch(() => {}); });
refresh().then(() => { start(); loadUpdates().catch(() => {}); }, (e) => toast(e.message));
