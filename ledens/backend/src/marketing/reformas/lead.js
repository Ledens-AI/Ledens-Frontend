// Validación, cualificación y atribución de una solicitud de reforma (POST /api/contact y la
// importación de leads.jsonl). Reutiliza el saneado de atribución de inmuebles (../validation.js).
import { createHash } from 'node:crypto';
import { UTM_KEYS, attributionKind, cleanNote, cleanText, validateAttribution } from '../validation.js';

export const PROPERTY_TYPES = ['piso', 'chalet', 'unifamiliar', 'otro'];
// Tramo de presupuesto → cualificación interna (objetivo: 20.000–50.000 €). Nunca se devuelve al visitante.
export const BUDGETS = {
  menos_10k: 'por_debajo', '10k_20k': 'por_debajo',
  '20k_35k': 'en_rango', '35k_50k': 'en_rango',
  mas_50k: 'por_encima', no_se: 'sin_definir',
};
export const QUALIFICATIONS = ['en_rango', 'por_encima', 'por_debajo', 'sin_definir'];
export const ORIGIN_KINDS = ['campaign', 'organic', 'referral', 'direct', 'unknown'];
export const qualify = (budget) => (budget && Object.hasOwn(BUDGETS, budget) ? BUDGETS[budget] : 'sin_definir');

// Buscadores: llegar desde ellos sin parámetros de campaña es tráfico orgánico.
const SEARCH_HOSTS = /^(?:www\.)?(?:google\.(?:com?\.)?[a-z]{2,3}|bing\.com|duckduckgo\.com|ecosia\.org|qwant\.com|search\.brave\.com|startpage\.com|(?:[a-z]{2}\.)?search\.yahoo\.com|yandex\.(?:com|ru))$/i;

/**
 * Procedencia de una atribución ya saneada. Orgánico: utm_medium=organic, o sin utm_* desde un buscador.
 * El resto, como en inmuebles (attributionKind): campaña, referido, directo o desconocido.
 */
export function originOf(a) {
  let kind = attributionKind(a);
  const host = a?.referrer ? String(a.referrer).split('/')[0].toLowerCase() : null;
  if (kind === 'campaign' && String(a.utm_medium || '').toLowerCase() === 'organic') kind = 'organic';
  else if (kind === 'referral' && SEARCH_HOSTS.test(host)) kind = 'organic';
  const fromUtm = a?.utm_source ? String(a.utm_source).toLowerCase() : null;
  const source = kind === 'campaign' ? fromUtm
    : kind === 'organic' || kind === 'referral' ? fromUtm || host?.replace(/^www\./, '') || null
      : null;
  return { kind, source };
}

export class LeadError extends Error {
  constructor(message) { super(message); this.status = 400; }
}
const bad = (message) => { throw new LeadError(message); };
const given = (v) => v !== undefined && v !== null && v !== '';
const isString = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * El cuerpo del formulario, validado. Los campos del proyecto son opcionales en la API: una web anterior
 * (o en caché) que no los envíe sigue funcionando. Los mensajes de error son los de siempre.
 */
export function parseLead(body) {
  const { name, phone, email, message, propertyType, municipality, area, budget, startDate, lang, submissionId } = body || {};
  if (!isString(name, 120) || !cleanText(name, 120)) bad('Nombre requerido');
  if (!isString(phone, 40) || (cleanText(phone, 40).match(/\d/g) || []).length < 6) bad('Teléfono requerido');
  if (given(email) && !(typeof email === 'string' && email.length <= 200 && EMAIL_RE.test(email.trim()))) bad('Email no válido');
  if (given(message) && (typeof message !== 'string' || message.length > 2000)) bad('Mensaje demasiado largo');
  if (given(propertyType) && !PROPERTY_TYPES.includes(propertyType)) bad('Tipo de inmueble no válido');
  if (given(municipality) && !isString(municipality, 80)) bad('Municipio no válido');
  const areaM2 = given(area) ? (['string', 'number'].includes(typeof area) ? Number(area) : NaN) : null;
  if (areaM2 !== null && !(areaM2 >= 1 && areaM2 <= 10000)) bad('Superficie no válida');
  if (given(budget) && !(typeof budget === 'string' && Object.hasOwn(BUDGETS, budget))) bad('Presupuesto no válido');
  if (given(startDate) && !isDate(startDate)) bad('Fecha no válida');
  return {
    fullName: cleanText(name, 120),
    phone: cleanText(phone, 40),
    email: given(email) ? cleanText(email, 200) : null,
    message: given(message) ? cleanNote(message) || null : null,
    propertyType: propertyType || null,
    municipality: given(municipality) ? cleanText(municipality, 80) || null : null,
    areaM2,
    budget: budget || null,
    qualification: qualify(budget),
    startDate: startDate || null,
    lang: lang === 'es' || lang === 'en' ? lang : null,
    // Un identificador mal formado no rechaza la solicitud: solo se ignora.
    submissionId: typeof submissionId === 'string' && UUID_RE.test(submissionId) ? submissionId.toLowerCase() : null,
  };
}

/** Huella de lo que la persona escribió (no la atribución ni el idioma): detecta el mismo envío repetido. */
export function fingerprint(lead) {
  const fields = [lead.fullName.toLowerCase(), lead.phone.replace(/\D/g, ''), (lead.email || '').toLowerCase(), lead.propertyType,
    (lead.municipality || '').toLowerCase(), lead.areaM2, lead.budget, lead.startDate, lead.message];
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

/** La atribución del cuerpo de la petición, saneada; sin ella, todo vacío (desconocido). */
export function parseAttribution(input, now, { ownHosts = [] } = {}) {
  const a = validateAttribution(input, now, { ownHosts });
  return { ...a, ...originOf(a) };
}
export const ATTRIBUTION_COLUMNS = [...UTM_KEYS, 'entry_url', 'referrer'];
