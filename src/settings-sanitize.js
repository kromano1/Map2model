// Validate settings from untrusted input (opened project files).
//
// Project files are JSON from anywhere, and some settings end up in HTML
// attributes (colours in style="", numbers in value=""). Only keys that exist
// in the defaults survive, each with the default's type; strings with a fixed
// set of values must match it exactly; colours must be #rrggbb.

const HEX = /^#[0-9a-f]{6}$/i;
const own = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);

/**
 * @param {unknown} input      settings object from a file
 * @param {object} defaults    a fresh defaults object (also the result's shape)
 * @param {Record<string, (v: unknown) => boolean>} rules  extra checks by dotted path
 */
export function sanitizeSettings(input, defaults, rules = {}) {
  return walk(input, defaults, '', rules);
}

function walk(input, def, path, rules) {
  const out = Array.isArray(def) ? [] : {};
  if (Array.isArray(def)) {
    // arrays in settings are colour lists
    if (!Array.isArray(input)) return def.slice();
    const list = input.filter((c) => typeof c === 'string' && HEX.test(c)).slice(0, 16);
    return list.length ? list : def.slice();
  }
  for (const key of Object.keys(def)) {
    const p = path ? `${path}.${key}` : key;
    const d = def[key];
    const v = own(input, key) ? input[key] : undefined;
    const rule = rules[p];
    if (rule) out[key] = v !== undefined && rule(v) ? v : d;
    else if (d !== null && typeof d === 'object') out[key] = walk(v, d, p, rules);
    else if (path === 'colors') out[key] = typeof v === 'string' && HEX.test(v) ? v : d;
    else if (typeof d === 'number') out[key] = typeof v === 'number' && Number.isFinite(v) ? v : d;
    else if (typeof d === 'boolean') out[key] = typeof v === 'boolean' ? v : d;
    else if (typeof d === 'string') out[key] = typeof v === 'string' && v.length <= 200 ? v : d;
    else out[key] = d;
  }
  return out;
}

/** Rule: one of a fixed set of strings (own keys of an object, or a list). */
export function oneOf(values) {
  const set = new Set(Array.isArray(values) ? values : Object.keys(values));
  return (v) => typeof v === 'string' && set.has(v);
}

/** A lon/lat box with sane, ordered values, or null. */
export function cleanBBox(b) {
  if (!b || typeof b !== 'object') return null;
  const { west, south, east, north } = b;
  const ok = [west, south, east, north].every((v) => typeof v === 'number' && Number.isFinite(v));
  if (!ok || west < -180 || east > 180 || south < -85.06 || north > 85.06 || west >= east || south >= north) return null;
  return { west, south, east, north };
}

/** GPX lines as [[lon, lat], ...] arrays of finite numbers (capped), or null. */
export function cleanLines(lines, maxPoints = 200000) {
  if (!Array.isArray(lines)) return null;
  let n = 0;
  const out = [];
  for (const line of lines) {
    if (!Array.isArray(line)) continue;
    const pts = [];
    for (const p of line) {
      if (!Array.isArray(p) || p.length < 2) continue;
      const [lon, lat] = p;
      if (typeof lon !== 'number' || typeof lat !== 'number' || Math.abs(lon) > 180 || Math.abs(lat) > 90) continue;
      pts.push([lon, lat]);
      if (++n >= maxPoints) break;
    }
    if (pts.length >= 2) out.push(pts);
    if (n >= maxPoints) break;
  }
  return out.length ? out : null;
}
