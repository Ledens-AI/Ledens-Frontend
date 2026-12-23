import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PresupuestosService } from '../src/presupuestos/service.js';
import { folderStorage } from '../src/obras/storage.js';
import { readBudgetPdf } from '../src/presupuestos/pdf.js';
import { repararTextosDesdePdf, runRepararTextosOnce } from '../src/presupuestos/repararTextos.js';
import { celdasArriba, celdasCentradas, PARTIDAS_CELDAS_ARRIBA, PARTIDAS_CELDAS_CENTRADAS } from './fixtures/pdf-celdas-arriba.js';
import { capituloEnDosLineas } from './fixtures/pdf-capitulo-en-dos-lineas.js';
// A budget PDF whose cells are aligned to the top (Gracia, El Palo): read as
// the PDF says, and the names and descriptions the old reader misplaced
// restored from the PDF kept in the obra, on PGlite with a fictitious PDF.
let db, pool, admin, cliente, obra, dir, storage, pdf;
const migration = (m) => fs.readFile(new URL('../src/db/migrations/' + m, import.meta.url), 'utf8');
const flat = (b) => b.chapters.flatMap((c) => c.items).map((i) => [i.code, i.name, i.description]);
const stored = async () => (await db.query(`SELECT pp.code, pp.name, pp.description FROM presupuesto_partidas pp JOIN presupuesto_capitulos c ON c.id = pp.capitulo_id
                                            ORDER BY c.position, pp.position`)).rows.map((r) => [r.code, r.name, r.description]);

before(async () => {
  pdf = await celdasArriba();
  const { PGlite } = await import('@electric-sql/pglite');
  db = new PGlite();
  pool = { query: (...a) => db.query(...a), connect: async () => ({ query: (...a) => db.query(...a), release() {} }) };
  await db.exec(`CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL, name text, role text NOT NULL,
    email_verified boolean NOT NULL DEFAULT false, access_held boolean NOT NULL DEFAULT false, registered_at timestamptz);
    CREATE TABLE audit_log(id bigint GENERATED ALWAYS AS IDENTITY, at timestamptz NOT NULL DEFAULT now(), actor_id uuid REFERENCES users(id), actor_label text NOT NULL, action text NOT NULL,
      target_id uuid REFERENCES users(id), target_label text, detail text);
    CREATE SCHEMA ledens;
    CREATE TABLE ledens.project_statuses (id uuid PRIMARY KEY, code text NOT NULL UNIQUE, name text NOT NULL);
    CREATE TABLE ledens.projects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source_id text UNIQUE, raw_id uuid UNIQUE,
      project_id text, name text, customer_name_source text, salesman text, address text, start_date date, municipio text,
      provincia text, customer_id uuid, status_id uuid REFERENCES ledens.project_statuses (id), end_date date);`);
  for (const m of ['020_presupuestos_cliente.sql', '021_presupuestos_precision.sql', '057_presupuesto_elecciones.sql', '022_obra_archivos.sql', '023_invitaciones_cliente.sql', '025_presupuestos_dimpartida.sql', '033_presupuestos_proyecto.sql', '041_mantenimientos.sql', '048_partidas_eliminadas.sql', '053_presupuestos_descuento.sql']) await db.exec(await migration(m));
  [admin, cliente] = (await db.query(`INSERT INTO users(email,name,role) VALUES ('admin@t.test','Admin','admin'),('cliente@t.test','Cliente','client') RETURNING id,email,name,role`)).rows;
  // As the old reader saved it, through the editor (pdfDraft: name ≤ 300, description ≤ 4000).
  const old = await readBudgetPdf(pdf, { legacy: true });
  const chapters = old.chapters.map((c) => ({ name: c.name, items: c.items.map((i) => ({ code: i.code || '', name: i.name, description: i.description || '',
    unit: i.unit, quantity: String(i.quantity), unitPrice: String(i.unitPrice) })) }));
  obra = (await new PresupuestosService(pool, admin).create({ title: 'Reforma', vatRate: '21', clientId: cliente.id, jefeId: admin.id, chapters })).id;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'reparar-textos-'));
  storage = folderStorage(dir);
  const docs = [['00000000-0000-4000-8000-000000000001', pdf, 'Presupuesto.pdf'], ['00000000-0000-4000-8000-000000000002', await capituloEnDosLineas(), 'Otro.pdf'],
    ['00000000-0000-4000-8000-000000000003', await celdasCentradas(), 'Centrado.pdf']];
  for (const [id, bytes, name] of docs) {
    await storage.put(`${obra}/${id}`, bytes, 'application/pdf');
    await db.query(`INSERT INTO obra_archivos (id, presupuesto_id, kind, storage_key, mime, size_bytes, sha256, original_name, taken_on, uploaded_by)
                    VALUES ($1,$2,'documento',$3,'application/pdf',1,$4,$5,'2026-12-01',$6)`, [id, obra, `${obra}/${id}`, id.slice(-1).repeat(64), name, admin.id]);
  }
});
after(async () => { await db?.close(); if (dir) await fs.rm(dir, { recursive: true, force: true }); });

test('top-aligned cells: every line of a cell belongs to the partida above, and to the column its text starts in', async () => {
  const now = await readBudgetPdf(pdf);
  assert.equal(now.topAligned, true);
  assert.deepEqual(flat(now), PARTIDAS_CELDAS_ARRIBA);
  assert.deepEqual(now.chapters.map((c) => c.name), ['Demoliciones', 'Electricidad']);
  // What the old reading made of it: the reason for the repair.
  const old = flat(await readBudgetPdf(pdf, { legacy: true }));
  assert.equal(old[1][1].startsWith('pared lisa.'), true, '«pared lisa.» went to the next partida, as its name');
  assert.equal(old[2][1], 'Instalación eléctrica en cocina (horno, vitrocerámica y', '«campana)» was lost in the code column');
  // A table whose cells are centred on their figures is still read by proximity.
  assert.equal((await readBudgetPdf(await capituloEnDosLineas())).topAligned, undefined);
});

test('cells centred on their figures are not taken for top-aligned when the first partida of each chapter fits on one line', async () => {
  const centred = await celdasCentradas();
  const now = await readBudgetPdf(centred);
  assert.equal(now.topAligned, undefined, 'a three-line name has a line above its figures as far as the one below');
  assert.deepEqual(flat(now), PARTIDAS_CELDAS_CENTRADAS);
  assert.deepEqual(flat(await readBudgetPdf(centred, { legacy: true })), PARTIDAS_CELDAS_CENTRADAS, 'read exactly as before');
});

test('a PDF that cannot be downloaded leaves the repair for the next start; one that is gone is skipped', async () => {
  const before = await stored();
  const failing = (fail) => ({ ...storage, async get(key) { const e = fail(key); if (e) throw e; return storage.get(key); } });
  const flaky = failing((key) => key.endsWith('1') && Object.assign(new Error('timeout'), { statusCode: 503 }));
  await assert.rejects(runRepararTextosOnce(pool, { storage: flaky, log: () => {} }), /no se pudieron descargar 1 PDF de obra \(Presupuesto\.pdf\)/);
  assert.equal((await db.query("SELECT count(*)::int n FROM mantenimientos WHERE name = 'textos-partida-pdf-2'")).rows[0].n, 0, 'not marked as done');
  assert.deepEqual(await stored(), before);
  const gone = failing((key) => key.endsWith('2') && Object.assign(new Error('no such file'), { code: 'ENOENT' }));
  const sim = await repararTextosDesdePdf(pool, { storage: gone, simulate: true, log: () => {} });
  assert.deepEqual([sim.leidos, sim.cambios.length, sim.fallidos], [1, 3, []]); // the team has not edited the third one yet
});

test('names and descriptions are restored from the obra PDF, once, audited, and what the team wrote stays', async () => {
  await db.query(`UPDATE presupuesto_partidas SET name = 'Instalación de enchufes de cocina' WHERE quantity = 6`); // written by the team
  const sim = await repararTextosDesdePdf(pool, { storage, simulate: true, log: () => {} });
  assert.equal(sim.leidos, 1, 'the centred PDFs are not re-read');
  assert.equal(sim.cambios.length, 2);
  assert.notDeepEqual(await stored(), PARTIDAS_CELDAS_ARRIBA, 'simulating changes nothing');

  await runRepararTextosOnce(pool, { storage, log: () => {} });
  const [a, b, c, d] = await stored();
  assert.deepEqual([a, b, d], [PARTIDAS_CELDAS_ARRIBA[0], PARTIDAS_CELDAS_ARRIBA[1], PARTIDAS_CELDAS_ARRIBA[3]]);
  assert.deepEqual(c, ['SIN PARTIDA', 'Instalación de enchufes de cocina', 'Puntos de toma de corriente para los electrodomésticos, con cajas y cableado.']);
  const log = (await db.query("SELECT detail FROM audit_log WHERE action = 'Partida corregida desde el PDF' ORDER BY id")).rows.map((r) => r.detail);
  assert.equal(log.length, 2);
  assert.equal(log[0], '«Demolición de alicatado de paredes de la cocina y el lavadero» → «Demolición de alicatado de paredes de la cocina y el lavadero» (y su descripción) · releído de «Presupuesto.pdf»');
  assert.match(log[1], /^«pared lisa\. Adecuación local.*» → «Adecuación local de tomas de agua fría y caliente para aparato sanitario» \(y su descripción\) · releído de «Presupuesto\.pdf»$/);
  assert.equal((await db.query("SELECT count(*)::int n FROM mantenimientos WHERE name = 'textos-partida-pdf-2'")).rows[0].n, 1);

  await db.query(`UPDATE presupuesto_partidas SET description = 'con desplazamiento máximo de 1 m.' WHERE code = 'PA-157'`);
  await runRepararTextosOnce(pool, { storage, log: () => {} });
  assert.equal((await db.query(`SELECT description FROM presupuesto_partidas WHERE code = 'PA-157'`)).rows[0].description, 'con desplazamiento máximo de 1 m.', 'runs only once');
});
