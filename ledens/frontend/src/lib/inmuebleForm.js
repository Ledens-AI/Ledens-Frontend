// Reglas del formulario de precualificación (puras, sin React): las usa el formulario
// y las prueba test/inmuebles.test.js. El servidor repite todas estas validaciones
// (backend/src/marketing/validation.js): estas solo evitan un viaje de ida y vuelta.

export const PURCHASE_MODES = ['contado', 'hipoteca', 'condicionada_venta', 'valorando'];
export const SAVINGS_RANGES = ['lt_50k', '50k_75k', '75k_100k', '100k_150k', 'gt_150k', 'prefiero_comentarlo'];
export const MORTGAGE_STATUSES = ['preaprobada', 'solicitando', 'sin_consultar'];
export const TIMEFRAMES = ['lt_30d', '1_3m', '3_6m', 'gt_6m', 'explorando'];

/** Con compra al contado no hay entrada que financiar: la pregunta de ahorros no se hace. */
export const asksSavings = (mode) => mode === 'hipoteca' || mode === 'condicionada_venta' || mode === 'valorando';
/** Solo quien necesita hipoteca indica cómo va su financiación. */
export const asksMortgage = (mode) => mode === 'hipoteca';

export const emptyForm = () => ({
  fullName: '', email: '', phone: '', purchaseMode: '', savingsRange: '', mortgageStatus: '', purchaseTimeframe: '',
  propertyAlerts: false, renovationMarketing: false, website: '',
});

const NAME_RE = /^[\p{L}\p{M}][\p{L}\p{M}\p{N} '’.\-]*$/u;
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;

/** Devuelve { campo: 'código' } con los errores; vacío si todo es válido. Los códigos los traduce el formulario. */
export function validateForm(f) {
  const errors = {};
  const name = (f.fullName || '').replace(/\s+/g, ' ').trim();
  if (!name) errors.fullName = 'required';
  else if (name.length < 3 || name.length > 120 || !NAME_RE.test(name) || name.split(' ').length < 2) errors.fullName = 'name';

  const email = (f.email || '').trim();
  if (!email) errors.email = 'required';
  else if (email.length > 254 || !EMAIL_RE.test(email) || email.includes('..')) errors.email = 'email';

  const phone = (f.phone || '').trim();
  if (!phone) errors.phone = 'required';
  else {
    const digits = phone.replace(/\D/g, '');
    const intl = !phone.startsWith('+') && digits.startsWith('00') ? digits.length - 2 : digits.length;
    if (!/^\+?[\d\s().\-]+$/.test(phone) || intl < 7 || intl > 15) errors.phone = 'phone';
  }

  if (!PURCHASE_MODES.includes(f.purchaseMode)) errors.purchaseMode = 'required';
  if (asksMortgage(f.purchaseMode) && !MORTGAGE_STATUSES.includes(f.mortgageStatus)) errors.mortgageStatus = 'required';
  if (!TIMEFRAMES.includes(f.purchaseTimeframe)) errors.purchaseTimeframe = 'required';
  return errors;
}

/** Cuerpo que se envía al servidor: solo lo que corresponde a la modalidad elegida. */
export function buildPayload(f, { lang, consentVersion, attribution }) {
  return {
    fullName: f.fullName.trim(),
    email: f.email.trim(),
    phone: f.phone.trim(),
    lang,
    purchaseMode: f.purchaseMode,
    savingsRange: asksSavings(f.purchaseMode) && f.savingsRange ? f.savingsRange : undefined,
    mortgageStatus: asksMortgage(f.purchaseMode) ? f.mortgageStatus : undefined,
    purchaseTimeframe: f.purchaseTimeframe,
    consents: { propertyAlerts: f.propertyAlerts === true, renovationMarketing: f.renovationMarketing === true },
    consentVersion,
    attribution: attribution || undefined,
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
