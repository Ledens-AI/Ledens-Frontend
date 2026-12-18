import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import express from 'express';
import { createInmueblesRouter, createInmueblesWebhookRouter } from '../src/routes/inmuebles.js';
import { InmueblesService } from '../src/marketing/service.js';
import { AlertService } from '../src/notifications/service.js';
import { isWithinVisitHours } from '../src/marketing/schedule.js';
import { buildBookingUrl, verifyCalSignature } from '../src/marketing/cal.js';
import { cleanEntryUrl, cleanReferrer, validateInquiry, validatePhone } from '../src/marketing/validation.js';

// Comercialización de inmuebles sobre PGlite (migración 060 + cola de avisos): formulario,
// precualificación, consentimientos, atribución, webhook de Cal.com (firma, idempotencia,
// reservas duplicadas, cambios y cancelaciones) y el panel de administración.
let db, pool, server, base, svc;
const SECRET = 'whsec_test_secret';
const ENV = { CAL_BOOKING_URL: 'https://cal.com/ledens/visita-diamante', CAL_WEBHOOK_SECRET: SECRET };
const SLUG = 'mijas-diamante-44';
let clock = new Date('2026-12-18T10:00:00Z');
const admin = { id: '00000000-0000-4000-8000-000000000001', name: 'Admin Test', role: 'admin' };

const form = (over = {}) => ({
  fullName: 'María García López', email: 'maria@example.com', phone: '+34 600 111 222', lang: 'es',
  purchaseMode: 'hipoteca', savingsRange: '75k_100k', mortgageStatus: 'preaprobada', purchaseTimeframe: '1_3m',
  consents: { propertyAlerts: false, renovationMarketing: false }, consentVersion: 'inmuebles-2026-12-18',
  attribution: { utm_source: 'idealista', utm_medium: 'portal', utm_campaign: 'mijas_diamante_44', entryUrl: `https://x.test/inmuebles/${SLUG}?utm_source=idealista&utm_medium=portal&utm_campaign=mijas_diamante_44&email=secreto@x.com`, referrer: 'https://www.idealista.com/inmueble/123/?q=secreto', capturedAt: '2026-12-18T09:59:00Z' },
  ...over,
});
const post = (path, body, headers = {}) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const submit = (over) => post(`/api/inmuebles/${SLUG}/consultas`, form(over));
const q = async (sql, params) => (await db.query(sql, params)).rows;

function calEvent(trigger, { uid = 'bk1', token, email = 'maria@example.com', start = '2026-12-21T17:00:00Z', end = '2026-12-21T17:30:00Z', createdAt = '2026-12-18T10:05:00Z', ...extra } = {}) {
  return { triggerEvent: trigger, createdAt, payload: { uid, startTime: start, endTime: end, attendees: [{ email, name: 'María' }], metadata: token ? { ledens_inquiry: token } : {}, ...extra } };
}
const sign = (raw, secret = SECRET) => crypto.createHmac('sha256', secret).update(raw).digest('hex');
const webhook = (event, { secret = SECRET, headers = {}, raw } = {}) => {
  const body = raw ?? JSON.stringify(event);
  return fetch(`${base}/api/inmuebles/webhooks/cal`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-cal-signature-256': sign(body, secret), ...headers }, body });
};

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
  for (const f of ['060_marketing_inmuebles.sql', '061_marketing_panel_interesados.sql']) {
    await db.exec(await fs.readFile(new URL(`../src/db/migrations/${f}`, import.meta.url), 'utf8'));
  }
  svc = new InmueblesService(pool, { env: ENV, now: () => clock });
  const app = express();
  app.use('/api/inmuebles/webhooks', createInmueblesWebhookRouter({ service: svc, env: ENV }));
  app.use(express.json({ limit: '64kb' }));
  const authenticate = (req, res, next) => {
    if (req.get('x-test-admin') !== '1') return res.status(req.get('x-test-role') ? 403 : 401).json({ error: 'no' });
    req.user = admin; next();
  };
  app.use('/api/inmuebles', createInmueblesRouter({ service: svc, authenticate, consultLimiter: (_q, _r, n) => n(), sameOrigin: (_q, _r, n) => n() }));
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server?.close(); await db?.close(); });

// ── Validación ───────────────────────────────────────────────────────────────
test('validation: contact data, conditional answers and attribution are cleaned server-side', () => {
  assert.equal(validatePhone('0034 600-111-222'), '+34600111222');
  assert.throws(() => validatePhone('12ab'), { code: 'phone_invalid' });
  assert.throws(() => validateInquiry(form({ email: 'no-es-un-correo' })), { code: 'email_invalid' });
  assert.throws(() => validateInquiry(form({ fullName: 'Madonna' })), { code: 'name_invalid' });
  assert.throws(() => validateInquiry(form({ fullName: '<script>alert(1)</script> Pérez' })), { code: 'name_invalid' });
  assert.throws(() => validateInquiry(form({ consentVersion: 'otra' })), { code: 'consent_version_invalid' });
  assert.throws(() => validateInquiry(form({ consents: { propertyAlerts: 'yes' } })), { code: 'consent_invalid' });
  assert.throws(() => validateInquiry(form({ purchaseMode: 'hipoteca', mortgageStatus: undefined })), { code: 'mortgage_invalid' });
  // Contado: no se guardan ahorros ni hipoteca aunque el cliente los envíe.
  const cash = validateInquiry(form({ purchaseMode: 'contado' })).qualification;
  assert.deepEqual(cash, { purchaseMode: 'contado', savingsRange: null, mortgageStatus: null, purchaseTimeframe: '1_3m' });
  // Sin hipoteca no hay estado de hipoteca; los ahorros son opcionales.
  const val = validateInquiry(form({ purchaseMode: 'valorando', savingsRange: '' })).qualification;
  assert.equal(val.mortgageStatus, null);
  assert.equal(val.savingsRange, null);
  // Atribución: solo ruta + utm_*, y del referrer solo servidor + ruta.
  assert.equal(cleanEntryUrl('https://x.test/inmuebles/a?utm_source=fotocasa&email=a@b.c&utm_medium=portal'), '/inmuebles/a?utm_source=fotocasa&utm_medium=portal');
  assert.equal(cleanReferrer('https://www.idealista.com/inmueble/1/?q=x#y'), 'www.idealista.com/inmueble/1/');
  assert.equal(cleanReferrer('javascript:alert(1)'), null);
});

test('schedule: only L–V 17–19 and Saturday 10–14 (Europe/Madrid), 30-minute visits', () => {
  const at = (s) => [new Date(s), new Date(new Date(s).getTime() + 30 * 60_000)];
  assert.equal(isWithinVisitHours(...at('2026-12-21T16:00:00Z')), true);   // lunes 17:00 Madrid (UTC+1)
  assert.equal(isWithinVisitHours(...at('2026-12-21T17:30:00Z')), true);   // 18:30
  assert.equal(isWithinVisitHours(...at('2026-12-21T18:00:00Z')), false);  // 19:00 ya fuera
  assert.equal(isWithinVisitHours(...at('2026-12-19T09:00:00Z')), true);   // sábado 10:00
  assert.equal(isWithinVisitHours(...at('2026-12-19T13:00:00Z')), false);  // sábado 14:00
  assert.equal(isWithinVisitHours(...at('2026-12-20T10:00:00Z')), false);  // domingo
  assert.equal(isWithinVisitHours(...at('2026-07-20T15:00:00Z')), true);   // verano: 17:00 Madrid = 15:00 UTC
});

// ── Formulario ───────────────────────────────────────────────────────────────
test('public state: published property with a real calendar (link + webhook secret)', async () => {
  const r = await fetch(`${base}/api/inmuebles/${SLUG}/estado`);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { slug: SLUG, status: 'published', acceptsInquiries: true, bookingEnabled: true });
  assert.equal((await fetch(`${base}/api/inmuebles/no-existe/estado`)).status, 404);
});

test('inquiry: stores contact, qualification, attribution and both consents separately; returns the real booking link', async () => {
  const r = await submit();
  assert.equal(r.status, 201);
  const body = await r.json();
  assert.match(body.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(body.status, 'pendiente_de_visita');
  const url = new URL(body.booking.url);
  assert.equal(url.origin + url.pathname, 'https://cal.com/ledens/visita-diamante');
  assert.equal(url.searchParams.get('email'), 'maria@example.com');
  assert.equal(url.searchParams.get('metadata[ledens_inquiry]'), body.token);

  const [c] = await q('SELECT * FROM marketing.contacts');
  assert.equal(c.phone, '+34600111222');
  const [i] = await q('SELECT * FROM marketing.property_inquiries');
  assert.equal(i.utm_source, 'idealista');
  assert.equal(i.utm_campaign, 'mijas_diamante_44');
  // Solo ruta + utm_*: el parámetro «email» de la URL de entrada nunca se guarda.
  assert.equal(i.entry_url, `/inmuebles/${SLUG}?utm_source=idealista&utm_medium=portal&utm_campaign=mijas_diamante_44`);
  assert.equal(i.referrer, 'www.idealista.com/inmueble/123/');
  assert.notEqual(i.access_token_hash, body.token); // solo se guarda el hash
  const [ql] = await q('SELECT * FROM marketing.buyer_qualifications');
  assert.deepEqual([ql.purchase_mode, ql.savings_range, ql.mortgage_status, ql.purchase_timeframe], ['hipoteca', '75k_100k', 'preaprobada', '1_3m']);
  // Dos finalidades, dos filas, desmarcadas por defecto → 'not_granted' (nunca implícito).
  const cons = await q('SELECT purpose, status, text_version, language, source FROM marketing.consents ORDER BY purpose');
  assert.deepEqual(cons.map((x) => [x.purpose, x.status]), [['property_alerts', 'not_granted'], ['renovation_marketing', 'not_granted']]);
  assert.equal(cons[0].text_version, 'inmuebles-2026-12-18');
  assert.match(cons[0].source, /^inmueble:mijas-diamante-44 · idealista$/);
});

test('inquiry: resubmitting does not duplicate people; consents are independent and never withdrawn by omission', async () => {
  const r = await submit({ fullName: 'María García', consents: { propertyAlerts: true, renovationMarketing: false }, attribution: { utm_source: 'fotocasa' } });
  assert.equal(r.status, 201);
  assert.equal((await q('SELECT count(*)::int n FROM marketing.contacts'))[0].n, 1);
  assert.equal((await q('SELECT count(*)::int n FROM marketing.property_inquiries'))[0].n, 1);
  assert.equal((await q('SELECT count(*)::int n FROM marketing.buyer_qualifications'))[0].n, 2);
  // Primera captación conservada.
  assert.equal((await q('SELECT utm_source FROM marketing.property_inquiries'))[0].utm_source, 'idealista');
  // Casilla marcada → 'granted'; la otra desmarcada NO añade fila (no revoca ni repite).
  const cons = await q(`SELECT DISTINCT ON (purpose) purpose, status FROM marketing.consents ORDER BY purpose, recorded_at DESC, id`);
  assert.deepEqual(cons.map((x) => [x.purpose, x.status]), [['property_alerts', 'granted'], ['renovation_marketing', 'not_granted']]);
  assert.equal((await q('SELECT count(*)::int n FROM marketing.consents'))[0].n, 3);
  // Los consentimientos son solo de añadir.
  await assert.rejects(db.query(`UPDATE marketing.consents SET status = 'granted'`), /solo de añadir/);
});

test('inquiry: errors are explicit, honeypot stores nothing, case-insensitive email is the same person', async () => {
  const bad = await submit({ email: 'nope' });
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { error: 'El correo electrónico no es válido', code: 'email_invalid', field: 'email' });
  const before = (await q('SELECT count(*)::int n FROM marketing.contacts'))[0].n;
  const bot = await post(`/api/inmuebles/${SLUG}/consultas`, form({ email: 'bot@example.com', website: 'http://spam.test' }));
  assert.equal(bot.status, 201);
  assert.equal((await q('SELECT count(*)::int n FROM marketing.contacts'))[0].n, before);
  assert.equal((await post(`/api/inmuebles/otro-inmueble/consultas`, form())).status, 404);
  await submit({ email: 'MARIA@Example.com' });
  assert.equal((await q('SELECT count(*)::int n FROM marketing.contacts'))[0].n, before);
  // Un envío tras otro no crece sin límite.
  let last;
  for (let n = 0; n < 6; n++) last = await submit();
  assert.equal(last.status, 429);
});

test('inquiry: an unpublished property refuses new inquiries; no calendar configured ⇒ no booking link (never simulated)', async () => {
  await db.query(`UPDATE marketing.properties SET status = 'sold'`);
  const r = await submit({ email: 'tarde@example.com' });
  assert.equal(r.status, 409);
  assert.equal((await r.json()).code, 'property_unavailable');
  await db.query(`UPDATE marketing.properties SET status = 'published'`);
  const off = new InmueblesService(pool, { env: { CAL_BOOKING_URL: ENV.CAL_BOOKING_URL }, now: () => clock }); // sin secreto de webhook
  const out = await off.createInquiry(SLUG, form({ email: 'sin-agenda@example.com' }));
  assert.equal(out.booking, null);
  assert.equal(out.status, 'nuevo_interesado');
  assert.equal(buildBookingUrl({ booking_url: null }, {}, {}), null);
});

// ── Webhook de Cal.com ───────────────────────────────────────────────────────
test('webhook: signature is required and checked on the exact body', async () => {
  const raw = JSON.stringify(calEvent('BOOKING_CREATED'));
  assert.equal((await fetch(`${base}/api/inmuebles/webhooks/cal`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw })).status, 401);
  assert.equal((await webhook(null, { raw, secret: 'otro-secreto' })).status, 401);
  assert.equal((await webhook(null, { raw, headers: { 'x-cal-signature-256': sign(raw + ' ') } })).status, 401);
  assert.equal(verifyCalSignature(Buffer.from(raw), `sha256=${sign(raw)}`, SECRET), true);
  assert.equal(verifyCalSignature(Buffer.from(raw), 'zz', SECRET), false);
  assert.equal((await q('SELECT count(*)::int n FROM marketing.appointments'))[0].n, 0);
  const off = express(); off.use('/w', createInmueblesWebhookRouter({ service: svc, env: {} }));
  const s = off.listen(0, '127.0.0.1'); await new Promise((r) => s.once('listening', r));
  const res = await fetch(`http://127.0.0.1:${s.address().port}/w/cal`, { method: 'POST', body: raw });
  s.close();
  assert.equal(res.status, 404); // sin secreto configurado el webhook no existe
});

let token;
test('webhook: a booking is linked to its inquiry, moves it to «visita confirmada» and is idempotent', async () => {
  const sub = await (await submit({ email: 'comprador@example.com', fullName: 'Pedro Sánchez Ruiz' })).json();
  token = sub.token;
  const ev = calEvent('BOOKING_CREATED', { uid: 'bk1', token, email: 'comprador@example.com' });
  const first = await webhook(ev);
  assert.equal(first.status, 200);
  assert.equal((await first.json()).outcome, 'applied');
  const appts = await q(`SELECT a.status, a.starts_at, a.manage_url, c.email FROM marketing.appointments a JOIN marketing.contacts c ON c.id = a.contact_id`);
  assert.equal(appts.length, 1);
  assert.equal(appts[0].email, 'comprador@example.com');
  assert.equal(appts[0].manage_url, 'https://cal.com/booking/bk1');
  assert.equal((await q(`SELECT status FROM marketing.property_inquiries i JOIN marketing.contacts c ON c.id = i.contact_id WHERE c.email = 'comprador@example.com'`))[0].status, 'visita_confirmada');
  // La misma entrega, repetida (reintento de Cal.com): no cambia nada ni duplica avisos.
  const alertsBefore = (await q('SELECT count(*)::int n FROM ledens.transaction_alerts'))[0].n;
  const again = await webhook(ev);
  assert.equal((await again.json()).outcome, 'duplicate');
  assert.equal((await q('SELECT count(*)::int n FROM marketing.appointments'))[0].n, 1);
  assert.equal((await q('SELECT count(*)::int n FROM ledens.transaction_alerts'))[0].n, alertsBefore);
  // El comprador consulta su cita con su código (sin datos personales en la respuesta).
  const st = await post('/api/inmuebles/consultas/estado', { token });
  const sj = await st.json();
  assert.equal(sj.status, 'visita_confirmada');
  assert.equal(sj.appointment.startsAt, '2026-12-21T17:00:00.000Z');
  assert.equal(sj.appointment.manageUrl, 'https://cal.com/booking/bk1');
  assert.equal(sj.booking, null);
  assert.ok(!JSON.stringify(sj).includes('comprador@example.com'));
  assert.equal((await post('/api/inmuebles/consultas/estado', { token: 'x'.repeat(43) })).status, 404);
});

test('webhook: two confirmed bookings can never share the same slot', async () => {
  const other = await (await submit({ email: 'segundo@example.com', fullName: 'Lucía Fernández Gil' })).json();
  const res = await webhook(calEvent('BOOKING_CREATED', { uid: 'bk-dup', token: other.token, email: 'segundo@example.com' })); // misma hora que bk1
  assert.equal((await res.json()).outcome, 'conflict');
  const rows = await q(`SELECT provider_booking_uid, status FROM marketing.appointments WHERE starts_at = '2026-12-21T17:00:00Z' ORDER BY provider_booking_uid`);
  assert.deepEqual(rows.map((r) => [r.provider_booking_uid, r.status]), [['bk-dup', 'conflict'], ['bk1', 'confirmed']]);
  const alert = (await q(`SELECT payload FROM ledens.transaction_alerts WHERE event_key LIKE 'property_inquiry:appointment_conflict:%'`))[0];
  assert.equal(alert.payload.kind, 'appointment_conflict');
  // Y el segundo interesado no queda como «visita confirmada».
  assert.equal((await q(`SELECT i.status FROM marketing.property_inquiries i JOIN marketing.contacts c ON c.id = i.contact_id WHERE c.email = 'segundo@example.com'`))[0].status, 'pendiente_de_visita');
});

test('webhook: rescheduling replaces the old booking; cancelling returns the inquiry to «pendiente de visita»; stale events are ignored', async () => {
  const resch = calEvent('BOOKING_RESCHEDULED', { uid: 'bk2', token, email: 'comprador@example.com', rescheduleUid: 'bk1', start: '2026-12-22T18:00:00Z', end: '2026-12-22T18:30:00Z', createdAt: '2026-12-18T11:00:00Z' });
  assert.equal((await (await webhook(resch)).json()).outcome, 'applied');
  const rows = await q(`SELECT provider_booking_uid uid, status FROM marketing.appointments WHERE provider_booking_uid IN ('bk1','bk2') ORDER BY 1`);
  assert.deepEqual(rows.map((r) => [r.uid, r.status]), [['bk1', 'rescheduled'], ['bk2', 'confirmed']]);
  // Un «cancelado» tardío de la reserva antigua no cancela la nueva.
  const late = calEvent('BOOKING_CANCELLED', { uid: 'bk1', createdAt: '2026-12-18T11:01:00Z' });
  assert.equal((await (await webhook(late)).json()).outcome, 'stale');
  assert.equal((await q(`SELECT status FROM marketing.appointments WHERE provider_booking_uid = 'bk2'`))[0].status, 'confirmed');
  // Cancelación real (sin metadatos: se reconoce por el uid de la reserva).
  const cancel = calEvent('BOOKING_CANCELLED', { uid: 'bk2', createdAt: '2026-12-18T12:00:00Z' });
  delete cancel.payload.metadata;
  assert.equal((await (await webhook(cancel)).json()).outcome, 'applied');
  assert.equal((await q(`SELECT status FROM marketing.appointments WHERE provider_booking_uid = 'bk2'`))[0].status, 'cancelled');
  assert.equal((await q(`SELECT i.status FROM marketing.property_inquiries i JOIN marketing.contacts c ON c.id = i.contact_id WHERE c.email = 'comprador@example.com'`))[0].status, 'pendiente_de_visita');
  // Un «creado» anterior que llega después no resucita una reserva cancelada.
  const old = calEvent('BOOKING_CREATED', { uid: 'bk2', token, start: '2026-12-22T18:00:00Z', end: '2026-12-22T18:30:00Z', createdAt: '2026-12-18T11:30:00Z' });
  assert.equal((await (await webhook(old)).json()).outcome, 'stale');
  assert.equal((await q(`SELECT status FROM marketing.appointments WHERE provider_booking_uid = 'bk2'`))[0].status, 'cancelled');
  // El estado público vuelve a ofrecer la agenda real.
  const sj = await (await post('/api/inmuebles/consultas/estado', { token })).json();
  assert.equal(sj.appointment, null);
  assert.ok(sj.booking.url.startsWith('https://cal.com/ledens/visita-diamante'));
  assert.ok(!sj.booking.url.includes('email='));
});

test('webhook: unrelated Cal.com bookings are ignored; ones with an unknown ledens code alert the team; staff status is never regressed', async () => {
  const alien = await webhook(calEvent('BOOKING_CREATED', { uid: 'alien', email: 'desconocido@example.com' }));
  assert.equal((await alien.json()).outcome, 'unmatched');
  assert.equal((await q(`SELECT count(*)::int n FROM ledens.transaction_alerts WHERE event_key = 'property_inquiry:unmatched:alien'`))[0].n, 0);
  await webhook(calEvent('BOOKING_CREATED', { uid: 'bogus', token: 'A'.repeat(43), email: 'desconocido@example.com' }));
  assert.equal((await q(`SELECT count(*)::int n FROM ledens.transaction_alerts WHERE event_key = 'property_inquiry:unmatched:bogus'`))[0].n, 1);
  assert.equal((await (await webhook({ triggerEvent: 'PING', payload: {} })).json()).outcome, 'ignored');
  // Sin código pero con el correo de un interesado: se asocia por correo.
  const byEmail = await webhook(calEvent('BOOKING_CREATED', { uid: 'bk3', email: 'segundo@example.com', start: '2026-12-23T17:30:00Z', end: '2026-12-23T18:00:00Z' }));
  assert.equal((await byEmail.json()).outcome, 'applied');
  // Una oferta ya registrada no vuelve atrás por una cancelación.
  await db.query(`UPDATE marketing.property_inquiries SET status = 'oferta_recibida' WHERE contact_id = (SELECT id FROM marketing.contacts WHERE email = 'segundo@example.com')`);
  await webhook(calEvent('BOOKING_CANCELLED', { uid: 'bk3', createdAt: '2026-12-18T13:00:00Z' }));
  assert.equal((await q(`SELECT i.status FROM marketing.property_inquiries i JOIN marketing.contacts c ON c.id = i.contact_id WHERE c.email = 'segundo@example.com'`))[0].status, 'oferta_recibida');
});

// ── Avisos ───────────────────────────────────────────────────────────────────
test('notifications: 24 h reminder to the buyer only while the visit stands; staff alert without savings; no personal data in the queue', async () => {
  // El payload de la cola solo lleva ids.
  const payloads = JSON.stringify((await q('SELECT payload FROM ledens.transaction_alerts')).map((r) => r.payload));
  assert.ok(!/@example\.com|García|Sánchez|\+34/.test(payloads));
  await db.query(`UPDATE ledens.transaction_alerts SET next_attempt_at = now() WHERE event_type = 'visit_reminder'`);
  // Reserva vigente nueva para probar el recordatorio.
  const fresh = await (await submit({ email: 'recordar@example.com', fullName: 'Ana Belén Ortega', lang: 'en' })).json();
  await webhook(calEvent('BOOKING_CREATED', { uid: 'bk-rem', token: fresh.token, email: 'recordar@example.com', start: '2026-12-24T17:00:00Z', end: '2026-12-24T17:30:00Z', createdAt: '2026-12-18T14:00:00Z' }));
  const reminder = (await q(`SELECT next_attempt_at, event_key FROM ledens.transaction_alerts WHERE event_type = 'visit_reminder' AND payload->>'starts_at' = '2026-12-24T17:00:00.000Z'`))[0];
  assert.equal(new Date(reminder.next_attempt_at).toISOString(), '2026-12-23T17:00:00.000Z'); // 24 h antes
  // Aún no es hora: la cola no lo entrega. Se adelanta para comprobar el mensaje.
  await db.query(`UPDATE ledens.transaction_alerts SET delivered_at = now() WHERE delivered_at IS NULL AND event_key <> $1`, [reminder.event_key]);
  assert.equal((await new AlertService(pool).claim()).messages.length, 0);
  await db.query(`UPDATE ledens.transaction_alerts SET next_attempt_at = now() WHERE event_key = $1`, [reminder.event_key]);
  const { messages } = await new AlertService(pool).claim();
  assert.equal(messages.length, 1);
  assert.equal(messages[0].to, 'recordar@example.com');
  assert.match(messages[0].subject, /Reminder: your visit to Calle Diamante 44/);
  assert.match(messages[0].html, /https:\/\/cal\.com\/booking\/bk-rem/);
  assert.match(messages[0].html, /not a reservation of the property/);
  // Si la visita se cancela, el recordatorio pendiente se cierra sin enviarse.
  await db.query(`UPDATE ledens.transaction_alerts SET delivered_at = now() WHERE event_key = $1`, [reminder.event_key]);
  await webhook(calEvent('BOOKING_CANCELLED', { uid: 'bk-rem', createdAt: '2026-12-18T15:00:00Z' }));
  await db.query(`INSERT INTO ledens.transaction_alerts (event_key, event_type, status, payload) VALUES ('r2','visit_reminder','visit_reminder', (SELECT jsonb_build_object('appointment_id', id, 'starts_at', '2026-12-24T17:00:00.000Z') FROM marketing.appointments WHERE provider_booking_uid = 'bk-rem'))`);
  const claimed = (await new AlertService(pool).claim()).messages;
  assert.equal(claimed.filter((m) => m.to === 'recordar@example.com').length, 0); // el recordatorio ya no se envía
  assert.equal(claimed.length, 1); // solo queda el aviso interno de la cancelación
  assert.match(claimed[0].subject, /Visita cancelada/);
  // Aviso interno: datos de contacto y modalidad/plazo; nunca ahorros ni estado de la hipoteca.
  await db.query(`INSERT INTO ledens.transaction_alerts (event_key, event_type, status, payload) SELECT 'staff1','property_inquiry','property_inquiry', jsonb_build_object('kind','inquiry','inquiry_id', i.id) FROM marketing.property_inquiries i JOIN marketing.contacts c ON c.id = i.contact_id WHERE c.email = 'maria@example.com'`);
  const staff = (await new AlertService(pool).claim()).messages;
  assert.equal(staff.length, 1);
  assert.equal(staff[0].to, undefined); // destinatarios fijos de Ledens
  assert.match(staff[0].html, /Nuevo interesado/);
  assert.match(staff[0].html, /\+34600111222/);
  assert.match(staff[0].html, /idealista/);
  assert.ok(!/75k|preaprobada|100k/i.test(staff[0].html));
});

// ── Administración ───────────────────────────────────────────────────────────
// El panel completo (filtros, paginación, ficha, agenda, estadísticas…) se prueba en
// inmuebles-admin.test.js; aquí solo el contrato mínimo de acceso y auditoría del flujo anterior.
test('admin: personal and financial data only for admins; status changes are audited', async () => {
  assert.equal((await fetch(`${base}/api/inmuebles/admin/consultas`)).status, 401);
  assert.equal((await fetch(`${base}/api/inmuebles/admin/consultas`, { headers: { 'x-test-role': 'jefe' } })).status, 403);
  const r = await fetch(`${base}/api/inmuebles/admin/consultas?inmueble=${SLUG}`, { headers: { 'x-test-admin': '1' } });
  const { consultas, total } = await r.json();
  assert.equal(total, consultas.length);
  const maria = consultas.find((c) => c.email === 'maria@example.com');
  assert.equal(maria.purchase_mode, 'hipoteca');
  assert.equal(maria.savings_range, '75k_100k');
  assert.equal(maria.source, 'idealista');
  // Lo demás (atribución completa, consentimientos, notas) va en la ficha.
  const ficha = await (await fetch(`${base}/api/inmuebles/admin/consultas/${maria.id}`, { headers: { 'x-test-admin': '1' } })).json();
  assert.equal(ficha.attribution.source, 'idealista');
  assert.deepEqual(Object.fromEntries(Object.entries(ficha.consents.current).map(([k, v]) => [k, v.status])), { property_alerts: 'granted', renovation_marketing: 'not_granted' });
  const patch = (id, body) => fetch(`${base}/api/inmuebles/admin/consultas/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-test-admin': '1' }, body: JSON.stringify(body) });
  assert.equal((await patch(maria.id, { status: 'inventado' })).status, 400);
  assert.equal((await patch('00000000-0000-4000-8000-0000000000aa', { status: 'visita_realizada' })).status, 404);
  const ok = await patch(maria.id, { status: 'visita_realizada', note: 'Vino con su pareja' });
  assert.equal((await ok.json()).status, 'visita_realizada');
  const log = await q('SELECT action, detail FROM audit_log ORDER BY id');
  assert.deepEqual(log, [
    { action: 'Estado de interesado modificado', detail: 'pendiente_de_visita → visita_realizada' },
    { action: 'Nota interna de interesado modificada', detail: 'Nota añadida (18 caracteres)' },
  ]);
  // Y el panel público de estado no expone nada de esto.
  assert.equal((await fetch(`${base}/api/inmuebles/consultas`)).status, 404);
});
