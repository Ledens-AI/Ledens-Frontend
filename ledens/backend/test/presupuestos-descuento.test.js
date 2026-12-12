import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { PresupuestosService, discountCents } from '../src/presupuestos/service.js';
// Descuento sobre el total de un presupuesto (migration 053): a percentage or a
// fixed amount without VAT, per version; VAT goes on what is left, and an obra
// adds up the discounted base of its presupuesto and its ampliaciones. On PGlite.
let db, pool, admin, jefe, otroJefe, cliente;
const as = (u) => new PresupuestosService(pool, u);
const line = (name, quantity, unitPrice, extra = {}) => ({ name, unit: 'ud', quantity, unitPrice, ...extra });
// 1.000 € of lines that count and a 500 € option.
const body = (extra = {}) => ({ title: 'Cocina', clientId: cliente.id, jefeId: jefe.id, vatRate: '21',
  chapters: [{ name: 'C', items: [line('Muebles', '1', '600'), line('Encimera', '2', '200'), line('Isla', '1', '500', { kind: 'opcion' })] }], ...extra });
const items = (d) => d.version.chapters.flatMap((c) => c.items);
const audits = async (action) => (await db.query('SELECT detail FROM audit_log WHERE action=$1 ORDER BY id', [action])).rows.map((r) => r.detail);

before(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  db = new PGlite();
  pool = { query: (...a) => db.query(...a), connect: async () => ({ query: (...a) => db.query(...a), release() {} }) };
  await db.exec(`CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL, name text, role text NOT NULL,
    email_verified boolean NOT NULL DEFAULT false, access_held boolean NOT NULL DEFAULT false, registered_at timestamptz);
    CREATE TABLE audit_log(id bigint GENERATED ALWAYS AS IDENTITY, actor_id uuid REFERENCES users(id), actor_label text, action text,
      target_id uuid REFERENCES users(id), target_label text, detail text);`);
  for (const m of ['020_presupuestos_cliente.sql', '021_presupuestos_precision.sql', '057_presupuesto_elecciones.sql', '023_invitaciones_cliente.sql', '025_presupuestos_dimpartida.sql',
    '033_presupuestos_proyecto.sql', '048_partidas_eliminadas.sql', '053_presupuestos_descuento.sql']) {
    await db.exec(await fs.readFile(new URL('../src/db/migrations/' + m, import.meta.url), 'utf8'));
  }
  [admin, jefe, otroJefe, cliente] = (await db.query(`INSERT INTO users(email,name,role) VALUES
    ('a@dto.test','Admin','admin'),('j@dto.test','Jefe','jefe'),('j2@dto.test','Otro Jefe','jefe'),('c@dto.test','Cliente','client') RETURNING id,email,name,role`)).rows;
});
after(() => db?.close());

test('discountCents: a percentage of the base or a fixed amount, never more than the base', () => {
  assert.equal(discountCents(100000, 'porcentaje', '10'), 10000);
  assert.equal(discountCents(100000, 'importe', '150.5'), 15050);
  assert.equal(discountCents(10000, 'importe', '150'), 10000, 'capped at the base');
  assert.equal(discountCents(100000, null, null), 0);
});

test('without a discount the figures are those of the lines, as before', async () => {
  const d = await as(jefe).create(body());
  assert.deepEqual([d.version.subtotal, d.version.discount, d.version.base, d.version.vat, d.version.total], ['1000.00', null, '1000.00', '210.00', '1210.00']);
});

test('a percentage: VAT on the discounted base; saved with the version and shown to the client once sent', async () => {
  let d = await as(jefe).create(body({ discount: { type: 'porcentaje', value: '10', concept: 'Descuento comercial' } }));
  assert.equal(d.version.subtotal, '1000.00');
  assert.deepEqual(d.version.discount, { type: 'porcentaje', value: '10', concept: 'Descuento comercial', amount: '100.00' });
  assert.deepEqual([d.version.base, d.version.vat, d.version.total], ['900.00', '189.00', '1089.00']);
  assert.equal(d.version.optionalBase, '500.00', 'options are shown at their price until chosen');
  assert.equal(d.can.discount, true);
  d = await as(jefe).send(d.id);
  const seen = await as(cliente).get(d.id);
  assert.equal(seen.version.total, '1089.00');
  assert.equal(seen.version.discount.concept, 'Descuento comercial');
  assert.equal(seen.can.discount, false, 'the client never changes it');
  assert.equal((await as(cliente).list()).find((x) => x.id === d.id).total, '1089.00');
  // Approving with the option: the percentage applies to it too.
  d = await as(cliente).approve(d.id, { versionId: d.version.id, selected: [items(d).find((i) => i.name === 'Isla').id] });
  assert.deepEqual([d.version.subtotal, d.version.discount.amount, d.version.base, d.version.total], ['1500.00', '150.00', '1350.00', '1633.50']);
});

test('a fixed amount without VAT; it cannot exceed the base, and the editor clears it when it is not sent', async () => {
  await assert.rejects(as(jefe).create(body({ discount: { type: 'importe', value: '1000.01' } })), { status: 400, message: /supera la base imponible/ });
  await assert.rejects(as(jefe).create(body({ discount: { type: 'porcentaje', value: '100' } })), { status: 400, message: /menor que 100/ });
  await assert.rejects(as(jefe).create(body({ discount: { type: 'regalo', value: '5' } })), { status: 400 });
  await assert.rejects(as(jefe).create(body({ discount: { type: 'importe', value: '0' } })), { status: 400 });
  let d = await as(jefe).create(body({ discount: { type: 'importe', value: '250' } }));
  assert.deepEqual([d.version.discount.amount, d.version.base, d.version.vat, d.version.total], ['250.00', '750.00', '157.50', '907.50']);
  d = await as(jefe).saveDraft(d.id, { ...body(), version: 1 });
  assert.equal(d.version.discount, null);
  assert.equal(d.version.total, '1210.00');
});

test('setDiscount: in place on a draft, a new draft version once sent; only the team of the obra', async () => {
  let d = await as(jefe).create(body());
  await assert.rejects(as(otroJefe).setDiscount(d.id, { discount: { type: 'porcentaje', value: '5' } }), { status: 404 });
  await assert.rejects(as(cliente).setDiscount(d.id, { discount: { type: 'porcentaje', value: '5' } }), { status: 404 });
  d = await as(jefe).setDiscount(d.id, { discount: { type: 'porcentaje', value: '5' } });
  assert.equal(d.discountChange, 'borrador');
  assert.deepEqual([d.version.number, d.version.base, d.version.total], [1, '950.00', '1149.50']);
  assert.equal((await as(jefe).setDiscount(d.id, { discount: { type: 'porcentaje', value: '5.00' } })).discountChange, 'sin_cambios');
  d = await as(jefe).send(d.id);
  const r = await as(jefe).setDiscount(d.id, { versionId: d.version.id, discount: { type: 'importe', value: '200', concept: 'Pronto pago' } });
  assert.equal(r.discountChange, 'nueva_version');
  assert.deepEqual([r.version.number, r.version.status, r.version.base], [2, 'draft', '800.00']);
  assert.deepEqual(items(r).map((i) => i.name), ['Muebles', 'Encimera', 'Isla'], 'the lines are copied');
  assert.equal((await as(cliente).get(d.id)).version.total, '1149.50', 'the client keeps version 1 until the new one is sent');
  await assert.rejects(as(jefe).setDiscount(d.id, { versionId: d.version.id, discount: null }), { status: 409 });
  assert.match((await audits('Descuento del presupuesto')).at(-1), /5 % → 200,00 € \(Pronto pago\).*preparada la versión 2/);
});

test('removing a line from a sent version keeps its discount in the new version', async () => {
  let d = await as(jefe).create(body({ discount: { type: 'porcentaje', value: '10' } }));
  d = await as(jefe).send(d.id);
  const r = await as(jefe).removeLine(d.id, items(d).find((i) => i.name === 'Encimera').id, { reason: 'La pone el cliente' });
  assert.equal(r.version.number, 2);
  assert.deepEqual([r.version.discount?.value, r.version.subtotal, r.version.base], ['10', '600.00', '540.00']);
});

test('an approved obra: the discount of each presupuesto counts in its total, executed and consumed; only an admin changes it', async () => {
  let d = await as(jefe).create(body({ discount: { type: 'porcentaje', value: '10' } }));
  d = await as(admin).approveOnBehalf(d.id, { versionId: d.version.id, reason: 'Firmado en la visita' });
  d = await as(jefe).schedule(d.id, { startDate: '2026-11-02' });
  const muebles = items(d).find((i) => i.name === 'Muebles');
  d = await as(jefe).declare(d.id, { items: [{ partidaId: muebles.id, executed: '0.5' }] });
  assert.deepEqual([d.obra.subtotal, d.obra.discount, d.obra.base, d.obra.vat, d.obra.total], ['1000.00', '100.00', '900.00', '189.00', '1089.00']);
  assert.deepEqual([d.obra.executedAmount, d.obra.consumed, d.obra.executionPct], ['270.00', '270.00', 30]);
  assert.equal(d.obra.chapters[0].base, '1000.00', 'chapters and lines keep their prices');
  assert.equal(d.obra.discounts[0].presupuesto.ref, d.ref);
  // An ampliación with its own fixed discount adds to the obra.
  let a = await as(jefe).create({ title: 'Ampliación', parentId: d.id, vatRate: '21', discount: { type: 'importe', value: '50' }, chapters: [{ name: 'A', items: [line('Grifo', '1', '200')] }] });
  a = await as(admin).approveOnBehalf(a.id, { versionId: a.version.id, reason: 'Por correo' });
  d = await as(jefe).get(d.id);
  assert.deepEqual([d.obra.subtotal, d.obra.discount, d.obra.base, d.obra.total], ['1200.00', '150.00', '1050.00', '1270.50']);
  assert.equal(d.obra.discounts.length, 2);
  const listed = (await as(jefe).list()).find((x) => x.id === d.id);
  assert.deepEqual([listed.total, listed.obra.base, listed.obra.executedAmount], ['1089.00', '1050.00', '270.00']);

  assert.equal(d.can.discount, false, 'the jefe cannot change an approved discount');
  await assert.rejects(as(jefe).setDiscount(d.id, { discount: { type: 'porcentaje', value: '15' }, reason: 'Por el retraso' }), { status: 403 });
  assert.equal((await as(admin).get(d.id)).can.discount, true);
  await assert.rejects(as(admin).setDiscount(d.id, { discount: { type: 'porcentaje', value: '15' } }), { status: 400, message: /motivo|por qué/ });
  const r = await as(admin).setDiscount(d.id, { discount: { type: 'porcentaje', value: '15', concept: 'Retraso en la entrega' }, reason: 'Acordado con el cliente por el retraso' });
  assert.equal(r.discountChange, 'aprobado');
  assert.deepEqual([r.version.number, r.version.status, r.version.base], [1, 'approved', '850.00']);
  assert.deepEqual([r.obra.base, r.obra.total], ['1000.00', '1210.00']);
  const seen = await as(cliente).get(d.id);
  assert.match(seen.comments.at(-1).body, /descuento de 15 % \(Retraso en la entrega\)\. El total con IVA pasa de 1\.089,00 € a 1\.028,50 €/);
  assert.ok(!seen.comments.at(-1).body.includes('Acordado'), 'the reason stays with the team');
  assert.match((await audits('Descuento del presupuesto')).at(-1), /10 % → 15 % \(Retraso en la entrega\).*Acordado con el cliente/);
  // Taking it away again.
  const off = await as(admin).setDiscount(d.id, { discount: null, reason: 'Error al aplicarlo' });
  assert.equal(off.version.discount, null);
  assert.match((await as(cliente).get(d.id)).comments.at(-1).body, /Se ha quitado el descuento/);
});

test('a fixed discount on an approved obra stays capped when lines are removed', async () => {
  let d = await as(jefe).create({ ...body(), discount: { type: 'importe', value: '700' } });
  d = await as(admin).approveOnBehalf(d.id, { versionId: d.version.id, reason: 'Firmado' });
  d = await as(jefe).removeLine(d.id, items(d).find((i) => i.name === 'Encimera').id, { reason: 'Ya no se hace' });
  assert.deepEqual([d.version.subtotal, d.version.discount.amount, d.version.base, d.version.total], ['600.00', '600.00', '0.00', '0.00']);
  await assert.rejects(as(admin).setDiscount(d.id, { discount: { type: 'importe', value: '650' }, reason: 'Ajuste final' }), { status: 400, message: /supera la base imponible/ });
});
