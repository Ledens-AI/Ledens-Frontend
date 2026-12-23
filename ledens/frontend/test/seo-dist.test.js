// Revisa lo construido en dist/. Se salta si no hay build (`npm run build` antes).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SITEMAP_PATHS } from '../src/lib/pageSeo.js';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const opts = { skip: fs.existsSync(path.join(dist, 'index.html')) ? false : 'no hay dist/' };
const read = (p) => fs.readFileSync(path.join(dist, p), 'utf8');

test('the build ships robots.txt, sitemap.xml and the SWA config', opts, () => {
  assert.match(read('robots.txt'), /Sitemap: https:\/\/ledens\.es\/sitemap\.xml/);
  const locs = [...read('sitemap.xml').matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]);
  assert.deepEqual(locs, SITEMAP_PATHS.map((p) => `https://ledens.es${p}`));
  assert.ok(JSON.parse(read('staticwebapp.config.json')).routes.length > 0);
});

test('the fallback page carries no canonical nor noindex (it serves every route)', opts, () => {
  const html = read('index.html');
  assert.doesNotMatch(html, /rel="canonical"|name="robots"/);
  assert.match(html, /www\.ledens\.es/);
});

test('the pre-rendered listing is canonical on ledens.es', opts, () => {
  assert.match(read('inmuebles/index.html'), /<link rel="canonical" href="https:\/\/ledens\.es\/inmuebles" \/>/);
});

test('the public site has no empty links left', () => {
  const dir = fileURLToPath(new URL('../src/components/', import.meta.url));
  for (const f of fs.readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.jsx') && !f.startsWith('plataforma'))) {
    assert.doesNotMatch(fs.readFileSync(path.join(dir, f), 'utf8'), /href="#"/, f);
  }
});
