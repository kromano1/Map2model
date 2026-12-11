import { defineConfig } from 'vite';

// Your site's public address, for search engines and link previews:
//   SITE_URL=https://www.example.com npm run build
// It fills in the canonical URL, og:url / og:image (social previews need
// absolute URLs) and the sitemap. Without it the build still works anywhere,
// with those absolute-only tags left out.
const SITE_URL = (process.env.SITE_URL ?? '').trim().replace(/\/+$/, '');
if (SITE_URL && !/^https?:\/\/[^\s"'<>]+$/.test(SITE_URL)) throw new Error(`SITE_URL must look like https://www.example.com (got "${SITE_URL}")`);

function seo() {
  return {
    name: 'topoforge-seo',
    transformIndexHtml(html) {
      if (SITE_URL) return html.replaceAll('%SITE_URL%', SITE_URL);
      return html
        .split('\n')
        .filter((l) => !/rel="canonical"|property="og:url"|"url": "%SITE_URL%/.test(l))
        .join('\n')
        .replaceAll('%SITE_URL%/', '');
    },
    generateBundle() {
      const robots = ['User-agent: *', 'Allow: /', ''];
      if (SITE_URL) robots.push(`Sitemap: ${SITE_URL}/sitemap.xml`, '');
      this.emitFile({ type: 'asset', fileName: 'robots.txt', source: robots.join('\n') });
      if (SITE_URL) {
        const today = new Date().toISOString().slice(0, 10);
        this.emitFile({
          type: 'asset',
          fileName: 'sitemap.xml',
          source: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${SITE_URL}/</loc><lastmod>${today}</lastmod><changefreq>monthly</changefreq><priority>1.0</priority></url>\n</urlset>\n`,
        });
      }
    },
  };
}

// Relative base so the build can be hosted from any sub-path (e.g. GitHub Pages).
export default defineConfig({
  base: './',
  plugins: [seo()],
  build: { chunkSizeWarningLimit: 1500 },
});
