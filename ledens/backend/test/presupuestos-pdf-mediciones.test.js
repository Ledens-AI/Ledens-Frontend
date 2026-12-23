import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { readBudgetPdf, pdfDraft } from '../src/presupuestos/pdf.js';
import { agenteDraft } from '../src/presupuestos/agente.js';
import { PresupuestosService } from '../src/presupuestos/service.js';
// «Presupuesto y mediciones» as architects export it, with fictitious data:
// its chapters, codes, units and quantities are the budget's; the prices are
// Ledens's (the base de partidas), the architect's only a team note.

const BASE = [
  ['PA-200', 'CAT-011', 'Pintura', 'Pintura plástica lisa en paredes', 'Dos manos de pintura plástica lisa en paredes interiores.', 'm²', '12.10', 'SI', 'Pintura', 'pintar, pintura'],
  ['PA-026', 'CAT-005', 'Fontanería', 'Instalación de agua fría', 'Red de distribución de agua fría.', 'ml', '14', 'SI', 'Agua fría', 'agua fria, tuberia'],
].map(([code, cat, catName, name, def, unit, price, activa, sub, kw]) => ({ code, cat, catName, name, def, unit, price, activa, sub, kw }));

async function mediciones() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = (draw) => { const p = doc.addPage([595, 842]); draw((s, x, y) => p.drawText(s, { x, y, size: 7, font })); };
  const header = (t, y) => [['CÓDIGO', 53], ['RESUMEN', 152], ['UDS', 255], ['LONGITUD ANCHURA', 276], ['ALTURA', 352], ['PARCIALES', 383], ['CANTIDAD', 424], ['PRECIO', 469], ['IMPORTE', 511]].forEach(([s, x]) => t(s, x, y));
  page((t) => {
    header(t, 750);
    t('CAPÍTULO', 47, 734); t('PINTURA DE PRUEBA', 90, 729.6); t('01', 47, 725);
    t('01.01', 47, 710); t('m2', 90, 710); t('PINTURA PLÁSTICA LISA EN PAREDES', 105, 710);
    t('Dos manos de pintura plástica lisa en paredes interiores,', 90, 699);
    t('incluida la preparación del soporte.', 90, 691);
    t('Salón', 90, 678); t('1,00', 258, 678); t('10,00', 292, 678); t('2,50', 364, 678); t('25,00', 401, 678);
    t('(pared norte)', 90, 669);
    t('[Estudio Ficticio] [Calle Inventada 1]', 51, 52); t('Página 1 de 3', 398, 41);
  });
  page((t) => {
    header(t, 772);
    t('25,00', 439, 755); t('9,00', 481, 755); t('225,00', 516, 755);
    t('TOTAL CAPÍTULO 01 PINTURA DE PRUEBA', 45, 735); t('225,00', 510, 735);
    header(t, 700);
    t('CAPÍTULO', 47, 684); t('VARIOS', 90, 680); t('02', 47, 676);
    t('02.01', 47, 660); t('ud', 90, 660); t('GÁRGOLA DE COBRE EN PETO', 105, 660);
    t('Gárgola exterior de cobre.', 90, 649);
    t('2,00', 444, 636); t('1.100,00', 471, 636); t('2.200,00', 516, 636);
    t('TOTAL CAPÍTULO 02 VARIOS', 45, 615); t('2.200,00', 505, 615);
    t('TOTAL', 45, 595); t('2.425,00', 505, 595);
  });
  page((t) => {
    t('CÓDIGO', 60, 750); t('CANTIDAD', 106, 750); t('UD', 147, 750); t('RESUMEN', 279, 750); t('PRECIO', 424, 750); t('SUBTOTAL', 464, 750); t('IMPORTE', 512, 750);
    t('01.01', 45, 730); t('m2', 72, 730); t('PINTURA PLÁSTICA LISA EN PAREDES', 87, 730);
    t('01.01.01', 47, 710); t('0,200', 127, 710); t('h', 148, 710); t('Oficial', 179, 710); t('20,00', 440, 710); t('4,00', 531, 710);
  });
  return Buffer.from(await doc.save());
}

let db, pool, admin, jefe, cliente;
before(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  db = new PGlite();
  pool = { query: (...a) => db.query(...a), connect: async () => ({ query: (...a) => db.query(...a), release() {} }) };
  await db.exec(`CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL, name text, role text NOT NULL, email_verified boolean NOT NULL DEFAULT true, access_held boolean NOT NULL DEFAULT false, registered_at timestamptz DEFAULT now());
    CREATE TABLE audit_log(id bigint GENERATED ALWAYS AS IDENTITY, actor_id uuid REFERENCES users(id), actor_label text, action text, target_id uuid REFERENCES users(id), target_label text, detail text);
    CREATE SCHEMA ledens;
    CREATE TABLE ledens.work_categories(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source_id text, raw_id uuid, id_categoria text, name text);
    CREATE TABLE ledens.work_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source_id text, raw_id uuid, id_partida text, category_id uuid REFERENCES ledens.work_categories(id), categoria text, name text,
      definicion_partida text, unit_source text, sale_price_including_vat numeric, sale_price_excluding_vat numeric, incluye_materiales text, activa text, subcategoria text, palabrasclave text,
      observacionesagente text, rendimientovalidado text, observacionesplanificacion text, unit_id uuid);`);
  for (const m of ['020_presupuestos_cliente.sql', '021_presupuestos_precision.sql', '057_presupuesto_elecciones.sql', '023_invitaciones_cliente.sql', '025_presupuestos_dimpartida.sql', '033_presupuestos_proyecto.sql', '048_partidas_eliminadas.sql', '053_presupuestos_descuento.sql']) await db.exec(await fs.readFile(new URL('../src/db/migrations/' + m, import.meta.url), 'utf8'));
  for (const [code, name] of [...new Map(BASE.map((b) => [b.cat, b.catName]))]) await db.query('INSERT INTO ledens.work_categories(id_categoria,name) VALUES ($1,$2)', [code, name]);
  for (const b of BASE) {
    await db.query(`INSERT INTO ledens.work_items(id_partida,category_id,categoria,name,definicion_partida,unit_source,sale_price_including_vat,sale_price_excluding_vat,activa,subcategoria,palabrasclave)
      SELECT $1,id,$3,$4,$5,$6,$7,$7::numeric/1.21,$8,$9,$10 FROM ledens.work_categories WHERE id_categoria=$2`, [b.code, b.cat, b.catName, b.name, b.def, b.unit, b.price, b.activa, b.sub, b.kw]);
  }
  [admin, jefe, cliente] = (await db.query(`INSERT INTO users(email,name,role) VALUES ('a@med.test','Admin','admin'),('j@med.test','Jefe','jefe'),('c@med.test','Cliente','client') RETURNING id,email,name,role`)).rows;
});
after(() => db?.close());

test('chapters, codes, units, quantities and descriptions as written; the descompuestos are not read', async () => {
  const b = await readBudgetPdf(await mediciones());
  assert.deepEqual(b.chapters.map((c) => [c.name, c.items.map((i) => [i.code, i.unit, i.quantity, i.unitPrice])]), [
    ['PINTURA DE PRUEBA', [['01.01', 'm2', 25, 9]]], ['VARIOS', [['02.01', 'ud', 2, 1100]]]]);
  assert.equal(b.chapters[0].items[0].description, 'Dos manos de pintura plástica lisa en paredes interiores, incluida la preparación del soporte.');
  assert.deepEqual([b.totalDocument, b.pricesIncludeVat, b.warnings], [2425, false, []]);
});

test("the draft carries Ledens's prices, the architect's only as a note, and can be saved", async () => {
  const d = await pdfDraft(jefe, await mediciones(), { db: pool });
  const [pintura] = d.chapters[0].items;
  const [gargola] = d.chapters[1].items;
  assert.deepEqual([pintura.baseCode, pintura.unitPrice, pintura.check], ['PA-200', '10', false], 'the base price, not the 9,00 of the document');
  assert.match(pintura.annotations[0].text, /Referencia del arquitecto: 9,00 € por m2, 225,00 €/);
  assert.deepEqual([gargola.baseCode, gargola.unitPrice, gargola.check], [null, '0', true]);
  assert.match(gargola.annotations[0].text, /1\.100,00 €.*Falta nuestro precio/);
  assert.equal(gargola.proposal.priceInclVat, null, "a new partida never takes the architect's price");
  assert.match(d.warnings[0], /1 partidas no tienen precio nuestro/);
  assert.equal(d.totalDocument, '2425.00');
  const saved = await new PresupuestosService(pool, jefe).create({ ...d, title: 'Obra de prueba', clientId: cliente.id });
  assert.equal(saved.version.total, (250 * 1.21).toFixed(2));
});

test("the visit agent keeps the document's chapters and quantities; the model only reviews and compares", async () => {
  const seen = [];
  const answers = {
    registrar_revision: { resumen: 'Revisado', lineas: [{ codigo: '02.01', estado: 'condicionada', nota: 'Depende de la cata.' }] },
    informar_lineas: { lineas: [{ linea: 1, similares: [{ codigo: 'PA-200', parecido: 'igual', motivo: 'Misma pintura' }] }, { linea: 2, similares: [] }] },
  };
  const anthropic = { messages: { stream: (body) => ({ finalMessage: async () => { seen.push(body.tools[0].name);
    return { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: body.tools[0].name, input: answers[body.tools[0].name] }] }; } }) } };
  const file = { name: 'mediciones.pdf', mime: 'application/pdf', dataBase64: (await mediciones()).toString('base64') };
  const d = await agenteDraft(jefe, { notes: 'prepara el presupuesto', files: [file] }, { db: pool, anthropic });
  assert.deepEqual(seen, ['registrar_revision', 'informar_lineas']);
  assert.deepEqual(d.chapters.map((c) => [c.name, c.items.map((i) => [i.code, i.quantity, i.unitPrice, i.kind])]), [
    ['PINTURA DE PRUEBA', [['01.01', '25', '10', 'confirmada']]], ['VARIOS', [['02.01', '2', '0', 'condicionada']]]]);
  assert.match(d.chapters[1].items[0].annotations.map((a) => a.text).join(' '), /arquitecto: 1\.100,00 €.*Depende de la cata/);
  assert.match(d.warnings[0], /leídos de «mediciones.pdf»/);
});
