// Validación y saneado de lo que llega del formulario de precualificación.
// El servidor no se fía del navegador: repite aquí todas las reglas del frontend
// (ledens/frontend/src/lib/inmuebleForm.js) y descarta lo que no corresponde.

export const BUYER_TYPES = ['particular', 'inmobiliaria'];
export const PURCHASE_MODES = ['contado', 'hipoteca', 'condicionada_venta', 'valorando'];
export const SAVINGS_RANGES = ['lt_50k', '50k_75k', '75k_100k', '100k_150k', 'gt_150k', 'prefiero_comentarlo'];
export const MORTGAGE_STATUSES = ['preaprobada', 'solicitando', 'sin_consultar'];
export const TIMEFRAMES = ['lt_30d', '1_3m', '3_6m', 'gt_6m', 'explorando'];
export const INQUIRY_STATUSES = ['nuevo_interesado', 'pendiente_de_visita', 'visita_confirmada', 'visita_realizada', 'oferta_recibida', 'no_interesado', 'operacion_cerrada'];
export const CONSENT_PURPOSES = ['property_alerts', 'renovation_marketing'];
// Versiones de los textos de consentimiento que el frontend puede enviar. Al cambiar
// un texto (ES o EN) se añade una versión nueva aquí y en frontend/src/data/inmuebles.js.
export const CONSENT_VERSIONS = ['inmuebles-2026-12-18'];
// Con contado no hay entrada que financiar: la pregunta de ahorros no se hace.
export const SAVINGS_APPLIES_TO = new Set(['hipoteca', 'condicionada_venta', 'valorando']);

export class ValidationError extends Error {
  constructor(code, field, message) {
    super(message);
    this.status = 400;
    this.code = code;
    this.field = field;
  }
}
const bad = (code, field, message) => { throw new ValidationError(code, field, message); };

/** Texto de una línea: NFC, sin caracteres de control, espacios colapsados, recortado. */
export function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const s = value.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max) : s;
}

export const NOTE_MAX = 2000;
/** Medios por los que un interesado puede pedir la retirada de un consentimiento (se registra cuál, nunca texto libre). */
export const WITHDRAWAL_VIAS = ['email', 'telefono', 'whatsapp', 'presencial', 'otro'];

/**
 * Nota interna de varias líneas: NFC, sin caracteres de control (salvo el salto de línea), espacios
 * de cada línea colapsados, como mucho una línea en blanco seguida, recortada. Vacía ⇒ ''.
 */
export function cleanNote(value) {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const s = value.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ')
    .split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return s;
}

const NAME_RE = /^[\p{L}\p{M}][\p{L}\p{M}\p{N} '’.\-]*$/u;
export function validateName(raw) {
  const name = cleanText(raw, 121);
  if (!name) bad('name_required', 'fullName', 'Indica tu nombre y apellidos');
  if (name.length > 120 || name.length < 3 || !NAME_RE.test(name) || name.split(' ').filter(Boolean).length < 2) {
    bad('name_invalid', 'fullName', 'Indica tu nombre y apellidos');
  }
  return name;
}

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;
export function validateEmail(raw) {
  const email = cleanText(raw, 255).toLowerCase();
  if (!email) bad('email_required', 'email', 'Indica tu correo electrónico');
  if (email.length > 254 || !EMAIL_RE.test(email) || email.includes('..')) bad('email_invalid', 'email', 'El correo electrónico no es válido');
  return email;
}

/** Teléfono internacional: `+` opcional al inicio y 7–15 cifras; se guarda sin separadores. */
export function validatePhone(raw) {
  const text = cleanText(raw, 40);
  if (!text) bad('phone_required', 'phone', 'Indica tu teléfono');
  if (!/^\+?[\d\s().\-]+$/.test(text)) bad('phone_invalid', 'phone', 'El teléfono no es válido');
  let digits = text.replace(/\D/g, '');
  let plus = text.startsWith('+');
  if (!plus && digits.startsWith('00')) { plus = true; digits = digits.slice(2); }
  if (digits.length < 7 || digits.length > 15) bad('phone_invalid', 'phone', 'El teléfono no es válido');
  return (plus ? '+' : '') + digits;
}

function oneOf(raw, allowed, code, field, message) {
  if (typeof raw !== 'string' || !allowed.includes(raw)) bad(code, field, message);
  return raw;
}

export const AGENCY_MESSAGE_MAX = 1000;

/**
 * Respuestas de precualificación. Lo que no aplica se descarta: a la modalidad elegida (ahorros, hipoteca) y,
 * en una inmobiliaria, todo lo económico (solo da su nombre y, si quiere, lo que desea contarnos).
 * Sin `buyerType` es un particular (formularios cargados antes de este campo).
 */
export function validateQualification(input) {
  const buyerType = input.buyerType === undefined || input.buyerType === null || input.buyerType === ''
    ? 'particular' : oneOf(input.buyerType, BUYER_TYPES, 'buyer_type_invalid', 'buyerType', 'Indica si eres particular o inmobiliaria');
  if (buyerType === 'inmobiliaria') {
    const agencyName = cleanText(input.agencyName, 121);
    if (!agencyName) bad('agency_name_required', 'agencyName', 'Indica el nombre de la inmobiliaria');
    if (agencyName.length < 2 || agencyName.length > 120) bad('agency_name_invalid', 'agencyName', 'El nombre de la inmobiliaria no es válido');
    const message = cleanNote(input.agencyMessage);
    if (message.length > AGENCY_MESSAGE_MAX) bad('agency_message_invalid', 'agencyMessage', `Resume el mensaje en ${AGENCY_MESSAGE_MAX} caracteres como máximo`);
    return { buyerType, agencyName, agencyMessage: message || null, purchaseMode: null, savingsRange: null, mortgageStatus: null, purchaseTimeframe: null };
  }
  const purchaseMode = oneOf(input.purchaseMode, PURCHASE_MODES, 'purchase_mode_invalid', 'purchaseMode', 'Elige cómo piensas comprar');
  const purchaseTimeframe = oneOf(input.purchaseTimeframe, TIMEFRAMES, 'timeframe_invalid', 'purchaseTimeframe', 'Elige el plazo previsto de compra');
  let savingsRange = null;
  if (SAVINGS_APPLIES_TO.has(purchaseMode) && input.savingsRange != null && input.savingsRange !== '') {
    savingsRange = oneOf(input.savingsRange, SAVINGS_RANGES, 'savings_invalid', 'savingsRange', 'La opción de ahorros no es válida');
  }
  let mortgageStatus = null;
  if (purchaseMode === 'hipoteca') {
    mortgageStatus = oneOf(input.mortgageStatus, MORTGAGE_STATUSES, 'mortgage_invalid', 'mortgageStatus', 'Indica cómo va tu financiación');
  }
  return { buyerType, agencyName: null, agencyMessage: null, purchaseMode, savingsRange, mortgageStatus, purchaseTimeframe };
}

/** Las dos casillas son opcionales y llegan como booleanos estrictos. */
export function validateConsents(input) {
  const c = input.consents && typeof input.consents === 'object' ? input.consents : {};
  for (const key of ['propertyAlerts', 'renovationMarketing']) {
    if (c[key] !== undefined && typeof c[key] !== 'boolean') bad('consent_invalid', 'consents', 'Los consentimientos no son válidos');
  }
  if (typeof input.consentVersion !== 'string' || !CONSENT_VERSIONS.includes(input.consentVersion)) {
    bad('consent_version_invalid', 'consentVersion', 'La versión del texto legal no es válida. Recarga la página.');
  }
  return {
    version: input.consentVersion,
    property_alerts: c.propertyAlerts === true,
    renovation_marketing: c.renovationMarketing === true,
  };
}

export function validateLang(raw) {
  return raw === 'en' ? 'en' : 'es';
}

// ── Atribución ───────────────────────────────────────────────────────────────
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'];
const UTM_RE = /^[\p{L}\p{N}_.\-+~:/@ ]{1,100}$/u;
export const cleanUtm = (v) => {
  const s = cleanText(v, 100);
  return s && UTM_RE.test(s) ? s : null;
};

/** Solo ruta + parámetros utm_* de la URL de entrada: nada más de la query (podría llevar datos personales). */
export function cleanEntryUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 2000) return null;
  let url;
  try { url = new URL(raw, 'https://ledens.invalid'); } catch { return null; }
  const params = new URLSearchParams();
  for (const k of UTM_KEYS) { const v = cleanUtm(url.searchParams.get(k)); if (v) params.set(k, v); }
  const qs = params.toString();
  return (url.pathname.slice(0, 200) + (qs ? `?${qs}` : '')).slice(0, 400) || null;
}

/** Del referrer solo servidor + ruta, nunca su query ni su fragmento. */
export function cleanReferrer(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 2000) return null;
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  return `${url.hostname}${url.pathname === '/' ? '' : url.pathname}`.slice(0, 300) || null;
}

export function validateAttribution(input, now = new Date()) {
  const a = input && typeof input === 'object' ? input : {};
  let capturedAt = null;
  if (typeof a.capturedAt === 'string') {
    const t = new Date(a.capturedAt);
    const age = now - t;
    if (!Number.isNaN(t.getTime()) && age > -5 * 60_000 && age < 7 * 24 * 3600_000) capturedAt = t;
  }
  return {
    utm_source: cleanUtm(a.utm_source),
    utm_medium: cleanUtm(a.utm_medium),
    utm_campaign: cleanUtm(a.utm_campaign),
    utm_content: cleanUtm(a.utm_content),
    entry_url: cleanEntryUrl(a.entryUrl),
    referrer: cleanReferrer(a.referrer),
    captured_at: capturedAt || now,
  };
}

/** Valida el cuerpo completo del formulario (sin el honeypot, que trata la ruta). */
export function validateInquiry(body, now = new Date()) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) bad('body_invalid', null, 'Solicitud no válida');
  return {
    fullName: validateName(body.fullName),
    email: validateEmail(body.email),
    phone: validatePhone(body.phone),
    lang: validateLang(body.lang),
    qualification: validateQualification(body),
    consents: validateConsents(body),
    attribution: validateAttribution(body.attribution, now),
  };
}
