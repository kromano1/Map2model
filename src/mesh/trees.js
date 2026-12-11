// Trees: a small closed solid per tree (a rounded crown on a short, thick
// trunk, printable down to about 1 mm), plus helpers to place them in forests
// and along tree rows.

import { pointInRing } from '../geo/polygon.js';

// Profile (r: fraction of the crown radius, h: fraction of the tree height),
// bottom to top; revolved with SEGMENTS sides.
const PROFILE = [[0.5, 0.12], [1, 0.42], [0.85, 0.75], [0.45, 0.94]];
const SEGMENTS = 7;

/**
 * @param {import('./meshbuf.js').MeshBuf} m
 * @param {number} x
 * @param {number} y
 * @param {number} zBase    bottom (below the ground)
 * @param {number} zGround  ground height at the trunk
 * @param {number} radius   crown radius (mm)
 * @param {number} height   tree height above the ground (mm)
 * @param {number} [turn]   rotation (radians), so neighbours don't line up
 */
export function addTree(m, x, y, zBase, zGround, radius, height, turn = 0) {
  const ring = (r, z) => {
    const out = [];
    for (let k = 0; k < SEGMENTS; k++) {
      const a = turn + (k / SEGMENTS) * Math.PI * 2;
      out.push(m.v(x + Math.cos(a) * r, y + Math.sin(a) * r, z));
    }
    return out;
  };
  const n = SEGMENTS;
  const bottom = ring(radius * PROFILE[0][0], zBase);
  const C = m.v(x, y, zBase);
  for (let k = 0; k < n; k++) m.t(C, bottom[(k + 1) % n], bottom[k]);
  let prev = bottom;
  for (const [r, h] of PROFILE) {
    const cur = ring(radius * r, zGround + h * height);
    for (let k = 0; k < n; k++) {
      const q = (k + 1) % n;
      m.t(prev[k], prev[q], cur[q]);
      m.t(prev[k], cur[q], cur[k]);
    }
    prev = cur;
  }
  const A = m.v(x, y, zGround + height);
  for (let k = 0; k < n; k++) m.t(prev[k], prev[(k + 1) % n], A);
}

/** Deterministic pseudo-random number in [0,1) from two integers. */
export function hash2(i, j) {
  let h = (Math.imul(i, 374761393) + Math.imul(j, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Jittered-grid points inside polygons (mm). Deterministic, so a model
 * rebuilds identically.
 * @param {{outer:number[][], holes:number[][][]}[]} polys
 * @param {number} spacing
 */
export function scatterInPolygons(polys, spacing) {
  const pts = [];
  for (const p of polys) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of p.outer) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    const i0 = Math.floor(minX / spacing), i1 = Math.ceil(maxX / spacing);
    const j0 = Math.floor(minY / spacing), j1 = Math.ceil(maxY / spacing);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const x = (i + 0.15 + 0.7 * hash2(i, j)) * spacing;
        const y = (j + 0.15 + 0.7 * hash2(j * 7 + 3, i * 13 + 1)) * spacing;
        if (!pointInRing([x, y], p.outer) || p.holes.some((h) => pointInRing([x, y], h))) continue;
        pts.push([x, y, hash2(i * 31 + 5, j * 17 + 11)]);
      }
    }
  }
  return pts;
}

/** Points every `spacing` along a polyline (mm). */
export function pointsAlong(line, spacing) {
  const out = [];
  let carry = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, ay] = line[i], [bx, by] = line[i + 1];
    const len = Math.hypot(bx - ax, by - ay);
    let d = carry;
    while (d <= len) {
      const t = len ? d / len : 0;
      out.push([ax + (bx - ax) * t, ay + (by - ay) * t, hash2(out.length, i)]);
      d += spacing;
    }
    carry = d - len;
  }
  return out;
}

/** Area of polygons (mm²), holes subtracted. */
export function polygonsArea(polys, signedArea) {
  let a = 0;
  for (const p of polys) {
    a += Math.abs(signedArea(p.outer));
    for (const h of p.holes) a -= Math.abs(signedArea(h));
  }
  return a;
}
