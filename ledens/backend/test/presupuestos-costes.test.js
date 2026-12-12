import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { CostesService, calcular, parseCuadrilla } from '../src/presupuestos/costes.js';

// Estimación de precio de una partida (migration 056): materiales + herramientas +
// mano de obra, y el margen sobre el precio de venta. Base ficticia con la forma de la real.
let db, pool, admin, jefe, tipoMartillo, tipoAndamio;
const migration = (m) => fs.readFile(new URL(`../src/db/migrations/${m}`, import.meta.url), 'utf8');
const C = (u) => new CostesService(pool, u);
const ajustes = { oficial_hora: 22, peon_hora: 17.5, horas_jornada: 8, margen_pct: 20, vida_util_dias: 1000 };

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
    CREATE TABLE ledens.work_categories(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_categoria text, name text);
    CREATE TABLE ledens.work_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source_id text, id_partida text, category_id uuid REFERENCES ledens.work_categories(id), categoria text, name text,
      definicion_partida text, unit_source text, sale_price_including_vat numeric, sale_price_excluding_vat numeric, incluye_materiales text, activa text,
      rendimientodiariocuadrilla numeric, unidadrendimiento text, cuadrillabase text, horasjornada numeric, nivelconfianzarendimiento text, unit_id uuid);
    INSERT INTO ledens.work_items(id_partida,name,unit_source,sale_price_including_vat,sale_price_excluding_vat,incluye_materiales,activa,rendimientodiariocuadrilla,unidadrendimiento,cuadrillabase,horasjornada,nivelconfianzarendimiento) VALUES
      ('PA-100','Enlucido de paredes','m²',24.2,20,'SI','SI',10,'m²/día','1 OFICIAL + 1 PEÓN',8,'ALTA'),
      ('PA-101','Pintura sin rendimiento','m²',10,NULL,'SI','SI',NULL,NULL,NULL,NULL,NULL),
      ('PA-102','Mano de obra pura','ud',NULL,NULL,'NO','SI',4,'ud/día','2 PEONES',NULL,NULL);`);
  for (const m of ['020_presupuestos_cliente.sql', '021_presupuestos_precision.sql', '057_presupuesto_elecciones.sql', '023_invitaciones_cliente.sql', '025_presupuestos_dimpartida.sql', '033_presupuestos_proyecto.sql', '041_mantenimientos.sql', '044_herramientas.sql', '046_partida_recetas.sql', '048_partidas_eliminadas.sql', '053_presupuestos_descuento.sql', '054_materiales.sql', '058_material_generico.sql', '056_partida_costes.sql']) await db.exec(await migration(m));
  [admin, jefe] = (await db.query("INSERT INTO users(email,name,role) VALUES ('a@c.test','Admin','admin'),('j@c.test','Jefe','jefe') RETURNING id,email,name,role")).rows;
  [tipoMartillo, tipoAndamio] = (await db.query("INSERT INTO inventory.tool_types(name, category, tracking) VALUES ('Martillo demoledor','Eléctrica','individual'),('Andamio','Acceso','kit') RETURNING id")).rows.map((r) => r.id);
  const almacen = (await db.query("SELECT id FROM inventory.locations WHERE kind='almacen'")).rows[0].id;
  // Two own hammers (300 € and 100 €) and one rented: only the own ones are amortized.
  await db.query(`INSERT INTO inventory.assets(code, kind, type_id, name, ownership, cost, location_id, qr_token) VALUES
    ('LED-TOOL-000001','individual',$1,'Martillo A','propia',300,$2,'qr1'),('LED-TOOL-000002','individual',$1,'Martillo B','propia',100,$2,'qr2'),
    ('LED-TOOL-000003','individual',$1,'Martillo C','alquilada',9000,$2,'qr3')`, [tipoMartillo, almacen]);
  const mat = (await db.query(`INSERT INTO materiales(supplier_key, supplier_name, identity, name, purchase_unit, purchases, last_net, min_net, max_net, avg_net)
    VALUES ('B1','Obramat','codigo:1','YESO 25KG','saco',1,5,4,6,5) RETURNING id`)).rows[0].id;
  await db.query("INSERT INTO partida_materiales(base_code, name, unit, quantity, waste_pct, material_id) VALUES ('PA-100','Yeso','saco',0.5,10,$1)", [mat]);
  await db.query('INSERT INTO partida_herramientas(base_code, tool_type_id, quantity) VALUES (\'PA-100\',$1,2)', [tipoMartillo]);
});
after(() => db?.close());

test('the crew is read from the text of the base', () => {
  assert.deepEqual(parseCuadrilla('1 OFICIAL + 1 PEÓN'), { oficial: 1, peon: 1, supuesto: false });
  assert.deepEqual(parseCuadrilla('2 peones'), { oficial: 0, peon: 2, supuesto: false });
  assert.deepEqual(parseCuadrilla('Oficial y ayudante'), { oficial: 1, peon: 1, supuesto: false });
  assert.deepEqual(parseCuadrilla('1 Encargado + 2 Peones'), { oficial: 1, peon: 2, supuesto: false });
  assert.deepEqual(parseCuadrilla(null), { oficial: 1, peon: 1, supuesto: true });
  assert.deepEqual(parseCuadrilla('equipo especial'), { oficial: 1, peon: 1, supuesto: true });
});

test('the calculation: costs add up and the margin is on the sale price', () => {
  const e = calcular({ ajustes, rendimiento: { value: 10, perHour: false }, horas: 8, cuadrilla: { oficial: 1, peon: 1, supuesto: false },
    materiales: { net: 2.75, conPrecio: 1, sinPrecio: 0, total: 1 }, herramientas: [{ name: 'Martillo', quantity: 2, rate: 0.2, basis: 'inventario' }], incluyeMateriales: true, marginPct: null });
  assert.equal(e.dias, 0.1);
  assert.equal(e.manoObra.net, 31.6, '(22 + 17,5) € × 8 h ÷ 10 unidades por jornada');
  assert.equal(e.herramientas.net, 0.04);
  assert.equal(e.coste, 34.39);
  assert.equal(e.precio, 42.99, 'coste ÷ (1 − 20 %)');
  assert.equal(e.beneficio, 8.6);
  assert.equal(e.precioConIva, 52.02);
  assert.equal(e.completa, true);
  // A rendimiento in hours per unit: 2 h per unit of an 8 h jornada = 0,25 days.
  const h = calcular({ ajustes, rendimiento: { value: 2, perHour: true }, horas: 8, cuadrilla: { oficial: 1, peon: 0, supuesto: false }, materiales: { net: 0, conPrecio: 0, sinPrecio: 0, total: 0 }, herramientas: [], incluyeMateriales: false, marginPct: 50 });
  assert.equal(h.dias, 0.25);
  assert.equal(h.manoObra.net, 44, '22 €/h × 8 h × 0,25');
  assert.equal(h.precio, 88, 'a 50 % margin doubles the cost');
});

test('without rendimiento nothing is invented: no labor, no price', () => {
  const e = calcular({ ajustes, rendimiento: null, horas: null, cuadrilla: parseCuadrilla(null), materiales: { net: 1, conPrecio: 1, sinPrecio: 0, total: 1 }, herramientas: [], incluyeMateriales: true, marginPct: null });
  assert.equal(e.manoObra.net, null); assert.equal(e.precio, null); assert.equal(e.completa, false);
  assert.ok(e.avisos.some((a) => /rendimiento/.test(a)));
});

test('materials without a price make the estimate incomplete', () => {
  const e = calcular({ ajustes, rendimiento: { value: 10 }, horas: 8, cuadrilla: { oficial: 1, peon: 0 }, materiales: { net: 1, conPrecio: 1, sinPrecio: 2, total: 3 }, herramientas: [{ name: 'X', quantity: 1, rate: null }], incluyeMateriales: true, marginPct: null });
  assert.equal(e.completa, false);
  assert.ok(e.avisos.some((a) => /2 material/.test(a)) && e.avisos.some((a) => /herramienta/.test(a)));
});

test('only an admin reads or changes costs', async () => {
  await assert.rejects(C(jefe).estimar('PA-100'), { status: 403 });
  await assert.rejects(C(jefe).getAjustes(), { status: 403 });
  await assert.rejects(C(jefe).updateAjustes({ margenPct: 30 }), { status: 403 });
  await assert.rejects(C(jefe).setMargen('PA-100', { margenPct: 30 }), { status: 403 });
  await assert.rejects(C(jefe).aplicar('PA-100', {}), { status: 403 });
});

test('estimate of a partida from the real tables: receta, inventory, base', async () => {
  const e = await C(admin).estimar('PA-100');
  const est = e.estimacion;
  assert.equal(est.materiales.net, 2.75, '0,5 sacos × 1,10 de merma × 5 €');
  assert.equal(est.herramientas.filas[0].basis, 'inventario');
  assert.equal(est.herramientas.filas[0].rate, 0.2, '(300 + 100) ÷ 2 propias ÷ 1000 días; la alquilada no cuenta');
  assert.equal(est.herramientas.net, 0.04);
  assert.equal(est.manoObra.net, 31.6);
  assert.equal(est.precio, 42.99);
  assert.equal(e.actual.sinIva, 20);
  assert.deepEqual(e.diferencia, { eur: 22.99, pct: 115 });
  assert.equal(e.rendimiento.value, 10);
});

test('a partida without materials included leaves them out; no rendimiento gives no price', async () => {
  const sin = (await C(admin).estimar('PA-102')).estimacion;
  assert.equal(sin.materiales.net, 0); assert.equal(sin.manoObra.oficial, 0); assert.equal(sin.manoObra.peon, 2);
  assert.equal(sin.manoObra.net, 70, '2 peones × 17,5 × 8 h ÷ 4 unidades por jornada');
  assert.equal(sin.precio, 87.5);
  const nada = await C(admin).estimar('PA-101');
  assert.equal(nada.estimacion.precio, null);
  await assert.rejects(C(admin).aplicar('PA-101', {}), { status: 409 });
  await assert.rejects(C(admin).estimar('PA-999'), { status: 404 });
  await assert.rejects(C(admin).estimar('nope'), { status: 404 });
});

test('settings: validated, audited, and the estimate follows them', async () => {
  await assert.rejects(C(admin).updateAjustes({ margenPct: '100' }), { status: 400 });
  await assert.rejects(C(admin).updateAjustes({ oficialHora: '-1' }), { status: 400 });
  await assert.rejects(C(admin).updateAjustes({ horasJornada: '0' }), { status: 400 });
  const r = await C(admin).updateAjustes({ oficialHora: '30', peonHora: '20', margenPct: '25' });
  assert.equal(r.ajustes.oficialHora, '30'); assert.equal(r.ajustes.margenPct, '25');
  const est = (await C(admin).estimar('PA-100')).estimacion;
  assert.equal(est.manoObra.net, 40, '(30 + 20) € × 8 h ÷ 10');
  assert.equal(est.precio, Math.round(((2.75 + 0.04 + 40) / 0.75) * 100) / 100);
  const a = (await db.query("SELECT detail FROM audit_log WHERE action='Ajustes de costes modificados'")).rows;
  assert.equal(a.length, 1);
  assert.match(a[0].detail, /Oficial €\/h: 22 → 30/);
  await C(admin).updateAjustes({ oficialHora: '30' }); // no change, no audit row
  assert.equal((await db.query("SELECT count(*)::int n FROM audit_log WHERE action='Ajustes de costes modificados'")).rows[0].n, 1);
  await C(admin).updateAjustes({ oficialHora: '22', peonHora: '17.5', margenPct: '20' });
});

test('a tool tariff set by hand replaces the amortization, and can be removed', async () => {
  let r = await C(admin).setTarifa(tipoMartillo, { dailyCost: '5' });
  assert.equal(r.herramientas.find((t) => t.id === tipoMartillo).rate, 5);
  assert.equal((await C(admin).estimar('PA-100')).estimacion.herramientas.net, 1, '2 × 5 € × 0,1 días');
  assert.equal(r.herramientas.find((t) => t.id === tipoMartillo).amortizada, 0.2, 'the amortization stays visible');
  r = await C(admin).setTarifa(tipoMartillo, { dailyCost: '' });
  assert.equal(r.herramientas.find((t) => t.id === tipoMartillo).basis, 'inventario');
  assert.equal(r.herramientas.find((t) => t.id === tipoAndamio).rate, null, 'no assets with cost, no tariff: nothing invented');
  await assert.rejects(C(admin).setTarifa('00000000-0000-4000-8000-000000000000', { dailyCost: '1' }), { status: 404 });
  await assert.rejects(C(admin).setTarifa(tipoMartillo, { dailyCost: 'abc' }), { status: 400 });
  assert.equal((await db.query("SELECT count(*)::int n FROM audit_log WHERE action='Tarifa de herramienta modificada'")).rows[0].n, 2);
});

test('a margin of its own for one partida, back to the general one with an empty value', async () => {
  let e = await C(admin).setMargen('PA-100', { margenPct: '40' });
  assert.equal(e.margenPropio, '40'); assert.equal(e.estimacion.margenPct, 40);
  assert.equal(e.estimacion.precio, Math.round((34.39 / 0.6) * 100) / 100);
  await assert.rejects(C(admin).setMargen('PA-100', { margenPct: '100' }), { status: 400 });
  e = await C(admin).setMargen('PA-100', { margenPct: '' });
  assert.equal(e.margenPropio, null); assert.equal(e.estimacion.margenPct, 20);
  assert.equal((await db.query("SELECT count(*)::int n FROM audit_log WHERE action='Margen de partida modificado'")).rows[0].n, 2);
});

test('apply: the estimated price (or the one the admin corrects) goes to the base, VAT recalculated, audited', async () => {
  let r = await C(admin).aplicar('PA-100', {});
  assert.equal(r.changed, true);
  let w = (await db.query("SELECT sale_price_excluding_vat p, sale_price_including_vat i FROM ledens.work_items WHERE id_partida='PA-100'")).rows[0];
  assert.equal(Number(w.p), 42.99); assert.equal(Number(w.i), 52.0179);
  assert.equal(r.estimacion.diferencia.eur, 0);
  r = await C(admin).aplicar('PA-100', { precio: '45,50' });
  w = (await db.query("SELECT sale_price_excluding_vat p FROM ledens.work_items WHERE id_partida='PA-100'")).rows[0];
  assert.equal(Number(w.p), 45.5);
  await assert.rejects(C(admin).aplicar('PA-100', { precio: '0' }), { status: 400 });
  assert.equal((await db.query("SELECT count(*)::int n FROM audit_log WHERE action='Partida modificada' AND target_label='PA-100'")).rows[0].n, 2);
});
