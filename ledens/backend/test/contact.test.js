// Sin base de datos (o si falla), el formulario guarda el lead de respaldo en DATA_DIR/leads.jsonl.
// El alta en PostgreSQL se prueba en reformas.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

process.env.DATA_DIR = await fs.mkdtemp(path.join(os.tmpdir(), 'leads-'));
const { createContactRouter } = await import('../src/routes/contact.js');
const contact = createContactRouter({ limiter: (_q, _r, n) => n() });

const app = express();
app.use(express.json());
app.use('/api/contact', contact);
const server = app.listen(0);
test.after(() => server.close());

const post = (body) => fetch(`http://127.0.0.1:${server.address().port}/api/contact`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const last = async () => JSON.parse((await fs.readFile(path.join(process.env.DATA_DIR, 'leads.jsonl'), 'utf8')).trim().split('\n').at(-1));
const base = { name: 'Ana', phone: '600000000' };

test('stores the project data and qualifies it internally', async () => {
  const res = await post({ ...base, propertyType: 'chalet', municipality: ' Marbella ', area: '140', budget: '35k_50k', startDate: '2027-03-01' });
  assert.equal(res.status, 201);
  assert.deepEqual(await res.json(), { ok: true }); // la cualificación no sale hacia el visitante
  const lead = await last();
  assert.equal(lead.intake, 'respaldo');
  assert.equal(lead.ip, undefined); // ni IP ni agente de usuario
  assert.deepEqual(
    [lead.propertyType, lead.municipality, lead.areaM2, lead.budget, lead.startDate, lead.qualification],
    ['chalet', 'Marbella', 140, '35k_50k', '2027-03-01', 'en_rango'],
  );
});

test('the qualification follows the budget band', async () => {
  for (const [budget, expected] of [['10k_20k', 'por_debajo'], ['20k_35k', 'en_rango'], ['mas_50k', 'por_encima'], ['no_se', 'sin_definir']]) {
    await post({ ...base, budget });
    assert.equal((await last()).qualification, expected, budget);
  }
});

test('a form without the new fields is still accepted', async () => {
  assert.equal((await post({ ...base, email: '', message: '' })).status, 201);
  assert.equal((await last()).qualification, 'sin_definir');
});

test('rejects values the form cannot send', async () => {
  for (const bad of [{ propertyType: 'castillo' }, { municipality: 'x'.repeat(81) }, { area: -3 }, { area: 'mucho' },
    { budget: 'toString' },
    { area: { toString: null } }, { area: ['140'] }, { budget: { toString: null } }, { startDate: '2027-02-31' }, { startDate: 'pronto' }]) {
    assert.equal((await post({ ...base, ...bad })).status, 400, JSON.stringify(bad));
  }
});
