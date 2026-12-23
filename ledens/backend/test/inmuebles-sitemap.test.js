import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createInmueblesRouter } from '../src/routes/inmuebles.js';
import { DEFAULT_SITE_URL, siteUrlFrom } from '../src/marketing/common.js';

const serve = async (opts) => {
  const app = express();
  app.use('/api/inmuebles', createInmueblesRouter(opts));
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.code }));
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/inmuebles/sitemap.xml`);
  const out = { status: res.status, type: res.headers.get('content-type'), body: await res.text() };
  server.close();
  return out;
};

test('the property sitemap lists what the public catalogue lists, on the public domain', async () => {
  const properties = { publicList: async () => [{ slug: 'mijas-diamante-44' }, { slug: 'otra' }] };
  const r = await serve({ properties, env: { PUBLIC_APP_URL: 'https://ledens.es/' } });
  assert.equal(r.status, 200);
  assert.match(r.type, /application\/xml/);
  assert.deepEqual([...r.body.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]),
    ['https://ledens.es/inmuebles/mijas-diamante-44', 'https://ledens.es/inmuebles/otra']);
});

test('with nothing published it is still a valid, empty sitemap', async () => {
  const r = await serve({ properties: { publicList: async () => [] }, env: {} });
  assert.equal(r.status, 200);
  assert.match(r.body, /<urlset [^>]*>\s*<\/urlset>/);
});

test('without PUBLIC_APP_URL the public site is https://ledens.es', () => {
  assert.equal(DEFAULT_SITE_URL, 'https://ledens.es');
  assert.equal(siteUrlFrom({}), 'https://ledens.es');
});
