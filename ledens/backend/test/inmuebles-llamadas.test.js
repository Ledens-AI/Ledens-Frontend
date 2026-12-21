import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import express from 'express';
import { createInmueblesRouter, createInmueblesWebhookRouter } from '../src/routes/inmuebles.js';
import { InmueblesService } from '../src/marketing/service.js';
import { emailVerificationMessage, staffMessage, callReminderMessage, visitInvitationMessage } from '../src/marketing/mensajes.js';
import { appointmentKindOf, buildCallBookingUrl, isCallEnabled, sha256 } from '../src/marketing/cal.js';
import { validateCallRequest, validateInternationalPhone } from '../src/marketing/validation.js';
import { publicDetail } from '../src/marketing/publicView.js';

// Llamadas telefónicas con el propietario (migración 068): cuenta obligatoria, mismo código de verificación que una
// visita, sin precualificación, webhook de Cal.com por TIPO DE EVENTO, panel (agenda, resultado, invitación a la visita).
const SECRET = 'whsec_test_secret';
const OTP_SECRET = 'test-only-otp-secret-0123456789abcdef0123456789';
const ENV = { CAL_BOOKING_URL: 'https://cal.com/ledens/visita-diamante', CAL_WEBHOOK_SECRET: SECRET, INMUEBLES_OTP_SECRET: OTP_SECRET };
process.env.INMUEBLES_OTP_SECRET = OTP_SECRET;
const SLUG = 'mijas-diamante-44';
const CALL_SLUG = 'llamada-calle-diamante-44-mijas';
let clock = new Date('2026-12-18T10:00:00Z');
const tick = (ms) => { clock = new Date(clock.getTime() + ms); };
const MIN = 60_000;
const admin = { id: '00000000-0000-4000-8000-000000000001', name: 'Admin Test', role: 'admin' };
let db, pool, server, base, svc;

const callForm = (over = {}) => ({
  fullName: 'Laura Martín Gil', phone: '+34 611 222 333', preferredLanguage: 'es', reason: 'Quisiera saber los gastos de comunidad.',
  consents: { propertyAlerts: false, renovationMarketing: false }, consentVersion: 'inmuebles-2026-12-18',
  attribution: { utm_source: 'idealista', utm_medium: 'portal', utm_campaign: 'mijas_diamante_44', entryUrl: `https://x.test/inmuebles/${SLUG}?utm_source=idealista&utm_medium=portal&utm_campaign=mijas_diamante_44`, capturedAt: '2026-12-18T09:59:00Z' },
  ...over,
});
const asUser = (email, verified = false) => ({ 'x-test-email': email, ...(verified ? { 'x-test-verified': '1' } : {}) });
const asAdmin = { 'x-test-admin': '1' };
const post = (path, body, headers = {}) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const patch = (path, body, headers = asAdmin) => fetch(`${base}${path}`, { method: 'PATCH', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const getJson = async (path, headers = asAdmin) => (await fetch(`${base}/api/inmuebles${path}`, { headers })).json();
const q = async (sql, params) => (await db.query(sql, params)).rows;
const count = async (table, where = 'true', params = []) => (await q(`SELECT count(*)::int n FROM ${table} WHERE ${where}`, params))[0].n;
const requestCall = (email, over, { verified = false, slug = SLUG } = {}) => post(`/api/inmuebles/${slug}/llamadas`, callForm(over), asUser(email, verified));
const corrOf = (url) => new URL(url).searchParams.get('metadata[ledens_inquiry]');
const sign = (raw) => crypto.createHmac('sha256', SECRET).update(raw).digest('hex');
let seq = 0;
function calEvent(trigger, { uid, token, email, type = CALL_SLUG, eventTypeId = 8373568, start, end, createdAt, ...extra }) {
  seq += 1;
  return { triggerEvent: trigger, createdAt: createdAt || new Date(clock.getTime() + seq * 1000).toISOString(),
    payload: { uid, startTime: start, endTime: end, type, eventTypeId, attendees: [{ email, name: 'X' }], metadata: token ? { ledens_inquiry: token } : {}, ...extra } };
}
const webhook = (event) => { const raw = JSON.stringify(event); return fetch(`${base}/api/inmuebles/webhooks/cal`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-cal-signature-256': sign(raw) }, body: raw }); };
const outcome = async (event) => (await (await webhook(event)).json()).outcome;
const slot = (day, hour = 10) => ({ start: `2026-12-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00Z`, end: `2026-12-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:15:00Z` });

async function mint(challenge) {
  const [v] = await q('SELECT id, sent_count FROM marketing.email_verifications WHERE challenge_token_hash = $1', [sha256(challenge)]);
  const [alert] = await q('SELECT * FROM ledens.transaction_alerts WHERE event_key = $1', [`email_verification:${v.id}:${v.sent_count}`]);
  const mail = await emailVerificationMessage(pool, alert, { now: () => clock, env: ENV });
  return mail.html.match(/>(\d{6})</)[1];
}
/** Llamada completa de una cuenta con contraseña: solicitud → código → verificación. Devuelve la respuesta final. */
async function callFlow(email, over) {
  tick(16 * MIN);
  const r = await requestCall(email, over);
  if (r.status !== 202) return { status: r.status, body: await r.json() };
  const { verificationId } = await r.json();
  const code = await mint(verificationId);
  const v = await post('/api/inmuebles/consultas/verificar-email', { verificationId, code }, asUser(email));
  return { status: v.status, body: await v.json(), verificationId };
}

before(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  db = new PGlite();
  pool = { query: (...a) => db.query(...a), connect: async () => ({ query: (...a) => db.query(...a), release() {} }) };
  await db.exec(`
    CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE, name text, role text DEFAULT 'client', email_verified boolean NOT NULL DEFAULT false);
    CREATE TABLE audit_log(id bigint GENERATED ALWAYS AS IDENTITY, actor_id uuid, actor_label text, action text, target_id uuid, target_label text, detail text);
    CREATE SCHEMA ledens;
    CREATE TABLE ledens.transaction_alerts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_key text NOT NULL UNIQUE, event_type text NOT NULL, status text NOT NULL,
      reason text, document_id uuid, payload jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(), delivered_at timestamptz, lease_token uuid,
      lease_until timestamptz, attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(), last_error text);`);
  for (const m of ['060_marketing_inmuebles.sql', '061_marketing_panel_interesados.sql', '062_marketing_verificacion_email.sql', '063_marketing_cuenta_comprador.sql', '064_marketing_gestion_inmuebles.sql', '065_marketing_ficha_contenido.sql', '067_marketing_tipo_interesado.sql', '068_marketing_atribucion.sql', '069_marketing_llamadas_telefonicas.sql']) {
    await db.exec(await fs.readFile(new URL(`../src/db/migrations/${m}`, import.meta.url), 'utf8'));
  }
  svc = new InmueblesService(pool, { env: ENV, now: () => clock });
  const app = express();
  app.use('/api/inmuebles/webhooks', createInmueblesWebhookRouter({ service: svc, env: ENV }));
  app.use(express.json({ limit: '64kb' }));
  const authenticate = (req, res, next) => { if (req.get('x-test-admin') !== '1') return res.status(401).json({ error: 'no' }); req.user = admin; next(); };
  const pass = (_q, _r, n) => n();
  const userAuth = async (req, res, next) => {
    const email = req.get('x-test-email');
    if (!email) return res.status(401).json({ error: 'No autenticado' });
    req.user = (await pool.query(
      `INSERT INTO users (email, name, email_verified) VALUES ($1, $2, $3)
       ON CONFLICT (email) DO UPDATE SET email_verified = users.email_verified OR EXCLUDED.email_verified RETURNING id, email, name, role, email_verified`,
      [email.toLowerCase(), req.get('x-test-name') || null, req.get('x-test-verified') === '1'])).rows[0];
    next();
  };
  app.use('/api/inmuebles', createInmueblesRouter({ service: svc, authenticate, userAuth, consultLimiter: pass, verifyLimiter: pass, resendLimiter: pass, sameOrigin: pass }));
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server?.close(); await db?.close(); });

// ── Validación y configuración ───────────────────────────────────────────────
test('validation: the phone needs an international prefix; no economic data is read; the reason is capped', () => {
  assert.equal(validateInternationalPhone('+34 611-222-333'), '+34611222333');
  assert.equal(validateInternationalPhone('0044 7700 900123'), '+447700900123');
  assert.throws(() => validateInternationalPhone('611 222 333'), { code: 'phone_prefix_required' });
  assert.throws(() => validateInternationalPhone(''), { code: 'phone_required' });
  assert.throws(() => validateInternationalPhone('+12'), { code: 'phone_invalid' });
  assert.throws(() => validateInternationalPhone('+34 abc'), { code: 'phone_invalid' });
  const ok = validateCallRequest({ ...callForm(), email: 'a@example.com', purchaseMode: 'contado', savingsRange: '75k_100k', mortgageStatus: 'preaprobada' });
  assert.deepEqual(Object.keys(ok).sort(), ['attribution', 'consents', 'email', 'fullName', 'intent', 'lang', 'phone', 'reason']); // nada económico
  assert.throws(() => validateCallRequest({ ...callForm(), email: 'a@example.com', reason: 'x'.repeat(501) }), { code: 'reason_invalid' });
  assert.equal(validateCallRequest({ ...callForm({ preferredLanguage: 'en' }), email: 'a@example.com' }).lang, 'en');
});

test('config: the Mijas call event is seeded, public view exposes only whether it is on and how long it lasts', async () => {
  const [p] = await q(`SELECT * FROM marketing.properties WHERE slug = $1`, [SLUG]);
  assert.deepEqual([p.call_enabled, p.call_event_id, p.call_duration_minutes], [true, '8373568', 15]);
  assert.equal(p.call_booking_url, 'https://cal.com/alvaro-jose-navarro-silva/llamada-calle-diamante-44-mijas');
  assert.equal(isCallEnabled(p, ENV), true);
  assert.equal(isCallEnabled(p, { CAL_BOOKING_URL: ENV.CAL_BOOKING_URL }), false); // sin secreto de webhook nunca se ofrece
  assert.equal(isCallEnabled({ ...p, call_enabled: false }, ENV), false);
  const ctx = { features: [], photos: [], documents: [], mediaUrl: () => '', docUrl: () => '', siteUrl: 'https://x.test' };
  const view = publicDetail(p, ctx);
  assert.deepEqual(view.call, { enabled: true, durationMinutes: 15 });
  assert.ok(!JSON.stringify(view).includes('8373568') && !JSON.stringify(view).includes('cal.com/alvaro'));
  assert.deepEqual(publicDetail({ ...p, call_enabled: false }, ctx).call.enabled, false);
  // Los dos eventos se distinguen por id o por «slug», y un id que no es el configurado no se salva por tener el mismo slug.
  assert.equal(appointmentKindOf(p, { eventTypeId: 8373568, type: CALL_SLUG }, ENV), 'phone_call');
  assert.equal(appointmentKindOf(p, { type: CALL_SLUG }, ENV), 'phone_call');
  assert.equal(appointmentKindOf(p, { type: 'visita-diamante' }, ENV), 'property_viewing');
  assert.equal(appointmentKindOf(p, { eventTypeId: 999, type: CALL_SLUG }, ENV), null);
  assert.equal(appointmentKindOf(p, { type: 'otro-inmueble' }, ENV), null);
  assert.equal(appointmentKindOf(p, {}, ENV), null);
});

// ── Cuenta, verificación y solicitud ─────────────────────────────────────────
test('call: anonymous users cannot request a call; the public state says calls are available', async () => {
  assert.equal((await post(`/api/inmuebles/${SLUG}/llamadas`, callForm())).status, 401);
  assert.equal(await count('marketing.contacts'), 0);
  assert.equal((await (await fetch(`${base}/api/inmuebles/${SLUG}/estado`)).json()).callEnabled, true);
});

test('call: an account that already proved its email (Google / Microsoft) books right away — no code, no qualification, UTM kept', async () => {
  tick(16 * MIN);
  const r = await requestCall('google@example.com', {}, { verified: true });
  assert.equal(r.status, 201);
  const body = await r.json();
  const url = new URL(body.call.url);
  assert.equal(url.origin + url.pathname, 'https://cal.com/alvaro-jose-navarro-silva/llamada-calle-diamante-44-mijas');
  assert.equal(url.searchParams.get('email'), 'google@example.com');
  assert.match(corrOf(body.call.url), /^[A-Za-z0-9_-]{43}$/);
  const [i] = await q(`SELECT i.status, i.utm_source, i.utm_campaign, i.identity_verified_at, c.phone, c.language FROM marketing.property_inquiries i JOIN marketing.contacts c ON c.id = i.contact_id WHERE c.email = 'google@example.com'`);
  assert.deepEqual([i.status, i.utm_source, i.utm_campaign, i.phone], ['nuevo_interesado', 'idealista', 'mijas_diamante_44', '+34611222333']);
  assert.ok(i.identity_verified_at);
  assert.equal(await count('marketing.buyer_qualifications'), 0); // sin precualificación
  assert.equal(await count('marketing.call_requests'), 1);
  assert.equal(await count('marketing.consents', "status = 'granted'"), 0); // consentimientos opcionales y desmarcados
});

test('call: a password account must verify its email with the 6-digit code before anything is saved', async () => {
  tick(16 * MIN);
  const r = await requestCall('clave@example.com', {});
  assert.equal(r.status, 202);
  const { verificationId } = await r.json();
  assert.equal(await count('marketing.contacts', "email = 'clave@example.com'"), 0); // nada guardado antes del código
  assert.equal(await count('marketing.call_requests'), 1);
  const code = await mint(verificationId);
  const bad = await post('/api/inmuebles/consultas/verificar-email', { verificationId, code: code === '000000' ? '000001' : '000000' }, asUser('clave@example.com'));
  assert.equal(bad.status, 400);
  // Otra cuenta no puede usar el código de esta.
  assert.equal((await post('/api/inmuebles/consultas/verificar-email', { verificationId, code }, asUser('otra@example.com'))).status, 410);
  const ok = await post('/api/inmuebles/consultas/verificar-email', { verificationId, code }, asUser('clave@example.com'));
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.ok(body.call.url);
  assert.equal(await count('marketing.call_requests'), 2);
  assert.equal(await count('marketing.buyer_qualifications'), 0);
  // Pedir otra llamada con la cuenta ya demostrada no vuelve a pedir código.
  tick(MIN);
  assert.equal((await requestCall('clave@example.com', {})).status, 201);
  assert.equal(await count('marketing.contacts', "email = 'clave@example.com'"), 1); // sin duplicar el contacto
});

test('call: the phone prefix, the property and the call setting are enforced on the server', async () => {
  assert.equal((await requestCall('v1@example.com', { phone: '611222333' }, { verified: true })).status, 400);
  assert.equal((await requestCall('v1@example.com', {}, { verified: true, slug: 'no-existe' })).status, 404);
  await db.query(`UPDATE marketing.properties SET call_enabled = false WHERE slug = $1`, [SLUG]);
  const off = await requestCall('v1@example.com', {}, { verified: true });
  assert.equal(off.status, 409);
  assert.equal((await off.json()).code, 'call_unavailable');
  assert.equal((await (await fetch(`${base}/api/inmuebles/${SLUG}/estado`)).json()).callEnabled, false);
  await db.query(`UPDATE marketing.properties SET call_enabled = true WHERE slug = $1`, [SLUG]);
  // El honeypot responde como a todos sin guardar nada.
  const before = await count('marketing.call_requests');
  assert.equal((await requestCall('bot@example.com', { website: 'http://spam' }, { verified: true })).status, 202);
  assert.equal(await count('marketing.call_requests'), before);
});

// ── Webhook ──────────────────────────────────────────────────────────────────
let google;
test('webhook: a call booking is mirrored as a phone_call, never changes the commercial status, and a repeated delivery changes nothing', async () => {
  tick(16 * MIN);
  const r = await requestCall('google@example.com', {}, { verified: true });
  google = (await r.json()).call.url;
  const ev = calEvent('BOOKING_CREATED', { uid: 'call1', token: corrOf(google), email: 'google@example.com', ...slot(22) });
  assert.equal(await outcome(ev), 'applied');
  assert.equal(await outcome(ev), 'duplicate');
  const [a] = await q(`SELECT kind, status, manage_url FROM marketing.appointments WHERE provider_booking_uid = 'call1'`);
  assert.deepEqual([a.kind, a.status, a.manage_url], ['phone_call', 'confirmed', 'https://cal.com/booking/call1']);
  assert.equal(await count('marketing.appointments'), 1);
  assert.equal((await q(`SELECT status FROM marketing.property_inquiries i JOIN marketing.contacts c ON c.id = i.contact_id WHERE c.email = 'google@example.com'`))[0].status, 'nuevo_interesado');
  // Aviso interno de llamada (sin precualificación ni motivo en el cuerpo) y recordatorio ~2 h antes.
  const [alert] = await q(`SELECT * FROM ledens.transaction_alerts WHERE event_key LIKE 'property_inquiry:call_confirmed:%'`);
  const mail = await staffMessage(pool, alert);
  assert.match(mail.subject, /Llamada confirmada/);
  assert.doesNotMatch(mail.html, /Modalidad de compra|Quisiera saber/);
  const [rem] = await q(`SELECT * FROM ledens.transaction_alerts WHERE event_type = 'call_reminder'`);
  assert.equal(new Date(rem.next_attempt_at).toISOString(), '2026-12-22T08:00:00.000Z');
  const msg = await callReminderMessage(pool, rem);
  assert.match(msg.subject, /tu llamada/);
});

test('webhook: events of another property or without a valid correlation go to review and are never auto-linked', async () => {
  const before = await count('marketing.appointments');
  const token = corrOf(google);
  // Evento de otro inmueble con un código válido.
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'x1', token, email: 'google@example.com', type: 'llamada-otro-inmueble', eventTypeId: 111, ...slot(23) })), 'manual_review');
  // Mismo «slug» pero identificador de evento distinto.
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'x2', token, email: 'google@example.com', eventTypeId: 999, ...slot(23, 11) })), 'manual_review');
  // Sin identificador ni «slug»: con dos eventos configurados no se puede atar.
  const bare = calEvent('BOOKING_CREATED', { uid: 'x3', token, email: 'google@example.com', ...slot(23, 12) });
  delete bare.payload.type; delete bare.payload.eventTypeId;
  assert.equal(await outcome(bare), 'manual_review');
  // Reserva directa en el enlace público (sin código), con el correo de un interesado: nunca se asocia por el correo.
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'x4', email: 'google@example.com', ...slot(23, 13) })), 'manual_review');
  // Asistente distinto del contacto verificado.
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'x5', token, email: 'otra-persona@example.com', ...slot(23, 14) })), 'manual_review');
  // Evento ajeno por completo: ignorado.
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'x6', email: 'google@example.com', type: 'evento-ajeno', eventTypeId: 5, ...slot(23, 15) })), 'unmatched');
  assert.equal(await count('marketing.appointments'), before);
  assert.equal(await count('ledens.transaction_alerts', "event_key LIKE 'property_inquiry:manual_review:x%'"), 5);
});

test('webhook: someone who only asked for a call cannot book a viewing with that code', async () => {
  const token = corrOf(google);
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'v1', token, email: 'google@example.com', type: 'visita-diamante', eventTypeId: null, ...slot(24, 17) })), 'manual_review');
  assert.equal(await count('marketing.appointments', "kind = 'property_viewing'"), 0);
});

test('webhook: rescheduling replaces the old call; cancelling cancels it; a stale event is ignored; two calls never share a slot', async () => {
  const token = corrOf(google);
  assert.equal(await outcome(calEvent('BOOKING_RESCHEDULED', { uid: 'call1b', token, email: 'google@example.com', rescheduleUid: 'call1', ...slot(22, 11) })), 'applied');
  const rows = await q(`SELECT provider_booking_uid uid, status FROM marketing.appointments WHERE kind = 'phone_call' ORDER BY uid`);
  assert.deepEqual(rows, [{ uid: 'call1', status: 'rescheduled' }, { uid: 'call1b', status: 'confirmed' }]);
  assert.equal(await count('ledens.transaction_alerts', "event_key LIKE 'property_inquiry:call_rescheduled:%'"), 1);
  // Otra persona, misma hora: Cal.com no debería permitirlo; si lo hace, queda en conflicto y se avisa.
  tick(16 * MIN);
  const other = await (await requestCall('segunda@example.com', { fullName: 'Marta Ruiz Pons' }, { verified: true })).json();
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'dup', token: corrOf(other.call.url), email: 'segunda@example.com', ...slot(22, 11) })), 'conflict');
  assert.equal(await count('ledens.transaction_alerts', "event_key LIKE 'property_inquiry:call_conflict:%'"), 1);
  // Cancelación y evento atrasado.
  assert.equal(await outcome(calEvent('BOOKING_CANCELLED', { uid: 'call1b', token, email: 'google@example.com', ...slot(22, 11) })), 'applied');
  assert.equal((await q(`SELECT status FROM marketing.appointments WHERE provider_booking_uid = 'call1b'`))[0].status, 'cancelled');
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'call1b', token, email: 'google@example.com', createdAt: '2026-01-01T00:00:00Z', ...slot(22, 11) })), 'stale');
  assert.equal(await count('ledens.transaction_alerts', "event_key LIKE 'property_inquiry:call_cancelled:%'"), 1);
  // Una llamada cancelada deja de recordarse.
  const [rem] = await q(`SELECT * FROM ledens.transaction_alerts WHERE event_type = 'call_reminder' ORDER BY created_at DESC LIMIT 1`);
  assert.equal(await callReminderMessage(pool, rem), null);
});

// ── Cuenta propia ────────────────────────────────────────────────────────────
test('account: «mi consulta» shows only my own call; no visit is offered until a visit is asked for; others see nothing', async () => {
  // Una llamada confirmada para «segunda» (su reserva conflictiva no cuenta): se crea una nueva.
  const token = corrOf((await (await fetch(`${base}/api/inmuebles/${SLUG}/mi-consulta`, { headers: asUser('segunda@example.com', true) })).json()).call.url);
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'call2', token, email: 'segunda@example.com', ...slot(29, 9) })), 'applied');
  const mine = await (await fetch(`${base}/api/inmuebles/${SLUG}/mi-consulta`, { headers: asUser('segunda@example.com', true) })).json();
  assert.equal(mine.exists, true);
  assert.equal(mine.visitRequested, false);
  assert.equal(mine.booking, null);                       // la visita no se ha pedido: no hay enlace de visita
  assert.equal(mine.callRequested, true);
  assert.equal(mine.callAppointment.manageUrl, 'https://cal.com/booking/call2');
  assert.equal(mine.call, null);                          // ya tiene una llamada vigente: no se ofrece otra
  assert.equal(mine.appointment, null);
  // Otra cuenta no ve citas ajenas, ni con el mismo inmueble.
  const other = await (await fetch(`${base}/api/inmuebles/${SLUG}/mi-consulta`, { headers: asUser('curiosa@example.com', true) })).json();
  assert.deepEqual(other, { exists: false });
  assert.equal((await fetch(`${base}/api/inmuebles/${SLUG}/mi-consulta`)).status, 401);
});

test('visit after a call: same contact and same inquiry, no duplicates; calls and visits are told apart', async () => {
  tick(16 * MIN);
  const email = 'segunda@example.com';
  const r = await post(`/api/inmuebles/${SLUG}/consultas`, {
    fullName: 'Marta Ruiz Pons', phone: '+34 622 333 444', lang: 'es', purchaseMode: 'contado', purchaseTimeframe: '1_3m',
    consents: {}, consentVersion: 'inmuebles-2026-12-18',
  }, asUser(email, true));
  assert.equal(r.status, 201);
  const body = await r.json();
  assert.equal(await count('marketing.contacts', `email = '${email}'`), 1);
  assert.equal(await count('marketing.property_inquiries i JOIN marketing.contacts c ON c.id = i.contact_id', `c.email = '${email}'`), 1);
  assert.equal(body.status, 'pendiente_de_visita');
  const token = corrOf(body.booking.url);
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'visit2', token, email, type: 'visita-diamante', eventTypeId: null, ...slot(30, 17) })), 'applied');
  const kinds = await q(`SELECT kind, status FROM marketing.appointments a JOIN marketing.contacts c ON c.id = a.contact_id WHERE c.email = $1 ORDER BY kind, provider_booking_uid`, [email]);
  assert.deepEqual(kinds.filter((k) => k.status === 'confirmed').map((k) => k.kind), ['phone_call', 'property_viewing']);
  assert.equal((await q(`SELECT status FROM marketing.property_inquiries i JOIN marketing.contacts c ON c.id = i.contact_id WHERE c.email = $1`, [email]))[0].status, 'visita_confirmada');
  // Cancelar la visita no toca la llamada, y cancelar la llamada no toca el estado comercial.
  assert.equal(await outcome(calEvent('BOOKING_CANCELLED', { uid: 'visit2', token, email, type: 'visita-diamante', eventTypeId: null, ...slot(30, 17) })), 'applied');
  assert.equal((await q(`SELECT status FROM marketing.property_inquiries i JOIN marketing.contacts c ON c.id = i.contact_id WHERE c.email = $1`, [email]))[0].status, 'pendiente_de_visita');
  assert.equal((await q(`SELECT status FROM marketing.appointments WHERE provider_booking_uid = 'call2'`))[0].status, 'confirmed');
});

// ── Panel ────────────────────────────────────────────────────────────────────
test('admin: the agenda lists calls and visits with their type, filters by type and property, and needs an admin', async () => {
  const all = await getJson('/admin/visitas?rango=todas');
  assert.deepEqual(all.citas.map((c) => c.kind), ['phone_call', 'phone_call']); // la visita se canceló; la otra llamada quedó en conflicto de hora
  assert.deepEqual(all.citas.map((c) => c.call_state).sort(), ['confirmada', 'conflicto']);
  assert.ok(all.citas.every((c) => c.phone));
  assert.equal((await getJson('/admin/visitas?rango=todas&tipo=visita')).citas.length, 0);
  assert.equal((await getJson(`/admin/visitas?rango=todas&tipo=llamada&inmueble=${SLUG}`)).citas.length, 2);
  assert.equal((await fetch(`${base}/api/inmuebles/admin/visitas?tipo=otra`, { headers: asAdmin })).status, 400);
  assert.equal((await fetch(`${base}/api/inmuebles/admin/visitas`)).status, 401);
  const sinTipo = await getJson('/admin/visitas?rango=todas');
  assert.deepEqual(sinTipo.por_tipo, { visita: 0, llamada: 2 });
});

test('admin: list and ficha show calls apart from visits; the call outcome is recorded, audited and independent of the commercial status', async () => {
  const list = await getJson('/admin/consultas?llamada=proxima');
  assert.equal(list.total, 1);
  const row = list.consultas[0];
  assert.deepEqual([row.call_state, row.visit_requested, row.next_visit_at !== undefined], ['confirmada', true, true]);
  const ficha = await getJson(`/admin/consultas/${row.id}`);
  const call = ficha.appointments.find((a) => a.kind === 'phone_call' && a.status === 'confirmed');
  assert.equal(call.call_state, 'confirmada');
  assert.equal(ficha.call_requests.length, 1);
  assert.ok(ficha.next_call);
  assert.ok(!JSON.stringify(ficha).includes('/booking/')); // sin enlace de gestión
  // No se puede dar por «realizada» una llamada que aún no ha empezado.
  const early = await patch(`/api/inmuebles/admin/citas/${call.id}`, { outcome: 'done' });
  assert.equal(early.status, 409);
  tick(10 * 24 * 3600_000); // pasa la llamada del 29/12
  clock = new Date('2026-12-29T10:00:00Z');
  const done = await patch(`/api/inmuebles/admin/citas/${call.id}`, { outcome: 'done', note: 'Le interesa; quiere ver el garaje.', updatedAt: call.updated_at });
  assert.equal(done.status, 200);
  assert.equal((await done.json()).outcome, 'done');
  // Versión caducada → 409, nada pisado.
  assert.equal((await patch(`/api/inmuebles/admin/citas/${call.id}`, { note: 'otra', updatedAt: call.updated_at })).status, 409);
  // El estado comercial no se movió; la llamada figura realizada y sin cita próxima.
  const after = await getJson(`/admin/consultas/${row.id}`);
  assert.equal(after.status, 'pendiente_de_visita');
  assert.equal(after.appointments.find((a) => a.id === call.id).call_state, 'realizada');
  assert.equal(after.next_call, null);
  const audit = await q(`SELECT action, detail FROM audit_log ORDER BY id`);
  assert.ok(audit.some((a) => a.action === 'Resultado de llamada modificado' && a.detail === 'sin resultado → done'));
  assert.ok(!JSON.stringify(audit).includes('garaje')); // el texto de la nota no se audita
  // Resultados solo para llamadas confirmadas y de la lista cerrada.
  assert.equal((await patch(`/api/inmuebles/admin/citas/${call.id}`, { outcome: 'raro' })).status, 400);
  const [visit] = await q(`SELECT id FROM marketing.appointments WHERE kind = 'property_viewing' LIMIT 1`);
  assert.equal((await patch(`/api/inmuebles/admin/citas/${visit.id}`, { outcome: 'done' })).status, 409);
  assert.equal((await patch(`/api/inmuebles/admin/citas/${call.id}`, { outcome: 'done' }, {})).status, 401);
  assert.equal((await getJson('/admin/consultas?llamada=realizada')).total, 1);
});

test('admin: inviting to the in-person visit needs a done call, is rate-limited, queues a plain email and records history', async () => {
  const [{ id }] = await q(`SELECT i.id FROM marketing.property_inquiries i JOIN marketing.contacts c ON c.id = i.contact_id WHERE c.email = 'segunda@example.com'`);
  const invite = () => fetch(`${base}/api/inmuebles/admin/consultas/${id}/invitar-visita`, { method: 'POST', headers: { 'content-type': 'application/json', ...asAdmin }, body: '{}' });
  const first = await invite();
  assert.equal(first.status, 201);
  assert.equal((await invite()).status, 429);
  const [alert] = await q(`SELECT * FROM ledens.transaction_alerts WHERE event_type = 'visit_invitation'`);
  assert.deepEqual(alert.payload, { inquiry_id: id }); // solo ids en la cola
  const mail = await visitInvitationMessage(pool, alert, { env: ENV });
  assert.equal(mail.to, 'segunda@example.com');
  assert.match(mail.html, new RegExp(`/inmuebles/${SLUG}#visita`));
  assert.equal(await count('marketing.inquiry_events', `inquiry_id = '${id}' AND kind = 'visit_invitation'`), 1);
  // Sin llamada realizada no se puede invitar.
  const [{ id: other }] = await q(`SELECT i.id FROM marketing.property_inquiries i JOIN marketing.contacts c ON c.id = i.contact_id WHERE c.email = 'google@example.com'`);
  const res = await fetch(`${base}/api/inmuebles/admin/consultas/${other}/invitar-visita`, { method: 'POST', headers: { 'content-type': 'application/json', ...asAdmin }, body: '{}' });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'call_not_done');
});

test('admin: call metrics are kept apart from visits and count people once', async () => {
  const s = await getJson('/admin/estadisticas');
  assert.deepEqual([s.calls.with_request, s.calls.confirmed, s.calls.done, s.calls.no_answer], [3, 1, 1, 0]);
  assert.ok(s.calls.requests >= 4);
  assert.equal(s.calls.call_to_visit.calls, 1);
  assert.ok(Array.isArray(s.calls.by_source));
  assert.equal(s.calls.by_source.find((x) => x.source === 'idealista').with_request, 3);
});

test('call booking link: carries the same correlation code, the call event and no personal data beyond the prefill', () => {
  const p = { call_enabled: true, call_booking_url: 'https://cal.com/x/llamada', call_event_id: '1' };
  const u = new URL(buildCallBookingUrl(p, { token: 'T'.repeat(43), name: 'A B', email: 'a@b.com', lang: 'es' }, ENV));
  assert.equal(u.pathname, '/x/llamada');
  assert.equal(u.searchParams.get('metadata[ledens_inquiry]'), 'T'.repeat(43));
  assert.equal(u.searchParams.has('phone'), false); // el teléfono nunca viaja en la URL
  assert.equal(buildCallBookingUrl({ ...p, call_enabled: false }, {}, ENV), null);
  assert.equal(buildCallBookingUrl({ ...p, call_booking_url: 'http://insecure.example/x' }, {}, ENV), null);
});

test('property form: call settings are validated field by field (https URL, numeric event id, 5–120 minutes)', async () => {
  const { normalizeField } = await import('../src/marketing/fields.js');
  assert.equal(normalizeField('callEnabled', true), true);
  assert.equal(normalizeField('callEventId', 8373568), '8373568');
  assert.equal(normalizeField('callEventId', ' 12 '.trim()), '12');
  assert.throws(() => normalizeField('callEventId', 'abc'), { code: 'digits_invalid' });
  assert.equal(normalizeField('callDurationMinutes', 15), 15);
  assert.throws(() => normalizeField('callDurationMinutes', 3));
  assert.equal(normalizeField('callBookingUrl', 'https://cal.com/a/llamada'), 'https://cal.com/a/llamada');
  assert.throws(() => normalizeField('callBookingUrl', 'http://cal.com/a/llamada'));
  assert.equal(normalizeField('callBookingUrl', ''), null);
});
