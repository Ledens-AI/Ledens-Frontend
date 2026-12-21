import { ValidationError, cleanText } from './validation.js';

// Esquema único de los campos editables de un inmueble: el nombre en la API (camelCase),
// la columna de `marketing.properties` y cómo se valida. Lo usan el guardado (validación
// en el servidor, nunca solo en el formulario) y la lectura (fila → objeto de la API).
// NULL significa «desconocido / no facilitado»; 0 y false son datos confirmados.

export const PROPERTY_TYPES = ['flat', 'penthouse', 'duplex', 'villa', 'townhouse', 'studio', 'commercial', 'land', 'other'];
export const RESIDENTIAL_TYPES = ['flat', 'penthouse', 'duplex', 'villa', 'townhouse', 'studio'];
export const OPERATIONS = ['sale', 'rent'];
export const CONDITIONS = ['new_build', 'excellent', 'recently_renovated', 'good', 'needs_partial_reform', 'needs_full_reform'];
export const ORIENTATIONS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
export const LOCATION_PRECISIONS = ['municipality', 'area', 'street', 'full'];
export const RATINGS = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
export const ENERGY_STATUSES = ['certificate', 'in_process', 'exempt'];
export const ROOMS = ['living_room', 'kitchen', 'bedroom', 'bathroom', 'terrace', 'facade', 'garage', 'storage', 'common_areas', 'pool', 'before_renovation', 'after_renovation', 'other'];
export const STATUSES = ['draft', 'published', 'reserved', 'sold', 'withdrawn', 'archived'];
/** Estados en los que la ficha es visible para cualquiera. */
export const PUBLIC_STATUSES = ['published', 'reserved', 'sold'];
export const RESERVED_SLUGS = ['catalogo', 'admin', 'media', 'documentos', 'webhooks', 'consultas', 'seo', 'estado'];

const text = (max, extra = {}) => ({ t: 'text', max, ...extra });
const multi = (max) => ({ t: 'text', max, multiline: true });
const en = (values) => ({ t: 'enum', values });
const int = (min, max) => ({ t: 'int', min, max });
const num = (min, max, dp = 2) => ({ t: 'num', min, max, dp });
const bool = (extra = {}) => ({ t: 'bool', ...extra });

export const FIELDS = [
  // A. Información general
  ['reference', 'reference', text(40)],
  // Nombre interno (columna `title` de la 060): lo usan los avisos al equipo y el recordatorio
  // al comprador con visita confirmada, por eso puede llevar la dirección exacta. Nunca es público.
  ['internalTitle', 'title', { t: 'text', max: 200, req: true }],
  ['slug', 'slug', { t: 'slug', req: true }],
  ['titleEs', 'title_es', text(200)],
  ['titleEn', 'title_en', text(200)],
  ['operation', 'operation', { ...en(OPERATIONS), req: true }],
  ['propertyType', 'property_type', en(PROPERTY_TYPES)],
  ['price', 'price_eur', num(0.01, 999_999_999.99)],
  ['previousPrice', 'previous_price_eur', num(0.01, 999_999_999.99)],
  ['descriptionEs', 'description_es', multi(8000)],
  ['descriptionEn', 'description_en', multi(8000)],
  ['featured', 'featured', bool({ req: true })],
  ['depositMonths', 'deposit_months', int(0, 12)],
  // Contenido editorial de la ficha (065): todo opcional; ausente ⇒ el módulo no se muestra.
  ['highlightsEs', 'highlights_es', multi(600)],
  ['highlightsEn', 'highlights_en', multi(600)],
  ['nearbyEs', 'nearby_es', multi(900)],
  ['nearbyEn', 'nearby_en', multi(900)],
  ['renovationShowcase', 'renovation_showcase', bool()],
  ['renovationWorksEs', 'renovation_works_es', multi(1200)],
  ['renovationWorksEn', 'renovation_works_en', multi(1200)],
  ['renovationMaterialsEs', 'renovation_materials_es', multi(900)],
  ['renovationMaterialsEn', 'renovation_materials_en', multi(900)],
  // B. Ubicación
  ['country', 'country', { t: 'country', req: true }],
  ['region', 'region', text(100)],
  ['province', 'province', text(100)],
  ['municipality', 'municipality', text(100)],
  ['area', 'area', text(100)],
  ['urbanization', 'urbanization', text(100)],
  ['street', 'street', text(150)],
  ['streetNumber', 'street_number', text(20)],
  ['block', 'block', text(20)],
  ['portal', 'portal', text(20)],
  ['floor', 'floor', text(20)],
  ['door', 'door', text(20)],
  ['postalCode', 'postal_code', { t: 'postal' }],
  ['latitude', 'latitude', num(-90, 90, 6)],
  ['longitude', 'longitude', num(-180, 180, 6)],
  ['locationPrecision', 'location_precision', { ...en(LOCATION_PRECISIONS), req: true }],
  // C. Características
  ['builtAreaM2', 'built_area_m2', num(0.01, 999_999)],
  ['usableAreaM2', 'usable_area_m2', num(0.01, 999_999)],
  ['declaredAreaM2', 'declared_area_m2', num(0.01, 999_999)],
  ['terraceAreaM2', 'terrace_area_m2', num(0, 999_999)],
  ['plotAreaM2', 'plot_area_m2', num(0.01, 99_999_999)],
  ['bedrooms', 'bedrooms', int(0, 50)],
  ['bathrooms', 'bathrooms', int(0, 50)],
  ['toilets', 'toilets', int(0, 50)],
  ['floorLevel', 'floor_level', int(-5, 100)],
  ['buildingFloors', 'building_floors', int(1, 150)],
  ['yearBuilt', 'year_built', int(1000, 2200)],
  ['yearRenovated', 'year_renovated', int(1000, 2200)],
  ['condition', 'condition', en(CONDITIONS)],
  ['orientation', 'orientation', { t: 'orientation' }],
  ['exterior', 'exterior', bool()],
  ['furnished', 'furnished', en(['yes', 'no', 'partial'])],
  ['equippedKitchen', 'equipped_kitchen', bool()],
  ['accessible', 'accessible', bool()],
  // E. Gastos
  ['ibiAnnual', 'ibi_annual_eur', num(0, 9_999_999)],
  ['communityFeeMonthly', 'community_fee_monthly_eur', num(0, 9_999_999)],
  ['wasteFeeAnnual', 'waste_fee_annual_eur', num(0, 9_999_999)],
  ['pendingAssessments', 'pending_assessments', bool()],
  ['pendingAssessmentsAmount', 'pending_assessments_amount_eur', num(0, 999_999_999)],
  ['additionalExpenses', 'additional_expenses_eur', num(0, 999_999_999)],
  ['garageIncludedInPrice', 'garage_included_in_price', bool()],
  ['storageIncludedInPrice', 'storage_included_in_price', bool()],
  ['parkingSpaces', 'parking_spaces', int(0, 50)],
  ['economicNotesEs', 'economic_notes_es', multi(2000)],
  ['economicNotesEn', 'economic_notes_en', multi(2000)],
  ['expensesPublic', 'expenses_public', bool({ req: true })],
  // F. Certificado energético
  ['energyStatus', 'energy_status', en(ENERGY_STATUSES)],
  ['energyExemptReason', 'energy_exempt_reason', text(300)],
  ['energyRating', 'energy_rating', en(RATINGS)],
  ['energyConsumption', 'energy_consumption_kwh_m2', num(0, 99_999)],
  ['emissionsRating', 'emissions_rating', en(RATINGS)],
  ['emissionsKgCo2', 'emissions_kg_co2_m2', num(0, 99_999)],
  ['energyIssuedOn', 'energy_issued_on', { t: 'date' }],
  ['energyExpiresOn', 'energy_expires_on', { t: 'date' }],
  ['energyRegistryNumber', 'energy_registry_number', text(60)],
  // Reservas de visita (la disponibilidad real sigue en Cal.com)
  ['bookingUrl', 'booking_url', { t: 'url', max: 300 }],
  ['calEventId', 'cal_event_id', text(100)],
  ['bookingEnabled', 'booking_enabled', bool({ req: true })],
  ['bookingMode', 'booking_mode', { ...en(['embed', 'link']), req: true }],
  ['visitDurationMinutes', 'visit_duration_minutes', int(5, 480)],
  // Llamadas telefónicas con el propietario (evento de Cal.com aparte del de las visitas)
  ['callEnabled', 'call_enabled', bool({ req: true })],
  ['callBookingUrl', 'call_booking_url', { t: 'url', max: 300 }],
  ['callEventId', 'call_event_id', { t: 'digits', max: 18 }],
  ['callDurationMinutes', 'call_duration_minutes', int(5, 120)],
  ['visitScheduleEs', 'visit_schedule_es', text(500)],
  ['visitScheduleEn', 'visit_schedule_en', text(500)],
  ['visitInstructionsEs', 'visit_instructions_es', multi(1000)],
  ['visitInstructionsEn', 'visit_instructions_en', multi(1000)],
  ['contactPhone', 'contact_phone', { t: 'phone' }],
  ['contactEmail', 'contact_email', { t: 'email' }],
  // SEO y marketing
  ['seoTitleEs', 'seo_title_es', text(120)],
  ['seoTitleEn', 'seo_title_en', text(120)],
  ['seoDescriptionEs', 'seo_description_es', text(320)],
  ['seoDescriptionEn', 'seo_description_en', text(320)],
  ['ogMediaId', 'og_media_id', { t: 'uuid' }],
  ['campaignId', 'campaign_id', { t: 'campaign' }],
];

export const FIELD_BY_KEY = new Map(FIELDS.map(([key, col, spec]) => [key, { key, col, spec }]));
export const DATE_COLUMNS = FIELDS.filter(([, , s]) => s.t === 'date').map(([, c]) => c);
export const NUMERIC_COLUMNS = new Set(FIELDS.filter(([, , s]) => s.t === 'num').map(([, c]) => c));
export const SELECT_PROPERTY = `p.*, ${DATE_COLUMNS.map((c) => `to_char(p.${c}, 'YYYY-MM-DD') AS ${c}_text`).join(', ')}`;

const bad = (field, code, message) => { throw new ValidationError(code, field, message); };
export const isUuid = (v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const isEmpty = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

/** Texto de varias líneas: sin caracteres de control (salvo saltos de línea) ni espacios sobrantes. */
export function cleanMultiline(value, max) {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const s = value.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return s.length > max ? s.slice(0, max) : s;
}

export function slugify(input) {
  return String(input || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/g, '');
}
export const isValidSlug = (s) => typeof s === 'string' && s.length <= 80 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(s);

/** Valida y normaliza un valor según su especificación. Devuelve el valor de BD (null = desconocido). */
export function normalizeField(key, raw) {
  const f = FIELD_BY_KEY.get(key);
  if (!f) bad(key, 'field_unknown', 'Campo desconocido');
  const { t } = f.spec;
  const field = key;
  if (t === 'orientation') {
    if (raw === undefined || raw === null || raw === '') return [];
    if (!Array.isArray(raw) || raw.some((x) => !ORIENTATIONS.includes(x))) bad(field, 'orientation_invalid', 'Orientación no válida');
    return [...new Set(raw)];
  }
  if (t === 'bool') {
    if (isEmpty(raw)) { if (f.spec.req) bad(field, 'value_required', 'Valor obligatorio'); return null; }
    if (typeof raw !== 'boolean') bad(field, 'boolean_invalid', 'Debe ser sí o no');
    return raw;
  }
  if (isEmpty(raw)) {
    if (f.spec.req) bad(field, 'value_required', 'Campo obligatorio');
    return null;
  }
  switch (t) {
    case 'text': {
      if (typeof raw !== 'string') bad(field, 'text_invalid', 'Texto no válido');
      const s = f.spec.multiline ? cleanMultiline(raw, f.spec.max + 1) : cleanText(raw, f.spec.max + 1);
      if (s.length > f.spec.max) bad(field, 'text_too_long', `Máximo ${f.spec.max} caracteres`);
      return s || null;
    }
    case 'enum': {
      if (!f.spec.values.includes(raw)) bad(field, 'option_invalid', 'Opción no válida');
      return raw;
    }
    case 'int': {
      const n = typeof raw === 'number' ? raw : (typeof raw === 'string' && /^-?\d+$/.test(raw.trim()) ? Number(raw) : NaN);
      if (!Number.isInteger(n) || n < f.spec.min || n > f.spec.max) bad(field, 'number_invalid', `Debe ser un entero entre ${f.spec.min} y ${f.spec.max}`);
      return n;
    }
    case 'num': {
      const n = typeof raw === 'number' ? raw : (typeof raw === 'string' && /^-?\d+([.,]\d+)?$/.test(raw.trim()) ? Number(raw.trim().replace(',', '.')) : NaN);
      if (!Number.isFinite(n) || n < f.spec.min || n > f.spec.max) bad(field, 'number_invalid', `Debe ser un número entre ${f.spec.min} y ${f.spec.max}`);
      const k = 10 ** f.spec.dp;
      return Math.round(n * k) / k;
    }
    case 'slug': {
      if (!isValidSlug(raw)) bad(field, 'slug_invalid', 'Usa solo minúsculas, números y guiones (máx. 80)');
      if (RESERVED_SLUGS.includes(raw)) bad(field, 'slug_reserved', 'Ese identificador está reservado');
      return raw;
    }
    case 'digits': {
      const v = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
      if (!new RegExp(`^[0-9]{1,${f.spec.max}}$`).test(v)) bad(field, 'digits_invalid', 'Solo cifras (el identificador numérico del evento en Cal.com)');
      return v;
    }
    case 'country': {
      if (typeof raw !== 'string' || !/^[A-Za-z]{2}$/.test(raw.trim())) bad(field, 'country_invalid', 'Código de país de dos letras (ES)');
      return raw.trim().toUpperCase();
    }
    case 'postal': {
      const s = typeof raw === 'string' ? raw.trim() : '';
      if (!/^[0-9A-Za-z -]{3,10}$/.test(s)) bad(field, 'postal_invalid', 'Código postal no válido');
      return s;
    }
    case 'date': {
      const ok = typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw) && new Date(`${raw}T00:00:00Z`).toISOString().startsWith(raw);
      if (!ok || raw < '1990-01-01' || raw > '2100-12-31') bad(field, 'date_invalid', 'Fecha no válida (AAAA-MM-DD)');
      return raw;
    }
    case 'url': {
      let u;
      try { u = new URL(String(raw).trim()); } catch { bad(field, 'url_invalid', 'Introduce una URL https válida'); }
      if (u.protocol !== 'https:' || u.username || u.password || String(raw).trim().length > f.spec.max) bad(field, 'url_invalid', 'Introduce una URL https válida');
      return u.toString();
    }
    case 'email': {
      const s = cleanText(String(raw), 255).toLowerCase();
      if (s.length > 254 || !/^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/.test(s)) bad(field, 'email_invalid', 'Correo electrónico no válido');
      return s;
    }
    case 'phone': {
      const s = cleanText(String(raw), 40);
      if (!/^\+?[\d\s().-]{7,30}$/.test(s) || s.replace(/\D/g, '').length < 7 || s.replace(/\D/g, '').length > 15) bad(field, 'phone_invalid', 'Teléfono no válido');
      return s;
    }
    case 'uuid': {
      if (!isUuid(raw)) bad(field, 'id_invalid', 'Identificador no válido');
      return String(raw).toLowerCase();
    }
    case 'campaign': {
      if (typeof raw !== 'string' || !/^[a-z0-9_]{1,100}$/.test(raw.trim())) bad(field, 'campaign_invalid', 'Usa minúsculas, números y guiones bajos (máx. 100)');
      return raw.trim();
    }
    default: return bad(field, 'field_unknown', 'Campo desconocido');
  }
}

/** Fila de BD → objeto de la API (camelCase; numéricos como número; NULL se conserva). */
export function readFields(row) {
  const out = {};
  for (const [key, col, spec] of FIELDS) {
    let v = row[col];
    if (spec.t === 'date') v = row[`${col}_text`] ?? null;
    else if (v !== null && v !== undefined && (spec.t === 'num' || NUMERIC_COLUMNS.has(col))) v = Number(v);
    else if (spec.t === 'orientation') v = Array.isArray(v) ? v : [];
    else if (v === undefined) v = null;
    out[key] = v;
  }
  return out;
}
