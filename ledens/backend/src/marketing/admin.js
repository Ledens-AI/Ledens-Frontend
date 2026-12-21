import { audit } from '../db/audit.js';
import { HttpError } from './errors.js';
import { cleanOrigin, effKindSql, effSql, kindSql, originKeySql, originOf } from './atribucion.js';
import {
  BUYER_TYPES, CONSENT_PURPOSES, INQUIRY_STATUSES, MORTGAGE_STATUSES, NOTE_MAX, PURCHASE_MODES, SAVINGS_RANGES,
  TIMEFRAMES, ValidationError, WITHDRAWAL_VIAS, cleanNote, cleanText,
} from './validation.js';

// Panel de administración de interesados (solo administradores; datos personales y económicos).
// Todas las consultas van parametrizadas: los valores del cliente nunca se concatenan al SQL, solo
// se eligen fragmentos de SQL fijos (columnas de orden, rangos de agenda) a partir de listas cerradas.
// Nada de lo que se lee aquí se escribe en logs ni en la auditoría: solo identificadores.

export const TZ = 'Europe/Madrid';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const bad = (code, message) => { throw new HttpError(400, code, message); };
const notFound = () => new HttpError(404, 'inquiry_not_found', 'Consulta no encontrada');
export const isUuid = (v) => typeof v === 'string' && UUID.test(v);

// Fecha de captación: la que trajo el navegador y, si no vino, la de creación de la consulta.
const CAPTURED = 'COALESCE(i.captured_at, i.created_at)';
// Origen del contacto (efectivo: el asignado a mano, si lo hay, y si no el capturado): la fuente utm_source
// sin distinguir mayúsculas, `referido:<web>`, `(directo)`, `(desconocido)` o `(sin fuente)`. Ver atribucion.js.
const SOURCE = originKeySql('i');
// Sin tildes ni mayúsculas (mismo plegado que Gestión financiera).
const FOLD = (e) => `translate(lower(${e}), 'áàäâãéèëêíìïîóòöôõúùüûñç', 'aaaaaeeeeiiiiooooouuuunc')`;
const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const escapeLike = (s) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

// $1 = «ahora» en todas las consultas de interesados (la «próxima visita» es la siguiente confirmada desde ahora).
const FROM = `
  FROM marketing.property_inquiries i
  JOIN marketing.properties p ON p.id = i.property_id
  JOIN marketing.contacts c ON c.id = i.contact_id
  LEFT JOIN LATERAL (
    SELECT buyer_type, agency_name, purchase_mode, savings_range, mortgage_status, purchase_timeframe
      FROM marketing.buyer_qualifications WHERE inquiry_id = i.id ORDER BY created_at DESC, id DESC LIMIT 1) q ON true
  LEFT JOIN LATERAL (
    SELECT starts_at, ends_at FROM marketing.appointments
     WHERE inquiry_id = i.id AND status = 'confirmed' AND starts_at >= $1::timestamptz ORDER BY starts_at LIMIT 1) nv ON true`;

// ── Filtros ───────────────────────────────────────────────────────────────────
const text = (query, key, max = 100) => {
  const v = query[key];
  if (v === undefined || v === '') return null;
  if (typeof v !== 'string' || v.length > max) bad('filter_invalid', `Filtro no válido: ${key}`);
  return v;
};
const choice = (query, key, allowed) => {
  const v = text(query, key, 40);
  if (v === null) return null;
  if (!allowed.includes(v)) bad('filter_invalid', `Filtro no válido: ${key}`);
  return v;
};
const day = (query, key) => {
  const v = text(query, key, 10);
  if (v === null) return null;
  if (!DATE.test(v) || Number.isNaN(new Date(`${v}T00:00:00Z`).getTime()) || new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v) {
    bad('filter_invalid', `Fecha no válida: ${key}`);
  }
  return v;
};

/** Filtros comunes del listado, los indicadores y las estadísticas. Cualquier valor fuera de lista ⇒ 400. */
export function parseFilters(query = {}) {
  for (const [k, v] of Object.entries(query)) if (Array.isArray(v)) bad('filter_invalid', `Filtro repetido: ${k}`);
  const q = query;
  const inmueble = text(q, 'inmueble', 80);
  if (inmueble !== null && !SLUG.test(inmueble)) bad('filter_invalid', 'Filtro no válido: inmueble');
  const origen = text(q, 'origen', 100);
  return {
    q: text(q, 'q', 100),
    inmueble,
    estado: choice(q, 'estado', INQUIRY_STATUSES),
    tipo: choice(q, 'tipo', BUYER_TYPES),
    modalidad: choice(q, 'modalidad', PURCHASE_MODES),
    ahorros: choice(q, 'ahorros', [...SAVINGS_RANGES, 'sin_indicar']),
    hipoteca: choice(q, 'hipoteca', [...MORTGAGE_STATUSES, 'no_aplica']),
    plazo: choice(q, 'plazo', TIMEFRAMES),
    origen: origen === null ? null : origen.toLowerCase(),
    desde: day(q, 'desde'),
    hasta: day(q, 'hasta'),
    visitas: choice(q, 'visitas', ['con', 'sin']),
  };
}

/** WHERE parametrizado de los filtros. `params[0]` es «ahora». */
function scope(filters, now) {
  const params = [now];
  const add = (v) => { params.push(v); return `$${params.length}`; };
  const where = [];
  const f = filters;
  if (f.inmueble) where.push(`p.slug = ${add(f.inmueble)}`);
  if (f.estado) where.push(`i.status = ${add(f.estado)}`);
  if (f.tipo) where.push(`q.buyer_type = ${add(f.tipo)}`);
  if (f.modalidad) where.push(`q.purchase_mode = ${add(f.modalidad)}`);
  // Una inmobiliaria no responde la parte económica: no cuenta como «ahorros sin indicar».
  if (f.ahorros) where.push(f.ahorros === 'sin_indicar' ? `(q.buyer_type = 'particular' AND q.savings_range IS NULL)` : `q.savings_range = ${add(f.ahorros)}`);
  if (f.hipoteca) where.push(f.hipoteca === 'no_aplica' ? 'q.mortgage_status IS NULL' : `q.mortgage_status = ${add(f.hipoteca)}`);
  if (f.plazo) where.push(`q.purchase_timeframe = ${add(f.plazo)}`);
  if (f.origen) where.push(`${SOURCE} = ${add(f.origen)}`);
  // Las fechas son días de Madrid: «desde» a las 00:00 y «hasta» incluye todo ese día.
  if (f.desde) where.push(`${CAPTURED} >= (${add(f.desde)}::date)::timestamp AT TIME ZONE '${TZ}'`);
  if (f.hasta) where.push(`${CAPTURED} < ((${add(f.hasta)}::date + 1)::timestamp AT TIME ZONE '${TZ}')`);
  if (f.visitas === 'con') where.push('nv.starts_at IS NOT NULL');
  if (f.visitas === 'sin') where.push('nv.starts_at IS NULL');
  if (f.q) {
    const term = add(`%${escapeLike(fold(f.q.trim()))}%`);
    const parts = [`${FOLD('c.full_name')} LIKE ${term}`, `${FOLD('c.email')} LIKE ${term}`, `${FOLD('q.agency_name')} LIKE ${term}`];
    const digits = f.q.replace(/\D/g, '');
    if (digits.length >= 3) parts.push(`regexp_replace(c.phone, '\\D', '', 'g') LIKE ${add(`%${digits}%`)}`);
    where.push(`(${parts.join(' OR ')})`);
  }
  return { params, add, whereSql: where.length ? `WHERE ${where.join(' AND ')}` : '' };
}

// ── Listado ───────────────────────────────────────────────────────────────────
const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;
const SORTS = ['captacion', 'visita', 'estado'];

function parsePaging(query) {
  const int = (key, def, min, max) => {
    const v = query[key];
    if (v === undefined || v === '') return def;
    if (typeof v !== 'string' || !/^\d{1,6}$/.test(v)) bad('paging_invalid', `Paginación no válida: ${key}`);
    return Math.min(Math.max(Number(v), min), max);
  };
  const orden = query.orden === undefined || query.orden === '' ? 'captacion' : query.orden;
  if (!SORTS.includes(orden)) bad('sort_invalid', 'Orden no válido');
  const dir = query.dir === undefined || query.dir === '' ? 'desc' : query.dir;
  if (dir !== 'asc' && dir !== 'desc') bad('sort_invalid', 'Orden no válido');
  return { pagina: int('pagina', 1, 1, 100000), tam: int('tam', DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE), orden, dir };
}

/**
 * Interesados con filtros, búsqueda, orden y paginación EN EL SERVIDOR. Solo las columnas que
 * necesita la tabla: la ficha pide el resto (`detail`). `total` cuenta todas las que cumplen los
 * filtros, no solo las de esta página.
 */
export async function list(pool, query, now) {
  const filters = parseFilters(query);
  const { pagina, tam, orden, dir } = parsePaging(query);
  const { params, add, whereSql } = scope(filters, now);
  const total = (await pool.query(`SELECT count(*)::int AS n ${FROM} ${whereSql}`, params)).rows[0].n;
  const D = dir === 'asc' ? 'ASC' : 'DESC';
  // Solo se añade el parámetro de la ordenación elegida (uno sin usar haría fallar a Postgres).
  const order = {
    captacion: () => `${CAPTURED} ${D}, i.id`,
    visita: () => `nv.starts_at ${D} NULLS LAST, ${CAPTURED} DESC, i.id`,
    estado: () => `array_position(${add(INQUIRY_STATUSES)}::text[], i.status) ${D}, ${CAPTURED} DESC, i.id`,
  }[orden]();
  const limit = add(tam);
  const offset = add((pagina - 1) * tam);
  const { rows } = await pool.query(
    `SELECT i.id, p.slug, p.title AS property_title, i.status,
            c.full_name, c.email, c.phone, c.language,
            ${SOURCE} AS source, ${effKindSql('i')} AS origin_kind, (i.origin_override IS NOT NULL) AS origin_manual,
            ${effSql('i', 'medium')} AS medium, ${effSql('i', 'campaign')} AS campaign,
            ${CAPTURED} AS captured_at, i.updated_at,
            (i.internal_note IS NOT NULL) AS has_note,
            q.buyer_type, q.agency_name, q.purchase_mode, q.savings_range, q.mortgage_status, q.purchase_timeframe,
            nv.starts_at AS next_visit_at, nv.ends_at AS next_visit_ends_at
       ${FROM} ${whereSql}
      ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}`, params);
  return { consultas: rows, total, pagina, tam, orden, dir };
}

/**
 * Indicadores de la cabecera, con los MISMOS filtros que la tabla. «Interesados» son contactos
 * únicos; el resto cuentan consultas (un contacto interesado en dos inmuebles tiene dos).
 * «Nuevos» = captados en los últimos 7 días naturales de Madrid (hoy incluido): el estado
 * `nuevo_interesado` casi nunca llega a verse con la agenda activa, porque el formulario ya
 * lo deja en «pendiente de visita».
 */
export async function summary(pool, query, now) {
  const { params, whereSql } = scope(parseFilters(query), now);
  const since = `((($1::timestamptz AT TIME ZONE '${TZ}')::date - 6)::timestamp AT TIME ZONE '${TZ}')`;
  const { rows: [r] } = await pool.query(
    `SELECT count(DISTINCT i.contact_id)::int AS contacts,
            count(*)::int AS inquiries,
            count(*) FILTER (WHERE ${CAPTURED} >= ${since})::int AS new_last_7_days,
            count(*) FILTER (WHERE i.status = 'pendiente_de_visita')::int AS visits_pending,
            count(*) FILTER (WHERE i.status = 'visita_confirmada')::int AS visits_confirmed,
            count(*) FILTER (WHERE i.status = 'visita_realizada')::int AS visits_done,
            count(*) FILTER (WHERE i.status = 'oferta_recibida')::int AS offers,
            to_char(($1::timestamptz AT TIME ZONE '${TZ}')::date - 6, 'YYYY-MM-DD') AS new_since
       ${FROM} ${whereSql}`, params);
  return r;
}

/** Inmuebles y orígenes existentes, para rellenar los desplegables de filtros (sin datos personales). */
export async function options(pool) {
  const props = (await pool.query('SELECT slug, title, status FROM marketing.properties ORDER BY title')).rows;
  const sources = (await pool.query(
    `SELECT DISTINCT ${SOURCE} AS source FROM marketing.property_inquiries i ORDER BY 1`)).rows.map((x) => x.source);
  return { properties: props, sources };
}

// ── Ficha ─────────────────────────────────────────────────────────────────────
/**
 * Todo lo de un interesado: contacto, precualificaciones (histórico), visitas (histórico),
 * cambios de estado, atribución y consentimientos. Nunca devuelve el token de acceso de la
 * consulta ni el enlace de gestión de la reserva de Cal.com (cualquiera con él puede cancelar
 * o cambiar la visita sin iniciar sesión).
 */
export async function detail(pool, id, now) {
  if (!isUuid(id)) throw notFound();
  const row = (await pool.query(
    `SELECT i.id, i.status, i.internal_note, i.created_at, i.updated_at, ${CAPTURED} AS captured_at,
            i.utm_source, i.utm_medium, i.utm_campaign, i.utm_content, i.utm_term, i.entry_url, i.referrer, i.origin_override, i.identity_verified_at,
            c.id AS contact_id, c.user_id IS NOT NULL AS has_account, c.full_name, c.email, c.phone, c.language, c.created_at AS contact_created_at,
            p.slug, p.title AS property_title, p.locality, p.status AS property_status
       FROM marketing.property_inquiries i
       JOIN marketing.properties p ON p.id = i.property_id
       JOIN marketing.contacts c ON c.id = i.contact_id
      WHERE i.id = $1`, [id])).rows[0];
  if (!row) throw notFound();
  const [qualifications, appointments, events, consents, originChanges] = (await Promise.all([
    pool.query(`SELECT id, created_at, buyer_type, agency_name, agency_message, purchase_mode, savings_range, mortgage_status, purchase_timeframe
                  FROM marketing.buyer_qualifications WHERE inquiry_id = $1 ORDER BY created_at DESC, id DESC`, [id]),
    pool.query(`SELECT id, status, starts_at, ends_at, created_at, updated_at
                  FROM marketing.appointments WHERE inquiry_id = $1 ORDER BY starts_at DESC, id`, [id]),
    pool.query(`SELECT id, kind, from_status, to_status, source, actor_label, created_at
                  FROM marketing.inquiry_events WHERE inquiry_id = $1 ORDER BY created_at DESC, id DESC`, [id]),
    pool.query(`SELECT id, purpose, status, text_version, language, source, recorded_at
                  FROM marketing.consents WHERE contact_id = $1 ORDER BY recorded_at DESC, id DESC`, [row.contact_id]),
    pool.query(`SELECT id, previous, next, reason, actor_label, created_at
                  FROM marketing.inquiry_origin_changes WHERE inquiry_id = $1 ORDER BY created_at DESC, id DESC`, [id]),
  ])).map((r) => r.rows);
  const current = {};
  for (const c of consents) if (!current[c.purpose]) current[c.purpose] = c; // el más reciente de cada finalidad
  const live = appointments.filter((a) => a.status === 'confirmed' && new Date(a.starts_at) >= now);
  return {
    id: row.id,
    status: row.status,
    internal_note: row.internal_note,
    created_at: row.created_at,
    updated_at: row.updated_at,
    captured_at: row.captured_at,
    // Cuándo demostró el comprador que el correo es suyo (código de 6 cifras); NULL en las consultas anteriores a la verificación.
    identity_verified_at: row.identity_verified_at,
    property: { slug: row.slug, title: row.property_title, locality: row.locality, status: row.property_status },
    contact: { has_account: row.has_account, full_name: row.full_name, email: row.email, phone: row.phone, language: row.language, created_at: row.contact_created_at },
    qualifications,
    appointments,
    next_visit: live.length ? live[live.length - 1] : null,
    status_events: events,
    // Lo capturado automáticamente (nunca se modifica) y el origen EFECTIVO (el asignado a mano, si lo hay).
    attribution: {
      kind: originOf({ ...row, origin_override: null }).kind,
      source: row.utm_source, medium: row.utm_medium, campaign: row.utm_campaign, content: row.utm_content, term: row.utm_term,
      entry_url: row.entry_url, referrer: row.referrer, captured_at: row.captured_at,
    },
    origin: originOf(row),
    origin_changes: originChanges,
    consents: { current, history: consents },
  };
}

// ── Cambios ───────────────────────────────────────────────────────────────────
/** Añade una línea al histórico del estado comercial. `db` es la transacción del cambio. */
export async function recordEvent(db, { inquiryId, kind = 'status', from = null, to = null, source, actor = null }) {
  await db.query(
    `INSERT INTO marketing.inquiry_events (inquiry_id, kind, from_status, to_status, source, actor_label)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [inquiryId, kind, from, to, source, actor ? String(actor.label || actor.name || '').slice(0, 200) || null : null]);
}

/**
 * Cambia el estado comercial y/o la nota interna de una consulta (PATCH). Solo toca
 * `property_inquiries`: nunca crea, cancela ni confirma una reserva (eso es de Cal.com, que
 * llega por webhook). `updatedAt` es opcional: si llega y la consulta cambió desde que se leyó
 * (otra persona, o una reserva de Cal.com), responde 409 y no pisa nada.
 */
export async function update(tx, actor, id, body = {}) {
  const { status, note, updatedAt } = body;
  if (!isUuid(id)) throw notFound();
  if (status === undefined && note === undefined) bad('nothing_to_update', 'No hay nada que guardar');
  if (status !== undefined && !INQUIRY_STATUSES.includes(status)) bad('status_invalid', 'Estado no válido');
  if (note !== undefined && note !== null && typeof note !== 'string') bad('note_invalid', 'Nota no válida');
  if (typeof note === 'string' && note.length > NOTE_MAX * 2) bad('note_too_long', `La nota admite como máximo ${NOTE_MAX} caracteres`);
  const cleaned = typeof note === 'string' ? cleanNote(note) : '';
  if (cleaned.length > NOTE_MAX) bad('note_too_long', `La nota admite como máximo ${NOTE_MAX} caracteres`);
  let expected = null;
  if (updatedAt !== undefined && updatedAt !== null) {
    expected = new Date(updatedAt);
    if (typeof updatedAt !== 'string' || Number.isNaN(expected.getTime())) bad('version_invalid', 'Versión no válida');
  }
  return tx(async (db) => {
    const before = (await db.query(
      'SELECT status, internal_note, updated_at FROM marketing.property_inquiries WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!before) throw notFound();
    if (expected && new Date(before.updated_at).getTime() !== expected.getTime()) {
      throw new HttpError(409, 'stale', 'Este interesado ha cambiado mientras lo editabas. Se ha recargado: revisa los datos y vuelve a guardar.');
    }
    const nextStatus = status === undefined ? before.status : status;
    const nextNote = note === undefined ? before.internal_note : (cleaned || null);
    const statusChanged = nextStatus !== before.status;
    const noteChanged = nextNote !== before.internal_note;
    if (!statusChanged && !noteChanged) {
      return { id, status: before.status, internal_note: before.internal_note, updated_at: before.updated_at, changed: false };
    }
    const { rows: [row] } = await db.query(
      `UPDATE marketing.property_inquiries SET status = $2, internal_note = $3, updated_at = now()
        WHERE id = $1 RETURNING id, status, internal_note, updated_at`, [id, nextStatus, nextNote]);
    const target = { label: `Consulta ${id}` };
    if (statusChanged) {
      await recordEvent(db, { inquiryId: id, from: before.status, to: nextStatus, source: 'admin', actor });
      await audit({ actor, action: 'Estado de interesado modificado', target, detail: `${before.status} → ${nextStatus}` }, db);
    }
    if (noteChanged) {
      await recordEvent(db, { inquiryId: id, kind: 'note', source: 'admin', actor });
      // Nunca el texto de la nota (puede contener datos personales): solo qué se hizo y su tamaño.
      const what = before.internal_note === null ? 'añadida' : nextNote === null ? 'eliminada' : 'actualizada';
      await audit({ actor, action: 'Nota interna de interesado modificada', target, detail: `Nota ${what}${nextNote ? ` (${nextNote.length} caracteres)` : ''}` }, db);
    }
    return { ...row, changed: true };
  });
}

/**
 * Registra que el interesado ha pedido retirar un consentimiento comercial. Solo se puede
 * RETIRAR uno vigente: el panel nunca concede consentimientos en nombre de nadie. La fila es
 * nueva (la tabla es de solo añadir), conserva la versión del texto aceptado y queda auditada.
 */
export async function withdrawConsent(tx, actor, id, purpose, via) {
  if (!isUuid(id)) throw notFound();
  if (!CONSENT_PURPOSES.includes(purpose)) bad('purpose_invalid', 'Finalidad no válida');
  if (!WITHDRAWAL_VIAS.includes(via)) bad('via_invalid', 'Indica por qué medio lo pidió el interesado');
  return tx(async (db) => {
    const inq = (await db.query('SELECT contact_id FROM marketing.property_inquiries WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!inq) throw notFound();
    const last = (await db.query(
      `SELECT status, text_version, language FROM marketing.consents WHERE contact_id = $1 AND purpose = $2
        ORDER BY recorded_at DESC, id DESC LIMIT 1`, [inq.contact_id, purpose])).rows[0];
    if (!last || last.status !== 'granted') throw new HttpError(409, 'consent_not_granted', 'Este consentimiento no está concedido, no hay nada que retirar');
    const { rows: [row] } = await db.query(
      `INSERT INTO marketing.consents (contact_id, inquiry_id, purpose, status, text_version, language, source)
       VALUES ($1, $2, $3, 'withdrawn', $4, $5, $6) RETURNING id, purpose, status, text_version, language, source, recorded_at`,
      [inq.contact_id, id, purpose, last.text_version, last.language, `admin:retirada:${via}`]);
    await audit({ actor, action: 'Consentimiento comercial retirado', target: { label: `Consulta ${id}` }, detail: `${purpose} · solicitado por ${via}` }, db);
    return row;
  });
}

/**
 * Asigna a mano el origen de una consulta (o vuelve al capturado automáticamente con `origin: null`).
 * Lo capturado (`utm_*`, `entry_url`, `referrer`) no se toca nunca: el origen manual vive aparte
 * (`origin_override`) y cada cambio queda en un histórico de solo añadir con quién, cuándo, qué había
 * antes, qué hay ahora y por qué. Auditado sin el texto del motivo (puede contener datos personales).
 */
const ORIGIN_FIELDS = ['kind', 'source', 'medium', 'campaign', 'content', 'term'];
export async function setOrigin(tx, actor, id, body = {}) {
  if (!isUuid(id)) throw notFound();
  const reason = cleanText(typeof body.reason === 'string' ? body.reason : '', 300);
  if (reason.length < 5) bad('reason_required', 'Indica el motivo del cambio (al menos 5 caracteres)');
  let next = null;
  if (body.origin !== null && body.origin !== undefined) {
    const c = cleanOrigin(body.origin);
    if (c.error) throw new ValidationError('origin_invalid', c.error, c.message);
    next = c.value;
  }
  return tx(async (db) => {
    const row = (await db.query(
      `SELECT i.id, i.utm_source, i.utm_medium, i.utm_campaign, i.utm_content, i.utm_term, i.entry_url, i.referrer, i.origin_override
         FROM marketing.property_inquiries i WHERE i.id = $1 FOR UPDATE`, [id])).rows[0];
    if (!row) throw notFound();
    const previous = originOf(row);
    const same = (!next && !row.origin_override) || (next && row.origin_override && ORIGIN_FIELDS.every((k) => (row.origin_override[k] ?? null) === (next[k] ?? null)));
    if (same) return { changed: false, origin: previous };
    await db.query('UPDATE marketing.property_inquiries SET origin_override = $2::jsonb, updated_at = now() WHERE id = $1', [id, next ? JSON.stringify(next) : null]);
    await db.query(
      `INSERT INTO marketing.inquiry_origin_changes (inquiry_id, previous, next, reason, actor_label) VALUES ($1, $2::jsonb, $3::jsonb, $4, $5)`,
      [id, JSON.stringify(previous), next ? JSON.stringify(next) : null, reason, actor ? String(actor.label || actor.name || '').slice(0, 200) || null : null]);
    const label = (o) => (o.kind === 'campaign' || o.kind === 'referral' ? `${o.kind}:${o.source}` : o.kind);
    await audit({
      actor, action: 'Origen de interesado modificado', target: { label: `Consulta ${id}` },
      detail: `${label(previous)} → ${next ? label(next) : `${label(originOf({ ...row, origin_override: null }))} (automático)`}`,
    }, db);
    return { changed: true, origin: originOf({ ...row, origin_override: next }) };
  });
}

// ── Agenda de visitas ─────────────────────────────────────────────────────────
export const RANGES = ['hoy', 'manana', 'semana', 'proximas', 'todas'];
// Fragmentos fijos (jamás construidos con datos del cliente) sobre `x.d` = día de Madrid de la cita.
const RANGE_SQL = {
  hoy: 'x.d = r.today',
  manana: 'x.d = r.today + 1',
  semana: 'x.d BETWEEN r.today AND r.week_end',
  proximas: 'x.d > r.week_end',
  todas: 'x.d >= r.today',
};
const DAYS = `
  WITH r AS (
    SELECT t.today, t.today + (7 - extract(isodow FROM t.today)::int) AS week_end
      FROM (SELECT ($1::timestamptz AT TIME ZONE '${TZ}')::date AS today) t)`;

/**
 * Citas vigentes (confirmadas o en conflicto) reflejadas desde Cal.com, por día de Madrid. No
 * ofrece huecos ni reserva nada: el motor de reservas es Cal.com.
 */
export async function visits(pool, query, now) {
  const rango = query.rango === undefined || query.rango === '' ? 'semana' : query.rango;
  if (!RANGES.includes(rango)) bad('range_invalid', 'Rango no válido');
  const inmueble = text(query, 'inmueble', 80);
  if (inmueble !== null && !SLUG.test(inmueble)) bad('filter_invalid', 'Filtro no válido: inmueble');
  const params = [now];
  const prop = inmueble ? `AND p.slug = $${params.push(inmueble)}` : '';
  const base = `
    FROM marketing.appointments a
    JOIN marketing.properties p ON p.id = a.property_id
    JOIN marketing.contacts c ON c.id = a.contact_id
    JOIN marketing.property_inquiries i ON i.id = a.inquiry_id
    CROSS JOIN r
    CROSS JOIN LATERAL (SELECT (a.starts_at AT TIME ZONE '${TZ}')::date AS d) x
    WHERE a.status IN ('confirmed', 'conflict') AND x.d >= r.today ${prop}`;
  const { rows } = await pool.query(
    `${DAYS}
     SELECT a.id, a.inquiry_id, a.status, a.starts_at, a.ends_at, to_char(x.d, 'YYYY-MM-DD') AS day,
            p.slug, p.title AS property_title, c.full_name, c.phone, i.status AS inquiry_status,
            (SELECT buyer_type FROM marketing.buyer_qualifications WHERE inquiry_id = a.inquiry_id ORDER BY created_at DESC, id DESC LIMIT 1) AS buyer_type,
            (SELECT agency_name FROM marketing.buyer_qualifications WHERE inquiry_id = a.inquiry_id ORDER BY created_at DESC, id DESC LIMIT 1) AS agency_name,
            (SELECT purchase_mode FROM marketing.buyer_qualifications WHERE inquiry_id = a.inquiry_id ORDER BY created_at DESC, id DESC LIMIT 1) AS purchase_mode
       ${base} AND ${RANGE_SQL[rango]}
      ORDER BY a.starts_at, a.id LIMIT 500`, params);
  const counts = (await pool.query(
    `${DAYS}
     SELECT count(*) FILTER (WHERE x.d = r.today)::int AS hoy,
            count(*) FILTER (WHERE x.d = r.today + 1)::int AS manana,
            count(*) FILTER (WHERE x.d BETWEEN r.today AND r.week_end)::int AS semana,
            count(*) FILTER (WHERE x.d > r.week_end)::int AS proximas,
            count(*)::int AS todas
       ${base}`, params)).rows[0];
  const today = (await pool.query(`SELECT to_char(($1::timestamptz AT TIME ZONE '${TZ}')::date, 'YYYY-MM-DD') AS today`, [now])).rows[0].today;
  return { rango, hoy: today, citas: rows, contadores: counts };
}

// ── Estadísticas de captación ─────────────────────────────────────────────────
const ZERO = (values, rows) => values.map((valor) => {
  const r = rows.find((x) => x.valor === valor);
  return { valor, contactos: r?.contactos ?? 0, consultas: r?.consultas ?? 0 };
});

/**
 * Captación sin tasas de conversión (no hay un número fiable de visitantes). Cada tabla dice si
 * cuenta CONTACTOS ÚNICOS (una persona una vez) o CONSULTAS (una persona interesada en dos inmuebles
 * cuenta dos): por eso las sumas por fuente pueden superar el total de contactos únicos.
 */
export async function stats(pool, query, now) {
  const { params, whereSql } = scope(parseFilters(query), now);
  const cte = `WITH s AS (
    SELECT i.id, i.contact_id, ${SOURCE} AS source, ${effKindSql('i')} AS kind,
           COALESCE(NULLIF(lower(${effSql('i', 'medium')}), ''), '—') AS medium, COALESCE(NULLIF(lower(${effSql('i', 'campaign')}), ''), '—') AS campaign,
           q.buyer_type, q.purchase_mode, q.purchase_timeframe,
           EXISTS (SELECT 1 FROM marketing.appointments a WHERE a.inquiry_id = i.id AND a.status = 'confirmed') AS has_visit
      ${FROM} ${whereSql})`;
  const [totals, bySource, types, modes, timeframes, consents, byKind, byCampaign] = (await Promise.all([
    pool.query(`${cte} SELECT count(DISTINCT contact_id)::int AS contacts, count(*)::int AS inquiries FROM s`, params),
    pool.query(`${cte} SELECT source, count(DISTINCT contact_id)::int AS contacts, count(*)::int AS inquiries,
                       count(*) FILTER (WHERE has_visit)::int AS confirmed_visits
                  FROM s GROUP BY source ORDER BY count(*) DESC, source LIMIT 50`, params),
    pool.query(`${cte} SELECT buyer_type AS valor, count(DISTINCT contact_id)::int AS contactos, count(*)::int AS consultas FROM s GROUP BY 1`, params),
    pool.query(`${cte} SELECT purchase_mode AS valor, count(DISTINCT contact_id)::int AS contactos, count(*)::int AS consultas FROM s GROUP BY 1`, params),
    pool.query(`${cte} SELECT purchase_timeframe AS valor, count(DISTINCT contact_id)::int AS contactos, count(*)::int AS consultas FROM s GROUP BY 1`, params),
    pool.query(`${cte} SELECT x.purpose, count(*) FILTER (WHERE x.status = 'granted')::int AS granted
                  FROM (SELECT DISTINCT ON (cs.contact_id, cs.purpose) cs.contact_id, cs.purpose, cs.status
                          FROM marketing.consents cs WHERE cs.contact_id IN (SELECT contact_id FROM s)
                         ORDER BY cs.contact_id, cs.purpose, cs.recorded_at DESC, cs.id DESC) x GROUP BY x.purpose`, params),
    pool.query(`${cte} SELECT kind, count(DISTINCT contact_id)::int AS contacts, count(*)::int AS inquiries FROM s GROUP BY kind`, params),
    pool.query(`${cte} SELECT source, medium, campaign, count(DISTINCT contact_id)::int AS contacts, count(*)::int AS inquiries
                  FROM s WHERE kind = 'campaign' GROUP BY source, medium, campaign ORDER BY count(*) DESC, source, medium, campaign LIMIT 50`, params),
  ])).map((r) => r.rows);
  const { contacts, inquiries } = totals[0];
  const pct = (n) => (contacts ? Math.round((n / contacts) * 1000) / 10 : null);
  const granted = (purpose) => consents.find((c) => c.purpose === purpose)?.granted ?? 0;
  return {
    scope: { contacts, inquiries },
    by_source: bySource,
    buyer_types: ZERO(BUYER_TYPES, types).map(({ valor, contactos, consultas }) => ({ value: valor, contacts: contactos, inquiries: consultas })),
    // Directo, referido, campaña y desconocido son cosas distintas: «desconocido» es atribución que falta, no tráfico directo.
    by_kind: ['campaign', 'referral', 'direct', 'unknown'].map((k) => {
      const r = byKind.find((x) => x.kind === k);
      return { kind: k, contacts: r?.contacts ?? 0, inquiries: r?.inquiries ?? 0 };
    }),
    by_campaign: byCampaign,
    purchase_modes: ZERO(PURCHASE_MODES, modes).map(({ valor, contactos, consultas }) => ({ value: valor, contacts: contactos, inquiries: consultas })),
    timeframes: ZERO(TIMEFRAMES, timeframes).map(({ valor, contactos, consultas }) => ({ value: valor, contacts: contactos, inquiries: consultas })),
    consents: Object.fromEntries(CONSENT_PURPOSES.map((p) => [p, { granted: granted(p), pct: pct(granted(p)) }])),
  };
}
