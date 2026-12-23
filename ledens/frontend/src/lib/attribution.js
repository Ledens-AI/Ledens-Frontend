// Origen del tráfico (UTM, URL de entrada, referrer) de quien llega a la ficha de un inmueble, p. ej.
// desde Idealista o Fotocasa. Vive SOLO EN MEMORIA: nada en cookies, localStorage ni sessionStorage, y no
// viaja a ninguna herramienta de analítica o publicidad. Solo llega al servidor cuando la persona
//   · empieza a crear una cuenta o a iniciar sesión para pedir una visita (el servidor la guarda 2 h con un
//     identificador opaco, para que sobreviva al viaje a Google/Microsoft o a una recarga), o
//   · envía el formulario de precualificación, o
//   · envía el formulario de valoración de reformas (LeadModal; ver backend/REFORMAS.md).
// Como no depende de ninguna cookie, no depende de las preferencias de cookies (analítica o marketing) ni
// condiciona ver el inmueble ni pedir la visita. Ver backend/INMUEBLES.md, «Atribución».
export const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];
// Gemela de backend/src/marketing/validation.js: el servidor repite estas reglas, aquí solo se evita guardar
// en memoria (y enviar) lo que el servidor descartaría.
const UTM_RE = /^[\p{L}\p{N}_.\-+~ ]{1,100}$/u;
const AUTH_PROVIDER_HOSTS = ['accounts.google.com', 'login.microsoftonline.com', 'login.live.com', 'login.microsoft.com', 'appleid.apple.com'];
export const FLOW_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const FLOW_PARAM = 'atr';

const luhn = (digits) => {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
};

/** ¿Parece un correo, enlace, teléfono, DNI, IBAN, tarjeta o token? Esos valores no son una etiqueta de campaña. */
export function looksSensitive(v) {
  const s = String(v);
  if (/[@]|:\/\/|^www\./i.test(s)) return true;
  if (/^eyJ[\w-]{8,}/.test(s)) return true;
  if (/[A-Za-z0-9]{32,}/.test(s)) return true;
  if (/^[A-Za-z0-9_-]{40,}$/.test(s) && /\d/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s)) return true;
  const compact = s.replace(/[\s.\-]/g, '');
  if (/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/i.test(compact) && /\d{8}/.test(compact)) return true;
  if (/(^|[^A-Za-z0-9])[XYZ]?\d{7,8}[A-Z]($|[^A-Za-z0-9])/i.test(s)) return true;
  if (/(^|\D)(\+|00)\d{1,3}[ .\-]?\d{6,}/.test(s)) return true;
  if (/(^|\D)[6-9]\d{2}[ .\-]?\d{3}[ .\-]?\d{3}(\D|$)/.test(s)) return true;
  if (/^\d{13,19}$/.test(compact) && luhn(compact)) return true;
  return false;
}

/** Un valor utm_* limpio, o '' si no es válido (caracteres no permitidos, demasiado largo o con aspecto de dato personal). */
export function cleanUtm(v) {
  const s = typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() : '';
  return s && UTM_RE.test(s) && !looksSensitive(s) ? s : '';
}

const SAFE_PATH = /^\/[A-Za-z0-9\-._~/]*$/;

/** Pura: de una URL y un referrer saca la atribución, o null si la URL no es válida. */
export function parseAttribution({ href, referrer = '', ownOrigin = '', now = new Date() }) {
  let url;
  try { url = new URL(href); } catch { return null; }
  const out = {};
  const keep = new URLSearchParams();
  for (const k of UTM_KEYS) {
    const v = cleanUtm(url.searchParams.get(k) || '');
    if (v) { out[k] = v; keep.set(k, v); }
  }
  // Solo ruta + parámetros utm_*: el resto de la query podría llevar datos personales.
  out.entryUrl = (SAFE_PATH.test(url.pathname) ? url.pathname : '/') + (keep.toString() ? `?${keep}` : '');
  try {
    const r = new URL(referrer);
    if ((r.protocol === 'https:' || r.protocol === 'http:') && r.origin !== ownOrigin && !AUTH_PROVIDER_HOSTS.includes(r.hostname.toLowerCase())) {
      out.referrer = r.origin + (r.pathname === '/' || !SAFE_PATH.test(r.pathname) ? '' : r.pathname);
    }
  } catch { /* sin referrer */ }
  out.capturedAt = now.toISOString();
  return out;
}

/** campaign (algún utm_*) · referral (viene de otra web) · direct (se capturó la entrada y nada la atribuye) · unknown. */
export function attributionKind(a) {
  if (!a) return 'unknown';
  if (UTM_KEYS.some((k) => a[k])) return 'campaign';
  if (a.referrer) return 'referral';
  return a.entryUrl ? 'direct' : 'unknown';
}
const RANK = { campaign: 3, referral: 3, direct: 2, unknown: 1 };
/** ¿Hay algo que merezca conservar al cambiar de página? Directo y desconocido son ausencia de atribución. */
export const hasSource = (a) => RANK[attributionKind(a)] === 3;

// ── Estado en memoria (se pierde al recargar o salir: es lo que se quiere) ─────
let landing = null;          // la entrada de este documento: { attribution, path, isFicha }
const byProperty = new Map(); // slug → atribución de ESA ficha (la primera con información; nunca se mezcla entre inmuebles)
const flowTokens = new Map(); // slug → identificador opaco de la atribución temporal del servidor
const FICHA_PATH = /^\/inmuebles\/[a-z0-9]+(?:-[a-z0-9]+)*\/?$/;

const here = (win) => parseAttribution({ href: win.location.href, referrer: win.document.referrer, ownOrigin: win.location.origin });

/**
 * Se llama una vez al cargar la web (main.jsx): recuerda cómo entró este documento. Si entró por una página
 * que no es una ficha (la lista de inmuebles, la portada…) con campaña, esa atribución vale para las fichas
 * que abra a continuación sin salir de la web.
 */
export function captureLanding(win = typeof window !== 'undefined' ? window : null) {
  if (!win || landing) return landing?.attribution || null;
  const attribution = here(win);
  landing = { attribution, path: win.location.pathname, isFicha: FICHA_PATH.test(win.location.pathname) };
  return attribution;
}
export const captureAttribution = captureLanding; // nombre anterior

const remember = (slug, a) => {
  const prev = byProperty.get(slug);
  if (!prev || RANK[attributionKind(a)] > RANK[attributionKind(prev)]) byProperty.set(slug, a); // gana la primera con información
};

/**
 * Se llama al entrar en la ficha de un inmueble (y al volver a ella): captura SU atribución.
 *  · Los utm_* son los de la URL de esa ficha.
 *  · El referrer solo cuenta si esa ficha fue la página con la que se cargó el documento (en una navegación
 *    interna el referrer del documento no es de esta ficha).
 *  · Sin utm_* propios, vale la campaña de la página de entrada si no era una ficha (nunca la de otra ficha).
 * Una atribución posterior sin información (volver de Google, un acceso directo) no sustituye a la primera.
 */
export function captureForProperty(slug, win = typeof window !== 'undefined' ? window : null) {
  if (!win || !slug) return null;
  let a = parseAttribution({ href: win.location.href, referrer: '', ownOrigin: win.location.origin });
  if (!a) return null;
  if (landing && landing.path === win.location.pathname && landing.attribution?.referrer) a = { ...a, referrer: landing.attribution.referrer };
  if (!hasSource(a) && landing && !landing.isFicha && hasSource(landing.attribution)) a = landing.attribution;
  remember(slug, a);
  // Identificador de la atribución temporal que trae la URL de retorno de un registro o inicio de sesión.
  const token = new URLSearchParams(win.location.search).get(FLOW_PARAM);
  if (token && FLOW_TOKEN_RE.test(token)) flowTokens.set(slug, token);
  return byProperty.get(slug);
}

/** La atribución que se envía con la consulta de ese inmueble. */
export const getAttribution = (slug) => byProperty.get(slug) || (landing && !landing.isFicha && hasSource(landing.attribution) ? landing.attribution : null);
export const getFlowToken = (slug) => flowTokens.get(slug) || undefined;
/** Cómo se entró en la web, para el formulario de valoración de reformas (solo se envía si se envía el formulario). */
export const getLandingAttribution = () => landing?.attribution || null;

/** Terminado el proceso, el identificador ya no hace falta: se olvida y sale de la barra de direcciones. */
export function forgetFlow(slug, win = typeof window !== 'undefined' ? window : null) {
  flowTokens.delete(slug);
  if (!win) return;
  try {
    const u = new URL(win.location.href);
    if (u.searchParams.has(FLOW_PARAM)) { u.searchParams.delete(FLOW_PARAM); win.history.replaceState(win.history.state, '', u.pathname + u.search + u.hash); }
  } catch { /* sin history */ }
}

/**
 * Antes de salir hacia el registro, el inicio de sesión o Google/Microsoft: deja la atribución unas horas en el
 * servidor y devuelve su identificador opaco. Si no hay atribución con información, o el servidor no contesta en
 * `timeoutMs`, devuelve null y el proceso sigue igual: pedir una visita nunca depende de esto.
 */
export async function ensureFlow(slug, { fetchImpl = typeof fetch === 'function' ? fetch : null, timeoutMs = 2500 } = {}) {
  const known = flowTokens.get(slug);
  if (known) return known;
  const a = getAttribution(slug);
  if (!fetchImpl || !hasSource(a)) return null;
  try {
    const res = await fetchImpl(`/api/inmuebles/${encodeURIComponent(slug)}/atribucion`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', body: JSON.stringify({ attribution: a }),
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined,
    });
    if (!res.ok) return null;
    const { token } = await res.json();
    if (typeof token !== 'string' || !FLOW_TOKEN_RE.test(token)) return null;
    flowTokens.set(slug, token);
    return token;
  } catch { return null; }
}

export const resetAttributionForTests = () => { landing = null; byProperty.clear(); flowTokens.clear(); };
