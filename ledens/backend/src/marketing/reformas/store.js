// Alta de una solicitud de reforma en PostgreSQL, con su aviso interno en la cola de correo.
import { ATTRIBUTION_COLUMNS, fingerprint } from './lead.js';

/** Dos envíos idénticos dentro de esta ventana son el mismo (reintento, doble clic, reenvío del formulario). */
export const DUPLICATE_WINDOW_MS = 10 * 60_000;

export async function withTransaction(pool, fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/**
 * Aviso de «nueva solicitud». En la cola solo viaja el id del lead. Va en un SAVEPOINT: si la cola no existe
 * o falla, el lead se guarda igual y solo se pierde el aviso.
 */
async function enqueueAlert(db, leadId) {
  await db.query('SAVEPOINT reform_alert');
  try {
    await db.query(
      `INSERT INTO ledens.transaction_alerts (event_key, event_type, status, payload)
       VALUES ($1, 'reform_lead', 'reform_lead', $2) ON CONFLICT (event_key) DO NOTHING`,
      [`reform_lead:${leadId}`, JSON.stringify({ lead_id: leadId })]);
    await db.query('RELEASE SAVEPOINT reform_alert');
  } catch (e) {
    await db.query('ROLLBACK TO SAVEPOINT reform_alert');
    console.error('[reformas] no se pudo encolar el aviso:', e.code || 'error');
  }
}

/**
 * Inserta el lead salvo que ya esté. Devuelve { id, duplicate }. `db` es una transacción; el bloqueo por
 * huella hace que dos reintentos simultáneos no se cuelen a la vez. Nunca modifica un lead existente.
 */
export async function insertLead(db, lead, attribution, { now, intake = 'web', alert = true } = {}) {
  const print = fingerprint(lead);
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [print]);
  const at = attribution.captured_at;
  const found = (await db.query(
    `SELECT id FROM marketing.reform_leads
      WHERE fingerprint = $1
        AND (abs(extract(epoch FROM captured_at - $2::timestamptz)) * 1000 < $3 OR submission_id = $4::uuid)
      LIMIT 1`, [print, at, DUPLICATE_WINDOW_MS, lead.submissionId])).rows[0];
  if (found) return { id: found.id, duplicate: true };

  const columns = ['full_name', 'phone', 'email', 'property_type', 'municipality', 'area_m2', 'budget_band', 'start_date', 'message', 'language',
    'qualification', ...ATTRIBUTION_COLUMNS, 'origin_kind', 'origin_source', 'captured_at', 'intake', 'fingerprint', 'submission_id', 'created_at', 'updated_at'];
  const values = [lead.fullName, lead.phone, lead.email, lead.propertyType, lead.municipality, lead.areaM2, lead.budget, lead.startDate, lead.message, lead.lang,
    lead.qualification, ...ATTRIBUTION_COLUMNS.map((c) => attribution[c] ?? null), attribution.kind, attribution.source, at, intake, print, lead.submissionId, now, now];
  const { rows: [row] } = await db.query(
    `INSERT INTO marketing.reform_leads (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, values);
  await db.query(`INSERT INTO marketing.reform_lead_events (lead_id, kind, to_value, created_at) VALUES ($1, 'created', $2, $3)`, [row.id, intake, at]);
  if (alert) await enqueueAlert(db, row.id);
  return { id: row.id, duplicate: false };
}
