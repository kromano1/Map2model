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
for (const f of walk(dist)) {
  const rel = relative(dist, f);
  if (rel === '.htaccess') continue; // WordPress handles HTTPS; keep the plugin folder plain
  files[`topoforge/app/${rel}`] = readFileSync(f);
}

const out = join(root, 'dist-wp');
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'topoforge.zip'), zipSync(files, { level: 9 }));
console.log(`dist-wp/topoforge.zip (${Object.keys(files).length} files)`);
