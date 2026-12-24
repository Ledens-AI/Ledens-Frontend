import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  parseAttribution, cleanUtm, looksSensitive, attributionKind, hasSource, captureLanding, captureForProperty, getAttribution,
  getFlowToken, forgetFlow, ensureFlow, resetAttributionForTests,
} from '../src/lib/attribution.js';
import { visitPath, parseVisitRedirect, inmuebleDestino, oauthHref, buildPayload } from '../src/lib/inmuebleForm.js';
import { cleanUtm as backCleanUtm, looksSensitive as backSensitive, validateAttribution } from '../../backend/src/marketing/validation.js';

// Atribución de los interesados (lib/attribution.js): primera atribución válida, por inmueble, solo en memoria.
const ORIGIN = 'https://web.example';
const SLUG = 'mijas-diamante-44';
const TOKEN = 'A'.repeat(43);
const FOTOCASA = `${ORIGIN}/inmuebles/${SLUG}?utm_source=fotocasa&utm_medium=portal&utm_campaign=mijas_diamante_44&utm_content=respuesta_privada`;

/** Un `window` mínimo: solo lo que lee lib/attribution.js. */
function fakeWindow(href, referrer = '') {
  const u = new URL(href);
  const win = {
    location: { href: u.href, origin: u.origin, pathname: u.pathname, search: u.search, hash: u.hash },
    document: { referrer },
    history: { state: null, replaceState(_s, _t, url) { const n = new URL(url, u.origin); win.location.href = n.href; win.location.search = n.search; win.location.pathname = n.pathname; win.location.hash = n.hash; } },
  };
  return win;
}
const navigate = (win, href) => { const n = new URL(href); Object.assign(win.location, { href: n.href, pathname: n.pathname, search: n.search, hash: n.hash }); };

beforeEach(() => resetAttributionForTests());

test('Fotocasa and Habitaclia links: the four UTMs reach the property page and are kept', () => {
  for (const [source, medium] of [['fotocasa', 'portal'], ['habitaclia', 'portal']]) {
    resetAttributionForTests();
    const win = fakeWindow(`${ORIGIN}/inmuebles/${SLUG}?utm_source=${source}&utm_medium=${medium}&utm_campaign=mijas_diamante_44&utm_content=respuesta_privada`, 'https://www.google.com/');
    captureLanding(win);
    const a = captureForProperty(SLUG, win);
    assert.equal(a.utm_source, source);
    assert.equal(a.utm_medium, medium);
    assert.equal(a.utm_campaign, 'mijas_diamante_44');
    assert.equal(a.utm_content, 'respuesta_privada');
    assert.equal(attributionKind(a), 'campaign');
    assert.equal(getAttribution(SLUG).utm_source, source);
  }
});

test('utm_term is captured too', () => {
  const a = parseAttribution({ href: `${ORIGIN}/inmuebles/${SLUG}?utm_source=google&utm_term=casa%20mijas`, ownOrigin: ORIGIN });
  assert.equal(a.utm_term, 'casa mijas');
});

test('manipulated values are dropped; the rest of the query never travels', () => {
  const href = `${ORIGIN}/inmuebles/${SLUG}?utm_source=fotocasa&utm_medium=${encodeURIComponent('ana@example.com')}&utm_campaign=${encodeURIComponent('https://evil.example/x')}`
    + `&utm_content=${encodeURIComponent('<script>alert(1)</script>')}&utm_term=${'x'.repeat(101)}&email=ana@example.com&token=abc&code=123456&phone=600111222`;
  const a = parseAttribution({ href, ownOrigin: ORIGIN });
  assert.equal(a.utm_source, 'fotocasa');
  for (const k of ['utm_medium', 'utm_campaign', 'utm_content', 'utm_term']) assert.equal(a[k], undefined, k);
  assert.equal(a.entryUrl, `/inmuebles/${SLUG}?utm_source=fotocasa`);
  assert.ok(!JSON.stringify(a).includes('ana@example.com'));
});

test('sensitive-looking values are not campaign labels', () => {
  for (const v of ['ana@example.com', 'https://x.example', 'www.x.example', '612345678', '+34 612 345 678', '12345678Z', 'ES9121000418450200051332', '4111111111111111',
    'eyJhbGciOiJIUzI1NiJ9.abc', 'a'.repeat(32), '0123456789abcdef0123456789abcdef', 'promo/x', 'a=b', 'x'.repeat(101)]) assert.equal(cleanUtm(v), '', v);
  for (const v of ['fotocasa', 'portal', 'mijas_diamante_44', 'respuesta_privada', 'pisos_com', 'campaña navidad 2026', '20261218']) assert.equal(cleanUtm(v), v, v);
  assert.equal(looksSensitive('fotocasa'), false);
});

test('the same inputs are judged the same by the frontend and the backend', () => {
  const vectors = ['fotocasa', 'mijas_diamante_44', 'ana@example.com', 'https://x.example', '612345678', '12345678Z', '4111111111111111', 'a'.repeat(32),
    'campaña navidad 2026', 'x'.repeat(101), 'a/b', 'a=b', '<b>', 'respuesta_privada', 'pisos.com', 'ES9121000418450200051332'];
  for (const v of vectors) {
    assert.equal(cleanUtm(v) || null, backCleanUtm(v) || null, v);
    assert.equal(looksSensitive(v), backSensitive(v), v);
  }
  // Y el servidor acepta lo que el cliente envía.
  const a = parseAttribution({ href: FOTOCASA, ownOrigin: ORIGIN });
  const v = validateAttribution(a, new Date());
  assert.equal(v.utm_source, 'fotocasa');
  assert.equal(v.utm_content, 'respuesta_privada');
});

test('referrer: external sites count, auth providers and our own site do not', () => {
  const href = `${ORIGIN}/inmuebles/${SLUG}`;
  assert.equal(parseAttribution({ href, referrer: 'https://www.idealista.com/inmueble/123/', ownOrigin: ORIGIN }).referrer, 'https://www.idealista.com/inmueble/123/');
  for (const r of ['https://accounts.google.com/', 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', 'https://login.live.com/', ORIGIN + '/auth', '', 'javascript:alert(1)']) {
    assert.equal(parseAttribution({ href, referrer: r, ownOrigin: ORIGIN }).referrer, undefined, r);
  }
});

test('kinds: campaign, referral, direct and unknown are different things', () => {
  assert.equal(attributionKind({ utm_source: 'fotocasa', entryUrl: '/x' }), 'campaign');
  assert.equal(attributionKind({ referrer: 'https://www.idealista.com', entryUrl: '/x' }), 'referral');
  assert.equal(attributionKind({ entryUrl: '/inmuebles/x' }), 'direct');
  assert.equal(attributionKind({}), 'unknown');
  assert.equal(attributionKind(null), 'unknown');
  assert.equal(hasSource({ entryUrl: '/x' }), false);
  assert.equal(hasSource({ utm_source: 'a', entryUrl: '/x' }), true);
});

test('first attribution wins: a later direct access or a return from Google does not overwrite it', () => {
  const win = fakeWindow(FOTOCASA);
  captureLanding(win);
  captureForProperty(SLUG, win);
  // Vuelve de Google: la URL ya no tiene utm y el referrer del documento es el proveedor.
  navigate(win, `${ORIGIN}/inmuebles/${SLUG}#visita`);
  win.document.referrer = 'https://accounts.google.com/';
  captureForProperty(SLUG, win);
  const a = getAttribution(SLUG);
  assert.equal(a.utm_source, 'fotocasa');
  assert.equal(a.utm_campaign, 'mijas_diamante_44');
});

test('a direct entry is upgraded by a later campaign, but a campaign is not replaced by another one', () => {
  const win = fakeWindow(`${ORIGIN}/inmuebles/${SLUG}`);
  captureLanding(win);
  captureForProperty(SLUG, win);
  assert.equal(attributionKind(getAttribution(SLUG)), 'direct');
  navigate(win, FOTOCASA);
  captureForProperty(SLUG, win);
  assert.equal(getAttribution(SLUG).utm_source, 'fotocasa');
  navigate(win, `${ORIGIN}/inmuebles/${SLUG}?utm_source=habitaclia&utm_medium=portal`);
  captureForProperty(SLUG, win);
  assert.equal(getAttribution(SLUG).utm_source, 'fotocasa');
});

test('attribution is per property: two fichas never share it', () => {
  const win = fakeWindow(FOTOCASA);
  captureLanding(win);
  captureForProperty(SLUG, win);
  navigate(win, `${ORIGIN}/inmuebles/otra-casa-12`);
  captureForProperty('otra-casa-12', win);
  assert.equal(getAttribution(SLUG).utm_source, 'fotocasa');
  assert.notEqual(getAttribution('otra-casa-12')?.utm_source, 'fotocasa');
  assert.equal(attributionKind(getAttribution('otra-casa-12')), 'direct');
});

test('a campaign on a non-ficha landing page applies to the ficha opened next; a ficha landing never leaks to another', () => {
  const win = fakeWindow(`${ORIGIN}/inmuebles?utm_source=meta&utm_medium=cpc&utm_campaign=navidad`);
  captureLanding(win);
  navigate(win, `${ORIGIN}/inmuebles/${SLUG}`);
  captureForProperty(SLUG, win);
  assert.equal(getAttribution(SLUG).utm_source, 'meta');

  resetAttributionForTests();
  const w2 = fakeWindow(FOTOCASA);
  captureLanding(w2);
  navigate(w2, `${ORIGIN}/inmuebles/otra-casa-12`);
  captureForProperty('otra-casa-12', w2);
  assert.notEqual(getAttribution('otra-casa-12')?.utm_source, 'fotocasa');
});

test('the referrer of the landing counts only for the ficha that was the landing page', () => {
  const win = fakeWindow(`${ORIGIN}/inmuebles/${SLUG}`, 'https://www.idealista.com/inmueble/9/');
  captureLanding(win);
  captureForProperty(SLUG, win);
  assert.equal(attributionKind(getAttribution(SLUG)), 'referral');
  navigate(win, `${ORIGIN}/inmuebles/otra-casa-12`);
  captureForProperty('otra-casa-12', win);
  assert.equal(attributionKind(getAttribution('otra-casa-12')), 'direct');
});

test('attribution lives in memory only: no cookies, no storage, nothing persisted', () => {
  const src = readFileSync(new URL('../src/lib/attribution.js', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
  assert.ok(!/document\.cookie|localStorage|sessionStorage|indexedDB|navigator\.sendBeacon/.test(src));
  const form = readFileSync(new URL('../src/components/inmuebles/VisitFlow.jsx', import.meta.url), 'utf8');
  assert.ok(!/(?:localStorage|sessionStorage)\.setItem|document\.cookie/.test(form), 'the visit flow stores nothing on the device');
});

test('it does not depend on the cookie preferences, and a language change does not touch it', () => {
  const src = readFileSync(new URL('../src/lib/attribution.js', import.meta.url), 'utf8');
  assert.ok(!/LedensCookies|cookieConsent|consent/i.test(src.replace(/\/\/.*$/gm, '')), 'no analytics/marketing consent gate');
  const i18n = readFileSync(new URL('../src/i18n/I18nContext.jsx', import.meta.url), 'utf8');
  assert.ok(!/location\.(reload|assign|href\s*=)/.test(i18n), 'switching language is state only: it does not reload the page');
  // Y rechazar la analítica no cambia lo que se captura.
  globalThis.window = { LedensCookies: { get: () => ({ analytics: false, marketing: false }) } };
  try {
    const win = fakeWindow(FOTOCASA);
    captureLanding(win);
    assert.equal(captureForProperty(SLUG, win).utm_source, 'fotocasa');
  } finally { delete globalThis.window; }
});

test('return route: the opaque identifier rides in ?atr= and nowhere else', () => {
  assert.equal(visitPath(SLUG), `/inmuebles/${SLUG}#visita`);
  assert.equal(visitPath(SLUG, TOKEN), `/inmuebles/${SLUG}?atr=${TOKEN}#visita`);
  assert.deepEqual(parseVisitRedirect(visitPath(SLUG, TOKEN)), { slug: SLUG, token: TOKEN });
  assert.deepEqual(parseVisitRedirect(visitPath(SLUG)), { slug: SLUG, token: null });
  assert.equal(inmuebleDestino(visitPath(SLUG, TOKEN)), `inmueble.${SLUG}`);
  for (const bad of ['//evil.example', 'https://evil.example/inmuebles/x', '/inmuebles/../x', '/inmuebles/x?atr=short', `/inmuebles/x?atr=${TOKEN}&next=//evil.example`,
    `/inmuebles/x?foo=1`, '/inmuebles/X', '/plataforma', '', null, undefined, '/inmuebles/x#visita#y']) {
    assert.equal(parseVisitRedirect(bad), null, String(bad));
    assert.equal(inmuebleDestino(bad), null, String(bad));
  }
});

test('OAuth links carry only the slug and the identifier, never a URL', () => {
  assert.equal(oauthHref('google', `/inmuebles/${SLUG}#visita`), `/api/auth/google?destino=inmueble.${SLUG}`);
  assert.equal(oauthHref('microsoft', visitPath(SLUG, TOKEN)), `/api/auth/microsoft?destino=inmueble.${SLUG}&atr=${TOKEN}`);
  assert.equal(oauthHref('google', '//evil.example'), '/api/auth/google');
  assert.equal(oauthHref('google', '/plataforma'), '/api/auth/google');
});

test('the identifier in the URL is picked up after a reload or a cross-link, and forgotten when done', () => {
  const win = fakeWindow(`${ORIGIN}/inmuebles/${SLUG}?atr=${TOKEN}#visita`);
  captureLanding(win);
  captureForProperty(SLUG, win);
  assert.equal(getFlowToken(SLUG), TOKEN);
  assert.equal(getFlowToken('otra-casa-12'), undefined);
  forgetFlow(SLUG, win);
  assert.equal(getFlowToken(SLUG), undefined);
  assert.ok(!win.location.href.includes('atr='));
  assert.ok(win.location.href.endsWith('#visita'));
  // Un identificador mal formado se ignora.
  const bad = fakeWindow(`${ORIGIN}/inmuebles/${SLUG}?atr=nope`);
  captureForProperty(SLUG, bad);
  assert.equal(getFlowToken(SLUG), undefined);
});

test('ensureFlow: asks the server only when there is something to keep, never throws, never blocks', async () => {
  const calls = [];
  const ok = async (url, init) => { calls.push({ url, init }); return { ok: true, json: async () => ({ token: TOKEN }) }; };
  // Sin atribución con información: no se llama.
  assert.equal(await ensureFlow(SLUG, { fetchImpl: ok }), null);
  const direct = fakeWindow(`${ORIGIN}/inmuebles/${SLUG}`);
  captureLanding(direct); captureForProperty(SLUG, direct);
  assert.equal(await ensureFlow(SLUG, { fetchImpl: ok }), null);
  assert.equal(calls.length, 0);

  resetAttributionForTests();
  const win = fakeWindow(FOTOCASA);
  captureLanding(win); captureForProperty(SLUG, win);
  assert.equal(await ensureFlow(SLUG, { fetchImpl: ok }), TOKEN);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `/api/inmuebles/${SLUG}/atribucion`);
  assert.equal(calls[0].init.method, 'POST');
  const sent = JSON.parse(calls[0].init.body);
  assert.equal(sent.attribution.utm_source, 'fotocasa');
  assert.deepEqual(Object.keys(sent), ['attribution']);
  // Ya hay identificador: no se pide otro.
  assert.equal(await ensureFlow(SLUG, { fetchImpl: ok }), TOKEN);
  assert.equal(calls.length, 1);

  for (const fetchImpl of [async () => ({ ok: false, json: async () => ({}) }), async () => { throw new Error('red'); },
    async () => ({ ok: true, json: async () => ({ token: '<script>' }) }), async () => ({ ok: true, json: async () => { throw new Error('json'); } })]) {
    resetAttributionForTests();
    const w = fakeWindow(FOTOCASA);
    captureLanding(w); captureForProperty(SLUG, w);
    assert.equal(await ensureFlow(SLUG, { fetchImpl }), null);
  }
});

test('the submitted inquiry carries the attribution and the identifier, and nothing else about the visit', () => {
  const a = parseAttribution({ href: FOTOCASA, ownOrigin: ORIGIN });
  const f = { fullName: ' Ana ', phone: '600111222', email: 'ana@example.com', mode: 'contado', savings: '', mortgage: '', timeframe: '1_3m', propertyAlerts: false, renovationMarketing: false };
  const p = buildPayload(f, { lang: 'es', consentVersion: 'v1', attribution: a, attributionToken: TOKEN });
  assert.equal(p.attribution.utm_campaign, 'mijas_diamante_44');
  assert.equal(p.attributionToken, TOKEN);
  const none = buildPayload(f, { lang: 'es', consentVersion: 'v1' });
  assert.equal(none.attribution, undefined);
  assert.equal(none.attributionToken, undefined);
});

test('the lead linked in the notice email travels through Google and Microsoft; nothing else does', () => {
  const id = '388e1117-ba5c-45b8-80da-8c03ae46aeeb';
  for (const p of ['google', 'microsoft']) assert.equal(oauthHref(p, `/plataforma?lead=${id}`), `/api/auth/${p}?destino=reforma.${id}`);
  for (const bad of ['/plataforma?lead=1', `/plataforma?lead=${id}&x=1`, `//evil.example/plataforma?lead=${id}`, `https://evil.example/plataforma?lead=${id}`]) {
    assert.equal(oauthHref('google', bad), '/api/auth/google');
  }
});
