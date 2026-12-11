// Elevation from free, public "Terrarium"-encoded terrain tiles.
//   height_m = R * 256 + G + B / 256 - 32768

export const ELEVATION_SOURCES = {
  auto: {
    label: 'Auto (sharpest available)',
    url: (z, x, y) => `https://tiles.mapterhorn.com/${z}/${x}/${y}.webp`,
    tileSize: 512,
    maxZoom: 18,
    fallback: 'aws',
    attribution: 'Elevation: © Mapterhorn (national LiDAR/DEMs where available, Copernicus GLO-30 elsewhere); fallback Terrain Tiles on AWS',
  },
  aws: {
    label: 'Terrain Tiles on AWS (Mapzen/Tilezen)',
    url: (z, x, y) => `https://elevation-tiles-prod.s3.amazonaws.com/terrarium/${z}/${x}/${y}.png`,
    tileSize: 256,
    maxZoom: 15,
    attribution: 'Elevation: Terrain Tiles (Mapzen/Tilezen) on AWS — SRTM, GMTED, ETOPO1, NED, and others',
  },
  mapterhorn: {
    label: 'Mapterhorn, global 30 m only',
    url: (z, x, y) => `https://tiles.mapterhorn.com/${z}/${x}/${y}.webp`,
    tileSize: 512,
    maxZoom: 12,
    attribution: 'Elevation: © Mapterhorn',
  },
};

const MAX_TILES = 64;
const EARTH_CIRCUMFERENCE = 40075016.686;

export function decodeTerrarium(r, g, b) {
  return r * 256 + g + b / 256 - 32768;
}

function lonToTileX(lon, z) {
  return ((lon + 180) / 360) * 2 ** z;
}
function latToTileY(lat, z) {
  const s = Math.sin((Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180);
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 2 ** z;
}

function tileRange(bbox, z) {
  const n = 2 ** z;
  const clampT = (v) => Math.max(0, Math.min(n - 1, Math.floor(v)));
  return {
    x0: clampT(lonToTileX(bbox.west, z)),
    x1: clampT(lonToTileX(bbox.east, z)),
    y0: clampT(latToTileY(bbox.north, z)),
    y1: clampT(latToTileY(bbox.south, z)),
  };
}

const tileCount = (r) => (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1);

/** Pick a zoom whose pixel size roughly matches the wanted sample spacing. */
export function chooseZoom(bbox, sampleSpacingM, source) {
  const lat = (bbox.south + bbox.north) / 2;
  const mpp = Math.max(0.25, sampleSpacingM / 2);
  let z = Math.ceil(Math.log2((EARTH_CIRCUMFERENCE * Math.cos((lat * Math.PI) / 180)) / (source.tileSize * mpp)));
  z = Math.max(0, Math.min(source.maxZoom, z));
  while (z > 0 && tileCount(tileRange(bbox, z)) > MAX_TILES) z--;
  return z;
}

async function loadTilePixels(url, signal) {
  const res = await fetch(url, { signal, mode: 'cors' });
  if (!res.ok) throw new Error(`tile ${res.status}`);
  const blob = await res.blob();
  const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const canvas = typeof OffscreenCanvas !== 'undefined'
    ? new OffscreenCanvas(bmp.width, bmp.height)
    : Object.assign(document.createElement('canvas'), { width: bmp.width, height: bmp.height });
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  const size = bmp.width; // read before close(): a closed bitmap reports width 0
  const { data } = ctx.getImageData(0, 0, size, bmp.height);
  bmp.close?.();
  const heights = new Float32Array(size * size);
  for (let i = 0; i < heights.length; i++) heights[i] = decodeTerrarium(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
  return { size, heights };
}

/**
 * Bilinear sample of a set of decoded tiles.
 * @param {Map<string,{size:number,heights:Float32Array}>} tiles keyed "x/y"
 */
export function sampleTiles(tiles, z, tileSize, lon, lat, strict = false) {
  const gx = lonToTileX(lon, z) * tileSize - 0.5;
  const gy = latToTileY(lat, z) * tileSize - 0.5;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);
  const fx = gx - ix;
  const fy = gy - iy;
  const px = (x, y) => {
    const tx = Math.floor(x / tileSize);
    const ty = Math.floor(y / tileSize);
    const t = tiles.get(`${tx}/${ty}`);
    if (!t) return NaN;
    const lx = Math.min(t.size - 1, Math.max(0, x - tx * tileSize));
    const ly = Math.min(t.size - 1, Math.max(0, y - ty * tileSize));
    return t.heights[ly * t.size + lx];
  };
  const v00 = px(ix, iy);
  const v10 = px(ix + 1, iy);
  const v01 = px(ix, iy + 1);
  const v11 = px(ix + 1, iy + 1);
  const vals = [v00, v10, v01, v11];
  if (vals.some(Number.isNaN)) {
    if (strict) return NaN;
    const ok = vals.filter((v) => !Number.isNaN(v));
    return ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : NaN;
  }
  return (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
}

/** Ground size of one tile pixel in metres at a latitude. */
export function pixelSizeM(z, tileSize, lat) {
  return (EARTH_CIRCUMFERENCE * Math.cos((lat * Math.PI) / 180)) / (tileSize * 2 ** z);
}

/**
 * Sample from a pyramid of partially available zoom levels: use the finest
 * level that has all four neighbouring pixels, then fall back to coarser ones.
 * @param {Array<{z:number,tiles:Map}>} levels finest first
 */
export function sampleLevels(levels, tileSize, lon, lat) {
  let partial = NaN;
  for (let k = 0; k < levels.length; k++) {
    const { z, tiles } = levels[k];
    const v = sampleTiles(tiles, z, tileSize, lon, lat, true);
    if (!Number.isNaN(v)) return { v, k };
    if (Number.isNaN(partial)) partial = sampleTiles(tiles, z, tileSize, lon, lat);
  }
  return { v: partial, k: levels.length - 1 };
}

/**
 * Elevation in metres at every node of a (cols+1) x (rows+1) grid spanning the
 * bbox; row 0 is the south edge, column 0 the west edge.
 *
 * Tiles missing at the chosen zoom (high-resolution data only exists in some
 * countries) are replaced by their parent tiles, one zoom level at a time, so
 * every part of the area gets the sharpest data available for it. When the
 * data is finer than the grid, each node averages several samples across its
 * cell instead of picking one pixel, which keeps 1 m data from looking noisy.
 */
export async function fetchElevationGrid(bbox, cols, rows, { sourceId = 'auto', signal, onProgress } = {}) {
  const source = ELEVATION_SOURCES[sourceId] ?? ELEVATION_SOURCES.auto;
  try {
    return await fetchFromSource(source, bbox, cols, rows, signal, onProgress);
  } catch (e) {
    if (signal?.aborted || !source.fallback) throw e;
    console.warn(`Elevation source failed (${e.message}); falling back to ${source.fallback}`);
    return fetchFromSource(ELEVATION_SOURCES[source.fallback], bbox, cols, rows, signal, onProgress);
  }
}

async function fetchFromSource(source, bbox, cols, rows, signal, onProgress) {
  const midLat = (bbox.south + bbox.north) / 2;
  const spacingM = ((bbox.east - bbox.west) * 111320 * Math.cos((midLat * Math.PI) / 180)) / cols;
  const zTop = chooseZoom(bbox, spacingM, source);

  // Finest level first; each level only fetches the parents of tiles that were missing below it.
  const levels = [];
  let r = tileRange(bbox, zTop);
  let wanted = [];
  for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) wanted.push([x, y]);
  const total = wanted.length;
  let done = 0;
  let anyLoaded = false;
  for (let z = zTop; z >= 0 && wanted.length; z--) {
    const tiles = new Map();
    const missing = new Map();
    await runPool(wanted, 6, async ([x, y]) => {
      try {
        tiles.set(`${x}/${y}`, await loadTilePixels(source.url(z, x, y), signal));
        anyLoaded = true;
      } catch (e) {
        if (signal?.aborted) throw e;
        if (!/tile 404/.test(e?.message)) console.warn(`Elevation tile ${z}/${x}/${y} failed:`, e?.message ?? e);
        missing.set(`${x >> 1}/${y >> 1}`, [x >> 1, y >> 1]);
      }
      if (z === zTop) onProgress?.(++done / total);
    });
    if (tiles.size) levels.push({ z, tiles });
    wanted = [...missing.values()];
    if (zTop - z >= 8) break;
  }
  if (!anyLoaded) throw new Error('Could not load elevation tiles. Check your connection or switch the elevation source.');

  // Supersample when pixels are clearly smaller than the grid spacing.
  const finestPx = pixelSizeM(levels[0].z, source.tileSize, midLat);
  const ss = Math.max(1, Math.min(4, Math.round(spacingM / finestPx)));
  const dLon = (bbox.east - bbox.west) / cols;
  const dLat = (bbox.north - bbox.south) / rows;
  const grid = new Float32Array((cols + 1) * (rows + 1));
  const usedLevel = new Uint32Array(levels.length);
  for (let j = 0; j <= rows; j++) {
    const lat = bbox.south + j * dLat;
    for (let i = 0; i <= cols; i++) {
      const lon = bbox.west + i * dLon;
      let sum = 0;
      let n = 0;
      let k0 = levels.length - 1;
      for (let a = 0; a < ss; a++) {
        for (let b = 0; b < ss; b++) {
          const ox = ss === 1 ? 0 : ((a + 0.5) / ss - 0.5) * dLon;
          const oy = ss === 1 ? 0 : ((b + 0.5) / ss - 0.5) * dLat;
          const { v, k } = sampleLevels(levels, source.tileSize, lon + ox, lat + oy);
          if (!Number.isNaN(v)) { sum += v; n++; k0 = Math.min(k0, k); }
        }
      }
      grid[j * (cols + 1) + i] = n ? sum / n : 0;
      usedLevel[k0]++;
    }
  }
  // The level most of the area came from tells the user what resolution they got.
  let best = 0;
  for (let k = 1; k < levels.length; k++) if (usedLevel[k] > usedLevel[best]) best = k;
  const nodes = (cols + 1) * (rows + 1);
  return {
    grid,
    zoom: levels[best].z,
    source,
    resolutionM: pixelSizeM(levels[best].z, source.tileSize, midLat),
    finestM: finestPx,
    finestShare: usedLevel[0] / nodes,
    gridSpacingM: spacingM,
  };
}

async function runPool(items, concurrency, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  });
  await Promise.all(workers);
}
