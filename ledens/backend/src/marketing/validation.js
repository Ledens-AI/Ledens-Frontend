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
// Origen del tráfico (UTM, URL de entrada, referrer). Todo valor que llega del navegador es no fiable:
// se limita a una lista cerrada de caracteres, se recorta, y se descarta si parece un dato personal,
// económico, una credencial o un token (nada de eso debe acabar en una columna de marketing).
export const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];
// Letras, cifras, `_ . - + ~` y espacio. Sin `@ : / ? # = & % ( ) < >`: ni correos, ni URL, ni cadenas de consulta.
const UTM_RE = /^[\p{L}\p{N}_.\-+~ ]{1,100}$/u;
// Webs de acceso de Google, Microsoft y Apple: llegar «desde» ellas es haber iniciado sesión, no un origen del tráfico.
export const AUTH_PROVIDER_HOSTS = ['accounts.google.com', 'login.microsoftonline.com', 'login.live.com', 'login.microsoft.com', 'appleid.apple.com'];

const luhn = (digits) => {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
};

/**
 * ¿Parece un dato que no debe guardarse como etiqueta de campaña? Heurística defensiva (la defensa
 * principal es la lista cerrada de caracteres): correo, URL, JWT, token largo, IBAN, DNI/NIE,
 * teléfono y número de tarjeta. Gemela de `looksSensitive` en frontend/src/lib/attribution.js.
 */
export function looksSensitive(v) {
  const s = String(v);
  if (/[@]|:\/\/|^www\./i.test(s)) return true;
  if (/^eyJ[\w-]{8,}/.test(s)) return true;                        // JWT
  if (/[A-Za-z0-9]{32,}/.test(s)) return true;                     // hash o token hexadecimal / alfanumérico
  if (/^[A-Za-z0-9_-]{40,}$/.test(s) && /\d/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s)) return true; // base64url
  const compact = s.replace(/[\s.\-]/g, '');
  if (/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/i.test(compact) && /\d{8}/.test(compact)) return true; // IBAN
  if (/(^|[^A-Za-z0-9])[XYZ]?\d{7,8}[A-Z]($|[^A-Za-z0-9])/i.test(s)) return true;           // DNI / NIE
  if (/(^|\D)(\+|00)\d{1,3}[ .\-]?\d{6,}/.test(s)) return true;                            // teléfono internacional
  if (/(^|\D)[6-9]\d{2}[ .\-]?\d{3}[ .\-]?\d{3}(\D|$)/.test(s)) return true;               // teléfono español
  if (/^\d{13,19}$/.test(compact) && luhn(compact)) return true;                               // tarjeta
  return false;
}

export const cleanUtm = (v) => {
  const s = cleanText(v, 100);
  return s && UTM_RE.test(s) && !looksSensitive(s) ? s : null;
};

/** Solo ruta + parámetros utm_* de la URL de entrada: nada más de la query (podría llevar datos personales). */
export function cleanEntryUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 2000) return null;
  let url;
  try { url = new URL(raw, 'https://ledens.invalid'); } catch { return null; }
  const params = new URLSearchParams();
  for (const k of UTM_KEYS) { const v = cleanUtm(url.searchParams.get(k)); if (v) params.set(k, v); }
  const qs = params.toString();
  // La ruta también es un dato del navegador: solo la forma de una ficha o de la web, nunca texto libre.
  const path = /^\/[A-Za-z0-9\-._~/]*$/.test(url.pathname) ? url.pathname.slice(0, 200) : '/';
  return (path + (qs ? `?${qs}` : '')).slice(0, 400) || null;
}

/**
 * Del referrer solo servidor + ruta, nunca su query ni su fragmento. Se descarta el de nuestra propia web
 * (`ownHosts`) y el de las webs de acceso de Google/Microsoft/Apple: tras iniciar sesión el navegador llega
 * «desde» ellas y eso no dice de dónde vino la persona.
 */
export function cleanReferrer(raw, { ownHosts = [] } = {}) {
  if (typeof raw !== 'string' || !raw || raw.length > 2000) return null;
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase();
  if (AUTH_PROVIDER_HOSTS.includes(host) || ownHosts.some((h) => String(h).toLowerCase() === host)) return null;
  const path = /^\/[A-Za-z0-9\-._~/]*$/.test(url.pathname) && !looksSensitive(url.pathname.replace(/[/]/g, ' ').trim()) ? url.pathname : '';
  return `${host}${path === '/' ? '' : path}`.slice(0, 300) || null;
}

/**
 * Tipo de procedencia de una atribución (gemela exacta de `kindSql` en atribucion.js; el parecido se prueba):
 *  · campaign: trae algún parámetro utm_*.
 *  · referral: sin utm_*, llega desde otra web (no la nuestra ni un acceso con Google/Microsoft/Apple).
 *  · direct:   se capturó la entrada y no hay nada que la atribuya (enlace tecleado, marcador, app de mensajería).
 *  · unknown:  no hay atribución (consultas anteriores, API sin navegador, atribución perdida).
 */
export function attributionKind(a) {
  if (!a) return 'unknown';
  if (UTM_KEYS.some((k) => a[k])) return 'campaign';
  if (a.referrer) {
    const host = String(a.referrer).split('/')[0].toLowerCase();
    return AUTH_PROVIDER_HOSTS.includes(host) ? 'unknown' : 'referral';
  }
  return a.entry_url ? 'direct' : 'unknown';
}
/** «Valida» para que la primera atribución con información gane: campaña y referido (3) > directo (2) > desconocido (1). */
export const KIND_RANK = { campaign: 3, referral: 3, direct: 2, unknown: 1 };

export function validateAttribution(input, now = new Date(), { ownHosts = [] } = {}) {
  const a = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  let capturedAt = null;
  if (typeof a.capturedAt === 'string') {
    const t = new Date(a.capturedAt);
    const age = now - t;
    if (!Number.isNaN(t.getTime()) && age > -5 * 60_000 && age < 7 * 24 * 3600_000) capturedAt = t;
  }
  const out = {};
  for (const k of UTM_KEYS) out[k] = cleanUtm(a[k]);
  out.entry_url = cleanEntryUrl(a.entryUrl);
  out.referrer = cleanReferrer(a.referrer, { ownHosts });
  out.captured_at = capturedAt || now;
  return out;
}

/** Valida el cuerpo completo del formulario (sin el honeypot, que trata la ruta). */
export function validateInquiry(body, now = new Date(), { ownHosts = [] } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) bad('body_invalid', null, 'Solicitud no válida');
  return {
    fullName: validateName(body.fullName),
    email: validateEmail(body.email),
    phone: validatePhone(body.phone),
    lang: validateLang(body.lang),
    qualification: validateQualification(body),
    consents: validateConsents(body),
    attribution: validateAttribution(body.attribution, now, { ownHosts }),
  };
}

// ── Llamada telefónica con el propietario ───────────────────────────────────────
export const CALL_REASON_MAX = 500;

/**
 * Teléfono para una llamada: igual que validatePhone, pero el prefijo internacional es OBLIGATORIO
 * (`+34…` o `0034…`): quien llama no puede adivinar el país de un número sin prefijo. Se guarda en
 * formato `+<cifras>` (7–15 cifras, sin separadores).
 */
export function validateInternationalPhone(raw) {
  const text = cleanText(raw, 40);
  if (!text) bad('phone_required', 'phone', 'Indica tu teléfono con el prefijo internacional (por ejemplo +34 600 000 000)');
  if (!/^\+?[\d\s().\-]+$/.test(text)) bad('phone_invalid', 'phone', 'El teléfono no es válido');
  const digits = text.replace(/\D/g, '');
  if (!text.startsWith('+') && !digits.startsWith('00')) {
    bad('phone_prefix_required', 'phone', 'Incluye el prefijo internacional, por ejemplo +34 600 000 000');
  }
  const national = text.startsWith('+') ? digits : digits.slice(2);
  if (national.length < 7 || national.length > 15 || national.startsWith('0')) bad('phone_invalid', 'phone', 'El teléfono no es válido');
  return `+${national}`;
}

/**
 * Solicitud de llamada: nombre, correo de la cuenta, teléfono internacional, idioma preferido, motivo
 * opcional, consentimientos opcionales y atribución. NO lleva datos económicos ni precualificación: si
 * llegasen en el cuerpo, se ignoran (nunca se leen).
 */
export function validateCallRequest(body, now = new Date(), { ownHosts = [] } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) bad('body_invalid', null, 'Solicitud no válida');
  const reason = cleanNote(body.reason);
  if (reason.length > CALL_REASON_MAX) bad('reason_invalid', 'reason', `Resume el motivo en ${CALL_REASON_MAX} caracteres como máximo`);
  const lang = validateLang(body.preferredLanguage ?? body.lang);
  return {
    intent: 'call',
    fullName: validateName(body.fullName),
    email: validateEmail(body.email),
    phone: validateInternationalPhone(body.phone),
    lang,
    reason: reason || null,
    consents: validateConsents(body),
    attribution: validateAttribution(body.attribution, now, { ownHosts }),
  };
}
