import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import express from 'express';
import { createInmueblesRouter } from '../src/routes/inmuebles.js';
import { InmueblesService } from '../src/marketing/service.js';
import { emailVerificationMessage, staffMessage } from '../src/marketing/mensajes.js';
import { sha256 } from '../src/marketing/cal.js';
import {
  FLOW_TTL_MS, attachOAuthState, bindOAuthState, cleanOrigin, createFlow, originOf, pickAttribution, purgeFlows, reissueOAuthFlow, resolveAttribution,
} from '../src/marketing/atribucion.js';
import { attributionKind, cleanReferrer, cleanUtm, looksSensitive, validateAttribution } from '../src/marketing/validation.js';

// Atribución de los interesados: de la URL de la ficha (utm_*) al panel «Interesados» y «Captación», pasando por
// registro con correo, Google, Microsoft, usuarios existentes, recargas y el código del correo. Sobre PGlite.
const OTP_SECRET = 'test-only-otp-secret-0123456789abcdef0123456789';
const ENV = { CAL_BOOKING_URL: 'https://cal.com/ledens/visita', CAL_WEBHOOK_SECRET: 'whsec_x', INMUEBLES_OTP_SECRET: OTP_SECRET, PUBLIC_APP_URL: 'https://ledens.test' };
process.env.INMUEBLES_OTP_SECRET = OTP_SECRET;
const SLUG = 'mijas-diamante-44';
const OTHER = 'otro-inmueble';
const ORIGIN = 'https://ledens.test';
const MIN = 60_000;
let clock = new Date('2026-12-18T10:00:00Z');
const tick = (ms) => { clock = new Date(clock.getTime() + ms); };
let db, pool, server, base, svc;
const admin = { id: '00000000-0000-4000-8000-000000000001', name: 'Admin Test', role: 'admin' };
const q = async (sql, params) => (await db.query(sql, params)).rows;

const FOTOCASA = { utm_source: 'fotocasa', utm_medium: 'portal', utm_campaign: 'mijas_diamante_44', utm_content: 'respuesta_privada',
  entryUrl: `/inmuebles/${SLUG}?utm_source=fotocasa&utm_medium=portal&utm_campaign=mijas_diamante_44&utm_content=respuesta_privada`, capturedAt: '2026-12-18T09:59:00Z' };
const HABITACLIA = { ...FOTOCASA, utm_source: 'habitaclia', entryUrl: `/inmuebles/${SLUG}?utm_source=habitaclia&utm_medium=portal&utm_campaign=mijas_diamante_44&utm_content=respuesta_privada` };
const DIRECT = { entryUrl: `/inmuebles/${SLUG}`, capturedAt: '2026-12-18T10:30:00Z' };

const form = (over = {}) => ({
  fullName: 'María García López', email: 'ignorado@example.com', phone: '+34 600 111 222', lang: 'es',
  purchaseMode: 'contado', timeframe: '1_3m', purchaseTimeframe: '1_3m',
  consents: { propertyAlerts: false, renovationMarketing: false }, consentVersion: 'inmuebles-2026-12-18', ...over,
});
const asUser = (email, verified = true) => ({ 'x-test-email': email, ...(verified ? { 'x-test-verified': '1' } : {}) });
const post = (path, body, headers = {}) => fetch(`${base}/api/inmuebles${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN, ...headers }, body: JSON.stringify(body) });
const userId = async (email) => (await q('SELECT id FROM users WHERE email = $1', [email]))[0]?.id;
const submit = (email, over, { slug = SLUG, verified = true } = {}) => post(`/${slug}/consultas`, form(over), asUser(email, verified));
const inquiry = async (email, slug = SLUG) => (await q(
  `SELECT i.*, p.slug FROM marketing.property_inquiries i JOIN marketing.contacts c ON c.id = i.contact_id JOIN marketing.properties p ON p.id = i.property_id
    WHERE lower(c.email) = $1 AND p.slug = $2`, [email, slug]))[0];
const ADMIN = { 'x-test-admin': '1' };
const adminGet = async (path) => { const r = await fetch(`${base}/api/inmuebles/admin${path}`, { headers: ADMIN }); assert.equal(r.status, 200, `${path} → ${r.status}`); return r.json(); };
const adminPut = (path, body) => fetch(`${base}/api/inmuebles/admin${path}`, { method: 'PUT', headers: { 'content-type': 'application/json', origin: ORIGIN, ...ADMIN }, body: JSON.stringify(body) });
const flowToken = async (attribution, slug = SLUG) => { const r = await post(`/${slug}/atribucion`, { attribution }); assert.equal(r.status, 200); return (await r.json()).token; };
const effective = async (id) => (await adminGet(`/consultas/${id}`)).origin;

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
  for (const m of ['060_marketing_inmuebles.sql', '061_marketing_panel_interesados.sql', '062_marketing_verificacion_email.sql', '063_marketing_cuenta_comprador.sql',
    '064_marketing_gestion_inmuebles.sql', '065_marketing_ficha_contenido.sql', '066_marketing_atribucion.sql', '067_marketing_tipo_interesado.sql', '068_marketing_llamadas_telefonicas.sql',]) await db.exec(await fs.readFile(new URL(`../src/db/migrations/${m}`, import.meta.url), 'utf8'));
  await q(`INSERT INTO marketing.properties (slug, title, locality, price_eur, status) VALUES ($1, 'Otro inmueble de prueba', 'Fuengirola', 250000, 'published')`, [OTHER]);
  svc = new InmueblesService(pool, { env: ENV, now: () => clock });
  const app = express();
  app.use(express.json({ limit: '64kb' }));
  const authenticate = (req, res, next) => { if (req.get('x-test-admin') !== '1') return res.status(401).json({ error: 'no' }); req.user = admin; next(); };
  const pass = (_q, _r, n) => n();
  const userAuth = async (req, res, next) => {
    const email = req.get('x-test-email');
    if (!email) return res.status(401).json({ error: 'No autenticado' });
    req.user = (await pool.query(
      `INSERT INTO users (email, name, email_verified) VALUES ($1, NULL, $2)
       ON CONFLICT (email) DO UPDATE SET email_verified = users.email_verified OR EXCLUDED.email_verified RETURNING id, email, name, role, email_verified`,
      [email.toLowerCase(), req.get('x-test-verified') === '1'])).rows[0];
    next();
  };
  app.use('/api/inmuebles', createInmueblesRouter({ service: svc, authenticate, userAuth, consultLimiter: pass, verifyLimiter: pass, resendLimiter: pass, flowLimiter: pass, sameOrigin: pass }));
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server?.close(); await db?.close(); });

// ── Saneamiento ──────────────────────────────────────────────────────────────
test('sanitizing: campaign labels are plain labels, never personal data, tokens or links', () => {
  for (const v of ['fotocasa', 'portal', 'mijas_diamante_44', 'respuesta_privada', 'pisos_com', 'campaña navidad 2026']) assert.equal(cleanUtm(v), v);
  for (const v of ['ana@example.com', 'https://x.example/a', 'www.x.example', '612345678', '+34 612 345 678', '12345678Z', 'ES9121000418450200051332', '4111111111111111',
    'eyJhbGciOiJIUzI1NiJ9.abc.def', 'a'.repeat(32), 'promo/x', 'a=b', '<script>', 'x'.repeat(101), '', null, undefined, 12, {}, []]) assert.equal(cleanUtm(v), null, String(v));
  assert.equal(looksSensitive('fotocasa'), false);
  // Las claves desconocidas y la query ajena no pasan; utm_term sí.
  const a = validateAttribution({ utm_source: 'google', utm_term: 'casa mijas', utm_medium: 'a@b.co', password: 'x', entryUrl: `https://web.test/inmuebles/${SLUG}?utm_source=google&email=secreto@x.com&token=abc` }, clock);
  assert.equal(a.utm_term, 'casa mijas');
  assert.equal(a.utm_medium, null);
  assert.equal(a.entry_url, `/inmuebles/${SLUG}?utm_source=google`);
  assert.ok(!JSON.stringify(a).includes('secreto') && !JSON.stringify(a).includes('password'));
});

test('sanitizing: the referrer ignores auth providers and our own site, and never keeps a sensitive path', () => {
  assert.equal(cleanReferrer('https://www.idealista.com/inmueble/123/?q=x#y'), 'www.idealista.com/inmueble/123/');
  for (const r of ['https://accounts.google.com/', 'https://login.microsoftonline.com/common', 'https://login.live.com/', 'https://appleid.apple.com/auth', 'javascript:alert(1)', '', null]) assert.equal(cleanReferrer(r), null, String(r));
  assert.equal(cleanReferrer(`${ORIGIN}/auth`, { ownHosts: ['ledens.test'] }), null);
  assert.equal(cleanReferrer('https://l.facebook.com/l.php?u=https%3A%2F%2Fx', {}), 'l.facebook.com/l.php');
});

test('kinds: campaign, referral, direct and unknown are distinct; a login provider is never a referral', () => {
  assert.equal(attributionKind({ utm_source: 'fotocasa', entry_url: '/x' }), 'campaign');
  assert.equal(attributionKind({ utm_term: 'x' }), 'campaign');
  assert.equal(attributionKind({ referrer: 'www.idealista.com', entry_url: '/x' }), 'referral');
  assert.equal(attributionKind({ entry_url: '/inmuebles/x' }), 'direct');
  assert.equal(attributionKind({}), 'unknown');
  assert.equal(attributionKind({ referrer: 'accounts.google.com' }), 'unknown');
  assert.equal(pickAttribution([{ entry_url: '/a', captured_at: '2026-12-18T09:00:00Z' }, { utm_source: 'fotocasa', captured_at: '2026-12-18T10:00:00Z' }]).utm_source, 'fotocasa');
  assert.equal(pickAttribution([{ utm_source: 'habitaclia', captured_at: '2026-12-18T10:00:00Z' }, { utm_source: 'fotocasa', captured_at: '2026-12-18T09:00:00Z' }]).utm_source, 'fotocasa');
});

// ── Aceptación: la visita registrada muestra el origen en el panel ───────────
for (const [name, attribution, source] of [['Fotocasa', FOTOCASA, 'fotocasa'], ['Habitaclia', HABITACLIA, 'habitaclia']]) {
  test(`acceptance (${name}): after registering and asking for the visit, the panel shows source, medium, campaign and content`, async () => {
    tick(MIN);
    const email = `${source}.comprador@example.com`;
    const r = await submit(email, { attribution });
    assert.equal(r.status, 201);
    const row = await inquiry(email);
    const d = await adminGet(`/consultas/${row.id}`);
    assert.equal(d.origin.kind, 'campaign');
    assert.deepEqual([d.origin.source, d.origin.medium, d.origin.campaign, d.origin.content], [source, 'portal', 'mijas_diamante_44', 'respuesta_privada']);
    assert.equal(d.origin.manual, false);
    // En la lista (Interesados) y en las estadísticas (Captación) con la misma clave.
    const list = await adminGet(`/consultas?q=${source}.comprador`);
    assert.equal(list.consultas[0].source, source);
    assert.equal(list.consultas[0].origin_kind, 'campaign');
    assert.equal(list.consultas[0].campaign, 'mijas_diamante_44');
    const stats = await adminGet('/estadisticas');
    assert.ok(stats.by_source.find((s) => s.source === source && s.contacts >= 1));
    assert.ok(stats.by_campaign.find((c) => c.source === source && c.medium === 'portal' && c.campaign === 'mijas_diamante_44'));
  });
}

test('acceptance: the staff email says where the buyer came from', async () => {
  const [alert] = await q(`SELECT * FROM ledens.transaction_alerts WHERE event_type = 'property_inquiry' ORDER BY created_at LIMIT 1`);
  const mail = await staffMessage(pool, alert, { now: () => clock, env: ENV });
  assert.match(mail.html, /fotocasa/i);
  assert.match(mail.html, /Origen/);
});

// ── Registro con correo y contraseña: pasa por el código de 6 cifras ─────────
test('password registration: the attribution survives the email code (it travels sealed with the pending request)', async () => {
  tick(20 * MIN);
  const email = 'pablo.password@example.com';
  const r = await submit(email, { attribution: FOTOCASA }, { verified: false });
  assert.equal(r.status, 202);
  const { verificationId } = await r.json();
  assert.equal((await q('SELECT 1 FROM marketing.property_inquiries i JOIN marketing.contacts c ON c.id = i.contact_id WHERE c.email = $1', [email])).length, 0, 'nothing saved before the code');
  const [v] = await q('SELECT id, sent_count FROM marketing.email_verifications WHERE challenge_token_hash = $1', [sha256(verificationId)]);
  assert.ok(!JSON.stringify(v).includes('fotocasa'));
  const [alert] = await q('SELECT * FROM ledens.transaction_alerts WHERE event_key = $1', [`email_verification:${v.id}:${v.sent_count}`]);
  const mail = await emailVerificationMessage(pool, alert, { now: () => clock, env: ENV });
  const code = mail.html.match(/>(\d{6})</)[1];
  const res = await post('/consultas/verificar-email', { verificationId, code }, asUser(email, false));
  assert.equal(res.status, 200);
  const row = await inquiry(email);
  assert.equal(row.utm_source, 'fotocasa');
  assert.equal(row.utm_content, 'respuesta_privada');
  assert.equal((await effective(row.id)).source, 'fotocasa');
});

test('password registration across a reload or a cross-link: the opaque identifier carries the attribution when the browser has lost it', async () => {
  tick(20 * MIN);
  const token = await flowToken(HABITACLIA);
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  const [f] = await q('SELECT * FROM marketing.attribution_flows');
  assert.notEqual(f.token_hash, token, 'only the hash is stored');
  assert.equal(f.token_hash, sha256(token));
  // La página recargada solo trae «acceso directo» (sin utm) y el identificador de la URL.
  const email = 'laura.recarga@example.com';
  const r = await submit(email, { attribution: DIRECT, attributionToken: token });
  assert.equal(r.status, 201);
  assert.equal((await inquiry(email)).utm_source, 'habitaclia');
});

// ── OAuth (Google / Microsoft) ───────────────────────────────────────────────
test('OAuth: the attribution is tied to the state of the attempt, then to the account, and the return to the ficha recovers it with nothing in the URL', async () => {
  tick(20 * MIN);
  const token = await flowToken(FOTOCASA);
  const state = 'estado-oauth-aleatorio-1';
  const email = 'gloria.google@example.com';
  const uid = (await q(`INSERT INTO users (email, email_verified) VALUES ($1, true) RETURNING id`, [email]))[0].id;
  assert.equal(await attachOAuthState(pool, { token, slug: SLUG, state, now: clock }), true);
  const [f] = await q('SELECT oauth_state_hash, user_id FROM marketing.attribution_flows WHERE token_hash = $1', [sha256(token)]);
  assert.ok(f.oauth_state_hash && f.oauth_state_hash !== state, 'the state is never stored in clear');
  assert.equal(f.user_id, null);
  assert.equal(await bindOAuthState(pool, { state: 'otro-estado', userId: uid, now: clock }), false);
  assert.equal(await bindOAuthState(pool, { state, userId: uid, now: clock }), true);
  assert.equal(await bindOAuthState(pool, { state, userId: uid, now: clock }), false, 'the state is spent');
  // Vuelve a /inmuebles/<slug>#visita sin utm ni identificador y envía el formulario.
  const r = await submit(email, { attribution: DIRECT });
  assert.equal(r.status, 201);
  const row = await inquiry(email);
  assert.deepEqual([row.utm_source, row.utm_campaign, row.utm_content], ['fotocasa', 'mijas_diamante_44', 'respuesta_privada']);
});

test('OAuth: Microsoft behaves the same, and a login that does not finish gives the attribution back with a new identifier', async () => {
  tick(20 * MIN);
  const token = await flowToken({ ...HABITACLIA, utm_source: 'habitaclia' });
  const state = 'estado-microsoft-2';
  assert.equal(await attachOAuthState(pool, { token, slug: SLUG, state, now: clock }), true);
  const again = await reissueOAuthFlow(pool, { state, now: clock });
  assert.match(again, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(again, token);
  // El anterior ya no vale; el nuevo sí, y se puede ligar a una cuenta que entre después por correo.
  const old = await q('SELECT 1 FROM marketing.attribution_flows WHERE token_hash = $1', [sha256(token)]);
  assert.equal(old.length, 0);
  const email = 'marcos.microsoft@example.com';
  const r = await submit(email, { attribution: DIRECT, attributionToken: again });
  assert.equal(r.status, 201);
  assert.equal((await inquiry(email)).utm_source, 'habitaclia');
  assert.equal(await reissueOAuthFlow(pool, { state: 'no-existe', now: clock }), null);
});

test('OAuth: a flow cannot be attached for another property, after it expires, or once it belongs to someone', async () => {
  tick(20 * MIN);
  const token = await flowToken(FOTOCASA);
  assert.equal(await attachOAuthState(pool, { token, slug: OTHER, state: 's-otro', now: clock }), false, 'another property');
  assert.equal(await attachOAuthState(pool, { token: 'x'.repeat(43), slug: SLUG, state: 's-falso', now: clock }), false, 'unknown identifier');
  assert.equal(await attachOAuthState(pool, { token: 'corto', slug: SLUG, state: 's', now: clock }), false, 'malformed identifier');
  assert.equal(await attachOAuthState(pool, { token, slug: SLUG, state: '', now: clock }), false, 'no state');
  assert.equal(await attachOAuthState(pool, { token, slug: SLUG, state: 's-tarde', now: new Date(clock.getTime() + FLOW_TTL_MS + 1) }), false, 'expired');
  const owner = (await q(`INSERT INTO users (email) VALUES ('dueno@example.com') RETURNING id`))[0].id;
  assert.ok(await resolveAttribution(pool, { propertyId: (await q('SELECT id FROM marketing.properties WHERE slug = $1', [SLUG]))[0].id, userId: owner, token, attribution: null, now: clock }));
  assert.equal(await attachOAuthState(pool, { token, slug: SLUG, state: 's-ajeno', now: clock }), false, 'already bound to an account');
});

// ── Seguridad del identificador ──────────────────────────────────────────────
test('security: a flow bound to one account cannot be used by another, nor for another property, nor after it expires', async () => {
  tick(20 * MIN);
  const token = await flowToken(FOTOCASA);
  const a = await submit('victima.a@example.com', { attribution: DIRECT, attributionToken: token });
  assert.equal(a.status, 201);
  assert.equal((await inquiry('victima.a@example.com')).utm_source, 'fotocasa');
  // Otra cuenta con el mismo identificador (robado o reenviado): no hereda la atribución de A.
  const b = await submit('intruso.b@example.com', { attribution: DIRECT, attributionToken: token });
  assert.equal(b.status, 201);
  assert.equal((await inquiry('intruso.b@example.com')).utm_source, null);
  // Otro inmueble: nunca.
  const t2 = await flowToken(FOTOCASA);
  const c = await submit('otra.propiedad@example.com', { attribution: { ...DIRECT, entryUrl: `/inmuebles/${OTHER}` }, attributionToken: t2 }, { slug: OTHER });
  assert.equal(c.status, 201);
  assert.equal((await inquiry('otra.propiedad@example.com', OTHER)).utm_source, null);
  // Caducado.
  const t3 = await flowToken(FOTOCASA);
  tick(FLOW_TTL_MS + MIN);
  const d = await submit('tarde@example.com', { attribution: DIRECT, attributionToken: t3 });
  assert.equal(d.status, 201);
  assert.equal((await inquiry('tarde@example.com')).utm_source, null);
  // Un identificador mal formado o inventado se ignora sin romper la consulta.
  for (const bad of ['corto', 'x'.repeat(43), '<script>alert(1)</script>', 123, {}]) {
    tick(MIN);
    const r = await submit(`mal${Math.abs(String(bad).length)}${typeof bad}@example.com`, { attribution: DIRECT, attributionToken: bad });
    assert.equal(r.status, 201, JSON.stringify(bad));
  }
});

test('security: the flow stores no IP, agent, cookie or personal data, expires in 2 hours, and expired rows are purged', async () => {
  const cols = (await q(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'marketing' AND table_name = 'attribution_flows'`)).map((c) => c.column_name);
  assert.ok(!cols.some((c) => /ip|agent|cookie|email|name|phone/.test(c)), cols.join(','));
  const [f] = await q('SELECT created_at, expires_at FROM marketing.attribution_flows ORDER BY created_at LIMIT 1');
  assert.equal(new Date(f.expires_at) - new Date(f.created_at), FLOW_TTL_MS);
  assert.equal(FLOW_TTL_MS, 2 * 3600_000);
  tick(FLOW_TTL_MS + MIN);
  await purgeFlows(pool, clock);
  assert.equal((await q('SELECT count(*)::int n FROM marketing.attribution_flows WHERE expires_at < $1', [clock]))[0].n, 0);
});

test('flow endpoint: direct or unknown traffic keeps nothing; unpublished or unknown properties 404; garbage bodies are harmless', async () => {
  tick(MIN);
  const before = (await q('SELECT count(*)::int n FROM marketing.attribution_flows'))[0].n;
  for (const attribution of [DIRECT, {}, null, undefined, 'x', [], { referrer: 'https://accounts.google.com/' }, { utm_source: 'a@b.co' }]) {
    const r = await post(`/${SLUG}/atribucion`, { attribution });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).token, null, JSON.stringify(attribution));
  }
  assert.equal((await q('SELECT count(*)::int n FROM marketing.attribution_flows'))[0].n, before);
  assert.equal((await post('/no-existe/atribucion', { attribution: FOTOCASA })).status, 404);
  assert.equal((await post('/NO%20VALIDO/atribucion', { attribution: FOTOCASA })).status, 404);
  assert.equal((await post(`/${SLUG}/atribucion`, {})).status, 200);
  const ref = await post(`/${SLUG}/atribucion`, { attribution: { entryUrl: `/inmuebles/${SLUG}`, referrer: 'https://www.idealista.com/inmueble/9/' } });
  assert.ok((await ref.json()).token, 'a referral is worth keeping');
});

// ── Primera atribución válida ────────────────────────────────────────────────
test('first valid attribution wins: a later login, resubmission or direct access never overwrites it', async () => {
  tick(20 * MIN);
  const email = 'primera.gana@example.com';
  await submit(email, { attribution: FOTOCASA });
  const first = await inquiry(email);
  tick(MIN);
  await submit(email, { attribution: HABITACLIA });          // otra campaña después
  await submit(email, { attribution: DIRECT });              // acceso directo después
  await submit(email, { attribution: undefined });           // sin atribución
  const after = await inquiry(email);
  assert.equal(after.id, first.id);
  assert.deepEqual([after.utm_source, after.utm_campaign, after.utm_content], ['fotocasa', 'mijas_diamante_44', 'respuesta_privada']);
  assert.equal(new Date(after.captured_at).toISOString(), new Date(first.captured_at).toISOString(), 'the capture date is not moved');
});

test('first valid attribution wins: a direct or unknown first visit is upgraded by a later campaign, never the other way round', async () => {
  tick(20 * MIN);
  const email = 'directo.luego.campana@example.com';
  await submit(email, { attribution: DIRECT });
  assert.equal(attributionKind(await inquiry(email)), 'direct');
  tick(MIN);
  await submit(email, { attribution: FOTOCASA });
  assert.equal((await inquiry(email)).utm_source, 'fotocasa');
  tick(MIN);
  await submit(email, { attribution: HABITACLIA });
  assert.equal((await inquiry(email)).utm_source, 'fotocasa');

  const unknown = 'desconocido.luego.referido@example.com';
  await submit(unknown, { attribution: undefined });
  assert.equal(attributionKind(await inquiry(unknown)), 'unknown');
  tick(MIN);
  await submit(unknown, { attribution: { entryUrl: `/inmuebles/${SLUG}`, referrer: 'https://www.idealista.com/inmueble/9/' } });
  const row = await inquiry(unknown);
  assert.equal(attributionKind(row), 'referral');
  assert.equal(originOf(row).source, 'www.idealista.com');
});

test('multiple properties: each inquiry keeps its own attribution; one property’s campaign never leaks into another', async () => {
  tick(20 * MIN);
  const email = 'dos.inmuebles@example.com';
  await submit(email, { attribution: FOTOCASA });
  await submit(email, { attribution: { ...HABITACLIA, entryUrl: `/inmuebles/${OTHER}?utm_source=habitaclia` } }, { slug: OTHER });
  assert.equal((await inquiry(email, SLUG)).utm_source, 'fotocasa');
  assert.equal((await inquiry(email, OTHER)).utm_source, 'habitaclia');
});

test('direct, referred and unknown traffic are different things in the panel', async () => {
  tick(20 * MIN);
  await submit('d1@example.com', { attribution: DIRECT });
  await submit('r1@example.com', { attribution: { entryUrl: `/inmuebles/${SLUG}`, referrer: 'https://www.idealista.com/inmueble/9/' } });
  await submit('u1@example.com', { attribution: undefined });
  const kinds = async (e) => (await adminGet(`/consultas?q=${e}`)).consultas[0];
  const [d, r, u] = [await kinds('d1@'), await kinds('r1@'), await kinds('u1@')];
  assert.deepEqual([d.origin_kind, d.source], ['direct', '(directo)']);
  assert.deepEqual([r.origin_kind, r.source], ['referral', 'referido:idealista.com']);
  assert.deepEqual([u.origin_kind, u.source], ['unknown', '(desconocido)']);
  const stats = await adminGet('/estadisticas');
  assert.deepEqual(stats.by_kind.map((k) => k.kind), ['campaign', 'referral', 'direct', 'unknown']);
  for (const k of stats.by_kind) assert.ok(k.contacts >= 1, k.kind);
  assert.ok(stats.by_source.some((s) => s.source === 'referido:idealista.com'));
  const opts = await adminGet('/opciones');
  for (const key of ['(directo)', '(desconocido)', 'referido:idealista.com', 'fotocasa']) assert.ok(opts.sources.includes(key), key);
  assert.ok((await adminGet('/consultas?origen=referido:idealista.com')).consultas.some((x) => x.email === 'r1@example.com'));
});

test('rejecting analytics cookies changes nothing: the server never reads cookies and attribution is not tied to consent', async () => {
  tick(20 * MIN);
  const email = 'sin.cookies@example.com';
  const r = await post(`/${SLUG}/consultas`, form({ attribution: FOTOCASA, consents: { propertyAlerts: false, renovationMarketing: false } }), { ...asUser(email), cookie: 'ledens_cookie_consent=analytics:false;marketing:false' });
  assert.equal(r.status, 201);
  assert.equal((await inquiry(email)).utm_source, 'fotocasa');
  const consents = await q(`SELECT status FROM marketing.consents c JOIN marketing.contacts k ON k.id = c.contact_id WHERE k.email = $1`, [email]);
  assert.ok(consents.every((c) => c.status === 'not_granted'), 'no commercial consent is implied by the attribution');
  const src = await fs.readFile(new URL('../src/marketing/atribucion.js', import.meta.url), 'utf8');
  assert.ok(!/cookie|consent/i.test(src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')));
});

test('the flow is tied to nothing when there is no inquiry: no personal data about the flow reaches the panel', async () => {
  const f = await createFlow(pool, { propertyId: (await q('SELECT id FROM marketing.properties WHERE slug = $1', [SLUG]))[0].id, attribution: { utm_source: 'meta', captured_at: clock.toISOString() }, now: clock });
  assert.ok(f.token);
  assert.equal(await createFlow(pool, { propertyId: (await q('SELECT id FROM marketing.properties LIMIT 1'))[0].id, attribution: { entry_url: '/x' }, now: clock }), null);
});

// ── Origen manual ────────────────────────────────────────────────────────────
test('manual origin: needs a reason and valid values; keeps the captured data; keeps a history; audits without the reason text', async () => {
  tick(20 * MIN);
  const email = 'manual.origen@example.com';
  await submit(email, { attribution: DIRECT });
  const row = await inquiry(email);
  const path = `/consultas/${row.id}/origen`;
  assert.equal((await adminPut(path, { origin: { kind: 'campaign', source: 'fotocasa' } })).status, 400, 'reason required');
  assert.equal((await adminPut(path, { origin: { kind: 'campaign', source: 'fotocasa' }, reason: 'abc' })).status, 400, 'reason too short');
  assert.equal((await adminPut(path, { origin: { kind: 'campaign' }, reason: 'falta la fuente' })).status, 400);
  assert.equal((await adminPut(path, { origin: { kind: 'otro', source: 'x' }, reason: 'tipo desconocido' })).status, 400);
  assert.equal((await adminPut(path, { origin: { kind: 'campaign', source: 'ana@example.com' }, reason: 'dato personal' })).status, 400);
  assert.equal((await adminPut(path, { origin: { kind: 'campaign', source: 'fotocasa', campaign: 'https://x.test' }, reason: 'enlace en campaña' })).status, 400);
  assert.equal((await adminPut(`/consultas/00000000-0000-4000-8000-0000000000aa/origen`, { origin: null, reason: 'no existe' })).status, 404);
  assert.equal((await q('SELECT count(*)::int n FROM marketing.inquiry_origin_changes'))[0].n, 0, 'nothing written by the rejected calls');

  const ok = await adminPut(path, { origin: { kind: 'campaign', source: 'Habitaclia', medium: 'portal', campaign: 'mijas_diamante_44', content: 'respuesta_privada' }, reason: 'Lo confirmó por teléfono' });
  assert.equal(ok.status, 200);
  const d = await adminGet(`/consultas/${row.id}`);
  assert.equal(d.origin.manual, true);
  assert.equal(d.origin.kind, 'campaign');
  assert.equal(d.origin.source, 'Habitaclia');
  assert.equal(d.attribution.kind, 'direct', 'the automatic capture is intact');
  assert.equal(d.attribution.entry_url, `/inmuebles/${SLUG}`);
  assert.equal(d.origin_changes.length, 1);
  assert.equal(d.origin_changes[0].previous.kind, 'direct');
  assert.equal(d.origin_changes[0].reason, 'Lo confirmó por teléfono');
  assert.ok(d.origin_changes[0].actor_label);
  const audit = await q(`SELECT detail FROM audit_log WHERE action = 'Origen de interesado modificado'`);
  assert.equal(audit.length, 1);
  assert.ok(!audit[0].detail.includes('teléfono'), 'the reason text is not in the audit');

  // Panel: la lista, los filtros y las estadísticas usan el origen efectivo.
  const list = (await adminGet('/consultas?q=manual.origen')).consultas[0];
  assert.equal(list.origin_manual, true);
  assert.equal(list.source, 'habitaclia');
  assert.equal((await adminGet('/consultas?origen=habitaclia')).consultas.some((r) => r.id === row.id), true);
  assert.equal((await adminGet('/consultas?origen=(directo)')).consultas.some((r) => r.id === row.id), false);

  // Mismo valor otra vez: no hace nada ni ensucia el histórico.
  const same = await adminPut(path, { origin: { kind: 'campaign', source: 'Habitaclia', medium: 'portal', campaign: 'mijas_diamante_44', content: 'respuesta_privada' }, reason: 'repetido' });
  assert.equal((await same.json()).changed, false);
  // Un acceso posterior del comprador no toca el origen manual, ni siquiera con una campaña.
  tick(MIN);
  await submit(email, { attribution: FOTOCASA });
  assert.equal((await effective(row.id)).source, 'Habitaclia');

  // Referido y directo/desconocido a mano.
  await adminPut(path, { origin: { kind: 'referral', source: 'www.idealista.com' }, reason: 'Vino de un anuncio' });
  assert.deepEqual([(await effective(row.id)).kind, (await effective(row.id)).source], ['referral', 'idealista.com']);
  await adminPut(path, { origin: { kind: 'unknown' }, reason: 'No se sabe' });
  assert.equal((await effective(row.id)).kind, 'unknown');

  // Volver al automático.
  const back = await adminPut(path, { origin: null, reason: 'Era un error' });
  assert.equal(back.status, 200);
  const e = await effective(row.id);
  assert.equal(e.manual, false);
  assert.equal(e.source, 'fotocasa', 'the first valid attribution captured later is what the automatic origin shows');
  const hist = (await adminGet(`/consultas/${row.id}`)).origin_changes;
  assert.equal(hist.length, 4);
  assert.equal(hist[0].next, null);
});

test('manual origin: the history is append-only, admin-only and the origin never touches bookings', async () => {
  await assert.rejects(() => db.query(`UPDATE marketing.inquiry_origin_changes SET reason = 'cambiado' WHERE id = (SELECT min(id) FROM marketing.inquiry_origin_changes)`), /append|solo|update/i);
  const [row] = await q('SELECT id FROM marketing.property_inquiries LIMIT 1');
  const r = await fetch(`${base}/api/inmuebles/admin/consultas/${row.id}/origen`, { method: 'PUT', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify({ origin: null, reason: 'sin sesión' }) });
  assert.equal(r.status, 401);
  assert.equal((await q('SELECT count(*)::int n FROM marketing.appointments'))[0].n, 0);
});

test('manual origin validation is the same as for browser values', () => {
  assert.deepEqual(cleanOrigin({ kind: 'direct', source: 'x' }).value, { kind: 'direct', source: null, medium: null, campaign: null, content: null, term: null });
  assert.equal(cleanOrigin({ kind: 'campaign', source: 'fotocasa', medium: '612345678' }).error, 'medium');
  assert.equal(cleanOrigin({ kind: 'referral', source: 'www.idealista.com', campaign: 'x' }).value.campaign, null);
  assert.equal(cleanOrigin(null).error, 'kind');
  assert.equal(cleanOrigin([]).error, 'kind');
});
