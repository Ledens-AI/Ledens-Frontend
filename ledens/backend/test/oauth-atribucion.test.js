import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { getPool, closePool, isDbConfigured } from '../src/db/pool.js';
import { createFlow, resolveAttribution } from '../src/marketing/atribucion.js';
import { sha256 } from '../src/marketing/cal.js';

// Atribución a través de Google y Microsoft con el recorrido real de routes/oauth.js: arrancar desde la ficha con
// `?atr=`, ir al proveedor (sin que el identificador viaje), volver al callback, ligar la atribución a la cuenta y
// recuperarla al pedir la visita. Necesita PostgreSQL real (DATABASE_URL), como oauth-google.test.js.
const skip = !isDbConfigured() && 'DATABASE_URL not set — start the local db to run these';
const SLUG = 'mijas-diamante-44';
let appServer, appBase, fake, fakeBase, userinfo;
const FOTOCASA = { utm_source: 'fotocasa', utm_medium: 'portal', utm_campaign: 'mijas_diamante_44', utm_content: 'respuesta_privada', entry_url: `/inmuebles/${SLUG}?utm_source=fotocasa`, captured_at: new Date().toISOString() };

before(async () => {
  if (skip) return;
  await runMigrations();
  await getPool().query(`INSERT INTO marketing.properties (slug, title, locality, price_eur, status) VALUES ($1, 'Test', 'Mijas', 1, 'published') ON CONFLICT (slug) DO NOTHING`, [SLUG]);
  fake = http.createServer(async (req, res) => {
    for await (const _c of req); // drain
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/token')) res.end(JSON.stringify({ access_token: 'fake-token' }));
    else if (req.url.startsWith('/userinfo')) res.end(JSON.stringify(userinfo));
    else { res.statusCode = 404; res.end('{}'); }
  });
  fake.listen(0); await once(fake, 'listening');
  fakeBase = `http://127.0.0.1:${fake.address().port}`;
  Object.assign(process.env, {
    GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', GOOGLE_REDIRECT_URI: 'http://localhost/api/auth/google/callback',
    GOOGLE_AUTH_URL: `${fakeBase}/authorize`, GOOGLE_TOKEN_URL: `${fakeBase}/token`, GOOGLE_USERINFO_URL: `${fakeBase}/userinfo`,
  });
  appServer = http.createServer(createApp()); appServer.listen(0); await once(appServer, 'listening');
  appBase = `http://127.0.0.1:${appServer.address().port}`;
});
after(async () => {
  if (appServer) await new Promise((r) => appServer.close(r));
  if (fake) await new Promise((r) => fake.close(r));
  await closePool();
});

const cookieFrom = (res, name) => res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(';')[0] || null;
const propertyId = async () => (await getPool().query('SELECT id FROM marketing.properties WHERE slug = $1', [SLUG])).rows[0].id;
const newFlow = async () => (await createFlow(getPool(), { propertyId: await propertyId(), attribution: FOTOCASA, now: new Date() })).token;
const flowRow = async (token) => (await getPool().query('SELECT user_id, oauth_state_hash FROM marketing.attribution_flows WHERE token_hash = $1', [sha256(token)])).rows[0];

test('Google from a property: the identifier follows the state to the callback, binds to the account, and the ficha recovers it with nothing in the URL', { skip }, async () => {
  const email = `atr-g-${Date.now()}@example.com`;
  try {
    const token = await newFlow();
    const start = await fetch(`${appBase}/api/auth/google?destino=inmueble.${SLUG}&atr=${token}`, { redirect: 'manual' });
    assert.equal(start.status, 302);
    const location = new URL(start.headers.get('location'));
    const state = location.searchParams.get('state');
    assert.ok(!location.href.includes(token), 'the identifier never goes to the provider');
    const stateCookie = cookieFrom(start, 'oauth_state');
    assert.ok(!stateCookie.includes(token) && !(cookieFrom(start, 'oauth_destino') || '').includes(token));
    assert.ok((await flowRow(token)).oauth_state_hash, 'tied to the attempt');
    assert.equal((await flowRow(token)).user_id, null);

    userinfo = { sub: `google-${Date.now()}`, email, email_verified: true, name: 'Gloria Google' };
    const cb = await fetch(`${appBase}/api/auth/google/callback?code=abc&state=${state}`, { redirect: 'manual', headers: { Cookie: `${stateCookie}; ${cookieFrom(start, 'oauth_destino')}` } });
    assert.equal(cb.status, 302);
    assert.equal(cb.headers.get('location'), `/inmuebles/${SLUG}#visita`, 'the return route is the fixed one, with nothing from the request');
    const uid = (await getPool().query('SELECT id FROM users WHERE email = $1', [email])).rows[0].id;
    const row = await flowRow(token);
    assert.equal(row.user_id, uid);
    assert.equal(row.oauth_state_hash, null, 'the state is spent');
    // The ficha comes back with no utm and a direct entry: the account's flow gives the original attribution.
    const a = await resolveAttribution(getPool(), { propertyId: await propertyId(), userId: uid, token: null, attribution: { entry_url: `/inmuebles/${SLUG}`, captured_at: new Date().toISOString() }, now: new Date() });
    assert.deepEqual([a.utm_source, a.utm_campaign, a.utm_content], ['fotocasa', 'mijas_diamante_44', 'respuesta_privada']);
  } finally { await getPool().query('DELETE FROM users WHERE email = $1', [email]); }
});

const attempt = async () => {
  const token = await newFlow();
  const start = await fetch(`${appBase}/api/auth/google?destino=inmueble.${SLUG}&atr=${token}`, { redirect: 'manual' });
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  return { token, state, cookies: `${cookieFrom(start, 'oauth_state')}; ${cookieFrom(start, 'oauth_destino')}` };
};
const freshFrom = (res) => {
  const back = new URL(res.headers.get('location'), 'http://x');
  assert.equal(back.pathname, '/auth');
  const redirect = back.searchParams.get('redirect');
  assert.match(redirect, new RegExp(`^/inmuebles/${SLUG}\\?atr=[A-Za-z0-9_-]{43}#visita$`));
  return { error: back.searchParams.get('error'), fresh: redirect.match(/atr=([A-Za-z0-9_-]{43})/)[1] };
};

test('Google: a forged state never binds the attribution to anyone; the person returns to /auth with a fresh identifier', { skip }, async () => {
  const { token, cookies } = await attempt();
  const forged = await fetch(`${appBase}/api/auth/google/callback?code=abc&state=otro`, { redirect: 'manual', headers: { Cookie: cookies } });
  const { error, fresh } = freshFrom(forged);
  assert.equal(error, 'google_failed');
  assert.notEqual(fresh, token);
  assert.equal((await flowRow(fresh)).user_id, null);
  assert.equal(await flowRow(token), undefined, 'the old identifier is gone');
});

test('Google: when the provider cancels, the same attribution comes back to the property so another method (email, Microsoft) keeps it', { skip }, async () => {
  const { token, state, cookies } = await attempt();
  const cancelled = await fetch(`${appBase}/api/auth/google/callback?error=access_denied&state=${state}`, { redirect: 'manual', headers: { Cookie: cookies } });
  const { error, fresh } = freshFrom(cancelled);
  assert.equal(error, 'google_cancelled');
  assert.notEqual(fresh, token);
  assert.equal((await flowRow(fresh)).oauth_state_hash, null);
  // The new identifier is a normal one: the next attempt (Microsoft or a password account) can use it.
  const uid = (await getPool().query(`INSERT INTO users (email, name) VALUES ($1, 'Test') RETURNING id`, [`atr-c-${Date.now()}@example.com`])).rows[0].id;
  try {
    const a = await resolveAttribution(getPool(), { propertyId: await propertyId(), userId: uid, token: fresh, attribution: null, now: new Date() });
    assert.equal(a.utm_source, 'fotocasa');
  } finally { await getPool().query('DELETE FROM users WHERE id = $1', [uid]); }
});

test('Google from a property without attribution behaves exactly as before', { skip }, async () => {
  const start = await fetch(`${appBase}/api/auth/google?destino=inmueble.${SLUG}`, { redirect: 'manual' });
  assert.equal(start.status, 302);
  const cancelled = await fetch(`${appBase}/api/auth/google/callback?error=access_denied`, { redirect: 'manual', headers: { Cookie: `${cookieFrom(start, 'oauth_state')}; ${cookieFrom(start, 'oauth_destino')}` } });
  assert.equal(cancelled.headers.get('location'), `/auth?error=google_cancelled&redirect=${encodeURIComponent(`/inmuebles/${SLUG}#visita`)}`);
});
