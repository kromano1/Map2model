// Buildings with roofs. Every variant is a closed, outward-facing solid:
//   flat        extruded footprint (holes supported)
//   skillion    single sloped plane, any footprint (holes supported)
//   gabled, saltbox, gambrel, round
//               a cross-section profile extruded along the ridge of a
//               rectangular footprint, closed by gable end walls
//   hipped      like gabled with sloped ends (also half-hipped, mansard,
//               quadruple_saltbox)
//   pyramidal, dome, onion
//               a profile revolved around the centroid of any footprint that
//               is star-shaped around it (cone uses pyramidal)
// Shapes a footprint can't take fall back: ridge roofs to pyramidal, then flat.

import { signedArea } from '../geo/polygon.js';
import { addPrism } from './solids.js';

/** Cross-sections (u across the building 0..1, h of the roof height 0..1). */
const PROFILES = {
  gabled: [[0, 0], [0.5, 1], [1, 0]],
  saltbox: [[0, 0], [0.35, 1], [1, 0]],
  gambrel: [[0, 0], [0.18, 0.62], [0.5, 1], [0.82, 0.62], [1, 0]],
  round: Array.from({ length: 11 }, (_, k) => {
    const t = (k / 10) * Math.PI;
    return [(1 - Math.cos(t)) / 2, Math.sin(t)];
  }),
};

/** Revolved profiles (r: fraction of the footprint radius, h: of roof height). */
const REVOLVED = {
  pyramidal: [[1, 0], [0, 1]],
  dome: Array.from({ length: 7 }, (_, k) => {
    const t = (k / 6) * (Math.PI / 2);
    return [Math.cos(t), Math.sin(t)];
  }),
  onion: [[1, 0], [1.12, 0.12], [1.12, 0.26], [0.95, 0.42], [0.62, 0.58], [0.32, 0.72], [0.14, 0.84], [0.05, 0.93], [0, 1]],
};

export const ROOF_SHAPES = ['flat', 'skillion', 'gabled', 'saltbox', 'gambrel', 'round', 'hipped', 'pyramidal', 'dome', 'onion'];

/**
 * @param {import('./meshbuf.js').MeshBuf} m
 * @param {{outer:number[][], holes:number[][][]}} poly  cleaned rings in mm
 * @param {number} zBottom
 * @param {number} zEave   top of the walls
 * @param {number} zTop    roof apex / ridge (== zEave for flat)
 * @param {string} shape   one of ROOF_SHAPES
 * @param {{direction?:number|null, across?:boolean}} [opt]
 *   direction: compass degrees the roof slopes down towards (skillion);
 *   across: ridge across the short side instead of along the long one
 * @returns {string|null}  roof actually built, null if skipped
 */
export function addBuilding(m, poly, zBottom, zEave, zTop, shape, opt = {}) {
  const roofH = zTop - zEave;
  if (shape !== 'flat' && roofH > 0.05) {
    if (shape === 'skillion') {
      if (addSkillion(m, poly, zBottom, zEave, zTop, opt.direction)) return 'skillion';
    } else if (!(poly.holes?.length)) {
      const ring = signedArea(poly.outer) > 0 ? poly.outer : poly.outer.slice().reverse();
      const rect = ring.length === 4 && isRectangular(ring);
      if (rect && shape === 'hipped') {
        addHipRoof(m, ring, zBottom, zEave, zTop);
        return shape;
      }
      if (rect && PROFILES[shape]) {
        addProfileRoof(m, ring, zBottom, zEave, zTop, PROFILES[shape], !!opt.across);
        return shape;
      }
      const apex = centroid(ring);
      if (apex && starShaped(ring, apex)) {
        const rev = REVOLVED[shape] ? shape : 'pyramidal';
        addRevolvedRoof(m, ring, apex, zBottom, zEave, zTop, REVOLVED[rev]);
        return rev;
      }
    }
  }
  return addPrism(m, poly.outer, poly.holes ?? [], zBottom, Math.max(zEave, zBottom + 0.05)) ? 'flat' : null;
}

/** Roof height in metres when OSM has none. */
export function defaultRoofHeightM(ringMM, mmPerM, shape = 'gabled') {
  const ring = ringMM.map(([x, y]) => [x / mmPerM, y / mmPerM]);
  const area = Math.abs(signedArea(ring));
  if (shape === 'dome' || shape === 'onion') {
    const radius = Math.sqrt(area / Math.PI);
    return shape === 'onion' ? radius * 1.8 : radius;
  }
  let short = Math.sqrt(area);
  if (ring.length === 4 && isRectangular(ring)) short = Math.min(dist(ring[0], ring[1]), dist(ring[1], ring[2]));
  if (shape === 'skillion') return Math.min(short * Math.tan(Math.PI / 12), 4); // ~15°
  if (shape === 'round') return short * 0.35;
  if (shape === 'pyramidal' && !(ring.length === 4)) return Math.sqrt(area) * 0.25;
  return short * 0.5 * Math.tan(Math.PI / 6); // ~30°
}

/** OSM roof:direction (degrees or compass letters) -> degrees, or null. */
export function parseDirection(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (Number.isFinite(n)) return ((n % 360) + 360) % 360;
  const pts = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const i = pts.indexOf(String(v).trim().toUpperCase());
  return i < 0 ? null : i * 22.5;
}

function isRectangular(r) {
  for (let k = 0; k < 4; k++) {
    const a = r[k], b = r[(k + 1) % 4], c = r[(k + 2) % 4];
    const ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1];
    const cos = (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1);
    if (Math.abs(cos) > 0.17) return false; // within ~10° of square corners
  }
  return true;
}

const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

function addWallsAndBase(m, ring, zBottom, zEave) {
  const n = ring.length;
  const B = ring.map(([x, y]) => m.v(x, y, zBottom));
  const E = ring.map(([x, y]) => m.v(x, y, zEave));
  for (let k = 0; k < n; k++) {
    const q = (k + 1) % n;
    m.t(E[k], B[k], B[q]);
    m.t(E[k], B[q], E[q]);
  }
  // footprint is convex for the shapes using this (rectangle) or star-shaped
  // around the centroid; a fan from a centre vertex is safe for both.
  return { B, E };
}

function addSkillion(m, poly, zBottom, zEave, zTop, direction) {
  // Downhill direction in model space (x east, y north). Without a tag the roof
  // slopes across the shortest side of the footprint's longest edge.
  let dx, dy;
  if (direction != null) {
    const a = (direction * Math.PI) / 180;
    dx = Math.sin(a);
    dy = Math.cos(a);
  } else {
    const r = poly.outer;
    let best = 0, bi = 0;
    for (let k = 0; k < r.length; k++) {
      const d = dist(r[k], r[(k + 1) % r.length]);
      if (d > best) { best = d; bi = k; }
    }
    const p = r[bi], q = r[(bi + 1) % r.length];
    dx = -(q[1] - p[1]) / best;
    dy = (q[0] - p[0]) / best;
  }
  let lo = Infinity, hi = -Infinity;
  for (const [x, y] of poly.outer) {
    const d = x * dx + y * dy;
    lo = Math.min(lo, d);
    hi = Math.max(hi, d);
  }
  const span = hi - lo || 1;
  return addPrism(m, poly.outer, poly.holes ?? [], zBottom, (x, y) => zTop - ((x * dx + y * dy - lo) / span) * (zTop - zEave));
}

function addHipRoof(m, ring, zBottom, zEave, zTop) {
  // rotate so that ring[0]->ring[1] is a long side
  let r = ring;
  if (dist(r[0], r[1]) < dist(r[1], r[2])) r = [r[1], r[2], r[3], r[0]];
  const { B, E } = addWallsAndBase(m, r, zBottom, zEave);
  m.t(B[0], B[2], B[1]);
  m.t(B[0], B[3], B[2]);
  let r1 = mid(r[1], r[2]);
  let r2 = mid(r[3], r[0]);
  const half = dist(r[1], r[2]) / 2;
  const len = dist(r1, r2);
  const inset = Math.min(half, len / 2 - 1e-6);
  const ux = (r2[0] - r1[0]) / len, uy = (r2[1] - r1[1]) / len;
  r1 = [r1[0] + ux * inset, r1[1] + uy * inset];
  r2 = [r2[0] - ux * inset, r2[1] - uy * inset];
  const R1 = m.v(r1[0], r1[1], zTop);
  const R2 = m.v(r2[0], r2[1], zTop);
  m.t(E[0], E[1], R1);
  m.t(E[0], R1, R2);
  m.t(E[2], E[3], R2);
  m.t(E[2], R2, R1);
  m.t(E[1], E[2], R1);
  m.t(E[3], E[0], R2);
}

/**
 * Rectangle r (CCW). The ridge runs from the r0-r3 end to the r1-r2 end; the
 * profile goes across from side r0-r1 (u=0) to side r3-r2 (u=1).
 */
function addProfileRoof(m, ring, zBottom, zEave, zTop, profile, across) {
  let r = ring;
  const longFirst = dist(r[0], r[1]) >= dist(r[1], r[2]);
  if (longFirst === across) r = [r[1], r[2], r[3], r[0]];
  const { B, E } = addWallsAndBase(m, r, zBottom, zEave);
  m.t(B[0], B[2], B[1]);
  m.t(B[0], B[3], B[2]);
  const H = zTop - zEave;
  const at = (s, u) => {
    const a = [r[0][0] + (r[1][0] - r[0][0]) * s, r[0][1] + (r[1][1] - r[0][1]) * s];
    const b = [r[3][0] + (r[2][0] - r[3][0]) * s, r[3][1] + (r[2][1] - r[3][1]) * s];
    return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
  };
  const n = profile.length;
  const S0 = [E[0]], S1 = [E[1]];
  for (let i = 1; i < n - 1; i++) {
    const [u, h] = profile[i];
    const p0 = at(0, u), p1 = at(1, u);
    S0.push(m.v(p0[0], p0[1], zEave + h * H));
    S1.push(m.v(p1[0], p1[1], zEave + h * H));
  }
  S0.push(E[3]);
  S1.push(E[2]);
  // roof strips: walking from side u=0 to u=1, (S0[i], S1[i], S1[i+1]) faces up
  for (let i = 0; i < n - 1; i++) {
    m.t(S0[i], S1[i], S1[i + 1]);
    m.t(S0[i], S1[i + 1], S0[i + 1]);
  }
  // gable ends (the profile polygon is convex, so a fan from a corner works)
  for (let i = 1; i < n - 1; i++) {
    m.t(E[0], S0[i], S0[i + 1]); // s=0 end
    m.t(E[1], S1[i + 1], S1[i]); // s=1 end
  }
}

/** Profile revolved around the apex; ring is CCW and star-shaped around it. */
function addRevolvedRoof(m, ring, apex, zBottom, zEave, zTop, profile) {
  const n = ring.length;
  const { B, E } = addWallsAndBase(m, ring, zBottom, zEave);
  const C = m.v(apex[0], apex[1], zBottom);
  for (let k = 0; k < n; k++) m.t(C, B[(k + 1) % n], B[k]); // bottom fan
  const H = zTop - zEave;
  let prev = E;
  for (let lv = 1; lv < profile.length - 1; lv++) {
    const [rad, h] = profile[lv];
    const cur = ring.map(([x, y]) => m.v(apex[0] + (x - apex[0]) * rad, apex[1] + (y - apex[1]) * rad, zEave + h * H));
    for (let k = 0; k < n; k++) {
      const q = (k + 1) % n;
      m.t(prev[k], prev[q], cur[q]);
      m.t(prev[k], cur[q], cur[k]);
    }
    prev = cur;
  }
  const A = m.v(apex[0], apex[1], zTop);
  for (let k = 0; k < n; k++) m.t(prev[k], prev[(k + 1) % n], A);
}

function centroid(ring) {
  let a = 0, cx = 0, cy = 0;
  for (let k = 0; k < ring.length; k++) {
    const p = ring[k], q = ring[(k + 1) % ring.length];
    const c = p[0] * q[1] - q[0] * p[1];
    a += c;
    cx += (p[0] + q[0]) * c;
    cy += (p[1] + q[1]) * c;
  }
  if (Math.abs(a) < 1e-12) return null;
  return [cx / (3 * a), cy / (3 * a)];
}

/** Every edge sees the point on its left (ring is CCW): fan is valid. */
function starShaped(ring, c) {
  for (let k = 0; k < ring.length; k++) {
    const a = ring[k], b = ring[(k + 1) % ring.length];
    const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (cross <= 1e-9) return false;
  }
  return true;
}
