// What changes the model and what doesn't, and settings in a share link.

// Settings that only change how a finished model is coloured, assigned to
// filaments, placed on a printer or chosen on the map: no rebuild needed.
const NOT_GEOMETRY = ['colors', 'bandColors', 'areaKm', 'areaFollowsMap', 'filaments', 'primeTower', 'slicer', 'printer', 'bedW', 'bedD', 'fitBed'];
// Layers that can simply be left out of a finished model. (Not water: lakes
// are carved into the terrain, so without it they would stay as pits.)
const CAN_HIDE = ['sand', 'green', 'roads', 'rail', 'trees', 'buildings'];
// The visitor's own equipment and habits: never sent along in a share link.
const PERSONAL = ['areaKm', 'areaFollowsMap', 'filaments', 'primeTower', 'slicer', 'printer', 'bedW', 'bedD', 'fitBed'];

/**
 * A string that changes whenever the model has to be built again.
 * @param {object} settings  current settings
 * @param {object} [built]   the settings a model was built with: a layer that
 *   has been switched off since then doesn't count as a change
 */
export function geometryKey(settings, built = settings) {
  const s = { ...settings, layers: { ...settings.layers } };
  for (const k of NOT_GEOMETRY) delete s[k];
  for (const id of CAN_HIDE) if (built.layers?.[id] && !s.layers[id]) s.layers[id] = true;
  // settings of things that are switched off
  if (s.autoExaggeration) delete s.exaggeration;
  if (!s.waterWaves) delete s.waveMM;
  if (s.colorMode !== 'bands') delete s.bandCount;
  if (!s.frame?.enabled) delete s.frame;
  if (s.printStyle === 'flat') for (const k of ['elevation', 'elevationSource', 'smoothing', 'autoExaggeration', 'exaggeration', 'colorMode', 'bandCount']) delete s[k];
  return JSON.stringify(s, Object.keys(s).sort().concat(Object.keys(s.layers).sort(), Object.keys(s.frame ?? {}).sort()));
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Only the values that differ from the defaults (nested objects included). */
export function diffSettings(settings, defaults, skip = PERSONAL) {
  const out = {};
  for (const k of Object.keys(defaults)) {
    if (skip.includes(k)) continue;
    const a = settings[k], d = defaults[k];
    if (isObject(d)) {
      const sub = diffSettings(a ?? {}, d, []);
      if (Object.keys(sub).length) out[k] = sub;
    } else if (a !== undefined && JSON.stringify(a) !== JSON.stringify(d)) out[k] = a;
  }
  return out;
}

/** Settings as a short, URL-safe string. */
export function encodeShare(settings, defaults) {
  const bytes = new TextEncoder().encode(JSON.stringify(diffSettings(settings, defaults)));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The settings from a share link (unchecked: sanitize before use), or null. */
export function decodeShare(text) {
  if (typeof text !== 'string' || !text || text.length > 12000) return null;
  try {
    const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    const v = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
    if (!isObject(v)) return null;
    for (const k of PERSONAL) delete v[k];
    return v;
  } catch {
    return null;
  }
}

/** `defaults` with the visitor's own printer, filament and map choices kept. */
export function withPersonal(defaults, current) {
  const out = { ...defaults };
  for (const k of PERSONAL) if (k in current) out[k] = current[k];
  return out;
}
