// Assemble all printable parts from elevation, OSM features and GPX tracks.
//
// Layering (later parts sit on top of / win over earlier ones in a slicer):
//   terrain (+ elevation bands) → sand → green → water → roads → rail → trees →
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
import { addRibbon, addJoint, addPrism, splitAtSharpTurns } from './solids.js';
import { addTree, scatterInPolygons, pointsAlong, polygonsArea } from './trees.js';
import { seaPolygons } from '../geo/coastline.js';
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
  // off by default: ripples lower than two print layers slice into thousands
  // of tiny islands (one per crest), which print slowly and string
  waterWaves: false,
  waveMM: 0.4,
  // OSM building parts that start above the ground (sky bridges, overhanging
  // floors, canopies) would float in the print: fill them down to the ground
  keepRaisedParts: false,
  treeScale: 1,
  minTreeMM: 1.0,
  maxTrees: 9000,
  // 'trees': one small solid per tree; 'canopy': the trees of each cluster
  // merged into one solid that follows the ground (far fewer print islands)
  treeStyle: 'trees',
  // 'relief': real terrain. 'flat': a flat map with every colour in the same
  // few layers, so multicolour printers change filament far less often
  printStyle: 'relief',
  colorMode: 'single', // 'single' | 'bands'
  bandCount: 4,
  gpxWidthMM: 1.2,
  gpxHeightMM: 1.0,
  frame: { enabled: false, widthMM: 8, heightMM: 3, label: '', scaleBar: true, northArrow: true, textDepthMM: 0.6 },
};

export const PART_LABELS = {
  terrain: 'Terrain', sand: 'Sand & beach', green: 'Parks & forest', water: 'Water', roads: 'Roads',
  rail: 'Railways', trees: 'Trees', buildings: 'Buildings', gpx: 'GPX route', frame: 'Frame', text: 'Frame text',
};

const SINK = 0.4; // how far features reach into the terrain (mm)

// Flat style: everything but the buildings sits within +-0.6 mm of the top of
// the base plate, on multiples of the usual 0.2 mm layer. (The odd 0.05 keeps
// overlapping tops from being coplanar; it slices to the same layer.)
const FLAT_SINK = 0.6;
const FLAT_SETTINGS = {
  colorMode: 'single', waterWaves: false, treeStyle: 'canopy',
  roadHeightMM: 0.4, greenHeightMM: 0.2, sandHeightMM: 0.2, waterRecessMM: 0.2,
};
const FLAT_STREAM_MM = 0.25;
const FLAT_CANOPY_MM = 0.25; // on grass it goes on top of the park
const FLAT_FRAME_MM = 0.6;
const MIN_PRINTABLE_MM = 0.45; // about one 0.4 mm nozzle line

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

/** Fast point-in-polygons test (bounding boxes first). */
function makePolygonTest(polys) {
  const boxes = polys.map((p) => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of p.outer) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    return [minX, minY, maxX, maxY];
  });
  return ([x, y]) => {
    for (let i = 0; i < polys.length; i++) {
      const b = boxes[i];
      if (x < b[0] || x > b[2] || y < b[1] || y > b[3]) continue;
      if (pointInRing([x, y], polys[i].outer) && !polys[i].holes.some((h) => pointInRing([x, y], h))) return true;
    }
    return false;
  };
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
  const flatStyle = s.printStyle === 'flat';
  if (flatStyle) {
    Object.assign(s, FLAT_SETTINGS);
    s.baseMM = Math.max(1, Math.round(s.baseMM / 0.2) * 0.2);
    s.gpxHeightMM = Math.min(s.gpxHeightMM, 0.8);
    s.frame.heightMM = FLAT_FRAME_MM;
    elevation = null;
  }
  const sink = flatStyle ? FLAT_SINK : SINK;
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
  // the sea comes from coastline ways (OSM has no sea polygons)
  let sea = [];
  if (features && layers.water && features.coastline?.length) {
    const m = 1e-7;
    const seaLL = seaPolygons(features.coastline, { minX: bbox.west - m, minY: bbox.south - m, maxX: bbox.east + m, maxY: bbox.north + m });
    sea = unionPolygons(areaToMM(seaLL));
  }
  const water = features && layers.water ? subtractPolygons(unionPolygons(areaToMM(features.water)), sea) : [];
  const allWater = [...sea, ...water];
  const green = features && layers.green ? subtractPolygons(unionPolygons(areaToMM(features.green)), allWater) : [];
  const sand = features && layers.sand ? subtractPolygons(unionPolygons(areaToMM(features.sand ?? [])), [...allWater, ...green]) : [];

  // gentle ripples on water surfaces, in [0,1]
  const waveAmp = s.waterWaves ? Math.max(0.4, s.waveMM) : 0;
  const wave = (x, y) => {
    const k = (2 * Math.PI) / 2.6;
    return 0.5 + 0.25 * Math.sin(k * (x * 0.94 + y * 0.34)) + 0.25 * Math.sin(k * 1.37 * (-x * 0.42 + y * 0.91) + 1.3);
  };

  // --- lakes: flat surface a little below the shore --------------------------
  const lakes = [];
  const seaTop = Math.max(s.baseMM * 0.5, s.baseMM + (elev ? Math.max(0, -minE) * mm * exaggeration : 0) - s.waterRecessMM);
  for (const w of sea) lakes.push({ poly: w, flat: true, top: seaTop, sea: true });
  counts.sea = sea.length;
  for (const w of water) {
    const hs = w.outer.map(([x, y]) => surface.heightAt(x, y));
    const relief = Math.max(...hs) - Math.min(...hs);
    const level = percentile(hs, 0.2);
    const flat = relief < Math.max(1.5, 0.02 * W);
    lakes.push({ poly: w, flat, top: Math.max(s.baseMM * 0.5, level - s.waterRecessMM) });
  }
  // (in the flat style the lakes are cut out of the base plate exactly instead)
  if (!flatStyle && lakes.some((l) => l.flat)) {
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
        z2[n] = Math.max(0.2, Math.min(z2[n], l.top - waveAmp - 0.15));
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
  if (flatStyle) {
    // a plate, and on it a top layer with the water cut out along its exact shore
    if (!addPrism(terrain, outline.ring, [], 0, s.baseMM - sink)) throw new Error('Could not build the base plate.');
    const z0 = s.baseMM - sink - 0.1;
    for (const p of subtractPolygons([{ outer: outline.ring, holes: [] }], allWater)) {
      if (!addPrism(terrain, p.outer, p.holes, z0, s.baseMM)) addDrapedSolid(terrain, p, surface, ground, () => z0, { flatBottom: true });
    }
  } else if (!addDrapedSolid(terrain, { outer: outline.ring, holes: [] }, surface, ground, () => 0, { flatBottom: true })) {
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
    for (const p of [...allWater, ...green, ...sand]) {
      rasterizeRings([p.outer, ...p.holes], surface, (i, j) => { classes[j * cols + i] = NO_CLASS; });
    }
    for (let c = 0; c < classes.length; c++) classes[c] = classes[c] === NO_CLASS || classes[c] === 0 ? NO_CLASS : classes[c] - 1;
    const meshes = buildCellParts(surface, classes, Array(nb - 1).fill(0.03), (zz) => Math.max(0.1, zz - 0.6));
    meshes.forEach((m, k) => add(`band${k + 2}`, `Elevation band ${k + 2}`, m, { band: k + 1 }));
  }

  // --- area features ----------------------------------------------------
  onProgress('Draping water and greenery', 0.35);
  // on flat ground a plain prism does the job of a draped solid with far fewer triangles
  const addArea = (mesh, p, top, bottom) => (flatStyle
    ? addPrism(mesh, p.outer, p.holes, bottom(...p.outer[0]), top(...p.outer[0]))
    : addDrapedSolid(mesh, p, surface, top, bottom));
  const drapeAll = (list, mesh, topAt) => {
    let ok = 0;
    for (const p of list) if (addArea(mesh, p, topAt(p), (x, y) => ground(x, y) - sink)) ok++;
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
    const top = l.flat
      ? (waveAmp ? (x, y) => l.top - waveAmp * wave(x, y) : () => l.top)
      : (x, y) => ground(x, y) + 0.08 + waveAmp * wave(x, y);
    const bottom = (x, y) => Math.min(ground(x, y) - sink, top(x, y) - 0.3);
    if (addArea(waterMesh, l.poly, top, bottom)) counts.water++;
  }

  // --- line features -------------------------------------------------------
  onProgress('Laying roads and rivers', 0.5);
  const step = Math.min(surface.cellW, surface.cellH);
  // heightMM: above the ground, a number or a function of (x, y)
  const ribbons = (mesh, line, widthMM, heightMM, { bridge = false } = {}) => {
    const over = typeof heightMM === 'function' ? heightMM : () => heightMM;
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
        const top = deck ? (i) => deck[base + i] + over(...part[i]) : (i, x, y) => ground(x, y) + over(x, y);
        // a stub shorter than a third of the road's width is covered by the joints
        // at its ends; on its own it is just a sliver island for the slicer
        let len = 0;
        for (let i = 1; i < part.length; i++) len += Math.hypot(part[i][0] - part[i - 1][0], part[i][1] - part[i - 1][1]);
        if (len >= widthMM / 3 || pieces.length === 1) addRibbon(mesh, part, widthMM, top, (i, x, y) => ground(x, y) - sink);
        if (k > 0) {
          const c = part[0];
          addJoint(mesh, c, widthMM, (deck ? deck[base] : ground(c[0], c[1])) + over(c[0], c[1]), ground(c[0], c[1]) - sink);
        }
      });
      for (const [c, zz] of [[pts[0], deck?.[0]], [pts[pts.length - 1], deck?.[pts.length - 1]]]) {
        addJoint(mesh, c, widthMM, (zz ?? ground(c[0], c[1])) + over(c[0], c[1]), ground(c[0], c[1]) - sink);
      }
      n++;
    }
    return n;
  };
  const ribbonsMM = (mesh, ptsMM, widthMM, heightMM) => {
    let n = 0;
    for (const piece of outline.clipLine(ptsMM, widthMM / 2 + 0.3)) {
      const pts = dedupeLine(piece, 1e-4);
      if (pts.length < 2) continue;
      for (const part of splitAtSharpTurns(pts, 55)) addRibbon(mesh, part, widthMM, (i, x, y) => ground(x, y) + heightMM, (i, x, y) => ground(x, y) - sink);
      for (const c of [pts[0], pts[pts.length - 1]]) addJoint(mesh, c, widthMM, ground(c[0], c[1]) + heightMM, ground(c[0], c[1]) - sink);
      n++;
    }
    return n;
  };
  const lineWidth = (m) => Math.max(s.minRoadMM, m * mm * s.roadScale);
  if (features && layers.water) {
    counts.waterways = 0;
    // streams lie almost flush with the ground, but parks are raised: there the
    // stream has to follow, or it disappears under the grass
    const inPark = green.length ? makePolygonTest(green) : () => false;
    const streamH = flatStyle ? FLAT_STREAM_MM : (x, y) => (inPark([x, y]) ? s.greenHeightMM + 0.08 : 0.08);
    for (const w of features.waterways) counts.waterways += ribbons(waterMesh, w.line, Math.max(s.minRoadMM, w.widthM * mm), streamH);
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
    if (layers.rail) for (const r of features.rail) counts.rail += ribbons(railMesh, r.line, lineWidth(r.widthM), flatStyle ? s.roadHeightMM : s.roadHeightMM * 0.8, { bridge: r.bridge });

    // footpaths through parks, even when footpaths are off elsewhere
    counts.parkPaths = 0;
    if (!layers.paths && layers.parkPaths && green.length) {
      const inGreen = makePolygonTest(green);
      const pathW = Math.max(0.5, s.minRoadMM * 0.7); // solid on a 0.4 mm nozzle
      const pathH = Math.max(s.roadHeightMM * 0.6, s.greenHeightMM + 0.15);
      for (const r of features.roads) {
        if (!PATH_CLASSES.has(r.kind) || r.kind === 'track') continue;
        const pts = densifyLine(dedupeLine(toMM(r.line), 1e-4), step);
        let run = [];
        const flush = () => {
          if (run.length >= 2) counts.parkPaths += ribbonsMM(roadMesh, run, Math.max(pathW, r.widthM * mm * s.roadScale), pathH);
          run = [];
        };
        for (let i = 0; i < pts.length; i++) {
          if (inGreen(pts[i])) run.push(pts[i]);
          else { if (run.length) run.push(pts[i]); flush(); }
        }
        flush();
      }
    }

    // piers, breakwaters and groynes: flat decks just above the water/shore
    counts.piers = 0;
    if (layers.water && layers.piers !== false) {
      for (const p of areaToMM(features.pierAreas ?? [])) {
        let lo = Infinity, hi = -Infinity;
        for (const [x, y] of p.outer) { const g = ground(x, y); lo = Math.min(lo, g); hi = Math.max(hi, g); }
        const deckTop = Math.max(hi, seaTop + waveAmp) + Math.max(0.3, s.roadHeightMM);
        if (addPrism(roadMesh, p.outer, p.holes, lo - sink, deckTop)) counts.piers++;
      }
      for (const pr of features.piers ?? []) {
        for (const piece of outline.clipLine(dedupeLine(toMM(pr.line), 1e-4), 0.5)) {
          const pts = dedupeLine(densifyLine(piece, step), 1e-4);
          if (pts.length < 2) continue;
          let hi = -Infinity;
          for (const [x, y] of pts) hi = Math.max(hi, ground(x, y));
          const deckTop = Math.max(hi, seaTop + waveAmp) + Math.max(0.3, s.roadHeightMM);
          const w = Math.max(s.minRoadMM, pr.widthM * mm * s.roadScale);
          for (const part of splitAtSharpTurns(pts, 55)) addRibbon(roadMesh, part, w, () => deckTop, (i, x, y) => ground(x, y) - sink);
          for (const c of [pts[0], pts[pts.length - 1]]) addJoint(roadMesh, c, w, deckTop, ground(c[0], c[1]) - sink);
          counts.piers++;
        }
      }
    }
  }
  add('roads', PART_LABELS.roads, roadMesh);
  add('rail', PART_LABELS.rail, railMesh);

  // --- trees -----------------------------------------------------------------
  const treeMesh = new MeshBuf();
  counts.trees = 0;
  if (features && layers.trees) {
    onProgress('Planting trees', 0.6);
    const k = mm * s.buildingScale;
    const size = (crownM, heightM) => {
      const r = Math.max(s.minTreeMM / 2, ((crownM ?? 7) * mm * s.treeScale) / 2);
      return [r, Math.max(r * 2.3, (heightM ?? 11) * k * s.treeScale)];
    };
    const wet = makePolygonTest(allWater);
    const inside = (p) => outline.contains(p, s.minTreeMM / 2) && !wet(p);
    const plant = [];
    for (const t of features.trees ?? []) {
      const p = proj.toMM(t.pt[0], t.pt[1]);
      if (inside(p)) plant.push([p[0], p[1], ...size(t.crownM, t.heightM)]);
    }
    for (const row of features.treeRows ?? []) {
      const [r, h] = size(null, row.heightM);
      for (const p of pointsAlong(toMM(row.line), r * 2.2)) if (inside(p)) plant.push([p[0], p[1], r, h]);
    }
    if (layers.forestTrees !== false && features.woods?.length) {
      const woods = subtractPolygons(unionPolygons(areaToMM(features.woods)), allWater);
      const [r, h] = size(null, null);
      let spacing = Math.max(r * 2.3, s.minTreeMM * 1.15);
      const room = Math.max(0, s.maxTrees - plant.length);
      const area = polygonsArea(woods, ringArea);
      if (area / (spacing * spacing) > room) spacing = Math.sqrt(area / Math.max(1, room));
      for (const [x, y, rnd] of scatterInPolygons(woods, spacing)) {
        if (!inside([x, y])) continue;
        const f = 0.8 + 0.4 * rnd;
        plant.push([x, y, r * f, h * f]);
      }
    }
    if (plant.length > s.maxTrees) plant.length = s.maxTrees;
    const greenTop = green.length ? makePolygonTest(green) : () => false;
    if (s.treeStyle === 'canopy' && plant.length) {
      // crowns grown a little so neighbouring trees join, then unioned into
      // canopy shapes; each is draped like a park but higher
      // grown by about one more crown radius, so trees of the same grove or row
      // (up to ~two crowns apart) join into one shape
      const circles = plant.map(([x, y, r]) => {
        const R = r * 1.35 + Math.max(0.6, r);
        return { outer: Array.from({ length: 12 }, (_, i) => [x + R * Math.cos((i / 12) * 2 * Math.PI), y + R * Math.sin((i / 12) * 2 * Math.PI)]), holes: [] };
      });
      const canopy = clipPolygons(unionPolygons(circles), outline.ring);
      const heights = plant.map((t) => t[3]).sort((a, b) => a - b);
      const canopyH = flatStyle ? FLAT_CANOPY_MM : Math.max(s.minTreeMM, heights[heights.length >> 1] * 0.6);
      for (const poly of canopy) {
        const onGrass = greenTop(ringCentre(poly.outer)) ? (flatStyle ? 0.4 : s.greenHeightMM) : 0;
        if (addArea(treeMesh, poly, (x, y) => ground(x, y) + onGrass + canopyH, (x, y) => ground(x, y) - sink)) counts.canopies = (counts.canopies ?? 0) + 1;
      }
      counts.trees = plant.length;
    } else {
      for (const [x, y, r, h] of plant) {
        const g = ground(x, y) + (greenTop([x, y]) ? s.greenHeightMM : 0);
        addTree(treeMesh, x, y, ground(x, y) - sink, g, r, h, x * 7.13 + y * 3.71);
        counts.trees++;
      }
    }
  }
  add('trees', PART_LABELS.trees, treeMesh);

  // --- buildings -------------------------------------------------------------
  onProgress('Raising buildings', 0.65);
  const buildingMesh = new MeshBuf();
  counts.buildings = 0;
  counts.roofs = 0;
  counts.heights = { osm: 0, overture: 0, estimated: 0 };
  if (features && layers.buildings) {
    const k = mm * s.buildingScale;
    const minArea = s.minBuildingAreaM2 * mm * mm;
    // skip footprints narrower than a nozzle line: the slicer would drop them anyway
    const wideEnough = (r) => {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const [x, y] of r) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      return Math.min(x1 - x0, y1 - y0) >= MIN_PRINTABLE_MM;
    };
    const prep = (b) => clipPolygons([{ outer: toMM(b.outer), holes: (b.holes ?? []).map(toMM) }], outline.ring)
      .filter((p) => Math.abs(ringArea(p.outer)) >= minArea && wideEnough(p.outer));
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
      const minM = isPart && s.keepRaisedParts ? b.minHeightM ?? 0 : 0;
      const zBottom = minM > 0 ? lo + minM * k : lo - sink;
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
    // flat style: below the coloured layers the frame prints in the base's
    // colour, so the plate itself stays one colour
    const zFrom = flatStyle ? s.baseMM - sink : 0;
    if (zFrom > 0) addFrame(terrain, outline, fw, zFrom);
    addFrame(frameMesh, outline, fw, zTop, zFrom);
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
      // print heights (mm) where one elevation band turns into the next
      bandHeightsMM: bandEdges?.slice(1, -1).map((e) => s.baseMM + (e - minE) * mm * exaggeration) ?? null,
      printStyle: s.printStyle,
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
