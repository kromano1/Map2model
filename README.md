# TopoForge

Turn any place on Earth into a 3D-printable model, right in the browser.
Draw a rectangle on the map, generate, and download a **multicolor 3MF**
(one part per feature type) or a single **STL**. No account and no backend:
the browser fetches all data from free public services and builds the mesh
locally.

![Downtown Boston from live OpenStreetMap + Overture data](docs/boston.png)

![Central Amsterdam as a round model with a labelled frame](docs/amsterdam.png)

![Beacon Hill and Boston Common: trees, park paths, the State House dome](docs/beacon-hill.png)

![Boston waterfront: sea from the coastline, wave texture, piers](docs/boston-harbor.png)

## Features

**Guided steps**: **1 Area → 2 Model → 3 Layers → 4 Frame → Generate →
Download.** Each step has a Next button (Layers and Frame can be skipped), a
tick shows finished steps, and a line above Generate says what to do next,
including when settings changed since the last model. On step 1 the bottom
bar offers only **Next**; once a model is current, **3MF colour** is the main
button and Generate becomes a quiet "Generate again".

**Area**
- **Suggestions as you type** (Photon, an OpenStreetMap geocoder built for
  autocomplete): from 3 letters, after a short pause, ranked so cities and
  towns come before same-named villages and nudged toward the map. Arrow keys
  and Enter or a tap pick one; Escape closes the list.
- Search (Nominatim): press Enter and the area is set around the best match
  at the chosen **area size** (500 m, 1 km, 2 km, 5 km, 10 km, or the place's
  own extent), with other matches listed to switch to, and you're taken to
  the Model step.
- Drag a shape on the map, use the current view, or place an exact size (km)
  at the map centre.
- **Adjust the area on the map**: drag the ✥ handle in its middle to move it
  (arrow keys nudge it when the handle is selected), drag a resize handle to
  resize it around its centre (keeping the shape's proportions; on large areas
  the handles stay within reach of the centre instead of off-screen corners),
  click the size label to type an exact area width (km) and print width (mm),
  or drag the
  map itself: the area stays put on screen like a viewfinder and keeps its
  real size, so you slide the city under it (switchable).
- **Best view** (default area size): picks the size and preset from the kind
  of place you search for. A city gets its 2 km centre with the City preset, a
  town its 3 km centre with the Town preset, a village 1.5 km, a mountain
  6 km with the Mountain preset, and a park or landmark its own outline.
  Population decides between city, town and village when known.
- **Printer**: the whole Bambu Lab line-up (A1 mini, A1, P1P/P1S, P2S,
  X1 Carbon/X1E, H2S, H2D, H2C) plus Prusa, Creality, Elegoo, Anycubic, or a
  custom bed. The model width is fitted to the bed, frame included; the bed
  is drawn in the 3D preview; the area card warns when a typed width doesn't
  fit or the model is taller than the printer can print.
- **Works on phones**: header and map on top, settings below with sticky
  tabs, Generate and downloads pinned to the bottom of the screen, tap-to-open
  model info and parts list in the 3D view.
- **Size label on the map**: while you draw and afterwards, the area shows its
  real size, print size, scale and whether it fits your printer (outline turns
  red when it doesn't).
- **Multicolour by default**: no printer needs to be chosen. The Model tab
  lists each filament as a big swatch with a plain colour name and its parts
  ("Filament 1 · beige: Terrain, Roads"); click a swatch to recolour it. The
  same list is in the 3D view. Exported parts are named with their filament
  (3MF "Terrain · F1 beige", STL zip "…_f1_beige_terrain.stl"), so the
  slicer's object list says which spool goes where.
- **Remembered settings**: printer, colours and layers are kept in your browser
  between visits; *Reset* puts everything back.
- **Copy link**: a link that opens the same area with the same settings (your
  printer and filament setup are not included).
- **Save picture**: the current 3D view as a PNG.
- **Filaments**: set how many you have (4 = one AMS / AMS lite). Each part is
  assigned a filament slot; with more parts than filaments, similar colours
  share one (parks + trees, buildings + frame text, terrain + roads + frame).
  The legend shows each part's slot.
- **Print style**: *Relief* keeps the real terrain; *Flat map* puts every colour
  into a few layers at the top of a flat base, so a multicolour printer changes
  filament far less (central Boston at 246 mm: about 15 changes instead of
  about 259). Buildings keep their full height.
- **Filament changes**: after each build the app estimates how many changes the
  print needs (0.2 mm layers) and roughly how much filament gets purged. It is
  an estimate; the slicer has the exact figure.
- **Prime tower room**: with more than one filament, the bed fit keeps a
  45 mm strip at the back of the bed free for the slicer's prime (purge)
  tower (Bambu Studio's is 35 mm wide with a 3 mm brim and sits at the back),
  and the 3MF places the model in front of it. The 3D preview shades the
  strip. Switch it off under the printer if you place the tower yourself.
- **Bambu Studio / OrcaSlicer ready 3MF**: the file carries
  `Metadata/model_settings.config` with each part's filament ("extruder"),
  which Bambu Studio and OrcaSlicer read from any 3MF, so parts arrive
  assigned to AMS slots. The model is centred on the selected bed.
- Shapes: rectangle, square, circle and hexagon. Everything is clipped exactly
  to the outline.
- Base maps: OpenStreetMap, OpenTopoMap, Humanitarian.
- Deep link: `?area=west,south,east,north&shape=circle`.
- Presets: City block, Town overview, Landscape, Mountain.

**Terrain**
- Real elevation from free tiles ([before/after](docs/terrain-30m-vs-auto.png)). **Auto** (default) picks the sharpest data
  for each part of the area from Mapterhorn: about 1–2 m national LiDAR
  terrain in much of Europe, the US, Japan and more (sub-metre in
  Switzerland), and global 30 m data elsewhere. If Mapterhorn can't be
  reached, it falls back to Terrain Tiles on AWS. The stats panel shows which
  resolution the model got.
- Automatic or manual vertical exaggeration, and optional smoothing of noisy
  elevation data.
- Colour modes: single colour, or 2–6 **elevation bands** (each band is its own
  3MF part, cleaned of speckles).
- Detail from Draft (1 mm grid) to Ultra (0.25 mm).

**Map layers** (each with its own colour and settings)
- **Buildings** with **roof shapes** from OSM `roof:shape`, `roof:height`,
  `roof:direction` and `roof:orientation`: gabled, saltbox, gambrel, round
  (barrel) and hipped on rectangular footprints; skillion (shed) on any
  footprint; pyramidal, dome and onion on any footprint that is star-shaped
  around its centre. `building:part` is supported, so towers, spires, domes
  and stepped buildings come out right. Heights come from OSM `height`,
  `building:levels` and `min_height`, with height scale, minimum height and
  minimum footprint settings.
- **Real heights from Overture Maps**: OSM buildings without height tags get
  their height from [Overture Maps](https://overturemaps.org) (Esri Community
  Maps and other open sources), matched by OSM id, and buildings OSM doesn't
  have are added from Overture's open footprints. In downtown Boston this takes
  real heights from about 53% to 98% of buildings. The stats panel shows the
  split.
- **Roads** with class-based widths, rounded ends and **flat bridge decks**.
  Optional footpaths and tracks. Tunnels are skipped.
- **Railways**, **water** (lakes flattened to one level slightly below the
  shore, rivers following the terrain), **parks and forest**, and **sand and
  beaches**.
- **Sea**: built from OSM coastline ways (OSM has no sea polygons), flat at sea
  level, with islands as holes.
- **Water detail**: an optional wave texture on lakes, rivers and the sea, and
  **piers, docks, breakwaters and groynes** as decks just above the water.
- **Park detail**: footpaths through parks (even with footpaths off elsewhere,
  so streets don't fill with sidewalks), and a **Trees** part with
  individually mapped trees (`natural=tree`, using `height` and
  `diameter_crown`), tree rows, and forests filled with trees. A cap on the
  tree count keeps big forests printable.
  **Tree style → Merged canopy** joins the trees of each grove or row into
  one solid that follows the ground (e.g. 543 Beacon Hill trees become 69
  shapes), which slices into far fewer islands than separate trees.
- Water, greenery and sand have **exact edges**: they follow the OSM polygon,
  not the grid.
- **GPX routes** embossed as their own part.

**Frame**
- Optional frame around any shape, with an embossed **label** (straight on
  rectangles and hexagons, following the ring on circles), a **scale bar**
  and a **north arrow**.

**Preview and export**
- 3D preview with shadows, camera presets, a stats panel and a parts legend.
  Untick a part to hide it and leave it out of exports.
- **3MF**: one object per part, grouped as one model, so Bambu Studio,
  OrcaSlicer and PrusaSlicer let you assign a filament per part (the legend
  shows the order).
- **STL**: one merged body. **STL parts (zip)**: one STL per part.
- The model is built in a Web Worker, so the page stays responsive.
  Downloaded data is cached, so changing settings and regenerating doesn't
  download it again.
- Save and open projects as JSON.

## Free data sources

| Data | Service | Licence / terms |
|---|---|---|
| Base map | `tile.openstreetmap.org` | [OSM tile usage policy](https://operations.osmfoundation.org/policies/tiles/) |
| Features | Public Overpass API (`overpass-api.de`, with fallbacks) | ODbL, © OpenStreetMap contributors |
| Search | Nominatim | [Usage policy](https://operations.osmfoundation.org/policies/nominatim/): max 1 req/s, search on submit only |
| Place search | [Photon](https://photon.komoot.io) for suggestions while typing, [Nominatim](https://nominatim.org) for Enter | Fair use: suggestions are debounced, cached and cancelled as you type; Nominatim at most once a second |
| Building heights | [Overture Maps](https://overturemaps.org) buildings PMTiles (latest release from its STAC catalog) | ODbL / CDLA-Permissive-2.0 / CC BY 4.0 depending on source; attribution shown in the app and 3MF |
| Elevation | [Mapterhorn](https://mapterhorn.com) (national LiDAR/DEMs plus Copernicus GLO-30), with [Terrain Tiles on AWS](https://registry.opendata.aws/terrain-tiles/) (Mapzen/Tilezen) as fallback | Attribution required (shown in the app and written into 3MF metadata) |

To stay friendly to these shared services, the app sends one Overpass query
per new area (settings changes reuse it) and only loads map layers for areas
up to 12 km per side. Larger areas, up to 400 km per side, produce terrain
only. If you deploy this
for heavy traffic, run your own tile and Overpass servers.

## How the model is built

- **Terrain**: an elevation grid. Cells well inside the outline become plain
  grid quads. Only a thin band along the edge is triangulated (constrained
  Delaunay via `cdt2d`), so the outline is exact and the mesh stays small.
- **Water, greenery, sand**: unioned and clipped with `polygon-clipping`, then
  draped the same way: a closed shell from just below the terrain to a set
  height above it.
- **Buildings**: footprints are extruded from the lowest ground point under
  them, with a roof on top when the tags ask for one.
- **Roads, rails, rivers, GPX**: ribbons draped over the terrain, split at
  sharp turns, capped with small joints, and clamped to a minimum printable
  width.
- Features reach 0.4 mm into the terrain, so the merged STL is one connected
  body. In the 3MF, later parts take priority where parts overlap.
- Every part except font outlines is a closed, consistently oriented solid;
  the unit tests check this edge by edge.
- Nothing floats: building parts that start above the ground in OSM (sky
  bridges, overhanging floors, canopies) are filled down to the ground unless
  you ask to keep them (then they need supports). Footprints narrower than a
  nozzle line are skipped, road stubs that would be lone slivers are dropped,
  and park paths are at least 0.5 mm wide.
- Water waves are off by default and at least 0.4 mm (two layers) high when
  on: lower ripples slice into thousands of tiny islands.

## Host it

The build is a static site: `npm run build` writes everything to `dist/`
(one page plus hashed assets, about 1 MB). Every map, elevation and building
service it uses is called from the visitor's browser, so no server code,
database or API key is needed.

**Hostinger (or any Apache/LiteSpeed shared hosting):**

1. `SITE_URL=https://www.your-domain.com npm run build` (see below)
2. In hPanel open **Files → File Manager → public_html**, delete the default
   `default.php`, and upload the *contents* of `dist/` (or upload a zip of them
   and use **Extract**). Hidden files must be included: `dist/.htaccess` forces
   HTTPS and sets caching and compression.
3. Open your domain. To host it in a sub-folder (e.g. `/topoforge/`), upload
   into `public_html/topoforge/` instead; paths are relative, so this works
   without rebuilding.

For a new version, delete the old `assets/` folder and upload the new build.

**Search engines and link previews.** Build with your public address in
`SITE_URL`: it fills in the canonical URL, the Open Graph / X preview image
(`og-image.png`, 1200 × 630) and writes `robots.txt` and `sitemap.xml`. The
page also carries a schema.org `WebApplication` description, a web app
manifest and icons. Without `SITE_URL` the build still works anywhere; the
tags that need an absolute address are left out. After going live, submit
`https://your-domain/sitemap.xml` in Google Search Console.

**Security.** `.htaccess` sends a strict Content-Security-Policy (only the
site's own scripts run; map data comes over HTTPS), `X-Frame-Options`,
`Permissions-Policy`, `Referrer-Policy`, `nosniff`, HSTS on HTTPS, and forces
HTTPS. Opened project files are validated before use (unknown keys dropped,
types and value lists checked, colours must be `#rrggbb`), so a crafted
project file can't inject markup. `npm audit` reports no known
vulnerabilities.

## WordPress plugin

`npm run build:wp` builds the app and packages it as a WordPress plugin at
`dist-wp/topoforge.zip` (source in `wordpress/topoforge/`).

1. WordPress admin → **Plugins → Add New → Upload Plugin** → choose
   `topoforge.zip` → **Install Now** → **Activate**.
2. Edit a page, add a **Shortcode** block and enter `[topoforge]`. A
   full-width page template gives the app the most room.

| Shortcode | Effect |
|---|---|
| `[topoforge]` | The app, 85% of the screen height |
| `[topoforge height="900px"]` | Custom height (px, vh, em, rem or %) |
| `[topoforge area="-71.07,42.354,-71.06,42.36" shape="circle"]` | Start area (west,south,east,north) and shape |
| `[topoforge fullscreen="no"]` | Hide the "Open full screen" link |

The app runs in an iframe from the plugin folder, so the theme's styles and
the app's styles can't interfere with each other. The plugin adds no settings,
database tables or server-side requests. Links like
`/your-page/?area=...&shape=circle` open the app at that area. Tested on
WordPress 7.2 (PHP 8.3) with the default theme.

![TopoForge inside a WordPress page](docs/wordpress.png)

## Develop

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests (geometry, parsers, exporters)
npm run build      # static site in dist/ (host anywhere, e.g. GitHub Pages)
npm run e2e        # browser smoke test (needs Playwright + Chromium)
npm run e2e:ui     # UI regression test, all outside services stubbed
```

Code map: `src/data` (Overpass, elevation, Nominatim, GPX), `src/geo`
(projection, clipping), `src/mesh` (solids), `src/export` (STL, 3MF),
`src/main.js` (UI), `src/worker.js` (background build), `src/preview.js` (three.js preview).

## Credits

The label font is Helvetiker Bold from the three.js examples (licence in
`node_modules/three/examples/fonts/LICENSE`). Characters the font lacks fall
back to their base letter (Ü → U).
