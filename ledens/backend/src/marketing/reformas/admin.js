// Panel «Captación de reformas» (solo administradores). Todas las consultas van parametrizadas: los valores
// del cliente nunca se concatenan al SQL, solo se eligen fragmentos fijos a partir de listas cerradas.
// Ni los logs ni la auditoría llevan datos personales ni el texto de las notas: solo identificadores.
import { audit } from '../../db/audit.js';
import { HttpError } from '../errors.js';
import { NOTE_MAX, cleanNote } from '../validation.js';
import { BUDGETS, ORIGIN_KINDS, QUALIFICATIONS } from './lead.js';
import { withTransaction } from './store.js';

export const TZ = 'Europe/Madrid';
export const STATUSES = ['nuevo', 'contactado', 'cualificado', 'visita_programada', 'presupuesto_enviado', 'ganado', 'perdido', 'descartado'];
export const OPEN_STATUSES = STATUSES.slice(0, 5);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const bad = (code, message) => { throw new HttpError(400, code, message); };
const notFound = () => new HttpError(404, 'lead_not_found', 'Solicitud no encontrada');
const isUuid = (v) => typeof v === 'string' && UUID.test(v);
const isDay = (v) => typeof v === 'string' && DATE.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);

const FOLD = (e) => `translate(lower(${e}), 'áàäâãéèëêíìïîóòöôõúùüûñç', 'aaaaaeeeeiiiiooooouuuunc')`;
const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const escapeLike = (s) => s.replace(/[\\%_]/g, (m) => `\\${m}`);
const OPEN_SQL = OPEN_STATUSES.map((s) => `'${s}'`).join(', '); // constantes del código
const today = (p) => `(${p}::timestamptz AT TIME ZONE '${TZ}')::date`;

// ── Filtros ───────────────────────────────────────────────────────────────────
const text = (query, key, max = 100) => {
  const v = query[key];
  if (v === undefined || v === '') return null;
  if (typeof v !== 'string' || v.length > max) bad('filter_invalid', `Filtro no válido: ${key}`);
  return v;
};
const choice = (query, key, allowed) => {
  const v = text(query, key, 40);
  if (v !== null && !allowed.includes(v)) bad('filter_invalid', `Filtro no válido: ${key}`);
  return v;
};
const day = (query, key) => {
  const v = text(query, key, 10);
  if (v !== null && !isDay(v)) bad('filter_invalid', `Fecha no válida: ${key}`);
  return v;
};

export function parseFilters(query = {}) {
  for (const [k, v] of Object.entries(query)) if (Array.isArray(v)) bad('filter_invalid', `Filtro repetido: ${k}`);
  const responsable = text(query, 'responsable', 40);
  if (responsable !== null && responsable !== 'sin' && !isUuid(responsable)) bad('filter_invalid', 'Filtro no válido: responsable');
  return {
    q: text(query, 'q'),
    municipio: text(query, 'municipio', 80),
    presupuesto: choice(query, 'presupuesto', [...Object.keys(BUDGETS), 'sin_indicar']),
    cualificacion: choice(query, 'cualificacion', QUALIFICATIONS),
    origen: choice(query, 'origen', ORIGIN_KINDS),
    fuente: text(query, 'fuente', 300),
    estado: choice(query, 'estado', [...STATUSES, 'abiertos']),
    responsable,
    seguimiento: choice(query, 'seguimiento', ['vencido', 'hoy', 'proximos', 'sin']),
    desde: day(query, 'desde'),
    hasta: day(query, 'hasta'),
  };
}

/** WHERE parametrizado sobre `l` = marketing.reform_leads. `params[0]` es «ahora». */
function scope(f, now) {
  const params = [now];
  const add = (v) => { params.push(v); return `$${params.length}`; };
  const where = ['$1::timestamptz IS NOT NULL']; // fija el tipo de $1 aunque ningún filtro lo use
  if (f.municipio) where.push(`${FOLD('l.municipality')} = ${add(fold(f.municipio))}`);
  if (f.presupuesto) where.push(f.presupuesto === 'sin_indicar' ? 'l.budget_band IS NULL' : `l.budget_band = ${add(f.presupuesto)}`);
  if (f.cualificacion) where.push(`l.qualification = ${add(f.cualificacion)}`);
  if (f.origen) where.push(`l.origin_kind = ${add(f.origen)}`);
  if (f.fuente) where.push(`l.origin_source = ${add(f.fuente)}`);
  if (f.estado === 'abiertos') where.push(`l.status IN (${OPEN_SQL})`);
  else if (f.estado) where.push(`l.status = ${add(f.estado)}`);
  if (f.responsable) where.push(f.responsable === 'sin' ? 'l.owner_id IS NULL' : `l.owner_id = ${add(f.responsable)}`);
  if (f.seguimiento === 'sin') where.push(`l.next_follow_up IS NULL AND l.status IN (${OPEN_SQL})`);
  else if (f.seguimiento) {
    const op = { vencido: '<', hoy: '=', proximos: '>' }[f.seguimiento];
    where.push(`l.next_follow_up ${op} ${today('$1')} AND l.status IN (${OPEN_SQL})`);
  }
  // Días de Madrid: «desde» a las 00:00 y «hasta» incluye todo ese día.
  if (f.desde) where.push(`l.captured_at >= (${add(f.desde)}::date)::timestamp AT TIME ZONE '${TZ}'`);
  if (f.hasta) where.push(`l.captured_at < ((${add(f.hasta)}::date + 1)::timestamp AT TIME ZONE '${TZ}')`);
  if (f.q) {
    const term = add(`%${escapeLike(fold(f.q))}%`);
    const parts = [`${FOLD('l.full_name')} LIKE ${term}`, `${FOLD('l.email')} LIKE ${term}`];
    const digits = f.q.replace(/\D/g, '');
    if (digits.length >= 3) parts.push(`regexp_replace(l.phone, '\\D', '', 'g') LIKE ${add(`%${digits}%`)}`);
    where.push(`(${parts.join(' OR ')})`);
  }
  return { params, add, whereSql: `WHERE ${where.join(' AND ')}` };
}

// ── Listado ───────────────────────────────────────────────────────────────────
const SORTS = ['prioridad', 'captacion', 'seguimiento', 'estado'];
function parsePaging(query) {
  const int = (key, def, max) => {
    const v = query[key];
    if (v === undefined || v === '') return def;
    if (typeof v !== 'string' || !/^\d{1,6}$/.test(v)) bad('paging_invalid', `Paginación no válida: ${key}`);
    return Math.min(Math.max(Number(v), 1), max);
  };
  const orden = query.orden === undefined || query.orden === '' ? 'prioridad' : query.orden;
  if (!SORTS.includes(orden)) bad('sort_invalid', 'Orden no válido');
  return { pagina: int('pagina', 1, 100000), tam: int('tam', 25, 100), orden };
}

export async function list(pool, query, now) {
  const { params, add, whereSql } = scope(parseFilters(query), now);
  const { pagina, tam, orden } = parsePaging(query);
  const total = (await pool.query(`SELECT count(*)::int AS n FROM marketing.reform_leads l ${whereSql}`, params)).rows[0].n;
  const order = {
    // Primero los abiertos que encajan en el rango objetivo, después el resto de abiertos, al final los cerrados.
    prioridad: () => `(CASE WHEN l.status IN (${OPEN_SQL}) AND l.qualification = 'en_rango' THEN 0 WHEN l.status IN (${OPEN_SQL}) THEN 1 ELSE 2 END), l.captured_at DESC, l.id`,
    captacion: () => 'l.captured_at DESC, l.id',
    seguimiento: () => 'l.next_follow_up ASC NULLS LAST, l.captured_at DESC, l.id',
    estado: () => `array_position(${add(STATUSES)}::text[], l.status), l.captured_at DESC, l.id`,
  }[orden]();
  const limit = add(tam);
  const offset = add((pagina - 1) * tam);
  const { rows } = await pool.query(
    `SELECT l.id, l.full_name, l.phone, l.email, l.municipality, l.property_type, l.budget_band, l.qualification, l.status,
            l.origin_kind, l.origin_source, l.utm_medium, l.utm_campaign, l.captured_at, l.updated_at, l.owner_id, u.name AS owner_name,
            to_char(l.next_follow_up, 'YYYY-MM-DD') AS next_follow_up,
            (l.next_follow_up < ${today('$1')} AND l.status IN (${OPEN_SQL})) IS TRUE AS follow_up_overdue
       FROM marketing.reform_leads l LEFT JOIN users u ON u.id = l.owner_id
       ${whereSql} ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}`, params);
  return { leads: rows, total, pagina, tam, orden };
}

// ── Indicadores ───────────────────────────────────────────────────────────────
/**
 * Con los mismos filtros que la tabla (las fechas son las de captación: es la cohorte recibida en el periodo).
 * Visitas y presupuestos cuentan los leads que LLEGARON a esa fase (histórico de estados), aunque hoy estén
 * más adelante o perdidos; un presupuesto vinculado y enviado también cuenta. Ganadas: estado actual.
 * Conversión: ganadas / leads recibidos sin los descartados (spam, pruebas, fuera de servicio).
 */
export async function summary(pool, query, now) {
  const { params, whereSql } = scope(parseFilters(query), now);
  const reached = (status) => `EXISTS (SELECT 1 FROM marketing.reform_lead_events e WHERE e.lead_id = l.id AND e.kind = 'status' AND e.to_value = '${status}')`;
  const sent = `EXISTS (SELECT 1 FROM presupuesto_versiones v JOIN presupuestos p ON p.id = v.presupuesto_id
                  WHERE (p.id = l.presupuesto_id OR p.parent_id = l.presupuesto_id) AND v.status <> 'draft')`;
  const CTE = `WITH s AS (SELECT l.* FROM marketing.reform_leads l ${whereSql})`;
  const [totals, channels, towns] = (await Promise.all([
    pool.query(`SELECT count(*)::int AS leads,
                       count(*) FILTER (WHERE l.qualification = 'en_rango')::int AS in_range,
                       count(*) FILTER (WHERE l.status <> 'descartado')::int AS valid,
                       count(*) FILTER (WHERE l.status = 'visita_programada' OR ${reached('visita_programada')})::int AS visits,
                       count(*) FILTER (WHERE l.status = 'presupuesto_enviado' OR ${reached('presupuesto_enviado')} OR ${sent})::int AS quotes,
                       count(*) FILTER (WHERE l.status = 'ganado')::int AS won,
                       count(*) FILTER (WHERE l.status IN (${OPEN_SQL}) AND l.next_follow_up < ${today('$1')})::int AS overdue
                  FROM marketing.reform_leads l ${whereSql}`, params),
    pool.query(`${CTE} SELECT origin_kind AS kind, origin_source AS source, count(*)::int AS leads,
                       count(*) FILTER (WHERE qualification = 'en_rango')::int AS in_range, count(*) FILTER (WHERE status = 'ganado')::int AS won
                  FROM s GROUP BY 1, 2 ORDER BY count(*) DESC, 1, 2 LIMIT 30`, params),
    pool.query(`${CTE} SELECT mode() WITHIN GROUP (ORDER BY municipality) AS municipality, count(*)::int AS leads,
                       count(*) FILTER (WHERE qualification = 'en_rango')::int AS in_range, count(*) FILTER (WHERE status = 'ganado')::int AS won
                  FROM s GROUP BY ${FOLD("btrim(coalesce(municipality, ''))")} ORDER BY count(*) DESC, 1 LIMIT 30`, params),
  ])).map((r) => r.rows);
  const t = totals[0];
  return {
    ...t,
    conversion_pct: t.valid ? Math.round((t.won / t.valid) * 1000) / 10 : null,
    by_channel: channels,
    by_municipality: towns,
  };
}

/** Municipios, fuentes y responsables posibles, para los desplegables. */
export async function options(pool) {
  const [towns, sources, owners] = (await Promise.all([
    pool.query(`SELECT mode() WITHIN GROUP (ORDER BY municipality) AS municipality FROM marketing.reform_leads
                 WHERE municipality IS NOT NULL GROUP BY ${FOLD('municipality')} ORDER BY 1`),
    pool.query('SELECT DISTINCT origin_source AS source FROM marketing.reform_leads WHERE origin_source IS NOT NULL ORDER BY 1'),
    pool.query(`SELECT id, name FROM users WHERE role = 'admin' ORDER BY name`),
  ])).map((r) => r.rows);
  return { municipalities: towns.map((r) => r.municipality), sources: sources.map((r) => r.source), owners };
}

// ── Presupuestos vinculables ─────────────────────────────────────────────────
// Solo identificación y estado, leídos en vivo: ningún importe se copia ni se muestra aquí.
const PRESUPUESTO = `
  SELECT p.id, p.ref, p.title, u.name AS client_name,
         CASE WHEN EXISTS (SELECT 1 FROM presupuesto_versiones v WHERE v.presupuesto_id = p.id AND v.status = 'approved') THEN 'approved'
              ELSE (SELECT v.status FROM presupuesto_versiones v WHERE v.presupuesto_id = p.id ORDER BY v.number DESC LIMIT 1) END AS state
    FROM presupuestos p LEFT JOIN users u ON u.id = p.client_id`;

/** Obras y presupuestos (raíz, no ampliaciones) aún sin lead. */
export async function linkable(pool, query) {
  const q = text(query, 'q', 100);
  const params = q ? [`%${escapeLike(fold(q))}%`] : [];
  const { rows } = await pool.query(
    `${PRESUPUESTO}
      WHERE p.parent_id IS NULL AND NOT EXISTS (SELECT 1 FROM marketing.reform_leads l WHERE l.presupuesto_id = p.id)
      ${q ? `AND (${FOLD('p.ref')} LIKE $1 OR ${FOLD('p.title')} LIKE $1 OR ${FOLD('u.name')} LIKE $1)` : ''}
      ORDER BY p.created_at DESC LIMIT 20`, params);
  return { presupuestos: rows };
}

// ── Ficha ─────────────────────────────────────────────────────────────────────
export async function detail(pool, id) {
  if (!isUuid(id)) throw notFound();
  const lead = (await pool.query(
    `SELECT l.id, l.full_name, l.phone, l.email, l.property_type, l.municipality, l.area_m2::float8 AS area_m2, l.budget_band, l.message, l.language,
            to_char(l.start_date, 'YYYY-MM-DD') AS start_date, to_char(l.next_follow_up, 'YYYY-MM-DD') AS next_follow_up,
            l.qualification, l.status, l.owner_id, u.name AS owner_name, l.presupuesto_id, l.intake,
            l.utm_source, l.utm_medium, l.utm_campaign, l.utm_content, l.utm_term, l.entry_url, l.referrer, l.origin_kind, l.origin_source,
            l.captured_at, l.updated_at
       FROM marketing.reform_leads l LEFT JOIN users u ON u.id = l.owner_id WHERE l.id = $1`, [id])).rows[0];
  if (!lead) throw notFound();
  const [events, others, quote] = (await Promise.all([
    pool.query(`SELECT id, kind, from_value, to_value, note, actor_label, created_at FROM marketing.reform_lead_events
                 WHERE lead_id = $1 ORDER BY created_at DESC, id DESC`, [id]),
    // Posibles repeticiones (mismo teléfono o correo). Solo informativo: nunca se fusionan solas.
    pool.query(`SELECT o.id, o.full_name, o.status, o.captured_at FROM marketing.reform_leads o, marketing.reform_leads l
                 WHERE l.id = $1 AND o.id <> l.id
                   AND (regexp_replace(o.phone, '\\D', '', 'g') = regexp_replace(l.phone, '\\D', '', 'g') OR lower(o.email) = lower(l.email))
                 ORDER BY o.captured_at DESC LIMIT 10`, [id]),
    lead.presupuesto_id ? pool.query(`${PRESUPUESTO} WHERE p.id = $1`, [lead.presupuesto_id]) : Promise.resolve({ rows: [] }),
  ])).map((r) => r.rows);
  return { ...lead, events, related: others, presupuesto: quote[0] || null };
}

// ── Cambios ───────────────────────────────────────────────────────────────────
const actorLabel = (actor) => String(actor?.label || actor?.name || '').slice(0, 200) || null;

/**
 * PATCH de un lead: estado, responsable, próximo seguimiento, presupuesto vinculado y/o una nota nueva.
 * Los datos que envió la persona no se editan. `updatedAt` opcional: si el lead cambió desde que se leyó,
 * 409 y no se pisa nada. Cada cambio queda en el histórico del lead y en la auditoría.
 */
export async function update(pool, actor, id, body = {}, now = new Date()) {
  if (!isUuid(id)) throw notFound();
  const { status, ownerId, nextFollowUp, presupuestoId, note, updatedAt } = body || {};
  if ([status, ownerId, nextFollowUp, presupuestoId, note].every((v) => v === undefined)) bad('nothing_to_update', 'No hay nada que guardar');
  if (status !== undefined && !STATUSES.includes(status)) bad('status_invalid', 'Estado no válido');
  if (ownerId !== undefined && ownerId !== null && !isUuid(ownerId)) bad('owner_invalid', 'Responsable no válido');
  if (nextFollowUp !== undefined && nextFollowUp !== null && !isDay(nextFollowUp)) bad('date_invalid', 'Fecha de seguimiento no válida');
  if (presupuestoId !== undefined && presupuestoId !== null && !isUuid(presupuestoId)) bad('presupuesto_invalid', 'Presupuesto no válido');
  if (note !== undefined && typeof note !== 'string') bad('note_invalid', 'Nota no válida');
  const cleaned = note === undefined ? '' : cleanNote(note);
  if (note !== undefined && !cleaned) bad('note_invalid', 'La nota está vacía');
  if (cleaned.length > NOTE_MAX) bad('note_too_long', `La nota admite como máximo ${NOTE_MAX} caracteres`);
  let expected = null;
  if (updatedAt !== undefined && updatedAt !== null) {
    expected = new Date(updatedAt);
    if (typeof updatedAt !== 'string' || Number.isNaN(expected.getTime())) bad('version_invalid', 'Versión no válida');
  }

  try {
    return await withTransaction(pool, async (db) => {
      const before = (await db.query(
        `SELECT status, owner_id, presupuesto_id, to_char(next_follow_up, 'YYYY-MM-DD') AS next_follow_up, updated_at
           FROM marketing.reform_leads WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!before) throw notFound();
      if (expected && new Date(before.updated_at).getTime() !== expected.getTime()) {
        throw new HttpError(409, 'stale', 'Esta solicitud ha cambiado mientras la editabas. Se ha recargado: revisa los datos y vuelve a guardar.');
      }
      const events = []; // [kind, from, to, note, auditAction, auditDetail]
      const set = [];
      const params = [id];
      const assign = (col, v) => { params.push(v); set.push(`${col} = $${params.length}`); };

      if (status !== undefined && status !== before.status) {
        assign('status', status);
        events.push(['status', before.status, status, null, 'Estado de lead de reforma modificado', `${before.status} → ${status}`]);
      }
      if (ownerId !== undefined && ownerId !== before.owner_id) {
        let name = null;
        if (ownerId) {
          const owner = (await db.query(`SELECT name FROM users WHERE id = $1 AND role = 'admin'`, [ownerId])).rows[0];
          if (!owner) bad('owner_invalid', 'El responsable debe ser un administrador');
          name = owner.name;
        }
        const previous = before.owner_id ? (await db.query('SELECT name FROM users WHERE id = $1', [before.owner_id])).rows[0]?.name ?? null : null;
        assign('owner_id', ownerId);
        events.push(['owner', previous, name, null, 'Responsable de lead de reforma modificado', name ? `Asignado a ${name}` : 'Sin responsable']);
      }
      if (nextFollowUp !== undefined && nextFollowUp !== before.next_follow_up) {
        assign('next_follow_up', nextFollowUp);
        events.push(['follow_up', before.next_follow_up, nextFollowUp, null, 'Seguimiento de lead de reforma modificado', nextFollowUp || 'Sin fecha']);
      }
      if (presupuestoId !== undefined && presupuestoId !== before.presupuesto_id) {
        const ref = async (pid) => (pid ? (await db.query('SELECT ref, parent_id FROM presupuestos WHERE id = $1', [pid])).rows[0] : null);
        const next = await ref(presupuestoId);
        if (presupuestoId && (!next || next.parent_id)) bad('presupuesto_invalid', 'Elige un presupuesto u obra existente (no una ampliación)');
        const previous = await ref(before.presupuesto_id);
        assign('presupuesto_id', presupuestoId);
        events.push(['presupuesto', previous?.ref ?? null, next?.ref ?? null, null, 'Presupuesto de lead de reforma modificado', next ? `Vinculado ${next.ref}` : 'Desvinculado']);
      }
      // Nunca el texto de la nota en la auditoría (puede contener datos personales): solo su tamaño.
      if (cleaned) events.push(['note', null, null, cleaned, 'Nota de lead de reforma añadida', `${cleaned.length} caracteres`]);

      if (!events.length) return { id, changed: false, updated_at: before.updated_at };
      // Siempre avanza (al menos 1 ms): es la versión con la que se detecta que otro lo ha cambiado.
      params.push(now);
      set.push(`updated_at = GREATEST($${params.length}::timestamptz, updated_at + interval '1 millisecond')`);
      const { rows: [row] } = await db.query(`UPDATE marketing.reform_leads SET ${set.join(', ')} WHERE id = $1 RETURNING updated_at`, params);
      for (const [kind, from, to, text_, action, detailText] of events) {
        await db.query(
          `INSERT INTO marketing.reform_lead_events (lead_id, kind, from_value, to_value, note, actor_label, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [id, kind, from, to, text_, actorLabel(actor), now]);
        await audit({ actor, action, target: { label: `Lead de reforma ${id}` }, detail: detailText }, db);
      }
      return { id, changed: true, updated_at: row.updated_at };
    });
  } catch (e) {
    if (e.code === '23505') throw new HttpError(409, 'presupuesto_taken', 'Ese presupuesto ya está vinculado a otra solicitud');
    throw e;
  }
}
