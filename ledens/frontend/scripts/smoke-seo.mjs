#!/usr/bin/env node
// Comprobación SEO contra un sitio desplegado (solo GET):
//   node scripts/smoke-seo.mjs https://ledens.es [--sin-render]
// Además de cabeceras, comprueba que cargan los /assets de cada página pública y, con
// Chromium (Playwright; si no está: npm i -g playwright), que H1, contenido y canonical
// aparecen de verdad. Con HTML 200 pero sin assets la página sale en blanco.
import { createRequire } from 'node:module';
import { PAGES, PRIVATE_PATHS, SITEMAP_PATHS } from '../src/lib/pageSeo.js';
import { DEFAULT_SITE_URL } from '../src/lib/seoMeta.js';

const base = (process.argv.slice(2).find((a) => !a.startsWith('--')) || DEFAULT_SITE_URL).replace(/\/+$/, '');
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'OK ' : 'MAL'} ${what}`); if (!ok) failed++; };
const get = async (p) => {
  const r = await fetch(base + p, { redirect: 'manual', signal: AbortSignal.timeout(15_000) });
  return { status: r.status, type: r.headers.get('content-type') || '', robots: r.headers.get('x-robots-tag') || '', body: await r.text() };
};

for (const [p, type] of [['/robots.txt', /text\/plain/], ['/sitemap.xml', /xml/], ['/api/inmuebles/sitemap.xml', /xml/]]) {
  const r = await get(p);
  check(r.status === 200 && type.test(r.type), `${p} → ${r.status} ${r.type}`);
}
for (const p of SITEMAP_PATHS) {
  const r = await get(p);
  check(r.status === 200 && !/noindex/.test(r.robots), `${p} → ${r.status}, indexable`);
}
for (const p of [...PRIVATE_PATHS.map((x) => (x === '/h' ? '/h/abc12345' : x)), '/movil/']) {
  const r = await get(p);
  check(r.status === 200 && /noindex/.test(r.robots), `${p} → ${r.status}, X-Robots-Tag: ${r.robots || '(falta)'}`);
}
const me = await get('/api/auth/me');
check(me.status === 401, `/api/auth/me sin sesión → ${me.status}`);

// Assets que pide el HTML de las páginas públicas, como navegador y como Google.
const AGENTS = {
  navegador: 'Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36',
  google: 'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36 (compatible; Google-InspectionTool/1.0;)',
};
const assets = new Set();
for (const p of SITEMAP_PATHS) {
  const { body } = await get(p);
  const refs = [...body.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  check(refs.some((a) => a.endsWith('.js')) && refs.some((a) => a.endsWith('.css')), `${p} referencia su JS y su CSS`);
  refs.forEach((a) => assets.add(a));
  if (p === '/' && !/<h1[\s>]/.test(body)) console.log('AVISO el HTML de / no trae H1, contenido ni canonical: dependen de que cargue el JavaScript');
}
for (const a of assets) {
  for (const [who, ua] of Object.entries(AGENTS)) {
    const r = await fetch(base + a, { redirect: 'manual', headers: { 'user-agent': ua }, signal: AbortSignal.timeout(30_000) });
    const type = r.headers.get('content-type') || '';
    const size = (await r.arrayBuffer()).byteLength;
    const expected = a.endsWith('.js') ? /javascript/ : a.endsWith('.css') ? /text\/css/ : /^(?!text\/html)/;
    check(r.status === 200 && expected.test(type) && size > 0, `${a} (${who}) → ${r.status} ${type}, ${size} bytes`);
  }
}
const gone = await get('/assets/no-existe.js');
check(gone.status === 404, `/assets/no-existe.js → ${gone.status} (un asset que falta no debe devolver la portada)`);

// Renderizado efectivo. Googlebot no guarda preferencias y se presenta en en-US: sin elección
// guardada las páginas públicas deben salir en español con cualquier navegador.
async function render() {
  let chromium;
  try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch {
    check(false, 'renderizado: falta Playwright (npm i -g playwright, con NODE_PATH; o --sin-render)');
    return;
  }
  const proxy = process.env.HTTPS_PROXY && base.startsWith('https:') ? { server: process.env.HTTPS_PROXY } : undefined;
  const browser = await chromium.launch({ proxy });
  try {
    for (const [p, locale] of [...SITEMAP_PATHS.map((x) => [x, 'en-US']), ['/', 'es-ES']]) {
      const context = await browser.newContext({ locale, userAgent: AGENTS.google, viewport: { width: 412, height: 915 } });
      const page = await context.newPage();
      const problems = [];
      const isAsset = (url) => new URL(url).pathname.startsWith('/assets/');
      page.on('pageerror', (e) => problems.push(e.message));
      page.on('requestfailed', (r) => { if (isAsset(r.url())) problems.push(`no carga ${r.url()}`); });
      page.on('response', (r) => { if (isAsset(r.url()) && r.status() >= 400) problems.push(`${r.status()} ${r.url()}`); });
      let seen = {};
      try {
        await page.goto(base + p, { waitUntil: 'load', timeout: 45_000 });
        await page.locator('h1').first().waitFor({ timeout: 15_000 });
        await page.locator('link[rel="canonical"]').waitFor({ state: 'attached', timeout: 15_000 });
      } catch (e) { problems.push(e.message.split('\n')[0]); }
      try {
        seen = await page.evaluate(() => ({
          h1: document.querySelector('h1')?.innerText.trim() || '',
          lang: document.documentElement.lang,
          title: document.title,
          description: document.querySelector('meta[name="description"]')?.content || '',
          chars: document.getElementById('root')?.innerText.trim().length || 0,
          canonical: [...document.querySelectorAll('link[rel="canonical"]')].map((l) => l.href),
          styled: document.styleSheets.length > 0 && [...document.styleSheets].some((s) => s.href?.includes('/assets/')),
        }));
      } catch (e) { problems.push(e.message.split('\n')[0]); }
      const at = `${p} [${locale}]`;
      check(seen.lang === 'es', `${at} en español: <html lang="${seen.lang || ''}">`);
      if (PAGES[p]) check(seen.title === PAGES[p].es[0] && seen.description === PAGES[p].es[1], `${at} título y descripción en español: ${seen.title}`);
      check(!!seen.h1, `${at} H1: ${JSON.stringify(seen.h1?.replace(/\s+/g, ' ') || '')}`);
      check(seen.chars > 200, `${at} contenido: ${seen.chars || 0} caracteres`);
      check(seen.canonical?.length === 1 && seen.canonical[0] === DEFAULT_SITE_URL + p, `${at} canonical: ${seen.canonical?.join(', ') || '(falta)'}`);
      check(seen.styled && !problems.length, `${at} CSS aplicado y sin errores${problems.length ? `: ${problems.join(' | ')}` : ''}`);
      await context.close();
    }
  } finally {
    await browser.close();
  }
}
if (!process.argv.includes('--sin-render')) await render();

console.log(failed ? `${failed} comprobaciones fallan` : 'Todo correcto');
process.exit(failed ? 1 : 0);
