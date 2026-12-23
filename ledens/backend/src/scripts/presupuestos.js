import fs from 'node:fs/promises';
import { getPool, closePool } from '../db/pool.js';
import { importApproved } from '../presupuestos/import.js';
import { repararNombresDesdePdf } from '../presupuestos/repararNombres.js';
import { repararTextosDesdePdf } from '../presupuestos/repararTextos.js';
import { seedRecetas } from '../presupuestos/recetasIniciales.js';

// Operator tool: loads an already-approved presupuesto (with its progress so
// far) as an obra en curso. Run it where DATABASE_URL points at the right
// database — in production, inside the Container App, with the file on the
// /data share (delete it afterwards: it carries client data):
//   az containerapp exec -g rg-ledens -n ledens-backend --command "npm run presupuestos -- importar /data/importar/obra.json"
//
// File (JSON): { clientEmail, jefeEmail?, title, address?, vatRate (21),
//   pricesIncludeVat (bool), offeredOn, startDate, endDate? (AAAA-MM-DD),
//   notes?, discount? ({ type: 'porcentaje' | 'importe', value, concept? };
//   an importe is without VAT), source?, chapters: [{ name, items: [{ code?, unit, name,
//   description?, quantity, unitPrice, kind? (confirmada…), progress (0–1),
//   progressNote? }] }] }
// The client (and jefe) accounts must exist: `npm run users -- create …`.
// `reparar-nombres [--simular]`: re-reads the budget PDFs kept in obras and
// restores partida names the old PDF reader cut (repararNombres.js).
// `reparar-textos [--simular]`: same, for the names and descriptions it
// misplaced in tables whose cells start at the top (repararTextos.js).
// `recetas-iniciales [--simular]`: first herramientas and materiales, by rule,
// for the partidas of the base that have none yet (recetasIniciales.js) — e.g.
// partidas brought in by the accounting import after the startup job ran.
const USAGE = 'Uso: npm run presupuestos -- importar <fichero.json> | reparar-nombres [--simular] | reparar-textos [--simular] | recetas-iniciales [--simular]';

const [command, file] = process.argv.slice(2);
try {
  if (command === 'recetas-iniciales') {
    const r = await seedRecetas(getPool(), { simulate: file === '--simular', actorLabel: 'Sistema (consola)' });
    console.log(`${r.conReceta} de ${r.partidas} partidas sin receta ${file === '--simular' ? 'recibirían' : 'reciben'} una inicial (${r.herramientas} herramientas, ${r.materiales} materiales). Sin regla: ${r.sinRegla.join(', ') || 'ninguna'}`);
  } else if (command === 'reparar-nombres') {
    await repararNombresDesdePdf(getPool(), { simulate: file === '--simular' });
  } else if (command === 'reparar-textos') {
    await repararTextosDesdePdf(getPool(), { simulate: file === '--simular' });
  } else {
    if (command !== 'importar' || !file) throw new Error(USAGE);
    const data = JSON.parse(await fs.readFile(file, 'utf8'));
    const r = await importApproved(getPool(), data);
    console.log(`Importado ${r.ref}: ${r.lines} partidas, ${r.declared} con avance.`);
  }
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await closePool();
}
