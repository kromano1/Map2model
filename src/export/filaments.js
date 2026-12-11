// Map model parts to a limited number of filaments (e.g. 4 AMS slots).
//
// Every part keeps its own filament while there are enough slots. With more
// parts than slots, the two groups whose colours are closest are merged until
// the count fits, so e.g. "Frame text" joins the near-white "Buildings" and
// "Trees" joins "Parks & forest". A merged group prints in the colour of its
// first (lowest) part.

function rgb(hex) {
  const h = hex.replace('#', '');
  const f = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.slice(0, 6);
  return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16));
}

/** sRGB hex -> CIELAB. */
function lab(hex) {
  const lin = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const [r, g, b] = lin;
  const x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

/** Colour difference (CIE76 delta E): ~2 barely visible, ~50 very different. */
export function colorDistance(a, b) {
  const [l1, a1, b1] = lab(a);
  const [l2, a2, b2] = lab(b);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

// Parts that look natural sharing a filament, and parts that must not (the
// map would lose its main contrast). Multiplies the colour difference.
const PAIR_WEIGHT = [
  [/^trees$/, /^green$/, 0.4],
  [/^text$/, /^buildings$/, 0.4],
  [/^frame$/, /^roads$/, 0.5],
  [/^rail$/, /^roads$/, 0.5],
  [/^sand$/, /^terrain$/, 0.6],
  [/^band\d+$/, /^terrain$/, 0.7],
  [/^frame$/, /^terrain$/, 0.6],
  [/^roads$/, /^terrain$/, 0.7],
  [/^(green|trees)$/, /^(terrain|sand|band\d+)$/, 1.5],
  [/^(buildings|text)$/, /^(terrain|sand|band\d+)$/, 3],
  [/^water$/, /^(terrain|green|trees|roads|rail|frame)$/, 3],
  [/^roads$/, /^(green|trees)$/, 2],
];
function pairWeight(x, y) {
  for (const [p, q, w] of PAIR_WEIGHT) if ((p.test(x) && q.test(y)) || (p.test(y) && q.test(x))) return w;
  return 1;
}

/**
 * @param {{id:string,label:string,color:string}[]} parts  in print order
 * @param {number} slots  filaments available (>= 1)
 * @returns {{slotOf: Map<string, number>, filaments: {slot:number,color:string,parts:string[]}[]}}
 *   slots are numbered from 1, in order of first use
 */
export function assignFilaments(parts, slots) {
  const max = Math.max(1, Math.floor(slots) || 1);
  // start with one group per distinct colour
  let groups = [];
  for (const p of parts) {
    const same = groups.find((g) => g.color.toLowerCase() === p.color.toLowerCase());
    if (same) same.parts.push(p);
    else groups.push({ color: p.color, parts: [p], first: groups.length });
  }
  // single linkage: two groups are as close as their closest pair of parts
  const groupDistance = (g, h) => {
    let d = Infinity;
    for (const p of g.parts) for (const q of h.parts) d = Math.min(d, colorDistance(p.color, q.color) * pairWeight(p.id, q.id));
    return d;
  };
  while (groups.length > max) {
    let best = null;
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        const d = groupDistance(groups[i], groups[j]);
        if (!best || d < best.d) best = { i, j, d };
      }
    }
    const a = groups[best.i], b = groups[best.j];
    a.parts.push(...b.parts);
    if (b.first < a.first) a.color = b.color; // a group prints in its first part's colour
    a.first = Math.min(a.first, b.first);
    groups.splice(best.j, 1);
  }
  groups = groups.sort((a, b) => a.first - b.first);
  const slotOf = new Map();
  const filaments = groups.map((g, k) => {
    for (const p of g.parts) slotOf.set(p.id, k + 1);
    return { slot: k + 1, color: g.color, parts: g.parts.map((p) => p.label) };
  });
  return { slotOf, filaments };
}
