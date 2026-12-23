import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DEFAULT_SITE_URL, buildListingSeo, renderHeadTags } from '../src/lib/seoMeta.js';
import { PAGES, PRIVATE_PATHS, SERVICE_SLUGS, SITEMAP_PATHS, buildPageSeo, buildSitemap, isPrivatePath, routeKind } from '../src/lib/pageSeo.js';
import { SERVICIOS } from '../src/data/servicios.js';

test('the canonical domain is https://ledens.es, without www', () => {
  assert.equal(DEFAULT_SITE_URL, 'https://ledens.es');
  assert.equal(buildListingSeo('es').canonical, 'https://ledens.es/inmuebles');
});

test('every service page has its own metadata', () => {
  assert.deepEqual(SERVICE_SLUGS, SERVICIOS.map((s) => s.slug));
  for (const slug of SERVICE_SLUGS) assert.ok(PAGES[`/servicios/${slug}`], slug);
});

for (const lang of ['es', 'en']) {
  test(`titles and descriptions are unique and of a sensible length (${lang})`, () => {
    const all = Object.keys(PAGES).map((p) => buildPageSeo(p, lang));
    assert.equal(new Set(all.map((s) => s.title)).size, all.length);
    assert.equal(new Set(all.map((s) => s.description)).size, all.length);
    for (const s of all) {
      assert.ok(s.title.length <= 80, s.title);
      assert.ok(s.description.length >= 50 && s.description.length <= 160, `${s.description.length}: ${s.description}`);
    }
  });
}

test('each page is canonical to itself, trailing slash or not', () => {
  assert.equal(buildPageSeo('/', 'es').canonical, 'https://ledens.es/');
  assert.equal(buildPageSeo('/index.html', 'es').canonical, 'https://ledens.es/');
  assert.equal(buildPageSeo('/servicios/pladur/', 'es').canonical, 'https://ledens.es/servicios/pladur');
  assert.match(renderHeadTags(buildPageSeo('/terminos', 'es')), /<link rel="canonical" href="https:\/\/ledens\.es\/terminos" \/>/);
});

test('routes are classified: public, own metadata, private and unknown', () => {
  assert.equal(routeKind('/cookies'), 'page');
  assert.equal(routeKind('/inmuebles/mijas-diamante-44'), 'own');
  for (const p of [...PRIVATE_PATHS, '/h/abc12345', '/plataforma/', '/auth/']) assert.equal(routeKind(p), 'private', p);
  for (const p of ['/no-existe', '/servicios/nada', '/authx']) assert.equal(routeKind(p), 'unknown', p);
});

test('the sitemap lists public pages only', () => {
  const xml = buildSitemap();
  const locs = [...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]);
  assert.deepEqual(locs, SITEMAP_PATHS.map((p) => `https://ledens.es${p}`));
  assert.ok(SITEMAP_PATHS.every((p) => !isPrivatePath(p)));
});

test('index.html carries the landing page metadata (what is read without JavaScript)', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const [title, description] = PAGES['/'].es;
  assert.ok(html.includes(`<title>${title}</title>`));
  assert.ok(html.includes(`<meta name="description" content="${description}" />`));
});

test('no page metadata promises a quote or a start within hours', () => {
  assert.doesNotMatch(JSON.stringify(PAGES), /(24|48) ?h/);
});
