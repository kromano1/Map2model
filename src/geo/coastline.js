// Sea polygons from OSM coastline ways.
//
// OSM doesn't map the sea as an area. Instead, `natural=coastline` ways run
// with the land on their left and the water on their right. To get the sea
// inside a rectangle we join the ways (keeping their direction), clip them to
// the rectangle, and close each piece by walking clockwise along the rectangle
// edge to the start of the next piece. Coastline rings that lie fully inside
// are islands and become holes.

import { clipLineToRect, samePoint, signedArea } from './polygon.js';
import { subtractPolygons } from './outline.js';

/** Join coastline fragments end-to-start without ever reversing one. */
export function joinDirected(fragments) {
  const open = fragments.filter((f) => f && f.length >= 2).map((f) => f.slice());
  const out = [];
  while (open.length) {
    let cur = open.pop();
    let grew = true;
    while (grew && !samePoint(cur[0], cur[cur.length - 1])) {
      grew = false;
      for (let i = 0; i < open.length; i++) {
        const p = open[i];
        if (samePoint(cur[cur.length - 1], p[0])) cur = cur.concat(p.slice(1));
        else if (samePoint(p[p.length - 1], cur[0])) cur = p.slice(0, -1).concat(cur);
        else continue;
        open.splice(i, 1);
        grew = true;
        break;
      }
    }
    out.push(cur);
  }
  return out;
}

/**
 * @param {number[][][]} fragments  coastline ways as [x, y] point lists
 * @param {{minX:number,minY:number,maxX:number,maxY:number}} r  rectangle (y up)
 * @returns {{outer:number[][], holes:number[][][]}[]} sea polygons, or [] when
 *   the coastline doesn't give a consistent answer (e.g. incomplete data)
 */
export function seaPolygons(fragments, r) {
  const chains = joinDirected(fragments);
  const per = 2 * (r.maxX - r.minX) + 2 * (r.maxY - r.minY);
  const eps = 1e-9 * Math.max(1, per);
  // position along the edge, clockwise from the north-west corner
  const pos = ([x, y]) => {
    const w = r.maxX - r.minX, h = r.maxY - r.minY;
    if (Math.abs(y - r.maxY) <= eps) return x - r.minX;
    if (Math.abs(x - r.maxX) <= eps) return w + (r.maxY - y);
    if (Math.abs(y - r.minY) <= eps) return w + h + (r.maxX - x);
    if (Math.abs(x - r.minX) <= eps) return 2 * w + h + (y - r.minY);
    return null;
  };
  const corners = [
    [w0(r), [r.maxX, r.maxY]],
    [w0(r) + (r.maxY - r.minY), [r.maxX, r.minY]],
    [2 * w0(r) + (r.maxY - r.minY), [r.minX, r.minY]],
    [per, [r.minX, r.maxY]],
  ];

  const pieces = [];
  const islands = [];
  for (const c of chains) {
    const closed = samePoint(c[0], c[c.length - 1]);
    const inside = c.every(([x, y]) => x > r.minX && x < r.maxX && y > r.minY && y < r.maxY);
    if (closed && inside) {
      islands.push(c.slice(0, -1));
      continue;
    }
    for (const p of clipLineToRect(c, r)) {
      const a = pos(p[0]), b = pos(p[p.length - 1]);
      if (a == null || b == null) return []; // coastline ends inside the area: incomplete data
      pieces.push({ pts: p, a, b });
    }
  }

  let sea = [];
  if (!pieces.length) {
    // no coastline crosses the area: it's all sea only if there are islands
    if (islands.length) sea = [{ outer: rectRing(r), holes: [] }];
  } else {
    const used = new Set();
    for (let s = 0; s < pieces.length; s++) {
      if (used.has(s)) continue;
      const ring = [];
      let k = s;
      for (let guard = 0; guard <= pieces.length; guard++) {
        used.add(k);
        ring.push(...pieces[k].pts);
        // walk clockwise from this exit to the next entry
        const from = pieces[k].b;
        let best = -1, bestD = Infinity;
        for (let j = 0; j < pieces.length; j++) {
          if (used.has(j) && j !== s) continue;
          const d = (pieces[j].a - from + per) % per;
          if (d < bestD) { bestD = d; best = j; }
        }
        if (best < 0) return [];
        const gap = [];
        for (const [cp, pt] of corners) {
          const d = (cp - from + per) % per;
          if (d > 1e-12 && d < bestD) gap.push([d, pt]);
        }
        gap.sort((u, v) => u[0] - v[0]);
        for (const [, pt] of gap) ring.push(pt);
        if (best === s) break;
        k = best;
      }
      const clean = ring.filter((p, i) => i === 0 || !samePoint(p, ring[i - 1]));
      if (clean.length >= 3 && Math.abs(signedArea(clean)) > 0) sea.push({ outer: clean, holes: [] });
    }
  }
  return islands.length ? subtractPolygons(sea, islands.map((i) => ({ outer: i, holes: [] }))) : sea;
}

const w0 = (r) => r.maxX - r.minX;

function rectRing(r) {
  return [[r.minX, r.minY], [r.maxX, r.minY], [r.maxX, r.maxY], [r.minX, r.maxY]];
}
