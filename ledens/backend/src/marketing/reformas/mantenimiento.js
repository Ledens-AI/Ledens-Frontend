// Tareas de fondo del CRM de reformas: importar leads.jsonl, reponer los avisos que no llegaron a la cola y
// vigilar lo que queda atascado. Todo es idempotente: puede repetirse y correr en varias réplicas a la vez.
import { importLeads } from './importar.js';

export const EVERY_MS = 5 * 60_000;
/** Un aviso sin entregar pasado este tiempo se considera atascado (el envío reintenta cada 15 minutos). */
export const STUCK_AFTER_MS = 60 * 60_000;

// Toda solicitud que debe avisar (las importadas como histórico, no) y no tiene fila en la cola. La cola no
// se purga, así que la falta de fila significa que el aviso nunca se encoló.
const MISSING = `FROM marketing.reform_leads l WHERE l.intake <> 'historico'
  AND NOT EXISTS (SELECT 1 FROM ledens.transaction_alerts a WHERE a.event_key = 'reform_lead:' || l.id::text)`;

/** Encola los avisos que faltan; `event_key` único impide repetirlos. Devuelve cuántos encoló. */
export async function reconcileAlerts(pool, { limit = 500 } = {}) {
  const { rows } = await pool.query(
    `INSERT INTO ledens.transaction_alerts (event_key, event_type, status, payload)
     SELECT 'reform_lead:' || l.id::text, 'reform_lead', 'reform_lead', jsonb_build_object('lead_id', l.id)
     ${MISSING} ORDER BY l.created_at LIMIT $1
     ON CONFLICT (event_key) DO NOTHING RETURNING id`, [limit]);
  return rows.length;
}

/** Lo que está pendiente ahora mismo. Solo recuentos: ni un dato personal. */
export async function backlog(pool, { file } = {}) {
  const { rows: [r] } = await pool.query(
    `SELECT (SELECT count(*)::int ${MISSING}) AS missing,
            count(*)::int AS pending,
            count(*) FILTER (WHERE created_at < now() - $1::int * interval '1 millisecond')::int AS stuck
       FROM ledens.transaction_alerts WHERE event_type = 'reform_lead' AND delivered_at IS NULL`, [STUCK_AFTER_MS]);
  const imports = await importLeads(pool, { file, dryRun: true });
  return { leadsSinAviso: r.missing, avisosPendientes: r.pending, avisosAtascados: r.stuck, respaldoSinImportar: imports.importadas };
}

let lastRun = null;
export const lastMaintenance = () => lastRun;

/** Una pasada. Cada tarea va por separado: que falle una no impide las demás. Nunca rechaza. */
export async function runMaintenance(pool, { file } = {}) {
  const run = { at: new Date().toISOString(), importacion: 'ok', reconciliacion: 'ok', avisosRepuestos: 0 };
  try {
    const r = await importLeads(pool, { file });
    if (r.importadas || r.duplicadas) console.log(`[reformas] ${r.importadas} leads importados · ${r.duplicadas} duplicados · ${r.no_validas} líneas no válidas`);
    if (r.errores) run.importacion = 'error';
  } catch (e) {
    run.importacion = 'error';
    console.error('[reformas] importación fallida:', e.code || e.name || 'error');
  }
  try {
    run.avisosRepuestos = await reconcileAlerts(pool);
    if (run.avisosRepuestos) console.log(`[reformas] ${run.avisosRepuestos} avisos repuestos en la cola`);
    const state = await backlog(pool, { file });
    if (state.avisosAtascados || state.leadsSinAviso) {
      console.error(`[reformas] alerta: ${state.avisosAtascados} avisos sin entregar desde hace más de 1 h, ${state.leadsSinAviso} solicitudes sin aviso`);
    }
  } catch (e) {
    run.reconciliacion = 'error';
    console.error('[reformas] reconciliación de avisos fallida:', e.code || e.name || 'error');
  }
  lastRun = run;
  return run;
}

/** Una pasada al arrancar y después cada 5 minutos, sin depender de las migraciones de este arranque. */
export function startReformasMaintenance(pool, { everyMs = EVERY_MS, ...options } = {}) {
  let running = null;
  const run = () => (running ||= runMaintenance(pool, options).finally(() => { running = null; }));
  run();
  return { run, timer: setInterval(run, everyMs).unref() };
}
