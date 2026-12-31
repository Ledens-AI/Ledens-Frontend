import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import express from 'express';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PresupuestosService } from '../src/presupuestos/service.js';
import { presupuestoPdf, num, plain } from '../src/presupuestos/presupuestoPdf.js';
import { euros } from '../src/facturas/pdf.js';
import { createPresupuestosRouter } from '../src/routes/presupuestos.js';
// El PDF de un presupuesto en el formato de Ledens (src/presupuestos/presupuestoPdf.js):
// lo descarga el equipo de la obra para enviárselo al cliente. Sobre PGlite.
let db, pool, admin, jefe, otroJefe, cliente;
const as = (u) => new PresupuestosService(pool, u);
const line = (name, quantity, unitPrice, extra = {}) => ({ name, unit: 'ud', quantity, unitPrice, ...extra });
const textOf = async (bytes) => {
  const pdf = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: true }).promise;
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n++) pages.push((await (await pdf.getPage(n)).getTextContent()).items.map((i) => i.str).join(' '));
  return pages;
};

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
    ('a@pdf.test','Admin','admin'),('j@pdf.test','Jefe','jefe'),('j2@pdf.test','Otro Jefe','jefe'),('c@pdf.test','Cliente Prueba','client') RETURNING id,email,name,role`)).rows;
});
after(() => db?.close());

test('Spanish numbers and file names', () => {
  assert.equal(num('1234567.5', 0, 3), '1.234.567,5');
  assert.equal(num('55', 0, 3), '55');
  assert.equal(num('11.570248', 2, 4), '11,5702');
  assert.equal(num('420', 2, 4), '420,00');
  assert.equal(plain('Ampliación de Concepción – Vélez / Málaga'), 'Ampliacion_de_Concepcion_Velez_Malaga');
});

test('the team prints the draft of an ampliación: client, chapters, lines, discount, VAT and conditions', async () => {
  let obra = await as(jefe).create({ title: 'Reforma Vélez', clientId: cliente.id, jefeId: jefe.id, vatRate: '10', chapters: [{ name: 'Base', items: [line('Demolición', '1', '100')] }] });
  obra = await as(admin).approveOnBehalf(obra.id, { versionId: obra.version.id, reason: 'Firmado' });
  const a = await as(jefe).create({ title: 'Ampliación de Reforma Vélez', address: 'Calle Larios 12, Málaga', parentId: obra.id, vatRate: '10', notes: 'No incluye permisos ni tasas.',
    discount: { type: 'porcentaje', value: '10', concept: 'Pronto pago' },
    chapters: [{ name: 'Fontanería', items: [line('Instalación de agua fría', '55', '11.570248', { code: 'PA-026', unit: 'ml', description: 'Red multicapa.', baseCode: 'PA-026', annotations: [{ type: 'nota', text: 'SOLO EQUIPO' }] }),
      line('Plato de ducha', '1', '420', { kind: 'opcion' })] }] });
  const doc = await as(jefe).forPdf(a.id);
  const bytes = await presupuestoPdf(doc, { now: new Date('2026-12-15T10:00:00Z') });
  assert.equal(Buffer.from(bytes).subarray(0, 5).toString(), '%PDF-');
  assert.equal((await PDFDocument.load(bytes)).getPageCount(), 1);
  const [t] = await textOf(bytes);
  for (const s of ['PRESUPUESTO', a.ref, 'Versión 1', '15/12/2026', 'Cliente Prueba', 'Calle Larios 12, Málaga', `${obra.ref} · Reforma Vélez`, 'Fontanería', 'PA-026', 'Instalación de agua fría', 'Red multicapa.',
    '55', '11,5702', 'Plato de ducha', 'Opcional', 'Pronto pago', 'Base imponible', 'IVA (10 %)', 'Total presupuesto', 'No incluye permisos ni tasas.', 'Sociedad Inversora Navarro Robinson SL']) {
    assert.ok(t.includes(s), `falta «${s}»`);
  }
  assert.ok(!t.includes('SOLO EQUIPO'), 'nothing internal (annotations) reaches the client');
  // The figures are the server's own: line amount, discount, base, VAT and total.
  const v = doc.version;
  for (const s of [euros(doc.version.chapters[0].items[0].amount), euros(v.subtotal), `-${euros(v.discount.amount)}`, euros(v.base), euros(v.vat), euros(v.total)]) assert.ok(t.includes(s), `falta ${s}`);
});

test('a long budget flows over several pages with its table header and page numbers; odd characters never break it', async () => {
  const many = Array.from({ length: 60 }, (_, i) => line(`Partida ${i + 1} 😀 ${'nombre largo '.repeat(8)}`, String(i + 1), '12.5', { description: 'Descripción extensa. '.repeat(40) }));
  const d = await as(jefe).create({ title: 'Obra enorme 😀', clientId: cliente.id, jefeId: jefe.id, vatRate: '21', notes: 'Condición larga. '.repeat(250), chapters: [{ name: 'Todo', items: many }] });
  const bytes = await presupuestoPdf(await as(jefe).forPdf(d.id));
  const pages = await textOf(bytes);
  assert.ok(pages.length > 3);
  pages.forEach((t, i) => assert.ok(t.includes(`Página ${i + 1} de ${pages.length}`)));
  assert.ok(pages[1].includes('Partida y descripción'), 'the table header repeats on the continuation pages');
  assert.ok(pages.some((t) => t.includes('Total presupuesto')));
});

test('only the team of that presupuesto prints it; a client, or another jefe, cannot', async () => {
  const d = await as(jefe).create({ title: 'Privada', clientId: cliente.id, jefeId: jefe.id, vatRate: '21', chapters: [{ name: 'C', items: [line('X', '1', '10')] }] });
  await assert.rejects(as(otroJefe).forPdf(d.id), { status: 404 }); // not even visible to him
  await as(jefe).send(d.id);
  await assert.rejects(as(cliente).forPdf(d.id), { status: 403 });
  assert.equal((await as(admin).forPdf(d.id)).id, d.id);
  await assert.rejects(as(jefe).forPdf(d.id, { versionId: '00000000-0000-4000-8000-000000000000' }), { status: 404 });
});

test('GET /api/presupuestos/:id/pdf downloads the PDF of a version for the team, and nobody else', async () => {
  const users = Object.fromEntries([admin, jefe, otroJefe, cliente].map((u) => [u.id, u]));
  const app = express();
  app.use('/api/presupuestos', createPresupuestosRouter({ pool, ocr: null, origin: 'https://ledens.test',
    authenticate: (req, _res, next) => { req.user = { ...users[req.get('x-test-user')] }; next(); }, findUser: async () => null }));
  const srv = app.listen(0, '127.0.0.1'); await new Promise((r) => srv.once('listening', r));
  const base = `http://127.0.0.1:${srv.address().port}/api/presupuestos`;
  try {
    const d = await as(jefe).create({ title: 'Cocina Vélez', clientId: cliente.id, jefeId: jefe.id, vatRate: '21', chapters: [{ name: 'C', items: [line('Muebles', '1', '600')] }] });
    const get = (who, id = d.id, q = '') => fetch(`${base}/${id}/pdf${q}`, { headers: { 'x-test-user': who.id } });
    const r = await get(jefe);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'application/pdf');
    assert.match(r.headers.get('content-disposition'), /^attachment; filename="Presupuesto_[^"]+_v1_Cocina_Velez\.pdf"/);
    assert.equal(r.headers.get('cache-control'), 'private, no-store');
    assert.equal(Buffer.from(await r.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
    assert.equal((await get(admin, d.id, `?version=${d.version.id}`)).status, 200);
    assert.equal((await get(cliente)).status, 404, 'a draft is not even visible to the client');
    assert.equal((await get(otroJefe)).status, 404);
    assert.equal((await get(jefe, 'no-es-un-id')).status, 404);
  } finally { srv.close(); }
});

// A stand-in translator: «EN: …» of every text, so what was translated shows.
const fakeTranslator = { translate: async (texts) => texts.map((t) => ({ text: `EN: ${t}`, from: 'es' })) };

test('?lang=en prints it in English: texts, labels, dates and figures; without a full translation there is no PDF', async () => {
  await db.exec(await fs.readFile(new URL('../src/db/migrations/032_traducciones_presupuesto.sql', import.meta.url), 'utf8'));
  await db.exec(await fs.readFile(new URL('../src/db/migrations/045_traducciones_presupuesto_es.sql', import.meta.url), 'utf8'));
  const serve = async (translator) => {
    const app = express();
    app.use('/api/presupuestos', createPresupuestosRouter({ pool, ocr: null, translator, origin: 'https://ledens.test',
      authenticate: (req, _res, next) => { req.user = { ...jefe }; next(); }, findUser: async () => null }));
    const srv = app.listen(0, '127.0.0.1'); await new Promise((r) => srv.once('listening', r));
    return { srv, url: `http://127.0.0.1:${srv.address().port}/api/presupuestos` };
  };
  const d = await as(jefe).create({ title: 'Baño principal', clientId: cliente.id, jefeId: jefe.id, vatRate: '10', notes: 'No incluye tasas.',
    discount: { type: 'porcentaje', value: '10', concept: 'Pronto pago' },
    chapters: [{ name: 'Fontanería', items: [line('Plato de ducha', '2', '1234.5', { description: 'De resina.' })] }] });
  const ok = await serve(fakeTranslator), none = await serve(null);
  try {
    const failed = await fetch(`${none.url}/${d.id}/pdf?lang=en`);
    assert.equal(failed.status, 503);
    assert.match((await failed.json()).error, /traducir/);

    const r = await fetch(`${ok.url}/${d.id}/pdf?lang=en`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-disposition'), /filename="Quote_[^"]+_v1_EN_Bano_principal\.pdf"/);
    const [t] = await textOf(Buffer.from(await r.arrayBuffer()));
    for (const s of ['QUOTE', 'Item and description', 'EN: Baño principal', 'EN: Fontanería', 'EN: Plato de ducha', 'EN: De resina.', 'unit', '1,234.50', '€2,469.00',
      'Items subtotal', 'Discount (EN: Pronto pago) 10%', 'Taxable base', 'VAT (10%)', 'Total incl. VAT', 'Terms and exclusions', 'EN: No incluye tasas.', 'Page 1 of 1']) {
      assert.ok(t.includes(s), `missing «${s}» in ${t}`);
    }
    for (const s of ['PRESUPUESTO', 'Base imponible', 'Condiciones y exclusiones']) assert.ok(!t.includes(s), `still in Spanish: ${s}`);

    const [es] = await textOf(Buffer.from(await (await fetch(`${ok.url}/${d.id}/pdf`)).arrayBuffer()));
    assert.ok(es.includes('PRESUPUESTO') && es.includes('Plato de ducha') && !es.includes('EN: '));
  } finally { ok.srv.close(); none.srv.close(); }
});
