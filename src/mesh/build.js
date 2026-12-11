// Assemble all printable parts from elevation, OSM features and GPX tracks.
//
// Layering (later parts sit on top of / win over earlier ones in a slicer):
//   terrain (+ elevation bands) → sand → green → water → roads → rail →
//   buildings → gpx → frame → text
// Area and line features are sunk slightly into the terrain, so the merged
// STL is one connected body and each 3MF part is a closed solid.

import { makeProjection } from '../geo/project.js';
import { makeOutline, clipPolygons, unionPolygons, subtractPolygons } from '../geo/outline.js';
import { densifyLine, dedupeLine, pointInRing } from '../geo/polygon.js';
import { PATH_CLASSES } from '../data/overpass.js';
import { MeshBuf, Surface } from './meshbuf.js';
import { buildCellParts, rasterizeRings, NO_CLASS } from './cells.js';
import { addDrapedSolid } from './drape.js';
import { addRibbon, addJoint, splitAtSharpTurns } from './solids.js';
import { addBuilding, defaultRoofHeightM } from './building.js';
import { addFrame, addFrameDetails } from './frame.js';

export const DEFAULTS = {
  shape: 'rectangle',
  widthMM: 150,
  baseMM: 2,
  cellMM: 0.5,
  smoothing: 1,
  autoExaggeration: true,
  exaggeration: 1.5,
  buildingScale: 1.5,
  minBuildingMM: 0.8,
  defaultBuildingHeightM: 10,
  minBuildingAreaM2: 12,
  roadScale: 1,
  minRoadMM: 0.6,
  roadHeightMM: 0.4,
  greenHeightMM: 0.3,
  sandHeightMM: 0.15,
  waterRecessMM: 0.4,
  colorMode: 'single', // 'single' | 'bands'
  bandCount: 4,
  gpxWidthMM: 1.2,
  gpxHeightMM: 1.0,
  frame: { enabled: false, widthMM: 8, heightMM: 3, label: '', scaleBar: true, northArrow: true, textDepthMM: 0.6 },
};

export const PART_LABELS = {
  terrain: 'Terrain', sand: 'Sand & beach', green: 'Parks & forest', water: 'Water', roads: 'Roads',
  rail: 'Railways', buildings: 'Buildings', gpx: 'GPX route', frame: 'Frame', text: 'Frame text',
};

const SINK = 0.4; // how far features reach into the terrain (mm)

/** Grid dimensions for a model; keeps node count bounded. */
export function gridSize(widthMM, heightMM, cellMM, maxNodes = 400000) {
  let cell = Math.max(0.2, cellMM);
  let cols = Math.max(2, Math.round(widthMM / cell));
  let rows = Math.max(2, Math.round(heightMM / cell));
  while ((cols + 1) * (rows + 1) > maxNodes) {
    cell *= 1.1;
    cols = Math.max(2, Math.round(widthMM / cell));
    rows = Math.max(2, Math.round(heightMM / cell));
  }
  return { cols, rows };
}

/** Separable [1 2 1] blur on a (cols+1) x (rows+1) grid, `passes` times. */
export function smoothGrid(src, cols, rows, passes) {
  let a = Float32Array.from(src);
  const w = cols + 1;
  const tmp = new Float32Array(a.length);
  for (let p = 0; p < passes; p++) {
    for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
      const l = a[j * w + Math.max(0, i - 1)], c = a[j * w + i], r = a[j * w + Math.min(cols, i + 1)];
      tmp[j * w + i] = (l + 2 * c + r) / 4;
    }
    for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
      const d = tmp[Math.max(0, j - 1) * w + i], c = tmp[j * w + i], u = tmp[Math.min(rows, j + 1) * w + i];
      a[j * w + i] = (d + 2 * c + u) / 4;
    }
  }
  return a;
}

/** Exaggeration that gives a readable relief: about 10% of the width, 1–4×. */
export function autoExaggeration(reliefM, mmPerM, widthMM) {
  const relief1x = reliefM * mmPerM;
  if (relief1x < 1e-6) return 1;
  return Math.round(Math.min(4, Math.max(1, (0.1 * widthMM) / relief1x)) * 10) / 10;
}

function percentile(values, p) {
  const s = Float64Array.from(values).sort();
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * (s.length - 1))))];
}

/**
 * @param {object} p
 * @param {{west:number,south:number,east:number,north:number}} p.bbox
 * @param {object} p.settings     see DEFAULTS, plus layers {buildings,roofs,roads,paths,rail,water,green,sand}
 * @param {Float32Array|null} p.elevation  metres at grid nodes, or null for flat
 * @param {number} p.cols
 * @param {number} p.rows
 * @param {ReturnType<import('../data/overpass.js').parseOverpass>|null} p.features
 * @param {number[][][]} [p.gpx]  lines of [lon, lat]
 * @param {(step:string, fraction:number)=>void} [p.onProgress]
 */
export function buildModel({ bbox, settings, elevation, cols, rows, features, gpx, onProgress = () => {} }) {
  const s = { ...DEFAULTS, ...settings, frame: { ...DEFAULTS.frame, ...settings?.frame } };
  const layers = s.layers ?? {};
  const proj = makeProjection(bbox, s.widthMM);
  const W = proj.widthMM;
  const H = proj.heightMM;
  const mm = proj.mmPerM;
  const outline = makeOutline(s.shape, W, H);
  const counts = {};

  // --- height field ---------------------------------------------------------
  onProgress('Shaping terrain', 0);
  const nodes = (cols + 1) * (rows + 1);
  const elev = elevation ? (s.smoothing > 0 ? smoothGrid(elevation, cols, rows, s.smoothing) : elevation) : null;
  let minE = Infinity, maxE = -Infinity;
  if (elev) {
    // only nodes inside the outline count for the range
    for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
      const x = -W / 2 + (i * W) / cols, y = -H / 2 + (j * H) / rows;
      if (!outline.contains([x, y], -Math.max(W / cols, H / rows))) continue;
      const e = elev[j * (cols + 1) + i];
      if (e < minE) minE = e;
      if (e > maxE) maxE = e;
    }
  }
  const exaggeration = !elev ? 0 : s.autoExaggeration ? autoExaggeration(maxE - minE, mm, W) : s.exaggeration;
  const z = new Float32Array(nodes);
  for (let n = 0; n < nodes; n++) z[n] = s.baseMM + (elev ? Math.max(0, elev[n] - minE) * mm * exaggeration : 0);
  let surface = new Surface(z, cols, rows, W, H);

  // --- project + clip area features ----------------------------------------
  onProgress('Preparing map features', 0.1);
  const toMM = (pts) => pts.map(([lon, lat]) => proj.toMM(lon, lat));
  const areaToMM = (list) => clipPolygons(list.map((p) => ({ outer: toMM(p.outer), holes: (p.holes ?? []).map(toMM) })), outline.ring);
  const water = features && layers.water ? unionPolygons(areaToMM(features.water)) : [];
  const green = features && layers.green ? subtractPolygons(unionPolygons(areaToMM(features.green)), water) : [];
  const sand = features && layers.sand ? subtractPolygons(unionPolygons(areaToMM(features.sand ?? [])), [...water, ...green]) : [];

  // --- lakes: flat surface a little below the shore --------------------------
  const lakes = [];
  for (const w of water) {
    const hs = w.outer.map(([x, y]) => surface.heightAt(x, y));
    const relief = Math.max(...hs) - Math.min(...hs);
    const level = percentile(hs, 0.2);
    const flat = relief < Math.max(1.5, 0.02 * W);
    lakes.push({ poly: w, flat, top: Math.max(s.baseMM * 0.5, level - s.waterRecessMM) });
  }
  if (lakes.some((l) => l.flat)) {
    const z2 = Float32Array.from(z);
    for (const l of lakes) {
      if (!l.flat) continue;
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const [x, y] of l.poly.outer) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
      const i0 = Math.max(0, Math.floor(((minX + W / 2) / W) * cols)), i1 = Math.min(cols, Math.ceil(((maxX + W / 2) / W) * cols));
      const j0 = Math.max(0, Math.floor(((minY + H / 2) / H) * rows)), j1 = Math.min(rows, Math.ceil(((maxY + H / 2) / H) * rows));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const pt = [surface.nodeX(i), surface.nodeY(j)];
        if (!pointInRing(pt, l.poly.outer) || l.poly.holes.some((h) => pointInRing(pt, h))) continue;
        const n = j * (cols + 1) + i;
        z2[n] = Math.max(0.2, Math.min(z2[n], l.top - 0.15));
      }
    }
    surface = new Surface(z2, cols, rows, W, H);
  }
  const ground = (x, y) => surface.heightAt(x, y);

  // --- terrain ---------------------------------------------------------------
  onProgress('Building terrain', 0.2);
  const parts = [];
  const add = (id, label, mesh, extra = {}) => { if (!mesh.empty) parts.push({ id, label, mesh, ...extra }); };
  const terrain = new MeshBuf();
  if (!addDrapedSolid(terrain, { outer: outline.ring, holes: [] }, surface, ground, () => 0, { flatBottom: true })) {
    throw new Error('Could not build the terrain mesh.');
  }
  add('terrain', PART_LABELS.terrain, terrain);

  // elevation bands: overlay shells on the terrain, by cell
  let bandEdges = null;
  if (elev && s.colorMode === 'bands' && maxE - minE > 1) {
    const nb = Math.max(2, Math.min(6, s.bandCount));
    bandEdges = Array.from({ length: nb + 1 }, (_, k) => minE + ((maxE - minE) * k) / nb);
    const classes = new Uint8Array(cols * rows).fill(NO_CLASS);
    const w = cols + 1;
    const cw = W / cols, ch = H / rows;
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const x0 = -W / 2 + i * cw, y0 = -H / 2 + j * ch;
      if (![[x0, y0], [x0 + cw, y0], [x0, y0 + ch], [x0 + cw, y0 + ch]].every((p) => outline.contains(p))) continue;
      const e = (elev[j * w + i] + elev[j * w + i + 1] + elev[(j + 1) * w + i] + elev[(j + 1) * w + i + 1]) / 4;
      classes[j * cols + i] = Math.min(nb - 1, Math.floor(((e - minE) / (maxE - minE)) * nb));
    }
    // remove speckles: two passes of a 3x3 majority filter
    for (let pass = 0; pass < 2; pass++) majorityFilter(classes, cols, rows, nb);
    // cells under water, greenery or sand keep those colours
    for (const p of [...water, ...green, ...sand]) {
      rasterizeRings([p.outer, ...p.holes], surface, (i, j) => { classes[j * cols + i] = NO_CLASS; });
    }
    for (let c = 0; c < classes.length; c++) classes[c] = classes[c] === NO_CLASS || classes[c] === 0 ? NO_CLASS : classes[c] - 1;
    const meshes = buildCellParts(surface, classes, Array(nb - 1).fill(0.03), (zz) => Math.max(0.1, zz - 0.6));
    meshes.forEach((m, k) => add(`band${k + 2}`, `Elevation band ${k + 2}`, m, { band: k + 1 }));
  }

  // --- area features ----------------------------------------------------
  onProgress('Draping water and greenery', 0.35);
  const drapeAll = (list, mesh, topAt) => {
    let ok = 0;
    for (const p of list) if (addDrapedSolid(mesh, p, surface, topAt(p), (x, y) => ground(x, y) - SINK)) ok++;
    return ok;
  };
  const sandMesh = new MeshBuf();
  counts.sand = drapeAll(sand, sandMesh, () => (x, y) => ground(x, y) + s.sandHeightMM);
  add('sand', PART_LABELS.sand, sandMesh);
  const greenMesh = new MeshBuf();
  counts.green = drapeAll(green, greenMesh, () => (x, y) => ground(x, y) + s.greenHeightMM);
  add('green', PART_LABELS.green, greenMesh);

  const waterMesh = new MeshBuf();
  counts.water = 0;
  for (const l of lakes) {
    const top = l.flat ? () => l.top : (x, y) => ground(x, y) + 0.08;
    const bottom = (x, y) => Math.min(ground(x, y) - SINK, top(x, y) - 0.3);
    if (addDrapedSolid(waterMesh, l.poly, surface, top, bottom)) counts.water++;
  }

  // --- line features -------------------------------------------------------
  onProgress('Laying roads and rivers', 0.5);
  const step = Math.min(surface.cellW, surface.cellH);
  const ribbons = (mesh, line, widthMM, heightMM, { bridge = false } = {}) => {
    let n = 0;
    for (const piece of outline.clipLine(dedupeLine(toMM(line), 1e-4), widthMM / 2 + 0.3)) {
      const pts = dedupeLine(densifyLine(dedupeLine(piece, 1e-4), step), 1e-4);
      if (pts.length < 2) continue;
      // bridge decks span straight between their ends instead of following the ground
      let deck = null;
      if (bridge) {
        const g0 = ground(...pts[0]), g1 = ground(...pts[pts.length - 1]);
        const cum = [0];
        for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
        const total = cum[cum.length - 1] || 1;
        deck = pts.map((p, i) => Math.max(g0 + ((g1 - g0) * cum[i]) / total, ground(p[0], p[1])));
      }
      let offset = 0;
      const pieces = splitAtSharpTurns(pts, 55);
      pieces.forEach((part, k) => {
        const base = offset;
        offset += part.length - 1;
        const top = deck ? (i) => deck[base + i] + heightMM : (i, x, y) => ground(x, y) + heightMM;
        addRibbon(mesh, part, widthMM, top, (i, x, y) => ground(x, y) - SINK);
        if (k > 0) {
          const c = part[0];
          addJoint(mesh, c, widthMM, (deck ? deck[base] : ground(c[0], c[1])) + heightMM, ground(c[0], c[1]) - SINK);
        }
      });
      for (const [c, zz] of [[pts[0], deck?.[0]], [pts[pts.length - 1], deck?.[pts.length - 1]]]) {
        addJoint(mesh, c, widthMM, (zz ?? ground(c[0], c[1])) + heightMM, ground(c[0], c[1]) - SINK);
      }
      n++;
    }
    return n;
  };
  const lineWidth = (m) => Math.max(s.minRoadMM, m * mm * s.roadScale);
  if (features && layers.water) {
    counts.waterways = 0;
    for (const w of features.waterways) counts.waterways += ribbons(waterMesh, w.line, Math.max(s.minRoadMM, w.widthM * mm), 0.08);
  }
  add('water', PART_LABELS.water, waterMesh);

  const roadMesh = new MeshBuf();
  const railMesh = new MeshBuf();
  counts.roads = 0;
  counts.rail = 0;
  if (features) {
    for (const r of features.roads) {
      if (PATH_CLASSES.has(r.kind) ? !layers.paths : !layers.roads) continue;
      counts.roads += ribbons(roadMesh, r.line, lineWidth(r.widthM), s.roadHeightMM, { bridge: r.bridge });
    }
    if (layers.rail) for (const r of features.rail) counts.rail += ribbons(railMesh, r.line, lineWidth(r.widthM), s.roadHeightMM * 0.8, { bridge: r.bridge });
  }
  add('roads', PART_LABELS.roads, roadMesh);
  add('rail', PART_LABELS.rail, railMesh);

  // --- buildings -------------------------------------------------------------
  onProgress('Raising buildings', 0.65);
  const buildingMesh = new MeshBuf();
  counts.buildings = 0;
  counts.roofs = 0;
  counts.heights = { osm: 0, overture: 0, estimated: 0 };
  if (features && layers.buildings) {
    const k = mm * s.buildingScale;
    const minArea = s.minBuildingAreaM2 * mm * mm;
    const prep = (b) => clipPolygons([{ outer: toMM(b.outer), holes: (b.holes ?? []).map(toMM) }], outline.ring)
      .filter((p) => Math.abs(ringArea(p.outer)) >= minArea);
    // outlines that have building:part children are replaced by those parts
    const parts3d = (features.buildingParts ?? []).flatMap((b) => prep(b).map((p) => ({ b, p })));
    const partCentres = parts3d.map(({ p }) => ringCentre(p.outer));
    const all = [];
    for (const b of features.buildings) {
      for (const p of prep(b)) {
        const hasParts = partCentres.some((c) => pointInRing(c, p.outer));
        if (!hasParts) all.push({ b, p, isPart: false });
      }
    }
    for (const x of parts3d) all.push({ ...x, isPart: true });

    for (const { b, p, isPart } of all) {
      let lo = Infinity, hi = -Infinity;
      for (const [x, y] of p.outer) { const g = ground(x, y); lo = Math.min(lo, g); hi = Math.max(hi, g); }
      const c = ringCentre(p.outer);
      lo = Math.min(lo, ground(c[0], c[1]));
      const pitched = layers.roofs !== false && b.roof?.shape && b.roof.shape !== 'flat';
      let roofM = pitched ? b.roof.heightM ?? defaultRoofHeightM(p.outer, mm, b.roof.shape) : 0;
      let wallM = pitched && b.heightIncludesRoof ? Math.max(b.heightM - roofM, b.heightM * 0.4) : b.heightM;
      if (pitched && b.heightIncludesRoof) roofM = b.heightM - wallM;
      const minM = isPart ? b.minHeightM ?? 0 : 0;
      const zBottom = minM > 0 ? lo + minM * k : lo - SINK;
      const zEave = Math.max(lo + Math.max(wallM * k, s.minBuildingMM), zBottom + s.minBuildingMM * 0.5, hi + 0.3);
      const roofMM = roofM * k;
      const shape = pitched && roofMM >= 0.3 ? b.roof.shape : 'flat';
      const built = addBuilding(buildingMesh, p, zBottom, zEave, zEave + (shape === 'flat' ? 0 : roofMM), shape, b.roof ?? {});
      if (built) {
        counts.buildings++;
        if (!isPart) counts.heights[b.heightGuessed ? 'estimated' : b.heightFrom === 'overture' ? 'overture' : 'osm']++;
        else counts.heights.osm++;
      }
      if (built && built !== 'flat') counts.roofs++;
    }
  }
  add('buildings', PART_LABELS.buildings, buildingMesh);

  // --- GPX ---------------------------------------------------------------
  const gpxMesh = new MeshBuf();
  for (const line of gpx ?? []) ribbons(gpxMesh, line, s.gpxWidthMM, s.gpxHeightMM);
  add('gpx', PART_LABELS.gpx, gpxMesh);

  // --- frame -------------------------------------------------------------
  onProgress('Adding frame', 0.85);
  let frameInfo = null;
  if (s.frame.enabled) {
    const fw = Math.max(3, s.frame.widthMM);
    const zTop = s.baseMM + Math.max(0.4, s.frame.heightMM);
    const frameMesh = new MeshBuf();
    addFrame(frameMesh, outline, fw, zTop);
    add('frame', PART_LABELS.frame, frameMesh);
    const textMesh = new MeshBuf();
    frameInfo = addFrameDetails(textMesh, outline, {
      frameWidth: fw, zTop, depth: s.frame.textDepthMM, mmPerM: mm,
      label: s.frame.label?.trim(), scaleBar: s.frame.scaleBar, northArrow: s.frame.northArrow,
    });
    add('text', PART_LABELS.text, textMesh);
  }

  // --- stats -------------------------------------------------------------
  let maxZ = 0;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const { mesh } of parts) {
    const pos = mesh.pos;
    for (let i = 0; i < pos.length; i += 3) {
      if (pos[i] < minX) minX = pos[i];
      if (pos[i] > maxX) maxX = pos[i];
      if (pos[i + 1] < minY) minY = pos[i + 1];
      if (pos[i + 1] > maxY) maxY = pos[i + 1];
      if (pos[i + 2] > maxZ) maxZ = pos[i + 2];
    }
  }
  onProgress('Done', 1);
  return {
    parts,
    stats: {
      shape: s.shape,
      widthMM: maxX - minX,
      heightMM: maxY - minY,
      maxZ,
      mapWidthMM: W,
      mapHeightMM: H,
      mmPerM: mm,
      scale: Math.round(1000 / mm),
      elevationRange: elev ? [minE, maxE] : null,
      exaggeration,
      bandEdges,
      counts,
      frame: frameInfo,
      triangles: parts.reduce((n, p) => n + p.mesh.triCount, 0),
    },
  };
}

/** 3x3 majority vote on a class grid (ties keep the current value). */
function majorityFilter(classes, cols, rows, n) {
  const src = Uint8Array.from(classes);
  const votes = new Uint8Array(n);
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const own = src[j * cols + i];
    if (own === NO_CLASS) continue;
    votes.fill(0);
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const x = i + di, y = j + dj;
      if (x < 0 || y < 0 || x >= cols || y >= rows) continue;
      const c = src[y * cols + x];
      if (c !== NO_CLASS) votes[c]++;
    }
    let best = own;
    for (let c = 0; c < n; c++) if (votes[c] > votes[best]) best = c;
    classes[j * cols + i] = best;
  }
}

function ringArea(r) {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i], q = r[(i + 1) % r.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function ringCentre(r) {
  let x = 0, y = 0;
  for (const p of r) { x += p[0]; y += p[1]; }
  const c = [x / r.length, y / r.length];
  if (pointInRing(c, r)) return c;
  // concave footprint: midpoint of the first diagonal that lies inside
  for (let k = 2; k < r.length; k++) {
    const m = [(r[0][0] + r[k][0]) / 2, (r[0][1] + r[k][1]) / 2];
    if (pointInRing(m, r)) return m;
  }
  return r[0];
}
