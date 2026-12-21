// Reglas del formulario de precualificación (puras, sin React): las usa el formulario
// y las prueba test/inmuebles.test.js. El servidor repite todas estas validaciones
// (backend/src/marketing/validation.js): estas solo evitan un viaje de ida y vuelta.

export const BUYER_TYPES = ['particular', 'inmobiliaria'];
export const AGENCY_MESSAGE_MAX = 1000;
export const PURCHASE_MODES = ['contado', 'hipoteca', 'condicionada_venta', 'valorando'];
export const SAVINGS_RANGES = ['lt_50k', '50k_75k', '75k_100k', '100k_150k', 'gt_150k', 'prefiero_comentarlo'];
export const MORTGAGE_STATUSES = ['preaprobada', 'solicitando', 'sin_consultar'];
export const TIMEFRAMES = ['lt_30d', '1_3m', '3_6m', 'gt_6m', 'explorando'];

/** Con compra al contado no hay entrada que financiar: la pregunta de ahorros no se hace. */
export const asksSavings = (mode) => mode === 'hipoteca' || mode === 'condicionada_venta' || mode === 'valorando';
/** Solo quien necesita hipoteca indica cómo va su financiación. */
export const asksMortgage = (mode) => mode === 'hipoteca';

/** Una inmobiliaria no responde la precualificación de compra: da su nombre y, si quiere, lo que desea contarnos. */
export const isAgency = (f) => f?.buyerType === 'inmobiliaria';

export const emptyForm = (account) => ({
  fullName: accountName(account), phone: '', buyerType: 'particular', agencyName: '', agencyMessage: '', purchaseMode: '', savingsRange: '', mortgageStatus: '', purchaseTimeframe: '',
  propertyAlerts: false, renovationMarketing: false, website: '',
});

const NAME_RE = /^[\p{L}\p{M}][\p{L}\p{M}\p{N} '’.\-]*$/u;

/** El nombre de la cuenta sirve de punto de partida del formulario salvo que sea el propio correo. */
export function accountName(account) {
  const n = String(account?.name || '').replace(/\s+/g, ' ').trim();
  return n && n.toLowerCase() !== String(account?.email || '').trim().toLowerCase() ? n : '';
}

const VISIT_RE = /^\/inmuebles\/([a-z0-9]+(?:-[a-z0-9]+)*)(?:\?atr=([A-Za-z0-9_-]{43}))?(?:#(visita|llamada))?$/;

/**
 * Ruta a la que vuelve quien se registra o inicia sesión para pedir una visita (o una llamada: `action = 'llamada'`).
 * Con `token` (el identificador opaco de su atribución temporal, ver lib/attribution.js) lo lleva en `?atr=`, así
 * sobrevive a recargas y a pasar del registro al inicio de sesión; sin él es la ruta de siempre. La acción elegida
 * (visita o llamada) viaja en el fragmento: nunca datos personales.
 */
export const visitPath = (slug, token, action = 'visita') => `/inmuebles/${slug}${token ? `?atr=${token}` : ''}#${action === 'llamada' ? 'llamada' : 'visita'}`;

function parseRedirect(redirect) {
  const m = VISIT_RE.exec(String(redirect || ''));
  return m && m[1].length <= 100 ? { slug: m[1], token: m[2] || null, action: m[3] === 'llamada' ? 'llamada' : 'visita' } : null;
}

/** { slug, token } si la ruta de retorno es exactamente la visita (o la llamada) de un inmueble; si no, null. */
export function parseVisitRedirect(redirect) {
  const p = parseRedirect(redirect);
  return p ? { slug: p.slug, token: p.token } : null;
}

/** La acción de una ruta de retorno de un inmueble: 'visita' (por defecto) o 'llamada'; null si no es de un inmueble. */
export const redirectAction = (redirect) => parseRedirect(redirect)?.action ?? null;

/** `?destino=` de OAuth para volver a la visita (o la llamada) de un inmueble; null si la ruta de retorno no es de un inmueble. */
export function inmuebleDestino(redirect) {
  const p = parseRedirect(redirect);
  return p ? `inmueble.${p.slug}${p.action === 'llamada' ? '.llamada' : ''}` : null;
}

/**
 * Enlace de Google/Microsoft: con destino de inmueble, el servidor devuelve a la persona a su visita o llamada; con el
 * identificador de la atribución, la ata a ese intento. Nunca viaja una URL de retorno: solo el destino y el identificador.
 */
export function oauthHref(provider, redirect) {
  const p = parseRedirect(redirect);
  return `/api/auth/${provider}${p ? `?destino=${inmuebleDestino(redirect)}${p.token ? `&atr=${p.token}` : ''}` : ''}`;
}

/** Devuelve { campo: 'código' } con los errores; vacío si todo es válido. Los códigos los traduce el formulario. */
export function validateForm(f) {
  const errors = {};
  const name = (f.fullName || '').replace(/\s+/g, ' ').trim();
  if (!name) errors.fullName = 'required';
  else if (name.length < 3 || name.length > 120 || !NAME_RE.test(name) || name.split(' ').length < 2) errors.fullName = 'name';

  const phone = (f.phone || '').trim();
  if (!phone) errors.phone = 'required';
  else {
    const digits = phone.replace(/\D/g, '');
    const intl = !phone.startsWith('+') && digits.startsWith('00') ? digits.length - 2 : digits.length;
    if (!/^\+?[\d\s().\-]+$/.test(phone) || intl < 7 || intl > 15) errors.phone = 'phone';
  }

  if (!BUYER_TYPES.includes(f.buyerType)) errors.buyerType = 'required';
  if (isAgency(f)) {
    const agency = (f.agencyName || '').replace(/\s+/g, ' ').trim();
    if (!agency) errors.agencyName = 'required';
    else if (agency.length < 2 || agency.length > 120) errors.agencyName = 'agency';
    if ((f.agencyMessage || '').trim().length > AGENCY_MESSAGE_MAX) errors.agencyMessage = 'message';
    return errors;
  }
  if (!PURCHASE_MODES.includes(f.purchaseMode)) errors.purchaseMode = 'required';
  if (asksMortgage(f.purchaseMode) && !MORTGAGE_STATUSES.includes(f.mortgageStatus)) errors.mortgageStatus = 'required';
  if (!TIMEFRAMES.includes(f.purchaseTimeframe)) errors.purchaseTimeframe = 'required';
  return errors;
}

/** Cuerpo que se envía al servidor: solo lo que corresponde al tipo de interesado y a la modalidad elegida. */
export function buildPayload(f, { lang, consentVersion, attribution, attributionToken }) {
  const agency = isAgency(f);
  return {
    fullName: f.fullName.trim(),
    phone: f.phone.trim(),
    lang,
    buyerType: agency ? 'inmobiliaria' : 'particular',
    agencyName: agency ? f.agencyName.replace(/\s+/g, ' ').trim() : undefined,
    agencyMessage: agency && f.agencyMessage.trim() ? f.agencyMessage.trim() : undefined,
    purchaseMode: agency ? undefined : f.purchaseMode,
    savingsRange: !agency && asksSavings(f.purchaseMode) && f.savingsRange ? f.savingsRange : undefined,
    mortgageStatus: !agency && asksMortgage(f.purchaseMode) ? f.mortgageStatus : undefined,
    purchaseTimeframe: agency ? undefined : f.purchaseTimeframe,
    consents: { propertyAlerts: f.propertyAlerts === true, renovationMarketing: f.renovationMarketing === true },
    consentVersion,
    attribution: attribution || undefined,
    attributionToken: attributionToken || undefined,
    website: f.website || undefined,
  };
}

// ── Verificación del correo (código de 6 cifras) ─────────────────────────────

/** Correo con la parte local casi oculta para mostrar a dónde se ha enviado el código: «m•••@gmail.com». */
export function maskEmail(email) {
  const [local = '', domain = ''] = String(email || '').trim().split('@');
  if (!local || !domain) return '';
  return `${local[0]}•••@${domain}`;
}

/** Lo que se acepta en el campo del código: solo cifras, como mucho 6 (admite pegar «123 456» o «123-456»). */
export const normalizeCode = (value) => String(value || '').replace(/\D/g, '').slice(0, 6);
export const isCodeComplete = (value) => /^\d{6}$/.test(value || '');

/** Segundos que quedan hasta `until` (marca de tiempo en ms), nunca negativos. */
export const secondsLeft = (until, now = Date.now()) => Math.max(0, Math.ceil((until - now) / 1000));

/**
 * Qué hace la pantalla del código con cada respuesta de error del servidor:
 *   retry  → se puede volver a escribir el código; resend → hay que pedir uno nuevo; restart → volver al formulario.
 */
export function verifyErrorAction(code) {
  switch (code) {
    case 'code_invalid': case 'rate_limited': case 'network': case 'verification_unavailable': case 'internal': return 'retry';
    case 'code_expired': case 'too_many_attempts': case 'code_not_sent': return 'resend';
    case 'verification_expired': case 'too_many_codes': case 'too_many_submissions': return 'restart';
    default: return 'retry';
  }
}

// ── Solicitud de llamada telefónica ──────────────────────────────────────────
// Más corta que la visita: sin precualificación ni datos económicos. El servidor repite estas reglas
// (backend/src/marketing/validation.js, validateCallRequest).
export const CALL_REASON_MAX = 500;

export const emptyCallForm = (account, lang = 'es') => ({
  fullName: accountName(account), phone: '', preferredLanguage: lang === 'en' ? 'en' : 'es', reason: '', propertyAlerts: false, renovationMarketing: false, website: '',
});

/** Teléfono con prefijo internacional obligatorio (`+34…` o `0034…`), 7–15 cifras. */
export function isInternationalPhone(raw) {
  const text = String(raw || '').trim();
  if (!/^\+?[\d\s().\-]+$/.test(text)) return false;
  const digits = text.replace(/\D/g, '');
  if (!text.startsWith('+') && !digits.startsWith('00')) return false;
  const national = text.startsWith('+') ? digits : digits.slice(2);
  return national.length >= 7 && national.length <= 15 && !national.startsWith('0');
}

/** Errores de la solicitud de llamada: { campo: 'código' } (vacío si todo es válido). `phone`: 'prefix' si falta el prefijo. */
export function validateCallForm(f) {
  const errors = {};
  const name = (f.fullName || '').replace(/\s+/g, ' ').trim();
  if (!name) errors.fullName = 'required';
  else if (name.length < 3 || name.length > 120 || !NAME_RE.test(name) || name.split(' ').length < 2) errors.fullName = 'name';
  const phone = (f.phone || '').trim();
  if (!phone) errors.phone = 'required';
  else if (!isInternationalPhone(phone)) errors.phone = /^\+?[\d\s().\-]+$/.test(phone) && !phone.startsWith('+') && !phone.replace(/\D/g, '').startsWith('00') ? 'prefix' : 'phone';
  if (!['es', 'en'].includes(f.preferredLanguage)) errors.preferredLanguage = 'required';
  if ((f.reason || '').trim().length > CALL_REASON_MAX) errors.reason = 'reason';
  return errors;
}

/** Cuerpo de la solicitud de llamada: nunca lleva datos económicos. */
export function buildCallPayload(f, { consentVersion, attribution, attributionToken }) {
  return {
    fullName: f.fullName.trim(),
    phone: f.phone.trim(),
    preferredLanguage: f.preferredLanguage === 'en' ? 'en' : 'es',
    reason: f.reason.trim() || undefined,
    consents: { propertyAlerts: f.propertyAlerts === true, renovationMarketing: f.renovationMarketing === true },
    consentVersion,
    attribution: attribution || undefined,
    attributionToken: attributionToken || undefined,
    website: f.website || undefined,
  };
}
