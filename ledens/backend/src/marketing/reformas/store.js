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
 * o falla, el lead se guarda igual y el aviso lo recupera la reconciliación (mantenimiento.js).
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
 * La solicitud que ya creó (o absorbió) este identificador de envío: { id } (id null si el lead se borró
 * después) o undefined. Mira también reform_leads por las filas que escriba una réplica anterior a la 071
 * mientras dura el despliegue.
 */
const bySubmission = async (db, submissionId) => (await db.query(
  `SELECT id FROM (
     SELECT lead_id AS id, 0 AS o FROM marketing.reform_lead_submissions WHERE submission_id = $1::uuid
     UNION ALL SELECT id, 1 FROM marketing.reform_leads WHERE submission_id = $1::uuid
   ) x ORDER BY o LIMIT 1`, [submissionId])).rows[0];

const remember = (db, submissionId, leadId) => submissionId && db.query(
  'INSERT INTO marketing.reform_lead_submissions (submission_id, lead_id) VALUES ($1, $2) ON CONFLICT (submission_id) DO NOTHING',
  [submissionId, leadId]);

/**
 * Inserta el lead salvo que ya esté. Devuelve { id, duplicate } (id null: ese envío creó un lead que después
 * se borró). `db` es una transacción. Es el mismo envío si repite identificador, cambie lo que cambie, o si
 * repite contenido dentro de la ventana. Los dos bloqueos, siempre en este orden (envío, huella), hacen que
 * las altas simultáneas se esperen sin poder bloquearse entre sí. Nunca modifica un lead existente.
 */
export async function insertLead(db, lead, attribution, { now, intake = 'web', alert = true } = {}) {
  const print = fingerprint(lead);
  const at = attribution.captured_at;
  if (lead.submissionId) {
    await db.query('SELECT pg_advisory_xact_lock(1, hashtext($1))', [lead.submissionId]);
    const sent = await bySubmission(db, lead.submissionId);
    if (sent) return { id: sent.id, duplicate: true };
  }
  await db.query('SELECT pg_advisory_xact_lock(2, hashtext($1))', [print]);
  const found = (await db.query(
    `SELECT id FROM marketing.reform_leads
      WHERE fingerprint = $1 AND abs(extract(epoch FROM captured_at - $2::timestamptz)) * 1000 < $3
      ORDER BY captured_at LIMIT 1`, [print, at, DUPLICATE_WINDOW_MS])).rows[0];
  if (found) {
    await remember(db, lead.submissionId, found.id);
    return { id: found.id, duplicate: true };
  }

  const columns = ['full_name', 'phone', 'email', 'property_type', 'municipality', 'area_m2', 'budget_band', 'start_date', 'message', 'language',
    'qualification', ...ATTRIBUTION_COLUMNS, 'origin_kind', 'origin_source', 'captured_at', 'intake', 'fingerprint', 'submission_id', 'created_at', 'updated_at'];
  const values = [lead.fullName, lead.phone, lead.email, lead.propertyType, lead.municipality, lead.areaM2, lead.budget, lead.startDate, lead.message, lead.lang,
    lead.qualification, ...ATTRIBUTION_COLUMNS.map((c) => attribution[c] ?? null), attribution.kind, attribution.source, at, intake, print, lead.submissionId, now, now];
  const { rows: [row] } = await db.query(
    `INSERT INTO marketing.reform_leads (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, values);
  await db.query(`INSERT INTO marketing.reform_lead_events (lead_id, kind, to_value, created_at) VALUES ($1, 'created', $2, $3)`, [row.id, intake, at]);
  await remember(db, lead.submissionId, row.id);
  if (alert) await enqueueAlert(db, row.id);
  return { id: row.id, duplicate: false };
}
