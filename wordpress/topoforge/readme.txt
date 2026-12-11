=== TopoForge 3D Map Models ===
Contributors: topoforge
Tags: map, 3d printing, stl, 3mf, openstreetmap
Requires at least: 5.0
Tested up to: 7.2
Requires PHP: 7.2
Stable tag: 1.1.0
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

Visitors can share links to a page with the shortcode: /your-page/?area=...&shape=circle

== Credits ==

Map data © OpenStreetMap contributors (ODbL). Building heights © Overture Maps
Foundation. Elevation © Mapterhorn and Terrain Tiles (Mapzen/Tilezen) on AWS.
Search by Nominatim. Label font: Helvetiker (three.js examples).

== Changelog ==

= 1.1.0 =
* Search on Enter, area size buttons, quick 3D preview after search
* Printer picker: fits the model to your printer's bed and shows the bed in the preview
* Water and park detail: sea, waves, piers, trees, park footpaths
* Real building heights from Overture Maps; more roof shapes

= 1.0.0 =
* First release
