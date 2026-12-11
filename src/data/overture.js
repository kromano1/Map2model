// Building heights and footprints from Overture Maps (free, open data).
//
// Overture merges OpenStreetMap with other open building datasets (Esri
// Community Maps, Microsoft and Google ML footprints) and publishes them as a
// PMTiles archive that browsers can read with HTTP range requests. We use it
// for two things:
//   1. heights for OSM buildings that have no height or levels tag, matched
//      exactly through Overture's record of the source OSM way/relation;
//   2. buildings that OSM doesn't have at all.

import { PMTiles } from 'pmtiles';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { clipPolygons } from '../geo/outline.js';

const CATALOG = 'https://stac.overturemaps.org/catalog.json';
const FALLBACK_RELEASE = '2026-11-18.0';
const tilesUrl = (release) => `https://overturemaps-extras-us-west-2.s3.us-west-2.amazonaws.com/tiles/${release}/buildings.pmtiles`;
const ZOOM = 14;
export const MAX_OVERTURE_TILES = 64;

export const OVERTURE_ATTRIBUTION = 'Buildings: © Overture Maps Foundation (ODbL / CDLA-Permissive-2.0; includes Esri Community Maps CC BY 4.0, Microsoft and Google open buildings)';

let releasePromise = null;
async function latestRelease(signal) {
  releasePromise ??= fetch(CATALOG, { signal })
    .then((r) => (r.ok ? r.json() : null))
    .then((c) => (typeof c?.latest === 'string' && /^\d{4}-\d{2}-\d{2}\.\d+$/.test(c.latest) ? c.latest : FALLBACK_RELEASE))
    .catch(() => FALLBACK_RELEASE);
  return releasePromise;
}

function tileRange(bbox, z) {
  const n = 2 ** z;
  const tx = (lon) => Math.floor(((lon + 180) / 360) * n);
  const ty = (lat) => Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n);
  return { x0: tx(bbox.west), x1: tx(bbox.east), y0: ty(bbox.north), y1: ty(bbox.south) };
}

export function overtureTileCount(bbox) {
  const r = tileRange(bbox, ZOOM);
  return (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1);
}

function tileBounds(x, y, z) {
  const n = 2 ** z;
  const lon = (v) => (v / n) * 360 - 180;
  const lat = (v) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * v) / n))) * 180) / Math.PI;
  return { west: lon(x), east: lon(x + 1), north: lat(y), south: lat(y + 1) };
}

/** "w123@4" / "r55@1" from Overture's sources JSON, for OSM-derived features. */
export function osmKeyFromSources(sources) {
  if (!sources) return null;
  let list = sources;
  if (typeof sources === 'string') {
    try { list = JSON.parse(sources); } catch { return null; }
  }
  for (const s of list ?? []) {
    if (s?.dataset === 'OpenStreetMap' && typeof s.record_id === 'string') {
      const m = /^([wr])(\d+)/.exec(s.record_id);
      if (m) return m[1] + m[2];
    }
  }
  return null;
}

const num = (v) => (v == null || v === '' || !Number.isFinite(+v) ? null : +v);

/** Overture properties -> the fields the model builder uses. */
export function overtureAttributes(p) {
  const h = num(p.height);
  const floors = num(p.num_floors);
  return {
    heightM: h != null && h > 0 ? h : floors != null && floors > 0 ? floors * 3.2 : null,
    heightIncludesRoof: h != null && h > 0,
    minHeightM: num(p.min_height),
    roofShape: p.roof_shape ?? null,
    roofHeightM: num(p.roof_height),
    roofDirection: num(p.roof_direction),
    heightSource: p['@height_source'] ?? null,
  };
}

/**
 * @returns {Promise<{byOsm: Map<string, object>, extra: object[], tiles: number}>}
 *   byOsm: attributes keyed by OSM key ("w123"); extra: non-OSM buildings as
 *   {outer, holes, heightM, ...} in lon/lat, clipped to their tile.
 */
export async function fetchOvertureBuildings(bbox, { signal, onProgress } = {}) {
  const release = await latestRelease(signal);
  const pm = new PMTiles(tilesUrl(release));
  const r = tileRange(bbox, ZOOM);
  const jobs = [];
  for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) jobs.push([x, y]);
  if (jobs.length > MAX_OVERTURE_TILES) throw new Error('area too large for Overture buildings');

  const byOsm = new Map();
  const extra = [];
  let done = 0;
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const [x, y] = jobs[next++];
      const t = await pm.getZxy(ZOOM, x, y, signal);
      if (t?.data) decodeTile(new Uint8Array(t.data), x, y, bbox, byOsm, extra);
      onProgress?.(++done / jobs.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, jobs.length) }, worker));
  return { byOsm, extra, tiles: jobs.length, release };
}

function decodeTile(bytes, x, y, bbox, byOsm, extra) {
  const vt = new VectorTile(new PbfReader(bytes));
  const layer = vt.layers.building;
  if (!layer) return;
  const tb = tileBounds(x, y, ZOOM);
  // tile ∩ model area, as a lon/lat ring: pieces of buildings that cross tile
  // edges are cut here so neighbouring tiles' copies don't overlap.
  const cut = {
    west: Math.max(tb.west, bbox.west), east: Math.min(tb.east, bbox.east),
    south: Math.max(tb.south, bbox.south), north: Math.min(tb.north, bbox.north),
  };
  if (cut.west >= cut.east || cut.south >= cut.north) return;
  const cutRing = [[cut.west, cut.south], [cut.east, cut.south], [cut.east, cut.north], [cut.west, cut.north]];

  for (let i = 0; i < layer.length; i++) {
    const f = layer.feature(i);
    const p = f.properties;
    if (p.is_underground === true || p.is_underground === 'true') continue;
    const attrs = overtureAttributes(p);
    const key = osmKeyFromSources(p.sources);
    if (key) {
      if (attrs.heightM != null && !byOsm.has(key)) byOsm.set(key, attrs);
      continue;
    }
    if (p.has_parts === true || p.has_parts === 'true') continue;
    const gj = f.toGeoJSON(x, y, ZOOM).geometry;
    const polys = gj.type === 'Polygon' ? [gj.coordinates] : gj.type === 'MultiPolygon' ? gj.coordinates : [];
    for (const rings of polys) {
      const outer = rings[0].slice(0, -1);
      const holes = rings.slice(1).map((h) => h.slice(0, -1));
      for (const c of clipPolygons([{ outer, holes }], cutRing)) {
        extra.push({ outer: c.outer, holes: c.holes, ...attrs, id: p.id, source: 'overture' });
      }
    }
  }
}

/**
 * Fill missing OSM heights and add non-OSM buildings. Mutates features.
 * @returns {{filled:number, added:number}}
 */
export function mergeOverture(features, ov, { addMissing = true, defaultBuildingHeightM = 10 } = {}) {
  let filled = 0;
  for (const b of features.buildings) {
    if (!b.heightGuessed || !b.osmKey) continue;
    const a = ov.byOsm.get(b.osmKey);
    if (!a?.heightM) continue;
    b.heightM = a.heightM;
    b.heightIncludesRoof = a.heightIncludesRoof;
    b.heightGuessed = false;
    b.heightFrom = 'overture';
    filled++;
  }
  let added = 0;
  if (addMissing) {
    for (const e of ov.extra) {
      const guessed = e.heightM == null;
      features.buildings.push({
        outer: e.outer,
        holes: e.holes,
        heightM: e.heightM ?? defaultBuildingHeightM,
        minHeightM: null,
        roof: { shape: 'flat', heightM: null },
        heightIncludesRoof: e.heightIncludesRoof,
        heightGuessed: guessed,
        heightFrom: guessed ? null : 'overture',
        id: e.id,
        source: 'overture',
      });
      added++;
    }
  }
  return { filled, added };
}
