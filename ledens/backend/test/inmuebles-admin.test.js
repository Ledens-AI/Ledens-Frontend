import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import express from 'express';
import { createInmueblesRouter, createInmueblesWebhookRouter } from '../src/routes/inmuebles.js';
import { InmueblesService } from '../src/marketing/service.js';
import { emailVerificationMessage } from '../src/marketing/mensajes.js';
import { sha256 } from '../src/marketing/cal.js';
import { requireSameOrigin } from '../src/auth/origin.js';
import { errorHandler } from '../src/app.js';
import { INQUIRY_STATUSES, cleanNote } from '../src/marketing/validation.js';

// Panel de interesados (Plataforma → Inmuebles) sobre PGlite con las migraciones 060, 061 y 062:
// acceso, listado (filtros, búsqueda, orden, paginación en servidor), indicadores, ficha,
// cambios de estado y notas (persistencia + auditoría + histórico), retirada de consentimientos,
// agenda por día de Madrid, estadísticas y no exposición de datos sensibles.
// Reloj fijo: viernes 18 dic 2026, 11:00 en Madrid (10:00 UTC).
const NOW = new Date('2026-12-18T10:00:00Z');
const SLUG = 'mijas-diamante-44';
const OTHER = 'otro-inmueble';
const ORIGIN = 'https://ledens.test';
const SECRET = 'whsec_admin_test';
const admin = { id: '00000000-0000-4000-8000-000000000001', name: 'Admin Test', role: 'admin' };
let db, pool, server, base, svc;
const seenUrls = []; // lo que el servidor ve de cada petición (ruta + query): aquí no puede aparecer ningún dato personal
const q = async (sql, params) => (await db.query(sql, params)).rows;
const OTP_SECRET = 'admin-test-otp-secret-0123456789abcdef0123456789';
const SVC_ENV = { CAL_BOOKING_URL: 'https://cal.com/ledens/visita', CAL_WEBHOOK_SECRET: SECRET, INMUEBLES_OTP_SECRET: OTP_SECRET };
process.env.INMUEBLES_OTP_SECRET = OTP_SECRET;
const iso = (d) => new Date(d).toISOString();

const authenticate = (req, res, next) => {
  if (req.get('x-test-admin') === '1') { req.user = admin; return next(); }
  const role = req.get('x-test-role');
  return role ? res.status(403).json({ error: 'No tienes permiso para esto' }) : res.status(401).json({ error: 'No autenticado' });
};
const ADMIN = { 'x-test-admin': '1' };
const get = (path, headers = ADMIN) => fetch(`${base}/api/inmuebles${path}`, { headers });
const getJson = async (path) => { const r = await get(path); assert.equal(r.status, 200, `${path} → ${r.status}`); return r.json(); };
const write = (method, path, body, headers = {}) => fetch(`${base}/api/inmuebles${path}`, {
  method, headers: { 'content-type': 'application/json', ...ADMIN, origin: ORIGIN, ...headers }, body: JSON.stringify(body),
});
const patch = (id, body, headers) => write('PATCH', `/admin/consultas/${id}`, body, headers);
const names = (rows) => rows.map((r) => r.full_name);

// Búsquedas: POST con cuerpo JSON (los criterios nunca van en la URL). Los casos se escriben con la sintaxis de la
// antigua query string (`q=garcia&tam=3`) y se traducen al cuerpo `{ filtros: {…}, orden, dir, pagina, tam }`:
// así cada comprobación sigue siendo comparable con la que hacía el GET anterior.
const PAGING = new Set(['orden', 'dir', 'pagina', 'tam']);
const INTS = new Set(['pagina', 'tam']);
const bodyFrom = (qs = '') => {
  const filtros = {}, body = {};
  for (const [k, raw] of new URLSearchParams(qs)) {
    const v = INTS.has(k) && /^-?\d+$/.test(raw) ? Number(raw) : raw;
    const t = PAGING.has(k) ? body : filtros;
    t[k] = k in t ? [].concat(t[k], v) : v; // un parámetro repetido ⇒ lista (que el servidor debe rechazar)
  }
  if (Object.keys(filtros).length) body.filtros = filtros;
  return body;
};
const SEARCH = { list: '/admin/consultas/buscar', summary: '/admin/resumen', stats: '/admin/estadisticas' };
const post = (path, body, headers = ADMIN) => fetch(`${base}/api/inmuebles${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, ...headers }, body: JSON.stringify(body),
});
const searchRaw = (kind, qs) => post(SEARCH[kind], bodyFrom(qs));
const searchJson = async (kind, qs) => { const r = await searchRaw(kind, qs); assert.equal(r.status, 200, `${kind} ${qs} → ${r.status}`); return r.json(); };
const list = (qs) => searchJson('list', qs);
const summary = (qs) => searchJson('summary', qs);
const stats = (qs) => searchJson('stats', qs);

// ── Datos de prueba ───────────────────────────────────────────────────────────
const ids = {}; // clave → id de la consulta
async function seed(key, o) {
  const d = {
    slug: SLUG, status: 'nuevo_interesado', source: null, captured: '2026-12-10T10:00:00Z', mode: 'contado', savings: null,
    mortgage: null, timeframe: '1_3m', consents: [], appts: [], note: null, extraQualifications: [], phone: '+34600000000', ...o,
  };
  const [c] = await q(
    `INSERT INTO marketing.contacts (full_name, email, phone) VALUES ($1, $2, $3)
     ON CONFLICT ((lower(email))) DO UPDATE SET full_name = EXCLUDED.full_name RETURNING id`, [d.name, d.email, d.phone]);
  const [i] = await q(
    `INSERT INTO marketing.property_inquiries (property_id, contact_id, status, access_token_hash, utm_source, utm_medium, utm_campaign, utm_content, entry_url, referrer, captured_at, internal_note, created_at, updated_at)
     SELECT p.id, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $11, $11 FROM marketing.properties p WHERE p.slug = $1 RETURNING id`,
    [d.slug, c.id, d.status, `tokenhash-${key}`, d.source, d.source ? 'portal' : null, d.source ? 'camp_1' : null, null,
      d.source ? `/inmuebles/${d.slug}?utm_source=${d.source}` : null, d.source ? 'www.idealista.com/inmueble/1' : null, d.captured, d.note]);
  ids[key] = i.id;
  for (const x of [{ at: d.captured, mode: d.mode, savings: d.savings, mortgage: d.mortgage, timeframe: d.timeframe }, ...d.extraQualifications]) {
    await q(`INSERT INTO marketing.buyer_qualifications (inquiry_id, purchase_mode, savings_range, mortgage_status, purchase_timeframe, created_at) VALUES ($1,$2,$3,$4,$5,$6)`,
      [i.id, x.mode, x.savings, x.mortgage, x.timeframe, x.at]);
  }
  for (const k of d.consents) {
    await q(`INSERT INTO marketing.consents (contact_id, inquiry_id, purpose, status, text_version, language, source, recorded_at) VALUES ($1,$2,$3,$4,'inmuebles-2026-12-18','es','inmueble:test',$5)`,
      [c.id, i.id, k.purpose, k.status, k.at || d.captured]);
  }
  for (const a of d.appts) {
    await q(`INSERT INTO marketing.appointments (inquiry_id, contact_id, property_id, provider_booking_uid, starts_at, ends_at, status, manage_url, created_at, updated_at)
             SELECT $1, $2, i.property_id, $3, $4::timestamptz, $4::timestamptz + interval '30 minutes', $5, $6, $7, $7 FROM marketing.property_inquiries i WHERE i.id = $1`,
      [i.id, c.id, a.uid, a.start, a.status, `https://cal.com/booking/${a.uid}`, a.created || d.captured]);
  }
  await q(`INSERT INTO marketing.inquiry_events (inquiry_id, kind, from_status, to_status, source, created_at) VALUES ($1,'status',NULL,'nuevo_interesado','formulario',$2)`, [i.id, d.captured]);
  if (d.status !== 'nuevo_interesado') {
    await q(`INSERT INTO marketing.inquiry_events (inquiry_id, kind, from_status, to_status, source, created_at) VALUES ($1,'status','nuevo_interesado',$2,'cal',$3::timestamptz + interval '1 hour')`, [i.id, d.status, d.captured]);
  }
  return i.id;
}
const both = (alerts, reno, at) => [{ purpose: 'property_alerts', status: alerts, at }, { purpose: 'renovation_marketing', status: reno, at }];

before(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  db = new PGlite();
  pool = { query: (...a) => db.query(...a), connect: async () => ({ query: (...a) => db.query(...a), release() {} }) };
  await db.exec(`
    CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid());
    CREATE TABLE audit_log(id bigint GENERATED ALWAYS AS IDENTITY, actor_id uuid, actor_label text, action text, target_id uuid, target_label text, detail text);
    CREATE SCHEMA ledens;
    CREATE TABLE ledens.transaction_alerts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_key text NOT NULL UNIQUE, event_type text NOT NULL, status text NOT NULL,
      reason text, document_id uuid, payload jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(), delivered_at timestamptz, lease_token uuid,
      lease_until timestamptz, attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(), last_error text);`);
  for (const f of ['060_marketing_inmuebles.sql', '061_marketing_panel_interesados.sql', '062_marketing_verificacion_email.sql']) {
    await db.exec(await fs.readFile(new URL(`../src/db/migrations/${f}`, import.meta.url), 'utf8'));
  }
  await q(`INSERT INTO marketing.properties (slug, title, locality, price_eur, status) VALUES ($1, 'Otro inmueble de prueba', 'Fuengirola', 250000, 'published')`, [OTHER]);

  // 8 consultas de 7 personas distintas (María está interesada en dos inmuebles).
  await seed('maria', { name: 'María García López', email: 'maria@example.com', phone: '+34600111222', status: 'pendiente_de_visita', source: 'idealista',
    captured: '2026-12-17T23:30:00Z' /* 00:30 del 18 en Madrid */, mode: 'hipoteca', savings: '75k_100k', mortgage: 'preaprobada', timeframe: '1_3m',
    extraQualifications: [{ at: '2026-12-10T09:00:00Z', mode: 'valorando', savings: null, mortgage: null, timeframe: 'gt_6m' }],
    consents: both('granted', 'not_granted'), appts: [{ uid: 'bk-maria', start: '2026-12-21T17:00:00Z', status: 'confirmed' }] });
  await seed('jose', { name: 'José Ángel Pérez', email: 'jose@example.com', phone: '+34611222333', status: 'visita_confirmada', source: 'fotocasa',
    captured: '2026-12-11T23:30:00Z' /* 00:30 del 12 en Madrid: dentro de los 7 días */, mode: 'contado', timeframe: '3_6m', consents: both('granted', 'granted'),
    appts: [{ uid: 'bk-jose-old', start: '2026-12-14T17:00:00Z', status: 'cancelled' }, { uid: 'bk-jose', start: '2026-12-18T16:00:00Z', status: 'confirmed' }] });
  await seed('lucia', { name: 'Lucía Fernández Gil', email: 'lucia@example.com', phone: '+34622333444', status: 'nuevo_interesado', source: null,
    captured: '2026-12-18T08:00:00Z', mode: 'valorando', timeframe: 'explorando', consents: both('not_granted', 'not_granted'),
    appts: [{ uid: 'bk-lucia', start: '2026-12-18T23:30:00Z' /* 00:30 del 19 en Madrid */, status: 'confirmed' }] });
  await seed('pedro', { name: 'Pedro Sánchez Ruiz', email: 'pedro@example.com', phone: '+34633444555', status: 'visita_realizada', source: 'Idealista',
    captured: '2026-12-01T10:00:00Z', mode: 'condicionada_venta', savings: '100k_150k', timeframe: 'lt_30d', note: 'Quiere ver el garaje',
    consents: [{ purpose: 'property_alerts', status: 'granted', at: '2026-12-01T10:00:00Z' }, { purpose: 'property_alerts', status: 'withdrawn', at: '2026-12-08T10:00:00Z' },
      { purpose: 'renovation_marketing', status: 'not_granted', at: '2026-12-01T10:00:00Z' }],
    appts: [{ uid: 'bk-pedro', start: '2026-12-05T16:00:00Z', status: 'confirmed' }] });
  await seed('ana', { name: 'Ana Belén Ortega', email: 'abelen@example.com', phone: '+34644555666', status: 'oferta_recibida', source: 'idealista',
    captured: '2026-11-20T10:00:00Z', mode: 'hipoteca', savings: 'gt_150k', mortgage: 'solicitando', timeframe: 'gt_6m', note: 'Oferta de 350.000',
    consents: both('granted', 'granted'), appts: [{ uid: 'bk-ana', start: '2026-12-20T22:30:00Z' /* domingo 23:30 en Madrid */, status: 'confirmed' }] });
  await seed('marta', { name: 'Marta Ruiz Vega', email: 'marta@example.com', phone: '+34655666777', status: 'no_interesado', source: 'meta',
    captured: '2026-12-11T22:30:00Z' /* 23:30 del 11: fuera de los 7 días */, mode: 'hipoteca', savings: 'lt_50k', mortgage: 'sin_consultar', timeframe: '3_6m',
    consents: both('not_granted', 'not_granted'),
    appts: [{ uid: 'bk-marta-old', start: '2026-12-22T17:00:00Z', status: 'rescheduled' }, { uid: 'bk-marta', start: '2026-12-23T17:00:00Z', status: 'confirmed' }] });
  await seed('hugo', { name: 'Hugo Conflicto Díaz', email: 'hugo@example.com', phone: '+34666777888', status: 'pendiente_de_visita', source: null,
    captured: '2026-12-15T10:00:00Z', mode: 'contado', timeframe: '1_3m', consents: both('not_granted', 'not_granted'),
    appts: [{ uid: 'bk-hugo', start: '2026-12-19T09:00:00Z', status: 'conflict' }] });
  await seed('maria2', { name: 'María García López', email: 'maria@example.com', slug: OTHER, status: 'nuevo_interesado', source: null,
    captured: '2026-12-18T09:00:00Z', mode: 'valorando', timeframe: 'explorando', consents: both('granted', 'not_granted') });

  svc = new InmueblesService(pool, { env: SVC_ENV, now: () => NOW });
  const app = express();
  app.use('/api/inmuebles/webhooks', createInmueblesWebhookRouter({ service: svc, env: { CAL_WEBHOOK_SECRET: SECRET } }));
  app.use(express.json({ limit: '64kb' }));
  app.use((req, _res, next) => { seenUrls.push(`${req.method} ${req.originalUrl}`); next(); });
  // Con la guarda de origen REAL (la de producción), no una simulada.
  app.use('/api/inmuebles', createInmueblesRouter({ service: svc, authenticate, sameOrigin: requireSameOrigin({ origin: ORIGIN }), consultLimiter: (_q, _r, n) => n(), adminLimiter: (_q, _r, n) => n() }));
  app.use(errorHandler); // el real: un JSON mal formado (o `null`, o un texto) responde 400 sin registrar el cuerpo
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server?.close(); await db?.close(); });

// Va PRIMERA a propósito: compara con datos sembrados «limpios», antes de que otras pruebas añadan o cambien filas.
test('privacy: the POST searches return exactly what the previous GET implementation returned (golden captured from it)', async () => {
  const golden = JSON.parse(await fs.readFile(new URL('./fixtures/inmuebles-admin-busqueda-golden.json', import.meta.url), 'utf8'));
  const inv = Object.fromEntries(Object.entries(ids).map(([k, v]) => [v, k]));
  const norm = (o) => JSON.parse(JSON.stringify(o, (_k, v) => (typeof v === 'string' && inv[v] ? `#${inv[v]}` : v)));
  let n = 0;
  for (const kind of ['list', 'summary', 'stats']) {
    for (const [qs, expected] of Object.entries(golden[kind])) {
      assert.deepEqual(norm(await searchJson(kind, qs)), expected, `${kind} ${qs}`);
      n += 1;
    }
  }
  assert.ok(n >= 40);
});

// ── Acceso ───────────────────────────────────────────────────────────────────
test('access: every admin endpoint is checked on the server — anonymous 401, jefe/client 403, admin 200; never cached', async () => {
  const id = ids.maria;
  const reads = [`/admin/consultas/${id}`, '/admin/opciones', '/admin/visitas'];
  for (const p of reads) {
    assert.equal((await get(p, {})).status, 401, `${p} sin sesión`);
    assert.equal((await get(p, { 'x-test-role': 'jefe' })).status, 403, `${p} jefe`);
    assert.equal((await get(p, { 'x-test-role': 'client' })).status, 403, `${p} cliente`);
    const ok = await get(p);
    assert.equal(ok.status, 200, `${p} admin`);
    assert.match(ok.headers.get('cache-control'), /no-store/);
    assert.match(ok.headers.get('cache-control'), /private/);
  }
  // Las búsquedas (POST con cuerpo JSON) y las rutas GET retiradas: mismo control de acceso en el servidor.
  for (const [kind, path] of Object.entries(SEARCH)) {
    assert.equal((await post(path, {}, {})).status, 401, `${kind} sin sesión`);
    assert.equal((await post(path, {}, { 'x-test-role': 'jefe' })).status, 403, `${kind} jefe`);
    assert.equal((await post(path, {}, { 'x-test-role': 'client' })).status, 403, `${kind} cliente`);
    const ok = await post(path, {});
    assert.equal(ok.status, 200, `${kind} admin`);
    assert.match(ok.headers.get('cache-control'), /private, no-store, max-age=0/);
    assert.equal(ok.headers.get('pragma'), 'no-cache');
    assert.match(ok.headers.get('vary'), /Cookie/i);
  }
  for (const p of ['/admin/consultas', '/admin/resumen', '/admin/estadisticas']) {
    assert.equal((await get(p, {})).status, 401, `${p} (retirada) sin sesión`);
    assert.equal((await get(p, { 'x-test-role': 'jefe' })).status, 403, `${p} (retirada) jefe`);
  }
  // También los errores y los rechazos llevan no-store (no se cachean respuestas con datos personales).
  assert.match((await get('/admin/consultas', {})).headers.get('cache-control'), /no-store/);
  assert.match((await post(SEARCH.list, {}, {})).headers.get('cache-control'), /no-store/);
  assert.match((await post(SEARCH.list, { filtros: { estado: 'inventado' } })).headers.get('cache-control'), /private, no-store, max-age=0/);
  for (const [method, path, body] of [['PATCH', `/admin/consultas/${id}`, { status: 'no_interesado' }], ['POST', `/admin/consultas/${id}/consentimientos/property_alerts/retirada`, { via: 'email' }]]) {
    for (const h of [{ 'x-test-admin': '' }, { 'x-test-admin': '', 'x-test-role': 'jefe' }]) {
      const r = await write(method, path, body, h);
      assert.ok([401, 403].includes(r.status), `${method} ${path} → ${r.status}`);
    }
  }
  assert.equal((await q('SELECT status FROM marketing.property_inquiries WHERE id = $1', [id]))[0].status, 'pendiente_de_visita');
  // Los endpoints públicos no devuelven datos de otras personas (no existe lectura pública).
  assert.equal((await fetch(`${base}/api/inmuebles/consultas`)).status, 404);
  assert.equal((await fetch(`${base}/api/inmuebles/${SLUG}/consultas`)).status, 404);
});

test('access: writes — and the POST searches, which carry the session cookie too — are only accepted from our own origin', async () => {
  const id = ids.maria;
  for (const origin of ['https://evil.example', undefined]) {
    const headers = origin ? { origin } : {};
    const r = await fetch(`${base}/api/inmuebles/admin/consultas/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', ...ADMIN, ...headers }, body: JSON.stringify({ status: 'no_interesado' }) });
    assert.equal(r.status, 403);
    // Búsquedas con datos personales en el cuerpo: un origen ajeno o sin origen se rechaza ANTES de leer el cuerpo.
    for (const path of Object.values(SEARCH)) {
      const s = await fetch(`${base}/api/inmuebles${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...ADMIN, ...headers }, body: JSON.stringify({ filtros: { q: 'maria@example.com' } }) });
      assert.equal(s.status, 403, `${path} origin=${origin}`);
      const body = await s.json();
      assert.ok(!('consultas' in body) && !('contacts' in body) && !('scope' in body));
    }
  }
  assert.equal((await q('SELECT status FROM marketing.property_inquiries WHERE id = $1', [id]))[0].status, 'pendiente_de_visita');
});

// ── Listado ──────────────────────────────────────────────────────────────────
test('list: only what the table needs — no tokens, notes, booking links or free attribution', async () => {
  const { consultas, total } = await list('');
  assert.equal(total, 8);
  const maria = consultas.find((c) => c.id === ids.maria);
  assert.deepEqual(Object.keys(maria).sort(), [
    'captured_at', 'email', 'full_name', 'has_note', 'id', 'language', 'mortgage_status', 'next_visit_at', 'next_visit_ends_at', 'phone',
    'property_title', 'purchase_mode', 'purchase_timeframe', 'savings_range', 'slug', 'source', 'status', 'updated_at',
  ]);
  // Calificación = la ÚLTIMA (la anterior, «valorando», es historia); próxima visita = la siguiente confirmada.
  assert.equal(maria.purchase_mode, 'hipoteca');
  assert.equal(maria.mortgage_status, 'preaprobada');
  assert.equal(iso(maria.next_visit_at), '2026-12-21T17:00:00.000Z');
  assert.equal(maria.source, 'idealista');
  assert.equal(iso(maria.captured_at), '2026-12-17T23:30:00.000Z');
  assert.equal(maria.has_note, false);
  assert.equal(consultas.find((c) => c.id === ids.pedro).has_note, true);
  const raw = JSON.stringify(consultas);
  assert.ok(!/tokenhash|cal\.com\/booking|internal_note|Quiere ver el garaje|entry_url/.test(raw));
  // Pedro tuvo una visita pasada: ya no es «próxima». Hugo tiene un conflicto, no una visita confirmada.
  assert.equal(consultas.find((c) => c.id === ids.pedro).next_visit_at, null);
  assert.equal(consultas.find((c) => c.id === ids.hugo).next_visit_at, null);
  assert.equal(consultas.find((c) => c.id === ids.pedro).source, 'idealista'); // sin distinguir mayúsculas
});

test('filters: each one narrows the list, they combine, and the total follows them', async () => {
  const f = async (qs) => { const r = await list(`${qs}`); return { keys: Object.entries(ids).filter(([, v]) => r.consultas.some((c) => c.id === v)).map(([k]) => k).sort(), total: r.total }; };
  assert.deepEqual(await f(`inmueble=${SLUG}`), { keys: ['ana', 'hugo', 'jose', 'lucia', 'maria', 'marta', 'pedro'], total: 7 });
  assert.deepEqual(await f(`inmueble=${OTHER}`), { keys: ['maria2'], total: 1 });
  assert.deepEqual(await f('estado=pendiente_de_visita'), { keys: ['hugo', 'maria'], total: 2 });
  assert.deepEqual(await f('estado=oferta_recibida'), { keys: ['ana'], total: 1 });
  assert.deepEqual(await f('modalidad=hipoteca'), { keys: ['ana', 'maria', 'marta'], total: 3 });
  assert.deepEqual(await f('modalidad=valorando'), { keys: ['lucia', 'maria2'], total: 2 });
  assert.deepEqual(await f('ahorros=75k_100k'), { keys: ['maria'], total: 1 });
  assert.deepEqual(await f('ahorros=sin_indicar'), { keys: ['hugo', 'jose', 'lucia', 'maria2'], total: 4 });
  assert.deepEqual(await f('hipoteca=preaprobada'), { keys: ['maria'], total: 1 });
  assert.deepEqual(await f('hipoteca=no_aplica'), { keys: ['hugo', 'jose', 'lucia', 'maria2', 'pedro'], total: 5 });
  assert.deepEqual(await f('plazo=3_6m'), { keys: ['jose', 'marta'], total: 2 });
  assert.deepEqual(await f('origen=idealista'), { keys: ['ana', 'maria', 'pedro'], total: 3 });
  assert.deepEqual(await f('origen=IDEALISTA'), { keys: ['ana', 'maria', 'pedro'], total: 3 });
  assert.deepEqual(await f('origen=directo'), { keys: ['hugo', 'lucia', 'maria2'], total: 3 });
  assert.deepEqual(await f('visitas=con'), { keys: ['ana', 'jose', 'lucia', 'maria', 'marta'], total: 5 });
  assert.deepEqual(await f('visitas=sin'), { keys: ['hugo', 'maria2', 'pedro'], total: 3 });
  // Combinados.
  assert.deepEqual(await f('modalidad=hipoteca&origen=idealista'), { keys: ['ana', 'maria'], total: 2 });
  assert.deepEqual(await f('modalidad=hipoteca&origen=idealista&q=ortega'), { keys: ['ana'], total: 1 });
  assert.deepEqual(await f('estado=no_interesado&visitas=con&plazo=3_6m'), { keys: ['marta'], total: 1 });
  assert.deepEqual(await f('estado=no_interesado&origen=directo'), { keys: [], total: 0 });
});

test('filters: capture dates are Madrid days (00:30 Madrid on the 18th is the 18th, even if it is the 17th in UTC)', async () => {
  const f = async (qs) => (await list(`${qs}`)).consultas.map((c) => c.id).sort();
  const keysOf = (list) => Object.entries(ids).filter(([, v]) => list.includes(v)).map(([k]) => k).sort();
  assert.deepEqual(keysOf(await f('desde=2026-12-18')), ['lucia', 'maria', 'maria2']);
  assert.deepEqual(keysOf(await f('hasta=2026-12-17')), ['ana', 'hugo', 'jose', 'marta', 'pedro']);
  assert.deepEqual(keysOf(await f('desde=2026-12-12&hasta=2026-12-17')), ['hugo', 'jose']);
  assert.deepEqual(keysOf(await f('desde=2026-12-11&hasta=2026-12-11')), ['marta']); // 23:30 del 11 en Madrid
  assert.deepEqual(keysOf(await f('desde=2026-12-19')), []);
});

test('search: name, phone or email — case/accent-insensitive, digits-only for phones, wildcards and SQL are inert', async () => {
  const s = async (term) => { const r = await list(`q=${encodeURIComponent(term)}`); return { names: names(r.consultas).sort(), total: r.total }; };
  assert.deepEqual(await s('garcia'), { names: ['María García López', 'María García López'], total: 2 }); // sus dos consultas
  assert.deepEqual(await s('MARÍA'), { names: ['María García López', 'María García López'], total: 2 });
  assert.deepEqual((await s('ÁNGEL')).names, ['José Ángel Pérez']);
  assert.deepEqual((await s('angel')).names, ['José Ángel Pérez']);
  assert.deepEqual((await s('600 111')).names, ['María García López', 'María García López']);   // teléfono +34600111222
  assert.deepEqual((await s('+34 611')).names, ['José Ángel Pérez']);
  assert.deepEqual((await s('(644) 555')).names, ['Ana Belén Ortega']);
  assert.deepEqual((await s('abelen@')).names, ['Ana Belén Ortega']);   // correo
  assert.equal((await s('example.com')).total, 8);
  assert.equal((await s('zzz-no-existe')).total, 0);
  // Comodines y SQL: se buscan como texto literal.
  assert.equal((await s('%')).total, 0);
  assert.equal((await s('_')).total, 0);
  assert.equal((await s("' OR 1=1 --")).total, 0);
  assert.equal((await s("'; DROP TABLE marketing.contacts; --")).total, 0);
  assert.equal((await q('SELECT count(*)::int n FROM marketing.contacts'))[0].n, 7);
  assert.equal((await searchRaw('list', `q=${'a'.repeat(101)}`)).status, 400);
});

test('filters: values outside the closed lists, repeated parameters and bad dates are rejected (400), never interpolated', async () => {
  for (const qs of ['estado=inventado', 'modalidad=x', 'ahorros=1000000', 'hipoteca=x', 'plazo=ayer', 'visitas=quizas', 'desde=18/12/2026',
    'desde=2026-02-31', 'hasta=mañana', "inmueble=a';--", 'estado=nuevo_interesado&estado=no_interesado', 'q=a&q=b', 'orden=nombre', 'dir=sideways', 'pagina=abc', 'tam=-1']) {
    const r = await searchRaw('list', qs);
    assert.equal(r.status, 400, qs);
    assert.ok((await r.json()).code);
  }
  assert.equal((await searchRaw('summary', 'estado=inventado')).status, 400);
  assert.equal((await searchRaw('stats', 'origen=' + 'a'.repeat(101))).status, 400);
});

test('sorting: by capture date, next visit (empty ones last) and commercial status', async () => {
  const order = async (qs) => (await list(`${qs}`)).consultas;
  const byCapture = await order('orden=captacion&dir=desc');
  assert.equal(byCapture[0].id, ids.maria2);
  assert.equal((await order('orden=captacion&dir=asc'))[0].id, ids.ana);
  assert.deepEqual(byCapture.map((c) => +new Date(c.captured_at)), [...byCapture.map((c) => +new Date(c.captured_at))].sort((a, b) => b - a));
  // Orden por defecto: más recientes primero.
  assert.deepEqual((await order('')).map((c) => c.id), byCapture.map((c) => c.id));

  const asc = await order('orden=visita&dir=asc');
  assert.deepEqual(asc.slice(0, 5).map((c) => c.id), [ids.jose, ids.lucia, ids.ana, ids.maria, ids.marta]);
  assert.ok(asc.slice(5).every((c) => c.next_visit_at === null)); // sin visita, al final
  const desc = await order('orden=visita&dir=desc');
  assert.deepEqual(desc.slice(0, 5).map((c) => c.id), [ids.marta, ids.maria, ids.ana, ids.lucia, ids.jose]);
  assert.ok(desc.slice(5).every((c) => c.next_visit_at === null)); // también al final

  const flow = (await order('orden=estado&dir=asc')).map((c) => INQUIRY_STATUSES.indexOf(c.status));
  assert.deepEqual(flow, [...flow].sort((a, b) => a - b));
  assert.equal(INQUIRY_STATUSES[flow[0]], 'nuevo_interesado');
  const rev = (await order('orden=estado&dir=desc')).map((c) => INQUIRY_STATUSES.indexOf(c.status));
  assert.deepEqual(rev, [...rev].sort((a, b) => b - a));
});

test('pagination happens on the server: pages do not overlap, total ignores the page, sizes are bounded (out of range ⇒ 400)', async () => {
  const pages = [];
  for (const p of [1, 2, 3]) pages.push(await list(`tam=3&pagina=${p}&orden=captacion&dir=asc`));
  assert.deepEqual(pages.map((p) => p.consultas.length), [3, 3, 2]);
  assert.ok(pages.every((p) => p.total === 8 && p.tam === 3));
  const all = pages.flatMap((p) => p.consultas.map((c) => c.id));
  assert.equal(new Set(all).size, 8);
  assert.equal(all[0], ids.ana);
  const beyond = await list('tam=3&pagina=4');
  assert.deepEqual([beyond.consultas.length, beyond.total], [0, 8]);
  assert.equal((await list('tam=100')).tam, 100);
  // Fuera de límites se rechaza (no se recorta en silencio).
  for (const qs of ['tam=101', 'tam=5000', 'tam=0', 'pagina=0', 'pagina=100001']) assert.equal((await searchRaw('list', qs)).status, 400, qs);
  assert.equal((await list('')).tam, 25);
  assert.equal((await list('')).pagina, 1);
  // Con filtros, la paginación cuenta lo filtrado.
  const f = await list('modalidad=hipoteca&tam=2&pagina=2');
  assert.deepEqual([f.consultas.length, f.total], [1, 3]);
});

// ── Indicadores ──────────────────────────────────────────────────────────────
test('summary: real figures, with the same filters as the table; unique contacts are not inquiries', async () => {
  const s = await summary('');
  assert.deepEqual(s, {
    contacts: 7, inquiries: 8,
    new_last_7_days: 5, new_since: '2026-12-12',  // 7 días naturales de Madrid, hoy incluido
    visits_pending: 2, visits_confirmed: 1, visits_done: 1, offers: 1,
  });
  // Filtrado por inmueble: María cuenta una vez en cada inmueble.
  const prop = await summary(`inmueble=${OTHER}`);
  assert.deepEqual([prop.contacts, prop.inquiries, prop.visits_pending], [1, 1, 0]);
  const hip = await summary('modalidad=hipoteca');
  assert.deepEqual([hip.contacts, hip.inquiries, hip.visits_pending, hip.offers, hip.visits_confirmed], [3, 3, 1, 1, 0]);
  const search = await summary('q=garcia');
  assert.deepEqual([search.contacts, search.inquiries], [1, 2]);
  const dates = await summary('desde=2026-12-18');
  assert.deepEqual([dates.inquiries, dates.new_last_7_days], [3, 3]);
  // Siempre coincide con el total del listado con los mismos filtros.
  for (const qs of ['estado=visita_confirmada', 'origen=idealista', 'visitas=con&plazo=3_6m', 'q=ruiz']) {
    assert.equal((await summary(`${qs}`)).inquiries, (await list(`${qs}`)).total, qs);
  }
  // Y el filtro de «nuevos» que usa la tarjeta devuelve exactamente esos mismos.
  assert.equal((await list(`desde=${s.new_since}`)).total, s.new_last_7_days);
});

test('options: properties and sources for the filter lists (no personal data)', async () => {
  const o = await getJson('/admin/opciones');
  assert.deepEqual(o.properties.map((p) => p.slug).sort(), [SLUG, OTHER].sort());
  assert.deepEqual(o.sources, ['directo', 'fotocasa', 'idealista', 'meta']);
  assert.ok(!/@|García/.test(JSON.stringify(o)));
});

// ── Ficha ────────────────────────────────────────────────────────────────────
test('detail: contact, qualification history, visit history, status history, attribution and consents', async () => {
  const f = await getJson(`/admin/consultas/${ids.maria}`);
  assert.equal(f.contact.full_name, 'María García López');
  assert.equal(f.contact.phone, '+34600111222');
  assert.equal(f.property.slug, SLUG);
  assert.equal(f.status, 'pendiente_de_visita');
  assert.equal(iso(f.captured_at), '2026-12-17T23:30:00.000Z');
  // Precualificaciones: la última primero; la anterior se conserva.
  assert.deepEqual(f.qualifications.map((x) => [x.purchase_mode, x.purchase_timeframe]), [['hipoteca', '1_3m'], ['valorando', 'gt_6m']]);
  assert.equal(f.qualifications[0].savings_range, '75k_100k');
  assert.equal(f.qualifications[0].mortgage_status, 'preaprobada');
  // Visitas.
  assert.equal(f.appointments.length, 1);
  assert.equal(iso(f.next_visit.starts_at), '2026-12-21T17:00:00.000Z');
  // Atribución completa.
  assert.deepEqual([f.attribution.source, f.attribution.medium, f.attribution.campaign], ['idealista', 'portal', 'camp_1']);
  assert.equal(f.attribution.entry_url, `/inmuebles/${SLUG}?utm_source=idealista`);
  assert.equal(f.attribution.referrer, 'www.idealista.com/inmueble/1');
  // Consentimientos: cada finalidad por separado, con fecha y versión del texto.
  assert.deepEqual(Object.fromEntries(Object.entries(f.consents.current).map(([k, v]) => [k, v.status])), { property_alerts: 'granted', renovation_marketing: 'not_granted' });
  assert.equal(f.consents.current.property_alerts.text_version, 'inmuebles-2026-12-18');
  assert.ok(f.consents.current.property_alerts.recorded_at);
  // Histórico de estados.
  assert.deepEqual(f.status_events.map((e) => [e.from_status, e.to_status, e.source]), [['nuevo_interesado', 'pendiente_de_visita', 'cal'], [null, 'nuevo_interesado', 'formulario']]);

  const jose = await getJson(`/admin/consultas/${ids.jose}`);
  assert.deepEqual(jose.appointments.map((a) => a.status), ['confirmed', 'cancelled']); // historial, más reciente primero
  const pedro = await getJson(`/admin/consultas/${ids.pedro}`);
  assert.equal(pedro.internal_note, 'Quiere ver el garaje');
  assert.equal(pedro.next_visit, null);
  assert.equal(pedro.consents.current.property_alerts.status, 'withdrawn');
  assert.deepEqual(pedro.consents.history.filter((c) => c.purpose === 'property_alerts').map((c) => c.status), ['withdrawn', 'granted']);
});

test('detail: never exposes access tokens, booking uids or the Cal.com management link', async () => {
  for (const key of ['maria', 'jose', 'marta']) {
    const raw = JSON.stringify(await getJson(`/admin/consultas/${ids[key]}`));
    assert.ok(!/tokenhash/.test(raw), 'token');
    assert.ok(!/cal\.com\/booking|manage_url|booking_uid|bk-/.test(raw), 'enlace de gestión / uid');
    assert.ok(!/access_token/.test(raw));
  }
  const listing = JSON.stringify(await list(''));
  assert.ok(!/tokenhash|cal\.com|manage_url|bk-/.test(listing));
  const agenda = JSON.stringify(await getJson('/admin/visitas?rango=todas'));
  assert.ok(!/tokenhash|cal\.com|manage_url|bk-/.test(agenda));
  assert.equal((await get('/admin/consultas/no-es-un-uuid')).status, 404);
  assert.equal((await get('/admin/consultas/00000000-0000-4000-8000-0000000000aa')).status, 404);
});

// ── Agenda ───────────────────────────────────────────────────────────────────
test('visits: grouped by Madrid day; today / tomorrow / this week / next weeks; cancelled and replaced ones are left out', async () => {
  const v = async (qs) => getJson(`/admin/visitas${qs}`);
  const hoy = await v('?rango=hoy');
  assert.equal(hoy.hoy, '2026-12-18');
  assert.deepEqual(hoy.citas.map((c) => [c.full_name, c.day, c.purchase_mode]), [['José Ángel Pérez', '2026-12-18', 'contado']]);
  // 23:30Z del 18 es 00:30 del 19 en Madrid: es «mañana», no «hoy».
  const manana = await v('?rango=manana');
  assert.deepEqual(manana.citas.map((c) => [c.full_name, c.day, c.status]), [['Lucía Fernández Gil', '2026-12-19', 'confirmed'], ['Hugo Conflicto Díaz', '2026-12-19', 'conflict']]); // 00:30 y 10:00 de Madrid
  // Esta semana termina el domingo 20: 23:30 del domingo en Madrid (22:30Z) aún cuenta.
  const semana = await v('?rango=semana');
  assert.deepEqual(semana.citas.map((c) => c.day), ['2026-12-18', '2026-12-19', '2026-12-19', '2026-12-20']);
  const prox = await v('?rango=proximas');
  assert.deepEqual(prox.citas.map((c) => [c.full_name, c.day]), [['María García López', '2026-12-21'], ['Marta Ruiz Vega', '2026-12-23']]);
  assert.deepEqual(semana.contadores, { hoy: 1, manana: 2, semana: 4, proximas: 2, todas: 6 });
  const todas = await v('?rango=todas');
  assert.equal(todas.citas.length, 6);
  assert.ok(todas.citas.every((c) => c.phone && c.property_title && c.inquiry_id && c.inquiry_status));
  // Orden cronológico.
  assert.deepEqual(todas.citas.map((c) => +new Date(c.starts_at)), [...todas.citas.map((c) => +new Date(c.starts_at))].sort((a, b) => a - b));
  // Por defecto, la semana. Por inmueble.
  assert.equal((await v('')).rango, 'semana');
  assert.equal((await v(`?rango=todas&inmueble=${OTHER}`)).citas.length, 0);
  assert.equal((await get('/admin/visitas?rango=ayer')).status, 400);
  assert.equal((await get('/admin/visitas?inmueble=a;b')).status, 400);
});

// ── Estadísticas ─────────────────────────────────────────────────────────────
test('stats: unique contacts vs inquiries, confirmed visits by source, modes, timeframes and consent shares — no conversion rates', async () => {
  const s = await stats('');
  assert.deepEqual(s.scope, { contacts: 7, inquiries: 8 });
  assert.deepEqual(s.by_source.map((x) => [x.source, x.contacts, x.inquiries, x.confirmed_visits]), [
    ['directo', 3, 3, 1], ['idealista', 3, 3, 3], ['fotocasa', 1, 1, 1], ['meta', 1, 1, 1],
  ]);
  // María entra por dos fuentes: la suma por fuente (8) supera los contactos únicos (7), y se dice así.
  assert.equal(s.by_source.reduce((n, x) => n + x.contacts, 0), 8);
  assert.equal(s.by_source.reduce((n, x) => n + x.inquiries, 0), s.scope.inquiries);
  const mode = (arr) => Object.fromEntries(arr.map((x) => [x.value, [x.contacts, x.inquiries]]));
  assert.deepEqual(mode(s.purchase_modes), { contado: [2, 2], hipoteca: [3, 3], condicionada_venta: [1, 1], valorando: [2, 2] });
  assert.deepEqual(mode(s.timeframes), { lt_30d: [1, 1], '1_3m': [2, 2], '3_6m': [2, 2], gt_6m: [1, 1], explorando: [2, 2] });
  assert.deepEqual(s.consents, { property_alerts: { granted: 3, pct: 42.9 }, renovation_marketing: { granted: 2, pct: 28.6 } });
  // Nada de tasas de conversión (no hay un número fiable de visitantes).
  assert.ok(!/conver|visitor|visitante|rate/i.test(JSON.stringify(Object.keys(s))));
  // Con filtros.
  const ide = await stats('origen=idealista');
  assert.deepEqual(ide.scope, { contacts: 3, inquiries: 3 });
  assert.deepEqual(ide.consents.property_alerts, { granted: 2, pct: 66.7 });
  const empty = await stats('desde=2027-01-01');
  assert.deepEqual(empty.scope, { contacts: 0, inquiries: 0 });
  assert.equal(empty.consents.property_alerts.pct, null);
  assert.deepEqual(empty.by_source, []);
});

// ── Cambios: estado, notas, auditoría ────────────────────────────────────────
test('update: status and note persist, are audited without personal data, and the history records who and how', async () => {
  const id = await seed('cambio', { name: 'Cambio Estado Prueba', email: 'cambio@example.com', status: 'nuevo_interesado', source: 'idealista' });
  const before = await getJson(`/admin/consultas/${id}`);

  const r1 = await patch(id, { status: 'oferta_recibida', updatedAt: before.updated_at });
  assert.equal(r1.status, 200);
  const j1 = await r1.json();
  assert.equal(j1.status, 'oferta_recibida');
  assert.equal(j1.changed, true);
  assert.equal((await q('SELECT status FROM marketing.property_inquiries WHERE id = $1', [id]))[0].status, 'oferta_recibida');

  const note = '  Llamar el lunes.\r\n\r\n\r\n\r\nPrefiere   tardes \u0007 ';
  const r2 = await patch(id, { note, updatedAt: j1.updated_at });
  assert.equal(r2.status, 200);
  const j2 = await r2.json();
  assert.equal(j2.internal_note, 'Llamar el lunes.\n\nPrefiere tardes'); // saltos de línea conservados, control y exceso limpiados
  assert.equal(j2.status, 'oferta_recibida');
  assert.equal(cleanNote(note), j2.internal_note);
  assert.equal((await q('SELECT internal_note FROM marketing.property_inquiries WHERE id = $1', [id]))[0].internal_note, j2.internal_note);

  // Estado y nota juntos, y la nota se puede vaciar.
  const j3 = await (await patch(id, { status: 'no_interesado', note: '   ', updatedAt: j2.updated_at })).json();
  assert.deepEqual([j3.status, j3.internal_note], ['no_interesado', null]);

  // Auditoría: qué se hizo y sobre qué consulta; jamás el texto de la nota.
  const log = await q(`SELECT actor_label, action, target_label, detail FROM audit_log WHERE target_label = $1 ORDER BY id`, [`Consulta ${id}`]);
  assert.deepEqual(log.map((l) => [l.action, l.detail]), [
    ['Estado de interesado modificado', 'nuevo_interesado → oferta_recibida'],
    ['Nota interna de interesado modificada', 'Nota añadida (34 caracteres)'.replace('34', String(j2.internal_note.length))],
    ['Estado de interesado modificado', 'oferta_recibida → no_interesado'],
    ['Nota interna de interesado modificada', 'Nota eliminada'],
  ]);
  assert.ok(log.every((l) => l.actor_label === 'Admin Test'));
  assert.ok(!JSON.stringify(log).includes('Llamar el lunes'));
  assert.ok(!/@example|Cambio Estado/.test(JSON.stringify(log)));

  // Histórico visible en la ficha.
  const ficha = await getJson(`/admin/consultas/${id}`);
  assert.deepEqual(ficha.status_events.filter((e) => e.kind === 'status').map((e) => [e.from_status, e.to_status, e.source, e.actor_label]), [
    ['oferta_recibida', 'no_interesado', 'admin', 'Admin Test'],
    ['nuevo_interesado', 'oferta_recibida', 'admin', 'Admin Test'],
    [null, 'nuevo_interesado', 'formulario', null],
  ]);
  assert.equal(ficha.status_events.filter((e) => e.kind === 'note').length, 2);
  assert.ok(!JSON.stringify(ficha.status_events).includes('Llamar'));
  // El histórico es solo de añadir.
  await assert.rejects(db.query(`UPDATE marketing.inquiry_events SET to_status = 'x'`), /solo de añadir/);
});

test('update: no-ops are not audited; stale edits, bad input and unknown ids are refused; nothing else is touched', async () => {
  const id = await seed('cambio2', { name: 'Cambio Dos Prueba', email: 'cambio2@example.com', status: 'pendiente_de_visita' });
  const auditCount = async () => (await q('SELECT count(*)::int n FROM audit_log'))[0].n;
  const a0 = await auditCount();
  const cur = await getJson(`/admin/consultas/${id}`);
  // Mismo estado: sin cambios, sin auditoría, sin histórico, sin tocar updated_at.
  const same = await (await patch(id, { status: 'pendiente_de_visita' })).json();
  assert.equal(same.changed, false);
  assert.equal(await auditCount(), a0);
  assert.equal(iso((await getJson(`/admin/consultas/${id}`)).updated_at), iso(cur.updated_at));
  // Edición sobre una versión vieja (alguien —o Cal.com— cambió la consulta mientras tanto).
  const first = await (await patch(id, { status: 'visita_realizada', updatedAt: cur.updated_at })).json();
  const stale = await patch(id, { status: 'oferta_recibida', updatedAt: cur.updated_at });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, 'stale');
  assert.equal((await q('SELECT status FROM marketing.property_inquiries WHERE id = $1', [id]))[0].status, 'visita_realizada');
  assert.equal((await patch(id, { status: 'oferta_recibida', updatedAt: first.updated_at })).status, 200);
  // Entradas no válidas.
  for (const [body, code] of [[{}, 'nothing_to_update'], [{ status: 'inventado' }, 'status_invalid'], [{ status: 7 }, 'status_invalid'], [{ note: 5 }, 'note_invalid'],
    [{ note: 'x'.repeat(2001) }, 'note_too_long'], [{ note: 'x'.repeat(4001) }, 'note_too_long'], [{ status: 'no_interesado', updatedAt: 'ayer' }, 'version_invalid']]) {
    const r = await patch(id, body);
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 40));
    assert.equal((await r.json()).code, code);
  }
  assert.equal((await patch(id, { note: 'x'.repeat(2000) })).status, 200); // el máximo exacto cabe
  assert.equal((await patch('00000000-0000-4000-8000-0000000000aa', { status: 'no_interesado' })).status, 404);
  assert.equal((await patch('no-uuid', { status: 'no_interesado' })).status, 404);
  assert.equal((await q('SELECT status FROM marketing.property_inquiries WHERE id = $1', [id]))[0].status, 'oferta_recibida');
});

test('update: a manual status never creates, cancels or confirms a booking; Cal.com keeps syncing afterwards', async () => {
  const id = await seed('manual', { name: 'Cambio Manual Prueba', email: 'manual@example.com', status: 'pendiente_de_visita',
    appts: [{ uid: 'bk-manual', start: '2026-12-22T17:00:00Z', status: 'confirmed' }] });
  const snap = async () => q(`SELECT provider_booking_uid, status, starts_at, ends_at, manage_url, updated_at FROM marketing.appointments ORDER BY provider_booking_uid`);
  const before = await snap();
  const count = (await q('SELECT count(*)::int n FROM marketing.appointments'))[0].n;
  for (const status of ['no_interesado', 'visita_confirmada', 'visita_realizada', 'oferta_recibida', 'operacion_cerrada', 'nuevo_interesado', 'pendiente_de_visita']) {
    assert.equal((await patch(id, { status })).status, 200);
  }
  assert.deepEqual(await snap(), before); // ni una cita creada, cancelada, confirmada ni modificada
  assert.equal((await q('SELECT count(*)::int n FROM marketing.appointments'))[0].n, count);
  assert.equal((await q('SELECT count(*)::int n FROM ledens.transaction_alerts'))[0].n, 0); // y ningún aviso al comprador

  // Cal.com sigue mandando: una cancelación real devuelve la consulta a «pendiente de visita» y queda en el histórico como 'cal'.
  await patch(id, { status: 'visita_confirmada' });
  const raw = JSON.stringify({ triggerEvent: 'BOOKING_CANCELLED', createdAt: '2026-12-18T09:00:00Z', payload: { uid: 'bk-manual', startTime: '2026-12-22T17:00:00Z', endTime: '2026-12-22T17:30:00Z' } });
  const sig = crypto.createHmac('sha256', SECRET).update(raw).digest('hex');
  const hook = await fetch(`${base}/api/inmuebles/webhooks/cal`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-cal-signature-256': sig }, body: raw });
  assert.equal((await hook.json()).outcome, 'applied');
  assert.equal((await q(`SELECT status FROM marketing.appointments WHERE provider_booking_uid = 'bk-manual'`))[0].status, 'cancelled');
  const ficha = await getJson(`/admin/consultas/${id}`);
  assert.equal(ficha.status, 'pendiente_de_visita');
  assert.deepEqual(ficha.status_events.filter((e) => e.kind === 'status').slice(0, 1).map((e) => [e.from_status, e.to_status, e.source]), [['visita_confirmada', 'pendiente_de_visita', 'cal']]);
});

// ── Consentimientos ──────────────────────────────────────────────────────────
test('consents: an admin can only RECORD a withdrawal asked by the buyer — append-only, audited, never a grant', async () => {
  const id = ids.jose; // ambos concedidos
  const url = (purpose) => `/admin/consultas/${id}/consentimientos/${purpose}/retirada`;
  assert.equal((await write('POST', url('property_alerts'), { via: 'sms' })).status, 400);
  assert.equal((await write('POST', url('property_alerts'), {})).status, 400);
  assert.equal((await write('POST', url('inventado'), { via: 'email' })).status, 400);
  const ok = await write('POST', url('property_alerts'), { via: 'email' });
  assert.equal(ok.status, 201);
  const row = await ok.json();
  assert.deepEqual([row.purpose, row.status, row.text_version, row.source], ['property_alerts', 'withdrawn', 'inmuebles-2026-12-18', 'admin:retirada:email']);
  // La otra finalidad no se toca.
  const ficha = await getJson(`/admin/consultas/${id}`);
  assert.deepEqual(Object.fromEntries(Object.entries(ficha.consents.current).map(([k, v]) => [k, v.status])), { property_alerts: 'withdrawn', renovation_marketing: 'granted' });
  assert.deepEqual(ficha.consents.history.filter((c) => c.purpose === 'property_alerts').map((c) => c.status), ['withdrawn', 'granted']); // se conserva lo concedido
  // Auditada, sin datos personales.
  const log = await q(`SELECT action, target_label, detail FROM audit_log WHERE action = 'Consentimiento comercial retirado'`);
  assert.deepEqual(log, [{ action: 'Consentimiento comercial retirado', target_label: `Consulta ${id}`, detail: 'property_alerts · solicitado por email' }]);
  // Ya retirado, o nunca concedido: no hay nada que retirar (y no se puede «conceder» desde aquí).
  assert.equal((await write('POST', url('property_alerts'), { via: 'email' })).status, 409);
  assert.equal((await write('POST', `/admin/consultas/${ids.maria}/consentimientos/renovation_marketing/retirada`, { via: 'telefono' })).status, 409);
  assert.equal((await write('POST', `/admin/consultas/${ids.maria}/consentimientos/property_alerts/grant`, { via: 'email' })).status, 404);
  assert.equal((await write('PATCH', `/admin/consultas/${ids.maria}`, { consents: { property_alerts: 'granted' } })).status, 400);
  assert.equal((await write('POST', `/admin/consultas/00000000-0000-4000-8000-0000000000aa/consentimientos/property_alerts/retirada`, { via: 'email' })).status, 404);
  assert.equal((await write('POST', url('property_alerts'), { via: 'email' }, { origin: 'https://evil.example' })).status, 403);
  // El porcentaje de las estadísticas refleja la retirada (la fila vigente es la última): ya solo María y Ana
  // tienen concedido el aviso de inmuebles, de las 10 personas que hay ahora (7 + las 3 de las pruebas de cambios).
  const st = await stats('');
  assert.equal(st.scope.contacts, 10);
  assert.deepEqual(st.consents.property_alerts, { granted: 2, pct: 20 });
  assert.deepEqual(st.consents.renovation_marketing, { granted: 2, pct: 20 });
  await assert.rejects(db.query(`UPDATE marketing.consents SET status = 'granted'`), /solo de añadir/);
});

// ── Volumen, migración y registros ───────────────────────────────────────────
test('volume: totals and pages are exact beyond the old 200-row limit, and the new indexes exist', async () => {
  const before = (await q('SELECT count(*)::int n FROM marketing.property_inquiries'))[0].n;
  await db.exec(`
    INSERT INTO marketing.contacts (full_name, email, phone)
      SELECT 'Relleno ' || g || ' Volumen', 'relleno' || g || '@volumen.test', '+3460' || lpad(g::text, 7, '0') FROM generate_series(1, 230) g;
    INSERT INTO marketing.property_inquiries (property_id, contact_id, status, utm_source, captured_at, created_at, updated_at)
      SELECT p.id, c.id, (ARRAY['nuevo_interesado','pendiente_de_visita','visita_confirmada','visita_realizada','oferta_recibida','no_interesado','operacion_cerrada'])[1 + (row_number() OVER ())::int % 7],
             CASE WHEN row_number() OVER () % 2 = 0 THEN 'meta' ELSE NULL END, '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z'
        FROM marketing.contacts c, marketing.properties p WHERE c.email LIKE '%@volumen.test' AND p.slug = '${SLUG}';
    INSERT INTO marketing.buyer_qualifications (inquiry_id, purchase_mode, purchase_timeframe)
      SELECT i.id, 'contado', '1_3m' FROM marketing.property_inquiries i JOIN marketing.contacts c ON c.id = i.contact_id WHERE c.email LIKE '%@volumen.test';`);
  const total = before + 230;
  const first = await list('tam=100&pagina=1');
  assert.equal(first.total, total); // no «200»: el total real
  assert.equal(first.consultas.length, 100);
  assert.equal((await list('tam=100&pagina=3')).consultas.length, total - 200);
  const s = await summary('');
  assert.equal(s.inquiries, total);
  assert.equal(s.contacts, (await q('SELECT count(DISTINCT contact_id)::int n FROM marketing.property_inquiries'))[0].n);
  assert.equal(s.visits_pending + s.visits_confirmed + s.visits_done + s.offers <= s.inquiries, true);
  const filtered = await list('origen=meta&tam=100');
  assert.equal(filtered.total, (await q(`SELECT count(*)::int n FROM marketing.property_inquiries WHERE lower(utm_source) = 'meta'`))[0].n);
  assert.equal((await stats('')).scope.inquiries, total);
  const idx = (await q(`SELECT indexname FROM pg_indexes WHERE schemaname = 'marketing'`)).map((r) => r.indexname);
  for (const name of ['property_inquiries_captured_idx', 'property_inquiries_source_idx', 'property_inquiries_contact_idx', 'appointments_live_starts_idx', 'inquiry_events_inquiry_idx']) {
    assert.ok(idx.includes(name), name);
  }
});

test('migration 061: existing inquiries get their current status as the first history entry', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const fresh = new PGlite();
  try {
    await fresh.exec(await fs.readFile(new URL('../src/db/migrations/060_marketing_inmuebles.sql', import.meta.url), 'utf8'));
    await fresh.exec(`
      INSERT INTO marketing.contacts (full_name, email, phone) VALUES ('Antes Migración Uno', 'antes@example.com', '+34600000001');
      INSERT INTO marketing.property_inquiries (property_id, contact_id, status)
        SELECT p.id, c.id, 'oferta_recibida' FROM marketing.properties p, marketing.contacts c LIMIT 1;`);
    await fresh.exec(await fs.readFile(new URL('../src/db/migrations/061_marketing_panel_interesados.sql', import.meta.url), 'utf8'));
    const ev = (await fresh.query(`SELECT kind, from_status, to_status, source FROM marketing.inquiry_events`)).rows;
    assert.deepEqual(ev, [{ kind: 'status', from_status: null, to_status: 'oferta_recibida', source: 'formulario' }]);
  } finally { await fresh.close(); }
});

test('form submissions (after verifying the email) and Cal.com sync write the status history (formulario / cal) and the ficha shows the verification', async () => {
  const pending = await svc.createInquiry(SLUG, {
    fullName: 'Historial Formulario Prueba', email: 'historial@example.com', phone: '+34 600 999 888', lang: 'es',
    purchaseMode: 'contado', purchaseTimeframe: '1_3m', consents: { propertyAlerts: false, renovationMarketing: false }, consentVersion: 'inmuebles-2026-12-18',
  });
  assert.equal(pending.status, 'pending_verification');
  // Nada de esa persona existe todavía: ni contacto, ni consulta, ni historial.
  assert.equal((await q(`SELECT count(*)::int n FROM marketing.contacts WHERE email = 'historial@example.com'`))[0].n, 0);
  const [v] = await q('SELECT id, sent_count FROM marketing.email_verifications WHERE challenge_token_hash = $1', [sha256(pending.verificationId)]);
  const [alert] = await q('SELECT * FROM ledens.transaction_alerts WHERE event_key = $1', [`email_verification:${v.id}:${v.sent_count}`]);
  const mail = await emailVerificationMessage(pool, alert, { now: () => NOW, env: SVC_ENV });
  const out = await svc.verifyEmail(pending.verificationId, mail.html.match(/>(\d{6})</)[1]);
  assert.equal(out.status, 'pendiente_de_visita');
  const correlation = new URL(out.booking.url).searchParams.get('metadata[ledens_inquiry]');
  const [row] = await q(`SELECT i.id FROM marketing.property_inquiries i JOIN marketing.contacts c ON c.id = i.contact_id WHERE c.email = 'historial@example.com'`);
  const raw = JSON.stringify({ triggerEvent: 'BOOKING_CREATED', createdAt: '2026-12-18T09:30:00Z',
    payload: { uid: 'bk-hist', startTime: '2026-12-29T17:00:00Z', endTime: '2026-12-29T17:30:00Z', metadata: { ledens_inquiry: correlation }, attendees: [{ email: 'historial@example.com' }] } });
  const hook = await fetch(`${base}/api/inmuebles/webhooks/cal`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-cal-signature-256': crypto.createHmac('sha256', SECRET).update(raw).digest('hex') }, body: raw });
  assert.equal((await hook.json()).outcome, 'applied');
  const ficha = await getJson(`/admin/consultas/${row.id}`);
  assert.deepEqual(ficha.status_events.map((e) => [e.from_status, e.to_status, e.source]), [['pendiente_de_visita', 'visita_confirmada', 'cal'], [null, 'pendiente_de_visita', 'formulario']]);
  assert.ok(ficha.identity_verified_at, 'the ficha says when the email was verified');
  assert.equal((await getJson(`/admin/consultas/${ids.maria}`)).identity_verified_at, null); // sembrada sin verificar (anterior a la verificación)
  assert.ok(!JSON.stringify(ficha).includes(correlation)); // el código de correlación nunca sale por el panel
});

test('logs: internal errors log only a code — never names, emails or phones (searches included, and a malformed JSON body)', async () => {
  const failing = new InmueblesService({
    query: async () => { const e = new Error('fallo con maria@example.com +34600111222'); e.code = 'XX000'; throw e; },
    connect: async () => { throw new Error('maria@example.com'); },
  }, { now: () => NOW });
  const app = express();
  app.use(express.json());
  app.use('/api/inmuebles', createInmueblesRouter({ service: failing, authenticate, sameOrigin: (_q, _r, n) => n(), adminLimiter: (_q, _r, n) => n() }));
  app.use(errorHandler);
  const s = app.listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  const logged = [];
  const orig = { error: console.error, warn: console.warn, log: console.log, info: console.info };
  for (const k of Object.keys(orig)) console[k] = (...a) => logged.push(a.map(String).join(' '));
  const PII = { filtros: { q: 'maria@example.com +34600111222 María García' } };
  try {
    const url = `http://127.0.0.1:${s.address().port}/api/inmuebles/admin`;
    const json = { 'content-type': 'application/json', ...ADMIN };
    for (const p of ['/consultas/buscar', '/resumen', '/estadisticas']) {
      const r = await fetch(url + p, { method: 'POST', headers: json, body: JSON.stringify(PII) });
      assert.equal(r.status, 500, p);
      const body = await r.json();
      assert.equal(body.code, 'internal');
      assert.ok(!/maria|@|\+34|García/i.test(JSON.stringify(body)));
    }
    for (const p of [`/consultas/${ids.maria}`, '/visitas', '/opciones']) {
      const r = await fetch(url + p, { headers: ADMIN });
      assert.equal(r.status, 500, p);
      assert.equal((await r.json()).code, 'internal');
    }
    const r = await fetch(`${url}/consultas/${ids.maria}`, { method: 'PATCH', headers: json, body: JSON.stringify({ status: 'no_interesado' }) });
    assert.equal(r.status, 500);
    // Un JSON mal formado con datos personales: el analizador guarda el cuerpo en el error; ni se registra ni se devuelve.
    for (const p of ['/consultas/buscar', '/resumen', '/estadisticas']) {
      const bad = await fetch(url + p, { method: 'POST', headers: json, body: '{"filtros":{"q":"maria@example.com +34600111222 María García"' });
      assert.equal(bad.status, 400, p);
      assert.equal((await bad.json()).code, 'body_invalid');
      assert.match(bad.headers.get('cache-control'), /no-store/);
    }
  } finally { Object.assign(console, orig); s.close(); }
  assert.ok(logged.length >= 6);
  assert.ok(logged.every((l) => !/maria|@|\+34|García/i.test(l)), logged.join('\n'));
  assert.ok(logged.some((l) => l.includes('entity.parse.failed')), 'el error de JSON se registra solo con su código');
});


// ════════════════════════════════════════════════════════════════════════════
// Privacidad de la búsqueda: los datos personales viajan en el CUERPO de un POST de solo lectura, nunca en la URL.
// ════════════════════════════════════════════════════════════════════════════
const PII = ['maria@example.com', 'abelen@example.com', '600111222', '600 111', '644 555', 'garcia', 'garc%C3%ADa', 'maria', 'mar%C3%ADa', 'Ángel', '%C3%81ngel'];
const urlsSince = (n) => seenUrls.slice(n);
const noPersonalDataIn = (urls, label = '') => {
  for (const u of urls) {
    assert.ok(!u.includes('?'), `${label} la URL no debe llevar query string: ${u}`);
    for (const frag of PII) assert.ok(!u.toLowerCase().includes(frag.toLowerCase()), `${label} dato personal en la URL: ${u}`);
  }
};

test('privacy: an email search travels only in the JSON body (the URL the server sees has no query string, no email)', async () => {
  const mark = seenUrls.length;
  const r = await post(SEARCH.list, { filtros: { q: 'maria@example.com' } });
  assert.equal(r.status, 200);
  const out = await r.json();
  assert.deepEqual(names(out.consultas), ['María García López', 'María García López']);
  assert.equal(out.total, 2);
  const seen = urlsSince(mark);
  assert.deepEqual(seen, ['POST /api/inmuebles/admin/consultas/buscar']);
  noPersonalDataIn(seen, 'email');
  // Con las mismas cabeceras y el mismo cuerpo vía la función del frontend ocurre igual para indicadores y estadísticas.
  for (const path of [SEARCH.summary, SEARCH.stats]) assert.equal((await post(path, { filtros: { q: 'maria@example.com' } })).status, 200);
  noPersonalDataIn(urlsSince(mark), 'email (indicadores y estadísticas)');
});

test('privacy: a phone search leaves no personal data in the URL, in any of the three searches', async () => {
  const mark = seenUrls.length;
  for (const [path, check] of [
    [SEARCH.list, (o) => { assert.equal(o.total, 2); assert.deepEqual(names(o.consultas), ['María García López', 'María García López']); }],
    [SEARCH.summary, (o) => { assert.equal(o.inquiries, 2); assert.equal(o.contacts, 1); }],
    [SEARCH.stats, (o) => { assert.deepEqual(o.scope, { contacts: 1, inquiries: 2 }); }],
  ]) {
    const r = await post(path, { filtros: { q: '+34 600 111 222' } });
    assert.equal(r.status, 200, path);
    check(await r.json());
  }
  noPersonalDataIn(urlsSince(mark), 'teléfono');
});

test('privacy: a name search works through POST (accents and case ignored, combined with filters)', async () => {
  const out = await (await post(SEARCH.list, { filtros: { q: 'GARCÍA' } })).json();
  assert.equal(out.total, 2);
  const combo = await (await post(SEARCH.list, { filtros: { q: 'maría', modalidad: 'hipoteca' }, orden: 'captacion', dir: 'asc', pagina: 1, tam: 10 })).json();
  assert.deepEqual([combo.total, combo.consultas.length, combo.tam], [1, 1, 10]);
  assert.equal(combo.consultas[0].id, ids.maria);
  assert.equal((await (await post(SEARCH.summary, { filtros: { q: 'garcia' } })).json()).inquiries, 2);
});

test('privacy: the old GET searches are retired — 410 without data, never redirected, and the term is never read back', async () => {
  const mark = seenUrls.length;
  const term = 'maria%40example.com';
  for (const path of ['/admin/consultas', '/admin/resumen', '/admin/estadisticas']) {
    for (const qs of [`?q=${term}`, `?q=${term}&estado=pendiente_de_visita`, '', '?estado=pendiente_de_visita', '?inmueble=otro-inmueble']) {
      const r = await fetch(`${base}/api/inmuebles${path}${qs}`, { headers: ADMIN, redirect: 'manual' });
      assert.equal(r.status, 410, `${path}${qs.replace(term, '…')}`);
      assert.equal(r.headers.get('location'), null, 'no se redirige');
      assert.match(r.headers.get('cache-control'), /private, no-store, max-age=0/);
      const text = await r.text();
      assert.equal(JSON.parse(text).code, 'endpoint_retirado');
      assert.ok(!/maria|example|garc|consultas"|contacts|scope/i.test(text.replace('endpoint_retirado', '').replace(/consulta se ha retirado/g, '')), text);
    }
  }
  // El resto de GET no aceptan `q` ni ningún parámetro que no declaren.
  for (const [path, code] of [['/admin/visitas?q=maria', 400], ['/admin/visitas?rango=todas&q=maria', 400], ['/admin/opciones?q=maria', 400],
    [`/admin/consultas/${ids.maria}?q=maria`, 400], ['/admin/visitas?nombre=x', 400]]) {
    const r = await get(path);
    assert.equal(r.status, code, path);
    const body = await r.json();
    assert.equal(body.code, 'query_not_allowed');
    assert.ok(!/maria/i.test(JSON.stringify(body)));
  }
  assert.equal((await get('/admin/visitas?rango=todas&inmueble=' + SLUG)).status, 200);
  // Y un POST de búsqueda tampoco admite query string.
  for (const path of Object.values(SEARCH)) {
    const r = await fetch(`${base}/api/inmuebles${path}?q=maria`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, ...ADMIN }, body: '{}' });
    assert.equal(r.status, 400, path);
    assert.equal((await r.json()).code, 'query_not_allowed');
  }
  assert.ok(urlsSince(mark).length > 0);
});

test('privacy: filters, sorting and pagination work from the body; indicators and stats follow the same filters', async () => {
  const body = { filtros: { modalidad: 'hipoteca' }, orden: 'captacion', dir: 'asc', tam: 2 };
  const p1 = await (await post(SEARCH.list, { ...body, pagina: 1 })).json();
  const p2 = await (await post(SEARCH.list, { ...body, pagina: 2 })).json();
  assert.deepEqual([p1.consultas.length, p2.consultas.length, p1.total, p2.total], [2, 1, 3, 3]);
  assert.equal(new Set([...p1.consultas, ...p2.consultas].map((c) => c.id)).size, 3);
  const sm = await (await post(SEARCH.summary, { filtros: { modalidad: 'hipoteca' } })).json();
  assert.equal(sm.inquiries, p1.total);
  assert.equal((await (await post(SEARCH.stats, { filtros: { modalidad: 'hipoteca' } })).json()).scope.inquiries, p1.total);
  // Un filtro vacío o ausente equivale a no filtrar.
  const everyone = (await list('')).total;
  assert.ok(everyone >= 8);
  assert.equal((await (await post(SEARCH.list, { filtros: { q: '', estado: '' } })).json()).total, everyone);
  assert.equal((await (await post(SEARCH.list, { filtros: { q: '   ' } })).json()).total, everyone);
});

test('privacy: the body is validated strictly — unknown fields, wrong structures and out-of-range values are 400, and the error never repeats what was sent', async () => {
  const SECRET_VALUE = 'maria@example.com';
  const cases = [
    ['unknown top-level field', SEARCH.list, { filtros: {}, email: SECRET_VALUE }],
    ['unknown filter', SEARCH.list, { filtros: { nombre: SECRET_VALUE } }],
    ['personal data as a key', SEARCH.list, { filtros: { [SECRET_VALUE]: 'x' } }],
    ['filtros as array', SEARCH.list, { filtros: [SECRET_VALUE] }],
    ['filtros as string', SEARCH.list, { filtros: SECRET_VALUE }],
    ['filtros null', SEARCH.list, { filtros: null }],
    ['body is an array', SEARCH.list, [SECRET_VALUE]],
    ['body is null', SEARCH.list, null],
    ['body is a string', SEARCH.list, SECRET_VALUE],
    ['q is a number', SEARCH.list, { filtros: { q: 5 } }],
    ['q is an object', SEARCH.list, { filtros: { q: { $ne: SECRET_VALUE } } }],
    ['q is an array', SEARCH.list, { filtros: { q: [SECRET_VALUE] } }],
    ['q is null', SEARCH.list, { filtros: { q: null } }],
    ['q too long', SEARCH.list, { filtros: { q: SECRET_VALUE.padEnd(101, 'x') } }],
    ['bad enum', SEARCH.list, { filtros: { estado: SECRET_VALUE } }],
    ['bad date', SEARCH.list, { filtros: { desde: SECRET_VALUE } }],
    ['page as string', SEARCH.list, { pagina: '2' }],
    ['page as float', SEARCH.list, { pagina: 1.5 }],
    ['page zero', SEARCH.list, { pagina: 0 }],
    ['page too large', SEARCH.list, { pagina: 100001 }],
    ['size too large', SEARCH.list, { tam: 101 }],
    ['size negative', SEARCH.list, { tam: -1 }],
    ['bad sort', SEARCH.list, { orden: SECRET_VALUE }],
    ['bad direction', SEARCH.list, { dir: SECRET_VALUE }],
    ['paging on summary', SEARCH.summary, { pagina: 2 }],
    ['paging on stats', SEARCH.stats, { tam: 10 }],
    ['unknown field on summary', SEARCH.summary, { filtros: {}, q: SECRET_VALUE }],
    ['q at the top level of stats', SEARCH.stats, { q: SECRET_VALUE }],
    ['bad enum on stats', SEARCH.stats, { filtros: { origen: SECRET_VALUE.padEnd(101, 'x') } }],
  ];
  for (const [label, path, body] of cases) {
    const r = await post(path, body);
    assert.equal(r.status, 400, label);
    const out = await r.json();
    assert.ok(out.code, label);
    assert.ok(!/maria|example\.com/i.test(JSON.stringify(out)), `${label}: el error repite el valor recibido: ${JSON.stringify(out)}`);
    assert.match(r.headers.get('cache-control'), /no-store/, label);
  }
  // `__proto__` como clave del JSON (contaminación de prototipos) también se rechaza como campo desconocido.
  const raw = await fetch(`${base}/api/inmuebles${SEARCH.list}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, ...ADMIN }, body: '{"filtros":{"__proto__":{"q":"x"}}}' });
  assert.equal(raw.status, 400);
  assert.equal(({}).q, undefined);
  // El cuerpo debe ser JSON.
  for (const [type, body] of [['text/plain', '{"filtros":{"q":"maria"}}'], ['application/x-www-form-urlencoded', 'q=maria'], [undefined, '']]) {
    const r = await fetch(`${base}/api/inmuebles${SEARCH.list}`, { method: 'POST', headers: { ...(type ? { 'content-type': type } : {}), origin: ORIGIN, ...ADMIN }, body: body || undefined });
    assert.equal(r.status, 415, String(type));
    assert.equal((await r.json()).code, 'json_required');
  }
});

test('privacy: the searches only read — only SELECTs reach PostgreSQL, no transaction is opened, and no table changes', async () => {
  const tables = ['marketing.contacts', 'marketing.property_inquiries', 'marketing.buyer_qualifications', 'marketing.consents', 'marketing.appointments',
    'marketing.inquiry_events', 'marketing.webhook_events', 'marketing.email_verifications', 'audit_log', 'ledens.transaction_alerts'];
  const snapshot = async () => {
    const out = {};
    for (const t of tables) out[t] = JSON.stringify(await q(`SELECT * FROM ${t} ORDER BY 1`));
    return out;
  };
  const before = await snapshot();
  const statements = [];
  let connects = 0;
  const spy = {
    query: (sql, params) => { statements.push(String(sql)); return db.query(sql, params); },
    connect: async () => { connects += 1; throw new Error('una búsqueda no debe abrir transacciones'); },
  };
  const app = express();
  app.use(express.json());
  app.use('/api/inmuebles', createInmueblesRouter({ service: new InmueblesService(spy, { env: SVC_ENV, now: () => NOW }), authenticate, sameOrigin: requireSameOrigin({ origin: ORIGIN }), adminLimiter: (_q, _r, n) => n() }));
  const s = app.listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  try {
    const url = `http://127.0.0.1:${s.address().port}/api/inmuebles`;
    const run = (path, body) => fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, ...ADMIN }, body: JSON.stringify(body) });
    for (const body of [{ filtros: { q: 'maria@example.com' } }, { filtros: { q: '600111222', estado: 'pendiente_de_visita' }, orden: 'visita', dir: 'asc', tam: 5 }, {}]) {
      for (const path of Object.values(SEARCH)) assert.equal((await run(path, 'filtros' in body && path !== SEARCH.list && (body.orden || body.tam) ? { filtros: body.filtros } : body)).status, 200, path);
    }
  } finally { s.close(); }
  assert.ok(statements.length >= 9);
  for (const sql of statements) {
    assert.match(sql, /^\s*(WITH|SELECT)\b/i, sql.slice(0, 80));
    assert.ok(!/\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|ALTER|CREATE|GRANT|COPY|LOCK|SET)\b\s/i.test(sql.replace(/'[^']*'/g, "''")), sql.slice(0, 120));
    assert.ok(!/\bFOR\s+(UPDATE|SHARE)\b/i.test(sql), 'sin bloqueos de filas');
  }
  assert.equal(connects, 0);
  assert.deepEqual(await snapshot(), before);
});

test('privacy: every search response — success, validation error, wrong content type, retired route — carries the no-cache headers', async () => {
  const want = { 'cache-control': /^private, no-store, max-age=0$/, pragma: /^no-cache$/, vary: /Cookie/i };
  const responses = [
    await post(SEARCH.list, {}), await post(SEARCH.summary, {}), await post(SEARCH.stats, {}),
    await post(SEARCH.list, { filtros: { estado: 'x' } }), await post(SEARCH.list, { nope: 1 }),
    await fetch(`${base}/api/inmuebles${SEARCH.list}`, { method: 'POST', headers: { 'content-type': 'text/plain', origin: ORIGIN, ...ADMIN }, body: 'x' }),
    await fetch(`${base}/api/inmuebles/admin/consultas?q=maria`, { headers: ADMIN }),
    await post(SEARCH.list, {}, {}), await post(SEARCH.list, {}, { 'x-test-role': 'jefe' }),
    await fetch(`${base}/api/inmuebles${SEARCH.list}`, { method: 'POST', headers: { 'content-type': 'application/json', ...ADMIN, origin: 'https://evil.example' }, body: '{}' }),
  ];
  for (const r of responses) for (const [h, re] of Object.entries(want)) assert.match(r.headers.get(h) || '', re, `${r.status} ${h}`);
});

test('privacy: validation and rejection of a search never log anything (no names, emails, phones or terms)', async () => {
  const logged = [];
  const orig = { error: console.error, warn: console.warn, log: console.log, info: console.info, debug: console.debug };
  for (const k of Object.keys(orig)) console[k] = (...a) => logged.push(a.map(String).join(' '));
  try {
    await post(SEARCH.list, { filtros: { q: 'maria@example.com', estado: 'maria@example.com' } });
    await post(SEARCH.list, { filtros: { 'maria@example.com': 'x' } });
    await post(SEARCH.summary, { filtros: { q: 'x'.repeat(200) + 'maria@example.com' } });
    await post(SEARCH.stats, { filtros: { q: '+34600111222' } });
    await fetch(`${base}/api/inmuebles/admin/consultas?q=maria%40example.com`, { headers: ADMIN });
  } finally { Object.assign(console, orig); }
  assert.deepEqual(logged, []);
});
