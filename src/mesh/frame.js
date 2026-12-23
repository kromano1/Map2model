// Frame around the model, plus embossed label, scale bar and north arrow.

import { FontLoader } from 'three/examples/jsm/loaders/FontLoader.js';
import { TextGeometry } from 'three/examples/jsm/geometries/TextGeometry.js';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import fontData from 'three/examples/fonts/helvetiker_bold.typeface.json';
import { addPrism } from './solids.js';

let font;
const getFont = () => (font ??= new FontLoader().parse(fontData));

/** Frame ring between the outline and the outline grown by `width`. */
export function addFrame(m, outline, width, zTop, zBottom = 0) {
  const outer = outline.offsetRing(width);
  const hole = outline.ring.slice().reverse();
  return addPrism(m, outer, [hole], zBottom, zTop);
}

/**
 * Make text printable with the bundled font: accents fall back to the base
 * letter (Ü -> U), a few ligatures are expanded, other missing glyphs dropped.
 */
export function printableText(text) {
  const glyphs = getFont().data.glyphs;
  const expanded = text.replace(/ß/g, 'ss').replace(/[Ææ]/g, (c) => (c === 'Æ' ? 'AE' : 'ae')).replace(/[Øø]/g, (c) => (c === 'Ø' ? 'O' : 'o'));
  let out = '';
  for (const ch of expanded) {
    if (glyphs[ch] || ch === ' ') { out += ch; continue; }
    const base = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (base && [...base].every((c) => glyphs[c])) out += base;
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** Text as a closed mesh, or null if empty. */
function textGeometry(text, size, depth) {
  text = printableText(text);
  if (!text) return null;
  let g = new TextGeometry(text, { font: getFont(), size, depth, curveSegments: 5, bevelEnabled: false });
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  g = mergeVertices(g, size * 1e-4);
  g.computeBoundingBox();
  return g;
}

/** Append a three.js geometry, transformed by rotation `angle` around z then translation. */
function appendGeometry(m, g, tx, ty, tz, angle = 0) {
  const pos = g.getAttribute('position');
  const idx = g.getIndex();
  const base = m.vertexCount;
  const c = Math.cos(angle), s = Math.sin(angle);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i);
    m.v(x * c - y * s + tx, x * s + y * c + ty, pos.getZ(i) + tz);
  }
  for (let i = 0; i < idx.count; i += 3) m.t(base + idx.getX(i), base + idx.getX(i + 1), base + idx.getX(i + 2));
}

/** Pick a round distance (m) whose bar is about `targetMM` long. */
export function niceScale(mmPerM, targetMM) {
  const want = targetMM / mmPerM;
  const steps = [1, 2, 5];
  let best = 1;
  for (let e = 0; e < 7; e++) for (const s of steps) {
    const v = s * 10 ** e;
    if (v <= want) best = v;
  }
  return best;
}
const fmtDistance = (m) => (m >= 1000 ? `${m / 1000} km` : `${m} m`);

/**
 * Embossed details on top of the frame.
 * @returns {{label:boolean, scaleBar:boolean, northArrow:boolean}} what was placed
 */
export function addFrameDetails(m, outline, { frameWidth, zTop, depth, label, scaleBar, northArrow, mmPerM }) {
  const placed = { label: false, scaleBar: false, northArrow: false };
  const z = zTop - 0.01;
  const size = frameWidth * 0.5;
  const yMid = -outline.H / 2 - frameWidth / 2;

  if (outline.shape === 'circle') {
    const r = outline.W / 2 + frameWidth / 2;
    if (label) placed.label = addArcText(m, label.toUpperCase(), r, size, depth, z);
    if (northArrow) {
      addArrow(m, 0, r, frameWidth * 0.7, z, depth);
      placed.northArrow = true;
    }
    return placed;
  }

  const edge = outline.bottomEdge; // straight bottom edge length
  const usable = edge - frameWidth * 0.6;
  let labelHalf = 0;
  if (label) {
    let g = textGeometry(label, size, depth);
    if (g) {
      let w = g.boundingBox.max.x - g.boundingBox.min.x;
      const maxW = usable * (scaleBar || northArrow ? 0.55 : 0.95);
      if (w > maxW) { g = textGeometry(label, (size * maxW) / w, depth); w = maxW; }
      const h = g.boundingBox.max.y - g.boundingBox.min.y;
      appendGeometry(m, g, -w / 2 - g.boundingBox.min.x, yMid - h / 2 - g.boundingBox.min.y, z);
      labelHalf = w / 2;
      placed.label = true;
    }
  }
  const sideStart = labelHalf + frameWidth * 0.6;
  const sideEnd = usable / 2;
  const sideLen = sideEnd - sideStart;

  if (scaleBar && sideLen > frameWidth * 1.5) {
    const dist = niceScale(mmPerM, sideLen * 0.7);
    const barLen = dist * mmPerM;
    const barH = frameWidth * 0.14;
    const x0 = -sideEnd;
    const yBar = yMid - frameWidth * 0.12;
    addPrism(m, [[x0, yBar - barH / 2], [x0 + barLen, yBar - barH / 2], [x0 + barLen, yBar + barH / 2], [x0, yBar + barH / 2]], [], z, z + depth);
    for (const x of [x0, x0 + barLen]) {
      addPrism(m, [[x, yBar - barH * 1.5], [x + barH, yBar - barH * 1.5], [x + barH, yBar + barH * 1.5], [x, yBar + barH * 1.5]], [], z, z + depth);
    }
    const g = textGeometry(fmtDistance(dist), frameWidth * 0.24, depth);
    if (g) appendGeometry(m, g, x0 - g.boundingBox.min.x, yBar + barH * 2 - g.boundingBox.min.y, z);
    placed.scaleBar = true;
  }
  if (northArrow && sideLen > frameWidth * 0.8) {
    addArrow(m, sideEnd - frameWidth * 0.45, yMid, frameWidth * 0.75, z, depth);
    placed.northArrow = true;
  }
  return placed;
}

function addArrow(m, cx, cy, size, z, depth) {
  const h = size;
  const w = size * 0.55;
  // arrow head pointing north, with a notch
  addPrism(m, [[cx - w / 2, cy - h / 2], [cx, cy - h * 0.25], [cx + w / 2, cy - h / 2], [cx, cy + h / 2]], [], z, z + depth);
}

function addArcText(m, text, r, size, depth, z) {
  const f = getFont();
  text = printableText(text);
  const scale = size / f.data.resolution;
  const capH = size * 0.72;
  const chars = [...text];
  const adv = chars.map((ch) => (f.data.glyphs[ch]?.ha ?? f.data.glyphs[' ']?.ha ?? 300) * scale);
  const total = adv.reduce((a, b) => a + b, 0);
  if (!total || total > Math.PI * r * 0.9) return false;
  // centred on the bottom of the ring, reading left to right from outside
  let s = -total / 2;
  chars.forEach((ch, k) => {
    const g = ch === ' ' ? null : textGeometry(ch, size, depth);
    const centre = s + adv[k] / 2;
    s += adv[k];
    if (!g) return;
    const ang = -Math.PI / 2 + centre / r;
    const ux = Math.cos(ang), uy = Math.sin(ang); // outward
    const tx = -Math.sin(ang), ty = Math.cos(ang); // tangent, reading direction
    const rad = r + capH / 2; // baseline outside, glyphs grow toward the centre
    const ox = ux * rad - tx * (adv[k] / 2);
    const oy = uy * rad - ty * (adv[k] / 2);
    appendGeometry(m, g, ox, oy, z, ang + Math.PI / 2);
  });
  return true;
}
