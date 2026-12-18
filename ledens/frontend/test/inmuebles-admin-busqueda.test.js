import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { api, buildRequest, searchBody } from '../src/components/plataforma/inmuebles/api.js';

// Privacidad de la búsqueda del panel «Inmuebles → Interesados» (api.js): lo que se busca (nombre, correo, teléfono)
// viaja SOLO en el cuerpo JSON de un POST y se queda en memoria; nunca en la URL, el almacenamiento del navegador ni
// herramientas de telemetría. `npm test` en ledens/frontend.

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
const PANEL = path.join(SRC, 'components/plataforma/inmuebles');
const realFetch = globalThis.fetch;
let calls;
const reply = (status = 200, body = {}) => async (url, init) => {
  calls.push({ url: String(url), init });
  return { ok: status < 400, status, json: async () => body };
};
const mock = (impl) => { calls = []; globalThis.fetch = impl; };
afterEach(() => { globalThis.fetch = realFetch; });
const PERSONAL = ['maria@example.com', 'maria%40example.com', '600111222', '600 111 222', '600%20111', 'García', 'garc%C3%ADa', 'Garcia', 'María', 'mar%C3%ADa'];
const urlIsClean = (url) => {
  assert.ok(!url.includes('?'), `la URL no debe llevar query string: ${url}`);
  for (const frag of PERSONAL) assert.ok(!url.toLowerCase().includes(frag.toLowerCase()), `dato personal en la URL: ${url}`);
};

test('an email search goes in the JSON body of a POST — the URL carries nothing', async () => {
  mock(reply(200, { consultas: [], total: 0 }));
  await api.list({ q: 'maria@example.com', estado: '', pagina: 1, tam: 25, orden: 'captacion', dir: 'desc' });
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url, '/api/inmuebles/admin/consultas/buscar');
  urlIsClean(url);
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(init.body), { filtros: { q: 'maria@example.com' }, orden: 'captacion', dir: 'desc', pagina: 1, tam: 25 });
  assert.equal(init.credentials, 'same-origin');
  assert.equal(init.cache, 'no-store');
  assert.equal(init.referrerPolicy, 'no-referrer');
});

test('a phone search leaves no personal data in the URL — listing, indicators and statistics alike', async () => {
  mock(reply());
  const f = { q: '600 111 222', inmueble: '', modalidad: 'hipoteca' };
  await api.list({ ...f, pagina: 2, tam: 25, orden: 'visita', dir: 'asc' });
  await api.summary(f);
  await api.stats(f);
  assert.deepEqual(calls.map((c) => [c.init.method, c.url]), [
    ['POST', '/api/inmuebles/admin/consultas/buscar'], ['POST', '/api/inmuebles/admin/resumen'], ['POST', '/api/inmuebles/admin/estadisticas'],
  ]);
  for (const c of calls) {
    urlIsClean(c.url);
    assert.equal(JSON.parse(c.init.body).filtros.q, '600 111 222');
  }
});

test('a name search works the same way; accents travel intact in the body', async () => {
  mock(reply());
  await api.list({ q: 'María García', pagina: 1, tam: 25 });
  urlIsClean(calls[0].url);
  assert.equal(JSON.parse(calls[0].init.body).filtros.q, 'María García');
});

test('empty filters are left out; paging and sorting stay at the top level; indicators and statistics never send paging', () => {
  assert.deepEqual(searchBody({ q: '', inmueble: '', estado: 'visita_confirmada', desde: null, hasta: undefined }), { filtros: { estado: 'visita_confirmada' } });
  assert.deepEqual(searchBody({}), {});
  assert.deepEqual(searchBody({ q: 'x', pagina: 3, tam: 25, orden: 'estado', dir: 'asc' }, { paging: true }),
    { filtros: { q: 'x' }, pagina: 3, tam: 25, orden: 'estado', dir: 'asc' });
  assert.deepEqual(searchBody({ q: 'x', pagina: 3, tam: 25, orden: 'estado', dir: 'asc' }), { filtros: { q: 'x' } });
});

test('a search term can never be put in a query string, whoever calls the request builder', () => {
  assert.throws(() => buildRequest('GET', '/consultas', { query: { q: 'maria@example.com' } }), /no puede ir en la URL/);
  assert.throws(() => buildRequest('GET', '/visitas', { query: { rango: 'hoy', q: 'x' } }), /no puede ir en la URL/);
});

test('the reads that need no personal data stay GET, with only their own parameters', async () => {
  mock(reply());
  await api.visits({ rango: 'semana', inmueble: 'mijas-diamante-44' });
  await api.visits({ rango: 'hoy', inmueble: '' });
  await api.options();
  await api.detail('3b1c5a52-0000-4000-8000-000000000001');
  assert.deepEqual(calls.map((c) => [c.init.method, c.url]), [
    ['GET', '/api/inmuebles/admin/visitas?rango=semana&inmueble=mijas-diamante-44'],
    ['GET', '/api/inmuebles/admin/visitas?rango=hoy'],
    ['GET', '/api/inmuebles/admin/opciones'],
    ['GET', '/api/inmuebles/admin/consultas/3b1c5a52-0000-4000-8000-000000000001'],
  ]);
});

test('the request was sent once per call, to our own origin only (relative paths)', async () => {
  mock(reply());
  await api.list({ q: 'a', pagina: 1, tam: 25 });
  await api.summary({ q: 'a' });
  await api.stats({ q: 'a' });
  assert.equal(calls.length, 3);
  for (const c of calls) assert.ok(c.url.startsWith('/api/inmuebles/admin/'), c.url);
});

test('error messages are the same as before and never repeat the search term', async () => {
  const term = 'maria@example.com';
  const cases = [[401, /sesión ha caducado/], [403, /Solo los administradores/], [410, /desactualizado/], [429, /Demasiadas solicitudes/], [500, /No se pudo completar la solicitud/], [400, /No se pudo completar la operación/]];
  for (const [status, re] of cases) {
    mock(reply(status, {}));
    await assert.rejects(api.list({ q: term }), (e) => { assert.equal(e.status, status); assert.match(e.message, re); assert.ok(!e.message.includes(term)); return true; });
  }
  // El mensaje del servidor (que nunca repite el término) se muestra tal cual.
  mock(reply(400, { error: 'Filtro no válido: estado', code: 'filter_invalid' }));
  await assert.rejects(api.summary({ estado: 'x' }), (e) => e.message === 'Filtro no válido: estado' && e.code === 'filter_invalid');
  // Sin red.
  mock(async () => { throw new TypeError(`fetch failed for ${term}`); });
  await assert.rejects(api.stats({ q: term }), (e) => { assert.equal(e.status, 0); assert.match(e.message, /Error de conexión/); assert.ok(!e.message.includes(term)); return true; });
});

// ── Dónde NO se guarda lo que se busca ────────────────────────────────────────
const files = async (dir) => (await fs.readdir(dir, { withFileTypes: true })).flatMap((e) => (e.isDirectory() ? [] : [path.join(dir, e.name)]));
const read = async (f) => (await fs.readFile(f, 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1'); // sin comentarios

test('the panel never stores what is searched: no localStorage, sessionStorage, cookies, URL, history or router state', async () => {
  const forbidden = [/\blocalStorage\b/, /\bsessionStorage\b/, /document\.cookie/, /\bindexedDB\b/, /\bcaches\b\./, /window\.history|history\.(push|replace)State/, /\blocation\.(search|hash|href|assign|replace)/,
    /useSearchParams|setSearchParams|useLocation|useNavigate|<Navigate|navigate\(/, /new URL\(/, /URLSearchParams\(\s*(window\.)?location/];
  const panel = (await files(PANEL)).filter((f) => /\.jsx?$/.test(f));
  assert.ok(panel.length >= 9);
  for (const f of panel) {
    const code = await read(f);
    for (const re of forbidden) assert.ok(!re.test(code), `${path.basename(f)} usa ${re}`);
  }
});

test('the only place that builds URLs or calls fetch in the panel is api.js, and it only uses relative paths', async () => {
  for (const f of (await files(PANEL)).filter((x) => /\.jsx?$/.test(x))) {
    const code = await read(f);
    if (path.basename(f) === 'api.js') continue;
    assert.ok(!/\bfetch\(|XMLHttpRequest|sendBeacon|new WebSocket|EventSource/.test(code), `${path.basename(f)} hace peticiones por su cuenta`);
  }
  const api = await read(path.join(PANEL, 'api.js'));
  assert.equal((api.match(/\bfetch\(/g) || []).length, 1);
  assert.ok(!/https?:\/\//.test(api), 'api.js no llama a ningún host externo');
  assert.ok(!/\bconsole\./.test(api));
});

test('the search term is never logged by the panel', async () => {
  for (const f of (await files(PANEL)).filter((x) => /\.jsx?$/.test(x))) {
    assert.ok(!/\bconsole\.(log|info|debug|warn|error)\b|\bdebugger\b/.test(await read(f)), `${path.basename(f)} escribe en la consola`);
  }
});

test('no telemetry or analytics tool is loaded by the app, so none can receive search terms', async () => {
  const TELEMETRY = /gtag\(|googletagmanager|google-analytics|dataLayer|\bga\(|\bfbq\(|_hjSettings|\bhj\(|static\.hotjar|clarity\.ms|\bclarity\(|@sentry|Sentry\.|applicationinsights|appInsights|ApplicationInsights|posthog|mixpanel|segment\.com|analytics\.js|plausible|amplitude|datadog|newrelic|logrocket|fullstory|navigator\.sendBeacon/i;
  const walk = async (dir) => {
    const out = [];
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) out.push(...await walk(p)); else if (/\.(jsx?|html)$/.test(e.name)) out.push(p);
    }
    return out;
  };
  const sources = [...await walk(SRC), path.resolve(SRC, '../index.html')];
  // Las páginas legales NOMBRAN a los proveedores en tablas de cookies (texto, no código que los cargue). El Pixel de Meta
  // (landing, solo con consentimiento de marketing) es lo único que carga una herramienta externa: su exclusión de
  // /plataforma se comprueba en la prueba siguiente.
  const textOnly = (f) => /components\/(CookiesPage|legal\/)|lib\/metaPixel\.js$/.test(f);
  let checked = 0;
  for (const f of sources.filter((x) => !textOnly(x))) {
    assert.ok(!TELEMETRY.test(await fs.readFile(f, 'utf8')), `${path.relative(SRC, f)} carga o usa telemetría`);
    checked += 1;
  }
  assert.ok(checked > 50);
  assert.ok(!/<script[^>]+src="https?:/.test(await fs.readFile(path.resolve(SRC, '../index.html'), 'utf8')), 'index.html no carga scripts externos');
});

test('the Meta Pixel — the only third-party tool the app can load — is kept out of /plataforma, where the searches are typed', async () => {
  const { isPrivateAreaPath, setPrivateArea, initMetaPixel } = await import('../src/lib/metaPixel.js');
  for (const p of ['/plataforma', '/plataforma/', '/plataforma/inmuebles']) assert.equal(isPrivateAreaPath(p), true, p);
  for (const p of ['/', '/inmuebles', '/inmuebles/mijas-diamante-44', '/plataformas', '/auth', undefined, null]) assert.equal(isPrivateAreaPath(p), false, String(p));

  // Navegador simulado: consentimiento de marketing concedido y el Pixel ya cargado en una página pública.
  const injected = [];
  const fbq = (...a) => injected.push(a);
  const listeners = [];
  const g = globalThis;
  const saved = { window: g.window, document: g.document, localStorage: g.localStorage };
  g.window = { fbq, location: { pathname: '/' } };
  g.localStorage = { getItem: () => JSON.stringify({ marketing: true }) };
  g.document = { addEventListener: (t, fn) => listeners.push([t, fn]), createElement: () => ({}), getElementsByTagName: () => [{ parentNode: { insertBefore() {} } }] };
  try {
    setPrivateArea(true);   // la persona entra en /plataforma
    assert.deepEqual(injected.pop(), ['consent', 'revoke']);
    setPrivateArea(false);  // y vuelve a una página pública
    assert.deepEqual(injected.pop(), ['consent', 'grant']);

    // Retirada del consentimiento dentro de /plataforma: al volver a una página pública el Pixel sigue revocado.
    g.localStorage = { getItem: () => JSON.stringify({ marketing: false }) };
    setPrivateArea(false);
    assert.deepEqual(injected.pop(), ['consent', 'revoke'], 'no se pisa la retirada del consentimiento');
    g.localStorage = { getItem: () => JSON.stringify({ marketing: true }) };

    // Carga directa en /plataforma con consentimiento: el Pixel NO se inyecta, ni al arrancar ni al conceder consentimiento.
    delete g.window.fbq;
    setPrivateArea(true);
    initMetaPixel();
    for (const [, fn] of listeners) fn({ detail: { marketing: true } });
    assert.equal(g.window.fbq, undefined, 'el Pixel no se carga en el área privada');
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete g[k]; else g[k] = v; }
  }
  // App avisa al Pixel en cada cambio de ruta.
  const app = await fs.readFile(path.join(SRC, 'App.jsx'), 'utf8');
  assert.match(app, /setPrivateArea\(isPrivateAreaPath\(pathname\)\)/);
});
