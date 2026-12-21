import { isToken, newToken, sha256 } from './cal.js';
import { AUTH_PROVIDER_HOSTS, KIND_RANK, UTM_KEYS, attributionKind, cleanUtm } from './validation.js';

// Atribución del tráfico de /inmuebles (ver ledens/backend/INMUEBLES.md, «Atribución»).
//
// El navegador guarda la atribución (UTM, URL de entrada, referrer) solo en memoria. Para que
// sobreviva al viaje a Google/Microsoft, a un registro con recarga o al cambio de página, el
// visitante que EMPIEZA a crear una cuenta o a iniciar sesión para pedir una visita la deja
// unas horas en `marketing.attribution_flows`, atada a un identificador opaco. Nada de esto se
// guarda al ver la ficha: solo cuando la persona decide seguir adelante.

/** Cuánto vive la atribución temporal: un registro + verificación + formulario sobrados, sin retener nada más. */
export const FLOW_TTL_MS = 2 * 3600_000;
const COLUMNS = [...UTM_KEYS, 'entry_url', 'referrer'];

// ── SQL: tipo de procedencia y origen efectivo ───────────────────────────────
// Se deduce SIEMPRE de lo guardado (no hay una columna que se pueda desincronizar), con las mismas
// reglas que `attributionKind()`; test/inmuebles-atribucion.test.js comprueba que coinciden.
const HOSTS_SQL = AUTH_PROVIDER_HOSTS.map((h) => `'${h}'`).join(', '); // constante del código, nunca del cliente
const has = (a, col) => `NULLIF(${a}.${col}, '') IS NOT NULL`;

/** Tipo de procedencia capturado automáticamente: campaign | referral | direct | unknown. */
export const kindSql = (a = 'i') => `(CASE
  WHEN ${UTM_KEYS.map((k) => has(a, k)).join(' OR ')} THEN 'campaign'
  WHEN ${has(a, 'referrer')} THEN (CASE WHEN lower(split_part(${a}.referrer, '/', 1)) IN (${HOSTS_SQL}) THEN 'unknown' ELSE 'referral' END)
  WHEN ${has(a, 'entry_url')} THEN 'direct'
  ELSE 'unknown' END)`;

/** campaign y referral (3) > direct (2) > unknown (1): una atribución solo se reemplaza por otra de mayor rango. */
export const rankSql = (a = 'i') => `(CASE ${kindSql(a)} WHEN 'campaign' THEN 3 WHEN 'referral' THEN 3 WHEN 'direct' THEN 2 ELSE 1 END)`;

/** Tipo efectivo: el asignado a mano si lo hay, si no el capturado. */
export const effKindSql = (a = 'i') => `COALESCE(${a}.origin_override->>'kind', ${kindSql(a)})`;
/** Un campo del origen efectivo (el manual sustituye al capturado por completo, campo a campo). */
export const effSql = (a, field) => `(CASE WHEN ${a}.origin_override IS NULL THEN ${a}.utm_${field} ELSE ${a}.origin_override->>'${field}' END)`;
const effHostSql = (a) => `(CASE WHEN ${a}.origin_override IS NULL THEN split_part(${a}.referrer, '/', 1) ELSE ${a}.origin_override->>'source' END)`;

/**
 * Clave de agrupación y filtro del panel. Las claves reservadas llevan paréntesis o `:`, que una
 * etiqueta utm_* limpia nunca puede contener: ninguna campaña se confunde con «Directo».
 *   <fuente> (campaña) · referido:<web> · (directo) · (desconocido) · (sin fuente)
 */
export const originKeySql = (a = 'i') => `(CASE ${effKindSql(a)}
  WHEN 'campaign' THEN COALESCE(NULLIF(lower(${effSql(a, 'source')}), ''), '(sin fuente)')
  WHEN 'referral' THEN 'referido:' || COALESCE(NULLIF(regexp_replace(lower(${effHostSql(a)}), '^www[.]', ''), ''), '(web)')
  WHEN 'direct' THEN '(directo)'
  ELSE '(desconocido)' END)`;

/** El origen efectivo de una fila ya leída (misma lógica que el SQL, para la ficha y el histórico). */
export function originOf(row) {
  const o = row.origin_override;
  if (o) return { kind: o.kind, source: o.source ?? null, medium: o.medium ?? null, campaign: o.campaign ?? null, content: o.content ?? null, term: o.term ?? null, manual: true };
  const kind = attributionKind(row);
  return {
    kind,
    source: kind === 'referral' ? String(row.referrer).split('/')[0] : row.utm_source ?? null,
    medium: row.utm_medium ?? null, campaign: row.utm_campaign ?? null, content: row.utm_content ?? null, term: row.utm_term ?? null,
    manual: false,
  };
}

/** Texto corto del origen para correos del equipo. */
export function originText(row) {
  const o = originOf(row);
  if (o.kind === 'campaign') return [o.source, o.medium, o.campaign, o.content].filter(Boolean).join(' / ') || 'campaña sin fuente';
  if (o.kind === 'referral') return `referido desde ${o.source}`;
  if (o.kind === 'direct') return 'directo';
  return 'desconocido';
}

// ── Elegir la primera atribución con información ─────────────────────────────
/**
 * De varias atribuciones del mismo comprador y el mismo inmueble (la del navegador y las temporales
 * del servidor) gana la PRIMERA con información: campaña o referido antes que directo, y directo antes
 * que desconocido; a igualdad de rango, la capturada antes. Un acceso posterior sin UTM (volver de
 * Google, un enlace directo) nunca pisa la que ya tenía parámetros.
 */
export function pickAttribution(candidates) {
  const list = candidates.filter(Boolean).map((a) => ({ a, rank: KIND_RANK[attributionKind(a)], at: new Date(a.captured_at).getTime() || 0 }));
  if (!list.length) return null;
  list.sort((x, y) => y.rank - x.rank || x.at - y.at);
  return list[0].a;
}

const fromRow = (r) => ({ ...Object.fromEntries(COLUMNS.map((c) => [c, r[c] ?? null])), captured_at: r.captured_at });

// ── Atribución temporal del servidor ─────────────────────────────────────────
/**
 * Guarda la atribución de un visitante que va a crear una cuenta o iniciar sesión y devuelve el
 * identificador opaco (solo se guarda su SHA-256). Sin nada que conservar (tráfico directo o
 * desconocido) no guarda nada: lo directo es la ausencia de atribución y se reconstruye solo.
 * `attribution` ya viene saneado por validateAttribution().
 */
export async function createFlow(db, { propertyId, attribution, now }) {
  const kind = attributionKind(attribution);
  if (kind !== 'campaign' && kind !== 'referral') return null;
  await purgeFlows(db, now);
  const token = newToken();
  const a = attribution;
  await db.query(
    `INSERT INTO marketing.attribution_flows
       (token_hash, property_id, utm_source, utm_medium, utm_campaign, utm_content, utm_term, entry_url, referrer, captured_at, created_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [sha256(token), propertyId, a.utm_source, a.utm_medium, a.utm_campaign, a.utm_content, a.utm_term, a.entry_url, a.referrer, a.captured_at, now,
      new Date(now.getTime() + FLOW_TTL_MS)]);
  return { token, expiresAt: new Date(now.getTime() + FLOW_TTL_MS) };
}

/** `state` de OAuth → SHA-256 con prefijo propio (nunca se compara ni se guarda el `state` en claro). */
export const stateHash = (state) => sha256(`oauth-state:${state}`);

/**
 * Al ARRANCAR un login con Google/Microsoft desde la ficha de un inmueble: ata la atribución al
 * `state` de ese intento. Solo si el identificador existe, no ha caducado, nadie lo ha usado ya y
 * es de ESE inmueble (el slug de `?destino=`). No decide nada de la autenticación.
 */
export async function attachOAuthState(db, { token, slug, state, now }) {
  if (!isToken(token) || typeof state !== 'string' || !state) return false;
  const { rowCount } = await db.query(
    `UPDATE marketing.attribution_flows f SET oauth_state_hash = $3
      WHERE f.token_hash = $1 AND f.expires_at > $4 AND f.user_id IS NULL
        AND f.property_id IN (SELECT id FROM marketing.properties WHERE slug = $2
                              UNION SELECT property_id FROM marketing.property_slug_history WHERE slug = $2)`,
    [sha256(token), slug, stateHash(state), now]);
  return rowCount > 0;
}

/**
 * Al TERMINAR el login (el `state` ya se ha comprobado contra su cookie): la atribución pasa a ser de
 * esa cuenta y el `state` se gasta. Así el retorno a la ficha, que ya no trae nada en la URL, la recupera
 * por la sesión.
 */
export async function bindOAuthState(db, { state, userId, now }) {
  if (typeof state !== 'string' || !state || !userId) return false;
  const { rowCount } = await db.query(
    `UPDATE marketing.attribution_flows SET user_id = $2, oauth_state_hash = NULL
      WHERE oauth_state_hash = $1 AND expires_at > $3 AND user_id IS NULL`, [stateHash(state), userId, now]);
  return rowCount > 0;
}

/**
 * Un login con Google/Microsoft que NO termina (la persona cancela, la cuenta ya existe con contraseña, el proveedor
 * falla): la atribución sigue sin dueño y la persona volverá a /auth a probar otro método. Su identificador en claro
 * no se guarda (solo el SHA-256), así que se emite uno nuevo para esa misma atribución y se devuelve para la URL
 * de retorno. El anterior deja de valer (la página que lo tenía ya no existe).
 */
export async function reissueOAuthFlow(db, { state, now }) {
  if (typeof state !== 'string' || !state) return null;
  const token = newToken();
  const { rowCount } = await db.query(
    `UPDATE marketing.attribution_flows SET token_hash = $2, oauth_state_hash = NULL
      WHERE oauth_state_hash = $1 AND expires_at > $3 AND user_id IS NULL`, [stateHash(state), sha256(token), now]);
  return rowCount > 0 ? token : null;
}

/**
 * La atribución de esta consulta: la del navegador (`attribution`, ya saneada) y las temporales de esta
 * cuenta para este inmueble (las atadas por OAuth y, si llega, la del identificador `token`, que desde
 * este momento queda ligado a la cuenta). Gana la primera con información (`pickAttribution`).
 */
export async function resolveAttribution(db, { propertyId, userId, token, attribution, now }) {
  if (isToken(token)) {
    await db.query(
      `UPDATE marketing.attribution_flows SET user_id = $2
        WHERE token_hash = $1 AND property_id = $3 AND expires_at > $4 AND (user_id IS NULL OR user_id = $2)`,
      [sha256(token), userId, propertyId, now]);
  }
  const { rows } = await db.query(
    `SELECT ${[...COLUMNS, 'captured_at'].join(', ')} FROM marketing.attribution_flows
      WHERE user_id = $1 AND property_id = $2 AND expires_at > $3 ORDER BY captured_at`, [userId, propertyId, now]);
  return pickAttribution([attribution, ...rows.map(fromRow)]);
}

export async function purgeFlows(db, now) {
  await db.query('DELETE FROM marketing.attribution_flows WHERE expires_at < $1', [now]);
}

// ── Origen asignado a mano (panel) ───────────────────────────────────────────
export const ORIGIN_KINDS = ['campaign', 'referral', 'direct', 'unknown'];
/** Valida el origen que escribe un administrador con las MISMAS reglas que el que llega del navegador. */
export function cleanOrigin(input) {
  const o = input && typeof input === 'object' && !Array.isArray(input) ? input : null;
  if (!o || !ORIGIN_KINDS.includes(o.kind)) return { error: 'kind', message: 'Elige el tipo de origen' };
  if (o.kind === 'direct' || o.kind === 'unknown') return { value: { kind: o.kind, source: null, medium: null, campaign: null, content: null, term: null } };
  const value = { kind: o.kind };
  for (const f of ['source', 'medium', 'campaign', 'content', 'term']) {
    const raw = o.kind === 'referral' && f === 'source' && typeof o[f] === 'string' ? o[f].trim().replace(/^www\./i, '') : o[f];
    const present = typeof raw === 'string' && raw.trim() !== '';
    value[f] = present ? cleanUtm(raw) : null;
    if (present && value[f] === null) return { error: f, message: 'Solo letras, cifras, espacios y _ . - + ~ (sin correos, teléfonos, enlaces ni códigos)' };
  }
  if (!value.source) return { error: 'source', message: o.kind === 'referral' ? 'Indica la web de procedencia' : 'Indica la fuente (utm_source)' };
  if (o.kind === 'referral') Object.assign(value, { medium: null, campaign: null, content: null, term: null });
  return { value };
}
