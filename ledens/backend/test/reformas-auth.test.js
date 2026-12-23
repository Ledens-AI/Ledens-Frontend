// La autorización REAL (sesiones y requireRole) sobre la app completa y PostgreSQL con todas las migraciones:
// anónimo 401, cliente y jefe 403, administrador 200, y el alta pública sin cuenta acaba en la base.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { closePool, getPool, isDbConfigured } from '../src/db/pool.js';
import { runMigrations } from '../src/db/migrate.js';
import { createApp } from '../src/app.js';

const skip = !isDbConfigured() && 'DATABASE_URL not set — start the local db to run these';
let server;
after(async () => { server?.close(); if (!skip) await closePool(); });

test('the CRM API needs an admin session; the public form does not', { skip }, async () => {
  await runMigrations();
  await runMigrations(); // idempotente
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const tag = crypto.randomUUID().slice(0, 8);

  const cookieFor = async (role) => {
    const email = `reformas-${role}-${tag}@example.com`;
    const res = await fetch(`${base}/api/auth/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: `Test ${role}`, email, password: 'a-long-password-123' }),
    });
    assert.equal(res.status, 201);
    await getPool().query('UPDATE users SET role = $2 WHERE email = $1', [email, role]);
    return res.headers.get('set-cookie').split(';')[0];
  };

  const sent = await fetch(`${base}/api/contact`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: `Lead ${tag}`, phone: '600000000', budget: '20k_35k' }),
  });
  assert.equal(sent.status, 201);
  const { rows: [lead] } = await getPool().query('SELECT id FROM marketing.reform_leads WHERE full_name = $1', [`Lead ${tag}`]);
  assert.ok(lead);
  assert.equal((await getPool().query('SELECT 1 FROM ledens.transaction_alerts WHERE event_key = $1', [`reform_lead:${lead.id}`])).rows.length, 1);

  const status = async (path, cookie) => (await fetch(`${base}/api/reformas${path}`, { headers: cookie ? { cookie } : {} })).status;
  const [adminCookie, jefeCookie, clientCookie] = [await cookieFor('admin'), await cookieFor('jefe'), await cookieFor('client')];
  for (const path of ['/leads', `/leads/${lead.id}`, '/resumen', '/opciones', '/presupuestos']) {
    assert.deepEqual([await status(path), await status(path, clientCookie), await status(path, jefeCookie), await status(path, adminCookie)], [401, 403, 403, 200], path);
  }
});
