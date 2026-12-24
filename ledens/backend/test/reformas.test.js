// CRM de captación de reformas sobre PGlite con las migraciones reales 070 (y 020 para los presupuestos):
// alta pública en PostgreSQL, duplicados, respaldo e importación de leads.jsonl, cualificación, atribución,
// aviso interno, autorización, gestión del lead, vínculo con presupuestos e indicadores.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createContactRouter } from '../src/routes/contact.js';
import { createReformasRouter } from '../src/routes/reformas.js';
import { originOf, qualify } from '../src/marketing/reformas/lead.js';
import { importLeads, leadsFile } from '../src/marketing/reformas/importar.js';
import { AlertService } from '../src/notifications/service.js';
import { backlog, reconcileAlerts, runMaintenance } from '../src/marketing/reformas/mantenimiento.js';

const NOW = new Date('2026-12-23T10:00:00Z');
const ORIGIN = 'https://ledens.test';
const admin = { id: '00000000-0000-4000-8000-000000000001', name: 'Admin Test', role: 'admin' };
const jefe = { id: '00000000-0000-4000-8000-000000000002', name: 'Jefe Test', role: 'jefe' };
const client = { id: '00000000-0000-4000-8000-000000000003', name: 'Cliente Test', role: 'client' };
let db, pool, server, base, dataDir, env, broken = false, failAlerts = false;
let clock = NOW;
const q = async (sql, params) => (await db.query(sql, params)).rows;

const authenticate = (req, res, next) => {
  if (req.get('x-test-admin') === '1') { req.user = admin; return next(); }
  return req.get('x-test-role') ? res.status(403).json({ error: 'No tienes permiso para esto' }) : res.status(401).json({ error: 'No autenticado' });
};
const send = (body) => fetch(`${base}/api/contact`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const get = async (p) => {
  const r = await fetch(`${base}/api/reformas${p}`, { headers: { 'x-test-admin': '1' } });
  assert.equal(r.status, 200, `${p} → ${r.status}`);
  return r.json();
};
const patch = (id, body, headers = {}) => fetch(`${base}/api/reformas/leads/${id}`, {
  method: 'PATCH', headers: { 'content-type': 'application/json', 'x-test-admin': '1', origin: ORIGIN, ...headers }, body: JSON.stringify(body),
});
const form = (over = {}) => ({
  name: 'Ana Pérez', phone: '600 111 222', email: 'ana@example.com', propertyType: 'piso', municipality: 'Málaga', area: '90',
  budget: '20k_35k', startDate: '2027-03-01', message: 'Cocina y baño', lang: 'es', submissionId: crypto.randomUUID(), ...over,
});
const leadBy = async (name) => (await q('SELECT * FROM marketing.reform_leads WHERE full_name = $1', [name]))[0];

before(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  db = new PGlite();
  const query = (sql, params) => {
    if (broken) return Promise.reject(Object.assign(new Error('boom'), { code: 'ECONNREFUSED' }));
    if (failAlerts && /INSERT INTO ledens\.transaction_alerts/.test(sql)) return db.query('SELECT * FROM no_such_table');
    return db.query(sql, params);
  };
  pool = { query, connect: async () => ({ query, release() {} }) };
  await db.exec(`
    CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE, name text, role text DEFAULT 'client');
    CREATE TABLE audit_log(id bigint GENERATED ALWAYS AS IDENTITY, actor_id uuid, actor_label text, action text, target_id uuid, target_label text, detail text);
    CREATE SCHEMA marketing;
    CREATE SCHEMA ledens;
    CREATE TABLE ledens.transaction_alerts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event_key text NOT NULL UNIQUE, event_type text NOT NULL, status text NOT NULL,
      reason text, document_id uuid, payload jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(), delivered_at timestamptz, lease_token uuid,
      lease_until timestamptz, attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz NOT NULL DEFAULT now(), last_error text);`);
  for (const f of ['020_presupuestos_cliente.sql', '070_marketing_reformas.sql', '071_marketing_reformas_envios.sql']) {
    await db.exec(await fs.readFile(new URL(`../src/db/migrations/${f}`, import.meta.url), 'utf8'));
  }
  for (const u of [admin, jefe, client]) await q('INSERT INTO users(id, email, name, role) VALUES($1,$2,$3,$4)', [u.id, `${u.role}@ledens.test`, u.name, u.role]);
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'reformas-'));
  env = { DATA_DIR: dataDir, PUBLIC_APP_URL: ORIGIN };
  const app = express();
  app.use(express.json({ limit: '64kb' }));
  app.use('/api/contact', createContactRouter({ pool, env, now: () => clock, limiter: (_q, _r, n) => n() }));
  app.use('/api/reformas', createReformasRouter({ pool, now: () => clock, authenticate, origin: ORIGIN, limiter: (_q, _r, n) => n() }));
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server?.close(); await db?.close(); });

test('the qualification follows the budget table', () => {
  for (const [budget, expected] of [['menos_10k', 'por_debajo'], ['10k_20k', 'por_debajo'], ['20k_35k', 'en_rango'], ['35k_50k', 'en_rango'],
    ['mas_50k', 'por_encima'], ['no_se', 'sin_definir'], [null, 'sin_definir'], ['toString', 'sin_definir']]) assert.equal(qualify(budget), expected, String(budget));
});

test('the channel is campaign, organic, referral, direct or unknown — never invented', () => {
  const of = (a) => originOf(a);
  assert.deepEqual(of({ utm_source: 'Meta', utm_medium: 'cpc', referrer: 'www.google.com' }), { kind: 'campaign', source: 'meta' });
  assert.deepEqual(of({ utm_source: 'google', utm_medium: 'organic' }), { kind: 'organic', source: 'google' });
  assert.deepEqual(of({ referrer: 'www.google.es', entry_url: '/' }), { kind: 'organic', source: 'google.es' });
  assert.deepEqual(of({ referrer: 'bing.com/search', entry_url: '/' }), { kind: 'organic', source: 'bing.com' });
  assert.deepEqual(of({ referrer: 'mail.google.com', entry_url: '/' }), { kind: 'referral', source: 'mail.google.com' });
  assert.deepEqual(of({ referrer: 'google.evil.example', entry_url: '/' }), { kind: 'referral', source: 'google.evil.example' });
  assert.deepEqual(of({ entry_url: '/' }), { kind: 'direct', source: null });
  assert.deepEqual(of({}), { kind: 'unknown', source: null });
});

test('a valid request is stored in PostgreSQL with qualification, sanitised attribution and an alert', async () => {
  const res = await send(form({
    name: 'Carla Campaña', budget: '35k_50k',
    attribution: { utm_source: 'meta', utm_medium: 'cpc', utm_campaign: 'reformas_malaga', utm_content: 'ana@example.com', entryUrl: '/?utm_source=meta&email=x@y.com', referrer: 'https://l.facebook.com/l.php?u=secret', capturedAt: NOW.toISOString() },
  }));
  assert.equal(res.status, 201);
  assert.deepEqual(await res.json(), { ok: true }); // nada interno sale al visitante
  const l = await leadBy('Carla Campaña');
  assert.equal(l.status, 'nuevo');
  assert.equal(l.qualification, 'en_rango');
  assert.equal(l.budget_band, '35k_50k');
  assert.equal(l.language, 'es');
  assert.deepEqual([l.origin_kind, l.origin_source, l.utm_campaign, l.utm_content], ['campaign', 'meta', 'reformas_malaga', null]);
  assert.deepEqual([l.entry_url, l.referrer], ['/?utm_source=meta', 'l.facebook.com/l.php']);
  const [alert] = await q(`SELECT event_type, payload FROM ledens.transaction_alerts WHERE event_key = $1`, [`reform_lead:${l.id}`]);
  assert.deepEqual([alert.event_type, alert.payload], ['reform_lead', { lead_id: l.id }]);
});

test('the alert email carries the request, its qualification and the link to the lead', async () => {
  const lead = await leadBy('Carla Campaña');
  const service = new AlertService({ query: (sql, p) => db.query(sql.replace(/FOR UPDATE SKIP LOCKED/, ''), p) });
  process.env.PUBLIC_APP_URL = ORIGIN;
  const { messages } = await service.claim();
  delete process.env.PUBLIC_APP_URL;
  const mail = messages.find((m) => m.html.includes(lead.id));
  assert.ok(mail);
  assert.equal(mail.to, undefined); // destinatarios fijos de la Logic App
  assert.match(mail.subject, /PRIORITARIO · Nueva solicitud · Carla/);
  assert.match(mail.html, new RegExp(`${ORIGIN}/plataforma\\?lead=${lead.id}`));
  for (const value of ['Carla', '600 111 222', 'ana@example.com', 'Cocina', 'Málaga', 'En rango objetivo']) assert.ok(mail.html.includes(value), value);
});

test('retries and double submits do not duplicate; a new form with other content is a new request', async () => {
  const body = form({ name: 'Rita Reintento' });
  const all = await Promise.all([send(body), send(body), send(body)]);
  assert.deepEqual(all.map((r) => r.status), [201, 201, 201]);
  assert.equal((await send({ ...body, submissionId: undefined })).status, 201); // web en caché, sin identificador
  const count = async () => (await q(`SELECT count(*)::int n FROM marketing.reform_leads WHERE full_name = 'Rita Reintento'`))[0].n;
  assert.equal(await count(), 1);
  clock = new Date(NOW.getTime() + 3600_000);
  assert.equal((await send(body)).status, 201); // el mismo envío, reintentado una hora después
  assert.equal(await count(), 1);
  // Con otro contenido, el mismo identificador sigue siendo el mismo envío; uno nuevo, otra solicitud.
  assert.equal((await send({ ...body, message: 'Y el salón' })).status, 201);
  assert.equal(await count(), 1);
  assert.equal((await send({ ...body, message: 'Y el salón', submissionId: crypto.randomUUID() })).status, 201);
  assert.equal(await count(), 2);
  clock = NOW;
});

test('a public request never touches another contact or account, even with the same email and phone', async () => {
  await send(form({ name: 'Primera Persona', email: 'compartido@example.com', phone: '611 000 000' }));
  await send(form({ name: 'Otra Persona', email: 'compartido@example.com', phone: '611 000 000' }));
  assert.equal((await leadBy('Primera Persona')).phone, '611 000 000');
  assert.ok(await leadBy('Otra Persona'));
  const columns = (await q(`SELECT column_name FROM information_schema.columns WHERE table_schema='marketing' AND table_name='reform_leads'`)).map((c) => c.column_name);
  assert.ok(!columns.includes('user_id') && !columns.includes('contact_id'));
});

test('invalid fields and the honeypot store nothing', async () => {
  const before_ = (await q('SELECT count(*)::int n FROM marketing.reform_leads'))[0].n;
  for (const bad of [{ name: '' }, { phone: 'abc' }, { email: 'no' }, { budget: 'x' }, { area: 0 }, { startDate: '2027-02-31' }, { message: 'x'.repeat(2001) }]) {
    assert.equal((await send(form(bad))).status, 400, JSON.stringify(bad));
  }
  assert.equal((await send(form({ name: 'Bot Spam', website: 'http://spam' }))).status, 201);
  assert.equal((await q('SELECT count(*)::int n FROM marketing.reform_leads'))[0].n, before_);
});

test('a broken alert queue never loses the lead', async () => {
  failAlerts = true;
  assert.equal((await send(form({ name: 'Sin Cola' }))).status, 201);
  failAlerts = false;
  assert.ok(await leadBy('Sin Cola'));
});

test('if the database fails the lead is kept in leads.jsonl and imported afterwards, once', async () => {
  broken = true;
  assert.equal((await send(form({ name: 'Bruno Respaldo', attribution: { entryUrl: '/', referrer: 'https://www.google.com/' } }))).status, 201);
  broken = false;
  assert.equal(await leadBy('Bruno Respaldo'), undefined);
  // Más dos líneas históricas (una repetida por un reintento) y una ilegible.
  const old = { name: 'Histórico Uno', phone: '622000000', email: null, budget: 'mas_50k', qualification: 'por_encima', ip: '1.2.3.4', ua: 'x', receivedAt: '2026-10-01T09:00:00.000Z' };
  await fs.appendFile(leadsFile(env), `${JSON.stringify(old)}\n${JSON.stringify({ ...old, receivedAt: '2026-10-01T09:00:20.000Z' })}\nesto no es json\n`);
  const original = await fs.readFile(leadsFile(env), 'utf8');

  assert.deepEqual(await importLeads(pool, { file: leadsFile(env), now: NOW, dryRun: true }), { lineas: 4, importadas: 3, duplicadas: 0, ya_importadas: 0, no_validas: 1, errores: 0 });
  assert.equal(await leadBy('Histórico Uno'), undefined);
  assert.deepEqual(await importLeads(pool, { file: leadsFile(env), now: NOW }), { lineas: 4, importadas: 2, duplicadas: 1, ya_importadas: 0, no_validas: 1, errores: 0 });
  assert.deepEqual(await importLeads(pool, { file: leadsFile(env), now: NOW }), { lineas: 4, importadas: 0, duplicadas: 0, ya_importadas: 3, no_validas: 1, errores: 0 });
  assert.equal(await fs.readFile(leadsFile(env), 'utf8'), original); // el archivo no se toca

  const fallback = await leadBy('Bruno Respaldo');
  assert.deepEqual([fallback.intake, fallback.origin_kind], ['respaldo', 'organic']);
  const historic = await leadBy('Histórico Uno');
  assert.deepEqual([historic.intake, historic.origin_kind, historic.qualification], ['historico', 'unknown', 'por_encima']);
  assert.equal(new Date(historic.captured_at).toISOString(), old.receivedAt);
  const alerts = async (id) => (await q('SELECT count(*)::int n FROM ledens.transaction_alerts WHERE event_key = $1', [`reform_lead:${id}`]))[0].n;
  assert.deepEqual([await alerts(fallback.id), await alerts(historic.id)], [1, 0]);

  // Un lead borrado (derecho de supresión) no vuelve a importarse.
  await q('DELETE FROM marketing.reform_leads WHERE id = $1', [historic.id]);
  await importLeads(pool, { file: leadsFile(env), now: NOW });
  assert.equal(await leadBy('Histórico Uno'), undefined);
});

test('only administrators reach the API, and writes need our own origin', async () => {
  const lead = await leadBy('Carla Campaña');
  for (const p of ['/leads', `/leads/${lead.id}`, '/resumen', '/opciones', '/presupuestos']) {
    assert.equal((await fetch(`${base}/api/reformas${p}`)).status, 401, p);
    assert.equal((await fetch(`${base}/api/reformas${p}`, { headers: { 'x-test-role': 'jefe' } })).status, 403, p);
  }
  assert.equal((await fetch(`${base}/api/reformas/leads/${lead.id}`, { method: 'PATCH' })).status, 401);
  assert.equal((await patch(lead.id, { status: 'contactado' }, { origin: 'https://evil.test' })).status, 403);
  assert.equal((await leadBy('Carla Campaña')).status, 'nuevo');
  const r = await fetch(`${base}/api/reformas/leads`, { headers: { 'x-test-admin': '1' } });
  assert.match(r.headers.get('cache-control'), /no-store/);
});

test('the administrator lists, searches and filters, with the target range first', async () => {
  clock = new Date(NOW.getTime() + 7200_000); // el más reciente de todos, pero fuera del rango
  await send(form({ name: 'Zoe Baja', budget: 'menos_10k', municipality: 'Estepona', phone: '633 000 000', email: 'zoe@example.com' }));
  clock = NOW;
  const list = await get('/leads');
  assert.equal(list.leads.at(-1).full_name, 'Zoe Baja');
  assert.ok(list.leads.slice(0, -1).every((l) => l.qualification === 'en_rango'));
  assert.equal((await get('/leads?orden=captacion')).leads[0].full_name, 'Zoe Baja');
  assert.equal(list.total, list.leads.length);
  const names = async (qs) => (await get(`/leads?${qs}`)).leads.map((l) => l.full_name);
  assert.deepEqual(await names('q=campana'), ['Carla Campaña']); // sin tildes
  assert.deepEqual(await names('q=611000000'), await names('q=611%20000%20000'));
  assert.equal((await names('q=compartido%40example.com')).length, 2);
  assert.deepEqual(await names('origen=organic'), ['Bruno Respaldo']);
  assert.deepEqual(await names('origen=campaign&fuente=meta&presupuesto=35k_50k&municipio=malaga'), ['Carla Campaña']);
  assert.deepEqual(await names('desde=2026-10-01&hasta=2026-10-02'), []);
  assert.equal((await get('/leads?tam=2&pagina=2')).leads.length, 2);
  for (const bad of ['estado=x', 'orden=x', 'desde=2026-13-01', 'responsable=x', 'q=a&q=b']) {
    assert.equal((await fetch(`${base}/api/reformas/leads?${bad}`, { headers: { 'x-test-admin': '1' } })).status, 400, bad);
  }
});

test('status, owner, follow-up and notes are saved, kept in the history and audited', async () => {
  const lead = await leadBy('Carla Campaña');
  const before_ = await get(`/leads/${lead.id}`);
  const res = await patch(lead.id, { status: 'visita_programada', ownerId: admin.id, nextFollowUp: '2026-12-20', note: 'Llamar por la tarde.\nTiene perro.', updatedAt: before_.updated_at });
  assert.equal(res.status, 200);
  const d = await get(`/leads/${lead.id}`);
  assert.deepEqual([d.status, d.owner_name, d.next_follow_up], ['visita_programada', 'Admin Test', '2026-12-20']);
  assert.deepEqual(d.events.map((e) => e.kind).sort(), ['created', 'follow_up', 'note', 'owner', 'status']);
  assert.equal(d.events.find((e) => e.kind === 'note').note, 'Llamar por la tarde.\nTiene perro.');
  const audit = await q(`SELECT action, detail FROM audit_log WHERE target_label = $1`, [`Lead de reforma ${lead.id}`]);
  assert.equal(audit.length, 4);
  assert.ok(!JSON.stringify(audit).includes('perro'));
  assert.equal((await get('/leads?seguimiento=vencido')).leads[0].follow_up_overdue, true);
  await assert.rejects(db.query('UPDATE marketing.reform_lead_events SET note = $1', ['x']), /solo de añadir/);

  clock = new Date(NOW.getTime() + 60_000);
  assert.equal((await patch(lead.id, { status: 'ganado', updatedAt: before_.updated_at })).status, 409); // versión vieja
  clock = NOW;
  for (const bad of [{}, { status: 'x' }, { ownerId: jefe.id }, { ownerId: client.id }, { nextFollowUp: 'mañana' }, { note: '  ' }, { presupuestoId: crypto.randomUUID() }]) {
    assert.equal((await patch(lead.id, bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await patch(crypto.randomUUID(), { status: 'ganado' })).status, 404);
});

test('a lead is linked to one existing presupuesto, and the indicators come from the data', async () => {
  const [p] = await q(`INSERT INTO presupuestos (title, client_id) VALUES ('Reforma Carla', $1) RETURNING id, ref`, [client.id]);
  await q(`INSERT INTO presupuesto_versiones (presupuesto_id, number, status) VALUES ($1, 1, 'sent')`, [p.id]);
  const [child] = await q(`INSERT INTO presupuestos (title, client_id, parent_id) VALUES ('Ampliación', $1, $2) RETURNING id`, [client.id, p.id]);
  const lead = await leadBy('Carla Campaña');
  const other = await leadBy('Sin Cola');
  assert.equal((await get('/presupuestos?q=carla')).presupuestos[0].ref, p.ref);
  assert.equal((await patch(lead.id, { presupuestoId: child.id })).status, 400);
  assert.equal((await patch(lead.id, { presupuestoId: p.id })).status, 200);
  assert.equal((await patch(other.id, { presupuestoId: p.id })).status, 409);
  assert.deepEqual((await get('/presupuestos?q=carla')).presupuestos, []);
  assert.equal((await get(`/leads/${lead.id}`)).presupuesto.state, 'sent');

  assert.equal((await patch(lead.id, { status: 'ganado' })).status, 200);
  assert.equal((await patch(other.id, { status: 'descartado' })).status, 200);
  const s = await get('/resumen');
  const [{ n }] = await q('SELECT count(*)::int n FROM marketing.reform_leads');
  assert.equal(s.leads, n);
  assert.deepEqual([s.visits, s.quotes, s.won], [1, 1, 1]); // la visita cuenta aunque ya esté ganado
  assert.equal(s.valid, n - 1);
  assert.equal(s.conversion_pct, Math.round((1 / (n - 1)) * 1000) / 10);
  assert.equal(s.by_channel.reduce((a, c) => a + c.leads, 0), n);
  assert.equal(s.by_municipality.reduce((a, c) => a + c.leads, 0), n);
  const empty = await get('/resumen?desde=2020-01-01&hasta=2020-01-31');
  assert.deepEqual([empty.leads, empty.won, empty.conversion_pct], [0, 0, null]);
  assert.deepEqual((await get('/opciones')).owners.map((o) => o.name), ['Admin Test']);
});

const leadsNamed = async (name) => q('SELECT * FROM marketing.reform_leads WHERE full_name = $1 ORDER BY created_at', [name]);
const alertsOf = async (id) => q('SELECT * FROM ledens.transaction_alerts WHERE event_key = $1', [`reform_lead:${id}`]);

test('one submission identifier is one lead, whatever changes in the content or however late it comes back', async () => {
  const submissionId = crypto.randomUUID();
  assert.equal((await send(form({ name: 'Mismo Envio', submissionId }))).status, 201);
  clock = new Date(NOW.getTime() + 60 * 60_000);
  assert.equal((await send(form({ name: 'Mismo Envio', phone: '699 000 000', message: 'Otra cosa', submissionId }))).status, 201);
  clock = NOW;
  const rows = await leadsNamed('Mismo Envio');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].phone, '600 111 222', 'the stored lead is never modified');
});

test('a submission discarded as repeated content is remembered too, and a deleted lead does not come back', async () => {
  const first = crypto.randomUUID(); const second = crypto.randomUUID();
  await send(form({ name: 'Contenido Repetido', submissionId: first }));
  await send(form({ name: 'Contenido Repetido', submissionId: second }));
  await send(form({ name: 'Contenido Repetido', submissionId: second, message: 'Cambiado' }));
  assert.equal((await leadsNamed('Contenido Repetido')).length, 1);
  await q("DELETE FROM marketing.reform_leads WHERE full_name = 'Contenido Repetido'");
  assert.equal((await send(form({ name: 'Contenido Repetido', submissionId: second }))).status, 201);
  assert.equal((await leadsNamed('Contenido Repetido')).length, 0);
});

test('a lead saved while the queue failed gets its alert back, once', async () => {
  await reconcileAlerts(pool); // lo que dejaron las pruebas anteriores
  failAlerts = true;
  await send(form({ name: 'Cola Rota' }));
  failAlerts = false;
  const [lead] = await leadsNamed('Cola Rota');
  assert.equal((await alertsOf(lead.id)).length, 0);
  assert.equal((await backlog(pool, { file: leadsFile(env) })).leadsSinAviso, 1);
  assert.equal(await reconcileAlerts(pool), 1);
  assert.equal(await reconcileAlerts(pool), 0);
  assert.equal((await alertsOf(lead.id)).length, 1);
});

test('historic imports are never alerted by the reconciliation', async () => {
  await fs.appendFile(leadsFile(env), `${JSON.stringify({ name: 'Muy Antiguo', phone: '611000111', receivedAt: '2026-01-01T00:00:00Z' })}\n`);
  await runMaintenance(pool, { file: leadsFile(env) });
  const [lead] = await leadsNamed('Muy Antiguo');
  assert.equal(lead.intake, 'historico');
  assert.equal((await alertsOf(lead.id)).length, 0);
});

test('with the database down the request is kept, and one maintenance pass recovers it with its alert', async () => {
  const submissionId = crypto.randomUUID();
  broken = true;
  assert.equal((await send(form({ name: 'Base Caida', submissionId }))).status, 201);
  assert.equal((await send(form({ name: 'Base Caida', submissionId, message: 'Reintento distinto' }))).status, 201);
  const down = await runMaintenance(pool, { file: leadsFile(env) });
  assert.deepEqual([down.importacion, down.reconciliacion], ['error', 'error']);
  broken = false;
  await runMaintenance(pool, { file: leadsFile(env) });
  const rows = await leadsNamed('Base Caida');
  assert.equal(rows.length, 1);
  assert.equal((await alertsOf(rows[0].id)).length, 1);
});

test('an alert that cannot be built is released for a retry and does not hold back the others', async () => {
  await q('UPDATE ledens.transaction_alerts SET delivered_at = now() WHERE delivered_at IS NULL');
  await q(`INSERT INTO ledens.transaction_alerts (event_key, event_type, status, payload, created_at) VALUES
    ('reform_lead:roto', 'reform_lead', 'reform_lead', '{"lead_id":"no-es-un-uuid"}', now() - interval '2 hours')`);
  await send(form({ name: 'Detras Del Roto' }));
  const { messages } = await new AlertService(pool).claim();
  assert.equal(messages.length, 1);
  assert.match(messages[0].subject, /Detras Del Roto/);
  const [broke] = await q("SELECT * FROM ledens.transaction_alerts WHERE event_key = 'reform_lead:roto'");
  assert.deepEqual([broke.delivered_at, broke.lease_token, broke.last_error], [null, null, 'message_build_failed']);
  assert.equal((await backlog(pool, { file: leadsFile(env) })).avisosAtascados, 1);
  assert.equal((await get('/estado')).avisosAtascados, 1);
  assert.equal((await fetch(`${base}/api/reformas/estado`)).status, 401);
});
