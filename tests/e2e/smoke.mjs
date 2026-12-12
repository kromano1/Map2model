// End-to-end smoke test: builds models in a real browser and checks the exports.
//   npm run e2e            (or: npm run build && node tests/e2e/smoke.mjs [screenshot-dir])
// Overpass is replaced by a synthetic fixture so the test is deterministic;
// map and elevation tiles are fetched live.

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync } from 'node:fs';
import { unzipSync, strFromU8 } from 'fflate';

// Use the project's playwright if installed, otherwise a global one (NODE_PATH).
const { chromium } = createRequire(import.meta.url)('playwright');

const outDir = process.argv[2] ?? 'test-output';
mkdirSync(outDir, { recursive: true });
const AREA = { west: 8.535, south: 47.370, east: 8.548, north: 47.378 };
const PORT = 4317;

/** Synthetic OSM data in the shape Overpass returns ("out geom"). */
function fixture(q) {
  const els = [];
  let id = 1;
  const g = (pts) => pts.map(([lon, lat]) => ({ lon, lat }));
  const lon = (f) => AREA.west + f * (AREA.east - AREA.west);
  const lat = (f) => AREA.south + f * (AREA.north - AREA.south);
  const box = (x0, y0, x1, y1) => g([[lon(x0), lat(y0)], [lon(x1), lat(y0)], [lon(x1), lat(y1)], [lon(x0), lat(y1)], [lon(x0), lat(y0)]]);
  const way = (tags, geometry) => els.push({ type: 'way', id: id++, tags, geometry });
  const roofs = ['gabled', 'hipped', 'flat', 'pyramidal'];
  for (let a = 0; a < 9; a++) for (let b = 0; b < 8; b++) {
    const x = 0.04 + a * 0.1, y = 0.06 + b * 0.115;
    if ((x > 0.55 && y > 0.5) || (x > 0.38 && x < 0.5)) continue; // lake and river corridor
    way({ building: 'yes', 'building:levels': String(2 + ((a * 7 + b * 3) % 5)), 'roof:shape': roofs[(a + b) % 4] }, box(x, y, x + 0.06, y + 0.05));
  }
  // a tower made of building:parts
  way({ building: 'church' }, box(0.2, 0.42, 0.3, 0.5));
  way({ 'building:part': 'yes', height: '18' }, box(0.2, 0.42, 0.3, 0.5));
  way({ 'building:part': 'yes', height: '55', 'roof:shape': 'pyramidal', 'roof:height': '14' }, box(0.27, 0.44, 0.3, 0.48));
  // streets, one crossing the river on a bridge
  for (let a = 0; a <= 9; a++) {
    way({ highway: a % 3 ? 'residential' : 'primary' }, g([[lon(0.02 + a * 0.1), lat(-0.1)], [lon(0.025 + a * 0.1), lat(0.5)], [lon(0.02 + a * 0.1), lat(1.1)]]));
  }
  way({ highway: 'secondary' }, g([[lon(-0.1), lat(0.3)], [lon(0.37), lat(0.3)]]));
  way({ highway: 'secondary', bridge: 'yes' }, g([[lon(0.37), lat(0.3)], [lon(0.51), lat(0.3)]]));
  way({ highway: 'secondary' }, g([[lon(0.51), lat(0.3)], [lon(1.1), lat(0.3)]]));
  way({ highway: 'footway' }, g([[lon(0.05), lat(0.95)], [lon(0.45), lat(0.92)]]));
  // water: lake + river area
  way({ natural: 'water' }, g([[lon(0.6), lat(0.55)], [lon(0.95), lat(0.58)], [lon(0.92), lat(0.95)], [lon(0.62), lat(0.9)], [lon(0.6), lat(0.55)]]));
  way({ natural: 'water', water: 'river' }, box(0.4, -0.05, 0.48, 1.05));
  way({ natural: 'beach' }, box(0.56, 0.5, 0.62, 0.6));
  way({ leisure: 'park' }, box(0.0, 0.9, 0.38, 1.0));
  way({ natural: 'wood' }, box(0.0, 0.0, 0.12, 0.12));
  way({ highway: 'footway' }, g([[lon(0.02), lat(0.93)], [lon(0.36), lat(0.97)]]));
  way({ man_made: 'pier' }, g([[lon(0.62), lat(0.7)], [lon(0.75), lat(0.72)]]));
  way({ natural: 'tree_row' }, g([[lon(0.05), lat(0.2)], [lon(0.05), lat(0.5)]]));
  for (let k = 0; k < 8; k++) els.push({ type: 'node', id: id++, lon: lon(0.04 + k * 0.04), lat: lat(0.955), tags: { natural: 'tree' } });
  return { elements: els, q };
}

const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'pipe' });
await new Promise((res, rej) => {
  server.stdout.on('data', (d) => new RegExp(String(PORT)).test(d) && res());
  server.on('exit', () => rej(new Error('preview server exited (port in use?)')));
});

const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
let failed = false;
const check = (cond, msg) => { if (!cond) throw new Error(msg); };

async function generateAndWait(page) {
  // step 1 (Area) offers Next instead of Generate
  if (await page.isVisible('#footer-next')) await page.click('#footer-next');
  await page.click('#generate');
  await page.waitForFunction(() => {
    const s = document.getElementById('status');
    return /Model ready|error|failed|Could not/i.test(s.textContent) && document.getElementById('cancel').hidden;
  }, null, { timeout: 180000 });
  const status = await page.textContent('#status');
  console.log('status:', status);
  check(status.startsWith('Model ready'), 'generation failed: ' + status);
  await page.waitForTimeout(1500);
  return status;
}

async function download(page, button) {
  const [d] = await Promise.all([page.waitForEvent('download'), page.click(button)]);
  return { name: d.suggestedFilename(), bytes: readFileSync(await d.path()) };
}

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  page.on('console', (m) => m.type() === 'error' && console.log('browser error:', m.text()));
  page.on('pageerror', (e) => { console.error('pageerror', e); failed = true; });
  let overpassCalls = 0;
  // Overture is optional: with it unreachable the model must still build.
  await page.route(/overturemaps/, (route) => route.abort());
  await page.route(/overpass|interpreter/, (route) => {
    overpassCalls++;
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fixture()) });
  });

  // 1. rectangle city model
  // guided flow: step 1 with no area
  await page.goto(`http://localhost:${PORT}/`);
  check(/Step 1/.test(await page.textContent('#guide')), 'guide should start at step 1');
  check(await page.isDisabled('#footer-next'), 'Next is disabled until there is an area');
  await page.goto(`http://localhost:${PORT}/?area=${[AREA.west, AREA.south, AREA.east, AREA.north].join(',')}`);
  await page.waitForSelector('#area-card dl');
  check(/Step 2/.test(await page.textContent('#guide')), 'guide should move to step 2 once there is an area');
  check(!(await page.isVisible('#generate')), 'step 1 shows Next, not Generate');
  await page.click('#footer-next');
  check(await page.isVisible('[data-pane="model"]'), 'Next should open the Model step');
  check(/Step 3/.test(await page.textContent('#guide')), 'guide should move to step 3 after Model');
  await page.click('[data-pane="model"] [data-next="layers"]');
  await page.click('[data-pane="layers"] [data-next="frame"]');
  console.log('steps done:', await page.$$eval('.ptabs button.done', (l) => l.map((b) => b.textContent.trim())));
  await page.click('.ptabs button[data-tab="area"]');
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${outDir}/1-map.png` });
  await generateAndWait(page);
  check(/Done!/.test(await page.textContent('#guide')), 'guide should say done after generating');
  check(await page.$eval('#export-3mf', (b) => b.classList.contains('ready')), '3MF button should be highlighted');
  console.log('stats:', (await page.textContent('#stats')).replace(/\s+/g, ' '));
  if (!/Terrain data/.test(await page.textContent('#stats'))) throw new Error('missing terrain data row');
  await page.screenshot({ path: `${outDir}/2-city.png` });
  await page.click('#cam-top');
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${outDir}/3-city-top.png` });

  const m3 = await download(page, '#export-3mf');
  const xml = strFromU8(unzipSync(m3.bytes)['3D/3dmodel.model']);
  const objects = [...xml.matchAll(/<object id="\d+" name="([^"]+)"/g)].map((m) => m[1]);
  console.log('3mf:', m3.name, objects.join(' | '));
  const cfg = strFromU8(unzipSync(m3.bytes)['Metadata/model_settings.config'] ?? new Uint8Array());
  const slots = [...cfg.matchAll(/<part[\s\S]*?key="extruder" value="(\d+)"/g)].map((m) => +m[1]);
  console.log('filament slots:', slots.join(','));
  check(slots.length === objects.length - 1 && Math.max(...slots) <= 4, 'parts should be assigned to at most 4 filament slots');
  const slotOf = (name) => slots[objects.findIndex((o) => o.startsWith(name))];
  check(slotOf('Roads') !== slotOf('Water'), 'roads must not print in the water filament');
  check(slotOf('Trees') === slotOf('Parks'), 'trees should share the parks filament');
  for (const want of ['Terrain', 'Parks', 'Water', 'Roads', 'Trees', 'Buildings']) {
    check(objects.some((o) => o.startsWith(want)), '3MF missing part ' + want);
  }
  const stl = await download(page, '#export-stl');
  const tris = stl.bytes.readUInt32LE(80);
  console.log('stl:', stl.name, stl.bytes.length, 'bytes,', tris, 'triangles');
  check(stl.bytes.length === 84 + tris * 50, 'STL size mismatch');
  const zip = await download(page, '#export-zip');
  console.log('zip:', zip.name, Object.keys(unzipSync(zip.bytes)).join(', '));

  // printer: fits the width to the bed, warns when a typed width doesn't fit
  await page.click('.ptabs button[data-tab="model"]');
  await page.selectOption('#printer', 'bambu-a1mini');
  // 4 filaments: a 45 mm strip stays free for the prime tower (bed 180 - 2x5 margin - 45 = 125 mm deep)
  check((await page.inputValue('#widthMM')) === '137', 'A1 mini with prime tower should fit 137 mm, got ' + (await page.inputValue('#widthMM')));
  await page.selectOption('#filaments', '1');
  check((await page.inputValue('#widthMM')) === '170', 'A1 mini single colour should fit 170 mm, got ' + (await page.inputValue('#widthMM')));
  await page.selectOption('#filaments', '4');
  await page.fill('#widthMM', '240');
  await page.dispatchEvent('#widthMM', 'change');
  check(/Larger than the Bambu Lab A1 mini bed/.test(await page.textContent('#area-card')), 'missing bed warning');
  check(!(await page.isChecked('#fitBed')), 'typing a width should turn off fitting');
  await page.selectOption('#printer', '');
  await page.fill('#widthMM', '150');
  await page.dispatchEvent('#widthMM', 'change');

  // area size buttons resize around the centre (no automatic preview)
  await page.click('.ptabs button[data-tab="area"]');
  await page.click('#area-size button[data-km="0.5"]');
  await page.waitForTimeout(300);
  const card = (await page.textContent('#area-card')).replace(/\s+/g, ' ');
  check(/Real size ?(499|500) m/.test(card), 'area size button did not resize: ' + card.slice(0, 60));
  check(/Settings changed/.test(await page.textContent('#guide')), 'guide should say the model is out of date');
  console.log('size button + guide:', await page.textContent('#guide'));
  await page.goto(`http://localhost:${PORT}/?area=${[AREA.west, AREA.south, AREA.east, AREA.north].join(',')}`);
  await page.waitForSelector('#area-card dl');

  // 2. circle with elevation bands and a labelled frame (settings change only)
  await page.click('.ptabs button[data-tab="area"]');
  await page.click('#shape button[data-v="circle"]');
  await page.click('.ptabs button[data-tab="model"]');
  await page.selectOption('#colorMode', 'bands');
  await page.click('.ptabs button[data-tab="frame"]');
  await page.check('#frame-enabled', { force: true });
  await page.fill('#frame-label', 'Zürich Altstadt');
  await generateAndWait(page);
  await page.screenshot({ path: `${outDir}/4-circle-frame.png` });

  // 3. hexagon
  await page.click('.ptabs button[data-tab="area"]');
  await page.click('#shape button[data-v="hexagon"]');
  await generateAndWait(page);
  await page.screenshot({ path: `${outDir}/5-hexagon.png` });
  const hx = strFromU8(unzipSync((await download(page, '#export-3mf')).bytes)['3D/3dmodel.model']);
  check(/name="Frame text · F\d+ [a-z ]+"/.test(hx), 'hexagon frame text missing');
  check(/name="Elevation band 2 · F\d+ [a-z ]+"/.test(hx), 'elevation bands missing');
  console.log('overpass calls:', overpassCalls);

  // 4. every OSM server down: still a model (terrain only), with a clear note
  const down = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  await down.route(/overturemaps/, (route) => route.abort());
  await down.route(/overpass|interpreter/, (route) => route.fulfill({ status: 504, body: 'Gateway Time-out' }));
  await down.goto(`http://localhost:${PORT}/?area=${[AREA.west, AREA.south, AREA.east, AREA.north].join(',')}`);
  await down.waitForSelector('#area-card dl');
  const st = await generateAndWait(down);
  check(/terrain only/.test(st), 'OSM outage should fall back to terrain only: ' + st);
  check(!/Done!/.test(await down.textContent('#guide')), 'a terrain-only fallback must not say Done');
  check(/Only the terrain came through/.test(await down.textContent('#guide')), 'guide should explain the missing map data');
  check(!(await down.isDisabled('#export-3mf')), 'terrain-only model should still download');
  await down.close();
  console.log(failed ? 'FAILED (page errors)' : 'OK');
} catch (e) {
  console.error(e);
  failed = true;
} finally {
  await browser.close();
  server.kill();
}
process.exit(failed ? 1 : 0);
