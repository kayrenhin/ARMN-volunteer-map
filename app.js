/* app.js: draws the map, the filters and the lists. Read top to bottom:
   1 settings  2 load files  3 base map  4 filtering  5 drawing  6 controls  7 updating */
'use strict';

/* 1. Settings ------------------------------------------------------------ */
const COLORS = { 'Stewardship': '#12703c', 'Education': '#d97a14', 'Citizen science': '#3f63d6' };
const HOME_VIEW = [[38.822, -77.175], [38.932, -77.045]];     // Arlington and Alexandria
const REGION_VIEW = [[38.63, -77.54], [39.06, -76.98]];       // Manassas to Mason Neck to Great Falls
const BIGGEST = 34;                                           // radius in pixels of the busiest site
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const $ = id => document.getElementById(id);
const num = n => Math.round(n).toLocaleString('en-US');
const hrs = n => (n < 10 ? Math.round(n * 10) / 10 : num(n)) + ' h';
const esc = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');

let data, sites, siteByName;       // filled in by start()
let maxHours = 1;                  // hours at the busiest site with no filter: fixes the circle scale
const pick = { groups: new Set(Object.keys(COLORS)), activity: '', jurisdiction: '', month: '' };

/* 2. Load files ----------------------------------------------------------- */
const get = (file, kind) => fetch(file).then(r => { if (!r.ok) throw new Error(file + ' did not load'); return r[kind](); });

async function start() {
  try {
    const [csv, json] = await Promise.all([get('sites.csv', 'text'), get('data.json', 'json')]);
    sites = readCsv(csv);
    siteByName = new Map(sites.map(s => [s.name, s]));
    use(json);
    map.fitBounds(HOME_VIEW);
    drawBaseMap();
    connectStore();
  } catch (e) { $('period').textContent = 'The map data could not be loaded: ' + e.message; }
}

// Switch the page to a data set (the shipped file, a saved update, or a file just chosen)
function use(next) {
  data = next;
  data.table = data.rows.map(([month, place, activity, volunteer, hours, entries]) => ({
    month, place: data.places[place], activity: data.activities[activity].name,
    group: data.activities[activity].group, volunteer, hours, entries
  }));
  const bySite = sum(data.table.filter(r => siteByName.has(r.place)), r => r.place);
  maxHours = Math.max(1, ...bySite.values());
  if (!data.activities.some(a => a.name === pick.activity)) pick.activity = '';
  pick.month = '';
  fillSelects();
  draw();
}

/* 3. Base map --------------------------------------------------------------- */
const map = L.map('map', { preferCanvas: true, minZoom: 8, maxZoom: 17, zoomSnap: 0.5, attributionControl: false });
map.setView([38.88, -77.1], 12);
['water', 'local', 'major', 'edges'].forEach((name, i) => { map.createPane(name).style.zIndex = 210 + i; });
const layer = (file, pane, style) => get(file, 'json').then(g =>
  L.geoJSON(g, { pane, interactive: false, renderer: L.canvas({ pane }), style }).addTo(map)).catch(() => null);

async function drawBaseMap() {
  layer('water.geojson', 'water', { stroke: false, fillColor: '#bcd9e8', fillOpacity: 1 });
  layer('boundaries.geojson', 'edges', { color: '#7d8f86', weight: 1.4, dashArray: '6 5' });
  const major = layer('roads-major.geojson', 'major', { color: '#c3ccc7', weight: 2.2 });
  const local = await layer('roads-local.geojson', 'local', { color: '#dde3e0', weight: 1 });
  const zoomed = () => local && (map.getZoom() >= 12.5 ? map.addLayer(local) : map.removeLayer(local));
  map.on('zoomend', zoomed); zoomed();

  // On an ordinary web host, use OpenStreetMap's street tiles. Claude's viewer blocks outside images.
  if (!window.claude) {
    const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, opacity: .75 }).addTo(map);
    tiles.once('tileload', async () => { map.off('zoomend', zoomed); [local, await major].forEach(l => l && l.remove()); });
  }
}
const label = (text, lat, lon, cls = '') => L.marker([lat, lon], { interactive: false, keyboard: false,
  icon: L.divIcon({ className: 'place ' + cls, html: text, iconSize: null }) }).addTo(map);
if (window.claude) {
  label('Arlington', 38.8785, -77.099); label('Alexandria', 38.8155, -77.078); label('Falls Church', 38.8815, -77.1775);
  label('McLean', 38.9345, -77.1775); label('Washington', 38.9075, -77.03); label('Annandale', 38.831, -77.196);
  label('Vienna', 38.901, -77.265); label('Potomac River', 38.823, -77.0345, 'water');
}

map.on('zoomend', () => $('map').classList.toggle('far', map.getZoom() < 10.5));     // hide place names when far out

// Size key, bottom left
const key = L.control({ position: 'bottomleft' });
key.onAdd = () => L.DomUtil.create('div', 'sizekey');
key.addTo(map);

/* 4. Filtering --------------------------------------------------------------- */
function sum(rows, by) {                     // total hours per value of by(row), as a Map
  const out = new Map();
  for (const r of rows) out.set(by(r), (out.get(by(r)) ?? 0) + r.hours);
  return out;
}
const keep = (r, skip) =>
  (skip === 'groups' || pick.groups.has(r.group)) &&
  (!pick.activity || r.activity === pick.activity) &&
  (!pick.jurisdiction || siteByName.get(r.place)?.jurisdiction === pick.jurisdiction) &&
  (skip === 'month' || !pick.month || r.month === pick.month);
const people = rows => new Set(rows.map(r => r.volunteer)).size;
const ranked = m => [...m].sort((a, b) => b[1] - a[1]);
const splitBar = (rows, full) => {           // bar split by type of work; full = hours that fill the width
  const g = sum(rows, r => r.group);
  return `<div class="bar">${Object.keys(COLORS).filter(k => g.get(k)).map(k =>
    `<i style="--c:${COLORS[k]};width:${g.get(k) / full * 100}%"></i>`).join('')}</div>`;
};

/* 5. Drawing ------------------------------------------------------------------ */
const circles = L.layerGroup().addTo(map), circleOf = new Map();
let siteRows = new Map();

function draw() {
  const rows = data.table.filter(r => keep(r));
  siteRows = Map.groupBy ? Map.groupBy(rows, r => r.place) : rows.reduce((m, r) => (m.set(r.place, [...(m.get(r.place) ?? []), r]), m), new Map());
  const total = rows.reduce((s, r) => s + r.hours, 0);
  const totals = ranked(sum(rows, r => r.place));
  const mapped = totals.filter(([p]) => siteByName.has(p));
  const mappedHours = mapped.reduce((s, x) => s + x[1], 0);

  const date = d => { const [y, m, day] = d.split('-'); return `${MONTHS[m - 1]} ${+day}, ${y}`; };
  $('period').textContent = `${date(data.first)} to ${date(data.last)}. Field service only; training and chapter admin are not included.`;
  $('figures').innerHTML = [['Hours', num(total)], ['Volunteers', num(people(rows))], ['Mapped sites', mapped.length],
    ['Hours on map', total ? Math.round(mappedHours / total * 100) + '%' : '0%']]
    .map(([t, d]) => `<div><dt>${t}</dt><dd>${d}</dd></div>`).join('');

  drawCircles(mapped);
  drawMonths();
  drawSiteList(mapped);
  drawOffMap(rows.filter(r => !siteByName.has(r.place)), total);
}

function drawCircles(mapped) {
  const open = circles.getLayers().find(c => c.isPopupOpen())?.siteName;
  circles.clearLayers(); circleOf.clear();
  for (const [name, hours] of mapped) {                  // biggest first, so small ones stay on top
    const s = siteByName.get(name), rows = siteRows.get(name);
    const lead = ranked(sum(rows, r => r.group))[0][0];
    const c = L.circleMarker([+s.lat, +s.lon], {
      radius: Math.max(4, BIGGEST * Math.sqrt(hours / maxHours)),       // area, not radius, shows hours
      color: '#fff', weight: 1.5, fillColor: COLORS[lead], fillOpacity: .82
    }).bindTooltip(`${esc(name)}: ${hrs(hours)}`).bindPopup(() => popup(s, rows, hours), { autoPanPaddingTopLeft: [50, 12], autoPanPaddingBottomRight: [12, 70] });
    c.siteName = name;
    circles.addLayer(c); circleOf.set(name, c);
  }
  if (open) circleOf.get(open)?.openPopup();
  const size = h => { const d = 2 * Math.max(4, BIGGEST * Math.sqrt(h / maxHours)); return `<div><span class="w"><b style="width:${d}px;height:${d}px"></b></span>${h} h</div>`; };
  key.getContainer().innerHTML = '<strong>Circle area = hours</strong>' + [20, 100, 300].filter(h => h <= maxHours).map(size).join('') + '<p>Color: largest type of work</p>';
}

function popup(s, rows, hours) {
  const acts = ranked(sum(rows, r => r.activity)), n = rows.reduce((t, r) => t + r.entries, 0), v = people(rows);
  return `<h3>${esc(s.name)}</h3><p>${esc(s.jurisdiction)}${s.accuracy === 'approximate' ? ', approximate position' : ''}</p>
    <p><strong>${hrs(hours)}</strong> from ${v} volunteer${v > 1 ? 's' : ''} in ${n} log ${n > 1 ? 'entries' : 'entry'}</p>
    <div class="rows">${acts.slice(0, 5).map(([a, h]) => `<div><span>${esc(a)}</span><span>${hrs(h)}</span>${splitBar(rows.filter(r => r.activity === a), acts[0][1])}</div>`).join('')}
    ${acts.length > 5 ? `<div>and ${acts.length - 5} more activit${acts.length > 6 ? 'ies' : 'y'}</div>` : ''}</div>`;
}

function drawMonths() {
  const rows = data.table.filter(r => keep(r, 'month')), months = [...new Set(data.table.map(r => r.month))].sort();
  const byMonth = sum(rows, r => r.month), top = Math.max(1, ...byMonth.values());
  $('months').innerHTML = months.map(m => {
    const g = sum(rows.filter(r => r.month === m), r => r.group), name = MONTHS[m.slice(5) - 1];
    return `<button type="button" id="m${m}" data-month="${m}" aria-pressed="${pick.month === m}" title="${name} ${m.slice(0, 4)}: ${hrs(byMonth.get(m) ?? 0)}" aria-label="${name} ${m.slice(0, 4)}, ${hrs(byMonth.get(m) ?? 0)}">
      ${Object.keys(COLORS).filter(k => g.get(k)).map(k => `<i style="--c:${COLORS[k]};height:${g.get(k) / top * 92}px"></i>`).join('')}${months.length > 12 ? name[0] : name}</button>`;
  }).join('');
}

function drawSiteList(mapped) {
  const q = $('search').value.trim().toLowerCase(), top = mapped[0]?.[1] ?? 1;
  const list = mapped.filter(([n]) => n.toLowerCase().includes(q));
  $('sites').innerHTML = list.map(([n, h]) =>
    `<li><button type="button" data-site="${esc(n)}"><span>${esc(n)}</span><span>${hrs(h)}</span>${splitBar(siteRows.get(n), top)}</button></li>`).join('')
    || '<li>No mapped site matches these filters.</li>';
}

function drawOffMap(rows, total) {
  const off = rows.reduce((s, r) => s + r.hours, 0), acts = ranked(sum(rows, r => r.activity));
  $('offmap').hidden = !off;
  $('offtitle').textContent = `${num(off)} of ${num(total)} hours are not on the map`;
  $('offlist').innerHTML = acts.slice(0, 12).map(([a, h]) =>
    `<div><span>${esc(a)}</span><span>${hrs(h)}</span>${splitBar(rows.filter(r => r.activity === a), acts[0][1])}</div>`).join('')
    + (acts.length > 12 ? `<div>${acts.length - 12} other activities<span>${hrs(acts.slice(12).reduce((s, x) => s + x[1], 0))}</span></div>` : '');
}

/* 6. Controls -------------------------------------------------------------------- */
function fillSelects() {
  const fill = (el, first, list, value) => {
    el.innerHTML = `<option value="">${first}</option>` + list.sort().map(x => `<option>${esc(x)}</option>`).join('');
    el.value = value;
  };
  fill($('activity'), 'All activities', data.activities.filter(a => pick.groups.has(a.group)).map(a => a.name), pick.activity);
  fill($('jurisdiction'), 'All jurisdictions', [...new Set(sites.map(s => s.jurisdiction))], pick.jurisdiction);
  $('groups').innerHTML = Object.entries(COLORS).map(([g, c]) =>
    `<button type="button" data-group="${g}" aria-pressed="${pick.groups.has(g)}" style="--c:${c}"><i></i>${g}</button>`).join('');
}
$('groups').onclick = e => {
  const g = e.target.closest('button')?.dataset.group; if (!g) return;
  pick.groups.has(g) ? pick.groups.delete(g) : pick.groups.add(g);
  if (!pick.groups.size) pick.groups = new Set(Object.keys(COLORS));      // never leave an empty map
  if (!data.activities.some(a => a.name === pick.activity && pick.groups.has(a.group))) pick.activity = '';
  fillSelects(); draw();
  document.querySelector(`[data-group="${g}"]`).focus();
};
$('activity').onchange = e => { pick.activity = e.target.value; draw(); };
$('jurisdiction').onchange = e => { pick.jurisdiction = e.target.value; draw(); };
$('months').onclick = e => {
  const m = e.target.closest('button')?.dataset.month; if (!m) return;
  pick.month = pick.month === m ? '' : m; draw(); $('m' + m)?.focus();
};
$('reset').onclick = () => {
  Object.assign(pick, { groups: new Set(Object.keys(COLORS)), activity: '', jurisdiction: '', month: '' });
  $('search').value = ''; fillSelects(); draw();
};
$('search').oninput = () => draw();
$('sites').onclick = e => {
  const n = e.target.closest('button')?.dataset.site; if (!n) return;
  const c = circleOf.get(n);
  map.setView(c.getLatLng(), Math.max(map.getZoom(), 14), { animate: false });
  c.openPopup();
  if (innerWidth <= 860) $('mapbox').scrollIntoView({ block: 'center' });
};
$('home').onclick = () => { map.closePopup(); map.fitBounds(HOME_VIEW); };
$('all').onclick = () => { map.closePopup(); map.fitBounds(REGION_VIEW); };
new ResizeObserver(() => map.invalidateSize()).observe($('map'));

/* 7. Updating ----------------------------------------------------------------------- */
let pending = null, store = null;

$('file').onchange = async e => {
  const file = e.target.files[0]; if (!file) return;
  $('status').textContent = 'Reading the file…'; $('report').textContent = ''; $('actions').hidden = true;
  try {
    await loadExcelReader();
    const result = convert(readWorkbook(XLSX, await file.arrayBuffer()), sites, file.name);
    pending = result.data;
    use(structuredClone(pending));
    const h = pending.rows.reduce((s, r) => s + r[4], 0);
    $('status').textContent = `Showing ${num(pending.entries)} entries and ${num(h)} hours from this file, on this screen only. ${num(result.skipped)} rows were left out (training, chapter admin or incomplete).`;
    $('report').innerHTML = result.unmatched.length ? `<h2>Places typed in the export but not in sites.csv</h2>
      <p>Add a row, or an alias on an existing row, for any that matter. This list is not saved.</p>
      <ul>${result.unmatched.slice(0, 60).map(([t, x]) => `<li>${esc(t)}: ${hrs(x)}</li>`).join('')}</ul>` : '';
    $('actions').hidden = false;
  } catch (err) { $('status').textContent = 'That file could not be used. ' + err.message; }
};

function loadExcelReader() {           // SheetJS is only fetched when somebody updates the data
  if (window.XLSX) return;
  return new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
    s.onload = ok; s.onerror = () => no(new Error('The Excel reader did not load; check the connection.'));
    document.head.append(s);
  });
}

// data.json, for hosting on GitHub Pages: replace the old file with this one
$('download').onclick = async () => {
  const text = JSON.stringify(pending);
  try {
    if (window.claude) {
      const d = await claude.use('downloads');
      if (!d) throw new Error('downloads are not available in this view');
      await d.save({ filename: 'data.json', data: text });
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' })); a.download = 'data.json'; a.click();
    }
  } catch (e) { $('status').textContent = 'data.json was not saved: ' + (e.message ?? 'cancelled'); }
};

// Shared storage, when the page runs as a Claude artifact. Rows are saved in parts, and the
// "current" record is switched last, so viewers never see a half-written update.
async function connectStore() {
  if (!window.claude) return;
  store = await claude.use('db'); if (!store) return;
  const user = await claude.use('user');
  if (user && await user.canEdit()) $('publish').hidden = false;
  let shown = '';
  store.doc('dataset/current').onSnapshot(async snap => {
    const c = snap.data(); if (!c || c.version === shown || pending) return;
    try {
      const parts = await Promise.all(Array.from({ length: c.parts }, (_, i) => store.doc(`versions/${c.version}-${i}`).get()));
      if (parts.some(p => !p.exists)) return;
      shown = c.version;
      use({ ...JSON.parse(c.about), rows: parts.flatMap(p => JSON.parse(p.data().rows)) });
    } catch (e) { $('status').textContent = 'The saved update could not be read; showing the original data.'; }
  }, () => {});
}
$('publish').onclick = async () => {
  $('publish').disabled = true; $('status').textContent = 'Saving…';
  try {
    const { rows, ...about } = pending, version = 'v' + Date.now(), size = 3000;
    const old = (await store.doc('dataset/current').get()).data();
    const parts = Math.ceil(rows.length / size);
    for (let i = 0; i < parts; i++) await store.doc(`versions/${version}-${i}`).set({ rows: JSON.stringify(rows.slice(i * size, (i + 1) * size)) });
    await store.doc('dataset/current').set({ version, parts, about: JSON.stringify(about) });
    pending = null;
    $('status').textContent = 'Saved. Everyone who opens this map now sees this data.';
    $('actions').hidden = true;
    if (old) for (let i = 0; i < old.parts; i++) store.doc(`versions/${old.version}-${i}`).delete().catch(() => {});
  } catch (e) { $('status').textContent = 'Not saved: ' + (e.message ?? e.code); }
  $('publish').disabled = false;
};

start();
