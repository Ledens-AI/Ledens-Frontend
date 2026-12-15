import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { RecetasService } from '../src/presupuestos/recetas.js';
import { MaterialesService, syncMateriales, unirDuplicados, codigoEnTexto, supplierKey, precioPorUnidad, costeFila, resetSyncCache } from '../src/presupuestos/materiales.js';
import { parseProducto, canonUnit } from '../src/presupuestos/materialesParse.js';

// Catálogo de materiales (migration 054): the products bought and segregated from
// invoices, by the supplier's own code, and the receta cost they give a partida.
let db, pool, admin, jefe, obramatDoc, leroyDoc, azulejo;
const migration = (m) => fs.readFile(new URL(`../src/db/migrations/${m}`, import.meta.url), 'utf8');
const M = (u) => new MaterialesService(pool, u);
const R = (u) => new RecetasService(pool, u);

// One invoice line with its financial record (a material by default).
async function line(doc, n, description, quantity, net, { code, category = 'materials', status = 'pending', evidence = {}, vat = null } = {}) {
  const il = (await db.query(`INSERT INTO ledens.invoice_lines(document_id, line_number, description, quantity, net_amount, vat_amount, gross_amount, evidence)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [doc, n, description, quantity, net, vat ?? (net == null ? null : net * 0.21), net == null ? null : net * 1.21,
    JSON.stringify({ ...(code ? { product_code: code } : {}), ...evidence })])).rows[0].id;
  const f = (await db.query(`INSERT INTO ledens.financial_records(invoice_line_id, document_id, category, status, gross_amount, net_amount) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [il, doc, category, status, net == null ? null : -net * 1.21, net])).rows[0].id;
  return { il, f };
}
const doc = async (numero, on, tipo, tercero, nif) => (await db.query('INSERT INTO ledens.documents(numerodocumento, document_on, tipo, tercero, niftercero) VALUES ($1,$2,$3,$4,$5) RETURNING id', [numero, on, tipo, tercero, nif])).rows[0].id;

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
    CREATE TABLE ledens.work_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_partida text, category_id uuid, categoria text, name text,
      definicion_partida text, unit_source text, activa text);
    INSERT INTO ledens.work_items(id_partida, categoria, name, unit_source, activa) VALUES ('PA-010','Alicatados','Alicatado de paredes','m2','SI');
    CREATE TABLE ledens.documents (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), numerodocumento text, document_on date, tipo text, tercero text, niftercero text);
    CREATE TABLE ledens.invoice_lines (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), document_id uuid NOT NULL REFERENCES ledens.documents(id), line_number integer,
      description text, quantity numeric, net_amount numeric, vat_amount numeric, gross_amount numeric, evidence jsonb NOT NULL DEFAULT '{}');
    CREATE TABLE ledens.financial_records (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), invoice_line_id uuid UNIQUE, document_id uuid, category text NOT NULL DEFAULT 'unclassified',
      status text NOT NULL DEFAULT 'pending', source_valid boolean NOT NULL DEFAULT true, gross_amount numeric, net_amount numeric, vat_amount numeric);`);
  for (const m of ['020_presupuestos_cliente.sql', '021_presupuestos_precision.sql', '057_presupuesto_elecciones.sql', '023_invitaciones_cliente.sql', '025_presupuestos_dimpartida.sql', '033_presupuestos_proyecto.sql', '041_mantenimientos.sql', '044_herramientas.sql', '046_partida_recetas.sql', '048_partidas_eliminadas.sql', '053_presupuestos_descuento.sql', '054_materiales.sql', '058_material_generico.sql']) await db.exec(await migration(m));
  [admin, jefe] = (await db.query("INSERT INTO users(email,name,role) VALUES ('a@m.test','Admin','admin'),('j@m.test','Jefe','jefe') RETURNING id,email,name,role")).rows;
  obramatDoc = await doc('OB-1', '2026-10-01', 'Pagar', 'BRICOLAJE BRICOMAN, S.L.U.', 'ES-B19753805');
  leroyDoc = await doc('LM-1', '2026-10-05', 'Pagar', 'LEROY MERLIN ESPAÑA S.L.U.', 'B84818442');
});
after(() => db?.close());

test('descriptions: measures and what one purchase unit holds', () => {
  const t = parseProducto('AZULEJO PARED BLANCO MATE 31X60 CM CAJA 1,44 M2');
  assert.deepEqual(t.content, { qty: 1.44, unit: 'm²' });
  assert.deepEqual(t.dims.medidas_mm, [310, 600]);
  assert.equal(t.dims.largo_mm, 600); assert.equal(t.dims.ancho_mm, 310);
  assert.deepEqual(parseProducto('CEMENTO COLA GRIS C1 SACO 25 KG').content, { qty: 25, unit: 'kg' });
  assert.deepEqual(parseProducto('SILICONA SANITARIA 300 ML').content, { qty: 0.3, unit: 'l' });
  assert.deepEqual(parseProducto('CRUCETA 2MM BOLSA 200 UDS').content, { qty: 200, unit: 'ud' });
  assert.equal(parseProducto('TUBO PVC Ø32 MM').dims.diametro_mm, 32);
  assert.equal(parseProducto('MORTERO 5 KG ESP=10 MM').dims.espesor_mm, 10);
  assert.equal(parseProducto('Rodapie 8x2,5').dims.unidad_inferida, true, 'a size with no unit is flagged as inferred');
  assert.equal(parseProducto('PALET RETORNABLE').content, null, 'nothing is invented');
  assert.equal(canonUnit('M2'), 'm²'); assert.equal(canonUnit('m.l.'), 'm'); assert.equal(canonUnit('UNID.'), 'ud');
  assert.equal(supplierKey('ES-B19753805', 'x'), 'B19753805'); assert.equal(supplierKey(null, 'Ferretería  López'), 'nombre:ferreteria lopez');
});

test('sync: only valid purchase lines of materials, one material per supplier code', async () => {
  const a = await line(obramatDoc, 1, 'AZULEJO PARED BLANCO MATE 31X60 CM CAJA 1,44 M2', 10, 144, { code: '12345678', evidence: { unit: 'UNID.', unit_price: '17.42' } });
  await line(obramatDoc, 2, 'CEMENTO COLA GRIS C1 SACO 25 KG', 4, 40, { code: '87654321', evidence: { unit: 'UNID.' } });
  await line(obramatDoc, 3, 'PALET RETORNABLE', 1, 5, { code: '11111111', evidence: { line_kind: 'returnable_deposit' } });
  await line(obramatDoc, 4, 'PAGO ANTICIPADO DEL PEDIDO 302957', 1, 638.48, { code: '99999991' });
  await line(obramatDoc, 5, 'TORNILLO sin clasificar', 100, 3, { code: '22222222', category: 'unclassified' });
  await line(obramatDoc, 6, 'DEVOLUCION', -1, 10, { code: '33333333' });
  await line(obramatDoc, 10000, 'Documento pendiente de desglose', null, 50, {});
  await line(obramatDoc, 7, 'LINEA EXCLUIDA', 1, 9, { code: '44444444', status: 'excluded' });
  const ventas = await doc('V-1', '2026-10-02', 'Cobrar', 'CLIENTE', 'B1');
  await line(ventas, 1, 'COBRO A CLIENTE', 1, 99, { code: '55555555' });
  // Leroy: an invoice line with no code is identified by its text.
  await line(leroyDoc, 1, 'RODAPIE BLANCO 8X2,5 CM', 6, 30, { code: 'LM-9001' });
  await line(leroyDoc, 2, 'Disco corte diamante', 2, 18, {});
  azulejo = a;
  const r = await syncMateriales(pool);
  assert.equal(r.nuevas, 4);
  const rows = (await db.query('SELECT * FROM materiales ORDER BY name')).rows;
  assert.equal(rows.length, 4);
  const az = rows.find((x) => x.supplier_code === '12345678');
  assert.equal(az.supplier_key, 'B19753805', 'Obramat by its NIF');
  assert.equal(az.purchase_unit, 'ud');
  assert.equal(Number(az.content_qty), 1.44); assert.equal(az.content_unit, 'm²');
  assert.equal(Number(az.last_net), 14.4); assert.equal(az.purchases, 1);
  assert.equal(az.dims.largo_mm, 600);
  assert.ok(rows.find((x) => x.supplier_code === 'LM-9001' && x.supplier_key === 'B84818442'), 'Leroy by its own code');
  const sinCodigo = rows.find((x) => x.name === 'Disco corte diamante');
  assert.equal(sinCodigo.supplier_code, null); assert.equal(sinCodigo.identity, 'texto:disco corte diamante');
  assert.ok(!rows.some((x) => ['11111111', '99999991', '22222222', '33333333', '44444444', '55555555'].includes(x.supplier_code)), 'deposits, anticipo, unclassified, returns, excluded and sales stay out');
  assert.equal((await db.query('SELECT count(*)::int n FROM material_compras')).rows[0].n, 4);
  assert.equal((await syncMateriales(pool)).nuevas, 0, 'idempotent');
});

test('sync: a second purchase updates the price summary; a reclassified line leaves the catalogue', async () => {
  const d2 = await doc('OB-2', '2026-11-15', 'Pagar', 'BRICOLAJE BRICOMAN, S.L.U.', 'B19753805');
  const b = await line(d2, 1, 'AZULEJO PARED BLANCO MATE 31X60 CM CAJA 1,44 M2', 5, 80, { code: '12345678' });
  await syncMateriales(pool);
  let az = (await db.query("SELECT * FROM materiales WHERE supplier_code='12345678'")).rows[0];
  assert.equal(az.purchases, 2); assert.equal(Number(az.total_qty), 15);
  assert.equal(Number(az.last_net), 16, 'the most recent purchase');
  assert.equal(Number(az.avg_net), 14.9333, 'weighted by quantity');
  assert.equal(Number(az.min_net), 14.4); assert.equal(Number(az.max_net), 16);
  assert.equal(az.last_purchase_on.toISOString().slice(0, 10), '2026-11-15');
  await db.query("UPDATE ledens.financial_records SET category='unclassified' WHERE id=$1", [b.f]);
  const r = await syncMateriales(pool);
  assert.equal(r.retiradas, 1);
  az = (await db.query("SELECT * FROM materiales WHERE supplier_code='12345678'")).rows[0];
  assert.equal(az.purchases, 1); assert.equal(Number(az.last_net), 14.4);
  await db.query("UPDATE ledens.financial_records SET category='materials' WHERE id=$1", [b.f]);
  await syncMateriales(pool);
  assert.equal((await db.query("SELECT purchases FROM materiales WHERE supplier_code='12345678'")).rows[0].purchases, 2, 'classified back: it returns');
});

test('a line with only its gross amount estimates the net at 21 %', async () => {
  const d = await doc('LM-2', '2026-11-20', 'Pagar', 'LEROY MERLIN ESPAÑA S.L.U.', 'B84818442');
  const x = await line(d, 1, 'PINTURA PLASTICA BLANCA 15 L', 2, null, { code: 'LM-7000' });
  await db.query('UPDATE ledens.financial_records SET gross_amount=-60.5 WHERE id=$1', [x.f]);
  await syncMateriales(pool);
  const m = (await db.query("SELECT m.*, c.iva_estimado FROM materiales m JOIN material_compras c ON c.material_id=m.id WHERE supplier_code='LM-7000'")).rows[0];
  assert.equal(Number(m.last_net), 25); assert.equal(m.last_iva_estimado, true); assert.equal(m.iva_estimado, true);
  assert.equal(Number(m.content_qty), 15); assert.equal(m.content_unit, 'l');
});

test('only an admin sees prices and purchases; an admin corrects the content and the correction survives a sync', async () => {
  resetSyncCache();
  const l = await M(admin).list({ q: 'azulejo' });
  assert.equal(l.total, 1);
  assert.equal(l.materiales[0].price.lastNet, '16');
  const lj = await M(jefe).list({ q: 'azulejo' });
  assert.equal(lj.materiales[0].price, undefined); assert.equal(lj.precios, false);
  const id = l.materiales[0].id;
  assert.equal((await M(admin).get(id)).compras.length, 2);
  assert.equal((await M(jefe).get(id)).compras, undefined);
  await assert.rejects(M(jefe).update(id, { contentQty: '2' }), { status: 403 });
  await assert.rejects(M(admin).update(id, { contentQty: '0', contentUnit: 'm²' }), { status: 400 });
  const u = await M(admin).update(id, { contentQty: '1,5', contentUnit: 'm²', displayName: 'Azulejo blanco 31x60' });
  assert.equal(u.material.content.qty, '1.5'); assert.equal(u.material.name, 'Azulejo blanco 31x60'); assert.deepEqual(u.material.manual, ['content']);
  const d3 = await doc('OB-3', '2026-12-01', 'Pagar', 'BRICOLAJE BRICOMAN, S.L.U.', 'B19753805');
  await line(d3, 1, 'AZULEJO PARED BLANCO MATE 31X60 CM CAJA 1,44 M2', 1, 16, { code: '12345678' });
  await syncMateriales(pool);
  const az = (await db.query("SELECT * FROM materiales WHERE supplier_code='12345678'")).rows[0];
  assert.equal(Number(az.content_qty), 1.5, 'the manual content is kept');
  assert.equal(az.purchases, 3);
  assert.equal((await db.query("SELECT count(*)::int n FROM audit_log WHERE action='Material del catálogo modificado'")).rows[0].n, 1);
  await db.query("UPDATE materiales SET content_qty=1.44, manual='{}'::text[] WHERE id=$1", [id]);
});

test('pricing: per purchase unit or per what it holds', () => {
  const m = { last_net: 16, min_net: 14.4, max_net: 16, content_qty: 1.44, content_unit: 'm²', purchase_unit: 'ud', last_iva_estimado: false };
  assert.equal(precioPorUnidad(m, 'm2').basis, 'contenido');
  assert.equal(Math.round(precioPorUnidad(m, 'm²').net * 10000) / 10000, 11.1111);
  assert.equal(precioPorUnidad(m, 'ud').net, 16);
  assert.equal(precioPorUnidad(m, 'kg').falta, 'unidad');
  assert.equal(precioPorUnidad({ ...m, last_net: null }, 'm²').falta, 'sin_compras');
  assert.deepEqual(costeFila(m, 1, 10, 'm²'), { net: 12.2222, min: 11, max: 12.2222, unitNet: 11.1111, basis: 'contenido', ivaEstimado: false });
});

test('a receta row linked to the catalogue costs the partida per unit; a jefe sees no cost', async () => {
  const id = (await db.query("SELECT id FROM materiales WHERE supplier_code='12345678'")).rows[0].id;
  const cemento = (await db.query("SELECT id FROM materiales WHERE supplier_code='87654321'")).rows[0].id;
  // m² of the azulejo (content of a caja), with 10 % of merma: 16 € per caja of 1,44 m².
  let r = await R(admin).addMaterial('PA-010', { materialId: id, quantity: '1', wastePct: '10' });
  const row = r.materiales[0];
  assert.equal(row.unit, 'm²', 'the unit defaults to what the material holds');
  assert.equal(row.materialId, id);
  assert.equal(row.material.supplier.taxId, 'ES-B19753805');
  assert.equal(row.coste.net, 12.2222); assert.equal(row.coste.min, 11); assert.equal(row.coste.max, 12.2222);
  // The cement, per kg (25 kg per saco at 10 €): 0,5 kg → 0,2 €.
  r = await R(admin).addMaterial('PA-010', { materialId: cemento, quantity: '5', unit: 'kg' });
  assert.equal(r.materiales.find((x) => x.materialId === cemento).coste.net, 2);
  // A free-text row has no price and is counted apart.
  r = await R(admin).addMaterial('PA-010', { name: 'Separadores', unit: 'ud', quantity: '4' });
  assert.deepEqual(r.coste, { net: 14.22, min: 13, max: 14.22, conPrecio: 2, sinPrecio: 1, ivaEstimado: false });
  assert.equal(r.materiales.find((x) => x.name === 'Separadores').coste.falta, 'sin_enlace');
  await assert.rejects(R(admin).addMaterial('PA-010', { materialId: id, quantity: '1' }), { status: 409 });
  await assert.rejects(R(admin).addMaterial('PA-010', { materialId: id, quantity: '1', unit: 'kg', name: 'Otro' }), { status: 400 });
  const j = (await R(jefe).get('PA-010'));
  assert.equal(j.coste, undefined);
  assert.ok(j.materiales.every((x) => x.coste === undefined && x.material?.price === undefined));
  // Unlinking keeps the row as free text.
  r = await R(admin).updateMaterial('PA-010', row.id, { materialId: null });
  assert.equal(r.materiales.find((x) => x.id === row.id).materialId, null);
});

test('the same product with its code in the text and in the code column is one material', async () => {
  assert.equal(codigoEnTexto('SACO RAFIA 25KG 10983882'), '10983882');
  assert.equal(codigoEnTexto('SACO RAFIA 25KG'), null);
  assert.equal(codigoEnTexto('LOSETA 120X60 2026'), null, 'a short number is not a code');
  assert.equal(codigoEnTexto('10983882'), '10983882');
  const d2 = await doc('OB-DUP-2', '2026-11-19', 'Pagar', 'BRICOLAJE BRICOMAN, S.L.U.', 'ES-B19753805');
  const d3 = await doc('OB-DUP-3', '2026-12-03', 'Pagar', 'BRICOLAJE BRICOMAN, S.L.U.', 'ES-B19753805');
  await line(d2, 1, 'SACO RAFIA 25KG', 7, 1.1564, { code: '10983882', evidence: { unit: 'UNID.' } });
  // Printed with its code at the end of the text and none in the code column.
  await line(d3, 1, 'SACO RAFIA 25KG 10983882', 10, 1.653, { evidence: { unit: 'UNID.' } });
  await syncMateriales(pool);
  const rows = (await db.query("SELECT * FROM materiales WHERE supplier_code='10983882' OR name LIKE 'SACO RAFIA%'")).rows;
  assert.equal(rows.length, 1, 'one material');
  assert.equal(rows[0].purchases, 2); assert.equal(rows[0].identity, 'codigo:10983882');
  assert.equal(Number(rows[0].last_net), 0.1653);
});

test('legacy duplicates (a material with no code whose text ends in the code of another) are merged with their purchases and recipes', async () => {
  const sup = { key: 'B19753805', name: 'BRICOLAJE BRICOMAN, S.L.U.' };
  const ins = async (code, identity, name, extra = '') => (await db.query(`INSERT INTO materiales (supplier_key, supplier_name, supplier_code, identity, name, purchase_unit ${extra ? ', manual, content_qty, content_unit' : ''})
    VALUES ($1,$2,$3,$4,$5,'ud' ${extra ? ", '{content}', 25, 'kg'" : ''}) RETURNING id`, [sup.key, sup.name, code, identity, name])).rows[0].id;
  const coded = await ins('55550001', 'codigo:55550001', 'ARENA LAVADA 55550001');
  const dup = await ins(null, 'texto:arena lavada 55550001', 'ARENA LAVADA 55550001', 'manual');
  const lone = await ins(null, 'texto:grava fina 55550002', 'GRAVA FINA 55550002');
  const compra = (m, n) => db.query(`INSERT INTO material_compras (material_id, invoice_line_id, document_id, quantity, unit_net) VALUES ($1, gen_random_uuid(), gen_random_uuid(), $2, 2)`, [m, n]);
  await compra(coded, 1); await compra(dup, 2); await compra(lone, 3);
  await db.query("INSERT INTO partida_materiales (base_code, name, unit, quantity, material_id) VALUES ('PA-010','Arena','kg',1,$1)", [dup]);
  const c = await pool.connect();
  const r = await unirDuplicados(c);
  assert.equal(r.unidos, 1);
  assert.equal((await db.query('SELECT count(*)::int n FROM materiales WHERE id=$1', [dup])).rows[0].n, 0, 'the duplicate is gone');
  assert.equal((await db.query('SELECT count(*)::int n FROM material_compras WHERE material_id=$1', [coded])).rows[0].n, 2, 'its purchases moved');
  assert.equal((await db.query("SELECT material_id FROM partida_materiales WHERE base_code='PA-010' AND name='Arena'")).rows[0].material_id, coded, 'its recipe row moved');
  const t = (await db.query('SELECT * FROM materiales WHERE id=$1', [coded])).rows[0];
  assert.deepEqual(t.manual, ['content']); assert.equal(Number(t.content_qty), 25, 'a manual correction is not lost');
  const l = (await db.query('SELECT * FROM materiales WHERE id=$1', [lone])).rows[0];
  assert.equal(l.supplier_code, '55550002'); assert.equal(l.identity, 'codigo:55550002', 'with no twin it just takes its code');
  assert.equal((await unirDuplicados(c)).unidos, 0, 'idempotent');
  c.release();
});
