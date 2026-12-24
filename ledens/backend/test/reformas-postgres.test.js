// Concurrencia del CRM de reformas sobre PostgreSQL real (bloqueos, ON CONFLICT y SKIP LOCKED no se pueden
// probar en PGlite, que tiene una sola conexión). Solo con REFORMAS_TEST_DATABASE_URL: borra y recrea sus
// esquemas en esa base, que debe ser desechable.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import pg from 'pg';
import { parseLead } from '../src/marketing/reformas/lead.js';
import { insertLead, withTransaction } from '../src/marketing/reformas/store.js';
import { reconcileAlerts } from '../src/marketing/reformas/mantenimiento.js';
import { AlertService } from '../src/notifications/service.js';

const url = process.env.REFORMAS_TEST_DATABASE_URL;
const skip = !url && 'REFORMAS_TEST_DATABASE_URL not set';
let pool;
const sql = (f) => fs.readFile(new URL(`../src/db/migrations/${f}`, import.meta.url), 'utf8');
const count = async (table) => (await pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
const save = (over) => {
  const lead = parseLead({ name: 'Ana Pérez', phone: '600 111 222', ...over });
  const at = new Date();
  return withTransaction(pool, (db) => insertLead(db, lead, { captured_at: at, kind: 'unknown', source: null }, { now: at }));
};

before(async () => {
  if (skip) return;
  pool = new pg.Pool({ connectionString: url, max: 12 });
  await pool.query(`DROP SCHEMA IF EXISTS public, marketing, ledens CASCADE; CREATE SCHEMA public; CREATE SCHEMA marketing; CREATE SCHEMA ledens;
    CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text, name text, role text);
    CREATE TABLE audit_log(id bigint GENERATED ALWAYS AS IDENTITY, actor_id uuid, actor_label text, action text, target_id uuid, target_label text, detail text);`);
  for (const f of ['011_transaction_alerts.sql']) {
    // Solo la tabla y su índice: el resto del fichero son disparadores de las tablas contables.
    await pool.query((await sql(f)).split('CREATE FUNCTION')[0]);
  }
  for (const f of ['020_presupuestos_cliente.sql', '070_marketing_reformas.sql', '071_marketing_reformas_envios.sql']) await pool.query(await sql(f));
});
after(async () => { await pool?.end(); });
const reset = () => pool.query('TRUNCATE marketing.reform_leads, marketing.reform_lead_submissions, ledens.transaction_alerts CASCADE');

test('20 simultaneous requests with one submission identifier and different content make one lead', { skip }, async () => {
  await reset();
  const submissionId = crypto.randomUUID();
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => save({ submissionId, message: `versión ${i}` })));
  assert.equal(results.filter((r) => !r.duplicate).length, 1);
  assert.equal(new Set(results.map((r) => r.id)).size, 1);
  assert.deepEqual([await count('marketing.reform_leads'), await count('ledens.transaction_alerts')], [1, 1]);
});

test('20 simultaneous identical contents with different identifiers make one lead, and nothing deadlocks', { skip }, async () => {
  await reset();
  const ids = Array.from({ length: 20 }, () => crypto.randomUUID());
  await Promise.all(ids.map((submissionId) => save({ submissionId })));
  assert.equal(await count('marketing.reform_leads'), 1);
  // Identificadores y contenidos cruzados a la vez.
  await Promise.all(Array.from({ length: 40 }, (_, i) => save({ submissionId: ids[i % 5], message: `m${i % 3}` })));
  assert.equal(await count('marketing.reform_leads'), 1);
});

test('concurrent reconciliations and senders neither duplicate an alert nor hand it out twice', { skip }, async () => {
  await reset();
  for (let i = 0; i < 25; i += 1) await save({ name: `Persona ${i}` });
  await pool.query('DELETE FROM ledens.transaction_alerts');
  const queued = await Promise.all(Array.from({ length: 6 }, () => reconcileAlerts(pool)));
  assert.equal(queued.reduce((a, b) => a + b, 0), 25);
  const claims = await Promise.all(Array.from({ length: 6 }, () => new AlertService(pool).claim()));
  const handed = claims.flatMap((c) => c.messages.map((m) => m.id));
  assert.equal(new Set(handed).size, handed.length);
  assert.equal(handed.length, 25);
});

test('migration 071 accepts leads that already share a submission identifier', { skip }, async () => {
  await reset();
  await pool.query('DROP TABLE marketing.reform_lead_submissions; DROP INDEX marketing.reform_leads_submission_idx');
  const id = crypto.randomUUID();
  await pool.query(`INSERT INTO marketing.reform_leads (full_name, phone, qualification, captured_at, fingerprint, submission_id)
    VALUES ('A', '600000001', 'sin_definir', now(), 'a', $1), ('B', '600000002', 'sin_definir', now(), 'b', $1)`, [id]);
  await pool.query(await sql('071_marketing_reformas_envios.sql'));
  assert.equal(await count('marketing.reform_lead_submissions'), 1);
  assert.equal(await count('marketing.reform_leads'), 2);
});
