import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { publishedProperties } from './src/data/inmuebles.js';
import { DEFAULT_SITE_URL, buildListingSeo, buildPropertySeo, propertyPath, renderPageHtml } from './src/lib/seoMeta.js';

// WhatsApp, Facebook y Google no ejecutan JavaScript: para que un enlace a un inmueble se
// vea bien al compartirlo, el build escribe dist/inmuebles[/<slug>]/index.html con título,
// descripción, canonical, Open Graph y datos estructurados YA en el <head> (la web React
// arranca igual sobre ese HTML). También añade a staticwebapp.config.json la regla que
// sirve cada ruta con su HTML, y deja los demás ficheros como están.
function prerenderInmuebles() {
  let outDir;
  return {
    name: 'ledens-prerender-inmuebles',
    apply: 'build',
    configResolved(cfg) { outDir = path.resolve(cfg.root, cfg.build.outDir); },
    closeBundle() {
      const siteUrl = (process.env.VITE_PUBLIC_SITE_URL || DEFAULT_SITE_URL).replace(/\/$/, '');
      const indexFile = path.join(outDir, 'index.html');
      if (!fs.existsSync(indexFile)) return;
      const html = fs.readFileSync(indexFile, 'utf8');
      const pages = [{ route: '/inmuebles', seo: buildListingSeo('es', siteUrl) }];
      for (const p of publishedProperties()) pages.push({ route: propertyPath(p.slug), seo: buildPropertySeo(p, 'es', siteUrl) });
      for (const { route, seo } of pages) {
        const dir = path.join(outDir, route);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'index.html'), renderPageHtml(html, seo));
      }
      const cfgFile = path.join(outDir, 'staticwebapp.config.json');
      if (fs.existsSync(cfgFile)) {
        const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
        const rules = pages.map(({ route }) => ({ route, rewrite: `${route}/index.html`, headers: { 'cache-control': 'no-cache' } }));
        cfg.routes = [...rules, ...(cfg.routes || []).filter((r) => !rules.some((x) => x.route === r.route))];
        fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2) + '\n');
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), prerenderInmuebles()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.VITE_API_PROXY || 'http://localhost:4000',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
