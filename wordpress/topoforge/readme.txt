=== TopoForge 3D Map Models ===
Contributors: topoforge
Tags: map, 3d printing, stl, 3mf, openstreetmap
Requires at least: 5.0
Tested up to: 7.2
Requires PHP: 7.2
Stable tag: 2.2.0
License: MIT

Turn any place on Earth into a 3D-printable model and export 3MF or STL, right in the browser.

== Description ==

TopoForge builds detailed, printable 3D models from free public data:

* Terrain from Mapterhorn (LiDAR-class where available) and Terrain Tiles on AWS
* Buildings with real heights (OpenStreetMap + Overture Maps) and roof shapes
* Roads, railways, rivers, lakes, the sea, piers, parks, footpaths and trees
* Rectangle, square, circle or hexagon models, with an optional labelled frame
* Multi-colour 3MF (one part per colour) and STL export

Everything runs in the visitor's browser. The plugin adds no database tables,
no settings and no server-side requests.

== Installation ==

1. Plugins → Add New → Upload Plugin, choose topoforge.zip, Install, Activate.
2. Edit any page, add a Shortcode block and type: [topoforge]
3. Publish. A full-width page template works best.

== Shortcode ==

[topoforge]
[topoforge height="900px"]
[topoforge area="-71.07,42.354,-71.06,42.36" shape="circle"]
[topoforge fullscreen="no"]

* height: CSS height (px, vh, em, rem or %), default 85vh
* area: start area as west,south,east,north in degrees
* shape: rectangle, square, circle or hexagon
* fullscreen: "no" hides the "Open full screen" link
* schema: "no" leaves out the schema.org description for search engines

== Search engines ==

The page you put [topoforge] on is the one search engines should show: the
plugin marks its own copy of the app "noindex" and adds a schema.org
description of the tool to your page. Give the page a descriptive title and a
few sentences of your own text around the shortcode. If your site doesn't
appear in search at all, check Settings → Reading → "Search engine
visibility" is unticked.

Visitors can share links to a page with the shortcode: /your-page/?area=...&shape=circle

== Credits ==

Map data © OpenStreetMap contributors (ODbL). Building heights © Overture Maps
Foundation. Elevation © Mapterhorn and Terrain Tiles (Mapzen/Tilezen) on AWS.
Search by Nominatim. Label font: Helvetiker (three.js examples).

== Changelog ==

= 2.2.0 =
* New: Flat map print style, with far fewer filament changes on multicolour printers
* New: estimate of filament changes and purged filament for every model
* New: settings are remembered in the visitor's browser; Reset button
* New: Copy link shares the area with its settings; Save picture saves the 3D view
* The 3D preview shows parts in the filament colour they will print in
* Fixed: the "Best" area size button broke the map
* Fixed: settings of one preset leaked into the next (e.g. mountain frame on a city)
* Fixed: changing colours, slicer or filament count no longer asks for a rebuild, and changes made during a build are noticed
* Fixed: streams were hidden under parks; interrupted drawing left the map stuck; a bad GPX file dropped the current route

= 2.1.2 =
* Retries the OpenStreetMap servers before falling back to terrain only
* A terrain-only fallback no longer says Done; Generate stays the main button

= 2.1.1 =
* Fixed: switching a map layer off now removes it from the preview and downloads immediately

= 2.1.0 =
* Tree style: Merged canopy joins groves and rows into one solid each, for much cleaner multicolour prints

= 2.0.0 =
* Fixed floating regions in slicers: raised building parts are filled down to the ground
* Water waves off by default (they sliced into thousands of tiny islands)
* Skips buildings narrower than a nozzle line and lone road slivers; wider park paths

= 1.9.0 =
* Step 1 shows Next instead of Generate and downloads
* When the model is ready, the 3MF download leads and Generate steps back
* Fixed: Cancel could stay visible after a cancelled build

= 1.8.0 =
* Guided steps: 1 Area, 2 Model, 3 Layers, 4 Frame, with Next buttons and a what-to-do-next line
* No automatic preview: choosing a place takes you to the Model step

= 1.7.0 =
* Clear filament list: colour swatch, colour name and parts per slot; click to recolour
* Exported parts named with their filament (e.g. Terrain · F1 beige)

= 1.6.0 =
* Multicolour prints leave room on the bed for the slicer's prime tower

= 1.5.0 =
* Click the size label on the map to type an area width and print width
* Resize handles stay close to the centre on large areas

= 1.4.0 =
* Move and resize the area with handles on the map; the area follows when you drag the map

= 1.3.0 =
* Place suggestions while typing in the search box
* Builds terrain only when the free OpenStreetMap servers are busy, instead of failing
* Full-width printer picker

= 1.2.0 =
* Bambu Lab printers: full line-up, filament slots in the 3MF, bed-fit label while drawing
* Best view for searched places; phone layout; security hardening
* Search engines: noindex on the embedded copy, schema.org description on your page

= 1.1.0 =
* Search on Enter, area size buttons, quick 3D preview after search
* Printer picker: fits the model to your printer's bed and shows the bed in the preview
* Water and park detail: sea, waves, piers, trees, park footpaths
* Real building heights from Overture Maps; more roof shapes

= 1.0.0 =
* First release
