#!/usr/bin/env node
// Comprobación SEO contra un sitio desplegado (solo GET):
//   node scripts/smoke-seo.mjs https://ledens.es
import { PRIVATE_PATHS, SITEMAP_PATHS } from '../src/lib/pageSeo.js';

const base = (process.argv[2] || 'https://ledens.es').replace(/\/+$/, '');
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
console.log(failed ? `${failed} comprobaciones fallan` : 'Todo correcto');
process.exit(failed ? 1 : 0);
