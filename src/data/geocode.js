// Place search via the public Nominatim service.
// Usage policy (https://operations.osmfoundation.org/policies/nominatim/):
// max 1 request per second and no search-as-you-type, so we only search on submit.

let lastCall = 0;

export async function searchPlace(query, { signal } = {}) {
  const wait = 1100 - (Date.now() - lastCall);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&extratags=1&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, { signal, headers: { 'Accept-Language': navigator.language || 'en' } });
  if (!res.ok) throw new Error(`Search failed (${res.status})`);
  const list = await res.json();
  return list.map((r) => ({
    name: r.display_name,
    lat: parseFloat(r.lat),
    lon: parseFloat(r.lon),
    bbox: r.boundingbox ? r.boundingbox.map(parseFloat) : null, // [south, north, west, east]
    kind: r.addresstype || r.type || '', // city, town, village, suburb, park, peak, ...
    category: r.category || r.class || '', // place, boundary, leisure, natural, ...
    rank: r.place_rank ?? null,
    population: Number.parseInt(String(r.extratags?.population ?? '').replace(/[^0-9]/g, ''), 10) || null,
  }));
}

// Suggestions while typing come from Photon (https://photon.komoot.io), an
// OpenStreetMap geocoder built for search-as-you-type; Nominatim's policy
// doesn't allow autocomplete. Requests are debounced by the caller, cancelled
// when the text changes, and cached here, to stay a light user of the free
// public service.
const suggestCache = new Map();

/**
 * @param {string} query  at least 3 characters
 * @param {{signal?: AbortSignal, near?: {lat:number, lon:number}, lang?: string}} [opt]
 * @returns {Promise<{name:string, detail:string, lat:number, lon:number, bbox:number[]|null, kind:string, category:string, rank:null, population:null}[]>}
 */
export async function suggestPlaces(query, { signal, near, lang } = {}) {
  const q = query.trim();
  if (q.length < 3) return [];
  const language = ['en', 'de', 'fr', 'it'].includes(lang) ? lang : 'en';
  const key = `${language}|${near ? `${near.lat.toFixed(1)},${near.lon.toFixed(1)}` : ''}|${q.toLowerCase()}`;
  if (suggestCache.has(key)) return suggestCache.get(key);
  const params = new URLSearchParams({ q, limit: '8', lang: language });
  if (near && Number.isFinite(near.lat) && Number.isFinite(near.lon)) {
    // a gentle nudge toward the map, not a filter: zoom 4 ~ a continent
    params.set('lat', near.lat.toFixed(4));
    params.set('lon', near.lon.toFixed(4));
    params.set('zoom', '4');
    params.set('location_bias_scale', '0.6');
  }
  const res = await fetch(`https://photon.komoot.io/api/?${params}`, { signal });
  if (!res.ok) throw new Error(`Suggestions failed (${res.status})`);
  const json = await res.json();
  const out = rankSuggestions((json.features ?? []).map(photonToPlace).filter(Boolean), q);
  suggestCache.set(key, out);
  if (suggestCache.size > 200) suggestCache.delete(suggestCache.keys().next().value);
  return out;
}

const KIND_WEIGHT = { city: 5, town: 4, municipality: 3, village: 2, suburb: 2, county: 1, state: 1, country: 1 };

/**
 * Photon puts exact name matches first, so "bost" lists a village called Bost
 * above Boston. People here mostly want towns and cities: among names that
 * start with what was typed, bigger places come first (stable otherwise).
 */
export function rankSuggestions(list, query) {
  const q = query.trim().toLowerCase();
  const score = (r) => (r.label.toLowerCase().startsWith(q) ? 10 : 0) + (KIND_WEIGHT[r.kind] ?? 0);
  const ranked = list.map((r, i) => ({ r, i, s: score(r) })).sort((a, b) => b.s - a.s || a.i - b.i).map((x) => x.r);
  // a city and its municipal boundary often come back as two entries with the
  // same name and region: keep the first (the higher-ranked one)
  const seen = new Set();
  return ranked.filter((r) => {
    const key = `${r.label}|${r.detail ?? ''}`.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Photon GeoJSON feature -> the place shape searchPlace returns. */
export function photonToPlace(f) {
  const p = f?.properties ?? {};
  const [lon, lat] = f?.geometry?.coordinates ?? [];
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  const name = p.name || [p.housenumber, p.street].filter(Boolean).join(' ') || p.city || '';
  if (!name) return null;
  const detail = [p.city !== name ? p.city : null, p.state, p.country].filter(Boolean).join(', ');
  // Photon extent is [west, north, east, south]; ours is [south, north, west, east]
  const e = p.extent;
  const bbox = Array.isArray(e) && e.length === 4 ? [e[3], e[1], e[0], e[2]] : null;
  // place=city/town/... names the kind; otherwise the OSM key is the category
  const kind = p.osm_key === 'place' ? p.osm_value : p.type === 'house' ? p.osm_value : p.type || p.osm_value || '';
  return {
    name: detail ? `${name}, ${detail}` : name,
    label: name,
    detail,
    lat,
    lon,
    bbox,
    kind,
    category: p.osm_key === 'place' ? 'place' : p.osm_key || '',
    rank: null,
    population: null,
  };
}
