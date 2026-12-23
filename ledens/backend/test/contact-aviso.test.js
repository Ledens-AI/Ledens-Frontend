// Cada solicitud del formulario deja un aviso en la cola de correo del equipo.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';

process.env.DATA_DIR = await fs.mkdtemp(path.join(os.tmpdir(), 'leads-aviso-'));
const { createContactRouter } = await import('../src/routes/contact.js');
const { AlertService } = await import('../src/notifications/service.js');

let db;
let pool;
let server;

before(async () => {
  db = new PGlite();
  pool = { query: (...a) => db.query(...a), connect: async () => ({ query: (...a) => db.query(...a), release() {} }) };
  await db.exec(await fs.readFile(new URL('./finance-fixture.sql', import.meta.url), 'utf8'));
  for (const name of ['004_invoice_ingestion.sql', '005_bank_bridge.sql', '006_project_finance.sql', '011_transaction_alerts.sql', '020_presupuestos_cliente.sql', '060_marketing_inmuebles.sql', '070_marketing_reformas.sql']) {
    await db.exec(await fs.readFile(new URL('../src/db/migrations/' + name, import.meta.url), 'utf8'));
  }
  const app = express();
  app.use(express.json());
  app.use('/api/contact', createContactRouter({ pool, limiter: (_req, _res, next) => next() }));
  server = app.listen(0);
});
after(async () => { server.close(); await db.close(); });

const post = (body) => fetch(`http://127.0.0.1:${server.address().port}/api/contact`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
// El aviso no retrasa la respuesta: se espera a que aparezca.
async function claimed() {
  for (let i = 0; i < 50; i++) {
    const { messages } = await new AlertService(pool).claim();
    if (messages.length) return messages;
    await new Promise((r) => setTimeout(r, 20));
  }
  return [];
}

test('a new request emails the team its details', async () => {
  const res = await post({ name: 'Ana <b>\r\nx', phone: '600000000', propertyType: 'chalet', municipality: 'Marbella', area: 140, budget: '35k_50k', message: 'Cocina y baño' });
  assert.equal(res.status, 201);
  const [mail, ...rest] = await claimed();
  assert.equal(rest.length, 0);
  assert.equal(mail.to, undefined); // destinatarios fijos de la Logic App
  assert.ok(!mail.subject.includes('\n') && mail.subject.includes('Marbella') && mail.subject.includes('35.000 – 50.000 €'));
  assert.ok(mail.html.includes('600000000') && mail.html.includes('En rango') && mail.html.includes('Cocina y baño'));
  assert.ok(mail.html.includes('Ana &lt;b&gt;') && !mail.html.includes('<b>'));
  const { rows } = await db.query("SELECT payload FROM ledens.transaction_alerts WHERE event_type='reform_lead'");
  assert.deepEqual(Object.keys(rows[0].payload), ['lead_id']); // sin datos personales en la base
});

test('a failing queue never loses the request', async () => {
  await db.exec('ALTER TABLE ledens.transaction_alerts RENAME TO alerts_off');
  try {
    assert.equal((await post({ name: 'Luis', phone: '611111111' })).status, 201);
  } finally {
    await db.exec('ALTER TABLE ledens.alerts_off RENAME TO transaction_alerts');
  }
  assert.equal((await db.query("SELECT 1 FROM marketing.reform_leads WHERE phone='611111111'")).rows.length, 1);
});

test('an alert queued before the CRM is still sent, even if its request cannot be read', async () => {
  await db.query(`INSERT INTO ledens.transaction_alerts (event_key, event_type, status, payload)
    VALUES ('contact_lead:no-existe', 'contact_lead', 'contact_lead', '{"lead_id":"no-existe"}')`);
  const [mail] = await claimed();
  assert.ok(mail.subject.includes('sin detalle'));
});
