import { describe, it, expect } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { clipRingToRect, clipLineToRect, cleanRing, assembleRings, signedArea } from '../src/geo/polygon.js';
import { makeProjection } from '../src/geo/project.js';
import { MeshBuf, Surface, countBadEdges, signedVolume } from '../src/mesh/meshbuf.js';
import { buildCellParts, rasterizeRings } from '../src/mesh/cells.js';
import { addPrism, addRibbon, splitAtSharpTurns } from '../src/mesh/solids.js';
import { addDrapedSolid } from '../src/mesh/drape.js';
import { addBuilding } from '../src/mesh/building.js';
import { makeOutline } from '../src/geo/outline.js';
import { buildModel, gridSize } from '../src/mesh/build.js';
import { buildQuery, parseOverpass } from '../src/data/overpass.js';
import { decodeTerrarium, sampleTiles } from '../src/data/elevation.js';
import { writeSTL, writeSTLZip } from '../src/export/stl.js';
import { write3MF } from '../src/export/threemf.js';

const rect = { minX: 0, minY: 0, maxX: 10, maxY: 10 };

describe('polygon helpers', () => {
  it('clips a ring to a rectangle', () => {
    const r = clipRingToRect([[-5, 2], [5, 2], [5, 8], [-5, 8]], rect);
    expect(Math.abs(signedArea(r))).toBeCloseTo(30);
  });
  it('clips a polyline into pieces', () => {
    const pieces = clipLineToRect([[-5, 5], [5, 5], [5, 15], [8, 15], [8, 5]], rect);
    expect(pieces.length).toBe(2);
    expect(pieces[0][0]).toEqual([0, 5]);
  });
  it('cleans collinear and duplicate points', () => {
    expect(cleanRing([[0, 0], [1, 0], [2, 0], [2, 2], [2, 2], [0, 2], [0, 0]])).toHaveLength(4);
    expect(cleanRing([[0, 0], [1, 0], [2, 0]])).toBeNull();
  });
  it('assembles relation fragments into rings', () => {
    const rings = assembleRings([[[0, 0], [1, 0]], [[1, 1], [1, 0]], [[1, 1], [0, 1], [0, 0]]]);
    expect(rings).toHaveLength(1);
    expect(rings[0]).toHaveLength(4);
  });
});

describe('projection', () => {
  it('maps the bbox to the requested width, centred', () => {
    const p = makeProjection({ west: 8.5, south: 47.3, east: 8.52, north: 47.31 }, 150);
    const [x0] = p.toMM(8.5, 47.305);
    const [x1] = p.toMM(8.52, 47.305);
    expect(x1 - x0).toBeCloseTo(150, 6);
    expect(x0).toBeCloseTo(-75, 6);
    expect(p.heightMM).toBeGreaterThan(100);
  });
});

describe('solids are closed and outward-facing', () => {
  const surface = (() => {
    const cols = 6, rows = 4;
    const z = new Float32Array((cols + 1) * (rows + 1)).map((_, n) => 2 + (n % 5) * 0.3);
    return new Surface(z, cols, rows, 12, 8);
  })();

  it('cell parts', () => {
    const classes = new Uint8Array(24);
    rasterizeRings([[[-2, -2], [3, -2], [3, 3], [-2, 3]]], surface, (i, j) => { classes[j * 6 + i] = 1; });
    classes[0] = 2;
    const parts = buildCellParts(surface, classes, [0, 0.3, 0]);
    expect(parts[1].triCount).toBeGreaterThan(0);
    for (const m of parts) {
      if (m.empty) continue;
      expect(countBadEdges(m)).toBe(0);
      expect(signedVolume(m)).toBeGreaterThan(0);
    }
    // Parts tile the footprint: total volume = plain terrain + the raised green cells.
    const total = parts.reduce((v, m) => v + signedVolume(m), 0);
    const single = buildCellParts(surface, new Uint8Array(24), [0])[0];
    const greenCells = classes.filter((c) => c === 1).length;
    const cellArea = surface.cellW * surface.cellH;
    expect(total).toBeCloseTo(signedVolume(single) + greenCells * cellArea * 0.3, 6);
  });

  it('prism with a hole', () => {
    const m = new MeshBuf();
    const ok = addPrism(m, [[0, 0], [4, 0], [4, 4], [0, 4]], [[[1, 1], [1, 3], [3, 3], [3, 1]]], 1, 3);
    expect(ok).toBe(true);
    expect(countBadEdges(m)).toBe(0);
    expect(signedVolume(m)).toBeCloseTo((16 - 4) * 2, 6);
  });

  it('prism given clockwise outer ring', () => {
    const m = new MeshBuf();
    addPrism(m, [[0, 0], [0, 2], [2, 2], [2, 0]], [], 0, 1);
    expect(signedVolume(m)).toBeCloseTo(4, 6);
  });

  it('ribbon', () => {
    const m = new MeshBuf();
    addRibbon(m, [[-4, -2], [-1, -1], [2, 0], [4, 2]], 0.8, (i, x, y) => surface.heightAt(x, y) + 0.5, (i, x, y) => surface.heightAt(x, y) - 0.4);
    expect(countBadEdges(m)).toBe(0);
    expect(signedVolume(m)).toBeGreaterThan(0);
  });

  it('splits sharp turns', () => {
    expect(splitAtSharpTurns([[0, 0], [1, 0], [0, 0.1]], 60)).toHaveLength(2);
    expect(splitAtSharpTurns([[0, 0], [1, 0], [2, 0.1]], 60)).toHaveLength(1);
  });
});

describe('overpass', () => {
  it('builds a query only for enabled layers', () => {
    const q = buildQuery({ west: 1, south: 2, east: 3, north: 4 }, { buildings: true });
    expect(q).toContain('way["building"](2,1,4,3)');
    expect(q).not.toContain('highway');
    expect(buildQuery({ west: 1, south: 2, east: 3, north: 4 }, {})).toBeNull();
  });
  it('parses buildings, roads and multipolygons', () => {
    const g = (pts) => pts.map(([lon, lat]) => ({ lon, lat }));
    const f = parseOverpass({
      elements: [
        { type: 'way', tags: { building: 'yes', 'building:levels': '4' }, geometry: g([[0, 0], [1, 0], [1, 1], [0, 0]]) },
        { type: 'way', tags: { highway: 'primary' }, geometry: g([[0, 0], [1, 1]]) },
        { type: 'way', tags: { highway: 'service', tunnel: 'yes' }, geometry: g([[0, 0], [1, 1]]) },
        {
          type: 'relation', tags: { type: 'multipolygon', natural: 'water' },
          members: [
            { type: 'way', role: 'outer', geometry: g([[0, 0], [4, 0], [4, 4]]) },
            { type: 'way', role: 'outer', geometry: g([[4, 4], [0, 4], [0, 0]]) },
            { type: 'way', role: 'inner', geometry: g([[1, 1], [2, 1], [2, 2], [1, 1]]) },
          ],
        },
      ],
    });
    expect(f.buildings[0].heightM).toBe(13);
    expect(f.roads).toHaveLength(1);
    expect(f.water[0].holes).toHaveLength(1);
  });
});

describe('elevation', () => {
  it('decodes terrarium', () => {
    expect(decodeTerrarium(128, 0, 0)).toBe(0);
    expect(decodeTerrarium(128, 100, 128)).toBeCloseTo(100.5);
  });
  it('samples a constant tile', () => {
    const tiles = new Map([['0/0', { size: 4, heights: new Float32Array(16).fill(42) }]]);
    expect(sampleTiles(tiles, 0, 4, 10, 10)).toBeCloseTo(42);
  });
});

describe('exact-edge draping', () => {
  const cols = 40, rows = 30;
  const z = new Float32Array((cols + 1) * (rows + 1)).map((_, n) => 3 + Math.sin(n * 0.3));
  const surface = new Surface(z, cols, rows, 40, 30);
  const top = (x, y) => surface.heightAt(x, y) + 0.3;
  const bottom = (x, y) => surface.heightAt(x, y) - 0.4;

  it('drapes a polygon with a hole into a closed solid', () => {
    const m = new MeshBuf();
    const outer = Array.from({ length: 50 }, (_, k) => { const a = (k / 50) * Math.PI * 2; return [Math.cos(a) * 12, Math.sin(a) * 9]; });
    const hole = [[2, -2], [2, 2], [5, 2], [5, -2]];
    expect(addDrapedSolid(m, { outer, holes: [hole] }, surface, top, bottom)).toBe(true);
    expect(countBadEdges(m)).toBe(0);
    expect(signedVolume(m)).toBeGreaterThan(0);
  });

  it('builds terrain for every outline shape with a flat bottom', () => {
    for (const shape of ['rectangle', 'circle', 'hexagon']) {
      const o = makeOutline(shape, 30, shape === 'hexagon' ? 30 * Math.sqrt(3) / 2 : 30);
      const m = new MeshBuf();
      expect(addDrapedSolid(m, { outer: o.ring, holes: [] }, surface, (x, y) => surface.heightAt(x, y), () => 0, { flatBottom: true }), shape).toBe(true);
      expect(countBadEdges(m), shape).toBe(0);
      expect(signedVolume(m), shape).toBeGreaterThan(0);
    }
  });

  it('rejects self-intersecting input instead of producing a broken mesh', () => {
    const m = new MeshBuf();
    expect(addDrapedSolid(m, { outer: [[0, 0], [5, 5], [5, 0], [0, 5]], holes: [] }, surface, top, bottom)).toBe(false);
  });
});

describe('outline', () => {
  it('clips lines with an inset', () => {
    const o = makeOutline('circle', 20, 20);
    const pieces = o.clipLine([[-30, 0], [30, 0]], 1);
    expect(pieces).toHaveLength(1);
    expect(pieces[0][0][0]).toBeCloseTo(-9, 1);
    expect(o.contains([0, 9.5])).toBe(true);
    expect(o.contains([9, 9])).toBe(false);
  });
});

describe('buildings', () => {
  for (const shape of ['flat', 'skillion', 'gabled', 'saltbox', 'gambrel', 'round', 'hipped', 'pyramidal', 'dome', 'onion']) {
    for (const across of [false, true]) {
      it(`${shape} roof${across ? ' (across)' : ''} is a closed solid, both ring orientations`, () => {
        for (const outer of [[[0, 0], [6, 0], [6, 3], [0, 3]], [[0, 3], [6, 3], [6, 0], [0, 0]]]) {
          const m = new MeshBuf();
          const built = addBuilding(m, { outer, holes: [] }, 0, 4, 6, shape, { across, direction: across ? 90 : null });
          expect(built).toBe(shape);
          expect(countBadEdges(m)).toBe(0);
          expect(signedVolume(m)).toBeGreaterThanOrEqual(6 * 3 * 4 - 1e-6);
          if (shape !== 'flat') expect(signedVolume(m)).toBeGreaterThan(6 * 3 * 4 + 1);
        }
      });
    }
  }
  it('skillion follows roof:direction and keeps courtyard holes', () => {
    const m = new MeshBuf();
    const outer = [[0, 0], [10, 0], [10, 10], [0, 10]];
    const hole = [[4, 4], [4, 6], [6, 6], [6, 4]];
    expect(addBuilding(m, { outer, holes: [hole] }, 0, 3, 5, 'skillion', { direction: 90 })).toBe('skillion');
    expect(countBadEdges(m)).toBe(0);
    // slopes down towards the east: highest vertices on the west side
    let zw = 0, ze = 0;
    for (let i = 0; i < m.pos.length; i += 3) {
      if (m.pos[i] === 0) zw = Math.max(zw, m.pos[i + 2]);
      if (m.pos[i] === 10) ze = Math.max(ze, m.pos[i + 2]);
    }
    expect(zw).toBeCloseTo(5);
    expect(ze).toBeCloseTo(3);
  });
  it('domes and onions work on round footprints', () => {
    const circle = Array.from({ length: 16 }, (_, k) => [5 * Math.cos((k / 16) * 2 * Math.PI), 5 * Math.sin((k / 16) * 2 * Math.PI)]);
    for (const shape of ['dome', 'onion', 'gabled']) {
      const m = new MeshBuf();
      const built = addBuilding(m, { outer: circle, holes: [] }, 0, 4, 9, shape);
      expect(built).toBe(shape === 'gabled' ? 'pyramidal' : shape);
      expect(countBadEdges(m)).toBe(0);
      expect(signedVolume(m)).toBeGreaterThan(0);
    }
  });
  it('falls back to flat for footprints that cannot take the roof', () => {
    const m = new MeshBuf();
    const L = [[0, 0], [6, 0], [6, 1], [1, 1], [1, 6], [0, 6]];
    expect(addBuilding(m, { outer: L, holes: [] }, 0, 3, 5, 'pyramidal')).toBe('flat');
    expect(countBadEdges(m)).toBe(0);
  });
});

describe('full model + exporters', () => {
  const bbox = { west: 8.54, south: 47.37, east: 8.545, north: 47.373 };
  const lonlat = (x, y) => [8.54 + x * 0.005, 47.37 + y * 0.003];
  const sq = (x0, y0, x1, y1) => [lonlat(x0, y0), lonlat(x1, y0), lonlat(x1, y1), lonlat(x0, y1)];
  const features = {
    buildings: [
      { outer: sq(0.2, 0.2, 0.4, 0.3), holes: [], heightM: 20, minHeightM: 0, roof: { shape: 'gabled', heightM: null } },
      { outer: sq(0.45, 0.2, 0.55, 0.3), holes: [], heightM: 30, minHeightM: 0, roof: { shape: 'flat' } },
    ],
    buildingParts: [{ outer: sq(0.46, 0.21, 0.5, 0.25), holes: [], heightM: 45, minHeightM: 0, roof: { shape: 'pyramidal', heightM: 10 }, heightIncludesRoof: true }],
    roads: [
      { line: [lonlat(-0.1, 0.5), lonlat(0.5, 0.52), lonlat(1.1, 0.55)], widthM: 10, kind: 'primary' },
      { line: [lonlat(0.7, 0.1), lonlat(0.7, 0.4)], widthM: 8, kind: 'residential', bridge: true },
    ],
    rail: [],
    water: [{ outer: sq(0.6, 0.6, 0.9, 0.9), holes: [] }],
    waterways: [],
    green: [{ outer: sq(0.0, 0.0, 0.15, 0.15), holes: [] }, { outer: sq(0.1, 0.1, 0.2, 0.2), holes: [] }],
    sand: [],
  };
  const layers = { buildings: true, roofs: true, roads: true, water: true, green: true };
  const { cols, rows } = gridSize(60, 60 * 0.82, 1);
  const elevation = new Float32Array((cols + 1) * (rows + 1)).map((_, n) => 400 + (n % (cols + 1)) * 0.5);
  const run = (extra = {}) => buildModel({
    bbox, cols, rows, features, elevation,
    settings: { widthMM: 60, cellMM: 1, layers, ...extra },
    gpx: [[lonlat(0.1, 0.9), lonlat(0.9, 0.1)]],
  });

  it('produces every part as a closed solid', () => {
    const model = run({ frame: { enabled: true, label: 'Zurich', widthMM: 8 } });
    const ids = model.parts.map((p) => p.id);
    expect(ids).toEqual(['terrain', 'green', 'water', 'roads', 'buildings', 'gpx', 'frame', 'text']);
    for (const { id, mesh } of model.parts) {
      if (id === 'text') continue; // font outlines are not guaranteed manifold
      expect(countBadEdges(mesh), id).toBe(0);
      expect(signedVolume(mesh), id).toBeGreaterThan(0);
    }
    expect(model.stats.counts.buildings).toBe(2); // outline with a part is replaced by the part
    expect(model.stats.counts.roofs).toBe(2);
    expect(model.stats.frame.label).toBe(true);
    expect(model.stats.widthMM).toBeCloseTo(76, 0);
  });

  it('fills raised building parts down to the ground unless asked to keep them floating', () => {
    // a sky bridge: a building part starting 15 m up, with nothing below it
    const raised = { ...features, buildings: [], buildingParts: [{ outer: sq(0.3, 0.3, 0.5, 0.4), holes: [], heightM: 30, minHeightM: 15, roof: { shape: 'flat' }, heightIncludesRoof: true }] };
    const lowest = (keepRaisedParts) => {
      const m = buildModel({ bbox, cols, rows, features: raised, elevation, settings: { widthMM: 60, cellMM: 1, layers, keepRaisedParts } });
      const b = m.parts.find((p) => p.id === 'buildings').mesh;
      let lo = Infinity;
      for (let i = 2; i < b.pos.length; i += 3) lo = Math.min(lo, b.pos[i]);
      return lo;
    };
    // filled down it starts in the ground; kept, it starts 15 m (x the model scale, ~3.6 mm) higher
    expect(lowest(true) - lowest(false)).toBeGreaterThan(3);
    // and filled down it reaches below the terrain surface (sunk like every other part)
    const model = buildModel({ bbox, cols, rows, features: raised, elevation, settings: { widthMM: 60, cellMM: 1, layers } });
    const terrain = model.parts.find((p) => p.id === 'terrain').mesh;
    let terrainTop = -Infinity;
    for (let i = 2; i < terrain.pos.length; i += 3) terrainTop = Math.max(terrainTop, terrain.pos[i]);
    expect(lowest(false)).toBeLessThan(terrainTop);
  });

  it('adds sea, piers, park paths and trees as closed solids', () => {
    const f2 = {
      ...features,
      // coastline heading west -> east at y=0.35: sea to the south
      coastline: [[lonlat(-0.2, 0.35), lonlat(0.5, 0.36)], [lonlat(0.5, 0.36), lonlat(1.2, 0.35)]],
      piers: [{ line: [lonlat(0.3, 0.45), lonlat(0.3, 0.25)], widthM: 5 }],
      pierAreas: [{ outer: sq(0.8, 0.28, 0.86, 0.4), holes: [] }],
      trees: [{ pt: lonlat(0.05, 0.9) }, { pt: lonlat(0.75, 0.75), heightM: 20 }], // second is in the lake: skipped
      treeRows: [{ line: [lonlat(0.2, 0.7), lonlat(0.5, 0.7)] }],
      woods: [{ outer: sq(0.0, 0.6, 0.3, 0.95), holes: [] }],
      green: [...features.green, { outer: sq(0.0, 0.6, 0.3, 0.95), holes: [] }],
      roads: [...features.roads, { line: [lonlat(0.02, 0.62), lonlat(0.28, 0.93)], widthM: 2.5, kind: 'footway' }],
    };
    const model = buildModel({
      bbox, cols, rows, features: f2, elevation,
      settings: { widthMM: 60, cellMM: 1, layers: { ...layers, trees: true, parkPaths: true, piers: true, forestTrees: true } },
    });
    const ids = model.parts.map((p) => p.id);
    expect(ids).toEqual(['terrain', 'green', 'water', 'roads', 'trees', 'buildings']);
    for (const { id, mesh } of model.parts) {
      expect(countBadEdges(mesh), id).toBe(0);
      expect(signedVolume(mesh), id).toBeGreaterThan(0);
    }
    const c = model.stats.counts;
    expect(c.sea).toBe(1);
    expect(c.piers).toBe(2);
    expect(c.parkPaths).toBe(1);
    expect(c.trees).toBeGreaterThan(10); // forest fill + row + one mapped tree
    // merged canopy: same trees, far fewer separate pieces, still closed solids
    const merged = buildModel({
      bbox, cols, rows, features: f2, elevation,
      settings: { widthMM: 60, cellMM: 1, treeStyle: 'canopy', layers: { ...layers, trees: true, parkPaths: true, piers: true, forestTrees: true } },
    });
    const canopy = merged.parts.find((p) => p.id === 'trees').mesh;
    expect(countBadEdges(canopy)).toBe(0);
    expect(signedVolume(canopy)).toBeGreaterThan(0);
    expect(merged.stats.counts.trees).toBe(c.trees);
    expect(merged.stats.counts.canopies).toBeGreaterThan(0);
    expect(merged.stats.counts.canopies).toBeLessThan(c.trees / 3);
    // the sea is flat at sea level (elevation is >= 400 m here, so it sits at the base)
    const water = model.parts.find((p) => p.id === 'water').mesh;
    let top = -Infinity;
    for (let i = 2; i < water.pos.length; i += 3) top = Math.max(top, water.pos[i]);
    expect(top).toBeLessThan(model.stats.maxZ);
  });

  it('flat style: closed solids, colours confined to a few layers, exact shoreline', () => {
    const f2 = {
      ...features,
      waterways: [{ line: [lonlat(0.02, 0.1), lonlat(0.4, 0.12)], widthM: 4 }],
      trees: [{ pt: lonlat(0.05, 0.05) }, { pt: lonlat(0.5, 0.8) }],
      rail: [{ line: [lonlat(0.0, 0.4), lonlat(1.0, 0.42)], widthM: 4 }],
    };
    const model = buildModel({
      bbox, cols, rows, features: f2, elevation,
      settings: { widthMM: 60, cellMM: 1, baseMM: 2, printStyle: 'flat', colorMode: 'bands', layers: { ...layers, rail: true, trees: true }, frame: { enabled: true, label: 'Zurich', widthMM: 8, heightMM: 10 } },
    });
    expect(model.parts.map((p) => p.id)).toEqual(['terrain', 'green', 'water', 'roads', 'rail', 'trees', 'buildings', 'frame', 'text']);
    for (const { id, mesh } of model.parts) {
      let lo = Infinity, hi = -Infinity;
      for (let i = 2; i < mesh.pos.length; i += 3) { lo = Math.min(lo, mesh.pos[i]); hi = Math.max(hi, mesh.pos[i]); }
      if (id !== 'text') {
        expect(countBadEdges(mesh), id).toBe(0);
        expect(signedVolume(mesh), id).toBeGreaterThan(0);
      }
      if (id !== 'terrain') expect(lo, id).toBeGreaterThan(1.39);
      if (id === 'terrain') expect(lo).toBe(0);
      if (id === 'terrain') expect(hi).toBeCloseTo(2, 5);
      if (['green', 'water', 'roads', 'rail', 'trees', 'frame'].includes(id)) expect(hi, id).toBeLessThan(2.7);
    }
    expect(model.stats.elevationRange).toBe(null);
    expect(model.stats.bandHeightsMM).toBe(null);
  });

  it('keeps streams visible where they run through a raised park', () => {
    const f2 = { ...features, water: [], roads: [], buildings: [], buildingParts: [], green: [{ outer: sq(0.2, 0.2, 0.8, 0.8), holes: [] }], waterways: [{ line: [lonlat(0.3, 0.5), lonlat(0.7, 0.5)], widthM: 4 }] };
    const flat = new Float32Array((cols + 1) * (rows + 1)).fill(100);
    const model = buildModel({ bbox, cols, rows, features: f2, elevation: flat, settings: { widthMM: 60, cellMM: 1, layers } });
    const top = (id) => { const { pos } = model.parts.find((p) => p.id === id).mesh; let z = -Infinity; for (let i = 2; i < pos.length; i += 3) z = Math.max(z, pos[i]); return z; };
    expect(top('water')).toBeGreaterThan(top('green'));
  });

  it('adds elevation band parts and supports other shapes', () => {
    const model = run({ colorMode: 'bands', bandCount: 3, shape: 'circle' });
    const bands = model.parts.filter((p) => p.id.startsWith('band'));
    expect(bands.length).toBe(2);
    for (const b of bands) expect(countBadEdges(b.mesh)).toBe(0);
  });

  it('writes a binary STL of the right size', () => {
    const meshes = run().parts.map((p) => p.mesh);
    const stl = writeSTL(meshes);
    const tris = meshes.reduce((n, m) => n + m.triCount, 0);
    expect(stl.length).toBe(84 + 50 * tris);
    expect(new DataView(stl.buffer).getUint32(80, true)).toBe(tris);
  });

  it('writes a zip with one STL per part', () => {
    const parts = run().parts;
    const files = unzipSync(writeSTLZip(parts, 'm'));
    expect(Object.keys(files)).toHaveLength(parts.length);
    expect(Object.keys(files)[0]).toBe('m_01_terrain.stl');
  });

  it('writes a 3MF with one object per part plus a parent', () => {
    const parts = run().parts;
    const zip = write3MF(parts.map((p) => ({ name: p.label, mesh: p.mesh, color: '#123456' })), { title: 'Test & <check>' });
    const files = unzipSync(zip);
    expect(Object.keys(files).sort()).toEqual(['3D/3dmodel.model', 'Metadata/model_settings.config', '[Content_Types].xml', '_rels/.rels']);
    const xml = strFromU8(files['3D/3dmodel.model']);
    expect((xml.match(/<object /g) ?? []).length).toBe(parts.length + 1);
    expect(xml).toContain('Test &amp; &lt;check&gt;');
    expect(xml).toContain('displaycolor="#123456FF"');
  });

  it('assigns parts to filament slots for Bambu Studio and centres on the bed', () => {
    const parts = run().parts;
    const zip = write3MF(parts.map((p, k) => ({ name: p.label, mesh: p.mesh, color: '#123456', slot: (k % 3) + 1 })), { title: 'T', slicer: 'bambu', bed: { w: 256, d: 256 } });
    const files = unzipSync(zip);
    const xml = strFromU8(files['3D/3dmodel.model']);
    const cfg = strFromU8(files['Metadata/model_settings.config']);
    // Bambu Studio: no material colours (they'd become triangle painting), filament per part instead
    expect(xml).not.toContain('basematerials');
    expect(xml).toContain('transform="1 0 0 0 1 0 0 0 1 128 128 0"');
    // with a prime tower strip at the back, the model sits in front of it
    const withTower = strFromU8(unzipSync(write3MF(parts.map((p) => ({ name: p.label, mesh: p.mesh, color: '#123456' })), { slicer: 'bambu', bed: { w: 256, d: 256, towerRoom: 45 } }))['3D/3dmodel.model']);
    expect(withTower).toContain('transform="1 0 0 0 1 0 0 0 1 128 105.5 0"');
    const parent = xml.match(/<object id="(\d+)"[^>]*><components>/)[1];
    expect(cfg).toContain(`<object id="${parent}">`);
    const partIds = [...cfg.matchAll(/<part id="(\d+)"/g)].map((m) => +m[1]);
    const objIds = [...xml.matchAll(/<object id="(\d+)"[^>]*><mesh>/g)].map((m) => +m[1]);
    expect(partIds).toEqual(objIds); // parts are matched to mesh objects by id
    const slots = [...cfg.matchAll(/<part[\s\S]*?key="extruder" value="(\d+)"/g)].map((m) => +m[1]);
    expect(slots).toEqual(parts.map((_, k) => (k % 3) + 1));
  });
});

describe('filament slots', async () => {
  const { assignFilaments } = await import('../src/export/filaments.js');
  const parts = [
    { id: 'terrain', label: 'Terrain', color: '#d8ccb0' },
    { id: 'green', label: 'Parks', color: '#6aa35a' },
    { id: 'water', label: 'Water', color: '#3f86c6' },
    { id: 'roads', label: 'Roads', color: '#4a4f55' },
    { id: 'trees', label: 'Trees', color: '#3f7a3a' },
    { id: 'buildings', label: 'Buildings', color: '#f2f0ea' },
    { id: 'frame', label: 'Frame', color: '#2f3a35' },
    { id: 'text', label: 'Frame text', color: '#f4f1e8' },
  ];
  it('gives every part its own slot when there are enough', () => {
    const { filaments } = assignFilaments(parts, 16);
    expect(filaments).toHaveLength(8);
  });
  it('merges the closest colours to fit 4 AMS slots', () => {
    const { slotOf, filaments } = assignFilaments(parts, 4);
    expect(filaments).toHaveLength(4);
    expect(slotOf.get('trees')).toBe(slotOf.get('green'));
    expect(slotOf.get('text')).toBe(slotOf.get('buildings'));
    expect(slotOf.get('frame')).toBe(slotOf.get('roads'));
    expect(slotOf.get('terrain')).toBe(1);
    expect(new Set(slotOf.values())).toEqual(new Set([1, 2, 3, 4]));
  });
  it('prints everything with one filament if asked', () => {
    const { slotOf } = assignFilaments(parts, 1);
    expect(new Set(slotOf.values())).toEqual(new Set([1]));
  });
});

describe('filament change estimate', async () => {
  const { meshLayers, estimateColorChanges } = await import('../src/export/filaments.js');
  const box = (z0, z1, x = 0) => { const m = new MeshBuf(); addPrism(m, [[x, 0], [x + 1, 0], [x + 1, 1], [x, 1]], [], z0, z1); return m; };
  const slots = new Map([['a', 1], ['b', 2], ['c', 3]]);
  it('finds the layers a solid has material in', () => {
    expect([...meshLayers(box(0.4, 1.0), 0.2)]).toEqual([0, 0, 1, 1, 1]);
    expect([...meshLayers(box(0.4, 0.45), 0.2)]).toEqual([0, 0, 0]); // too thin to slice
  });
  it('one colour on top of another is one change', () => {
    expect(estimateColorChanges([{ id: 'a', mesh: box(0, 1) }, { id: 'b', mesh: box(1, 2) }], slots)).toEqual({ changes: 1, layers: 10, mixedLayers: 0 });
  });
  it('side by side, each layer starts with the colour the last one ended with', () => {
    expect(estimateColorChanges([{ id: 'a', mesh: box(0, 1) }, { id: 'b', mesh: box(0, 1, 2) }], slots).changes).toBe(5);
    expect(estimateColorChanges([{ id: 'a', mesh: box(0, 1) }, { id: 'b', mesh: box(0, 1, 2) }, { id: 'c', mesh: box(0, 1, 4) }], slots).changes).toBe(10);
  });
  it('needs no change with one filament', () => {
    const one = new Map([['a', 1], ['b', 1]]);
    expect(estimateColorChanges([{ id: 'a', mesh: box(0, 1) }, { id: 'b', mesh: box(0, 2, 2) }], one).changes).toBe(0);
  });
});

describe('settings: what needs a rebuild, and share links', async () => {
  const { geometryKey, encodeShare, decodeShare, diffSettings, withPersonal } = await import('../src/settings-tools.js');
  const base = {
    widthMM: 150, autoExaggeration: true, exaggeration: 1.5, colorMode: 'single', bandCount: 4, waterWaves: false, waveMM: 0.4, printStyle: 'relief', smoothing: 1,
    layers: { buildings: true, trees: true, water: true, rail: false, roofs: true }, colors: { terrain: '#ffffff' }, bandColors: ['#111111'],
    frame: { enabled: false, label: '' }, filaments: 4, slicer: 'bambu', printer: '', areaKm: 'best',
  };
  const same = (change) => geometryKey({ ...base, ...change }, base) === geometryKey(base);
  it('ignores colours, filaments, slicer and settings of things that are off', () => {
    expect(same({ colors: { terrain: '#000000' }, bandColors: ['#222222'], filaments: 8, slicer: 'generic', printer: 'bambu-p2s', areaKm: 2 })).toBe(true);
    expect(same({ exaggeration: 3, bandCount: 5, waveMM: 1, frame: { enabled: false, label: 'X' } })).toBe(true);
  });
  it('sees changes that do change the model', () => {
    expect(same({ widthMM: 151 })).toBe(false);
    expect(same({ printStyle: 'flat' })).toBe(false);
    expect(same({ frame: { enabled: true, label: '' } })).toBe(false);
    expect(same({ layers: { ...base.layers, rail: true } })).toBe(false);
    expect(same({ layers: { ...base.layers, roofs: false } })).toBe(false);
  });
  it('a layer that is only switched off needs no rebuild, except water', () => {
    expect(same({ layers: { ...base.layers, trees: false } })).toBe(true);
    expect(same({ layers: { ...base.layers, water: false } })).toBe(false);
  });
  it('round-trips a share link without the personal setup', () => {
    const s = { ...base, widthMM: 200, printer: 'bambu-p2s', filaments: 8, frame: { enabled: true, label: 'Zürich 東京' }, layers: { ...base.layers, trees: false } };
    const text = encodeShare(s, base);
    expect(text).toMatch(/^[\w-]+$/);
    expect(decodeShare(text)).toEqual({ widthMM: 200, frame: { enabled: true, label: 'Zürich 東京' }, layers: { trees: false } });
    expect(diffSettings(base, base)).toEqual({});
    expect(withPersonal(base, s)).toMatchObject({ widthMM: 150, printer: 'bambu-p2s', filaments: 8 });
  });
  it('survives broken links', () => {
    for (const bad of [undefined, '', '%%%', 'abc', btoa('[1]'), btoa('null'), 'A'.repeat(20000)]) expect(decodeShare(bad)).toBe(null);
  });
});

describe('best view for a search result', async () => {
  const { bestView } = await import('../src/data/bestview.js');
  it('picks a city centre, a whole town, a mountain or a landmark outline', () => {
    expect(bestView({ kind: 'city', category: 'boundary' })).toMatchObject({ km: 2, preset: 'city' });
    expect(bestView({ kind: 'town', category: 'place' })).toMatchObject({ km: 3, preset: 'town' });
    expect(bestView({ kind: 'peak', category: 'natural' })).toMatchObject({ preset: 'mountain' });
    expect(bestView({ kind: 'park', category: 'leisure' })).toMatchObject({ km: 'fit', preset: 'city' });
    expect(bestView({ kind: 'state', category: 'boundary' })).toMatchObject({ km: 10, preset: 'landscape' });
    // population beats the administrative label
    expect(bestView({ kind: 'city', category: 'boundary', population: 3005 })).toMatchObject({ preset: 'town', km: 1.5 });
    expect(bestView({ kind: 'city', category: 'boundary', population: 20000 })).toMatchObject({ preset: 'town', km: 3 });
    expect(bestView({ kind: 'town', category: 'place', population: 120000 })).toMatchObject({ preset: 'city', km: 2 });
  });
});

describe('frame text', async () => {
  const { printableText } = await import('../src/mesh/frame.js');
  it('falls back to base letters for glyphs the font lacks', () => {
    expect(printableText('Zürich  Straße')).toBe('Zurich Strasse');
    expect(printableText('São Paulo – Ørsted')).toMatch(/^Sao Paulo .*Orsted$/);
  });
});

describe('elevation level fallback', () => {
  it('uses the finest level where it exists and the parent tile elsewhere', async () => {
    const { sampleLevels } = await import('../src/data/elevation.js');
    const tile = (v) => ({ size: 4, heights: new Float32Array(16).fill(v) });
    // z1: only tile 0/0 is high-res; z0 covers the world.
    const levels = [
      { z: 1, tiles: new Map([['0/0', tile(100)]]) },
      { z: 0, tiles: new Map([['0/0', tile(5)]]) },
    ];
    expect(sampleLevels(levels, 4, -90, 45)).toEqual({ v: 100, k: 0 }); // north-west quadrant
    expect(sampleLevels(levels, 4, 90, -45)).toEqual({ v: 5, k: 1 }); // south-east falls back
  });
});

describe('Overture merge', () => {
  it('reads the OSM id from Overture sources', async () => {
    const { osmKeyFromSources } = await import('../src/data/overture.js');
    expect(osmKeyFromSources('[{"dataset":"OpenStreetMap","record_id":"w835425572@1"}]')).toBe('w835425572');
    expect(osmKeyFromSources([{ dataset: 'Esri Community Maps', record_id: 'X' }])).toBe(null);
  });
  it('fills only guessed heights and adds non-OSM buildings', async () => {
    const { mergeOverture } = await import('../src/data/overture.js');
    const sq = [[0, 0], [1, 0], [1, 1], [0, 1]];
    const features = {
      buildings: [
        { outer: sq, osmKey: 'w1', heightM: 10, heightGuessed: true },
        { outer: sq, osmKey: 'w2', heightM: 12, heightGuessed: false },
      ],
    };
    const ov = {
      byOsm: new Map([['w1', { heightM: 42, heightIncludesRoof: true }], ['w2', { heightM: 99, heightIncludesRoof: true }]]),
      extra: [{ outer: sq, holes: [], heightM: null }],
    };
    expect(mergeOverture(features, ov, { defaultBuildingHeightM: 8 })).toEqual({ filled: 1, added: 1 });
    expect(features.buildings.map((b) => b.heightM)).toEqual([42, 12, 8]);
    expect(features.buildings[0].heightFrom).toBe('overture');
    expect(features.buildings[2].heightGuessed).toBe(true);
  });
});

describe('coastline', () => {
  it('builds the sea on the right-hand side of the coastline', async () => {
    const { seaPolygons } = await import('../src/geo/coastline.js');
    const { signedArea } = await import('../src/geo/polygon.js');
    const r = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
    // west -> east at y=4, split into two joined fragments: land north, sea south
    const sea = seaPolygons([[[-1, 4], [5, 4]], [[5, 4], [11, 4]]], r);
    expect(sea).toHaveLength(1);
    expect(Math.abs(signedArea(sea[0].outer))).toBeCloseTo(40, 5);
    // same line drawn east -> west: sea is the north side
    const north = seaPolygons([[[11, 4], [-1, 4]]], r);
    expect(Math.abs(signedArea(north[0].outer))).toBeCloseTo(60, 5);
  });
  it('handles a bay crossing a corner and islands', async () => {
    const { seaPolygons } = await import('../src/geo/coastline.js');
    const { signedArea } = await import('../src/geo/polygon.js');
    const r = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
    // diagonal cutting off the north-east corner, heading south-east: the
    // right-hand (sea) side is everything except that corner
    const sea = seaPolygons([[[4, 11], [11, 4]]], r);
    expect(sea).toHaveLength(1);
    expect(Math.abs(signedArea(sea[0].outer))).toBeCloseTo(87.5, 5);
    // heading north-west instead: the sea is the small corner (wraps past the NE corner)
    const bay = seaPolygons([[[11, 4], [4, 11]]], r);
    expect(Math.abs(signedArea(bay[0].outer))).toBeCloseTo(12.5, 5);
    // only an island inside (CCW ring): everything else is sea
    const isl = seaPolygons([[[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]]], r);
    expect(isl).toHaveLength(1);
    expect(isl[0].holes).toHaveLength(1);
    // incomplete data (coastline stops inside): no sea rather than a wrong one
    expect(seaPolygons([[[-1, 4], [5, 4]]], r)).toEqual([]);
  });
});

describe('opening untrusted project files', async () => {
  const { sanitizeSettings, oneOf, cleanBBox, cleanLines } = await import('../src/settings-sanitize.js');
  const defaults = { shape: 'rectangle', widthMM: 150, layers: { buildings: true }, colors: { water: '#3f86c6' }, bandColors: ['#a9bf84'], frame: { label: '' } };
  const rules = { shape: oneOf({ rectangle: 1, circle: 1 }), 'frame.label': (v) => typeof v === 'string' && v.length <= 48 };
  it('drops script in colours, wrong types, unknown keys and prototype tricks', () => {
    const evil = JSON.parse(`{
      "shape": "constructor", "widthMM": "\\"><img src=x onerror=alert(1)>",
      "layers": { "buildings": "yes", "__proto__": { "polluted": true } },
      "colors": { "water": "red\\"><script>alert(1)</script>" },
      "bandColors": ["#123456", "url(javascript:alert(1))"],
      "frame": { "label": "OK LABEL" }, "extra": 1 }`);
    const s = sanitizeSettings(evil, defaults, rules);
    expect(s).toEqual({ shape: 'rectangle', widthMM: 150, layers: { buildings: true }, colors: { water: '#3f86c6' }, bandColors: ['#123456'], frame: { label: 'OK LABEL' } });
    expect({}.polluted).toBeUndefined();
  });
  it('keeps valid settings', () => {
    const s = sanitizeSettings({ shape: 'circle', widthMM: 200, colors: { water: '#AABBCC' } }, defaults, rules);
    expect(s.shape).toBe('circle');
    expect(s.widthMM).toBe(200);
    expect(s.colors.water).toBe('#AABBCC');
  });
  it('validates areas and GPX tracks', () => {
    expect(cleanBBox({ west: 1, south: 2, east: 3, north: 4 })).toEqual({ west: 1, south: 2, east: 3, north: 4 });
    expect(cleanBBox({ west: '1', south: 2, east: 3, north: 4 })).toBe(null);
    expect(cleanBBox({ west: 3, south: 2, east: 1, north: 4 })).toBe(null);
    expect(cleanLines([[[1, 2], [3, 4], ['x', 1]], 'bad'])).toEqual([[[1, 2], [3, 4]]]);
    expect(cleanLines('nope')).toBe(null);
  });
});

describe('search suggestions (Photon)', async () => {
  const { photonToPlace } = await import('../src/data/geocode.js');
  const { bestView } = await import('../src/data/bestview.js');
  it('maps a Photon city to a place that gets the city view', () => {
    const r = photonToPlace({
      geometry: { coordinates: [-71.0578, 42.3588] },
      properties: { name: 'Boston', osm_key: 'place', osm_value: 'city', type: 'city', state: 'Massachusetts', country: 'United States', extent: [-71.19, 42.39, -70.80, 42.22] },
    });
    expect(r).toMatchObject({ label: 'Boston', name: 'Boston, Massachusetts, United States', lat: 42.3588, lon: -71.0578, kind: 'city', category: 'place' });
    expect(r.bbox).toEqual([42.22, 42.39, -71.19, -70.80]); // [south, north, west, east]
    expect(bestView(r)).toMatchObject({ preset: 'city', km: 2 });
  });
  it('ranks cities and towns above same-prefix villages', async () => {
    const { rankSuggestions } = await import('../src/data/geocode.js');
    const list = [
      { label: 'Bost', kind: 'village' },
      { label: 'Bosta', kind: 'village' },
      { label: 'Boston Consulting Group', kind: 'office' },
      { label: 'Boston', kind: 'city' },
      { label: 'Old Boston', kind: 'town' },
    ];
    expect(rankSuggestions(list, 'bost').map((r) => r.label)).toEqual(['Boston', 'Bost', 'Bosta', 'Boston Consulting Group', 'Old Boston']);
    const dup = [{ label: 'Amsterdam', detail: 'North Holland, Netherlands', kind: 'city' }, { label: 'Amsterdam', detail: 'North Holland, Netherlands', kind: 'municipality' }, { label: 'Amsterdam', detail: 'New York, United States', kind: 'city' }];
    expect(rankSuggestions(dup, 'amsterd').map((r) => r.detail)).toEqual(['North Holland, Netherlands', 'New York, United States']);
  });
  it('treats a university as a landmark and skips features without coordinates', () => {
    const r = photonToPlace({ geometry: { coordinates: [-71.1, 42.35] }, properties: { name: 'Boston University', osm_key: 'amenity', osm_value: 'university', type: 'house' } });
    expect(bestView(r)).toMatchObject({ km: 'fit' });
    expect(photonToPlace({ properties: { name: 'x' } })).toBe(null);
  });
});

describe('OpenStreetMap servers busy', () => {
  it('goes round the servers again after a wait before giving up', async () => {
    const { fetchOverpass } = await import('../src/data/overpass.js');
    const calls = [];
    const real = globalThis.fetch;
    globalThis.fetch = async (url) => {
      calls.push(new URL(url).host);
      if (calls.length <= 2) return { ok: false, status: 504, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ elements: [{ type: 'node', id: 1 }] }) };
    };
    const retries = [];
    try {
      const json = await fetchOverpass('q', { endpoints: ['https://a.example/api', 'https://b.example/api'], waits: [10, 10], onRetry: (m) => retries.push(m) });
      expect(json.elements).toHaveLength(1);
      expect(calls).toEqual(['a.example', 'b.example', 'a.example']);
      expect(retries).toHaveLength(1);
      expect(retries[0]).toMatch(/trying again/);
      // all rounds failing: a clear error
      globalThis.fetch = async () => ({ ok: false, status: 504, json: async () => ({}) });
      await expect(fetchOverpass('q', { endpoints: ['https://a.example/api'], waits: [5] })).rejects.toThrow(/Could not load OpenStreetMap data/);
    } finally {
      globalThis.fetch = real;
    }
  });
});
