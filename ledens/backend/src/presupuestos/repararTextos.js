import { audit } from '../db/audit.js';
import { getStorage } from '../obras/storage.js';
import { readBudgetPdf } from './pdf.js';
import { bytes, norm, restores, sameQty } from './repararNombres.js';

// Restores the names and descriptions of partidas read from a budget PDF whose
// cells are aligned to the top (a spreadsheet exported to PDF). The old reader
// gave each text line to the partida whose figures were nearest, and each
// piece of text to the column whose header centre was nearest: the last lines
// of a long description went to the next partida, a short last line
// («pared lisa.») became part of a name, and a name line that ran up to the
// description was swallowed by it (Gracia, El Palo, Dec 2026). The PDF kept as
// a document of the obra is read twice — as the old reader did (`legacy`) and
// as today's does. A stored line is paired with a partida of the PDF by its
// quantity and its name, which must be exactly what one of the two readings
// gave (with the same description too when that is not enough); its name is
// then replaced only when it is exactly the old reading's, and its description
// when it is the old reading's or a part of it with its words in order, and
// today's reading says something else. Text the team wrote is never touched. Each correction is audited. Runs once at startup
// (mantenimientos) and from the CLI (`npm run presupuestos -- reparar-textos
// [--simular]`).
export const JOB = 'textos-partida-pdf-2';
// Both readings of a PDF, item by item; null when it is not a budget, its
// cells are not top-aligned, or the two do not list the same partidas (then
// nothing can be paired safely).
async function readings(buffer) {
  let before, now;
  try { [before, now] = [await readBudgetPdf(buffer, { legacy: true }), await readBudgetPdf(buffer)]; } catch { return null; }
  // Only tables whose cells start at the top, what the old reading got wrong
  // most: any other PDF keeps what the team already reviewed.
  if (!now.topAligned) return null;
  const a = before.chapters.flatMap((c) => c.items), b = now.chapters.flatMap((c) => c.items);
  if (a.length !== b.length || a.some((x, i) => !sameQty(x.quantity, b[i].quantity))) return null;
  return a.map((old, i) => ({ old: texts(old), now: texts(b[i]), quantity: old.quantity }));
}
// As the editor saved them (pdfDraft): name ≤ 300, description ≤ 4000.
const texts = (i) => ({ name: i.name.slice(0, 300), description: (i.description || '').slice(0, 4000) });
const same = (x, y) => norm(x) === norm(y);
// A document whose file is gone stays gone: it is skipped. Any other storage
// error (a timeout, a permission) is retried at the next start.
const missing = (e) => e?.code === 'ENOENT' || e?.statusCode === 404 || e?.code === 'BlobNotFound';
const changed = (p) => !same(p.old.name, p.now.name) || !same(p.old.description, p.now.description);

export async function repararTextosDesdePdf(pool, { storage = getStorage(), simulate = false, log = console.log } = {}) {
  const out = { pdfs: 0, leidos: 0, cambios: [], fallidos: [] };
  if (!storage) { log('[reparar-textos] sin almacenamiento de archivos de obra: nada que releer'); return out; }
  const files = (await pool.query(`SELECT a.id, a.presupuesto_id obra_id, a.storage_key, a.original_name FROM obra_archivos a
                                   WHERE a.kind = 'documento' AND a.deleted_at IS NULL ORDER BY a.uploaded_at`)).rows;
  for (const f of files) {
    out.pdfs++;
    let buffer;
    try { buffer = await bytes(storage, f.storage_key); } catch (e) {
      if (missing(e)) { log(`[reparar-textos] «${f.original_name}» ya no está en el almacenamiento: se omite`); continue; }
      out.fallidos.push(f.original_name); log(`[reparar-textos] no se pudo descargar «${f.original_name}»: ${e.message}`); continue;
    }
    const pairs = await readings(buffer); // null: not a budget, not top-aligned or unreadable
    if (!pairs) continue;
    out.leidos++;
    if (!pairs.some(changed)) continue; // read the same both ways: nothing was misplaced
    const lines = (await pool.query(`SELECT pp.id, pp.name, pp.description, pp.quantity, p.ref FROM presupuesto_partidas pp
                                     JOIN presupuesto_versiones v ON v.id = pp.version_id JOIN presupuestos p ON p.id = v.presupuesto_id
                                     WHERE coalesce(p.parent_id, p.id) = $1 ORDER BY p.ref, v.number, pp.position`, [f.obra_id])).rows;
    for (const l of lines) {
      const desc = l.description || '';
      let hits = pairs.filter((p) => sameQty(p.quantity, l.quantity) && (same(l.name, p.old.name) || same(l.name, p.now.name)));
      if (hits.length > 1) hits = hits.filter((p) => same(desc, p.old.description) || same(desc, p.now.description));
      // No partida, or two of the PDF that the stored line could be: left alone.
      if (new Set(hits.map((p) => `${p.now.name}\u0000${p.now.description}`)).size !== 1 || !changed(hits[0])) continue;
      const { old, now } = hits[0];
      const name = same(l.name, old.name) && !same(l.name, now.name) ? now.name : null;
      const describe = (same(desc, old.description) || restores(desc, old.description)) && !same(desc, now.description);
      const nowDesc = now.description;
      if (!name && !describe) continue;
      out.cambios.push({ id: l.id, ref: l.ref, from: l.name, to: name || l.name, description: describe });
      if (simulate) continue;
      await pool.query(`UPDATE presupuesto_partidas SET name = coalesce($2, name), description = CASE WHEN $3 THEN $4 ELSE description END WHERE id = $1`,
        [l.id, name, describe, nowDesc || null]);
      await audit({ actor: { label: 'Sistema (relectura del PDF)' }, action: 'Partida corregida desde el PDF', target: { label: l.ref },
        detail: `«${l.name}» → «${name || l.name}»${describe ? ' (y su descripción)' : ''} · releído de «${f.original_name}»` }, pool);
    }
  }
  log(`[reparar-textos] ${out.pdfs} PDF, ${out.leidos} presupuestos leídos, ${out.cambios.length} partidas ${simulate ? 'por corregir' : 'corregidas'}`);
  for (const c of out.cambios) log(`  ${c.ref}: «${c.from}» → «${c.to}»${c.description ? ' (+ descripción)' : ''}`);
  // Not done while a PDF could not be read from storage: the next start tries
  // again (what was corrected no longer matches the old reading, so nothing is
  // corrected or audited twice).
  if (out.fallidos.length) throw new Error(`no se pudieron descargar ${out.fallidos.length} PDF de obra (${out.fallidos.join(', ')})`);
  return out;
}

// Once per database, at startup, after nombres-partida-pdf-1 (never blocks the
// API: errors are logged and the job is retried at the next start). The lock
// keeps two replicas starting together from correcting and auditing twice.
export async function runRepararTextosOnce(pool, options = {}) {
  const c = await pool.connect();
  try {
    if (!(await c.query('SELECT pg_try_advisory_lock(hashtext($1)) ok', [JOB])).rows[0].ok) return;
    try {
      if ((await pool.query('SELECT 1 FROM mantenimientos WHERE name = $1', [JOB])).rows.length) return;
      const r = await repararTextosDesdePdf(pool, options);
      await pool.query('INSERT INTO mantenimientos (name, detail) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING', [JOB, `${r.cambios.length} partidas corregidas de ${r.leidos} PDF`]);
    } finally {
      await c.query('SELECT pg_advisory_unlock(hashtext($1))', [JOB]);
    }
  } finally {
    c.release();
  }
}
