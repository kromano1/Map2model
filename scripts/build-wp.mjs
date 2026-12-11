// Package the WordPress plugin: wordpress/topoforge/* + the built app (dist/)
// under topoforge/app/, zipped to dist-wp/topoforge.zip.
//   npm run build:wp

import { readFileSync, readdirSync, statSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { zipSync } from 'fflate';

const root = new URL('..', import.meta.url).pathname;
const dist = join(root, 'dist');
if (!existsSync(join(dist, 'index.html'))) throw new Error('Run "vite build" first (dist/index.html missing).');

const files = {};
const walk = (dir) => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));

for (const f of walk(join(root, 'wordpress/topoforge'))) {
  files[`topoforge/${relative(join(root, 'wordpress/topoforge'), f)}`] = readFileSync(f);
}
const SKIP = new Set(['.htaccess', 'robots.txt', 'sitemap.xml']); // the WordPress site has its own
for (const f of walk(dist)) {
  const rel = relative(dist, f);
  if (SKIP.has(rel)) continue;
  let data = readFileSync(f);
  if (rel === 'index.html') {
    // the embedded copy must not compete with the WordPress page in search results
    let html = data.toString('utf8')
      .replace(/<meta name="robots"[^>]*>/, '<meta name="robots" content="noindex, follow" />')
      .split('\n').filter((l) => !/rel="canonical"|property="og:url"/.test(l)).join('\n');
    data = Buffer.from(html, 'utf8');
  }
  files[`topoforge/app/${rel}`] = data;
}
// no directory listings of the plugin's folders
const silence = Buffer.from('<?php\n// Silence is golden.\n');
for (const dir of ['topoforge/', 'topoforge/app/', 'topoforge/app/assets/']) files[`${dir}index.php`] ??= silence;

const out = join(root, 'dist-wp');
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'topoforge.zip'), zipSync(files, { level: 9 }));
console.log(`dist-wp/topoforge.zip (${Object.keys(files).length} files)`);
