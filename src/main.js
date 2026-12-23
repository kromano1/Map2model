import 'leaflet/dist/leaflet.css';
import './style.css';
import L from 'leaflet';
import { searchPlace, suggestPlaces } from './data/geocode.js';
import { bestView } from './data/bestview.js';
import { geometryKey, encodeShare, decodeShare, withPersonal } from './settings-tools.js';
import { sanitizeSettings, oneOf, cleanBBox, cleanLines } from './settings-sanitize.js';
import { buildQuery, fetchOverpass, parseOverpass } from './data/overpass.js';
import { fetchElevationGrid, ELEVATION_SOURCES } from './data/elevation.js';
import { fetchOvertureBuildings, mergeOverture, overtureTileCount, MAX_OVERTURE_TILES, OVERTURE_ATTRIBUTION } from './data/overture.js';
import { parseGpx, linesBBox } from './data/gpx.js';
import { bboxSizeMeters } from './geo/project.js';
import { SHAPES } from './geo/outline.js';
import { gridSize, DEFAULTS, PART_LABELS } from './mesh/build.js';
import { writeSTL, writeSTLZip } from './export/stl.js';
import { write3MF } from './export/threemf.js';
import { assignFilaments, colorName, estimateColorChanges } from './export/filaments.js';
import { Preview } from './preview.js';

const MAX_OSM_SIDE_KM = 12; // keep the public Overpass servers happy
const MAX_SIDE_KM = 400;
const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------------ layers
/** Map layers with their own colour and optional per-layer settings. */
const LAYERS = [
  {
    id: 'buildings', label: 'Buildings', on: true,
    hint: 'Heights from OSM height / levels tags, then Overture Maps, otherwise the default height.',
    options: [
      { key: 'buildingScale', label: 'Height scale', unit: '×', min: 0.2, max: 20, step: 0.1 },
      { key: 'minBuildingMM', label: 'Minimum height', unit: 'mm', min: 0.2, max: 10, step: 0.1 },
      { key: 'defaultBuildingHeightM', label: 'Height if unknown', unit: 'm', min: 2, max: 100, step: 1 },
      { key: 'minBuildingAreaM2', label: 'Skip smaller than', unit: 'm²', min: 0, max: 500, step: 5 },
      { layer: 'roofs', label: 'Roof shapes (gabled, hipped, shed, dome…)' },
      { flag: 'keepRaisedParts', label: 'Keep raised parts floating (sky bridges, canopies: needs supports)' },
      { layer: 'overtureHeights', label: 'Fill missing heights from Overture Maps' },
      { layer: 'overtureExtra', label: 'Add buildings missing from OSM (Overture)' },
    ],
  },
  {
    id: 'roads', label: 'Roads', on: true,
    options: [
      { key: 'roadScale', label: 'Width scale', unit: '×', min: 0.2, max: 10, step: 0.1 },
      { key: 'minRoadMM', label: 'Minimum width', unit: 'mm', min: 0.2, max: 5, step: 0.1 },
      { key: 'roadHeightMM', label: 'Raised by', unit: 'mm', min: 0.1, max: 3, step: 0.1 },
      { layer: 'paths', label: 'Include footpaths & tracks' },
    ],
  },
  { id: 'rail', label: 'Railways', on: false, hint: 'Rail, tram, subway (above ground) and funiculars.' },
  {
    id: 'water', label: 'Water', on: true,
    hint: 'Lakes and the sea (from OSM coastlines) are flattened to one level; rivers follow the terrain.',
    options: [
      { key: 'waterRecessMM', label: 'Lake below shore', unit: 'mm', min: 0, max: 3, step: 0.1 },
      { flag: 'waterWaves', label: 'Wave texture on the water (slower to print)' },
      { key: 'waveMM', label: 'Wave height (min 0.4)', unit: 'mm', min: 0.4, max: 1.5, step: 0.05 },
      { layer: 'piers', label: 'Piers, docks & breakwaters' },
    ],
  },
  {
    id: 'green', label: 'Parks & forest', on: true,
    options: [
      { key: 'greenHeightMM', label: 'Raised by', unit: 'mm', min: 0.05, max: 3, step: 0.05 },
      { layer: 'parkPaths', label: 'Footpaths through parks' },
    ],
  },
  {
    id: 'trees', label: 'Trees', on: true,
    hint: 'Individually mapped trees and tree rows, and forests filled with trees.',
    options: [
      { key: 'treeScale', label: 'Size', unit: '×', min: 0.3, max: 5, step: 0.1 },
      { key: 'minTreeMM', label: 'Minimum width', unit: 'mm', min: 0.4, max: 5, step: 0.1 },
      { key: 'maxTrees', label: 'At most', unit: 'trees', min: 0, max: 30000, step: 500 },
      { layer: 'forestTrees', label: 'Fill forests with trees' },
      { select: 'treeStyle', label: 'Tree style', choices: [['trees', 'Individual trees'], ['canopy', 'Merged canopy (prints cleaner)']] },
    ],
  },
  {
    id: 'sand', label: 'Sand & beaches', on: false,
    options: [{ key: 'sandHeightMM', label: 'Raised by', unit: 'mm', min: 0.05, max: 3, step: 0.05 }],
  },
];

const DEFAULT_COLORS = {
  terrain: '#d8ccb0', sand: '#e6d39d', green: '#6aa35a', water: '#3f86c6', roads: '#4a4f55', rail: '#7b5a44',
  buildings: '#f2f0ea', trees: '#3f7a3a', gpx: '#e0532f', frame: '#2f3a35', text: '#f4f1e8',
};
const DEFAULT_BANDS = ['#a9bf84', '#d4c992', '#c19d6c', '#8f857a', '#c9c6c0', '#f7f7f5'];

function defaultSettings() {
  return {
    ...structuredClone(DEFAULTS),
    elevation: true,
    elevationSource: 'auto',
    layers: { roofs: true, overtureHeights: true, overtureExtra: true, paths: false, parkPaths: true, piers: true, forestTrees: true, ...Object.fromEntries(LAYERS.map((l) => [l.id, l.on])) },
    colors: { ...DEFAULT_COLORS },
    bandColors: [...DEFAULT_BANDS],
    areaKm: 'best',
    areaFollowsMap: true,
    filaments: 4,
    primeTower: true,
    slicer: 'bambu',
    printer: '',
    bedW: 220,
    bedD: 220,
    fitBed: true,
  };
}

// Printable area of common printers (mm). Values are the bed sizes the
// makers publish; a small margin is kept free when fitting.
const PRINTERS = {
  'bambu-a1mini': { name: 'Bambu Lab A1 mini', w: 180, d: 180, h: 180, slicer: 'bambu' },
  'bambu-a1': { name: 'Bambu Lab A1', w: 256, d: 256, h: 256, slicer: 'bambu' },
  'bambu-p1': { name: 'Bambu Lab P1P / P1S', w: 256, d: 256, h: 256, slicer: 'bambu' },
  'bambu-p2s': { name: 'Bambu Lab P2S', w: 256, d: 256, h: 256, slicer: 'bambu' },
  'bambu-x1': { name: 'Bambu Lab X1 Carbon / X1E', w: 256, d: 256, h: 256, slicer: 'bambu' },
  'bambu-h2s': { name: 'Bambu Lab H2S', w: 340, d: 320, h: 340, slicer: 'bambu' },
  'bambu-h2d': { name: 'Bambu Lab H2D', w: 325, d: 320, h: 325, slicer: 'bambu' },
  'bambu-h2c': { name: 'Bambu Lab H2C', w: 330, d: 320, h: 320, slicer: 'bambu' },
  'prusa-mini': { name: 'Prusa MINI', w: 180, d: 180, h: 180, slicer: 'generic' },
  'prusa-mk4': { name: 'Prusa MK4S', w: 250, d: 210, h: 220, slicer: 'generic' },
  'prusa-core': { name: 'Prusa CORE One', w: 250, d: 220, h: 270, slicer: 'generic' },
  'prusa-xl': { name: 'Prusa XL', w: 360, d: 360, h: 360, slicer: 'generic' },
  'creality-220': { name: 'Creality Ender-3 V3 / K1', w: 220, d: 220, h: 250, slicer: 'bambu' },
  'creality-k1max': { name: 'Creality K1 Max', w: 300, d: 300, h: 300, slicer: 'bambu' },
  'elegoo-n4pro': { name: 'Elegoo Neptune 4 Pro', w: 225, d: 225, h: 265, slicer: 'bambu' },
  'anycubic-k3': { name: 'Anycubic Kobra 3', w: 250, d: 250, h: 260, slicer: 'bambu' },
};
// older saved projects used one id for the 256 mm Bambu printers
const PRINTER_ALIASES = { 'bambu-256': 'bambu-x1' };
const BED_MARGIN_MM = 5;

const range = (lo, hi) => (v) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
// checks for settings opened from project files (see settings-sanitize.js)
const SETTING_RULES = {
  ...Object.fromEntries(LAYERS.flatMap((l) => l.options ?? []).filter((o) => o.key).map((o) => [o.key, range(o.min, o.max)])),
  smoothing: range(0, 10),
  exaggeration: range(0.1, 20),
  gpxWidthMM: range(0.4, 5),
  gpxHeightMM: range(0.1, 10),
  'frame.heightMM': range(0.4, 40),
  'frame.textDepthMM': range(0.2, 3),
  printStyle: oneOf(['relief', 'flat']),
  shape: oneOf(SHAPES),
  printer: oneOf(['', 'custom', 'bambu-256', ...Object.keys(PRINTERS)]),
  slicer: oneOf(['bambu', 'generic']),
  treeStyle: oneOf(['trees', 'canopy']),
  colorMode: oneOf(['single', 'bands']),
  elevationSource: oneOf(ELEVATION_SOURCES),
  areaKm: (v) => v === 'best' || v === 'fit' || range(0.05, 400)(v),
  widthMM: range(30, 500),
  baseMM: range(0.6, 20),
  cellMM: range(0.2, 2),
  bandCount: (v) => Number.isInteger(v) && v >= 2 && v <= 6,
  filaments: (v) => [1, 2, 3, 4, 8, 12, 16].includes(v),
  maxTrees: range(0, 30000),
  bedW: range(50, 1000),
  bedD: range(50, 1000),
  'frame.label': (v) => typeof v === 'string' && v.length <= 48,
  'frame.widthMM': range(3, 40),
};

/** The selected printer's bed, or null. */
function currentBed(s = state.settings) {
  if (!s.printer) return null;
  if (s.printer === 'custom') return { name: 'Custom bed', w: s.bedW, d: s.bedD };
  const id = Object.hasOwn(PRINTER_ALIASES, s.printer) ? PRINTER_ALIASES[s.printer] : s.printer;
  return Object.hasOwn(PRINTERS, id) ? PRINTERS[id] : null;
}

/** Print footprint (mm, frame included) for the current area and width. */
function printFootprint(s = state.settings) {
  if (!state.bbox) return null;
  const { width, height } = bboxSizeMeters(state.bbox);
  const fr = s.frame.enabled ? 2 * s.frame.widthMM : 0;
  return { w: s.widthMM + fr, d: (height / width) * s.widthMM + fr, aspect: height / width, fr };
}

// Multicolour prints need a prime (purge) tower on the bed: Bambu Studio's is
// 35 mm wide with a 3 mm brim and sits along the back of the bed (default
// x 15, y 220 on a 256 mm bed). Keep that strip free.
const PRIME_TOWER_ROOM_MM = 45;

/** Space the model may use on a bed: width, depth and the strip kept for the prime tower. */
function bedSpace(bed, s = state.settings) {
  const tower = s.filaments > 1 && s.primeTower !== false ? PRIME_TOWER_ROOM_MM : 0;
  return { W: bed.w - 2 * BED_MARGIN_MM, D: bed.d - 2 * BED_MARGIN_MM - tower, tower };
}

/** Widest model (mm, frame excluded) that fits the bed as placed, unrotated. */
function bedFitWidth(bed, aspect, fr, s = state.settings) {
  const { W, D } = bedSpace(bed, s);
  return Math.max(30, Math.min(500, Math.floor(Math.min(W - fr, (D - fr) / aspect))));
}

function fitToBed() {
  const s = state.settings;
  const bed = currentBed(s);
  const fp = printFootprint(s);
  if (!bed || !s.fitBed || !fp) return;
  s.widthMM = bedFitWidth(bed, fp.aspect, fp.fr, s);
  writeInput($('widthMM'), s.widthMM);
}

/** Does the footprint fit the bed as it is placed (prime tower strip kept free)? */
function fitsBed(fp, bed) {
  const { W, D } = bedSpace(bed);
  return fp.w <= W + 0.5 && fp.d <= D + 0.5;
}

const PRESET_NAMES = { city: 'City', town: 'Town', landscape: 'Landscape', mountain: 'Mountain' };
// Every preset starts from these, so nothing of the previous one is left over
// (e.g. a town's thin roads after moving on to a city).
const PRESET_BASE = {
  cellMM: 0.5, buildingScale: 1.5, minBuildingMM: 0.8, roadScale: 1, minRoadMM: 0.6,
  colorMode: 'single', bandCount: 4, smoothing: 1, autoExaggeration: true,
};
const PRESETS = {
  city: { cellMM: 0.35, buildingScale: 1.5, minBuildingMM: 0.8, colorMode: 'single', smoothing: 1, layers: { buildings: true, roofs: true, roads: true, paths: false, rail: false, water: true, green: true, sand: false, trees: true }, hintKm: 1.5 },
  town: { cellMM: 0.5, buildingScale: 2.5, minBuildingMM: 0.6, roadScale: 0.8, colorMode: 'single', smoothing: 1, layers: { buildings: true, roofs: false, roads: true, paths: false, rail: true, water: true, green: true, sand: false, trees: true }, hintKm: 5 },
  landscape: { cellMM: 0.5, colorMode: 'single', smoothing: 1, minRoadMM: 0.5, layers: { buildings: false, roads: true, paths: false, rail: false, water: true, green: true, sand: true, trees: true }, hintKm: 10 },
  mountain: { cellMM: 0.5, colorMode: 'bands', bandCount: 5, smoothing: 1, autoExaggeration: true, layers: { buildings: false, roads: false, paths: false, rail: false, water: true, green: false, sand: false, trees: false }, frame: { enabled: true, scaleBar: true, northArrow: true }, hintKm: 20 },
};

let drawing = false; // dragging out an area on the map
const state = {
  bbox: null,
  settings: defaultSettings(),
  gpx: null,
  gpxName: '',
  gpxRev: 0, // goes up with every new route
  preset: null, // the preset applied last
  presetFrame: false, // the frame was switched on by a preset, not by the user
  result: null,
  busy: false,
  abort: null,
  cache: { elevation: null, features: null },
};

// ------------------------------------------------------------------ map
const map = L.map('map', { zoomControl: true, worldCopyJump: true }).setView([47.3769, 8.5417], 14);
const baseLayers = {
  'OpenStreetMap': L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }),
  'OpenTopoMap': L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
    maxZoom: 17, subdomains: 'abc',
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, SRTM | style © <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)',
  }),
  'Humanitarian': L.tileLayer('https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png', {
    maxZoom: 19, subdomains: 'abc',
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, tiles by <a href="https://www.hotosm.org/">HOT</a>',
  }),
};
baseLayers.OpenStreetMap.addTo(map);
L.control.layers(baseLayers, null, { position: 'topright' }).addTo(map);
L.control.scale({ imperial: false }).addTo(map);
let shapeLayer = null;
let gpxLayer = null;

const M_PER_DEG = 111320;
const cosLat = (lat) => Math.cos((lat * Math.PI) / 180);

/** Force the bbox to the aspect ratio the shape needs (in metres), keeping its centre. */
function normalizeBBox(b, shape) {
  const aspect = SHAPES[shape]?.aspect;
  if (!aspect) return b;
  const { width, height } = bboxSizeMeters(b);
  const w = Math.max(width, height / aspect);
  const h = w * aspect;
  const lat = (b.south + b.north) / 2;
  const lon = (b.west + b.east) / 2;
  const dLon = w / 2 / (M_PER_DEG * cosLat(lat));
  const dLat = h / 2 / M_PER_DEG;
  return { west: lon - dLon, east: lon + dLon, south: lat - dLat, north: lat + dLat };
}

function shapeLatLngs(b, shape) {
  const lat = (b.south + b.north) / 2;
  const lon = (b.west + b.east) / 2;
  const rx = (b.east - b.west) / 2;
  const ry = (b.north - b.south) / 2;
  if (shape === 'circle') {
    return Array.from({ length: 96 }, (_, k) => {
      const a = (k / 96) * Math.PI * 2;
      return [lat + Math.sin(a) * ry, lon + Math.cos(a) * rx];
    });
  }
  if (shape === 'hexagon') {
    return Array.from({ length: 6 }, (_, k) => {
      const a = (k / 6) * Math.PI * 2;
      return [lat + Math.sin(a) * ry / (Math.sqrt(3) / 2), lon + Math.cos(a) * rx];
    });
  }
  return [[b.south, b.west], [b.south, b.east], [b.north, b.east], [b.north, b.west]];
}

/** The same area with its centre between -180 and 180 degrees (the map can be dragged round the globe). */
function wrapLon(b) {
  const turns = Math.round((b.west + b.east) / 2 / 360) * 360;
  return turns ? { ...b, west: b.west - turns, east: b.east - turns } : b;
}

function setBBox(b, { fit = false } = {}) {
  if (![b.west, b.south, b.east, b.north].every(Number.isFinite)) return;
  state.bbox = wrapLon(normalizeBBox(b, state.settings.shape));
  drawShape();
  if (fit) map.fitBounds(shapeLayer.getBounds(), { padding: [40, 40] });
  updateAreaCard();
  const u = new URL(location.href);
  u.searchParams.set('area', [state.bbox.west, state.bbox.south, state.bbox.east, state.bbox.north].map((v) => v.toFixed(5)).join(','));
  u.searchParams.set('shape', state.settings.shape);
  history.replaceState(null, '', u);
}

function drawShape() {
  shapeLayer?.remove();
  if (!state.bbox) return;
  const tip = sizeTip(state.bbox);
  shapeLayer = L.polygon(shapeLatLngs(state.bbox, state.settings.shape), {
    color: tip.ok ? '#2f7d5b' : '#c0392b', weight: 2.5, fillOpacity: 0.07, dashArray: state.busy ? '6 6' : null,
  }).addTo(map);
  shapeLayer.bindTooltip(tip.html, { permanent: true, direction: 'center', className: 'size-tip editable', opacity: 0.95, offset: [0, 46], interactive: true });
  shapeLayer.getTooltip().on('click', openSizeEditor);
  updateHandles();
}

/** Click the size label: type the area width and the print width. */
function openSizeEditor() {
  if (!state.bbox) return;
  const s = state.settings;
  const { width } = bboxSizeMeters(state.bbox);
  const form = document.createElement('form');
  form.className = 'size-editor';
  const field = (label, unit, value, attrs) => {
    const l = document.createElement('label');
    const input = Object.assign(document.createElement('input'), { type: 'number', value, ...attrs });
    const u = document.createElement('span');
    u.className = 'unit';
    u.textContent = unit;
    l.append(label, input, u);
    form.append(l);
    return input;
  };
  const km = field('Area width', 'km', +(width / 1000).toFixed(2), { min: 0.1, max: MAX_SIDE_KM, step: 0.01, required: true });
  const mm = field('Print width', 'mm', s.widthMM, { min: 30, max: 500, step: 1, required: true });
  const row = document.createElement('div');
  row.className = 'row';
  const ok = Object.assign(document.createElement('button'), { type: 'submit', className: 'primary', textContent: 'Apply' });
  const cancel = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Cancel' });
  row.append(ok, cancel);
  form.append(row);
  const popup = L.popup({ className: 'size-popup', closeButton: false, autoPan: true, maxWidth: 260 })
    .setLatLng(areaCentre(state.bbox)).setContent(form).openOn(map);
  L.DomEvent.disableClickPropagation(form);
  cancel.addEventListener('click', () => map.closePopup(popup));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const k = parseFloat(km.value), m = parseFloat(mm.value);
    if (!(k >= 0.1 && k <= MAX_SIDE_KM) || !(m >= 30 && m <= 500)) return;
    map.closePopup(popup);
    if (m !== s.widthMM) {
      s.widthMM = m;
      // a typed print width wins over fitting to the printer bed
      if (currentBed()) { s.fitBed = false; writeInput($('fitBed'), false); }
      writeInput($('widthMM'), m);
    }
    const aspect = SHAPES[s.shape]?.aspect ?? 0.75;
    setBBox(areaFromCentre(areaCentre(state.bbox), (k * 1000) / 2, ((k * 1000) / 2) * aspect));
  });
  setTimeout(() => { km.focus(); km.select(); }, 50);
}

/** Cheap redraw while something is being dragged; setBBox does the rest at the end. */
function previewArea(b, { label = false } = {}) {
  state.bbox = b;
  if (!shapeLayer) return;
  shapeLayer.setLatLngs(shapeLatLngs(b, state.settings.shape));
  shapeLayer.getTooltip()?.setLatLng([(b.south + b.north) / 2, (b.west + b.east) / 2]);
  if (label) shapeLayer.setTooltipContent(sizeTip(b).html);
  updateHandles();
}

// ---- handles on the area: move (centre) and resize (corners) ----
const handles = { layer: L.layerGroup(), move: null, corners: [] };
const MOVE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l3 3h-2v4h-2V5H9zm0 20l-3-3h2v-4h2v4h2zM2 12l3-3v2h4v2H5v2zm20 0l-3 3v-2h-4v-2h4V9z"/></svg>';
const RESIZE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h7L8.5 6.5l9 9L20 13v7h-7l2.5-2.5-9-9L4 11z"/></svg>';

function areaCentre(b) {
  return L.latLng((b.south + b.north) / 2, (b.west + b.east) / 2);
}
/** An area of the given half-size in metres around a centre. */
function areaFromCentre(c, halfW, halfH) {
  const dLat = halfH / M_PER_DEG;
  const dLon = halfW / (M_PER_DEG * cosLat(c.lat));
  return { west: c.lng - dLon, east: c.lng + dLon, south: c.lat - dLat, north: c.lat + dLat };
}

function makeHandles() {
  const mk = (cls, html, title) => L.marker([0, 0], {
    draggable: true, keyboard: true, title, zIndexOffset: 1000,
    icon: L.divIcon({ className: `area-handle ${cls}`, html, iconSize: [34, 34], iconAnchor: [17, 17] }),
  });
  // move: drag the centre; arrow keys nudge by a tenth of the area
  handles.move = mk('move', MOVE_ICON, 'Drag to move the area (arrow keys nudge it)');
  let size = null;
  handles.move.on('dragstart', () => { const { width, height } = bboxSizeMeters(state.bbox); size = { halfW: width / 2, halfH: height / 2 }; });
  handles.move.on('drag', (e) => previewArea(areaFromCentre(e.target.getLatLng(), size.halfW, size.halfH), { label: true }));
  handles.move.on('dragend', () => setBBox(state.bbox));
  handles.move.on('add', () => {
    handles.move.getElement()?.addEventListener('keydown', (e) => {
      const step = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];
      if (!step || !state.bbox) return;
      e.preventDefault();
      e.stopPropagation();
      const b = state.bbox;
      const dx = ((b.east - b.west) / 10) * step[0], dy = ((b.north - b.south) / 10) * step[1];
      setBBox({ west: b.west + dx, east: b.east + dx, south: b.south + dy, north: b.north + dy });
      handles.move.getElement()?.focus();
    });
  });
  // resize: any corner, around the centre, keeping the shape's proportions
  handles.corners = ['nw', 'ne', 'se', 'sw'].map((corner) => {
    const h = mk(`resize ${corner}`, RESIZE_ICON, 'Drag to resize the area');
    // the handle may sit anywhere on its diagonal (see updateHandles), so the
    // new size is the old size scaled by how far it is now from the centre
    let start = null;
    h.on('dragstart', (e) => {
      const centre = areaCentre(state.bbox);
      const { width } = bboxSizeMeters(state.bbox);
      const d0 = map.latLngToContainerPoint(e.target.getLatLng()).distanceTo(map.latLngToContainerPoint(centre));
      start = { centre, halfW: width / 2, d0: Math.max(8, d0) };
    });
    h.on('drag', (e) => {
      const aspect = SHAPES[state.settings.shape]?.aspect ?? 0.75;
      const d = map.latLngToContainerPoint(e.target.getLatLng()).distanceTo(map.latLngToContainerPoint(start.centre));
      const halfW = Math.min(MAX_SIDE_KM * 500, Math.max(50, start.halfW * (d / start.d0)));
      previewArea(areaFromCentre(start.centre, halfW, halfW * aspect), { label: true });
    });
    h.on('dragend', () => setBBox(state.bbox));
    h.corner = corner;
    return h;
  });
  for (const h of [handles.move, ...handles.corners]) handles.layer.addLayer(h);
}

function updateHandles() {
  if (!handles.move) makeHandles();
  const show = !!state.bbox && !drawing;
  if (!show) { handles.layer.remove(); return; }
  if (!map.hasLayer(handles.layer)) handles.layer.addTo(map);
  const b = state.bbox;
  const dragging = (h) => h.dragging?._draggable?._moving;
  if (!dragging(handles.move)) handles.move.setLatLng(areaCentre(b));
  // on the corners, but never more than HANDLE_REACH px from the centre, so
  // they stay in view and within reach on large areas
  const c = map.latLngToContainerPoint(areaCentre(b));
  const at = { nw: [b.north, b.west], ne: [b.north, b.east], se: [b.south, b.east], sw: [b.south, b.west] };
  for (const h of handles.corners) {
    if (dragging(h)) continue;
    const p = map.latLngToContainerPoint(at[h.corner]);
    const v = p.subtract(c);
    const len = Math.hypot(v.x, v.y);
    h.setLatLng(len > HANDLE_REACH ? map.containerPointToLatLng(c.add(v.multiplyBy(HANDLE_REACH / len))) : at[h.corner]);
  }
}
const HANDLE_REACH = 132;
map.on('zoomend', () => updateHandles());

// Dragging the map moves the area with it, like a viewfinder: the outline
// keeps its place on screen and its real size, so you slide the map under it.
// Zooming changes the scale as usual. Only map drags (mouse, touch, inertia)
// do this; searching or fitting the view never moves the area.
{
  let follow = null; // { px: area centre in the map container, halfW, halfH: metres }
  map.on('dragstart', () => {
    follow = null;
    if (!state.bbox || !state.settings.areaFollowsMap || drawing) return;
    const b = state.bbox;
    const { width, height } = bboxSizeMeters(b);
    const centre = L.latLng((b.south + b.north) / 2, (b.west + b.east) / 2);
    follow = { px: map.latLngToContainerPoint(centre), halfW: width / 2, halfH: height / 2 };
  });
  const moveArea = () => {
    if (!follow) return;
    const c = map.containerPointToLatLng(follow.px);
    const dLat = follow.halfH / M_PER_DEG;
    const dLon = follow.halfW / (M_PER_DEG * cosLat(c.lat));
    // light update while moving; the full one (card, URL) happens at the end
    previewArea({ west: c.lng - dLon, east: c.lng + dLon, south: c.lat - dLat, north: c.lat + dLat });
  };
  map.on('move', moveArea);
  // moveend comes after any inertia glide
  map.on('moveend', () => {
    if (!follow) return;
    moveArea();
    follow = null;
    setBBox(state.bbox);
  });
}

/**
 * What an area would print as with the current settings: model width (bed-
 * fitted when that's on), print size, scale, and whether it fits the printer.
 */
function sizeTip(b) {
  const s = state.settings;
  const n = normalizeBBox(b, s.shape);
  const { width, height } = bboxSizeMeters(n);
  const aspect = height / width;
  const fr = s.frame.enabled ? 2 * s.frame.widthMM : 0;
  const bed = currentBed(s);
  let wMM = s.widthMM;
  if (bed && s.fitBed) wMM = bedFitWidth(bed, aspect, fr, s);
  const fp = { w: wMM + fr, d: aspect * wMM + fr };
  const ok = !bed || fitsBed(fp, bed);
  const mPerMM = width / wMM;
  const lines = [
    `${fmtKm(width)} × ${fmtKm(height)}`,
    `${fp.w.toFixed(0)} × ${fp.d.toFixed(0)} mm · 1:${Math.round(mPerMM * 1000).toLocaleString()}`,
  ];
  if (bed) lines.push(ok ? `<span class="good">✓ fits ${escapeHtml(bed.name.replace('Bambu Lab ', ''))}</span>` : `<span class="bad">✗ too big for ${escapeHtml(bed.name.replace('Bambu Lab ', ''))}</span>`);
  if (s.layers.buildings && mPerMM > 40) lines.push('<span class="bad">small buildings will be tiny</span>');
  return { ok, html: lines.join('<br>') };
}

const fmtKm = (m) => (m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 1 : 2)} km` : `${Math.round(m)} m`);

function areaLimits() {
  if (!state.bbox) return { tooBig: false, osmOff: false };
  const { width, height } = bboxSizeMeters(state.bbox);
  return {
    width, height,
    tooBig: width / 1000 > MAX_SIDE_KM || height / 1000 > MAX_SIDE_KM,
    osmOff: width / 1000 > MAX_OSM_SIDE_KM || height / 1000 > MAX_OSM_SIDE_KM,
    // beyond the edge of the map data (the date line and the poles)
    offMap: !cleanBBox(state.bbox),
  };
}

/** Show the printer bed under the model in the 3D preview. */
function updateBedPreview() {
  if (!state.result) return;
  const bed = currentBed();
  preview.setBed(bed && { ...bed, towerRoom: bedSpace(bed).tower });
}

function bedLine() {
  const bed = currentBed();
  const fp = printFootprint();
  if (!bed || !fp) return '';
  const ok = fitsBed(fp, bed);
  const tall = state.result && bed.h && state.result.stats.maxZ > bed.h - 1
    ? `<p class="error">The last model is ${state.result.stats.maxZ.toFixed(0)} mm tall; the ${escapeHtml(bed.name)} prints up to ${bed.h} mm. Lower the building height scale or exaggeration.</p>`
    : '';
  return tall + (ok
    ? `<p class="ok">✓ Fits the ${escapeHtml(bed.name)} bed (${bed.w} × ${bed.d} mm)${bedSpace(bed).tower ? ', with room for the prime tower' : ''}.</p>`
    : `<p class="error">Larger than the ${escapeHtml(bed.name)} bed (${bed.w} × ${bed.d} mm). Turn on “Fit the model to the bed” or lower the model width.</p>`);
}

function updateAreaCard() {
  if (state.bbox) fitToBed(); // first: the width decides whether the model is up to date
  scheduleSave();
  renderFilamentList();
  updateGuide();
  const card = $('area-card');
  if (state.bbox && !drawing) drawShape(); // keep the size label on the map current
  if (!state.bbox) {
    card.innerHTML = '<p class="muted">Draw an area on the map, search for a place, or open a project.</p>';
    $('generate').disabled = true;
    return;
  }
  const s = state.settings;
  const { width, height, tooBig, osmOff, offMap } = areaLimits();
  const wMM = s.widthMM;
  const hMM = (height / width) * wMM;
  const frame = s.frame.enabled ? 2 * s.frame.widthMM : 0;
  const scale = Math.round(width / (wMM / 1000));
  const { cols, rows } = gridSize(wMM, hMM, s.cellMM);
  card.innerHTML = `
    <dl>
      <dt>Real size</dt><dd>${fmtKm(width)} × ${fmtKm(height)}</dd>
      <dt>Print size</dt><dd><b>${(wMM + frame).toFixed(0)} × ${(hMM + frame).toFixed(0)} mm</b></dd>
      <dt>Scale</dt><dd>1 : ${scale.toLocaleString()}</dd>
      <dt>1 mm on the model</dt><dd>${fmtKm(width / wMM)}</dd>
      <dt>Terrain grid</dt><dd>${cols} × ${rows}</dd>
    </dl>
    ${bedLine()}
    ${offMap ? '<p class="error">This area crosses the date line or reaches too close to a pole, where the free map data ends. Move it a little.</p>' : ''}
    ${tooBig ? `<p class="error">Too large: max ${MAX_SIDE_KM} km per side.</p>` : ''}
    ${!tooBig && osmOff ? `<p class="muted">Over ${MAX_OSM_SIDE_KM} km: map layers are skipped to spare the free OSM servers. Terrain${state.gpx ? ' and GPX' : ''} only.</p>` : ''}
    ${!osmOff && s.layers.buildings && width > 4000 ? '<p class="muted">Large area with buildings: generation may take a while; consider raising the building height scale.</p>' : ''}`;
  $('generate').disabled = tooBig || offMap || state.busy;
}

// drawing with pointer events (mouse, pen and touch)
function setDrawing(on) {
  drawing = on;
  updateHandles();
  $('map').classList.toggle('drawing', on);
  $('draw').textContent = on ? 'Drag on the map…' : 'Draw on map';
  if (on) { map.dragging.disable(); map.boxZoom.disable(); } else { map.dragging.enable(); map.boxZoom.enable(); }
}
$('draw').addEventListener('click', () => { setDrawing(!drawing); showView('map'); });
{
  let start = null;
  let temp = null;
  const el = map.getContainer();
  const boundsOf = (a, b) => {
    const shape = state.settings.shape;
    if (shape === 'circle' || shape === 'hexagon' || shape === 'square') {
      // drag from the centre outward
      const dx = Math.abs(b.lng - a.lng) * cosLat(a.lat), dy = Math.abs(b.lat - a.lat);
      const r = Math.max(dx, dy);
      return { west: a.lng - r / cosLat(a.lat), east: a.lng + r / cosLat(a.lat), south: a.lat - r, north: a.lat + r };
    }
    const lb = L.latLngBounds(a, b);
    return { west: lb.getWest(), south: lb.getSouth(), east: lb.getEast(), north: lb.getNorth() };
  };
  /** Forget a half-drawn area (Escape, or the system took the touch away). */
  const abandon = () => {
    temp?.remove();
    temp = null;
    start = null;
  };
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !drawing) return;
    abandon();
    setDrawing(false);
  });
  el.addEventListener('pointercancel', abandon);
  el.addEventListener('pointerdown', (e) => {
    if (!drawing || e.button > 0 || !e.isPrimary) return;
    start = map.mouseEventToLatLng(e);
    el.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  el.addEventListener('pointermove', (e) => {
    if (!start || !e.isPrimary) return;
    const b = normalizeBBox(boundsOf(start, map.mouseEventToLatLng(e)), state.settings.shape);
    temp?.remove();
    const tip = sizeTip(b);
    temp = L.polygon(shapeLatLngs(b, state.settings.shape), { color: tip.ok ? '#2f7d5b' : '#c0392b', weight: 2, dashArray: '4 4', fillOpacity: 0.05 }).addTo(map);
    temp.bindTooltip(tip.html, { permanent: true, direction: 'center', className: 'size-tip' }).openTooltip();
  });
  el.addEventListener('pointerup', (e) => {
    if (!start || !e.isPrimary) return;
    const b = boundsOf(start, map.mouseEventToLatLng(e));
    abandon();
    setDrawing(false);
    if (b.east - b.west < 1e-5 || b.north - b.south < 1e-5) return;
    state.lastPlace = null; // the drawn area replaces the searched place
    setBBox(b);
  });
}
$('use-view').addEventListener('click', () => {
  const b = map.getBounds().pad(-0.12);
  state.lastPlace = null;
  setBBox({ west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() });
});
/** A km-wide area (height from the shape) centred on a point. */
function areaAround(lat, lon, km) {
  const aspect = SHAPES[state.settings.shape].aspect ?? 0.75;
  const dLon = (km * 500) / (M_PER_DEG * cosLat(lat));
  const dLat = (km * 500 * aspect) / M_PER_DEG;
  return { west: lon - dLon, east: lon + dLon, south: lat - dLat, north: lat + dLat };
}

$('area-size').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-km]');
  if (!b) return;
  const s = state.settings;
  const km = b.dataset.km;
  s.areaKm = km === 'fit' || km === 'best' ? km : parseFloat(km);
  refreshDependents();
  scheduleSave();
  if (s.areaKm === 'fit' || s.areaKm === 'best') {
    // these need to know the place, so without one they wait for the next search
    if (state.lastPlace) goToPlace(state.lastPlace, { stay: true });
    else setStatus(`“${b.textContent.trim()}” sizes the area to the place you search for: search for one above.`);
    return;
  }
  // resize the current area around its centre, or place one at the map centre
  const c = state.bbox
    ? { lat: (state.bbox.south + state.bbox.north) / 2, lng: (state.bbox.west + state.bbox.east) / 2 }
    : map.getCenter();
  showView('map');
  setBBox(areaAround(c.lat, c.lng, s.areaKm), { fit: true });
});

$('custom-place').addEventListener('click', () => {
  const km = parseFloat($('custom-km').value);
  if (!(km > 0)) return;
  const c = map.getCenter();
  state.lastPlace = null;
  setBBox(areaAround(c.lat, c.lng, Math.min(km, MAX_SIDE_KM)), { fit: true });
});

// ------------------------------------------------------------------ search
// Suggestions appear while typing (Photon); Enter or a click picks one.
// Enter before any suggestion has arrived runs the full search (Nominatim).
const suggest = { items: [], active: -1, timer: 0, abort: null, query: '' };

function closeSuggestions() {
  clearTimeout(suggest.timer);
  suggest.abort?.abort();
  suggest.items = [];
  suggest.active = -1;
  const list = $('search-results');
  if (list.dataset.mode === 'suggest') { list.hidden = true; list.replaceChildren(); }
  $('search-q').setAttribute('aria-expanded', 'false');
  $('search-q').removeAttribute('aria-activedescendant');
}

function renderSuggestions() {
  const list = $('search-results');
  list.dataset.mode = 'suggest';
  list.replaceChildren();
  suggest.items.forEach((r, k) => {
    const li = document.createElement('li');
    li.id = `suggestion-${k}`;
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', String(k === suggest.active));
    li.classList.toggle('active', k === suggest.active);
    const b = document.createElement('b');
    b.textContent = r.label;
    li.append(b);
    if (r.detail) {
      const small = document.createElement('small');
      small.textContent = r.detail;
      li.append(small);
    }
    // pointerdown, not click: the input's blur would close the list first
    li.addEventListener('pointerdown', (e) => { e.preventDefault(); pickSuggestion(k); });
    list.append(li);
  });
  const open = suggest.items.length > 0;
  list.hidden = !open;
  $('search-q').setAttribute('aria-expanded', String(open));
  if (suggest.active >= 0) $('search-q').setAttribute('aria-activedescendant', `suggestion-${suggest.active}`);
  else $('search-q').removeAttribute('aria-activedescendant');
}

function pickSuggestion(k) {
  const r = suggest.items[k];
  if (!r) return;
  $('search-q').value = r.name;
  closeSuggestions();
  goToPlace(r);
}

$('search-q').addEventListener('input', () => {
  const q = $('search-q').value.trim();
  clearTimeout(suggest.timer);
  suggest.abort?.abort();
  if (q.length < 3) { closeSuggestions(); return; }
  suggest.timer = setTimeout(async () => {
    const ctl = new AbortController();
    suggest.abort = ctl;
    try {
      const c = map.getCenter();
      const opts = { signal: ctl.signal, near: { lat: c.lat, lon: c.lng }, lang: (navigator.language || 'en').slice(0, 2) };
      // one retry: a dropped connection shouldn't mean no suggestions
      const items = await suggestPlaces(q, opts).catch(async (err) => {
        if (ctl.signal.aborted) throw err;
        await new Promise((r) => setTimeout(r, 600));
        return suggestPlaces(q, opts);
      });
      if (ctl.signal.aborted || $('search-q').value.trim() !== q) return;
      suggest.items = items;
      suggest.active = -1;
      suggest.query = q;
      renderSuggestions();
    } catch (err) {
      if (err.name !== 'AbortError') console.warn('Suggestions unavailable:', err.message);
    }
  }, 250);
});

$('search-q').addEventListener('keydown', (e) => {
  const n = suggest.items.length;
  if (e.key === 'ArrowDown' && n) {
    e.preventDefault();
    suggest.active = (suggest.active + 1) % n;
    renderSuggestions();
  } else if (e.key === 'ArrowUp' && n) {
    e.preventDefault();
    suggest.active = suggest.active <= 0 ? n - 1 : suggest.active - 1;
    renderSuggestions();
  } else if (e.key === 'Escape' && n) {
    e.preventDefault();
    closeSuggestions();
  } else if (e.key === 'Enter' && n && suggest.query === $('search-q').value.trim()) {
    // the list matches what's typed: take the highlighted (or first) suggestion
    e.preventDefault();
    pickSuggestion(Math.max(0, suggest.active));
  }
});
$('search-q').addEventListener('blur', () => {
  setTimeout(closeSuggestions, 150);
  document.body.classList.remove('searching');
});
// phones: give the suggestions room above the on-screen keyboard
$('search-q').addEventListener('focus', () => {
  if (!isPhone()) return;
  document.body.classList.add('searching');
  setTimeout(() => $('search').scrollIntoView({ block: 'start', behavior: 'smooth' }), 250);
});

let searchRun = 0;
$('search').addEventListener('submit', async (e) => {
  e.preventDefault();
  closeSuggestions();
  const q = $('search-q').value.trim();
  const list = $('search-results');
  list.dataset.mode = 'results';
  if (!q) return;
  list.hidden = false;
  list.innerHTML = '<li>Searching…</li>';
  try {
    const run = ++searchRun;
    const results = await searchPlace(q);
    if (run !== searchRun) return; // a newer search is on its way
    list.innerHTML = '';
    if (!results.length) list.innerHTML = '<li>No results</li>';
    results.forEach((r, k) => {
      const li = document.createElement('li');
      li.tabIndex = 0;
      li.textContent = r.name;
      const go = () => {
        for (const el of list.children) el.classList.toggle('chosen', el === li);
        goToPlace(r);
      };
      li.addEventListener('click', go);
      li.addEventListener('keydown', (ev) => ev.key === 'Enter' && go());
      list.appendChild(li);
      if (k === 0) go(); // Enter goes straight to the best match
    });
    // only keep the list when there are alternatives to pick from
    list.hidden = results.length < 2;
  } catch (err) {
    list.innerHTML = `<li class="error">${escapeHtml(err.message)}</li>`;
  }
});

/** Show a search result and select an area there, ready to generate. */
function goToPlace(r, { stay = false } = {}) {
  showView('map');
  state.lastPlace = r;
  const lat = Number(r.lat), lon = Number(r.lon);
  let b = null;
  let km = state.settings.areaKm;
  let best = null;
  if (km === 'best') {
    best = bestView(r);
    // same kind of place as before: keep whatever was changed since
    if (best.preset !== state.preset) applyPreset(best.preset);
    km = best.km;
  }
  if (km === 'fit' && r.bbox) {
    // the place's own extent, at least 300 m and at most the map-layer limit
    const [south, north, west, east] = r.bbox.map(Number);
    const { width, height } = bboxSizeMeters({ west, east, south, north });
    if (Math.max(width, height) <= MAX_OSM_SIDE_KM * 1000) {
      const pad = Math.max(0, 300 - Math.min(width, height)) / 2 / M_PER_DEG;
      b = { west: west - pad, east: east + pad, south: south - pad, north: north + pad };
    } else b = areaAround(lat, lon, 10);
  }
  b ??= areaAround(lat, lon, km === 'fit' ? 2 : km);
  setBBox(b, { fit: true });
  revealView();
  // fill the frame label, but never overwrite one the user typed
  const label = state.settings.frame.label;
  if (!label || label === state.autoLabel) {
    state.autoLabel = r.name.split(',')[0].trim().toUpperCase().slice(0, 32);
    state.settings.frame.label = state.autoLabel;
    renderSettings();
  }
  const place = r.name.split(',')[0];
  if (best) setStatus(`Best view for ${place} (${best.what}): ${PRESET_NAMES[best.preset]} preset${typeof best.km === 'number' ? `, ${best.km} km` : ''}.`);
  else setStatus(`Area set around ${place}.`);
  // next step: size, printer and colours
  if (!stay) showPanelTab('model');
}

const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ------------------------------------------------------------------ settings binding
const get = (obj, path) => path.split('.').reduce((o, k) => o?.[k], obj);
const set = (obj, path, v) => {
  const keys = path.split('.');
  const last = keys.pop();
  keys.reduce((o, k) => (o[k] ??= {}), obj)[last] = v;
};

/** id -> settings path; the input type decides how values are read. */
const BINDINGS = {
  widthMM: 'widthMM', baseMM: 'baseMM', cellMM: 'cellMM', elevation: 'elevation', autoExaggeration: 'autoExaggeration',
  exaggeration: 'exaggeration', smoothing: 'smoothing', elevationSource: 'elevationSource', colorMode: 'colorMode',
  bandCount: 'bandCount', gpxWidthMM: 'gpxWidthMM',
  'frame-enabled': 'frame.enabled', 'frame-widthMM': 'frame.widthMM', 'frame-heightMM': 'frame.heightMM',
  'frame-label': 'frame.label', 'frame-scaleBar': 'frame.scaleBar', 'frame-northArrow': 'frame.northArrow',
  'frame-textDepthMM': 'frame.textDepthMM',
  printer: 'printer', bedW: 'bedW', bedD: 'bedD', fitBed: 'fitBed',
  printStyle: 'printStyle', filaments: 'filaments', slicer: 'slicer', areaFollowsMap: 'areaFollowsMap', primeTower: 'primeTower',
};
// extra actions after some inputs change
const AFTER = {
  // typing a width means the user wants that width, not the bed-fitted one
  widthMM: () => { if (currentBed()) { state.settings.fitBed = false; writeInput($('fitBed'), false); } },
  printer: () => {
    const s = state.settings;
    s.fitBed = true;
    writeInput($('fitBed'), true);
    const bed = currentBed();
    if (bed?.slicer) { s.slicer = bed.slicer; writeInput($('slicer'), s.slicer); }
    updateBedPreview();
    renderLegend();
  },
  filaments: () => { renderLegend(); updateBedPreview(); },
  primeTower: () => updateBedPreview(),
  bedW: () => updateBedPreview(),
  bedD: () => updateBedPreview(),
};

function readInput(el) {
  if (el.type === 'checkbox') return el.checked;
  if (el.type === 'number') return parseFloat(el.value);
  if (el.tagName === 'SELECT' && /^-?\d+(\.\d+)?$/.test(el.value)) return parseFloat(el.value);
  return el.value;
}
function writeInput(el, v) {
  if (el.type === 'checkbox') el.checked = !!v;
  else el.value = v ?? '';
}
function bindInput(el, path, after) {
  el.addEventListener(el.type === 'text' ? 'input' : 'change', () => {
    let v = readInput(el);
    if (el.type === 'number') {
      if (!Number.isFinite(v)) v = get(state.settings, path);
      v = Math.min(parseFloat(el.max) || Infinity, Math.max(parseFloat(el.min) || -Infinity, v));
      el.value = v;
    }
    set(state.settings, path, v);
    after?.();
    refreshDependents();
    updateAreaCard();
  });
}
for (const [id, path] of Object.entries(BINDINGS)) bindInput($(id), path, AFTER[id]);
$('shape').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-v]');
  if (!b) return;
  state.settings.shape = b.dataset.v;
  renderSettings();
  if (state.bbox) setBBox(state.bbox);
});
for (const el of document.querySelectorAll('input[data-color]')) {
  el.addEventListener('input', () => {
    state.settings.colors[el.dataset.color] = el.value;
    preview.setColor(el.dataset.color, el.value);
    renderLegend();
  });
}

function refreshDependents() {
  const s = state.settings;
  const flat = s.printStyle === 'flat';
  const show = { elevation: s.elevation, bands: s.colorMode === 'bands', frame: s.frame.enabled, relief: !flat, flat };
  for (const el of document.querySelectorAll('[data-needs]')) el.hidden = !show[el.dataset.needs];
  $('exaggeration').disabled = s.autoExaggeration;
  $('elev-credit').textContent = usesElevation(s) ? ELEVATION_SOURCES[s.elevationSource].attribution + ' · ' : '';
  for (const b of $('shape').querySelectorAll('button')) b.classList.toggle('active', b.dataset.v === s.shape);
  for (const b of $('area-size').querySelectorAll('button')) b.classList.toggle('active', b.dataset.km === String(s.areaKm));
  $('printer-custom').hidden = s.printer !== 'custom';
  for (const el of document.querySelectorAll('[data-needs-printer]')) el.hidden = !s.printer;
  renderBandColors();
}

function renderBandColors() {
  const box = $('band-colors');
  const n = state.settings.bandCount;
  box.innerHTML = '';
  for (let k = 0; k < n; k++) {
    const c = document.createElement('input');
    c.type = 'color';
    c.value = state.settings.bandColors[k] ?? DEFAULT_BANDS[k];
    c.title = k === 0 ? 'Lowest band (terrain colour)' : `Band ${k + 1}`;
    c.addEventListener('input', () => {
      state.settings.bandColors[k] = c.value;
      preview.setColor(k === 0 ? 'terrain' : `band${k + 1}`, c.value);
      renderLegend();
    });
    box.appendChild(c);
  }
}

function renderLayers() {
  const box = $('layers');
  box.innerHTML = '';
  const s = state.settings;
  const terrain = document.createElement('div');
  terrain.className = 'lyr';
  terrain.innerHTML = '<div class="head"><span class="fixed">Terrain & base</span></div>';
  terrain.querySelector('.head').appendChild(colorInput('terrain'));
  box.appendChild(terrain);
  for (const l of LAYERS) {
    const el = document.createElement('div');
    el.className = 'lyr' + (s.layers[l.id] ? '' : ' off');
    el.innerHTML = `<div class="head"><label class="switch"><input type="checkbox" ${s.layers[l.id] ? 'checked' : ''} /><span></span>${l.label}</label></div>`;
    el.querySelector('.head').appendChild(colorInput(l.id));
    el.querySelector('input[type=checkbox]').addEventListener('change', (e) => {
      s.layers[l.id] = e.target.checked;
      el.classList.toggle('off', !e.target.checked);
      // off: hide that part of the current model now (preview and downloads);
      // on: shown again if the model has it, otherwise it needs Generate
      if (preview.meshes.has(l.id)) preview.setVisible(l.id, e.target.checked);
      renderLegend();
      updateAreaCard();
    });
    if (l.options || l.hint) {
      const body = document.createElement('div');
      body.className = 'body';
      if (l.hint) body.insertAdjacentHTML('beforeend', `<p class="hint">${l.hint}</p>`);
      for (const o of l.options ?? []) {
        if (o.select) {
          const lab = document.createElement('label');
          lab.append(o.label);
          const sel = document.createElement('select');
          for (const [v, text] of o.choices) sel.append(new Option(text, v, false, s[o.select] === v));
          sel.addEventListener('change', () => { s[o.select] = sel.value; updateAreaCard(); });
          lab.append(sel);
          body.appendChild(lab);
        } else if (o.flag) {
          const lab = document.createElement('label');
          lab.className = 'switch';
          lab.innerHTML = `<input type="checkbox" ${s[o.flag] ? 'checked' : ''} /><span></span>${o.label}`;
          lab.querySelector('input').addEventListener('change', (e) => { s[o.flag] = e.target.checked; updateAreaCard(); });
          body.appendChild(lab);
        } else if (o.layer) {
          const lab = document.createElement('label');
          lab.className = 'switch';
          lab.innerHTML = `<input type="checkbox" ${s.layers[o.layer] ? 'checked' : ''} /><span></span>${o.label}`;
          lab.querySelector('input').addEventListener('change', (e) => { s.layers[o.layer] = e.target.checked; updateAreaCard(); });
          body.appendChild(lab);
        } else {
          const lab = document.createElement('label');
          lab.innerHTML = `${o.label} <span class="unit">${o.unit}</span><input type="number" min="${o.min}" max="${o.max}" step="${o.step}" value="${s[o.key]}" />`;
          bindInput(lab.querySelector('input'), o.key);
          body.appendChild(lab);
        }
      }
      el.appendChild(body);
    }
    box.appendChild(el);
  }
}

function colorInput(id) {
  const c = document.createElement('input');
  c.type = 'color';
  c.value = state.settings.colors[id];
  c.title = 'Colour in preview and 3MF';
  c.addEventListener('input', () => {
    state.settings.colors[id] = c.value;
    preview.setColor(id, c.value);
    renderLegend();
  });
  return c;
}

function renderSettings() {
  for (const [id, path] of Object.entries(BINDINGS)) writeInput($(id), get(state.settings, path));
  for (const el of document.querySelectorAll('input[data-color]')) el.value = state.settings.colors[el.dataset.color];
  renderLayers();
  refreshDependents();
  updateAreaCard();
}

function applyPreset(name) {
  if (!Object.hasOwn(PRESETS, name)) return null;
  const p = PRESETS[name];
  const { hintKm, layers, frame, ...rest } = p;
  const s = state.settings;
  Object.assign(s, PRESET_BASE, rest);
  Object.assign(s.layers, layers);
  if (frame) {
    state.presetFrame ||= !s.frame.enabled;
    Object.assign(s.frame, frame);
  } else if (state.presetFrame) {
    s.frame.enabled = false;
    state.presetFrame = false;
  }
  state.preset = name;
  renderSettings();
  recolorPreview();
  return p;
}

$('preset').addEventListener('change', (e) => {
  const p = applyPreset(e.target.value);
  e.target.value = '';
  if (p) setStatus(`Preset applied. Works best for areas around ${p.hintKm} km wide.`);
});


// ------------------------------------------------------------------ GPX
$('gpx').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  const info = $('gpx-info');
  if (!file) return;
  try {
    const lines = parseGpx(await file.text()); // a bad file leaves the current route alone
    state.gpx = lines;
    state.gpxName = file.name;
    state.gpxRev++;
    state.lastPlace = null;
    showGpx();
    const b = linesBBox(state.gpx);
    const padX = (b.east - b.west) * 0.1 || 0.003;
    const padY = (b.north - b.south) * 0.1 || 0.003;
    setBBox({ west: b.west - padX, south: b.south - padY, east: b.east + padX, north: b.north + padY }, { fit: true });
  } catch (err) {
    info.hidden = false;
    info.innerHTML = `<span class="error">${escapeHtml(err.message)}</span>`;
    if (state.gpx) info.append(` Still using ${state.gpxName}.`);
  }
  e.target.value = '';
});
$('gpx-clear').addEventListener('click', () => { state.gpx = null; state.gpxName = ''; state.gpxRev++; showGpx(); updateAreaCard(); });
function showGpx() {
  gpxLayer?.remove();
  gpxLayer = null;
  const info = $('gpx-info');
  $('gpx-tools').hidden = !state.gpx;
  info.hidden = !state.gpx;
  if (!state.gpx) return;
  gpxLayer = L.polyline(state.gpx.map((l) => l.map(([lon, lat]) => [lat, lon])), { color: state.settings.colors.gpx, weight: 4 }).addTo(map);
  const pts = state.gpx.reduce((n, l) => n + l.length, 0);
  let km = 0;
  for (const l of state.gpx) for (let i = 1; i < l.length; i++) {
    km += Math.hypot((l[i][0] - l[i - 1][0]) * cosLat(l[i][1]), l[i][1] - l[i - 1][1]) * 111.32;
  }
  info.textContent = `${state.gpxName}: ${km.toFixed(1)} km, ${pts.toLocaleString()} points. Embossed as its own part.`;
}

// ------------------------------------------------------------------ panel + view tabs
// ------------------------------------------------------------------ guided steps
// 1 Area -> 2 Model -> 3 Layers -> 4 Frame -> Generate -> Download.
const visited = new Set(['area']);
function showPanelTab(name) {
  visited.add(name);
  for (const x of document.querySelectorAll('.ptabs button')) x.classList.toggle('active', x.dataset.tab === name);
  // step 1 only chooses the area: the bar offers Next instead of Generate and downloads
  document.body.classList.toggle('step-area', name === 'area');
  for (const p of document.querySelectorAll('[data-pane]')) p.classList.toggle('active', p.dataset.pane === name);
  document.querySelector('.tabbody')?.scrollTo?.({ top: 0 });
  updateGuide();
}
for (const b of document.querySelectorAll('.ptabs button')) b.addEventListener('click', () => showPanelTab(b.dataset.tab));
for (const b of document.querySelectorAll('[data-next]')) {
  b.addEventListener('click', () => {
    if (b.dataset.next === 'generate') {
      generate();
      return;
    }
    showPanelTab(b.dataset.next);
    if (isPhone()) document.querySelector('.ptabs').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

/** What a model is built from (settings are copied: they can change while it builds). */
function modelInputs() {
  return { bbox: { ...state.bbox }, settings: structuredClone(state.settings), gpxRev: state.gpxRev };
}
/** Is the current model still what the settings and the area on the map ask for? */
function isCurrent() {
  const from = state.result?.from;
  return !!from && !!state.bbox && from.gpxRev === state.gpxRev
    && ['west', 'south', 'east', 'north'].every((k) => Math.abs(from.bbox[k] - state.bbox[k]) < 1e-9)
    && geometryKey(state.settings, from.settings) === geometryKey(from.settings);
}

/** One line telling you what to do next, plus ticks on finished steps. */
function updateGuide() {
  const g = $('guide');
  if (!g) return;
  const hasArea = !!state.bbox;
  const tab = (name) => document.querySelector(`.ptabs button[data-tab="${name}"]`);
  tab('area').classList.toggle('done', hasArea);
  tab('model').classList.toggle('done', hasArea && visited.has('model'));
  tab('layers').classList.toggle('done', hasArea && visited.has('layers'));
  tab('frame').classList.toggle('done', hasArea && visited.has('frame'));
  for (const b of document.querySelectorAll('[data-next]')) b.disabled = !hasArea || state.busy;
  $('footer-next').disabled = !hasArea || state.busy;
  // a terrain-only fallback (OSM servers busy) is not a finished model
  const current = isCurrent();
  const fresh = current && !state.result.missingMap;
  for (const id of ['export-3mf', 'export-stl', 'export-zip']) $(id).classList.toggle('ready', !!fresh && id === 'export-3mf');
  document.body.classList.toggle('has-result', !!state.result);
  $('generate').classList.toggle('attention', hasArea && !state.busy && (!state.result || !fresh) && visited.has('model'));
  // once the model is current, downloading is the next step: Generate steps back
  $('generate').classList.toggle('quiet', !!fresh);
  $('generate').textContent = fresh ? 'Generate again' : 'Generate model';
  let html;
  if (state.busy) html = '';
  else if (!hasArea) html = '<b>Step 1:</b> choose an area: search for a place, draw on the map, or use the map view.';
  else if (!visited.has('model')) html = '<b>Step 2:</b> check the model size, your printer and the filament colours in <b>Model</b>.';
  else if (!state.result) html = '<b>Step 3:</b> optionally pick map layers and a frame, then press <b>Generate model</b>.';
  else if (state.result.missingMap && current) html = 'Only the terrain came through: the free OpenStreetMap servers were busy. Press <b>Generate model</b> again for buildings, roads and water (terrain-only downloads still work).';
  else if (!fresh) html = 'Settings changed since the last model: press <b>Generate model</b> to update it.';
  else html = '<b>Done!</b> Download the <b>3MF colour</b> file for Bambu Studio / OrcaSlicer, or an STL.';
  g.innerHTML = html;
}
function showView(name) {
  for (const b of document.querySelectorAll('.tabs > button')) b.classList.toggle('active', b.dataset.view === name);
  $('map').classList.toggle('active', name === 'map');
  $('preview').classList.toggle('active', name === 'preview');
  document.querySelector('.viewtools').hidden = name !== 'preview' || !state.result;
  if (name === 'map') map.invalidateSize();
  else preview.resize();
}
for (const b of document.querySelectorAll('.tabs > button')) b.addEventListener('click', () => showView(b.dataset.view));
const preview = new Preview($('preview'));
$('cam-angle').addEventListener('click', () => preview.view('angle'));
$('cam-top').addEventListener('click', () => preview.view('top'));
$('cam-front').addEventListener('click', () => preview.view('front'));

// ------------------------------------------------------------------ generation
function setStatus(text, isError = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', isError);
}
function setProgress(fraction, step) {
  $('progress').hidden = fraction == null;
  $('progress').querySelector('.bar > div').style.width = `${Math.round((fraction ?? 0) * 100)}%`;
  $('progress').querySelector('span').textContent = step ?? '';
}
function setBusy(busy) {
  state.busy = busy;
  // buttons first, so nothing below can leave Cancel showing after a build
  $('cancel').hidden = !busy;
  $('generate').hidden = busy;
  document.body.classList.toggle('busy', busy);
  updateGuide();
  drawShape();
  updateAreaCard();
}

let worker = null;
let jobId = 0;
function runWorker(input, onProgress) {
  worker ??= new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  const id = ++jobId;
  return new Promise((resolve, reject) => {
    worker.onmessage = (e) => {
      const msg = e.data;
      if (msg.id !== id) return;
      if (msg.type === 'progress') onProgress(msg.step, msg.fraction);
      else if (msg.type === 'done') resolve(msg);
      else reject(new Error(msg.message));
    };
    worker.onerror = (e) => {
      // start from a clean one next time (it may have run out of memory)
      worker?.terminate();
      worker = null;
      reject(new Error(e.message || 'The model builder stopped, probably out of memory. Try a smaller area or a coarser detail.'));
    };
    state.abort.signal.addEventListener('abort', () => {
      worker?.terminate();
      worker = null;
      reject(new DOMException('Cancelled', 'AbortError'));
    });
    worker.postMessage({ id, input });
  });
}

$('generate').addEventListener('click', () => generate());
$('cancel').addEventListener('click', () => state.abort?.abort());

async function generate() {
  if (!state.bbox || state.busy) return;
  const bbox = { ...state.bbox };
  const from = modelInputs();
  const s = structuredClone(state.settings);
  s.elevation = usesElevation(s);
  setStatus('Building the model…');
  state.abort = new AbortController();
  const signal = state.abort.signal;
  setBusy(true);
  for (const b of ['export-3mf', 'export-stl', 'export-zip']) $(b).disabled = true;
  const t0 = performance.now();
  const cache = state.cache;

  try {
    const { width, height, osmOff } = areaLimits();
    if (osmOff) for (const k of Object.keys(s.layers)) s.layers[k] = false;
    const { cols, rows } = gridSize(s.widthMM, (height / width) * s.widthMM, s.cellMM);
    const bboxKey = JSON.stringify(bbox);

    let elevation = null;
    if (s.elevation) {
      const key = `${bboxKey}|${cols}x${rows}|${s.elevationSource}`;
      if (cache.elevation?.key === key) elevation = cache.elevation.grid;
      else {
        setProgress(0, 'Downloading elevation tiles');
        const res = await fetchElevationGrid(bbox, cols, rows, {
          sourceId: s.elevationSource, signal,
          onProgress: (f) => setProgress(f * 0.3, 'Downloading elevation tiles'),
        });
        elevation = res.grid;
        cache.elevation = { key, grid: elevation, info: res };
      }
    }

    let features = null;
    let osmNote = '';
    const query = buildQuery(bbox, { ...s.layers, roofs: undefined, overtureHeights: undefined, overtureExtra: undefined, parkPaths: undefined, piers: undefined, forestTrees: undefined });
    if (query) {
      const key = `${bboxKey}|${query}`;
      if (cache.features?.key === key) features = cache.features.data;
      else {
        setProgress(0.32, 'Downloading OpenStreetMap data (large cities can take a minute)');
        try {
          const raw = await fetchOverpass(query, { signal, onRetry: (msg) => setProgress(0.32, msg) });
          features = parseOverpass(raw, { defaultBuildingHeightM: s.defaultBuildingHeightM });
          cache.features = { key, data: features, defaultH: s.defaultBuildingHeightM };
        } catch (e) {
          // The free OSM data servers are sometimes overloaded. Build the
          // terrain anyway rather than nothing; nothing is cached, so the next
          // Generate tries the map data again.
          if (signal.aborted) throw e;
          console.warn('OpenStreetMap data unavailable:', e);
          osmNote = ' The free OpenStreetMap servers are busy, so this is terrain only: press Generate again in a minute for buildings, roads and water.';
        }
      }
      if (features && cache.features.defaultH !== s.defaultBuildingHeightM) {
        // re-parse is cheap compared to re-downloading; apply the new default height
        for (const b of [...features.buildings, ...features.buildingParts]) {
          if (b.heightGuessed) b.heightM = s.defaultBuildingHeightM;
        }
        cache.features.defaultH = s.defaultBuildingHeightM;
      }
    }

    // Overture Maps: real heights for OSM buildings without height tags, and
    // buildings OSM doesn't have. Optional: the model still builds without it.
    let overtureNote = '';
    if (features && s.layers.buildings && (s.layers.overtureHeights || s.layers.overtureExtra)) {
      const key = bboxKey;
      if (overtureTileCount(bbox) > MAX_OVERTURE_TILES) overtureNote = ' Area too large for Overture building heights.';
      else {
        try {
          if (cache.overture?.key !== key) {
            setProgress(0.45, 'Downloading Overture building heights');
            cache.overture = { key, data: await fetchOvertureBuildings(bbox, { signal, onProgress: (f) => setProgress(0.45 + f * 0.1, 'Downloading Overture building heights') }) };
          }
          features = withOverture(features, cache.overture.data, s);
        } catch (e) {
          if (signal.aborted) throw e;
          console.warn('Overture buildings unavailable:', e);
          overtureNote = ' Overture building heights unavailable.';
        }
      }
    }
    state.usedOverture = !!cache.overture && features && s.layers.buildings && (s.layers.overtureHeights || s.layers.overtureExtra) && !overtureNote;

    const msg = await runWorker(
      { bbox, settings: s, elevation, cols, rows, features, gpx: state.gpx },
      (step, f) => setProgress(0.55 + f * 0.45, step),
    );
    state.result = { parts: msg.parts, stats: msg.stats, bbox, settings: s, usedOverture: state.usedOverture, from, missingMap: !!osmNote };
    const parts = coloredParts();
    showView('preview');
    preview.show(parts, msg.stats);
    updateBedPreview();
    renderStats();
    renderLegend();
    updateAreaCard(); // printer height check needs the new model
    revealView();
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    const notes = `${osmOff ? ' Area too large for map layers: terrain only.' : ''}${osmNote}${overtureNote}`;
    setStatus(`Model ready in ${secs} s.${notes}`);
    for (const b of ['export-3mf', 'export-stl', 'export-zip']) $(b).disabled = false;
    updateGuide();
  } catch (err) {
    if (signal.aborted) setStatus('Cancelled.');
    else { console.error(err); setStatus(err.message || String(err), true); }
  } finally {
    state.abort = null;
    setProgress(null);
    setBusy(false);
  }
}

/** Flat models leave the terrain heights out. */
const usesElevation = (s) => s.elevation && s.printStyle !== 'flat';

function partColor(p) {
  const s = state.settings;
  if (p.id === 'terrain' && state.result?.stats.bandEdges) return s.bandColors[0] ?? DEFAULT_BANDS[0];
  if (p.band != null) return s.bandColors[p.band] ?? DEFAULT_BANDS[p.band];
  return s.colors[p.id] ?? '#cccccc';
}
function coloredParts() {
  return state.result.parts.map((p) => ({ ...p, color: partColor(p) }));
}

/** Copy of the OSM features with Overture merged in (the cached OSM data stays untouched). */
function withOverture(features, ov, s) {
  const copy = { ...features, buildings: features.buildings.map((b) => ({ ...b })) };
  const empty = { byOsm: new Map(), extra: [] };
  mergeOverture(copy, s.layers.overtureHeights ? ov : { ...empty, extra: ov.extra }, {
    addMissing: s.layers.overtureExtra,
    defaultBuildingHeightM: s.defaultBuildingHeightM,
  });
  return copy;
}

function fmtM(m) {
  return m < 10 ? `${m.toFixed(1)} m` : `${Math.round(m)} m`;
}

/** e.g. "0.9 m (LiDAR-class) · model grid 2.4 m" */
function describeElevation(info) {
  const res = info.resolutionM;
  // Mapterhorn only serves high zooms where real high-resolution data exists;
  // AWS tiles go to zoom 15 everywhere, upsampled from ~30 m in most countries.
  if (!info.source.url(0, 0, 0).includes('mapterhorn')) return `${fmtM(res)} tiles (often ~30 m source) · grid ${fmtM(info.gridSpacingM)}`;
  const kind = res <= 2 ? 'LiDAR-class' : res <= 12 ? 'high-res' : 'global';
  let txt = `${fmtM(res)} ${kind} · grid ${fmtM(info.gridSpacingM)}`;
  if (info.finestM < res * 0.9 && info.finestShare > 0.02) txt += ` · ${Math.round(info.finestShare * 100)}% at ${fmtM(info.finestM)}`;
  return txt;
}

const isPhone = () => matchMedia('(max-width: 760px)').matches;
/** On a phone the map / 3D view sits above the settings: bring it into view. */
function revealView() {
  if (isPhone()) document.querySelector('main').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
// tap an overlay's title to open or close it (closed by default on phones)
for (const id of ['stats', 'legend']) {
  $(id).addEventListener('click', (e) => { if (e.target.closest('h4')) $(id).classList.toggle('open'); });
}

function renderStats() {
  const { stats } = state.result;
  const c = stats.counts;
  const rows = [
    ['Size', `${stats.widthMM.toFixed(0)} × ${stats.heightMM.toFixed(0)} × ${stats.maxZ.toFixed(1)} mm`],
    ['Scale', `1 : ${stats.scale.toLocaleString()}`],
  ];
  if (stats.elevationRange) {
    rows.push(['Elevation', `${Math.round(stats.elevationRange[0])} – ${Math.round(stats.elevationRange[1])} m`]);
    rows.push(['Exaggeration', `${stats.exaggeration}×`]);
    const info = state.cache.elevation?.info;
    if (info) rows.push(['Terrain data', describeElevation(info)]);
  }
  if (c.buildings) {
    rows.push(['Buildings', `${c.buildings.toLocaleString()}${c.roofs ? ` (${c.roofs.toLocaleString()} shaped roofs)` : ''}`]);
    const h = c.heights;
    if (h) {
      const tot = h.osm + h.overture + h.estimated || 1;
      const pct = (v) => `${Math.round((v / tot) * 100)}%`;
      rows.push(['Heights', [h.osm && `${pct(h.osm)} OSM`, h.overture && `${pct(h.overture)} Overture`, h.estimated && `${pct(h.estimated)} estimated`].filter(Boolean).join(' · ')]);
    }
  }
  if (c.roads) rows.push(['Roads', c.roads.toLocaleString()]);
  if (c.water || c.waterways) rows.push(['Water', `${c.water ?? 0} area${c.water === 1 ? '' : 's'}, ${c.waterways ?? 0} river${c.waterways === 1 ? '' : 's'}${c.sea ? ', sea' : ''}${c.piers ? `, ${c.piers} pier${c.piers === 1 ? '' : 's'}` : ''}`]);
  if (c.green) rows.push(['Green areas', `${c.green.toLocaleString()}${c.parkPaths ? ` · ${c.parkPaths.toLocaleString()} path${c.parkPaths === 1 ? '' : 's'}` : ''}`]);
  if (c.trees) rows.push(['Trees', c.canopies ? `${c.trees.toLocaleString()} merged into ${c.canopies.toLocaleString()} canopy shapes` : c.trees.toLocaleString()]);
  if (stats.bandHeightsMM) rows.push(['Bands start at', `${stats.bandHeightsMM.map((h) => h.toFixed(1)).join(' · ')} mm`]);
  rows.push(['Triangles', stats.triangles.toLocaleString()]);
  const el = $('stats');
  el.hidden = false;
  el.innerHTML = `<h4>Model</h4><dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;
}

function renderLegend() {
  if (!state.result) return;
  const el = $('legend');
  el.hidden = false;
  const { slotOf, filaments } = filamentPlan();
  // show what will really print: parts that share a filament share its colour
  for (const f of filaments) for (const id of f.ids) preview.setColor(id, f.color);
  el.innerHTML = '<h4>Filaments &amp; parts</h4>';
  const list = document.createElement('div');
  list.className = 'filament-list compact';
  renderFilamentRows(list, filaments);
  el.appendChild(list);
  const est = changesLine();
  if (est) el.insertAdjacentHTML('beforeend', `<p class="changes">${est}</p>`);
  for (const p of coloredParts()) {
    const lab = document.createElement('label');
    const visible = layerOn(p.id) && (preview.meshes.get(p.id)?.visible ?? true);
    const slot = slotOf.get(p.id);
    const fil = filaments.find((f) => f.slot === slot);
    lab.innerHTML = `<input type="checkbox" ${visible ? 'checked' : ''} /><i style="background:${p.color}"></i>${escapeHtml(p.label)}`
      + (visible && slot ? `<span class="slot" title="Filament ${slot}" style="background:${fil.color};color:${textOn(fil.color)}">${slot}</span>` : '<span class="slot">–</span>');
    lab.querySelector('input').addEventListener('change', (e) => {
      // ticking a part whose layer is off switches the layer back on
      if (e.target.checked && !layerOn(p.id)) { state.settings.layers[p.id] = true; renderLayers(); }
      preview.setVisible(p.id, e.target.checked);
      renderLegend();
      updateAreaCard();
    });
    el.appendChild(lab);
  }
}

/** Which filament slot each visible part prints with. */
function filamentPlan() {
  return assignFilaments(visibleParts(), state.settings.filaments || 4);
}

// Measured on a real four-colour print: 78 g purged over 157 filament changes.
const PURGE_G_PER_CHANGE = 0.5;

/** "About 40 filament changes (roughly 20 g purged)" for the current model, or ''. */
function changesLine({ advice = false } = {}) {
  if (!state.result) return '';
  const { slotOf, filaments } = filamentPlan();
  if (filaments.length < 2) return '';
  const { changes } = estimateColorChanges(visibleParts(), slotOf);
  const grams = changes * PURGE_G_PER_CHANGE;
  const line = `About <b>${changes.toLocaleString()}</b> filament changes at 0.2 mm layers (roughly ${grams < 10 ? Math.ceil(grams) : Math.round(grams / 5) * 5} g of purged filament).`;
  return advice && changes > 60 && state.result.settings.printStyle !== 'flat'
    ? `${line} To save filament and hours, set <b>Print style</b> to <b>Flat map</b>.` : line;
}

/**
 * The parts the current settings will produce, before a model exists (same
 * order as the model builder), so the filament list can show up front.
 */
function plannedParts() {
  const s = state.settings;
  const L = s.layers;
  const ids = ['terrain'];
  const bands = usesElevation(s) && s.colorMode === 'bands';
  if (bands) for (let k = 2; k <= s.bandCount; k++) ids.push(`band${k}`);
  for (const id of ['sand', 'green', 'water', 'roads', 'rail', 'trees', 'buildings']) if (L[id]) ids.push(id);
  if (state.gpx) ids.push('gpx');
  if (s.frame.enabled) ids.push('frame', 'text');
  return ids.map((id) => {
    const band = /^band(\d+)$/.exec(id);
    const p = { id, label: band ? `Elevation band ${band[1]}` : PART_LABELS[id], band: band ? +band[1] - 1 : null };
    return { ...p, color: id === 'terrain' && bands ? s.bandColors[0] ?? DEFAULT_BANDS[0] : partColor(p) };
  });
}

/** Change a part's colour everywhere: settings, 3D preview, lists. */
function setPartColor(id, color) {
  const s = state.settings;
  const band = /^band(\d+)$/.exec(id);
  if (band) s.bandColors[+band[1] - 1] = color;
  else if (id === 'terrain' && s.colorMode === 'bands' && usesElevation(s)) s.bandColors[0] = color;
  else s.colors[id] = color;
  preview.setColor(id, color);
}

/** Rows: [swatch] Filament N · colour name · parts. Clicking a swatch recolours the filament. */
function renderFilamentRows(container, filaments) {
  container.replaceChildren();
  for (const f of filaments) {
    const row = document.createElement('div');
    row.className = 'filament';
    const swatch = Object.assign(document.createElement('input'), { type: 'color', value: f.color, title: `Change filament ${f.slot}'s colour` });
    swatch.addEventListener('input', () => {
      for (const id of f.ids) setPartColor(id, swatch.value);
      row.querySelector('.name').textContent = colorName(swatch.value);
    });
    swatch.addEventListener('change', () => { renderLayers(); renderFilamentList(); renderLegend(); });
    const text = document.createElement('div');
    const head = document.createElement('b');
    head.append(`Filament ${f.slot} · `);
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = colorName(f.color);
    head.append(name);
    const parts = document.createElement('small');
    parts.textContent = f.parts.join(', ');
    text.append(head, parts);
    row.append(swatch, text);
    container.append(row);
  }
}

/** The filament list in the Model tab: from the model if there is one, else from the settings. */
function renderFilamentList() {
  const box = $('filament-list');
  if (!box) return;
  const current = isCurrent();
  const parts = current ? visibleParts() : plannedParts();
  const { filaments } = assignFilaments(parts, state.settings.filaments || 4);
  renderFilamentRows(box, filaments);
  const shared = filaments.length < parts.length;
  $('filament-note').textContent = `${parts.length} part${parts.length === 1 ? '' : 's'} on ${filaments.length} filament${filaments.length === 1 ? '' : 's'}${shared ? ': similar colours share a filament, and the 3D preview shows them as they will print' : ''}. `
    + 'Load these colours in these slots (AMS or your printer\'s filament list). Click a swatch to change a colour.';
  $('changes').innerHTML = current ? changesLine({ advice: true }) : '';
  const bed = currentBed();
  $('printer-hint').hidden = !!bed;
}

/** Black or white text, whichever reads better on a colour. */
function textOn(hex) {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#111' : '#fff';
}

// ------------------------------------------------------------------ export
function download(bytes, name, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
function baseName() {
  // accents become plain letters; names in other scripts fall back to the coordinates
  const label = (state.result.settings.frame.label ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (label) return `topoforge_${label}`;
  const b = state.result.bbox;
  return `topoforge_${((b.south + b.north) / 2).toFixed(4)}_${((b.west + b.east) / 2).toFixed(4)}`;
}
const attribution = () =>
  'Map data © OpenStreetMap contributors (ODbL)' + (state.result.settings.elevation ? '; ' + ELEVATION_SOURCES[state.result.settings.elevationSource].attribution : '') + (state.result.usedOverture ? '; ' + OVERTURE_ATTRIBUTION : '');

$('export-stl').addEventListener('click', () => {
  download(writeSTL(visibleParts().map((p) => p.mesh), baseName()), `${baseName()}.stl`, 'model/stl');
});
$('export-zip').addEventListener('click', () => {
  const { slotOf, filaments } = filamentPlan();
  const named = visibleParts().map((p) => {
    const slot = slotOf.get(p.id);
    const color = filaments.find((f) => f.slot === slot)?.color ?? p.color;
    return { ...p, label: `F${slot}-${colorName(color).replace(/\s+/g, '-')}_${p.label}` };
  });
  download(writeSTLZip(named, baseName()), `${baseName()}_parts.zip`, 'application/zip');
});
$('export-3mf').addEventListener('click', () => {
  const { slotOf, filaments } = filamentPlan();
  // a merged slot prints in its group's colour, so show that colour too
  const parts = visibleParts().map((p) => {
    const slot = slotOf.get(p.id);
    const color = filaments.find((f) => f.slot === slot)?.color ?? p.color;
    // the slicer's object list then says which spool each part needs
    return { name: `${p.label} · F${slot} ${colorName(color)}`, color, slot, mesh: p.mesh };
  });
  const s = state.settings;
  const bed = currentBed();
  download(write3MF(parts, { title: baseName(), attribution: attribution(), slicer: s.slicer, bed: bed && { ...bed, towerRoom: bedSpace(bed).tower } }), `${baseName()}.3mf`, 'model/3mf');
  setStatus(`3MF saved with ${filaments.length} filament${filaments.length === 1 ? '' : 's'}: `
    + filaments.map((f) => `${f.slot} = ${f.parts.join(' + ')}`).join(' · ') + '.');
});
/** Parts hidden in the preview legend are left out of exports too. */
const visibleParts = () => coloredParts().filter((p) => layerOn(p.id) && preview.meshes.get(p.id)?.visible !== false);

/** A part whose map layer has been switched off since the model was built is left out right away. */
function layerOn(partId) {
  return !Object.hasOwn(state.settings.layers, partId) || state.settings.layers[partId] !== false;
}

// ------------------------------------------------------------------ projects
$('save').addEventListener('click', () => {
  const data = { app: 'topoforge', version: 2, bbox: state.bbox, settings: state.settings, gpx: state.gpx, gpxName: state.gpxName };
  download(JSON.stringify(data), 'topoforge-project.json', 'application/json');
});
$('load').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'topoforge') throw new Error('Not a TopoForge project file');
    // project files can come from anywhere: keep only valid settings
    state.settings = sanitizeSettings(data.settings, defaultSettings(), SETTING_RULES);
    state.preset = null;
    state.presetFrame = false;
    state.lastPlace = null;
    state.gpxRev++;
    state.gpx = cleanLines(data.gpx);
    state.gpxName = typeof data.gpxName === 'string' ? data.gpxName.slice(0, 120) : '';
    showGpx();
    renderSettings();
    recolorPreview();
    const bbox = cleanBBox(data.bbox);
    if (bbox) setBBox(bbox, { fit: true });
    setStatus(`Opened ${file.name}.`);
  } catch (err) {
    setStatus(err.message, true);
  }
  e.target.value = '';
});

// ------------------------------------------------------------------ remembered settings
// Settings (printer, colours, layers...) are kept in this browser between visits.
const STORE = 'topoforge';
let saveTimer = 0;
let booted = false;
function saveNow() {
  clearTimeout(saveTimer);
  if (!booted) return;
  try {
    localStorage.setItem(STORE, JSON.stringify({
      v: 1, settings: state.settings, preset: state.preset, presetFrame: state.presetFrame, autoLabel: state.autoLabel ?? '',
    }));
  } catch { /* private mode or storage full: nothing is remembered */ }
}
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 400);
}
// colours and other inputs that don't go through updateAreaCard
document.addEventListener('change', scheduleSave);
window.addEventListener('pagehide', saveNow);

function restoreSettings() {
  try {
    const data = JSON.parse(localStorage.getItem(STORE) ?? 'null');
    if (!data || data.v !== 1) return;
    state.settings = sanitizeSettings(data.settings, defaultSettings(), SETTING_RULES);
    state.preset = typeof data.preset === 'string' && Object.hasOwn(PRESETS, data.preset) ? data.preset : null;
    state.presetFrame = data.presetFrame === true;
    if (typeof data.autoLabel === 'string') state.autoLabel = data.autoLabel;
  } catch { /* damaged or blocked storage: start from the defaults */ }
}

$('reset').addEventListener('click', () => {
  if (!confirm('Put every setting back to its default? The area on the map stays.')) return;
  state.settings = defaultSettings();
  Object.assign(state, { preset: null, presetFrame: false, autoLabel: '' });
  renderSettings();
  if (state.bbox) setBBox(state.bbox);
  updateBedPreview();
  recolorPreview();
  setStatus('Settings are back to their defaults.');
});

/** Bring the 3D preview in line with the colours and layers in the settings. */
function recolorPreview() {
  if (!state.result) return;
  for (const p of coloredParts()) {
    preview.setColor(p.id, p.color);
    preview.setVisible(p.id, layerOn(p.id));
  }
  renderLegend();
}

// ------------------------------------------------------------------ share link
/** A link that opens this area with these settings (not the printer or filament setup). */
function shareLink() {
  const u = new URL(location.href);
  u.hash = `s=${encodeShare(state.settings, defaultSettings())}`;
  return u.href;
}
$('share').addEventListener('click', async () => {
  if (!state.bbox) { setStatus('Choose an area first, then copy its link.', true); return; }
  const link = shareLink();
  try {
    await navigator.clipboard.writeText(link);
    setStatus(`Link copied: it opens this area with these settings${state.gpx ? ' (without the GPX route)' : ''}.`);
  } catch {
    prompt('Copy this link:', link);
  }
});

// ------------------------------------------------------------------ picture of the model
$('snapshot').addEventListener('click', async () => {
  const blob = await preview.snapshot();
  if (blob) download(blob, `${baseName()}.png`, 'image/png');
});

// ------------------------------------------------------------------ boot
{
  restoreSettings();
  const params = new URLSearchParams(location.search);
  const shared = decodeShare(/^#s=([\w-]+)$/.exec(location.hash)?.[1]);
  if (shared) {
    state.settings = sanitizeSettings(shared, withPersonal(defaultSettings(), state.settings), SETTING_RULES);
    Object.assign(state, { preset: null, presetFrame: false });
    // applied once: from here on the address only names the area
    history.replaceState(null, '', location.pathname + location.search);
  }
  const shape = params.get('shape');
  if (shape && Object.hasOwn(SHAPES, shape)) state.settings.shape = shape;
  booted = true;
  renderSettings();
  const [west, south, east, north] = (params.get('area') ?? '').split(',').map((v) => (v.trim() ? Number(v) : NaN));
  const area = cleanBBox({ west, south, east, north });
  if (area) setBBox(area, { fit: true });
}
