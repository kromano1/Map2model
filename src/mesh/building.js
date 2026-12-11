// Buildings with roofs. Every variant is a closed, outward-facing solid:
//   flat       – extruded footprint (holes supported)
//   gabled     – ridge along the long axis of a rectangular footprint
//   hipped     – like gabled with sloped ends
//   pyramidal  – apex above the centroid (any footprint that is star-shaped
//                around it); also used for dome/onion/cone roofs
// Anything that cannot take the requested roof falls back to flat.

import { signedArea } from '../geo/polygon.js';
import { addPrism } from './solids.js';

/**
 * @param {import('./meshbuf.js').MeshBuf} m
 * @param {{outer:number[][], holes:number[][][]}} poly  cleaned rings in mm
 * @param {number} zBottom
 * @param {number} zEave   top of the walls
 * @param {number} zTop    roof apex / ridge (== zEave for flat)
 * @param {'flat'|'gabled'|'hipped'|'pyramidal'} shape
 * @returns {'flat'|'gabled'|'hipped'|'pyramidal'|null}  roof actually built, null if skipped
 */
export function addBuilding(m, poly, zBottom, zEave, zTop, shape) {
  const roofH = zTop - zEave;
  if (shape !== 'flat' && roofH > 0.05 && !(poly.holes?.length)) {
    const ring = signedArea(poly.outer) > 0 ? poly.outer : poly.outer.slice().reverse();
    if ((shape === 'gabled' || shape === 'hipped') && ring.length === 4 && isRectangular(ring)) {
      addRidgeRoof(m, ring, zBottom, zEave, zTop, shape === 'hipped');
      return shape;
    }
    if (shape !== 'flat') {
      const apex = centroid(ring);
      if (apex && starShaped(ring, apex)) {
        addPyramid(m, ring, apex, zBottom, zEave, zTop);
        return 'pyramidal';
      }
    }
  }
  return addPrism(m, poly.outer, poly.holes ?? [], zBottom, Math.max(zEave, zBottom + 0.05)) ? 'flat' : null;
}

/** Roof height in metres when OSM has none: about a 30° pitch over the short side. */
export function defaultRoofHeightM(ringMM, mmPerM) {
  const ring = ringMM.map(([x, y]) => [x / mmPerM, y / mmPerM]);
  if (ring.length === 4 && isRectangular(ring)) {
    const a = dist(ring[0], ring[1]);
    const b = dist(ring[1], ring[2]);
    return Math.min(a, b) * 0.5 * Math.tan(Math.PI / 6);
  }
  return Math.sqrt(Math.abs(signedArea(ring))) * 0.25;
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

function addRidgeRoof(m, ring, zBottom, zEave, zTop, hipped) {
  // rotate so that ring[0]->ring[1] is a long side
  let r = ring;
  if (dist(r[0], r[1]) < dist(r[1], r[2])) r = [r[1], r[2], r[3], r[0]];
  const { B, E } = addWallsAndBase(m, r, zBottom, zEave);
  // bottom (rectangle, CCW from above -> reversed)
  m.t(B[0], B[2], B[1]);
  m.t(B[0], B[3], B[2]);

  let r1 = mid(r[1], r[2]);
  let r2 = mid(r[3], r[0]);
  if (hipped) {
    const half = dist(r[1], r[2]) / 2;
    const len = dist(r1, r2);
    const inset = Math.min(half, len / 2 - 1e-6);
    const ux = (r2[0] - r1[0]) / len, uy = (r2[1] - r1[1]) / len;
    r1 = [r1[0] + ux * inset, r1[1] + uy * inset];
    r2 = [r2[0] - ux * inset, r2[1] - uy * inset];
  }
  const R1 = m.v(r1[0], r1[1], zTop);
  const R2 = m.v(r2[0], r2[1], zTop);
  m.t(E[0], E[1], R1);
  m.t(E[0], R1, R2);
  m.t(E[2], E[3], R2);
  m.t(E[2], R2, R1);
  m.t(E[1], E[2], R1);
  m.t(E[3], E[0], R2);
}

function addPyramid(m, ring, apex, zBottom, zEave, zTop) {
  const n = ring.length;
  const { B, E } = addWallsAndBase(m, ring, zBottom, zEave);
  const C = m.v(apex[0], apex[1], zBottom);
  const A = m.v(apex[0], apex[1], zTop);
  for (let k = 0; k < n; k++) {
    const q = (k + 1) % n;
    m.t(C, B[q], B[k]); // bottom fan
    m.t(E[k], E[q], A); // roof fan
  }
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
