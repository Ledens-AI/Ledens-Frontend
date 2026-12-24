// Arranque con la base de datos caída: reintentos, tareas una sola vez y estado en /api/health.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startDatabase } from '../src/db/startup.js';
import { dbHealth, setDbPhase } from '../src/db/status.js';
import { runMigrations } from '../src/db/migrate.js';

const up = { query: async () => ({ rows: [] }) };
const down = { query: async () => { throw new Error('ECONNREFUSED'); } };

test('failed migrations are retried with a growing, capped wait; the jobs start once, when they pass', async () => {
  const waits = []; let next; let calls = 0; let started = 0; let jobAfterFailure = 0;
  const first = await startDatabase({
    migrate: async () => { calls += 1; if (calls <= 3) throw new Error('database unreachable'); },
    onReady: [() => { started += 1; throw new Error('one job fails'); }, () => { jobAfterFailure += 1; }],
    delays: [10, 20], schedule: (fn, ms) => { waits.push(ms); next = fn; },
  });
  assert.equal(first, false);
  assert.equal(await dbHealth({ pool: up, configured: true }), 'error');
  await next(); await next();
  assert.equal(started, 0);
  assert.equal(await next(), true);
  assert.deepEqual([waits, started, jobAfterFailure], [[10, 20, 20], 1, 1]);
  assert.equal(await dbHealth({ pool: up, configured: true }), 'ok');
});

test('health says migrating, error or disabled, and checks that a migrated database still answers', async () => {
  let release;
  const running = startDatabase({ migrate: () => new Promise((r) => { release = r; }) });
  assert.equal(await dbHealth({ pool: up, configured: true }), 'migrating');
  release(); await running;
  assert.equal(await dbHealth({ pool: down, configured: true }), 'error');
  setDbPhase('ready');
  assert.equal(await dbHealth({ pool: up, configured: true }), 'ok');
  assert.equal(await dbHealth({ configured: false }), 'disabled');
  setDbPhase(null);
});

test('the real migration runner recovers when the database comes back', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const fs = await import('node:fs/promises'); const os = await import('node:os'); const path = await import('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'migr-'));
  await fs.writeFile(path.join(dir, '001_t.sql'), 'CREATE TABLE t (id int);');
  const db = new PGlite(); let available = false; let next;
  const query = (sql, params) => (params ? db.query(sql, params) : db.exec(sql).then((r) => r.at(-1)));
  const pool = { connect: async () => { if (!available) throw new Error('ECONNREFUSED'); return { query, release() {} }; } };
  assert.equal(await startDatabase({ migrate: () => runMigrations({ pool, migrationsDir: dir }), schedule: (fn) => { next = fn; } }), false);
  available = true;
  assert.equal(await next(), true);
  assert.equal((await db.query('SELECT name FROM schema_migrations')).rows[0].name, '001_t.sql');
  await db.close(); await fs.rm(dir, { recursive: true, force: true });
  setDbPhase(null);
});
