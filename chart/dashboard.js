/*
 * dashboard.js
 *
 * Wires the input sources, the GnssStore and the charts together for
 * dashboard.html.
 *
 * Query string presets (all optional):
 *   ?source=caster&url=http://host:5005/stations&mountpoint=galway_east
 *   ?source=stream&url=ws://host:8080/nmea
 *   ?source=file&url=sample.nmea&speed=16
 *   &window=900000  &theme=dark  &autostart=1
 */

import { GnssStore, since } from './store.js';
import { CONSTELLATIONS } from './nmea.js';
import { SERIES, INK, consColor, consName, fmtNum, fmtTime } from './charts/common.js';
import { TimeSeries } from './charts/timeSeries.js';
import { Cn0Bars } from './charts/cn0Bars.js';
import { Cn0Elevation } from './charts/cn0Elevation.js';
import { PositionScatter, fmtLength } from './charts/positionScatter.js';
import { FixTimeline, qualityColor, qualityLabel } from './charts/fixTimeline.js';
import SkyPlot from './skyplot.js';
import { CasterSource } from './sources/casterSource.js';
import { FileReplaySource } from './sources/fileReplaySource.js';
import { SerialSource } from './sources/serialSource.js';
import { StreamSource } from './sources/streamSource.js';

const $ = (id) => document.getElementById(id);
const SETTINGS_KEY = 'gnss-dashboard-settings';

const store = new GnssStore();

// --- charts ------------------------------------------------------------------

const consSeries = (value) => CONSTELLATIONS.map((c) => ({
  key: c.key, label: c.name, color: consColor(c.key), value: (row) => value(row, c.key)
}));

const charts = [
  new SkyPlot({ container: '#sky' }),
  new PositionScatter({ container: '#scatter' }),
  new Cn0Bars({ container: '#bars' }),
  new TimeSeries({
    container: '#cn0History',
    label: 'Mean signal strength per constellation over time',
    rows: (s, t0) => since(s.satHistory, t0),
    series: consSeries((row, key) => row.cn0[key]?.mean ?? null),
    unit: 'dB-Hz',
    empty: 'Waiting for GSV sentences'
  }),
  new Cn0Elevation({ container: '#cn0Elevation' }),
  new TimeSeries({
    container: '#satCount',
    label: 'Satellites in view and used over time',
    rows: (s, t0) => since(s.satHistory, t0),
    series: consSeries((row, key) => row.inView[key] ?? null).map((c) => ({ ...c, format: (v) => String(v ?? 0) })),
    overlay: [{ key: 'used', label: 'Used in fix', color: INK.primary, format: (v) => (v == null ? '–' : String(v)) }],
    stacked: true,
    step: true,
    tickFormat: (v) => (Number.isInteger(v) ? v : ''),
    empty: 'Waiting for GSV sentences'
  }),
  new TimeSeries({
    container: '#dop',
    label: 'Dilution of precision over time',
    // GSA carries all three; GGA alone still gives HDOP.
    rows: (s, t0) => (s.dop.length ? since(s.dop, t0) : since(s.fix, t0)),
    series: [
      { key: 'pdop', label: 'PDOP', color: SERIES[0] },
      { key: 'hdop', label: 'HDOP', color: SERIES[1] },
      { key: 'vdop', label: 'VDOP', color: SERIES[2] }
    ],
    zero: true,
    empty: 'Waiting for GSA or GGA sentences'
  }),
  new FixTimeline({ container: '#fix' }),
  new TimeSeries({
    container: '#diffAge',
    label: 'Age of differential corrections over time',
    rows: (s, t0) => since(s.fix, t0),
    series: [{ key: 'diffAge', label: 'Correction age', color: SERIES[0] }],
    unit: 's',
    zero: true,
    empty: 'No differential corrections in use'
  }),
  new TimeSeries({
    container: '#enu',
    label: 'East, north and up deviation over time',
    rows: (s) => s.enu(windowMs).points,
    series: [
      { key: 'e', label: 'East', color: SERIES[0], format: fmtLength },
      { key: 'n', label: 'North', color: SERIES[1], format: fmtLength },
      { key: 'u', label: 'Up', color: SERIES[2], format: fmtLength }
    ],
    empty: 'Waiting for GGA sentences with a position'
  }),
  new TimeSeries({
    container: '#gst',
    label: 'Estimated position error over time',
    rows: (s, t0) => since(s.gst, t0),
    series: [
      { key: 'sigLat', label: 'σ latitude', color: SERIES[0], format: fmtLength },
      { key: 'sigLon', label: 'σ longitude', color: SERIES[1], format: fmtLength },
      { key: 'sigAlt', label: 'σ altitude', color: SERIES[2], format: fmtLength }
    ],
    zero: true,
    empty: 'Waiting for GST sentences'
  }),
  new TimeSeries({
    container: '#speedChart',
    label: 'Speed over ground over time',
    rows: (s, t0) => since(s.vel, t0),
    series: [{ key: 'speed', label: 'Speed', color: SERIES[0] }],
    unit: 'm/s',
    zero: true,
    empty: 'Waiting for RMC or VTG sentences'
  }),
  new TimeSeries({
    container: '#courseChart',
    label: 'Course over ground over time',
    rows: (s, t0) => since(s.vel, t0),
    series: [{ key: 'course', label: 'Course', color: SERIES[0] }],
    unit: '°',
    domain: [0, 360],
    tickFormat: (v) => `${v}°`,
    empty: 'Waiting for RMC or VTG sentences'
  })
];

let windowMs = 300000;
function setWindow(ms) {
  windowMs = ms;
  for (const chart of charts) chart.windowMs = ms;
  dirty = true;
}

// --- tiles and table ---------------------------------------------------------

const TILES = ['UTC time', 'Fix', 'Latitude', 'Longitude', 'Altitude', 'Satellites', 'HDOP', 'Speed'];
const tiles = {};
for (const label of TILES) {
  const tile = document.createElement('div');
  tile.className = 'tile';
  const l = Object.assign(document.createElement('div'), { className: 'tile-label', textContent: label });
  const v = Object.assign(document.createElement('div'), { className: 'tile-value', textContent: '–' });
  const n = Object.assign(document.createElement('div'), { className: 'tile-note' });
  tile.append(l, v, n);
  $('tiles').appendChild(tile);
  tiles[label] = { value: v, note: n };
}

function setTile(label, value, { unit = '', note = '', dot = null } = {}) {
  const tile = tiles[label];
  tile.value.replaceChildren();
  if (dot) {
    const i = document.createElement('i');
    i.className = 'state-dot';
    i.style.background = dot;
    tile.value.appendChild(i);
  }
  tile.value.appendChild(document.createTextNode(value));
  if (unit) tile.value.appendChild(Object.assign(document.createElement('span'), { className: 'unit', textContent: unit }));
  tile.note.textContent = note;
}


function renderTiles() {
  const fix = store.last('fix');
  const vel = store.last('vel');
  const dop = store.last('dop');
  const sats = store.satellites();

  const date = store._dayFromRmc && store.t != null ? new Date(store.t).toISOString().slice(0, 10) : '';
  setTile('UTC time', store.t != null ? fmtTime(store.t) : '–', {
    note: store.t == null ? '' : store.hasNmeaTime ? date || 'From the receiver' : 'Arrival time (no UTC in feed)'
  });

  if (fix && fix.quality != null) {
    setTile('Fix', qualityLabel(fix.quality), {
      dot: qualityColor(fix.quality),
      note: fix.diffAge != null ? `Correction age ${fix.diffAge} s` : store.fixType ? `${store.fixType}D fix` : ''
    });
  } else setTile('Fix', '–');

  setTile('Latitude', fix?.lat != null ? Math.abs(fix.lat).toFixed(7) : '–', { unit: fix?.lat != null ? (fix.lat >= 0 ? '° N' : '° S') : '' });
  setTile('Longitude', fix?.lon != null ? Math.abs(fix.lon).toFixed(7) : '–', { unit: fix?.lon != null ? (fix.lon >= 0 ? '° E' : '° W') : '' });
  setTile('Altitude', fix?.alt != null ? fix.alt.toFixed(3) : '–', { unit: fix?.alt != null ? 'm' : '', note: fix?.alt != null ? 'Above mean sea level' : '' });

  const used = store.hasGsa ? store.used.size : fix?.numSats ?? null;
  setTile('Satellites', sats.length || used != null ? `${used ?? '–'} / ${sats.length || '–'}` : '–', {
    note: sats.length || used != null ? 'Used in fix / in view' : ''
  });

  const hdop = dop?.hdop ?? fix?.hdop ?? null;
  setTile('HDOP', hdop != null ? hdop.toFixed(1) : '–', {
    note: dop?.pdop != null ? `PDOP ${dop.pdop.toFixed(1)} · VDOP ${dop.vdop?.toFixed(1) ?? '–'}` : ''
  });

  setTile('Speed', vel?.speed != null ? fmtNum(vel.speed) : '–', {
    unit: vel?.speed != null ? 'm/s' : '',
    note: vel?.course != null ? `Course ${vel.course.toFixed(1)}°` : ''
  });
}

function renderTable() {
  const sats = store.satellites();
  const wrap = $('satTable');
  if (!sats.length) {
    wrap.replaceChildren(Object.assign(document.createElement('div'), { className: 'empty-note', textContent: 'Waiting for GSV sentences' }));
    return;
  }
  const table = document.createElement('table');
  table.className = 'sats';
  const head = table.createTHead().insertRow();
  for (const [text, cls] of [['Satellite'], ['Constellation'], ['Elevation'], ['Azimuth'], ['C/N0 by signal, dB-Hz', 'signals'], ['Used in fix']]) {
    const th = document.createElement('th');
    th.textContent = text;
    if (cls) th.className = cls;
    head.appendChild(th);
  }
  const body = table.createTBody();
  for (const sat of sats) {
    const row = body.insertRow();
    const id = row.insertCell();
    const dot = document.createElement('i');
    dot.style.background = consColor(sat.cons);
    id.append(dot, document.createTextNode(sat.id));
    row.insertCell().textContent = consName(sat.cons);
    row.insertCell().textContent = sat.el != null ? `${sat.el}°` : '–';
    row.insertCell().textContent = sat.az != null ? `${sat.az}°` : '–';
    const signals = row.insertCell();
    signals.className = 'signals';
    signals.textContent = sat.signals.map((s) => `${s.name} ${s.snr ?? '–'}`).join(' · ');
    row.insertCell().textContent = store.hasGsa ? (sat.used ? 'Yes' : 'No') : '–';
  }
  wrap.replaceChildren(table);
}

// --- render loop -------------------------------------------------------------

let dirty = true;
let tableDue = 0;
store.addEventListener('update', () => { dirty = true; });

setInterval(() => {
  if (!dirty || document.hidden) return;
  dirty = false;
  for (const chart of charts) chart.update(store);
  renderTiles();
  const now = performance.now();
  if (now >= tableDue && !$('satTable').matches(':hover')) {
    tableDue = now + 1000;
    renderTable();
  }
}, 200);

let lastTotal = 0;
setInterval(() => {
  const perSecond = store.total - lastTotal;
  lastTotal = store.total;
  const types = Object.entries(store.counts).sort().map(([type, n]) => `${type} ${n}`).join(' · ');
  $('rate').textContent = store.total
    ? `${perSecond} sentences/s · ${types}${store.checksumErrors ? ` · ${store.checksumErrors} checksum errors` : ''}`
    : '';
}, 1000);

// --- sources -----------------------------------------------------------------

let source = null;
const STATE_LABEL = { idle: 'Idle', connecting: 'Connecting', live: 'Live', ended: 'Finished', error: 'Error' };

function setStatus(state, message) {
  $('state').dataset.state = state;
  $('state').lastElementChild.textContent = STATE_LABEL[state] ?? state;
  $('message').textContent = message || (state === 'idle' ? 'Choose a source and press Start.' : '');
  const active = state === 'connecting' || state === 'live';
  $('connect').textContent = active ? 'Stop' : 'Start';
  $('connect').classList.toggle('primary', !active);
  if (!active) {
    source = null;
    $('progress').hidden = true;
  }
}

function stop() {
  const current = source;
  source = null;
  current?.stop();
  setStatus('idle');
}

function createSource(kind, preset = {}) {
  switch (kind) {
    case 'caster': {
      const url = $('casterUrl').value.trim() || $('casterUrl').placeholder;
      const src = new CasterSource({ url, mountpoint: $('mountpoint').value });
      src.onStations = (names) => {
        $('mountpoints').replaceChildren(...names.map((name) => Object.assign(document.createElement('option'), { value: name })));
      };
      return src;
    }
    case 'serial':
      return new SerialSource({ baudRate: Number($('baud').value) });
    case 'stream':
      return new StreamSource({ url: $('streamUrl').value });
    default: {
      const file = $('file').files[0];
      const url = preset.url ?? (file ? null : 'sample.nmea');
      const src = new FileReplaySource({ file: preset.url ? null : file, url, speed: Number($('speed').value) });
      src.onProgress = (fraction) => {
        $('progress').hidden = false;
        $('progress').value = fraction;
      };
      return src;
    }
  }
}

async function start(preset) {
  stop();
  saveSettings();
  store.reset();
  lastTotal = 0;
  const src = createSource($('source').value, preset);
  source = src;
  src.onLine = (line, hint) => { if (source === src) store.ingest(line, hint); };
  src.onStatus = (state, message) => { if (source === src) setStatus(state, message); };
  await src.start();
}

function showSourceFields() {
  const kind = $('source').value;
  for (const el of document.querySelectorAll('.source-fields')) el.hidden = el.dataset.source !== kind;
}

// --- settings ----------------------------------------------------------------

const FIELDS = ['source', 'speed', 'casterUrl', 'mountpoint', 'baud', 'streamUrl', 'window'];

function saveSettings() {
  const settings = Object.fromEntries(FIELDS.map((id) => [id, $(id).value]));
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch { /* storage unavailable: settings just don't persist */ }
}

function loadSettings() {
  let settings = {};
  try {
    settings = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') ?? {};
  } catch { /* ignore corrupt settings */ }
  for (const id of FIELDS) {
    if (typeof settings[id] === 'string' && settings[id] !== '') $(id).value = settings[id];
  }

  const params = new URLSearchParams(location.search);
  const kind = params.get('source');
  if (kind && [...$('source').options].some((o) => o.value === kind)) $('source').value = kind;
  const url = params.get('url');
  if (url && $('source').value === 'caster') $('casterUrl').value = url;
  if (url && $('source').value === 'stream') $('streamUrl').value = url;
  if (params.has('mountpoint')) $('mountpoint').value = params.get('mountpoint');
  for (const id of ['speed', 'baud', 'window']) {
    const v = params.get(id);
    if (v && [...$(id).options].some((o) => o.value === v || o.text === v)) $(id).value = v;
  }
  // A select left on a value it doesn't have shows blank; fall back.
  for (const id of ['source', 'speed', 'baud', 'window']) if ($(id).selectedIndex < 0) $(id).selectedIndex = 0;
  return { autostart: params.get('autostart') === '1', url: $('source').value === 'file' ? url : null };
}

// --- theme -------------------------------------------------------------------

function currentTheme() {
  return document.documentElement.dataset.theme
    ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
}

function applyTheme(theme) {
  if (theme) document.documentElement.dataset.theme = theme;
  $('theme').textContent = currentTheme() === 'dark' ? 'Light' : 'Dark';
}

// --- wiring ------------------------------------------------------------------

if (!SerialSource.supported) {
  const option = $('source').querySelector('option[value="serial"]');
  option.disabled = true;
  option.textContent += ' (needs Chrome or Edge)';
}

const preset = loadSettings();
if ($('source').selectedOptions[0]?.disabled) $('source').value = 'file';
showSourceFields();
setWindow(Number($('window').value));
const themeParam = new URLSearchParams(location.search).get('theme');
try {
  applyTheme(['light', 'dark'].includes(themeParam) ? themeParam : localStorage.getItem(`${SETTINGS_KEY}-theme`));
} catch {
  applyTheme(null);
}

$('source').addEventListener('change', () => {
  stop();
  showSourceFields();
  saveSettings();
});
$('connect').addEventListener('click', () => (source ? stop() : start()));
$('sample').addEventListener('click', () => start({ url: 'sample.nmea' }));
$('file').addEventListener('change', () => { if ($('file').files[0]) start(); });
$('speed').addEventListener('change', () => {
  if (source instanceof FileReplaySource) source.speed = Number($('speed').value);
  saveSettings();
});
$('window').addEventListener('change', () => {
  setWindow(Number($('window').value));
  saveSettings();
});
$('theme').addEventListener('click', () => {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  try {
    localStorage.setItem(`${SETTINGS_KEY}-theme`, next);
  } catch { /* not persisted */ }
});
for (const id of ['streamUrl', 'casterUrl', 'mountpoint']) {
  $(id).addEventListener('keydown', (event) => { if (event.key === 'Enter') start(); });
}

renderTiles();
renderTable();
if (preset.autostart && $('source').value !== 'serial') start(preset.url ? { url: preset.url } : undefined);

// For debugging from the console.
window.gnss = { store, charts };
