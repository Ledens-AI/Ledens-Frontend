import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { getPool, closePool, isDbConfigured } from '../src/db/pool.js';

const skip = !isDbConfigured() && 'DATABASE_URL not set — start the local db to run these';

let appServer, appBase;
let fakeIdp, fakeIdpBase;
let nextTokenResponse, nextUserinfoResponse;

before(async () => {
  if (skip) return;
  await runMigrations();

  // One stand-in server plays both Microsoft and Google — routed by path —
  // so the last test here can prove cross-provider account linking through
  // the real HTTP routes, not just by calling the shared function directly
  // the way oauth-google.test.js's equivalent test does.
  fakeIdp = http.createServer(async (req, res) => {
    for await (const _chunk of req); // drain the request body
    res.setHeader('Content-Type', 'application/json');
    if (req.url.endsWith('/token')) {
      res.end(JSON.stringify(nextTokenResponse ?? { access_token: 'fake-token' }));
    } else if (req.url.endsWith('/userinfo')) {
      res.end(JSON.stringify(nextUserinfoResponse ?? {}));
    } else {
      res.statusCode = 404;
      res.end('{}');
    }
  });
  fakeIdp.listen(0);
  await once(fakeIdp, 'listening');
  fakeIdpBase = `http://127.0.0.1:${fakeIdp.address().port}`;

  process.env.MICROSOFT_CLIENT_ID = 'test-client-id';
  process.env.MICROSOFT_CLIENT_SECRET = 'test-client-secret';
  process.env.MICROSOFT_REDIRECT_URI = 'http://localhost/api/auth/microsoft/callback';
  process.env.MICROSOFT_AUTH_URL = `${fakeIdpBase}/microsoft/authorize`;
  process.env.MICROSOFT_TOKEN_URL = `${fakeIdpBase}/microsoft/token`;
  process.env.MICROSOFT_USERINFO_URL = `${fakeIdpBase}/microsoft/userinfo`;

  // Only needed for the last, cross-provider test.
  process.env.GOOGLE_CLIENT_ID = 'test-client-id';
  process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret';
  process.env.GOOGLE_REDIRECT_URI = 'http://localhost/api/auth/google/callback';
  process.env.GOOGLE_AUTH_URL = `${fakeIdpBase}/google/authorize`;
  process.env.GOOGLE_TOKEN_URL = `${fakeIdpBase}/google/token`;
  process.env.GOOGLE_USERINFO_URL = `${fakeIdpBase}/google/userinfo`;

  appServer = http.createServer(createApp());
  appServer.listen(0);
  await once(appServer, 'listening');
  appBase = `http://127.0.0.1:${appServer.address().port}`;
});

after(async () => {
  if (appServer) await new Promise((resolve) => appServer.close(resolve));
  if (fakeIdp) await new Promise((resolve) => fakeIdp.close(resolve));
  await closePool();
});

function cookieFrom(res, name) {
  const all = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
  const match = all.find((c) => c.startsWith(`${name}=`));
  return match ? match.split(';')[0] : null;
}

async function startLogin(provider) {
  const res = await fetch(`${appBase}/api/auth/${provider}`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  const location = new URL(res.headers.get('location'));
  const state = location.searchParams.get('state');
  const stateCookie = cookieFrom(res, 'oauth_state');
  assert.ok(state && stateCookie, 'the redirect must carry a state and set a matching cookie');
  return { state, stateCookie, location };
}

const cleanupByEmail = (email) => getPool().query('DELETE FROM users WHERE lower(email) = lower($1)', [email]);

test('GET /api/auth/microsoft redirects to the authorize URL with the right params', { skip }, async () => {
  const { location } = await startLogin('microsoft');
  assert.equal(location.origin + location.pathname, `${fakeIdpBase}/microsoft/authorize`);
  assert.equal(location.searchParams.get('client_id'), 'test-client-id');
  assert.equal(location.searchParams.get('scope'), 'openid email profile');
});

test('callback creates a new user on first Microsoft login', { skip }, async () => {
  const email = `m1-${Date.now()}@example.com`;
  try {
    const { state, stateCookie } = await startLogin('microsoft');
    nextUserinfoResponse = { sub: `ms-${Date.now()}`, email, email_verified: true, name: 'Microsoft User' };

    const cb = await fetch(`${appBase}/api/auth/microsoft/callback?code=abc&state=${state}`, {
      redirect: 'manual',
      headers: { Cookie: stateCookie },
    });
    assert.equal(cb.status, 302);
    assert.equal(cb.headers.get('location'), '/');
    const sessionCookie = cookieFrom(cb, 'ledens_session');
    assert.ok(sessionCookie);

    const me = await fetch(`${appBase}/api/auth/me`, { headers: { Cookie: sessionCookie } });
    assert.equal(me.status, 200);
    assert.equal((await me.json()).user.email, email);
  } finally {
    await cleanupByEmail(email);
  }
});

test('logging in again with the same Microsoft account reuses the same user, not a second one', { skip }, async () => {
  const email = `m2-${Date.now()}@example.com`;
  const sub = `ms-${Date.now()}`;
  try {
    nextUserinfoResponse = { sub, email, email_verified: true, name: 'Repeat User' };

    let { state, stateCookie } = await startLogin('microsoft');
    const first = await fetch(`${appBase}/api/auth/microsoft/callback?code=abc&state=${state}`, {
      redirect: 'manual',
      headers: { Cookie: stateCookie },
    });
    const firstMe = await fetch(`${appBase}/api/auth/me`, { headers: { Cookie: cookieFrom(first, 'ledens_session') } });
    const firstId = (await firstMe.json()).user.id;

    ({ state, stateCookie } = await startLogin('microsoft'));
    const second = await fetch(`${appBase}/api/auth/microsoft/callback?code=def&state=${state}`, {
      redirect: 'manual',
      headers: { Cookie: stateCookie },
    });
    const secondMe = await fetch(`${appBase}/api/auth/me`, { headers: { Cookie: cookieFrom(second, 'ledens_session') } });
    const secondId = (await secondMe.json()).user.id;

    assert.equal(secondId, firstId);
  } finally {
    await cleanupByEmail(email);
  }
});

test('Microsoft reporting a cancelled consent screen redirects to /auth, no session created', { skip }, async () => {
  const res = await fetch(`${appBase}/api/auth/microsoft/callback?error=access_denied`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/auth?error=microsoft_cancelled');
  assert.equal(cookieFrom(res, 'ledens_session'), null);
});

test('a missing or mismatched state is rejected, not trusted', { skip }, async () => {
  const res = await fetch(`${appBase}/api/auth/microsoft/callback?code=abc&state=not-the-real-state`, {
    redirect: 'manual',
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/auth?error=microsoft_failed');
});

test('a Google-verified account can also log in with Microsoft on the same email — through the real routes', { skip }, async () => {
  const email = `cross-${Date.now()}@example.com`;
  try {
    // First: Google, verified — establishes the account as proven.
    let { state, stateCookie } = await startLogin('google');
    nextUserinfoResponse = { sub: `google-${Date.now()}`, email, email_verified: true, name: 'Cross Provider User' };
    const googleCb = await fetch(`${appBase}/api/auth/google/callback?code=abc&state=${state}`, {
      redirect: 'manual',
      headers: { Cookie: stateCookie },
    });
    const googleMe = await fetch(`${appBase}/api/auth/me`, { headers: { Cookie: cookieFrom(googleCb, 'ledens_session') } });
    const googleUserId = (await googleMe.json()).user.id;

    // Second: Microsoft, same email — must join the same account, not create
    // a second one or (worse) get rejected.
    ({ state, stateCookie } = await startLogin('microsoft'));
    nextUserinfoResponse = { sub: `ms-${Date.now()}`, email, email_verified: true, name: 'Cross Provider User' };
    const msCb = await fetch(`${appBase}/api/auth/microsoft/callback?code=def&state=${state}`, {
      redirect: 'manual',
      headers: { Cookie: stateCookie },
    });
    const msMe = await fetch(`${appBase}/api/auth/me`, { headers: { Cookie: cookieFrom(msCb, 'ledens_session') } });
    const msUserId = (await msMe.json()).user.id;

    assert.equal(msUserId, googleUserId);
  } finally {
    await cleanupByEmail(email);
  }
});

test('a staff account created without a password (migration 004) is claimed by a Microsoft login of the Ledens tenant', { skip }, async () => {
  // Microsoft's userinfo has no email_verified: the id_token of the company's
  // own tenant and domain is what makes the email verified.
  const email = `staff-${Date.now()}@ledens.es`;
  const tenant = '89aa3c28-3056-4509-bfc5-5c16f8f0737a';
  const idToken = (over = {}) => ['e30', Buffer.from(JSON.stringify({ tid: tenant, aud: process.env.MICROSOFT_CLIENT_ID,
    iss: `https://login.microsoftonline.com/${tenant}/v2.0`, preferred_username: email, ...over })).toString('base64url'), 'sig'].join('.');
  try {
    await getPool().query("INSERT INTO users (email, name, role) VALUES ($1, 'Staff', 'admin')", [email]);
    const login = async (token) => {
      const { state, stateCookie } = await startLogin('microsoft');
      nextTokenResponse = { access_token: 'fake-token', id_token: token };
      nextUserinfoResponse = { sub: `ms-staff-${Date.now()}`, email, name: 'Staff' };
      return fetch(`${appBase}/api/auth/microsoft/callback?code=abc&state=${state}`, { redirect: 'manual', headers: { Cookie: stateCookie } });
    };
    // Another tenant: still refused as unverified.
    const other = await login(idToken({ tid: 'f0000000-0000-0000-0000-000000000000', iss: 'https://login.microsoftonline.com/f0000000-0000-0000-0000-000000000000/v2.0' }));
    assert.match(other.headers.get('location'), /^\/auth\?error=/);
    const cb = await login(idToken());
    assert.equal(cb.headers.get('location'), '/');
    const me = await fetch(`${appBase}/api/auth/me`, { headers: { Cookie: cookieFrom(cb, 'ledens_session') } });
    assert.deepEqual([(await me.json()).user.email, (await getPool().query('SELECT role, email_verified FROM users WHERE email=$1', [email])).rows[0]], [email, { role: 'admin', email_verified: true }]);
  } finally {
    nextTokenResponse = null;
    await cleanupByEmail(email);
  }
});

test('a personal Microsoft account on a Microsoft mail domain claims the client the team invited (pending, never registered)', { skip }, async () => {
  // A hotmail/outlook address is a mailbox Microsoft issues to that very
  // account, so the consumer tenant's id_token makes it verified; a personal
  // account signed in with any other address does not.
  const email = `cliente-${Date.now()}@hotmail.com`;
  const consumer = '9188040d-6c67-4c5b-b112-36a304b66dad';
  const idToken = (over = {}) => ['e30', Buffer.from(JSON.stringify({ tid: consumer, aud: process.env.MICROSOFT_CLIENT_ID,
    iss: `https://login.microsoftonline.com/${consumer}/v2.0`, preferred_username: email, ...over })).toString('base64url'), 'sig'].join('.');
  try {
    await getPool().query("INSERT INTO users (email, name, role) VALUES ($1, $1, 'client')", [email]); // as an invitation leaves it
    const login = async (token) => {
      const { state, stateCookie } = await startLogin('microsoft');
      nextTokenResponse = { access_token: 'fake-token', id_token: token };
      nextUserinfoResponse = { sub: `ms-consumer-${email}`, email, name: 'Cliente Hotmail' };
      return fetch(`${appBase}/api/auth/microsoft/callback?code=abc&state=${state}`, { redirect: 'manual', headers: { Cookie: stateCookie } });
    };
    const other = await login(idToken({ preferred_username: 'otra@gmail.com' }));
    assert.equal(other.headers.get('location'), '/auth?error=microsoft_email_in_use', 'sign-in name is not the email: unverified');
    const cb = await login(idToken());
    assert.equal(cb.headers.get('location'), '/');
    const row = (await getPool().query('SELECT email_verified, registered_at, name FROM users WHERE email=$1', [email])).rows[0];
    assert.equal(row.email_verified, true);
    assert.ok(row.registered_at, 'registered with this first login');
    assert.equal(row.name, 'Cliente Hotmail');
  } finally {
    nextTokenResponse = null;
    await cleanupByEmail(email);
  }
});

test('a login started on another address of the site goes through the callback host first, so the state cookie survives', { skip }, async () => {
  const res = await fetch(`${appBase}/api/auth/microsoft`, { redirect: 'manual', headers: { 'X-Forwarded-Host': 'otra-direccion.example' } });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), 'http://localhost/api/auth/microsoft/inicio');
  assert.equal(cookieFrom(res, 'oauth_state'), null, 'no cookie on the wrong host');
  const same = await fetch(`${appBase}/api/auth/microsoft`, { redirect: 'manual', headers: { 'X-Forwarded-Host': 'localhost' } });
  assert.ok(cookieFrom(same, 'oauth_state'), 'already on the callback host: straight to Microsoft');
  const hop = await fetch(`${appBase}/api/auth/microsoft/inicio`, { redirect: 'manual', headers: { 'X-Forwarded-Host': 'otra-direccion.example' } });
  assert.ok(cookieFrom(hop, 'oauth_state'), '/inicio always starts, never redirects again');
  assert.equal(new URL(hop.headers.get('location')).origin + new URL(hop.headers.get('location')).pathname, `${fakeIdpBase}/microsoft/authorize`);
});

for (const provider of ['microsoft', 'google']) {
  test(`a completed ${provider} login started from a lead link lands on that lead`, { skip }, async () => {
    const id = '388e1117-ba5c-45b8-80da-8c03ae46aeeb';
    // Its own client address: the tests above use up the shared /api limit of 127.0.0.1.
    const ip = { 'X-Forwarded-For': `203.0.113.${provider === 'google' ? 2 : 1}, 10.0.0.1` };
    const start = await fetch(`${appBase}/api/auth/${provider}?destino=reforma.${id}`, { redirect: 'manual', headers: ip });
    assert.equal(start.status, 302);
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    nextUserinfoResponse = { sub: `${provider}-lead`, email: `lead-${provider}-${Date.now()}@example.com`, email_verified: true, name: 'Lead Link' };
    const res = await fetch(`${appBase}/api/auth/${provider}/callback?code=x&state=${state}`, {
      redirect: 'manual', headers: { ...ip, Cookie: `${cookieFrom(start, 'oauth_state')}; ${cookieFrom(start, 'oauth_destino')}` },
    });
    assert.equal(res.headers.get('location'), `/plataforma?lead=${id}`);
    assert.ok(cookieFrom(res, 'ledens_session'));
  });
}
