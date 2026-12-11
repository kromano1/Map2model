// Model outline (rectangle, circle or hexagon) in model millimetres, centred
// on (0, 0). Convex, so clipping lines and testing points is simple and exact.

import polygonClipping from 'polygon-clipping';
import { cleanRing, signedArea } from './polygon.js';

export const SHAPES = {
  rectangle: { label: 'Rectangle', aspect: null },
  square: { label: 'Square', aspect: 1 },
  circle: { label: 'Circle', aspect: 1 },
  hexagon: { label: 'Hexagon', aspect: Math.sqrt(3) / 2 }, // height / width, flat top and bottom
};

/**
 * @param {'rectangle'|'square'|'circle'|'hexagon'} shape
 * @param {number} W  model width in mm (bounding box)
 * @param {number} H  model height in mm (bounding box)
 */
export function makeOutline(shape, W, H) {
  const ring = outlineRing(shape, W, H, 0);
  const planes = ring.map((a, k) => {
    const b = ring[(k + 1) % ring.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l = Math.hypot(dx, dy);
    const nx = dy / l;
    const ny = -dx / l; // outward for a CCW ring
    return { nx, ny, c: nx * a[0] + ny * a[1] };
  });

  return {
    shape,
    W,
    H,
    ring,
    /** Outline grown outward by d mm (used for the frame). */
    offsetRing: (d) => outlineRing(shape, W, H, d),
    /** Length of the straight bottom edge (for labels), or 0 for circles. */
    bottomEdge: shape === 'circle' ? 0 : shape === 'hexagon' ? W / 2 : W,
    contains(p, inset = 0) {
      for (const pl of planes) if (pl.nx * p[0] + pl.ny * p[1] > pl.c - inset) return false;
      return true;
    },
    /** Cyrus–Beck clip of a polyline to the outline shrunk by `inset`. */
    clipLine(line, inset = 0) {
      const pieces = [];
      let cur = [];
      const flush = () => { if (cur.length >= 2) pieces.push(cur); cur = []; };
      for (let i = 0; i + 1 < line.length; i++) {
        const a = line[i];
        const b = line[i + 1];
        let t0 = 0;
        let t1 = 1;
        let ok = true;
        for (const pl of planes) {
          const num = pl.c - inset - (pl.nx * a[0] + pl.ny * a[1]);
          const den = pl.nx * (b[0] - a[0]) + pl.ny * (b[1] - a[1]);
          if (Math.abs(den) < 1e-12) { if (num < 0) { ok = false; break; } continue; }
          const t = num / den;
          if (den > 0) t1 = Math.min(t1, t);
          else t0 = Math.max(t0, t);
          if (t0 > t1) { ok = false; break; }
        }
        if (!ok || t1 - t0 < 1e-9) { flush(); continue; }
        const pa = [a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0];
        const pb = [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1];
        if (!cur.length || t0 > 0) { flush(); cur.push(pa); }
        cur.push(pb);
        if (t1 < 1) flush();
      }
      flush();
      return pieces;
    },
  };
}

export function outlineRing(shape, W, H, d) {
  if (shape === 'circle') {
    const r = Math.min(W, H) / 2 + d;
    const n = Math.max(96, Math.min(360, Math.round(r * 2)));
    return Array.from({ length: n }, (_, k) => {
      const a = (k / n) * Math.PI * 2;
      return [Math.cos(a) * r, Math.sin(a) * r];
    });
  }
  if (shape === 'hexagon') {
    const R = W / 2 + d / Math.cos(Math.PI / 6);
    return Array.from({ length: 6 }, (_, k) => {
      const a = (k / 6) * Math.PI * 2;
      return [Math.cos(a) * R, Math.sin(a) * R];
    });
  }
  const w = W / 2 + d;
  const h = H / 2 + d;
  return [[-w, -h], [w, -h], [w, h], [-w, h]];
}

/**
 * Robust boolean helpers on {outer, holes} polygons (rings open, in mm).
 * All return arrays of {outer, holes} with outer CCW and holes CW.
 */
const toPC = (p) => [p.outer, ...(p.holes ?? [])].map((r) => r.map((q) => [q[0], q[1]]));

function fromPC(multi) {
  const out = [];
  for (const poly of multi) {
    const rings = poly.map((r) => cleanRing(r.slice(0, -1))).filter(Boolean);
    if (!rings.length) continue;
    const [outer, ...holes] = rings;
    out.push({
      outer: signedArea(outer) > 0 ? outer : outer.slice().reverse(),
      holes: holes.map((h) => (signedArea(h) < 0 ? h : h.slice().reverse())),
    });
  }
  return out;
}

export function clipPolygons(polys, ring) {
  const out = [];
  for (const p of polys) {
    try {
      out.push(...fromPC(polygonClipping.intersection(toPC(p), [ring])));
    } catch {
      /* degenerate OSM geometry: skip this polygon */
    }
  }
  return out;
}

/** Union a list of polygons (falls back to the input if the union fails). */
export function unionPolygons(polys) {
  if (polys.length < 2) return polys;
  try {
    return fromPC(polygonClipping.union(...polys.map(toPC)));
  } catch {
    return polys;
  }
}

export function subtractPolygons(polys, cutters) {
  if (!cutters.length || !polys.length) return polys;
  try {
    return fromPC(polygonClipping.difference(polys.map(toPC), ...cutters.map(toPC)));
  } catch {
    return polys;
  }
}
