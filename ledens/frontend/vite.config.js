import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_SITE_URL, buildListingSeo, renderPageHtml } from './src/lib/seoMeta.js';
import { buildSitemap } from './src/lib/pageSeo.js';
import { scriptPrecarga } from './src/lib/precarga.js';
import { SERVICIOS } from './src/data/servicios.js';

// La foto principal de la portada y de cada servicio se pide desde el HTML, sin esperar al JavaScript.
function precargaFotoPrincipal() {
  const paginas = {
    '/': { clave: 'tilos19', uso: 'portada' }, // la primera del carrusel (Carousel.jsx)
    ...Object.fromEntries(SERVICIOS.map((s) => [`/servicios/${s.slug}`, { clave: s.hero.imgKey, uso: 'servicio' }])),
  };
  return {
    name: 'ledens-precarga-foto',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, { bundle }) {
        const publicados = Object.values(bundle).filter((f) => f.type === 'asset');
        const fichero = (nombre) => {
          const [base, ext] = nombre.split('.');
          const re = new RegExp(`^assets/${base}-[\\w-]{8}\\.${ext}$`);
          const f = publicados.find((x) => re.test(x.fileName));
          if (!f) throw new Error(`Falta la foto ${nombre} en el build`);
          return `/${f.fileName}`;
        };
        return [{ tag: 'script', children: scriptPrecarga(paginas, fichero), injectTo: 'head' }];
      },
    },
  };
}

// Inmuebles. Las fichas de cada inmueble YA NO se pre-generan en el build: se administran
// desde el panel y cambian sin desplegar, así que su título, Open Graph y datos
// estructurados los sirve el backend (GET /api/inmuebles/seo/:slug) con datos al día.
//
// El build solo escribe dist/inmuebles/index.html (el LISTADO, que es estático) y, de forma
// OPCIONAL, la regla de Static Web Apps que envía /inmuebles/* al backend para que
// WhatsApp, Facebook o Google (que no ejecutan JavaScript) vean cada ficha con sus
// metadatos actuales. Se activa con VITE_SEO_REWRITE=true una vez comprobado que el SWA
// enlazado acepta esa reescritura (ver ledens/backend/INMUEBLES.md, «SEO dinámico»); sin
// ella la web sigue funcionando y los metadatos los aplica el navegador (useSeo).
function inmueblesSeo() {
  let outDir;
  return {
    name: 'ledens-inmuebles-seo',
    apply: 'build',
    configResolved(cfg) { outDir = path.resolve(cfg.root, cfg.build.outDir); },
    closeBundle() {
      const siteUrl = (process.env.VITE_PUBLIC_SITE_URL || DEFAULT_SITE_URL).replace(/\/$/, '');
      const indexFile = path.join(outDir, 'index.html');
      if (!fs.existsSync(indexFile)) return;
      // Páginas estáticas; robots.txt (public/) apunta también al de inmuebles, que sirve el backend.
      fs.writeFileSync(path.join(outDir, 'sitemap.xml'), buildSitemap(siteUrl));
      const html = fs.readFileSync(indexFile, 'utf8');
      const dir = path.join(outDir, 'inmuebles');
      fs.mkdirSync(dir, { recursive: true });
      // El listado se sirve SIEMPRE desde index.html con sus metadatos; el rewrite dinámico va después.
      fs.writeFileSync(path.join(dir, 'index.html'), renderPageHtml(html, buildListingSeo('es', siteUrl)));
      const cfgFile = path.join(outDir, 'staticwebapp.config.json');
      if (!fs.existsSync(cfgFile)) return;
      const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
      const rules = [{ route: '/inmuebles', rewrite: '/inmuebles/index.html', headers: { 'cache-control': 'no-cache' } }];
      if (process.env.VITE_SEO_REWRITE === 'true') {
        rules.push({ route: '/inmuebles/*', rewrite: '/api/inmuebles/seo', headers: { 'cache-control': 'no-cache' } });
      }
      cfg.routes = [...rules, ...(cfg.routes || []).filter((r) => !rules.some((x) => x.route === r.route))];
      fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2) + '\n');
    },
  };
}

export default defineConfig({
  plugins: [react(), precargaFotoPrincipal(), inmueblesSeo()],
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
