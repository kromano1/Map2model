// OpenStreetMap features via the public Overpass API.
// Please respect https://wiki.openstreetmap.org/wiki/Overpass_API#Public_Overpass_API_instances
// (one query per generation, modest areas).

import { parseDirection } from '../mesh/building.js';
import { assembleRings, pointInRing } from '../geo/polygon.js';

export const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

const GREEN_LANDUSE = 'forest|grass|meadow|village_green|recreation_ground|cemetery|orchard|vineyard|allotments';
const GREEN_LEISURE = 'park|garden|pitch|golf_course|nature_reserve|playground';
const GREEN_NATURAL = 'wood|scrub|grassland|heath';
const RAIL = 'rail|light_rail|tram|subway|narrow_gauge|monorail|funicular';

/** Road width in metres per highway class (before scaling). */
export const ROAD_WIDTH_M = {
  motorway: 22, trunk: 18, primary: 15, secondary: 13, tertiary: 11,
  unclassified: 8, residential: 8, living_street: 6, service: 5, road: 7,
  pedestrian: 6, track: 4, busway: 7,
  motorway_link: 9, trunk_link: 8, primary_link: 8, secondary_link: 7, tertiary_link: 7,
  cycleway: 3, footway: 2.5, path: 2, steps: 2, bridleway: 2.5,
};
export const PATH_CLASSES = new Set(['cycleway', 'footway', 'path', 'steps', 'bridleway', 'track']);
const WATERWAY_WIDTH_M = { river: 20, canal: 12, stream: 3, ditch: 1.5, drain: 1.5 };

/**
 * @param {{west:number,south:number,east:number,north:number}} bbox
 * @param {{buildings?:boolean,roads?:boolean,paths?:boolean,rail?:boolean,water?:boolean,green?:boolean,sand?:boolean}} layers
 */
export function buildQuery(bbox, layers) {
  const b = `(${bbox.south},${bbox.west},${bbox.north},${bbox.east})`;
  const q = [];
  if (layers.buildings) {
    q.push(
      `way["building"]${b};`,
      `relation["building"]["type"="multipolygon"]${b};`,
      `way["building:part"]${b};`,
      `relation["building:part"]["type"="multipolygon"]${b};`,
    );
  }
  if (layers.roads || layers.paths) q.push(`way["highway"]${b};`);
  if (layers.rail) q.push(`way["railway"~"^(${RAIL})$"]${b};`);
  if (layers.water) {
    q.push(
      `way["natural"="water"]${b};`,
      `relation["natural"="water"]${b};`,
      `way["landuse"~"^(reservoir|basin)$"]${b};`,
      `way["waterway"="riverbank"]${b};`,
      `relation["waterway"="riverbank"]${b};`,
      `way["waterway"~"^(river|canal|stream)$"]${b};`,
      `way["natural"="coastline"]${b};`,
      `way["man_made"~"^(pier|breakwater|groyne)$"]${b};`,
      `relation["man_made"="pier"]${b};`,
    );
  }
  if (layers.trees) {
    q.push(`node["natural"="tree"]${b};`, `way["natural"="tree_row"]${b};`);
    if (!layers.green) q.push(`way["natural"="wood"]${b};`, `way["landuse"="forest"]${b};`, `relation["type"="multipolygon"]["natural"="wood"]${b};`, `relation["type"="multipolygon"]["landuse"="forest"]${b};`);
  }
  if (layers.green) {
    q.push(
      `way["landuse"~"^(${GREEN_LANDUSE})$"]${b};`,
      `way["leisure"~"^(${GREEN_LEISURE})$"]${b};`,
      `way["natural"~"^(${GREEN_NATURAL})$"]${b};`,
      `relation["type"="multipolygon"]["landuse"~"^(${GREEN_LANDUSE})$"]${b};`,
      `relation["type"="multipolygon"]["leisure"~"^(${GREEN_LEISURE})$"]${b};`,
      `relation["type"="multipolygon"]["natural"~"^(${GREEN_NATURAL})$"]${b};`,
    );
  }
  if (layers.sand) {
    q.push(`way["natural"~"^(beach|sand)$"]${b};`, `relation["type"="multipolygon"]["natural"~"^(beach|sand)$"]${b};`);
  }
  if (!q.length) return null;
  return `[out:json][timeout:90];\n(\n  ${q.join('\n  ')}\n);\nout geom;`;
}

/** POST the query, trying each public endpoint in turn. */
let lastGood = 0; // the server that answered last time is asked first next time

/**
 * POST the query to the public Overpass servers. They are often busy, so when
 * every server fails we wait and go round again (RETRY_WAITS), instead of
 * giving up on the first spike.
 * @param {(msg: string) => void} [opt.onRetry]  told before each wait
 */
export async function fetchOverpass(query, { signal, endpoints = OVERPASS_ENDPOINTS, onRetry, waits = RETRY_WAITS } = {}) {
  let lastErr;
  const order = endpoints.map((_, i) => (i + lastGood) % endpoints.length);
  for (let round = 0; round <= waits.length; round++) {
    if (round > 0) {
      const secs = Math.round(waits[round - 1] / 1000);
      onRetry?.(`OpenStreetMap servers are busy, trying again in ${secs} s (attempt ${round + 1} of ${waits.length + 1})`);
      await sleep(waits[round - 1], signal);
    }
    for (const i of order) {
      const url = endpoints[i];
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'data=' + encodeURIComponent(query),
          signal,
        });
        if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
        const json = await res.json(); // an HTML error page lands in the catch
        if (typeof json.remark === 'string' && /runtime error|timed out/i.test(json.remark)) {
          throw new Error(`${new URL(url).host}: ${json.remark}`);
        }
        lastGood = i;
        return json;
      } catch (err) {
        if (signal?.aborted) throw err;
        lastErr = err;
      }
    }
  }
  throw new Error(`Could not load OpenStreetMap data (${lastErr?.message ?? 'no endpoint'}). Try a smaller area or try again in a minute.`);
}

const RETRY_WAITS = [4000, 10000];

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Cancelled', 'AbortError'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('Cancelled', 'AbortError')); }, { once: true });
  });
}

function num(v) {
  if (v == null) return null;
  const m = String(v).match(/-?\d+(\.\d+)?/);
  if (!m) return null;
  let n = parseFloat(m[0]);
  if (/ft|'/.test(String(v))) n *= 0.3048;
  return Number.isFinite(n) ? n : null;
}

const geomToPts = (g) => (Array.isArray(g) ? g.filter(Boolean).map((p) => [p.lon, p.lat]) : []);

function relationPolygons(rel) {
  const outerFr = [];
  const innerFr = [];
  for (const m of rel.members ?? []) {
    if (m.type !== 'way' || !m.geometry) continue;
    (m.role === 'inner' ? innerFr : outerFr).push(geomToPts(m.geometry));
  }
  const outers = assembleRings(outerFr);
  const inners = assembleRings(innerFr);
  return outers.map((outer) => ({
    outer,
    holes: inners.filter((h) => pointInRing(h[0], outer)),
  }));
}

function wayPolygon(way) {
  const pts = geomToPts(way.geometry);
  if (pts.length < 4) return null;
  const closed = pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1];
  if (!closed) return null;
  return { outer: pts.slice(0, -1), holes: [] };
}

function buildingHeight(tags, defaultHeightM) {
  const h = num(tags.height);
  if (h != null && h > 0) return Math.min(h, 800);
  const lv = num(tags['building:levels']);
  if (lv != null && lv > 0) return Math.min(lv * 3 + 1, 800);
  return defaultHeightM;
}

function buildingMinHeight(tags) {
  const h = num(tags.min_height);
  if (h != null && h > 0) return h;
  const lv = num(tags['building:min_level']);
  return lv != null && lv > 0 ? lv * 3 : 0;
}

// OSM roof:shape -> the roof builder's shapes (see mesh/building.js).
const ROOF_MAP = {
  flat: 'flat',
  skillion: 'skillion', lean_to: 'skillion', 'lean-to': 'skillion', shed: 'skillion',
  gabled: 'gabled', saltbox: 'saltbox', gambrel: 'gambrel', round: 'round', arched: 'round', barrel: 'round',
  hipped: 'hipped', 'half-hipped': 'hipped', half_hipped: 'hipped', mansard: 'hipped', quadruple_saltbox: 'hipped', side_hipped: 'hipped',
  pyramidal: 'pyramidal', cone: 'pyramidal', conical: 'pyramidal', crosspitched: 'pyramidal', many: 'pyramidal',
  dome: 'dome', onion: 'onion',
};

/** Roof shape, height (metres, or null when unknown), direction and orientation. */
export function roofInfo(t) {
  const raw = (t['roof:shape'] ?? '').toLowerCase().trim();
  const shape = ROOF_MAP[raw] ?? 'flat';
  const h = num(t['roof:height']);
  const lv = num(t['roof:levels']);
  const heightM = h != null && h > 0 ? h : lv != null && lv > 0 ? lv * 3 : null;
  const direction = parseDirection(t['roof:direction']);
  const across = (t['roof:orientation'] ?? '').toLowerCase() === 'across';
  return { shape, heightM, direction, across };
}

const isUnderground = (t) =>
  t.tunnel === 'yes' || t.tunnel === 'building_passage' || t.covered === 'yes' || (num(t.layer) ?? 0) < 0;

const samePt = (a, b) => a && b && a.lon === b.lon && a.lat === b.lat;

/**
 * Turn Overpass JSON into plain feature lists (coordinates in [lon, lat]).
 */
export function parseOverpass(json, { defaultBuildingHeightM = 10 } = {}) {
  const out = {
    buildings: [], buildingParts: [], roads: [], rail: [], water: [], waterways: [], green: [], sand: [],
    coastline: [], piers: [], pierAreas: [], trees: [], treeRows: [], woods: [],
  };
  for (const el of json?.elements ?? []) {
    const t = el.tags ?? {};
    const polys = () => (el.type === 'relation' ? relationPolygons(el) : [wayPolygon(el)].filter(Boolean));

    if (el.type === 'node') {
      if (t.natural === 'tree' && el.lon != null) {
        out.trees.push({ pt: [el.lon, el.lat], heightM: num(t.height), crownM: num(t.diameter_crown) });
      }
      continue;
    }
    if (el.type === 'way' && t.natural === 'coastline') {
      out.coastline.push(geomToPts(el.geometry));
      continue;
    }
    if (el.type === 'way' && t.natural === 'tree_row') {
      out.treeRows.push({ line: geomToPts(el.geometry), heightM: num(t.height) });
      continue;
    }
    if (/^(pier|breakwater|groyne)$/.test(t.man_made ?? '')) {
      const closed = el.type === 'way' && el.geometry?.length > 3 && samePt(el.geometry[0], el.geometry[el.geometry.length - 1]);
      if (el.type === 'relation' || (closed && t.area !== 'no')) out.pierAreas.push(...polys());
      else if (el.type === 'way') {
        const w = num(t.width);
        out.piers.push({ line: geomToPts(el.geometry), widthM: w != null && w > 0 && w < 80 ? w : t.man_made === 'pier' ? 5 : 4 });
      }
      continue;
    }

    const isPart = t['building:part'] && t['building:part'] !== 'no';
    if ((t.building && t.building !== 'no') || isPart) {
      const heightM = buildingHeight(t, defaultBuildingHeightM);
      const minHeightM = buildingMinHeight(t);
      const roof = roofInfo(t);
      const target = isPart && !t.building ? out.buildingParts : out.buildings;
      const heightIncludesRoof = (num(t.height) ?? 0) > 0;
      const heightGuessed = !heightIncludesRoof && !((num(t['building:levels']) ?? 0) > 0);
      for (const p of polys()) target.push({ ...p, heightM, minHeightM, roof, heightIncludesRoof, heightGuessed, id: el.id, osmKey: (el.type === 'relation' ? 'r' : 'w') + el.id });
      continue;
    }
    if (el.type === 'way' && t.highway && ROAD_WIDTH_M[t.highway] != null) {
      if (isUnderground(t) || t.area === 'yes') continue;
      const w = num(t.width);
      out.roads.push({
        line: geomToPts(el.geometry),
        kind: t.highway,
        widthM: w != null && w > 0 && w < 60 ? w : ROAD_WIDTH_M[t.highway],
        bridge: !!t.bridge && t.bridge !== 'no',
      });
      continue;
    }
    if (el.type === 'way' && t.railway) {
      if (isUnderground(t)) continue;
      out.rail.push({ line: geomToPts(el.geometry), widthM: 4, bridge: t.bridge === 'yes' || t.bridge === 'viaduct' });
      continue;
    }
    if (/^(beach|sand)$/.test(t.natural ?? '')) {
      out.sand.push(...polys());
      continue;
    }
    if (t.natural === 'water' || t.landuse === 'reservoir' || t.landuse === 'basin' || t.waterway === 'riverbank') {
      out.water.push(...polys());
      continue;
    }
    if (el.type === 'way' && t.waterway && WATERWAY_WIDTH_M[t.waterway] != null) {
      if (isUnderground(t)) continue;
      const w = num(t.width);
      out.waterways.push({ line: geomToPts(el.geometry), widthM: w != null && w > 0 ? w : WATERWAY_WIDTH_M[t.waterway] });
      continue;
    }
    if (
      new RegExp(`^(${GREEN_LANDUSE})$`).test(t.landuse ?? '') ||
      new RegExp(`^(${GREEN_LEISURE})$`).test(t.leisure ?? '') ||
      new RegExp(`^(${GREEN_NATURAL})$`).test(t.natural ?? '')
    ) {
      const ps = polys();
      out.green.push(...ps);
      if (t.natural === 'wood' || t.landuse === 'forest') out.woods.push(...ps);
    }
  }
  return out;
}
