import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import cookieParser from 'cookie-parser';
// Where a Google / Microsoft login started outside /auth comes back to
// (routes/oauth.js, `?destino=`): the fixed values only, never a URL from the
// request. No database: only the start and the cancelled callback are run,
// which never reach it (the full callback is in oauth-mobile.test.js).
let server, base;
const saved = { ...process.env };
const cookies = (r) => r.headers.getSetCookie();
const cookie = (r, name) => cookies(r).find((c) => c.startsWith(`${name}=`))?.split(';')[0];
const cleared = (r, name) => cookies(r).some((c) => c.startsWith(`${name}=;`));

before(async () => {
  Object.assign(process.env, {
    DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none', // only checked to be set; never connected to here
    GOOGLE_CLIENT_ID: 'g-id', GOOGLE_CLIENT_SECRET: 'g-secret', GOOGLE_REDIRECT_URI: 'http://127.0.0.1/api/auth/google/callback',
  });
  const { default: oauth } = await import('../src/routes/oauth.js');
  const app = express();
  app.use(cookieParser());
  app.use('/api/auth', oauth);
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api/auth`;
});
after(() => { server?.close(); process.env = saved; });

test('?destino=obra: the login comes back to the shared obra page, also when cancelled', async () => {
  const start = await fetch(`${base}/google?destino=obra`, { redirect: 'manual', headers: { Cookie: 'ledens_invitacion=abandoned' } });
  assert.equal(start.status, 302);
  assert.match(start.headers.get('location'), /^https:\/\/accounts\.google\.com\//);
  const dest = cookie(start, 'oauth_destino');
  assert.equal(dest, 'oauth_destino=obra');
  assert.ok(cleared(start, 'ledens_invitacion'), 'an invitation attempt left in the browser cannot take over this login');
  const cancelled = await fetch(`${base}/google/callback?error=access_denied`, { redirect: 'manual', headers: { Cookie: dest } });
  assert.equal(cancelled.headers.get('location'), '/obra-compartida?error=google_cancelled');
  assert.ok(cleared(cancelled, 'oauth_destino'));
  const forged = await fetch(`${base}/google/callback?code=x&state=y`, { redirect: 'manual', headers: { Cookie: dest } });
  assert.equal(forged.headers.get('location'), '/obra-compartida?error=google_failed', 'no state cookie: refused before anything else');
});

test('?destino=movil keeps working; anything else is not a destination', async () => {
  const movil = await fetch(`${base}/google?destino=movil`, { redirect: 'manual' });
  assert.equal(cookie(movil, 'oauth_destino'), 'oauth_destino=movil');
  assert.ok(!cleared(movil, 'ledens_invitacion'));
  const cancelled = await fetch(`${base}/google/callback?error=access_denied`, { redirect: 'manual', headers: { Cookie: 'oauth_destino=movil' } });
  assert.equal(cancelled.headers.get('location'), '/movil/acceso?error=google_cancelled');
  for (const value of ['https://evil.example', '/obra-compartida', 'toString', '__proto__']) {
    const r = await fetch(`${base}/google?destino=${encodeURIComponent(value)}`, { redirect: 'manual' });
    assert.ok(cleared(r, 'oauth_destino'), `«${value}» is not a destination`);
  }
  const cb = await fetch(`${base}/google/callback?error=access_denied`, { redirect: 'manual', headers: { Cookie: 'oauth_destino=toString' } });
  assert.equal(cb.headers.get('location'), '/auth?error=google_cancelled', 'a forged cookie value goes to /auth');
});

test('?destino=inmueble.<slug>: a login started from a property comes back to its visit section, also when cancelled', async () => {
  const start = await fetch(`${base}/google?destino=inmueble.mijas-diamante-44`, { redirect: 'manual', headers: { Cookie: 'ledens_invitacion=abandoned' } });
  assert.equal(start.status, 302);
  const dest = cookie(start, 'oauth_destino');
  assert.equal(dest, 'oauth_destino=inmueble.mijas-diamante-44');
  assert.ok(cleared(start, 'ledens_invitacion'), 'an invitation attempt left in the browser cannot take over this login');
  const cancelled = await fetch(`${base}/google/callback?error=access_denied`, { redirect: 'manual', headers: { Cookie: dest } });
  assert.equal(cancelled.headers.get('location'), `/auth?error=google_cancelled&redirect=${encodeURIComponent('/inmuebles/mijas-diamante-44#visita')}`);
  assert.ok(cleared(cancelled, 'oauth_destino'));
  // Solo un slug de inmueble: nada que parezca una ruta o una URL.
  for (const value of ['inmueble.', 'inmueble.A', 'inmueble.a/b', 'inmueble.a..b', 'inmueble.-a', 'inmueble.https://evil.example', `inmueble.${'a'.repeat(101)}`]) {
    const r = await fetch(`${base}/google?destino=${encodeURIComponent(value)}`, { redirect: 'manual' });
    assert.ok(cleared(r, 'oauth_destino'), `«${value}» is not a destination`);
  }
});

test('?atr=: the attribution identifier is only for a property destination, never reaches the provider or a cookie, and never blocks the login', async () => {
  const atr = 'A'.repeat(43);
  const start = await fetch(`${base}/google?destino=inmueble.mijas-diamante-44&atr=${atr}`, { redirect: 'manual' });
  // The database is not reachable here: the attribution is skipped and the login still goes to the provider.
  assert.equal(start.status, 302);
  const to = start.headers.get('location');
  assert.match(to, /^https:\/\/accounts\.google\.com\//);
  assert.ok(!to.includes(atr) && !to.includes('atr='), 'the identifier is not sent to the provider');
  assert.ok(!cookies(start).some((c) => c.includes(atr)), 'no cookie carries the identifier');
  // Not a property destination, malformed or unusable values: ignored, the rest of the flow is untouched.
  for (const q of [`destino=obra&atr=${atr}`, `atr=${atr}`, 'destino=inmueble.mijas-diamante-44&atr=corto', `destino=inmueble.mijas-diamante-44&atr=${encodeURIComponent('<script>')}`, `destino=inmueble.mijas-diamante-44&atr=${atr}&atr=${atr}`]) {
    const r = await fetch(`${base}/google?${q}`, { redirect: 'manual' });
    assert.equal(r.status, 302, q);
    assert.match(r.headers.get('location'), /^https:\/\/accounts\.google\.com\//, q);
    assert.ok(!r.headers.get('location').includes('atr'), q);
  }
  // The identifier never turns into a destination: the return path is still the fixed one.
  const dest = cookie(start, 'oauth_destino');
  const cancelled = await fetch(`${base}/google/callback?error=access_denied&atr=${atr}&redirect=https://evil.example`, { redirect: 'manual', headers: { Cookie: dest } });
  assert.equal(cancelled.headers.get('location'), `/auth?error=google_cancelled&redirect=${encodeURIComponent('/inmuebles/mijas-diamante-44#visita')}`);
});

for (const provider of ['google', 'microsoft']) {
  test(`?destino=reforma.<uuid> (${provider}): the lead linked in the notice email survives the login, also when cancelled`, async () => {
    const id = '388e1117-ba5c-45b8-80da-8c03ae46aeeb';
    Object.assign(process.env, { MICROSOFT_CLIENT_ID: 'm-id', MICROSOFT_CLIENT_SECRET: 'm-secret', MICROSOFT_REDIRECT_URI: 'http://127.0.0.1/api/auth/microsoft/callback' });
    const start = await fetch(`${base}/${provider}?destino=reforma.${id}`, { redirect: 'manual', headers: { Cookie: 'ledens_invitacion=abandoned' } });
    assert.equal(start.status, 302);
    const dest = cookie(start, 'oauth_destino');
    assert.equal(dest, `oauth_destino=reforma.${id}`);
    assert.ok(cleared(start, 'ledens_invitacion'));
    const cancelled = await fetch(`${base}/${provider}/callback?error=access_denied`, { redirect: 'manual', headers: { Cookie: dest } });
    assert.equal(cancelled.headers.get('location'), `/auth?error=${provider}_cancelled&redirect=${encodeURIComponent(`/plataforma?lead=${id}`)}`);
    for (const value of ['reforma.', 'reforma.1', `reforma.${id}/x`, `reforma.${id}&x=1`, 'reforma.https://evil.example']) {
      const r = await fetch(`${base}/${provider}?destino=${encodeURIComponent(value)}`, { redirect: 'manual' });
      assert.ok(cleared(r, 'oauth_destino'), `«${value}» is not a destination`);
    }
  });
}
