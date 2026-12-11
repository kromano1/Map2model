// Pick the area size and preset that suit a search result.

/**
 * The view that suits a search result best: area size (km, or 'fit' for the
 * place's own extent) and the preset to use, from the kind of place
 * Nominatim says it is.
 */
export function bestView(r) {
  const kind = String(r.kind || '').toLowerCase();
  const cat = String(r.category || '').toLowerCase();
  const pick = (km, preset, what) => ({ km, preset, what });
  // settlements: the administrative label ("city") says little in many
  // countries (a 3,000-person New England town is a "city" boundary), so the
  // population decides when it is known
  if (['city', 'town', 'municipality', 'village', 'hamlet', 'isolated_dwelling', 'locality'].includes(kind)) {
    const pop = r.population;
    const size = pop ? (pop >= 50000 ? 'city' : pop >= 5000 ? 'town' : 'village')
      : kind === 'city' ? 'city' : kind === 'town' || kind === 'municipality' ? 'town' : 'village';
    if (size === 'city') return pick(2, 'city', 'a city: its centre');
    if (size === 'town') return pick(3, 'town', 'a town: the whole centre');
    return pick(1.5, 'town', 'a village');
  }
  if (['suburb', 'quarter', 'neighbourhood', 'city_district', 'borough', 'district', 'city_block'].includes(kind)) return pick(1.5, 'city', 'a neighbourhood');
  if (['peak', 'volcano', 'mountain_range', 'ridge', 'saddle', 'glacier', 'valley'].includes(kind)) return pick(6, 'mountain', 'a mountain');
  if (['county', 'state', 'region', 'province', 'country', 'island', 'archipelago'].includes(kind)) return pick(10, 'landscape', 'a large region: 10 km around its centre');
  if (cat === 'natural' || cat === 'water' || kind === 'water' || kind === 'lake' || kind === 'bay') return pick('fit', 'landscape', 'a natural feature');
  if (['leisure', 'tourism', 'amenity', 'building', 'historic', 'aeroway', 'landuse', 'man_made'].includes(cat)) return pick('fit', 'city', 'a landmark: its own outline');
  if (cat === 'highway') return pick(1, 'city', 'a street');
  if (r.rank != null && r.rank <= 12) return pick(10, 'landscape', 'a large area');
  return pick(1.5, 'city', 'a place');
}
