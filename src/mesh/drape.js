// Closed solids whose top (and optionally bottom) follow the terrain, with
// edges that follow the polygon exactly.
//
// Interior grid cells that are well inside the polygon become plain quads on
// the elevation grid. Only a thin band along the polygon edge is
// triangulated (constrained Delaunay, cdt2d) between the exact boundary and the
// grid. This keeps edges crisp and triangle counts low, and the result is
// a closed, consistently oriented surface.

import cdt2d from 'cdt2d';
import { densifyLine, signedArea } from '../geo/polygon.js';
import { rasterizeRings } from './cells.js';

/**
 * @param {import('./meshbuf.js').MeshBuf} m
 * @param {{outer:number[][], holes:number[][][]}} poly  cleaned, in mm
 * @param {import('./meshbuf.js').Surface} grid  only its grid geometry is used
 * @param {(x:number,y:number)=>number} topAt
 * @param {(x:number,y:number)=>number} bottomAt
 * @param {{flatBottom?:boolean}} [opts]
 * @returns {boolean} false if the polygon could not be triangulated (skipped)
 */
export function addDrapedSolid(m, poly, grid, topAt, bottomAt, opts = {}) {
  const step = Math.min(grid.cellW, grid.cellH);
  const rings = [orient(poly.outer, true), ...(poly.holes ?? []).map((h) => orient(h, false))]
    .map((r) => dedupeClosed(densifyLine([...r, r[0]], step).slice(0, -1), step * 1e-3))
    .filter((r) => r.length >= 3);
  if (!rings.length) return false;

  const { cols, rows } = grid;
  const cellIdx = (i, j) => j * cols + i;

  // 1. cells near the boundary (boundary passes through them or a neighbour)
  const near = new Uint8Array(cols * rows);
  const toCell = (x, y) => [
    Math.floor((x + grid.widthMM / 2) / grid.cellW),
    Math.floor((y + grid.heightMM / 2) / grid.cellH),
  ];
  for (const r of rings) {
    for (let k = 0; k < r.length; k++) {
      const a = r[k];
      const b = r[(k + 1) % r.length];
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (step / 3)));
      for (let s = 0; s <= n; s++) {
        const [ci, cj] = toCell(a[0] + ((b[0] - a[0]) * s) / n, a[1] + ((b[1] - a[1]) * s) / n);
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          const i = ci + di, j = cj + dj;
          if (i >= 0 && j >= 0 && i < cols && j < rows) near[cellIdx(i, j)] = 1;
        }
      }
    }
  }

  // 2. full cells: centre inside the polygon and not near the boundary
  const full = new Uint8Array(cols * rows);
  let fullCount = 0;
  rasterizeRings(rings, grid, (i, j) => {
    const c = cellIdx(i, j);
    if (!near[c] && !full[c]) { full[c] = 1; fullCount++; }
  });
  const isFull = (i, j) => i >= 0 && j >= 0 && i < cols && j < rows && full[cellIdx(i, j)] === 1;

  // 3. points for the boundary band: ring points + grid nodes on the full-region outline
  const pts = [];
  const edges = [];
  const ringStart = [];
  for (const r of rings) {
    const s = pts.length;
    ringStart.push(s);
    for (let k = 0; k < r.length; k++) {
      pts.push(r[k]);
      edges.push([s + k, s + ((k + 1) % r.length)]);
    }
  }
  const boundaryCount = pts.length;
  const nodePt = new Map(); // grid node id -> point index
  const nodeId = (i, j) => j * (cols + 1) + i;
  const nodeIndex = (i, j) => {
    const id = nodeId(i, j);
    let k = nodePt.get(id);
    if (k === undefined) {
      k = pts.length;
      pts.push([grid.nodeX(i), grid.nodeY(j)]);
      nodePt.set(id, k);
    }
    return k;
  };
  const quads = [];
  if (fullCount) {
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      if (!full[cellIdx(i, j)]) continue;
      quads.push([i, j]);
      // edges of this cell that face a non-full cell are constraints for the band
      const c = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]];
      const nb = [isFull(i, j - 1), isFull(i + 1, j), isFull(i, j + 1), isFull(i - 1, j)];
      for (let e = 0; e < 4; e++) {
        if (nb[e]) continue;
        const p = c[e];
        const q = c[(e + 1) % 4];
        edges.push([nodeIndex(p[0], p[1]), nodeIndex(q[0], q[1])]);
      }
    }
  }

  let band;
  try {
    band = cdt2d(pts, edges, { exterior: false });
  } catch {
    return false;
  }

  // 4. area check (rejects self-intersecting or otherwise broken input)
  let area = 0;
  for (const t of band) area += Math.abs(triArea(pts[t[0]], pts[t[1]], pts[t[2]]));
  area += quads.length * grid.cellW * grid.cellH;
  let want = 0;
  for (const r of rings) want += signedArea(r); // holes are CW, so they subtract
  if (want <= 0 || Math.abs(area - want) > want * 0.005 + step * step * 0.01) return false;

  // 5. emit vertices and faces
  const nodeTop = new Map();
  const vTop = new Int32Array(pts.length).fill(-1);
  const topOf = (k) => {
    if (vTop[k] < 0) vTop[k] = m.v(pts[k][0], pts[k][1], topAt(pts[k][0], pts[k][1]));
    return vTop[k];
  };
  const vBot = new Int32Array(pts.length).fill(-1);
  const botOf = (k) => {
    if (vBot[k] < 0) vBot[k] = m.v(pts[k][0], pts[k][1], bottomAt(pts[k][0], pts[k][1]));
    return vBot[k];
  };
  const gridTop = (i, j) => {
    const k = nodePt.get(nodeId(i, j));
    if (k !== undefined) return topOf(k);
    const id = nodeId(i, j);
    let v = nodeTop.get(id);
    if (v === undefined) {
      const x = grid.nodeX(i), y = grid.nodeY(j);
      v = m.v(x, y, topAt(x, y));
      nodeTop.set(id, v);
    }
    return v;
  };
  const nodeBot = new Map();
  const gridBot = (i, j) => {
    const k = nodePt.get(nodeId(i, j));
    if (k !== undefined) return botOf(k);
    const id = nodeId(i, j);
    let v = nodeBot.get(id);
    if (v === undefined) {
      const x = grid.nodeX(i), y = grid.nodeY(j);
      v = m.v(x, y, bottomAt(x, y));
      nodeBot.set(id, v);
    }
    return v;
  };

  for (const t of band) {
    let [a, b, c] = t;
    if (triArea(pts[a], pts[b], pts[c]) < 0) [b, c] = [c, b];
    m.t(topOf(a), topOf(b), topOf(c));
    if (!opts.flatBottom) m.t(botOf(a), botOf(c), botOf(b));
  }
  for (const [i, j] of quads) {
    const a = gridTop(i, j), b = gridTop(i + 1, j), c = gridTop(i + 1, j + 1), d = gridTop(i, j + 1);
    m.t(a, b, c);
    m.t(a, c, d);
    if (!opts.flatBottom) {
      const A = gridBot(i, j), B = gridBot(i + 1, j), C = gridBot(i + 1, j + 1), D = gridBot(i, j + 1);
      m.t(A, C, B);
      m.t(A, D, C);
    }
  }
  if (opts.flatBottom) {
    // the bottom only needs the boundary; a sweep triangulation is enough
    let bottom;
    try {
      bottom = cdt2d(pts.slice(0, boundaryCount), edges.slice(0, boundaryCount), { exterior: false, delaunay: false });
    } catch {
      return false;
    }
    for (const t of bottom) {
      let [a, b, c] = t;
      if (triArea(pts[a], pts[b], pts[c]) < 0) [b, c] = [c, b];
      m.t(botOf(a), botOf(c), botOf(b));
    }
  }
  // walls: rings are CCW (outer) / CW (holes), so the solid is on the left
  rings.forEach((r, ri) => {
    const s = ringStart[ri];
    for (let k = 0; k < r.length; k++) {
      const p = s + k;
      const q = s + ((k + 1) % r.length);
      m.t(topOf(p), botOf(p), botOf(q));
      m.t(topOf(p), botOf(q), topOf(q));
    }
  });
  return true;
}

function orient(ring, ccw) {
  return (signedArea(ring) > 0) === ccw ? ring : ring.slice().reverse();
}

function dedupeClosed(ring, eps) {
  const out = [];
  for (const p of ring) {
    const q = out[out.length - 1];
    if (!q || Math.abs(q[0] - p[0]) > eps || Math.abs(q[1] - p[1]) > eps) out.push(p);
  }
  while (out.length > 1 && Math.abs(out[0][0] - out[out.length - 1][0]) <= eps && Math.abs(out[0][1] - out[out.length - 1][1]) <= eps) out.pop();
  return out;
}

function triArea(a, b, c) {
  return ((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
}
