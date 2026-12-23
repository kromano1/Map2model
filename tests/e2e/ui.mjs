// UI regression test: things that broke once and are easy to break again.
//   npm run e2e:ui
// Every outside service is stubbed, so it runs offline.

import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';

const { chromium } = createRequire(import.meta.url)('playwright');
const PORT = 4318;
const BASE = `http://localhost:${PORT}/`;
const AREA = '8.535,47.370,8.548,47.378';

const place = (name, lat, lon, osm_value, osm_key = 'place') => ({
  geometry: { coordinates: [lon, lat] },
  properties: { name, osm_key, osm_value, country: 'Testland', extent: [lon - 0.02, lat + 0.01, lon + 0.02, lat - 0.01] },
});
const PLACES = {
  peakton: place('Peakton', 46.5, 8.1, 'peak', 'natural'),
  cityville: place('Cityville', 47.37, 8.54, 'city'),
  townsend: place('Townsend', 47.5, 8.7, 'town'),
};

const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'pipe' });
await new Promise((res, rej) => {
  server.stdout.on('data', (d) => new RegExp(String(PORT)).test(d) && res());
  server.on('exit', () => rej(new Error('preview server exited (port in use?)')));
});
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });

let bad = 0;
const check = (ok, what, got = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${!ok && got !== '' ? ` (got: ${got})` : ''}`);
  if (!ok) bad++;
};

const geometry = (pts) => pts.map(([lon, lat]) => ({ lon, lat }));
const OSM = { elements: [
  { type: 'way', id: 1, tags: { building: 'yes', height: '20' }, geometry: geometry([[8.540, 47.373], [8.541, 47.373], [8.541, 47.374], [8.540, 47.374], [8.540, 47.373]]) },
  { type: 'way', id: 2, tags: { highway: 'primary' }, geometry: geometry([[8.53, 47.372], [8.55, 47.372]]) },
  { type: 'way', id: 3, tags: { leisure: 'park' }, geometry: geometry([[8.543, 47.374], [8.546, 47.374], [8.546, 47.377], [8.543, 47.377], [8.543, 47.374]]) },
  { type: 'node', id: 4, lon: 8.5445, lat: 47.3755, tags: { natural: 'tree' } },
] };

async function open(query = '', { osmDelay = 0, context, viewport = { width: 1300, height: 850 } } = {}) {
  const ctx = context ?? await browser.newContext({ viewport, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => check(false, 'no page errors', e.message));
  await page.route(/^https:/, async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'photon.komoot.io') {
      const q = url.searchParams.get('q').toLowerCase();
      return route.fulfill({ json: { features: Object.entries(PLACES).filter(([k]) => k.startsWith(q)).map(([, v]) => v) } });
    }
    if (/overpass|interpreter/.test(url.href)) {
      await new Promise((r) => setTimeout(r, osmDelay));
      return route.fulfill({ json: OSM }).catch(() => {});
    }
    return route.abort();
  });
  await page.goto(BASE + query);
  return page;
}
const settings = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('topoforge') ?? 'null')?.settings ?? null);
const tab = (page, name) => page.click(`.ptabs button[data-tab="${name}"]`);
const text = async (page, sel) => (await page.textContent(sel)).replace(/\s+/g, ' ').trim();
async function search(page, q) {
  await tab(page, 'area');
  await page.fill('#search-q', q);
  await page.waitForSelector('#search-results li[role=option]');
  await page.press('#search-q', 'Enter');
  await page.waitForTimeout(300);
}
async function flatTerrain(page) {
  await tab(page, 'model');
  await page.uncheck('#elevation', { force: true });
}
async function build(page) {
  if (await page.isVisible('#footer-next')) await page.click('#footer-next');
  await page.click('#generate');
  await page.waitForFunction(() => document.getElementById('cancel').hidden && /ready|error|fail|could not/i.test(document.getElementById('status').textContent), null, { timeout: 90000 });
}

// independent groups, run at the same time
const groups = [
  async () => {
    // --- area size buttons ---
    let page = await open(`?area=${AREA}`);
    await page.waitForSelector('#area-card dl');
    await page.click('#area-size button[data-km="2"]');
    await page.click('#area-size button[data-km="best"]');
    await page.waitForTimeout(300);
    check(!/NaN/.test(await text(page, '#area-card')) && !/NaN/.test(page.url()), '"Best" keeps a valid area', await text(page, '#area-card'));
    check(await page.$eval('#area-size button[data-km="best"]', (b) => b.classList.contains('active')), '"Best" is shown as selected');

    // --- presets do not leak from one kind of place into the next ---
    await search(page, 'peakton');
    await tab(page, 'frame');
    check(await page.isChecked('#frame-enabled'), 'mountain search turns the frame on');
    await search(page, 'cityville');
    await tab(page, 'frame');
    check(!(await page.isChecked('#frame-enabled')), 'city after mountain: frame off again');
    await tab(page, 'model');
    check((await page.inputValue('#colorMode')) === 'single', 'city after mountain: single terrain colour');
    await search(page, 'townsend');
    await search(page, 'cityville');
    await tab(page, 'layers');
    const roadScale = await page.$$eval('#layers label', (l) => l.find((x) => /Width scale/.test(x.textContent)).querySelector('input').value);
    check(roadScale === '1', 'city after town: road width back to normal', roadScale);
  },
  async () => {
    // --- freshness of the model ---
    let page = await open(`?area=${AREA}`);
    await page.waitForSelector('#area-card dl');
    await flatTerrain(page);
    await build(page);
    check(/Done!/.test(await text(page, '#guide')), 'finished model says Done', await text(page, '#guide'));
    await tab(page, 'layers');
    await page.$eval('#layers .lyr:nth-child(2) input[type=color]', (c) => { c.value = '#aa3322'; c.dispatchEvent(new Event('input', { bubbles: true })); });
    await tab(page, 'model');
    await page.selectOption('#slicer', 'generic');
    await page.selectOption('#filaments', '3');
    check(/Done!/.test(await text(page, '#guide')), 'colours, slicer and filament count do not need a rebuild', await text(page, '#guide'));
    await tab(page, 'layers');
    const trees = page.locator('#layers .lyr', { hasText: 'Tree style' }).locator('.head input[type=checkbox]');
    await trees.uncheck({ force: true });
    check(/Done!/.test(await text(page, '#guide')), 'switching trees off does not need a rebuild', await text(page, '#guide'));
    await trees.check({ force: true });
    const paths = page.locator('#layers label', { hasText: 'Include footpaths' }).locator('input');
    await paths.check({ force: true });
    check(/Settings changed/.test(await text(page, '#guide')), 'a layer option asks for a rebuild', await text(page, '#guide'));
  },
  async () => {
    // --- changing settings while it builds ---
    let page = await open(`?area=${AREA}`, { osmDelay: 2500 });
    await page.waitForSelector('#area-card dl');
    await flatTerrain(page);
    await page.click('#generate');
    await page.waitForTimeout(300);
    await page.fill('#baseMM', '6');
    await page.dispatchEvent('#baseMM', 'change');
    await page.waitForFunction(() => /Model ready/.test(document.getElementById('status').textContent), null, { timeout: 60000 });
    await page.waitForTimeout(200);
    check(/Settings changed/.test(await text(page, '#guide')), 'settings changed mid-build: not Done', await text(page, '#guide'));

    // --- drawing interrupted ---
    page = await open();
    await page.click('#draw');
    const box = await page.locator('#map').boundingBox();
    await page.mouse.move(box.x + 300, box.y + 300);
    await page.mouse.down();
    await page.mouse.move(box.x + 400, box.y + 380, { steps: 4 });
    await page.keyboard.press('Escape');
    await page.mouse.move(box.x + 500, box.y + 480, { steps: 4 });
    check((await page.$$eval('#map .leaflet-overlay-pane path', (l) => l.length)) === 0, 'Escape removes a half-drawn area');
    await page.mouse.up();
    await page.waitForTimeout(200);
    check(!/area=/.test(page.url()), 'Escape cancels drawing', page.url());
  },
  async () => {
    // --- settings are remembered; the automatic label still follows the search ---
    let page = await open();
    await search(page, 'cityville');
    await tab(page, 'model');
    await page.selectOption('#printer', 'bambu-p2s');
    await tab(page, 'layers');
    await page.locator('#layers .lyr', { hasText: 'Tree style' }).locator('.head input[type=checkbox]').uncheck({ force: true });
    await page.waitForTimeout(600);
    const again = await open('', { context: page.context() });
    check((await again.inputValue('#printer')) === 'bambu-p2s', 'printer is remembered next visit');
    await search(again, 'townsend');
    check((await settings(again).catch(() => null)) !== null, 'settings are stored');
    check((await again.inputValue('#frame-label')) === 'TOWNSEND', 'automatic label follows the new search', await again.inputValue('#frame-label'));
    await search(page, 'cityville');
    await page.waitForTimeout(200);
    check((await settings(page)).layers.trees === false || !(await page.locator('#layers .lyr', { hasText: 'Tree style' }).locator('.head input[type=checkbox]').isChecked()), 'searching the same kind of place keeps switched-off layers off');

    // --- share link ---
    await tab(page, 'model');
    await page.selectOption('#printStyle', 'flat');
    check(!(await page.isVisible('#elevation + span')), 'flat style hides the terrain settings');
    await page.click('#share');
    await page.waitForTimeout(300);
    const link = await page.evaluate(() => navigator.clipboard.readText());
    check(/area=.*#s=/.test(link), 'share link has the area and settings', link);
    const friend = await open(link.slice(BASE.length));
    check((await friend.inputValue('#printStyle')) === 'flat', 'share link brings the settings');
    check((await friend.inputValue('#printer')) === '', 'share link leaves the printer alone');
    check(!/#s=/.test(friend.url()), 'settings leave the address bar once applied', friend.url());
  },
  async () => {
    // --- flat style build, estimate, picture ---
    let page = await open(`?area=${AREA}`);
    await flatTerrain(page);
    await tab(page, 'model');
    await page.selectOption('#printStyle', 'flat');
    await build(page);
    check(/filament changes/.test(await text(page, '#changes')), 'filament changes are estimated', await text(page, '#changes'));
    const n = parseInt((await text(page, '#changes b')).replace(/\D/g, ''), 10);
    check(n > 0 && n < 40, 'flat style needs few filament changes', n);
    const dot = (part) => page.locator('#legend label', { hasText: part }).locator('.slot').evaluate((e) => e.style.background);
    check((await dot('Trees')) === (await dot('Parks')), 'trees and parks share a filament');
    await page.selectOption('#filaments', '16');
    check((await dot('Trees')) !== (await dot('Parks')), 'with enough filaments every part has its own colour');
    const [pic] = await Promise.all([page.waitForEvent('download'), page.click('#snapshot')]);
    check(/\.png$/.test(pic.suggestedFilename()), 'picture is saved', pic.suggestedFilename());
    if (process.argv[2]) await page.screenshot({ path: `${process.argv[2]}/flat.png` });

    // --- phone widths: nothing sticks out sideways, with a model on screen ---
    for (const width of [390, 360, 320]) {
      await page.setViewportSize({ width, height: 740 });
      await page.click('.tabs > button[data-view="preview"]');
      const tools = await page.locator('#snapshot').boundingBox();
      // the map view: software 3D rendering makes every click slow
      await page.click('.tabs > button[data-view="map"]');
      let over = 0;
      for (const name of ['area', 'layers', 'frame', 'model']) {
        await tab(page, name);
        over = Math.max(over, await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth));
      }
      check(over <= 0 && tools.x + tools.width <= width, `fits a ${width} px wide phone`, `${over} px over, last button ends at ${Math.round(tools.x + tools.width)}`);
    }

    // --- date line ---
    page = await open('?area=179.99,-16.9,179.999,-16.89');
    await page.focus('.area-handle.move');
    for (let k = 0; k < 6; k++) await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(200);
    check(/date line/.test(await text(page, '#area-card')) && await page.isDisabled('#generate'), 'area across the date line is explained', await text(page, '#area-card'));

    // --- bad GPX after a good one ---
    const gpx = (d) => ({ name: 'a.gpx', mimeType: 'application/gpx+xml', buffer: Buffer.from(d) });
    await page.setInputFiles('#gpx', gpx('<gpx><trk><trkseg><trkpt lat="47.371" lon="8.536"/><trkpt lat="47.376" lon="8.546"/></trkseg></trk></gpx>'));
    await page.waitForTimeout(300);
    await page.setInputFiles('#gpx', gpx('not xml'));
    await page.waitForTimeout(300);
    const lines = await page.$$eval('#map .leaflet-overlay-pane path', (l) => l.filter((p) => p.getAttribute('stroke-width') === '4').length);
    const kept = await page.isVisible('#gpx-tools') || !(await page.$eval('#gpx-tools', (e) => e.hidden));
    check((lines === 1) === kept, 'map and panel agree about the GPX route after a bad file', `lines ${lines}, tools ${kept}`);
  },
];

try {
  const done = await Promise.allSettled(groups.map((g) => g()));
  for (const d of done) if (d.status === 'rejected') { console.error(d.reason); bad++; }
} catch (e) {
  console.error(e);
  bad++;
} finally {
  await browser.close();
  server.kill();
}
console.log(bad ? `${bad} FAILED` : 'OK');
process.exit(bad ? 1 : 0);
