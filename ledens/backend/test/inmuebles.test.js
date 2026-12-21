import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import express from 'express';
import rateLimit from 'express-rate-limit';
import pg from 'pg';
import { createInmueblesRouter, createInmueblesWebhookRouter } from '../src/routes/inmuebles.js';
import { InmueblesService } from '../src/marketing/service.js';
import { AlertService } from '../src/notifications/service.js';
import { emailVerificationMessage, staffMessage } from '../src/marketing/mensajes.js';
import { isWithinVisitHours } from '../src/marketing/schedule.js';
import { buildBookingUrl, sha256, verifyCalSignature } from '../src/marketing/cal.js';
import { cleanEntryUrl, cleanReferrer, validateInquiry, validatePhone } from '../src/marketing/validation.js';

// Comercialización de inmuebles (migraciones 060 a 063): verificación del correo con código de
// 6 cifras antes de guardar nada, formulario, precualificación, consentimientos, atribución,
// webhook de Cal.com (firma, idempotencia, asociación estricta) y panel de administración.
// Sobre PGlite por defecto; con INMUEBLES_TEST_DATABASE_URL (una base *_test desechable, como en
// la CI) la misma batería corre en PostgreSQL 16 con conexiones reales, donde las pruebas de
// concurrencia compiten de verdad.
const REAL = process.env.INMUEBLES_TEST_DATABASE_URL;
let db, pool, server, base, svc;
const SECRET = 'whsec_test_secret';
const OTP_SECRET = 'test-only-otp-secret-0123456789abcdef0123456789';
const ENV = { CAL_BOOKING_URL: 'https://cal.com/ledens/visita-diamante', CAL_WEBHOOK_SECRET: SECRET, INMUEBLES_OTP_SECRET: OTP_SECRET };
process.env.INMUEBLES_OTP_SECRET = OTP_SECRET; // la cola de correo (AlertService.claim) lo lee del entorno
const SLUG = 'mijas-diamante-44';
let clock = new Date('2026-12-18T10:00:00Z');
const tick = (ms) => { clock = new Date(clock.getTime() + ms); };
const MIN = 60_000;
const admin = { id: '00000000-0000-4000-8000-000000000001', name: 'Admin Test', role: 'admin' };

const form = (over = {}) => ({
  fullName: 'María García López', email: 'maria@example.com', phone: '+34 600 111 222', lang: 'es',
  purchaseMode: 'hipoteca', savingsRange: '75k_100k', mortgageStatus: 'preaprobada', purchaseTimeframe: '1_3m',
  consents: { propertyAlerts: false, renovationMarketing: false }, consentVersion: 'inmuebles-2026-12-18',
  attribution: { utm_source: 'idealista', utm_medium: 'portal', utm_campaign: 'mijas_diamante_44', entryUrl: `https://x.test/inmuebles/${SLUG}?utm_source=idealista&utm_medium=portal&utm_campaign=mijas_diamante_44&email=secreto@x.com`, referrer: 'https://www.idealista.com/inmueble/123/?q=secreto', capturedAt: '2026-12-18T09:59:00Z' },
  ...over,
});
const post = (path, body, headers = {}) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
// Pedir una visita exige una cuenta: la prueba hace de sesión con cabeceras (x-test-email / x-test-verified) y la
// cuenta se crea al vuelo. Por defecto es una cuenta con contraseña y el correo SIN verificar (la que pasa por el código).
const asUser = (email, verified = false) => ({ 'x-test-email': email, ...(verified ? { 'x-test-verified': '1' } : {}) });
const owners = new Map(); // verificationId → correo de la cuenta que lo pidió
const submit = async (over, { as, verified = false, noSession = false } = {}) => {
  const body = form(over);
  const email = as ?? body.email;
  const res = await post(`/api/inmuebles/${SLUG}/consultas`, body, noSession ? {} : asUser(email, verified));
  const j = await res.clone().json().catch(() => null);
  if (j?.verificationId) owners.set(j.verificationId, email);
  return res;
};
const sessionOf = (verificationId, opts = {}) => (opts.noSession ? {} : asUser(opts.as ?? owners.get(verificationId) ?? 'maria@example.com', opts.verified));
const verify = (verificationId, code, extra = {}, opts = {}) => post('/api/inmuebles/consultas/verificar-email', { verificationId, code, ...extra }, sessionOf(verificationId, opts));
const resend = (verificationId, opts = {}) => post('/api/inmuebles/consultas/reenviar-codigo', { verificationId }, sessionOf(verificationId, opts));
const userRow = async (email, verified = false) => (await pool.query(
  `INSERT INTO users (email, email_verified) VALUES ($1, $2) ON CONFLICT (email) DO UPDATE SET email_verified = users.email_verified OR EXCLUDED.email_verified
   RETURNING id, email, name, role, email_verified`, [email.toLowerCase(), verified])).rows[0];
const mine = (email, { slug = SLUG, verified = false } = {}) => fetch(`${base}/api/inmuebles/${slug}/mi-consulta`, { headers: email ? asUser(email, verified) : {} });
const state = (token) => post('/api/inmuebles/consultas/estado', { token });
const q = async (sql, params) => (await db.query(sql, params)).rows;
const count = async (table, where = 'true', params = []) => (await q(`SELECT count(*)::int n FROM ${table} WHERE ${where}`, params))[0].n;
const corrOf = (body) => new URL(body.booking.url).searchParams.get('metadata[ledens_inquiry]');

/** Genera el código como lo hace la cola al enviar el correo y lo devuelve (la prueba hace de buzón). */
async function mint(challenge, { env = ENV } = {}) {
  const [v] = await q('SELECT id, sent_count FROM marketing.email_verifications WHERE challenge_token_hash = $1', [sha256(challenge)]);
  const [alert] = await q('SELECT * FROM ledens.transaction_alerts WHERE event_key = $1', [`email_verification:${v.id}:${v.sent_count}`]);
  const mail = await emailVerificationMessage(pool, alert, { now: () => clock, env });
  await db.query('UPDATE ledens.transaction_alerts SET delivered_at = now() WHERE id = $1', [alert.id]);
  return mail && { to: mail.to, subject: mail.subject, html: mail.html, code: mail.html.match(/>(\d{6})</)[1] };
}
const wrongCode = (code) => (code === '000000' ? '000001' : '000000');

/** Flujo completo: formulario → código por correo → verificación. Avanza el reloj para no chocar con los límites por correo. */
async function flow(over, { advance = true, ...session } = {}) {
  if (advance) tick(16 * MIN);
  const r = await submit(over, session);
  // 201: la cuenta ya había demostrado el correo con un código anterior, se registra al momento (sin otro código).
  if (r.status !== 202) return { res: r, verificationId: null, mail: null, body: await r.clone().json().catch(() => null) };
  const { verificationId } = await r.json();
  const mail = await mint(verificationId);
  const res = await verify(verificationId, mail.code);
  return { res, verificationId, mail, body: res.ok ? await res.json() : await res.json().catch(() => null) };
}
const flowOk = async (over, opts) => {
  const f = await flow(over, opts);
  assert.ok([200, 201].includes(f.res.status), JSON.stringify(f.body));
  return f.body;
};

function calEvent(trigger, { uid = 'bk1', token, email = 'maria@example.com', start = '2026-12-21T17:00:00Z', end = '2026-12-21T17:30:00Z', createdAt = '2026-12-18T10:05:00Z', type = 'visita-diamante', ...extra } = {}) {
  return { triggerEvent: trigger, createdAt, payload: { uid, startTime: start, endTime: end, attendees: [{ email, name: 'María' }], metadata: token ? { ledens_inquiry: token } : {}, ...(type ? { type } : {}), ...extra } };
}
const sign = (raw, secret = SECRET) => crypto.createHmac('sha256', secret).update(raw).digest('hex');
const webhook = (event, { secret = SECRET, headers = {}, raw } = {}) => {
  const body = raw ?? JSON.stringify(event);
  return fetch(`${base}/api/inmuebles/webhooks/cal`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-cal-signature-256': sign(body, secret), ...headers }, body });
};
const outcome = async (event) => (await (await webhook(event)).json()).outcome;

before(async () => {
  const schema = `
    CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE, name text, role text DEFAULT 'client', email_verified boolean NOT NULL DEFAULT false);
    CREATE TABLE audit_log(id bigint GENERATED ALWAYS AS IDENTITY, actor_id uuid, actor_label text, action text, target_id uuid, target_label text, detail text);
    CREATE SCHEMA ledens;
    CREATE TABLE ledens.transaction_alerts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_key text NOT NULL UNIQUE, event_type text NOT NULL, status text NOT NULL,
      reason text, document_id uuid, payload jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(), delivered_at timestamptz, lease_token uuid,
      lease_until timestamptz, attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(), last_error text);`;
  if (REAL) {
    if (!/_test$/.test(new URL(REAL).pathname)) throw new Error('INMUEBLES_TEST_DATABASE_URL must point at a disposable *_test database');
    pool = new pg.Pool({ connectionString: REAL, max: 10 });
    db = { exec: (s) => pool.query(s), query: (...a) => pool.query(...a), close: () => pool.end() };
    await pool.query('DROP SCHEMA IF EXISTS marketing CASCADE; DROP SCHEMA IF EXISTS ledens CASCADE; DROP TABLE IF EXISTS audit_log, users CASCADE;');
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    db = new PGlite();
    pool = { query: (...a) => db.query(...a), connect: async () => ({ query: (...a) => db.query(...a), release() {} }) };
  }
  await db.exec(schema);
  for (const m of ['060_marketing_inmuebles.sql', '061_marketing_panel_interesados.sql', '062_marketing_verificacion_email.sql', '063_marketing_cuenta_comprador.sql', '064_marketing_gestion_inmuebles.sql', '065_marketing_ficha_contenido.sql', '066_marketing_atribucion.sql', '067_marketing_tipo_interesado.sql', '068_marketing_llamadas_telefonicas.sql',]) await db.exec(await fs.readFile(new URL(`../src/db/migrations/${m}`, import.meta.url), 'utf8'));
  svc = new InmueblesService(pool, { env: ENV, now: () => clock });
  const app = express();
  app.use('/api/inmuebles/webhooks', createInmueblesWebhookRouter({ service: svc, env: ENV }));
  app.use(express.json({ limit: '64kb' }));
  const authenticate = (req, res, next) => {
    if (req.get('x-test-admin') !== '1') return res.status(req.get('x-test-role') ? 403 : 401).json({ error: 'no' });
    req.user = admin; next();
  };
  const pass = (_q, _r, n) => n();
  // «Sesión» de las pruebas: la cuenta sale de las cabeceras y se crea en `users` si no existe (como tras registrarse).
  const userAuth = async (req, res, next) => {
    const email = req.get('x-test-email');
    if (!email) return res.status(401).json({ error: 'No autenticado' });
    const verified = req.get('x-test-verified') === '1';
    const row = (await pool.query(
      `INSERT INTO users (email, name, email_verified) VALUES ($1, $2, $3)
       ON CONFLICT (email) DO UPDATE SET email_verified = users.email_verified OR EXCLUDED.email_verified RETURNING id, email, name, role, email_verified`,
      [email.toLowerCase(), req.get('x-test-name') || null, verified])).rows[0];
    req.user = row;
    next();
  };
  app.use('/api/inmuebles', createInmueblesRouter({ service: svc, authenticate, userAuth, consultLimiter: pass, verifyLimiter: pass, resendLimiter: pass, sameOrigin: pass }));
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
  assert.deepEqual(cash, { buyerType: 'particular', agencyName: null, agencyMessage: null, purchaseMode: 'contado', savingsRange: null, mortgageStatus: null, purchaseTimeframe: '1_3m' });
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

// ── Formulario y verificación ────────────────────────────────────────────────
test('public state: published property with a real calendar (link + webhook secret)', async () => {
  const r = await fetch(`${base}/api/inmuebles/${SLUG}/estado`);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { slug: SLUG, status: 'published', acceptsInquiries: true, bookingEnabled: true, callEnabled: true });
  assert.equal((await fetch(`${base}/api/inmuebles/no-existe/estado`)).status, 404);
});

test('inquiry: after verifying the email it stores contact, qualification, attribution and both consents separately; returns the real booking link', async () => {
  const { verificationId, res, body } = await flow();
  assert.equal(res.status, 200);
  assert.match(body.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(body.status, 'pendiente_de_visita');
  const url = new URL(body.booking.url);
  assert.equal(url.origin + url.pathname, 'https://cal.com/ledens/visita-diamante');
  assert.equal(url.searchParams.get('email'), 'maria@example.com');
  // El código de la reserva (correlación) NO es el que da acceso a la consulta.
  const corr = corrOf(body);
  assert.match(corr, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(corr, body.token);

  const [c] = await q('SELECT * FROM marketing.contacts');
  assert.equal(c.phone, '+34600111222');
  const [i] = await q('SELECT * FROM marketing.property_inquiries');
  assert.equal(i.utm_source, 'idealista');
  assert.equal(i.utm_campaign, 'mijas_diamante_44');
  // Solo ruta + utm_*: el parámetro «email» de la URL de entrada nunca se guarda.
  assert.equal(i.entry_url, `/inmuebles/${SLUG}?utm_source=idealista&utm_medium=portal&utm_campaign=mijas_diamante_44`);
  assert.equal(i.referrer, 'www.idealista.com/inmueble/123/');
  assert.equal(i.access_token_hash, sha256(body.token)); // solo se guarda el hash
  assert.equal(i.booking_correlation_hash, sha256(corr));
  assert.notEqual(i.access_token_hash, i.booking_correlation_hash);
  assert.ok(i.identity_verified_at && i.access_token_expires_at);
  const [ql] = await q('SELECT * FROM marketing.buyer_qualifications');
  assert.deepEqual([ql.purchase_mode, ql.savings_range, ql.mortgage_status, ql.purchase_timeframe], ['hipoteca', '75k_100k', 'preaprobada', '1_3m']);
  // Dos finalidades, dos filas, desmarcadas por defecto → 'not_granted' (nunca implícito).
  const cons = await q('SELECT purpose, status, text_version, language, source FROM marketing.consents ORDER BY purpose');
  assert.deepEqual(cons.map((x) => [x.purpose, x.status]), [['property_alerts', 'not_granted'], ['renovation_marketing', 'not_granted']]);
  assert.equal(cons[0].text_version, 'inmuebles-2026-12-18');
  assert.match(cons[0].source, /^inmueble:mijas-diamante-44 · idealista$/);
  // Verificada y consumida: la verificación ya no guarda datos personales ni código.
  const [v] = await q('SELECT * FROM marketing.email_verifications WHERE challenge_token_hash = $1', [sha256(verificationId)]);
  assert.ok(v.verified_at && v.consumed_at);
  assert.equal(v.pending_payload, null);
  assert.equal(v.otp_hash, null);
});

test('validation: an agency gives its name and, if it wants, a message — never economic answers; the type is a closed list', () => {
  const agency = validateInquiry(form({ buyerType: 'inmobiliaria', agencyName: '  Costa   Casas  S.L. ', agencyMessage: ' Tenemos un cliente\r\n\r\n\r\ninteresado. ' })).qualification;
  assert.deepEqual(agency, { buyerType: 'inmobiliaria', agencyName: 'Costa Casas S.L.', agencyMessage: 'Tenemos un cliente\n\ninteresado.',
    purchaseMode: null, savingsRange: null, mortgageStatus: null, purchaseTimeframe: null });
  // Aunque el cliente envíe respuestas económicas, una inmobiliaria no las guarda; el mensaje es opcional.
  const bare = validateInquiry({ ...form({ buyerType: 'inmobiliaria', agencyName: 'Costa Casas', purchaseMode: 'contado', savingsRange: 'gt_150k' }) }).qualification;
  assert.equal(bare.agencyMessage, null);
  assert.equal(bare.purchaseMode, null);
  assert.equal(bare.savingsRange, null);
  assert.throws(() => validateInquiry(form({ buyerType: 'inmobiliaria' })), { code: 'agency_name_required', field: 'agencyName' });
  assert.throws(() => validateInquiry(form({ buyerType: 'inmobiliaria', agencyName: 'X' })), { code: 'agency_name_invalid' });
  assert.throws(() => validateInquiry(form({ buyerType: 'inmobiliaria', agencyName: 'Costa Casas', agencyMessage: 'a'.repeat(1001) })), { code: 'agency_message_invalid' });
  assert.throws(() => validateInquiry(form({ buyerType: 'comprador' })), { code: 'buyer_type_invalid', field: 'buyerType' });
  // Un particular conserva todas sus reglas y descarta lo de la inmobiliaria; sin tipo (formulario antiguo) es particular.
  assert.throws(() => validateInquiry(form({ buyerType: 'particular', purchaseTimeframe: undefined })), { code: 'timeframe_invalid' });
  const part = validateInquiry(form({ buyerType: 'particular', agencyName: 'Costa Casas', agencyMessage: 'hola' })).qualification;
  assert.deepEqual([part.buyerType, part.agencyName, part.agencyMessage, part.purchaseMode], ['particular', null, null, 'hipoteca']);
  assert.equal(validateInquiry(form()).qualification.buyerType, 'particular');
});

test('inquiry: verifying again does not duplicate people; consents are independent and never withdrawn by omission', async () => {
  const b = await flowOk({ fullName: 'María García', consents: { propertyAlerts: true, renovationMarketing: false }, attribution: { utm_source: 'fotocasa' } });
  assert.ok(b.token);
  assert.equal(await count('marketing.contacts'), 1);
  assert.equal(await count('marketing.property_inquiries'), 1);
  assert.equal(await count('marketing.buyer_qualifications'), 2);
  // Primera captación conservada.
  assert.equal((await q('SELECT utm_source FROM marketing.property_inquiries'))[0].utm_source, 'idealista');
  // Casilla marcada → 'granted'; la otra desmarcada NO añade fila (no revoca ni repite).
  const cons = await q(`SELECT DISTINCT ON (purpose) purpose, status FROM marketing.consents ORDER BY purpose, recorded_at DESC, id`);
  assert.deepEqual(cons.map((x) => [x.purpose, x.status]), [['property_alerts', 'granted'], ['renovation_marketing', 'not_granted']]);
  assert.equal(await count('marketing.consents'), 3);
  // Los consentimientos son solo de añadir.
  await assert.rejects(db.query(`UPDATE marketing.consents SET status = 'granted'`), /solo de añadir/);
});

test('inquiry: errors are explicit, honeypot stores and sends nothing, case-insensitive email is the same person, verified resubmissions are capped', async () => {
  const bad = await submit({ email: 'nope' });
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { error: 'El correo electrónico no es válido', code: 'email_invalid', field: 'email' });
  const verifs = await count('marketing.email_verifications');
  const alerts = await count('ledens.transaction_alerts');
  const bot = await post(`/api/inmuebles/${SLUG}/consultas`, form({ website: 'http://spam.test' }), asUser('bot@example.com'));
  assert.equal(bot.status, 202);
  assert.equal((await bot.json()).status, 'pending_verification'); // al bot se le responde igual que a todos
  assert.equal(await count('marketing.email_verifications'), verifs);
  assert.equal(await count('ledens.transaction_alerts'), alerts);
  assert.equal((await post(`/api/inmuebles/otro-inmueble/consultas`, form(), asUser('maria@example.com'))).status, 404);
  await flowOk({}, { as: 'MARIA@Example.com' });
  assert.equal(await count('marketing.contacts'), 1);
  // Un envío verificado tras otro no crece sin límite (5 precualificaciones por hora y consulta).
  let last;
  for (let n = 0; n < 8; n++) {
    tick(6 * MIN); // sin pasar de 3 códigos por correo cada 15 minutos
    last = await flow(undefined, { advance: false });
    if (!last.res.ok) break;
  }
  assert.equal(last.res.status, 429);
  assert.equal(last.body.code, 'too_many_submissions');
});

test('inquiry: an unpublished property refuses new inquiries; no calendar configured ⇒ no booking link (never simulated)', async () => {
  await db.query(`UPDATE marketing.properties SET status = 'sold'`);
  const r = await submit({ email: 'tarde@example.com' });
  assert.equal(r.status, 409);
  assert.equal((await r.json()).code, 'property_unavailable');
  await db.query(`UPDATE marketing.properties SET status = 'published'`);
  const offEnv = { CAL_BOOKING_URL: ENV.CAL_BOOKING_URL, INMUEBLES_OTP_SECRET: OTP_SECRET }; // sin secreto de webhook
  const off = new InmueblesService(pool, { env: offEnv, now: () => clock });
  tick(16 * MIN);
  const acct = await userRow('sin-agenda@example.com');
  const pending = await off.createInquiry(SLUG, form({ email: 'sin-agenda@example.com' }), acct);
  const mail = await mint(pending.verificationId, { env: offEnv });
  const out = await off.verifyEmail(pending.verificationId, mail.code, acct);
  assert.equal(out.booking, null);
  assert.equal(out.status, 'nuevo_interesado');
  assert.equal(buildBookingUrl({ booking_url: null }, {}, {}), null);
});

// ── Verificación del correo: seguridad ───────────────────────────────────────
const snapshot = async (email) => ({
  contact: await q('SELECT * FROM marketing.contacts WHERE lower(email) = lower($1)', [email]),
  inquiry: await q('SELECT i.* FROM marketing.property_inquiries i JOIN marketing.contacts c ON c.id = i.contact_id WHERE lower(c.email) = lower($1)', [email]),
  quals: await q('SELECT bq.* FROM marketing.buyer_qualifications bq JOIN marketing.property_inquiries i ON i.id = bq.inquiry_id JOIN marketing.contacts c ON c.id = i.contact_id WHERE lower(c.email) = lower($1) ORDER BY bq.id', [email]),
  consents: await q('SELECT co.* FROM marketing.consents co JOIN marketing.contacts c ON c.id = co.contact_id WHERE lower(c.email) = lower($1) ORDER BY co.recorded_at, co.id', [email]),
  appts: await q('SELECT a.* FROM marketing.appointments a JOIN marketing.contacts c ON c.id = a.contact_id WHERE lower(c.email) = lower($1) ORDER BY a.provider_booking_uid COLLATE "C"', [email]),
});

let victim;
test('security: pedir visita exige sesión; el correo sale de la cuenta y no del cuerpo; otra cuenta no puede tocar los datos de la víctima', async () => {
  victim = await flowOk({ email: 'victima@example.com', fullName: 'Víctor Mena Gil', phone: '+34 611 000 111' });
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'bk-v', token: corrOf(victim), email: 'victima@example.com', start: '2026-12-28T17:00:00Z', end: '2026-12-28T17:30:00Z' })), 'applied');
  const before = await snapshot('victima@example.com');
  assert.equal(before.appts.length, 1);
  const attack = { email: 'victima@example.com', fullName: 'Atacante Falso', phone: '+34 699 999 999', lang: 'en', savingsRange: 'gt_150k', purchaseMode: 'contado',
    consents: { propertyAlerts: true, renovationMarketing: true }, attribution: { utm_source: 'fraude' } };

  // Sin sesión no se acepta nada: ni formulario, ni código, ni reenvío, ni «mi consulta».
  tick(16 * MIN);
  const alerts = await count('ledens.transaction_alerts');
  assert.equal((await submit(attack, { noSession: true })).status, 401);
  assert.equal((await verify('x'.repeat(43), '123456', {}, { noSession: true })).status, 401);
  assert.equal((await resend('x'.repeat(43), { noSession: true })).status, 401);
  assert.equal((await mine(null)).status, 401);
  assert.equal(await count('ledens.transaction_alerts'), alerts);
  assert.deepEqual(await snapshot('victima@example.com'), before);

  // Con SU cuenta, el atacante puede escribir el correo de la víctima en el cuerpo: se ignora. La solicitud
  // es suya (correo de su cuenta), no trae código de acceso ni enlace de reserva y no toca los datos de la víctima.
  const r = await submit(attack, { as: 'atacante@example.com' });
  assert.equal(r.status, 202);
  const pending = await r.json();
  assert.deepEqual(Object.keys(pending).sort(), ['codeValidMinutes', 'resendAfterSeconds', 'status', 'verificationId']);
  assert.ok(!/token|booking|manage|cal\.com/i.test(JSON.stringify(pending)));
  assert.deepEqual(await snapshot('victima@example.com'), before);
  const mail = await mint(pending.verificationId);
  assert.equal(mail.to, 'atacante@example.com'); // el código va a la cuenta que lo pidió, nunca al correo del cuerpo
  assert.equal((await verify(pending.verificationId, wrongCode(mail.code))).status, 400);
  assert.deepEqual(await snapshot('victima@example.com'), before);

  // Otra cuenta (la víctima misma, o un tercero) no puede usar ni reenviar la verificación del atacante.
  assert.equal((await verify(pending.verificationId, mail.code, {}, { as: 'victima@example.com' })).status, 410);
  assert.equal((await verify(pending.verificationId, mail.code, {}, { as: 'tercero@example.com' })).status, 410);
  assert.equal((await resend(pending.verificationId, { as: 'tercero@example.com' })).status, 410);
  assert.deepEqual(await snapshot('victima@example.com'), before);

  // Cuando el atacante supera SU código, solo existe SU contacto: la víctima no cambia.
  const ok = await verify(pending.verificationId, mail.code);
  assert.equal(ok.status, 200);
  assert.deepEqual(await snapshot('victima@example.com'), before);
  assert.equal(await count('marketing.contacts', `lower(email) = 'atacante@example.com'`), 1);
  // Y el acceso de la víctima sigue intacto, sin enterarse de nada.
  const st = await (await state(victim.token)).json();
  assert.equal(st.status, 'visita_confirmada');
  assert.equal(st.appointment.manageUrl, 'https://cal.com/booking/bk-v');
  assert.equal((await (await mine('victima@example.com')).json()).appointment.manageUrl, 'https://cal.com/booking/bk-v');
});

test('security: wrong codes are rejected and counted; five failures lock the code; a resent code starts a fresh count', async () => {
  tick(16 * MIN);
  const { verificationId } = await (await submit({ email: 'otp@example.com', fullName: 'Olga Tapia Ruiz' })).json();
  const m = await mint(verificationId);
  const bad = wrongCode(m.code);
  for (const left of [4, 3, 2, 1]) {
    const r = await verify(verificationId, bad);
    assert.equal(r.status, 400);
    const b = await r.json();
    assert.deepEqual([b.code, b.attemptsLeft], ['code_invalid', left]);
  }
  const fifth = await verify(verificationId, bad);
  assert.equal(fifth.status, 429);
  assert.equal((await fifth.json()).code, 'too_many_attempts');
  // Agotados los intentos, ni el código correcto sirve.
  const locked = await verify(verificationId, m.code);
  assert.equal(locked.status, 429);
  assert.equal(await count('marketing.contacts', `lower(email) = 'otp@example.com'`), 0);

  // Reenviar: demasiado pronto → 429 con la espera; pasado el minuto, código nuevo y el anterior deja de valer.
  const soon = await resend(verificationId);
  assert.equal(soon.status, 429);
  const sb = await soon.json();
  assert.equal(sb.code, 'resend_too_soon');
  assert.ok(sb.retryAfterSeconds > 0 && sb.retryAfterSeconds <= 60);
  tick(61_000);
  assert.equal((await resend(verificationId)).status, 200);
  const m2 = await mint(verificationId);
  if (m2.code !== m.code) assert.equal((await verify(verificationId, m.code)).status, 400); // el código anterior ya no vale
  const ok = await verify(verificationId, m2.code);
  assert.equal(ok.status, 200);
  assert.equal(await count('marketing.contacts', `lower(email) = 'otp@example.com'`), 1);
  // Un código consumido no se puede reutilizar.
  const again = await verify(verificationId, m2.code);
  assert.equal(again.status, 410);
  assert.equal((await again.json()).code, 'verification_expired');
  assert.equal(await count('marketing.contacts', `lower(email) = 'otp@example.com'`), 1);
});

test('security: an expired code or request is rejected; a fresh code can still be asked within the request lifetime', async () => {
  tick(16 * MIN);
  const a = await (await submit({ email: 'caduca@example.com', fullName: 'Carlos Caduca Pérez' })).json();
  const ma = await mint(a.verificationId);
  tick(11 * MIN); // el código vale 10 minutos desde que se envía
  const late = await verify(a.verificationId, ma.code);
  assert.equal(late.status, 410);
  assert.equal((await late.json()).code, 'code_expired');
  assert.equal(await count('marketing.contacts', `lower(email) = 'caduca@example.com'`), 0);
  assert.equal((await resend(a.verificationId)).status, 200);
  const mb = await mint(a.verificationId);
  assert.equal((await verify(a.verificationId, mb.code)).status, 200);

  tick(16 * MIN);
  const b = await (await submit({ email: 'caduca2@example.com', fullName: 'Carlos Caduca Pérez' })).json();
  const mc = await mint(b.verificationId);
  tick(31 * MIN); // la solicitud entera vive 30 minutos
  const gone = await verify(b.verificationId, mc.code);
  assert.equal(gone.status, 410);
  assert.equal((await gone.json()).code, 'verification_expired');
  assert.equal((await resend(b.verificationId)).status, 410);
  assert.equal(await count('marketing.contacts', `lower(email) = 'caduca2@example.com'`), 0);
  // La limpieza borra la solicitud caducada (con sus datos personales cifrados).
  await svc.purgeVerifications();
  assert.equal(await count('marketing.email_verifications', 'challenge_token_hash = $1', [sha256(b.verificationId)]), 0);
});

test('security: at most 3 codes per email every 15 minutes, across new requests and resends; a new code invalidates the previous ones', async () => {
  tick(16 * MIN);
  const mail = 'limite@example.com';
  const first = await (await submit({ email: mail })).json();
  tick(61_000);
  assert.equal((await resend(first.verificationId)).status, 200);
  tick(61_000);
  const third = await submit({ email: mail }); // tercer código en menos de 15 minutos (nueva solicitud: invalida la anterior)
  assert.equal(third.status, 202);
  tick(61_000);
  const fourth = await submit({ email: mail });
  assert.equal(fourth.status, 429);
  assert.equal((await fourth.json()).code, 'too_many_codes');
  // Una solicitud reciente también limita su reenvío.
  tick(16 * MIN);
  const t = await (await submit({ email: 'otro-limite@example.com' })).json();
  for (let n = 0; n < 2; n++) { tick(61_000); assert.equal((await resend(t.verificationId)).status, 200); }
  tick(61_000);
  const capped = await resend(t.verificationId);
  assert.equal(capped.status, 429);
  assert.equal((await capped.json()).code, 'too_many_codes');
  // Pasados 15 minutos desde el primer envío vuelve a estar permitido.
  tick(16 * MIN);
  assert.equal((await submit({ email: mail })).status, 202);
  // Una solicitud nueva invalida las anteriores del mismo correo e inmueble.
  tick(16 * MIN);
  const old = await (await submit({ email: 'invalida@example.com' })).json();
  tick(61_000);
  const newer = await (await submit({ email: 'invalida@example.com' })).json();
  const [row] = await q(`SELECT invalidated_at, pending_payload FROM marketing.email_verifications WHERE challenge_token_hash = $1`, [sha256(old.verificationId)]);
  assert.ok(row.invalidated_at);
  assert.equal(row.pending_payload, null);
  assert.equal((await verify(old.verificationId, '123456')).status, 410);
  assert.ok(newer.verificationId);
});

test('security: per-IP rate limits protect submit, verify and resend', async () => {
  const app = express();
  app.use(express.json());
  // Límites por defecto; «sesión» y guarda de origen simuladas (el cuerpo `{ email: 'x' }` falla la validación con 400).
  const fakeSession = (req, _r, n) => { req.user = { id: crypto.randomUUID(), email: 'x', name: null, role: 'client', email_verified: false }; n(); };
  app.use('/api/inmuebles', createInmueblesRouter({ service: svc, authenticate: (_q, _r, n) => n(), userAuth: fakeSession, sameOrigin: (_q, _r, n) => n() }));
  const s = app.listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  const url = `http://127.0.0.1:${s.address().port}/api/inmuebles`;
  const hit = async (path, body) => (await fetch(`${url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status;
  try {
    const codes = [];
    for (let n = 0; n < 9; n++) codes.push(await hit(`/${SLUG}/consultas`, { email: 'x' }));
    assert.equal(codes[7], 400);
    assert.equal(codes[8], 429);
    const v = [];
    for (let n = 0; n < 31; n++) v.push(await hit('/consultas/verificar-email', { verificationId: 'x', code: '000000' }));
    assert.notEqual(v[29], 429);
    assert.equal(v[30], 429);
    const r = [];
    for (let n = 0; n < 9; n++) r.push(await hit('/consultas/reenviar-codigo', { verificationId: 'x' }));
    assert.notEqual(r[7], 429);
    assert.equal(r[8], 429);
  } finally { s.close(); }
});

test('security: two concurrent verifications cannot both consume the same code, and concurrent failures cannot bypass the attempt limit', async () => {
  tick(16 * MIN);
  const { verificationId } = await (await submit({ email: 'carrera@example.com', fullName: 'Rafael Carrera Soto' })).json();
  const m = await mint(verificationId);
  const results = await Promise.all(Array.from({ length: 8 }, () => verify(verificationId, m.code)));
  const statuses = results.map((r) => r.status).sort();
  assert.equal(statuses.filter((s) => s === 200).length, 1, statuses.join(','));
  assert.ok(statuses.every((s) => s === 200 || s === 410), statuses.join(','));
  assert.equal(await count('marketing.contacts', `lower(email) = 'carrera@example.com'`), 1);
  assert.equal(await count('marketing.property_inquiries i JOIN marketing.contacts c ON c.id = i.contact_id', `lower(c.email) = 'carrera@example.com'`), 1);
  assert.equal(await count('marketing.buyer_qualifications bq JOIN marketing.property_inquiries i ON i.id = bq.inquiry_id JOIN marketing.contacts c ON c.id = i.contact_id', `lower(c.email) = 'carrera@example.com'`), 1);
  tick(16 * MIN);
  const t = await (await submit({ email: 'carrera2@example.com', fullName: 'Rafael Carrera Soto' })).json();
  const mt = await mint(t.verificationId);
  await Promise.all(Array.from({ length: 12 }, () => verify(t.verificationId, wrongCode(mt.code))));
  const [row] = await q('SELECT attempts FROM marketing.email_verifications WHERE challenge_token_hash = $1', [sha256(t.verificationId)]);
  assert.equal(row.attempts, 5);
  assert.equal((await verify(t.verificationId, mt.code)).status, 429);
});

test('security: verification cannot change the email, the property or the stored data', async () => {
  tick(16 * MIN);
  const { verificationId } = await (await submit({ email: 'original@example.com', fullName: 'Oriol Original Sanz', phone: '+34 622 333 444' })).json();
  const m = await mint(verificationId);
  const r = await verify(verificationId, m.code, { email: 'otro@example.com', slug: 'otro-inmueble', propertyId: crypto.randomUUID(), payload: { fullName: 'Otro Nombre', phone: '+34 600 000 000' }, consents: { propertyAlerts: true }, fullName: 'Hack Name' });
  assert.equal(r.status, 200);
  const [c] = await q(`SELECT c.full_name, c.email, c.phone, p.slug FROM marketing.contacts c JOIN marketing.property_inquiries i ON i.contact_id = c.id JOIN marketing.properties p ON p.id = i.property_id WHERE lower(c.email) = 'original@example.com'`);
  assert.deepEqual(c, { full_name: 'Oriol Original Sanz', email: 'original@example.com', phone: '+34622333444', slug: SLUG });
  assert.equal(await count('marketing.contacts', `lower(email) = 'otro@example.com'`), 0);
  assert.equal(await count('marketing.consents co JOIN marketing.contacts c ON c.id = co.contact_id', `lower(c.email) = 'original@example.com' AND co.status = 'granted'`), 0);
});

test('security: contact enumeration is not possible — the body email is ignored, so a known and an unknown address get the same answer and nothing about them', async () => {
  tick(16 * MIN);
  const known = await submit({ email: 'victima@example.com' }, { as: 'curioso1@example.com' });
  tick(16 * MIN);
  const unknown = await submit({ email: 'nunca-visto@example.com' }, { as: 'curioso2@example.com' });
  const [a, b] = [await known.json(), await unknown.json()];
  assert.equal(known.status, unknown.status);
  assert.deepEqual(Object.keys(a), Object.keys(b));
  assert.deepEqual([a.status, a.resendAfterSeconds, a.codeValidMinutes], [b.status, b.resendAfterSeconds, b.codeValidMinutes]);
  assert.match(a.verificationId, /^[A-Za-z0-9_-]{43}$/);
  assert.match(b.verificationId, /^[A-Za-z0-9_-]{43}$/);
  // Los códigos van a las cuentas que preguntan, no a los correos del cuerpo.
  const [ma, mb] = [await mint(a.verificationId), await mint(b.verificationId)];
  assert.equal(ma.to, 'curioso1@example.com');
  assert.equal(mb.to, 'curioso2@example.com');
  assert.equal(await count('marketing.contacts', `lower(email) = 'nunca-visto@example.com'`), 0);
  // Tampoco al verificar mal: la respuesta es la misma.
  const [ra, rb] = [await verify(a.verificationId, wrongCode(ma.code)), await verify(b.verificationId, wrongCode(mb.code))];
  assert.equal(ra.status, rb.status);
  assert.deepEqual(await ra.json(), await rb.json());
});

test('security: personal data is encrypted at rest, the code is only stored as an HMAC and nothing sensitive reaches the logs or the queue', async () => {
  tick(16 * MIN);
  const logs = [];
  const spies = ['log', 'error', 'warn', 'info'].map((k) => { const orig = console[k]; console[k] = (...a) => logs.push(a.map(String).join(' ')); return [k, orig]; });
  let mail;
  try {
    const { verificationId } = await (await submit({ email: 'secreto@example.com', fullName: 'Sara Secreto Vidal', phone: '+34 655 123 456', savingsRange: '100k_150k' })).json();
    const [v] = await q('SELECT * FROM marketing.email_verifications WHERE challenge_token_hash = $1', [sha256(verificationId)]);
    assert.match(v.pending_payload, /^v1\./);
    assert.ok(!/secreto@example|Sara|655 123|100k_150k|hipoteca/i.test(v.pending_payload));
    assert.match(v.email_hash, /^[a-f0-9]{64}$/);
    assert.ok(!JSON.stringify(v).includes('secreto@example'));
    // La cola solo lleva ids: ni correo, ni nombre, ni código.
    const [alert] = await q('SELECT payload FROM ledens.transaction_alerts WHERE event_key = $1', [`email_verification:${v.id}:1`]);
    assert.deepEqual(Object.keys(alert.payload).sort(), ['sent_count', 'verification_id']);
    assert.equal(v.otp_hash, null); // todavía no se ha enviado: el código no existe en ningún sitio
    mail = await mint(verificationId);
    const [v2] = await q('SELECT otp_hash, otp_expires_at FROM marketing.email_verifications WHERE id = $1', [v.id]);
    assert.match(v2.otp_hash, /^[a-f0-9]{64}$/);
    assert.notEqual(v2.otp_hash, mail.code);
    assert.equal(new Date(v2.otp_expires_at).getTime(), clock.getTime() + 10 * MIN);
    assert.equal((await verify(verificationId, wrongCode(mail.code))).status, 400);
    assert.equal((await verify(verificationId, mail.code)).status, 200);
  } finally { for (const [k, orig] of spies) console[k] = orig; }
  const all = logs.join('\n');
  assert.ok(!all.includes(mail.code) && !/secreto@example|Sara Secreto|655 123/.test(all), 'los logs no deben contener códigos ni datos personales');
});

test('security: it fails closed — without a server secret or a working mail queue nothing is stored or granted', async () => {
  tick(16 * MIN);
  const bare = new InmueblesService(pool, { env: { CAL_BOOKING_URL: ENV.CAL_BOOKING_URL, CAL_WEBHOOK_SECRET: SECRET }, now: () => clock });
  const rows = await count('marketing.email_verifications');
  const acct = await userRow('sinclave@example.com');
  const verifiedAcct = await userRow('sinclave-ok@example.com', true);
  await assert.rejects(bare.createInquiry(SLUG, form({ email: 'sinclave@example.com' }), acct), { status: 503, code: 'verification_unavailable' });
  // Ni siquiera una cuenta con el correo verificado consolida sin la clave del servidor (no habría código de correlación).
  await assert.rejects(bare.createInquiry(SLUG, form({ email: 'sinclave-ok@example.com' }), verifiedAcct), { status: 503, code: 'verification_unavailable' });
  assert.equal(await count('marketing.contacts', `lower(email) = 'sinclave-ok@example.com'`), 0);
  await assert.rejects(bare.verifyEmail('A'.repeat(43), '123456', acct), { status: 503 });
  await assert.rejects(bare.resendCode('A'.repeat(43), acct), { status: 503 });
  assert.equal(await count('marketing.email_verifications'), rows);
  // El secreto de JWT ya presente en el servidor sirve como alternativa derivada.
  const viaJwt = new InmueblesService(pool, { env: { ...ENV, INMUEBLES_OTP_SECRET: undefined, JWT_SECRET: 'x'.repeat(40) }, now: () => clock });
  assert.ok((await viaJwt.createInquiry(SLUG, form({ email: 'jwt@example.com' }), await userRow('jwt@example.com'))).verificationId);
  // Sin cola de correo no hay código que enviar: se deshace todo.
  tick(16 * MIN);
  const sends = await count('marketing.email_verification_sends');
  await db.query('ALTER TABLE ledens.transaction_alerts RENAME TO transaction_alerts_off');
  try {
    const r = await submit({ email: 'sincola@example.com' });
    assert.equal(r.status, 503);
    assert.equal((await r.json()).code, 'verification_unavailable');
  } finally { await db.query('ALTER TABLE ledens.transaction_alerts_off RENAME TO transaction_alerts'); }
  assert.equal(await count('marketing.email_verification_sends'), sends);
  assert.equal(await count('marketing.contacts', `lower(email) = 'sincola@example.com'`), 0);
});

test('consents: both stay optional; nothing is recorded until the email is verified, and verifying grants nothing by itself', async () => {
  tick(16 * MIN);
  const email = 'consiente@example.com';
  const before = await count('marketing.consents');
  const pending = await (await submit({ email, fullName: 'Clara Consiente Vega', consents: { propertyAlerts: true, renovationMarketing: true } })).json();
  assert.equal(await count('marketing.contacts', 'lower(email) = $1', [email]), 0);
  assert.equal(await count('marketing.consents'), before);
  const m = await mint(pending.verificationId);
  assert.equal(await count('marketing.consents'), before); // ni siquiera con el código enviado
  assert.equal((await verify(pending.verificationId, m.code)).status, 200);
  const cons = await q(`SELECT co.purpose, co.status FROM marketing.consents co JOIN marketing.contacts c ON c.id = co.contact_id WHERE c.email = $1 ORDER BY co.purpose`, [email]);
  assert.deepEqual(cons.map((x) => [x.purpose, x.status]), [['property_alerts', 'granted'], ['renovation_marketing', 'granted']]);
  // Sin marcar nada también se llega al calendario y no se concede nada.
  const none = await flowOk({ email: 'sinmarcar@example.com', fullName: 'Nuria Sinmarcar Rey' });
  assert.ok(none.booking.url);
  const c2 = await q(`SELECT co.status FROM marketing.consents co JOIN marketing.contacts c ON c.id = co.contact_id WHERE c.email = 'sinmarcar@example.com'`);
  assert.deepEqual(c2.map((x) => x.status), ['not_granted', 'not_granted']);
});

test('mail queue: the code is minted when the message is claimed, only the latest send is delivered and superseded ones are closed unsent', async () => {
  await db.query(`UPDATE ledens.transaction_alerts SET delivered_at = now() WHERE delivered_at IS NULL`);
  tick(16 * MIN);
  const pending = await (await submit({ email: 'cola@example.com', fullName: 'Paula Cola Ibáñez', lang: 'en' })).json();
  tick(61_000);
  assert.equal((await resend(pending.verificationId)).status, 200); // el primer envío queda sustituido
  const claimed = await new AlertService(pool, { now: () => clock }).claim();
  assert.equal(claimed.messages.length, 1);
  const msg = claimed.messages[0];
  assert.equal(msg.to, 'cola@example.com');
  assert.match(msg.subject, /verification code/i);
  assert.ok(!/\d{6}/.test(msg.subject)); // el código no va en el asunto
  assert.match(msg.html, /10 minutes/);
  assert.equal(await count('ledens.transaction_alerts', `last_error = 'email_verification_not_pending'`), 1);
  const code = msg.html.match(/>(\d{6})</)[1];
  assert.equal((await verify(pending.verificationId, code)).status, 200);
  // Verificada: un reintento tardío de la cola ya no envía nada.
  await db.query(`UPDATE ledens.transaction_alerts SET delivered_at = NULL, lease_until = NULL, lease_token = NULL, next_attempt_at = now() WHERE event_type = 'email_verification' AND event_key LIKE '%:2'`);
  const late = (await new AlertService(pool, { now: () => clock }).claim()).messages;
  assert.equal(late.filter((m) => m.to === 'cola@example.com').length, 0); // solo queda el aviso interno del nuevo interesado
});

test('access: the inquiry code expires, is only valid for its own verified inquiry and the correlation code grants nothing', async () => {
  const mine = await flowOk({ email: 'acceso@example.com', fullName: 'Aitor Acceso Roca' });
  const other = await flowOk({ email: 'ajeno@example.com', fullName: 'Ana Ajena Roca' });
  const sMine = await (await state(mine.token)).json();
  assert.ok(sMine.booking.url.includes('acceso%40example.com'));
  assert.ok(!JSON.stringify(sMine).includes('ajeno@example.com'));
  assert.equal((await state(corrOf(mine))).status, 404); // el código de correlación no consulta ni gestiona nada
  assert.equal((await state(sha256(mine.token).slice(0, 43))).status, 404); // el hash tampoco
  assert.equal((await state('A'.repeat(43))).status, 404);
  assert.equal((await state(undefined)).status, 404);
  // El estado ofrece el mismo enlace de reserva (mismo código de correlación) que al verificar.
  assert.equal(corrOf(sMine), corrOf(mine));
  assert.notEqual(corrOf(mine), corrOf(other));
  // Caduca a los 7 días.
  const saved = clock;
  tick(8 * 24 * 3600_000);
  assert.equal((await state(mine.token)).status, 404);
  clock = saved;
  assert.equal((await state(mine.token)).status, 200);
  // Una consulta anterior a la verificación del correo no tiene código de acceso válido.
  await db.query(`UPDATE marketing.property_inquiries SET identity_verified_at = NULL WHERE contact_id = (SELECT id FROM marketing.contacts WHERE email = 'ajeno@example.com')`);
  assert.equal((await state(other.token)).status, 404);
  await db.query(`UPDATE marketing.property_inquiries SET identity_verified_at = now() WHERE contact_id = (SELECT id FROM marketing.contacts WHERE email = 'ajeno@example.com')`);
});

test('access: verifying the same email again rotates both codes for its owner; the previous ones stop working', async () => {
  const first = await flowOk({ email: 'rota@example.com', fullName: 'Rosa Rota Gil' });
  const second = await flowOk({ email: 'rota@example.com', fullName: 'Rosa Rota Gil' });
  assert.notEqual(first.token, second.token);
  assert.notEqual(corrOf(first), corrOf(second));
  assert.equal((await state(first.token)).status, 404);
  assert.equal((await state(second.token)).status, 200);
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'bk-old-corr', token: corrOf(first), email: 'rota@example.com', start: '2026-12-29T17:00:00Z', end: '2026-12-29T17:30:00Z' })), 'manual_review');
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'bk-new-corr', token: corrOf(second), email: 'rota@example.com', start: '2026-12-29T17:00:00Z', end: '2026-12-29T17:30:00Z' })), 'applied');
});

// ── Webhook de Cal.com ───────────────────────────────────────────────────────
// ── Cuenta obligatoria para pedir visita ─────────────────────────────────────
test('account: a verified account (Google, Microsoft, link) registers the inquiry at once — no code, no mail — and the contact is tied to the account', async () => {
  tick(16 * MIN);
  const alerts = await count('ledens.transaction_alerts');
  const verifs = await count('marketing.email_verifications');
  const r = await submit({ email: 'otro-correo@example.com', fullName: 'Gloria Google Pino', phone: '+34 677 111 222' }, { as: 'gloria@example.com', verified: true });
  assert.equal(r.status, 201);
  const b = await r.json();
  assert.ok(b.token && b.booking.url && b.status === 'pendiente_de_visita');
  assert.equal(await count('marketing.email_verifications'), verifs); // sin verificación pendiente
  assert.equal(await count('ledens.transaction_alerts'), alerts + 1); // solo el aviso interno al equipo
  // El correo es el de la cuenta; el del cuerpo se ignora.
  assert.equal(await count('marketing.contacts', `lower(email) = 'otro-correo@example.com'`), 0);
  const [c] = await q(`SELECT c.full_name, c.email, c.user_id, u.email AS account FROM marketing.contacts c JOIN users u ON u.id = c.user_id WHERE c.email = 'gloria@example.com'`);
  assert.equal(c.full_name, 'Gloria Google Pino');
  assert.equal(c.account, 'gloria@example.com');
  const [i] = await q(`SELECT identity_verified_at FROM marketing.property_inquiries i JOIN marketing.contacts c ON c.id = i.contact_id WHERE c.email = 'gloria@example.com'`);
  assert.ok(i.identity_verified_at);
  assert.equal(new URL(b.booking.url).searchParams.get('email'), 'gloria@example.com');
});

test('account: a password account without a verified email gets a code for its own address; passing it does NOT mark the account verified, and the account is not asked again', async () => {
  const email = 'pablo.password@example.com';
  tick(16 * MIN);
  const b1 = await flowOk({ fullName: 'Pablo Password Gil' }, { as: email });
  assert.ok(b1.booking.url);
  const [u] = await q('SELECT email_verified FROM users WHERE email = $1', [email]);
  assert.equal(u.email_verified, false); // el código solo vale para la consulta: nunca convierte en «verificada» una cuenta con contraseña sin demostrar
  // Ya demostró el correo: la siguiente solicitud de esa cuenta se registra sin otro código ni otro correo.
  tick(16 * MIN);
  const alerts = await count('ledens.transaction_alerts', `event_type = 'email_verification'`);
  const r = await submit({ fullName: 'Pablo Password Gil', phone: '+34 600 222 333' }, { as: email });
  assert.equal(r.status, 201);
  assert.equal(await count('ledens.transaction_alerts', `event_type = 'email_verification'`), alerts);
  // Otra cuenta con otro correo sigue necesitando su código.
  tick(16 * MIN);
  assert.equal((await submit({}, { as: 'otra.cuenta@example.com' })).status, 202);
});

test('account: the name comes from the account unless corrected; an account with no name needs one', async () => {
  const named = await userRow('con.nombre@example.com', true);
  await pool.query(`UPDATE users SET name = 'Nora Nombre Ruiz' WHERE id = $1`, [named.id]);
  tick(16 * MIN);
  const ok = await fetch(`${base}/api/inmuebles/${SLUG}/consultas`, { method: 'POST', headers: { 'content-type': 'application/json', ...asUser('con.nombre@example.com', true), 'x-test-name': 'Nora Nombre Ruiz' }, body: JSON.stringify({ ...form(), fullName: undefined }) });
  assert.equal(ok.status, 201);
  assert.equal((await q(`SELECT full_name FROM marketing.contacts WHERE email = 'con.nombre@example.com'`))[0].full_name, 'Nora Nombre Ruiz');
  // Sin nombre en la cuenta (se creó con el correo como nombre) y sin nombre en el formulario: error claro, nada guardado.
  const bad = await fetch(`${base}/api/inmuebles/${SLUG}/consultas`, { method: 'POST', headers: { 'content-type': 'application/json', ...asUser('sin.nombre@example.com', true) }, body: JSON.stringify({ ...form(), fullName: '' }) });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).field, 'fullName');
  assert.equal(await count('marketing.contacts', `email = 'sin.nombre@example.com'`), 0);
});

test('account: «mi consulta» is only for the logged-in owner — private, verified, with a fresh booking link only while the booking code is valid', async () => {
  assert.equal((await mine(null)).status, 401);
  const email = 'maite.mia@example.com';
  const none = await mine(email, { verified: true });
  assert.deepEqual(await none.json(), { exists: false });
  assert.match(none.headers.get('cache-control'), /no-store/);
  tick(16 * MIN);
  const created = await (await submit({ fullName: 'Maite Mía Sanz', phone: '+34 655 000 111' }, { as: email, verified: true })).json();
  const m1 = await (await mine(email, { verified: true })).json();
  assert.equal(m1.exists, true);
  assert.equal(m1.status, 'pendiente_de_visita');
  assert.deepEqual(m1.contact, { fullName: 'Maite Mía Sanz', phone: '+34655000111' });
  assert.equal(corrOf(m1), corrOf(created)); // mientras vale el código de reserva, el mismo enlace
  assert.ok(!/token|access/i.test(JSON.stringify(Object.keys(m1))));
  // Otra cuenta no ve nada de esa consulta.
  assert.deepEqual(await (await mine('curiosa@example.com', { verified: true })).json(), { exists: false });
  // Caducado el código de reserva (7 días), se renueva y el anterior deja de valer ante el webhook.
  const savedClock = clock;
  tick(8 * 24 * 3600_000);
  const m2 = await (await mine(email, { verified: true })).json();
  assert.notEqual(corrOf(m2), corrOf(created));
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'bk-vieja', token: corrOf(created), email, start: '2027-02-02T17:00:00Z', end: '2027-02-02T17:30:00Z' })), 'manual_review');
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'bk-nueva', token: corrOf(m2), email, start: '2027-02-02T17:00:00Z', end: '2027-02-02T17:30:00Z' })), 'applied');
  const m3 = await (await mine(email, { verified: true })).json();
  assert.equal(m3.status, 'visita_confirmada');
  assert.equal(m3.booking, null);
  assert.equal(m3.appointment.manageUrl, 'https://cal.com/booking/bk-nueva');
  clock = savedClock;
});

test('account: a pending (unverified) inquiry is not «mi consulta»; deleting the account unlinks the contact but keeps the lead', async () => {
  const email = 'pendiente.sinprueba@example.com';
  tick(16 * MIN);
  const r = await submit({ fullName: 'Pepe Pendiente Cano' }, { as: email });
  assert.equal(r.status, 202);
  assert.deepEqual(await (await mine(email)).json(), { exists: false });
  const acct = await userRow('borrable@example.com', true);
  tick(16 * MIN);
  assert.equal((await submit({ fullName: 'Berta Borrable Sol' }, { as: 'borrable@example.com', verified: true })).status, 201);
  await pool.query('DELETE FROM users WHERE id = $1', [acct.id]);
  const [c] = await q(`SELECT user_id, full_name FROM marketing.contacts WHERE email = 'borrable@example.com'`);
  assert.deepEqual(c, { user_id: null, full_name: 'Berta Borrable Sol' });
});

test('webhook: signature is required and checked on the exact body', async () => {
  const raw = JSON.stringify(calEvent('BOOKING_CREATED'));
  assert.equal((await fetch(`${base}/api/inmuebles/webhooks/cal`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw })).status, 401);
  assert.equal((await webhook(null, { raw, secret: 'otro-secreto' })).status, 401);
  assert.equal((await webhook(null, { raw, headers: { 'x-cal-signature-256': sign(raw + ' ') } })).status, 401);
  assert.equal(verifyCalSignature(Buffer.from(raw), `sha256=${sign(raw)}`, SECRET), true);
  assert.equal(verifyCalSignature(Buffer.from(raw), 'zz', SECRET), false);
  assert.equal(await count('marketing.appointments', "provider_booking_uid = 'bk1'"), 0);
  const off = express(); off.use('/w', createInmueblesWebhookRouter({ service: svc, env: {} }));
  const s = off.listen(0, '127.0.0.1'); await new Promise((r) => s.once('listening', r));
  const res = await fetch(`http://127.0.0.1:${s.address().port}/w/cal`, { method: 'POST', body: raw });
  s.close();
  assert.equal(res.status, 404); // sin secreto configurado el webhook no existe
});

let buyer;
test('webhook: a booking is linked to its verified inquiry, moves it to «visita confirmada» and is idempotent', async () => {
  buyer = await flowOk({ email: 'comprador@example.com', fullName: 'Pedro Sánchez Ruiz' });
  const ev = calEvent('BOOKING_CREATED', { uid: 'bk1', token: corrOf(buyer), email: 'comprador@example.com' });
  const first = await webhook(ev);
  assert.equal(first.status, 200);
  assert.equal((await first.json()).outcome, 'applied');
  const appts = await q(`SELECT a.status, a.starts_at, a.manage_url, c.email FROM marketing.appointments a JOIN marketing.contacts c ON c.id = a.contact_id WHERE a.provider_booking_uid = 'bk1'`);
  assert.equal(appts.length, 1);
  assert.equal(appts[0].email, 'comprador@example.com');
  assert.equal(appts[0].manage_url, 'https://cal.com/booking/bk1');
  assert.equal((await q(`SELECT status FROM marketing.property_inquiries i JOIN marketing.contacts c ON c.id = i.contact_id WHERE c.email = 'comprador@example.com'`))[0].status, 'visita_confirmada');
  // La misma entrega, repetida (reintento de Cal.com): no cambia nada ni duplica avisos.
  const alertsBefore = await count('ledens.transaction_alerts');
  assert.equal((await (await webhook(ev)).json()).outcome, 'duplicate');
  assert.equal(await count('marketing.appointments', "provider_booking_uid = 'bk1'"), 1);
  assert.equal(await count('ledens.transaction_alerts'), alertsBefore);
  // El comprador consulta su cita con su código de acceso (sin datos personales en la respuesta).
  const sj = await (await state(buyer.token)).json();
  assert.equal(sj.status, 'visita_confirmada');
  assert.equal(sj.appointment.startsAt, '2026-12-21T17:00:00.000Z');
  assert.equal(sj.appointment.manageUrl, 'https://cal.com/booking/bk1');
  assert.equal(sj.booking, null);
  assert.ok(!JSON.stringify(sj).includes('comprador@example.com'));
});

let second;
test('webhook: two confirmed bookings can never share the same slot', async () => {
  second = await flowOk({ email: 'segundo@example.com', fullName: 'Lucía Fernández Gil' });
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'bk-dup', token: corrOf(second), email: 'segundo@example.com' })), 'conflict'); // misma hora que bk1
  const rows = await q(`SELECT provider_booking_uid, status FROM marketing.appointments WHERE starts_at = '2026-12-21T17:00:00Z' ORDER BY provider_booking_uid COLLATE "C"`);
  assert.deepEqual(rows.map((r) => [r.provider_booking_uid, r.status]), [['bk-dup', 'conflict'], ['bk1', 'confirmed']]);
  const alert = (await q(`SELECT payload FROM ledens.transaction_alerts WHERE event_key LIKE 'property_inquiry:appointment_conflict:%'`))[0];
  assert.equal(alert.payload.kind, 'appointment_conflict');
  // Y el segundo interesado no queda como «visita confirmada».
  assert.equal((await q(`SELECT i.status FROM marketing.property_inquiries i JOIN marketing.contacts c ON c.id = i.contact_id WHERE c.email = 'segundo@example.com'`))[0].status, 'pendiente_de_visita');
});

test('webhook: rescheduling replaces the old booking; cancelling returns the inquiry to «pendiente de visita»; stale events are ignored', async () => {
  const token = corrOf(buyer);
  const resch = calEvent('BOOKING_RESCHEDULED', { uid: 'bk2', token, email: 'comprador@example.com', rescheduleUid: 'bk1', start: '2026-12-22T18:00:00Z', end: '2026-12-22T18:30:00Z', createdAt: '2026-12-18T11:00:00Z' });
  assert.equal(await outcome(resch), 'applied');
  const rows = await q(`SELECT provider_booking_uid uid, status FROM marketing.appointments WHERE provider_booking_uid IN ('bk1','bk2') ORDER BY provider_booking_uid COLLATE "C"`);
  assert.deepEqual(rows.map((r) => [r.uid, r.status]), [['bk1', 'rescheduled'], ['bk2', 'confirmed']]);
  // Un «cancelado» tardío de la reserva antigua no cancela la nueva.
  assert.equal(await outcome(calEvent('BOOKING_CANCELLED', { uid: 'bk1', createdAt: '2026-12-18T11:01:00Z' })), 'stale');
  assert.equal((await q(`SELECT status FROM marketing.appointments WHERE provider_booking_uid = 'bk2'`))[0].status, 'confirmed');
  // Cancelación real (sin metadatos: se reconoce por el id de la reserva en Cal.com).
  const cancel = calEvent('BOOKING_CANCELLED', { uid: 'bk2', createdAt: '2026-12-18T12:00:00Z' });
  delete cancel.payload.metadata;
  assert.equal(await outcome(cancel), 'applied');
  assert.equal((await q(`SELECT status FROM marketing.appointments WHERE provider_booking_uid = 'bk2'`))[0].status, 'cancelled');
  assert.equal((await q(`SELECT i.status FROM marketing.property_inquiries i JOIN marketing.contacts c ON c.id = i.contact_id WHERE c.email = 'comprador@example.com'`))[0].status, 'pendiente_de_visita');
  // Un «creado» anterior que llega después no resucita una reserva cancelada.
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'bk2', token, start: '2026-12-22T18:00:00Z', end: '2026-12-22T18:30:00Z', createdAt: '2026-12-18T11:30:00Z' })), 'stale');
  assert.equal((await q(`SELECT status FROM marketing.appointments WHERE provider_booking_uid = 'bk2'`))[0].status, 'cancelled');
  // El estado público vuelve a ofrecer la agenda real, con el mismo código de correlación.
  const sj = await (await state(buyer.token)).json();
  assert.equal(sj.appointment, null);
  assert.ok(sj.booking.url.startsWith('https://cal.com/ledens/visita-diamante'));
  assert.equal(corrOf(sj), token);
});

test('webhook: a reschedule is tied to the booking it replaces even without our metadata, but only for the same attendee', async () => {
  const b = await flowOk({ email: 'reprograma@example.com', fullName: 'Rita Reprograma Soler' });
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'bk-r1', token: corrOf(b), email: 'reprograma@example.com', start: '2027-01-05T17:00:00Z', end: '2027-01-05T17:30:00Z' })), 'applied');
  assert.equal(await outcome(calEvent('BOOKING_RESCHEDULED', { uid: 'bk-r2', email: 'reprograma@example.com', rescheduleUid: 'bk-r1', start: '2026-12-30T17:30:00Z', end: '2026-12-30T18:00:00Z', createdAt: '2026-12-18T12:00:00Z' })), 'applied');
  assert.deepEqual((await q(`SELECT provider_booking_uid u, status FROM marketing.appointments WHERE provider_booking_uid IN ('bk-r1','bk-r2') ORDER BY provider_booking_uid COLLATE "C"`)).map((r) => [r.u, r.status]), [['bk-r1', 'rescheduled'], ['bk-r2', 'confirmed']]);
  // Una «reprogramación» de la reserva de OTRA persona, con otro correo de asistente, no se asocia.
  assert.equal(await outcome(calEvent('BOOKING_RESCHEDULED', { uid: 'bk-r3', email: 'intruso@example.com', rescheduleUid: 'bk-r2', start: '2026-12-30T18:00:00Z', end: '2026-12-30T18:30:00Z', createdAt: '2026-12-18T13:00:00Z' })), 'manual_review');
  assert.equal(await count('marketing.appointments', "provider_booking_uid = 'bk-r3'"), 0);
});

test('webhook: a booking is NEVER associated by email alone — it needs a valid correlation code, the same property and a matching attendee', async () => {
  const ok = await flowOk({ email: 'estricto@example.com', fullName: 'Elena Estricta Mora' });
  const day = (n) => String(n).padStart(2, '0');
  const slot = (n) => ({ start: `2027-01-${day(n)}T17:00:00Z`, end: `2027-01-${day(n)}T17:30:00Z` });
  const before = await count('marketing.appointments');
  const mailTo = 'estricto@example.com';
  // 1. Solo el correo de un interesado verificado, sin código ni tipo de evento nuestro: no se asocia.
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'e1', email: mailTo, type: 'evento-ajeno', ...slot(4) })), 'unmatched');
  // 2. Igual, pero de un tipo de evento de nuestros inmuebles: revisión manual y aviso al equipo.
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'e2', email: mailTo, type: 'visita-diamante', ...slot(5) })), 'manual_review');
  // 3. Código inventado, o el código de ACCESO (no es de correlación): revisión manual.
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'e3', token: 'A'.repeat(43), email: mailTo, ...slot(6) })), 'manual_review');
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'e4', token: ok.token, email: mailTo, ...slot(7) })), 'manual_review');
  // 4. Código válido pero asistente con otro correo: no es el contacto verificado.
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'e5', token: corrOf(ok), email: 'otra-persona@example.com', ...slot(8) })), 'manual_review');
  // 5. Código válido pero de otro tipo de evento (otro inmueble).
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'e6', token: corrOf(ok), email: mailTo, type: 'otro-inmueble', ...slot(9) })), 'manual_review');
  // 6. Código caducado.
  const saved = clock;
  tick(8 * 24 * 3600_000);
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'e7', token: corrOf(ok), email: mailTo, ...slot(10) })), 'manual_review');
  clock = saved;
  // 7. Consulta anterior a la verificación del correo.
  await db.query(`UPDATE marketing.property_inquiries SET identity_verified_at = NULL WHERE contact_id = (SELECT id FROM marketing.contacts WHERE email = 'estricto@example.com')`);
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'e8', token: corrOf(ok), email: mailTo, ...slot(11) })), 'manual_review');
  await db.query(`UPDATE marketing.property_inquiries SET identity_verified_at = now() WHERE contact_id = (SELECT id FROM marketing.contacts WHERE email = 'estricto@example.com')`);
  assert.equal(await count('marketing.appointments'), before); // ninguna cita guardada
  const reviews = await q(`SELECT booking_uid, review_reason FROM marketing.webhook_events WHERE outcome = 'manual_review' AND booking_uid IN ('e2','e3','e4','e5','e6','e7','e8') ORDER BY booking_uid COLLATE "C"`);
  assert.deepEqual(reviews.map((r) => r.review_reason), ['no_token', 'token_invalid', 'token_invalid', 'attendee_mismatch', 'property_mismatch', 'token_invalid', 'not_verified']);
  assert.equal(await count('ledens.transaction_alerts', "event_key IN ('property_inquiry:manual_review:e2','property_inquiry:manual_review:e3','property_inquiry:manual_review:e4','property_inquiry:manual_review:e5','property_inquiry:manual_review:e6','property_inquiry:manual_review:e7','property_inquiry:manual_review:e8')"), 7);
  assert.equal(await count('ledens.transaction_alerts', "event_key = 'property_inquiry:manual_review:e1'"), 0);
  // El aviso interno no lleva correos ni nombres: solo el id de la reserva y el motivo.
  const alert = (await q(`SELECT * FROM ledens.transaction_alerts WHERE event_key = 'property_inquiry:manual_review:e5'`))[0];
  const mail = await staffMessage(pool, alert);
  assert.match(mail.subject, /revisión manual/i);
  assert.match(mail.html, /e5/);
  assert.ok(!/otra-persona|estricto|Elena/.test(mail.html));
  // Con todo en regla, sí se asocia.
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'e9', token: corrOf(ok), email: 'Estricto@Example.com', type: 'visita-diamante', ...slot(12) })), 'applied');
});

test('webhook: unrelated Cal.com bookings are ignored; staff status is never regressed', async () => {
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'alien', email: 'desconocido@example.com', type: 'evento-ajeno' })), 'unmatched');
  assert.equal(await count('ledens.transaction_alerts', "event_key = 'property_inquiry:manual_review:alien'"), 0);
  assert.equal(await outcome({ triggerEvent: 'PING', payload: {} }), 'ignored');
  assert.equal(await outcome(calEvent('BOOKING_CREATED', { uid: 'bk3', token: corrOf(second), email: 'segundo@example.com', start: '2026-12-23T17:30:00Z', end: '2026-12-23T18:00:00Z' })), 'applied');
  // Una oferta ya registrada no vuelve atrás por una cancelación.
  await db.query(`UPDATE marketing.property_inquiries SET status = 'oferta_recibida' WHERE contact_id = (SELECT id FROM marketing.contacts WHERE email = 'segundo@example.com')`);
  await webhook(calEvent('BOOKING_CANCELLED', { uid: 'bk3', createdAt: '2026-12-18T13:00:00Z' }));
  assert.equal((await q(`SELECT i.status FROM marketing.property_inquiries i JOIN marketing.contacts c ON c.id = i.contact_id WHERE c.email = 'segundo@example.com'`))[0].status, 'oferta_recibida');
});

// ── Avisos ───────────────────────────────────────────────────────────────────
test('notifications: 24 h reminder to the buyer only while the visit stands; staff alert without savings; no personal data in the queue', async () => {
  // El payload de la cola solo lleva ids (también los de verificación y revisión manual).
  const payloads = JSON.stringify((await q('SELECT payload FROM ledens.transaction_alerts')).map((r) => r.payload));
  assert.ok(!/@example\.com|García|Sánchez|\+34/.test(payloads));
  await db.query(`UPDATE ledens.transaction_alerts SET delivered_at = now() WHERE delivered_at IS NULL`);
  // Reserva vigente nueva para probar el recordatorio.
  const fresh = await flowOk({ email: 'recordar@example.com', fullName: 'Ana Belén Ortega', lang: 'en' });
  await db.query(`UPDATE ledens.transaction_alerts SET delivered_at = now() WHERE delivered_at IS NULL AND event_type = 'email_verification'`);
  await webhook(calEvent('BOOKING_CREATED', { uid: 'bk-rem', token: corrOf(fresh), email: 'recordar@example.com', start: '2026-12-24T17:00:00Z', end: '2026-12-24T17:30:00Z', createdAt: '2026-12-18T14:00:00Z' }));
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

// Al final: estas pruebas añaden contactos y las anteriores cuentan filas.
test('inquiry: an agency is stored as such — name and message, no economic answers — and gets the same booking link as anyone', async () => {
  const email = 'ventas@costacasas.example';
  const { res, body } = await flow({ email, fullName: 'Lucía Ortega Ruiz', buyerType: 'inmobiliaria', agencyName: 'Costa Casas S.L.', agencyMessage: 'Tenemos un comprador y una propuesta de colaboración.' }, { as: email });
  assert.equal(res.status, 200);
  // La cita se gestiona con la misma reserva de Cal.com que la visita de un particular.
  assert.equal(body.status, 'pendiente_de_visita');
  assert.equal(new URL(body.booking.url).origin + new URL(body.booking.url).pathname, 'https://cal.com/ledens/visita-diamante');
  const [ql] = await q('SELECT * FROM marketing.buyer_qualifications ORDER BY created_at DESC, id DESC LIMIT 1');
  assert.deepEqual([ql.buyer_type, ql.agency_name, ql.agency_message], ['inmobiliaria', 'Costa Casas S.L.', 'Tenemos un comprador y una propuesta de colaboración.']);
  assert.deepEqual([ql.purchase_mode, ql.savings_range, ql.mortgage_status, ql.purchase_timeframe], [null, null, null, null]);
  // «Mi consulta» devuelve el tipo para que el formulario y los textos de la cita se retomen igual.
  const m = await (await mine(email)).json();
  assert.deepEqual([m.exists, m.buyerType, m.agencyName], [true, 'inmobiliaria', 'Costa Casas S.L.']);
  // El aviso interno dice que es una inmobiliaria, sin el texto libre (solo está en el panel).
  const [alert] = await q(`SELECT * FROM ledens.transaction_alerts WHERE event_type = 'property_inquiry' ORDER BY created_at DESC LIMIT 1`);
  const mail = await staffMessage(pool, alert);
  assert.match(mail.html, /Inmobiliaria/);
  assert.match(mail.html, /Costa Casas S\.L\./);
  assert.doesNotMatch(mail.html, /propuesta de colaboración/);
  assert.doesNotMatch(mail.html, /Modalidad de compra/);
});

test('database: an agency row can never carry economic answers and a particular row always has them', async () => {
  const [{ id: inquiry_id }] = await q('SELECT id FROM marketing.property_inquiries LIMIT 1');
  const ins = (cols, vals) => db.query(`INSERT INTO marketing.buyer_qualifications (inquiry_id, ${cols}) VALUES ($1, ${vals})`, [inquiry_id]);
  await assert.rejects(ins('buyer_type, agency_name, purchase_mode', `'inmobiliaria', 'Costa Casas', 'contado'`), /buyer_qualifications_type_ck|check/i);
  await assert.rejects(ins('buyer_type, purchase_mode', `'inmobiliaria', NULL`), /buyer_qualifications_type_ck|check/i); // sin nombre
  await assert.rejects(ins('buyer_type', `'particular'`), /buyer_qualifications_type_ck|check/i); // sin respuestas
  await assert.rejects(ins('buyer_type, purchase_mode, purchase_timeframe, agency_name', `'particular', 'contado', '1_3m', 'Costa Casas'`), /buyer_qualifications_type_ck|check/i);
  await assert.rejects(ins('buyer_type, agency_name', `'otro', 'Costa Casas'`), /check/i);
  await ins('buyer_type, agency_name', `'inmobiliaria', 'Costa Casas'`); // válida
});
