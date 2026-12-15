import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { PresupuestosService } from '../src/presupuestos/service.js';
import { RecetasService } from '../src/presupuestos/recetas.js';

// Material genérico de la receta de una partida (migrations 057/058): una fila de la receta
// lista los modelos entre los que el equipo elegirá (la puerta de PA-332: Menorca, Toledo o
// Sevilla). Mientras no se elige cuenta al precio más alto; al elegir, el real. No cambia el
// precio de la línea. On PGlite.
let db, pool, admin, jefe, otroJefe, cliente, M, obra;
const R = (u) => new RecetasService(pool, u);
const P = (u) => new PresupuestosService(pool, u);
const migration = (m) => fs.readFile(new URL(`../src/db/migrations/${m}`, import.meta.url), 'utf8');
const items = (d) => d.version.chapters.flatMap((c) => c.items);
const mat = async (code, name, net, extra = {}) => (await db.query(`INSERT INTO materiales(supplier_key, supplier_name, supplier_code, identity, name, purchase_unit, last_net, min_net, max_net, purchases, active)
  VALUES ('OBRAMAT','Obramat',$1,$2,$3,$4,$5,$6,$7,2,$8) RETURNING id`, [code, `codigo:${code}`, name, extra.unit || 'ud', net, extra.min ?? net, extra.max ?? net, extra.active ?? true])).rows[0].id;

before(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  db = new PGlite();
  pool = { query: (...a) => db.query(...a), connect: async () => ({ query: (...a) => db.query(...a), release() {} }) };
  await db.exec(`CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL, name text, role text NOT NULL,
    email_verified boolean NOT NULL DEFAULT false, access_held boolean NOT NULL DEFAULT false, registered_at timestamptz);
    CREATE TABLE audit_log(id bigint GENERATED ALWAYS AS IDENTITY, at timestamptz NOT NULL DEFAULT now(), actor_id uuid REFERENCES users(id), actor_label text NOT NULL, action text NOT NULL,
      target_id uuid REFERENCES users(id), target_label text, detail text);
    CREATE SCHEMA ledens;
    CREATE TABLE ledens.projects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), project_id text, name text);
    CREATE TABLE ledens.work_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_partida text, name text, unit_source text, activa text);
    INSERT INTO ledens.work_items(id_partida, name, unit_source, activa) VALUES ('PA-332','Montaje de mueble alto','ud','SI'), ('PA-001','Otra partida','ud','SI');`);
  for (const m of ['020_presupuestos_cliente.sql', '021_presupuestos_precision.sql', '057_presupuesto_elecciones.sql', '023_invitaciones_cliente.sql', '025_presupuestos_dimpartida.sql', '033_presupuestos_proyecto.sql',
    '041_mantenimientos.sql', '044_herramientas.sql', '046_partida_recetas.sql', '048_partidas_eliminadas.sql', '053_presupuestos_descuento.sql', '054_materiales.sql', '058_material_generico.sql']) await db.exec(await migration(m));
  [admin, jefe, otroJefe, cliente] = (await db.query(`INSERT INTO users(email,name,role) VALUES ('a@g.test','Admin','admin'),('j@g.test','Jefe','jefe'),('j2@g.test','Otro','jefe'),('c@g.test','Cliente','client')
    RETURNING id,email,name,role`)).rows;
  M = {
    menorca: await mat('MEN', 'Puerta mueble Menorca', 80, { min: 75, max: 82 }),
    toledo: await mat('TOL', 'Puerta mueble Toledo', 95),
    sevilla: await mat('SEV', 'Puerta mueble Sevilla', 120, { min: 110, max: 125 }),
    tir1: await mat('TI1', 'Tirador acero', 4), tir2: await mat('TI2', 'Tirador negro', 6.5),
    metro: await mat('CAN', 'Canto 2 m', 3, { unit: 'm' }), baja: await mat('OLD', 'Puerta descatalogada', 200, { active: false }),
  };
});
after(() => db?.close());

test('only an admin makes a generic material; it needs two or more models measurable in its unit', async () => {
  const body = { name: 'Puerta', unit: 'ud', quantity: '1', wastePct: '0', generico: true, opciones: [M.menorca, M.toledo, M.sevilla] };
  await assert.rejects(R(jefe).addMaterial('PA-332', body), { status: 403 });
  await assert.rejects(R(admin).addMaterial('PA-332', { ...body, opciones: [M.menorca] }), { status: 400, message: /al menos dos/ });
  await assert.rejects(R(admin).addMaterial('PA-332', { ...body, opciones: [M.menorca, M.menorca] }), { status: 400, message: /al menos dos/ });
  await assert.rejects(R(admin).addMaterial('PA-332', { ...body, opciones: [M.menorca, M.metro] }), { status: 400, message: /tiene que ser/ });
  await assert.rejects(R(admin).addMaterial('PA-332', { ...body, opciones: [M.menorca, M.baja] }), { status: 400, message: /no encontrado/ });
  await assert.rejects(R(admin).addMaterial('PA-332', { ...body, opciones: 'x' }), { status: 400 });
  const r = await R(admin).addMaterial('PA-332', body);
  const puerta = r.materiales.find((m) => m.name === 'Puerta');
  assert.equal(puerta.generic, true);
  assert.equal(puerta.materialId, null);
  assert.deepEqual(puerta.opciones.map((o) => o.name).sort(), ['Puerta mueble Menorca', 'Puerta mueble Sevilla', 'Puerta mueble Toledo']);
  await assert.rejects(R(admin).addMaterial('PA-332', body), { status: 409 });
  const t = await R(admin).addMaterial('PA-332', { name: 'Tirador', unit: 'ud', quantity: '1', generico: true, opciones: [M.tir1, M.tir2] });
  assert.equal(t.materiales.length, 2);
  assert.equal((await db.query("SELECT count(*)::int n FROM audit_log WHERE action='Receta de partida modificada' AND detail LIKE '%genérico%'")).rows[0].n, 2);
});

test('the generic price is the highest of its models; the range spans all of them; a jefe sees no prices', async () => {
  const r = (await R(admin).get('PA-332'));
  const puerta = r.materiales.find((m) => m.name === 'Puerta');
  assert.equal(puerta.coste.net, 120, 'Sevilla is the dearest');
  assert.equal(puerta.coste.min, 75);
  assert.equal(puerta.coste.max, 125);
  assert.equal(puerta.coste.generico, true);
  assert.equal(puerta.coste.opcionMasCara, M.sevilla);
  assert.deepEqual(puerta.opciones.map((o) => [o.name, o.coste.net]).sort(), [['Puerta mueble Menorca', 80], ['Puerta mueble Sevilla', 120], ['Puerta mueble Toledo', 95]]);
  assert.equal(r.materiales.find((m) => m.name === 'Tirador').coste.net, 6.5);
  assert.equal(r.coste.net, 126.5, 'the receta costs the generic materials at their highest price');
  assert.equal(r.coste.conPrecio, 2);
  const j = await R(jefe).get('PA-332');
  const pj = j.materiales.find((m) => m.name === 'Puerta');
  assert.equal(pj.coste, undefined);
  assert.equal(j.coste, undefined);
  assert.equal(pj.opciones.length, 3, 'the jefe sees the models, to choose');
  assert.ok(pj.opciones.every((o) => o.price === undefined && o.coste === undefined));
});

test('a model with no price does not hide the others; none priced = no cost', async () => {
  const sin = (await db.query(`INSERT INTO materiales(supplier_key, supplier_name, supplier_code, identity, name, purchase_unit, purchases) VALUES ('OBRAMAT','Obramat','NOP','codigo:NOP','Puerta sin compras','ud',0) RETURNING id`)).rows[0].id;
  const a = await R(admin).addMaterial('PA-001', { name: 'Bisagra', unit: 'ud', quantity: '2', generico: true, opciones: [sin, M.tir1] });
  assert.equal(a.materiales[0].coste.net, 8, '2 × 4: the one with a price counts');
  assert.equal(a.materiales[0].coste.sinPrecio, 1);
  const b = await R(admin).addMaterial('PA-001', { name: 'Pomo', unit: 'ud', quantity: '1', generico: true, opciones: [sin, (await db.query(`INSERT INTO materiales(supplier_key, supplier_name, supplier_code, identity, name, purchase_unit, purchases) VALUES ('OBRAMAT','Obramat','NO2','codigo:NO2','Otro sin compras','ud',0) RETURNING id`)).rows[0].id] });
  assert.equal(b.materiales.find((m) => m.name === 'Pomo').coste.falta, 'sin_compras');
  assert.equal(b.coste.sinPrecio, 1);
});

test('necesidades: a generic material counts at the highest price until the team chooses; the choice is per line', async () => {
  obra = await P(jefe).create({ title: 'Cocina', clientId: cliente.id, jefeId: jefe.id, vatRate: '21', chapters: [{ name: 'Muebles', items: [
    { code: 'PA-332', name: 'Montaje de mueble alto', unit: 'ud', quantity: '3', unitPrice: '150' },
    { code: 'PA-332', name: 'Montaje de mueble alto (isla)', unit: 'ud', quantity: '1', unitPrice: '150' }] }] });
  const n = await R(admin).necesidades(obra.id);
  assert.equal(n.porElegir, 4, 'two lines × two generic materials');
  const puerta = n.materiales.find((m) => m.name === 'Puerta (por elegir)');
  assert.equal(puerta.quantity, '4');
  assert.equal(puerta.porElegir, true);
  assert.deepEqual(puerta.coste, { net: 480, min: 300, max: 500 }, '4 × 120');
  assert.equal(n.elegibles.length, 4);
  assert.ok(n.elegibles.every((e) => e.elegido === null && e.opciones.length >= 2));
  assert.equal(n.costeMateriales.net, 506, '4 × (120 + 6,5)');

  await P(jefe).send(obra.id); // the client sees it, never the choices
  const [l1, l2] = items(await P(jefe).get(obra.id));
  const rowPuerta = (await R(admin).get('PA-332')).materiales.find((m) => m.name === 'Puerta').id;
  await assert.rejects(R(cliente).elegirMaterial(obra.id, l1.id, { elecciones: { [rowPuerta]: M.toledo } }), { status: 403 });
  await assert.rejects(R(otroJefe).elegirMaterial(obra.id, l1.id, { elecciones: { [rowPuerta]: M.toledo } }), { status: 404 });
  await assert.rejects(R(jefe).elegirMaterial(obra.id, l1.id, { elecciones: {} }), { status: 400 });
  await assert.rejects(R(jefe).elegirMaterial(obra.id, l1.id, { elecciones: { [rowPuerta]: M.metro } }), { status: 400, message: /no es una de las opciones/ });
  await assert.rejects(R(jefe).elegirMaterial(obra.id, l1.id, { elecciones: { [rowPuerta]: M.baja } }), { status: 400 });
  await assert.rejects(R(jefe).elegirMaterial(obra.id, l1.id, { elecciones: { '00000000-0000-4000-8000-000000000000': M.toledo } }), { status: 400, message: /no tiene ese material/ });
  await assert.rejects(R(jefe).elegirMaterial(obra.id, '00000000-0000-4000-8000-000000000000', { elecciones: { [rowPuerta]: M.toledo } }), { status: 404 });
  const ok = await R(jefe).elegirMaterial(obra.id, l1.id, { elecciones: { [rowPuerta]: M.toledo } });
  assert.deepEqual(ok.elecciones, { [rowPuerta]: M.toledo });

  const n2 = await R(admin).necesidades(obra.id);
  assert.equal(n2.porElegir, 3);
  assert.equal(n2.materiales.find((m) => m.name === 'Puerta mueble Toledo').quantity, '3', 'line 1 uses the chosen model');
  assert.deepEqual(n2.materiales.find((m) => m.name === 'Puerta mueble Toledo').coste, { net: 285, min: 285, max: 285 }, '3 × 95');
  assert.equal(n2.materiales.find((m) => m.name === 'Puerta (por elegir)').quantity, '1', 'line 2 is still pending');
  assert.equal(n2.elegibles.find((e) => e.lineId === l1.id && e.name === 'Puerta').elegido, M.toledo);
  const jf = await R(jefe).necesidades(obra.id);
  assert.equal(jf.costeMateriales, undefined);
  assert.ok(jf.elegibles.every((e) => e.opciones.every((o) => o.coste === undefined)), 'a jefe sees no prices while choosing');
  assert.equal((await P(jefe).get(obra.id)).version.chapters[0].items.find((i) => i.id === l1.id).materialChoices[rowPuerta], M.toledo);
  assert.deepEqual((await P(cliente).get(obra.id)).version.chapters[0].items[0].materialChoices, undefined, 'the client never sees it');
  // Changing it and undoing it.
  await R(jefe).elegirMaterial(obra.id, l1.id, { elecciones: { [rowPuerta]: M.sevilla } });
  assert.equal((await R(admin).necesidades(obra.id)).materiales.find((m) => m.name === 'Puerta mueble Sevilla').quantity, '3');
  await R(jefe).elegirMaterial(obra.id, l1.id, { elecciones: { [rowPuerta]: null } });
  assert.equal((await R(admin).necesidades(obra.id)).porElegir, 4);
  assert.ok((await db.query("SELECT count(*)::int n FROM audit_log WHERE action='Material genérico elegido'")).rows[0].n >= 3);
  // The price of the line never moved.
  assert.equal(items(await P(jefe).get(obra.id)).find((i) => i.id === l2.id).unitPrice, '150.000000');
});

test('a choice is kept when the presupuesto is edited and copied to the next version; it can be made once approved', async () => {
  const rowPuerta = (await R(admin).get('PA-332')).materiales.find((m) => m.name === 'Puerta').id;
  let d = await P(jefe).create({ title: 'Cocina 2', clientId: cliente.id, jefeId: jefe.id, vatRate: '21', chapters: [{ name: 'M', items: [
    { code: 'PA-332', baseCode: 'PA-332', name: 'Montaje', unit: 'ud', quantity: '2', unitPrice: '150', materialChoices: { [rowPuerta]: M.menorca, 'basura': 'x' } },
    { name: 'Otra línea', unit: 'ud', quantity: '1', unitPrice: '10' }] }] });
  assert.deepEqual(items(d)[0].materialChoices, { [rowPuerta]: M.menorca }, 'what is not a pair of uuids is dropped');
  d = await P(jefe).send(d.id);
  const l = items(d)[0];
  await R(jefe).elegirMaterial(d.id, l.id, { elecciones: { [rowPuerta]: M.sevilla } }); // already sent: allowed, nothing changes for the client
  const r = await P(jefe).removeLine(d.id, items(d)[1].id, { reason: 'Lo pone el cliente' });
  assert.equal(r.version.number, 2);
  assert.deepEqual(items(r)[0].materialChoices, { [rowPuerta]: M.sevilla }, 'copied with the line');
  await assert.rejects(R(jefe).elegirMaterial(d.id, l.id, { elecciones: { [rowPuerta]: M.toledo } }), { status: 409, message: /versión anterior/ });
  let a = await P(jefe).create({ title: 'Cocina 3', clientId: cliente.id, jefeId: jefe.id, vatRate: '21', chapters: [{ name: 'M', items: [
    { code: 'PA-332', name: 'Montaje', unit: 'ud', quantity: '1', unitPrice: '150' }] }] });
  a = await P(admin).approveOnBehalf(a.id, { versionId: a.version.id, reason: 'Firmado en papel' });
  await R(jefe).elegirMaterial(a.id, items(a)[0].id, { elecciones: { [rowPuerta]: M.toledo } });
  assert.equal((await R(admin).necesidades(a.id, { ambito: 'obra' })).materiales.find((m) => m.name === 'Puerta mueble Toledo').quantity, '1');
});

test('a generic material becomes a normal one and back; its models go away', async () => {
  const before = await R(admin).get('PA-332');
  const tirador = before.materiales.find((m) => m.name === 'Tirador');
  await assert.rejects(R(admin).updateMaterial('PA-332', tirador.id, { generico: true, opciones: [M.tir1] }), { status: 400 });
  const back = await R(admin).updateMaterial('PA-332', tirador.id, { generico: false, materialId: M.tir2 });
  const t = back.materiales.find((m) => m.id === tirador.id);
  assert.equal(t.generic, false);
  assert.equal(t.materialId, M.tir2);
  assert.equal(t.coste.net, 6.5);
  assert.equal((await db.query('SELECT count(*)::int n FROM partida_material_opciones WHERE partida_material_id=$1', [tirador.id])).rows[0].n, 0);
  const again = await R(admin).updateMaterial('PA-332', tirador.id, { generico: true, opciones: [M.tir1, M.tir2] });
  assert.equal(again.materiales.find((m) => m.id === tirador.id).opciones.length, 2);
  // Editing a generic row keeps its models; changing its unit re-checks them.
  const edited = await R(admin).updateMaterial('PA-332', tirador.id, { quantity: '2' });
  assert.equal(edited.materiales.find((m) => m.id === tirador.id).coste.net, 13);
  await assert.rejects(R(admin).updateMaterial('PA-332', tirador.id, { unit: 'm' }), { status: 400, message: /tiene que ser/ });
  // A catalogue model that stops being active drops out of the choices.
  await db.query('UPDATE materiales SET active=false WHERE id=$1', [M.tir2]);
  const row = (await R(admin).get('PA-332')).materiales.find((m) => m.id === tirador.id);
  assert.deepEqual(row.opciones.map((o) => o.id), [M.tir1]);
  await db.query('UPDATE materiales SET active=true WHERE id=$1', [M.tir2]);
});
