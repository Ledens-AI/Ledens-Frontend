// What the form edits, by kind. The server validates every value again (fields.js in the
// backend is the authority); this only converts between inputs (strings) and the API.
export const NUM = ['price', 'previousPrice', 'builtAreaM2', 'usableAreaM2', 'declaredAreaM2', 'terraceAreaM2', 'plotAreaM2', 'latitude', 'longitude',
  'ibiAnnual', 'communityFeeMonthly', 'wasteFeeAnnual', 'pendingAssessmentsAmount', 'additionalExpenses', 'energyConsumption', 'emissionsKgCo2'];
export const INT = ['depositMonths', 'bedrooms', 'bathrooms', 'toilets', 'floorLevel', 'buildingFloors', 'yearBuilt', 'yearRenovated', 'parkingSpaces', 'visitDurationMinutes', 'callDurationMinutes'];
// Yes / No / Unknown (unknown is NOT «no»).
export const TRI = ['exterior', 'equippedKitchen', 'accessible', 'pendingAssessments', 'garageIncludedInPrice', 'storageIncludedInPrice'];
export const BOOL = ['featured', 'expensesPublic', 'bookingEnabled', 'callEnabled', 'renovationShowcase'];
export const ARR = ['orientation'];
export const KEYS = ['reference', 'internalTitle', 'slug', 'titleEs', 'titleEn', 'operation', 'propertyType', 'price', 'previousPrice', 'descriptionEs', 'descriptionEn', 'featured', 'depositMonths',
  'highlightsEs', 'highlightsEn', 'nearbyEs', 'nearbyEn', 'renovationShowcase', 'renovationWorksEs', 'renovationWorksEn', 'renovationMaterialsEs', 'renovationMaterialsEn',
  'country', 'region', 'province', 'municipality', 'area', 'urbanization', 'street', 'streetNumber', 'block', 'portal', 'floor', 'door', 'postalCode', 'latitude', 'longitude', 'locationPrecision',
  'builtAreaM2', 'usableAreaM2', 'declaredAreaM2', 'terraceAreaM2', 'plotAreaM2', 'bedrooms', 'bathrooms', 'toilets', 'floorLevel', 'buildingFloors', 'yearBuilt', 'yearRenovated', 'condition',
  'orientation', 'exterior', 'furnished', 'equippedKitchen', 'accessible',
  'ibiAnnual', 'communityFeeMonthly', 'wasteFeeAnnual', 'pendingAssessments', 'pendingAssessmentsAmount', 'additionalExpenses', 'garageIncludedInPrice', 'storageIncludedInPrice', 'parkingSpaces',
  'economicNotesEs', 'economicNotesEn', 'expensesPublic',
  'energyStatus', 'energyExemptReason', 'energyRating', 'energyConsumption', 'emissionsRating', 'emissionsKgCo2', 'energyIssuedOn', 'energyExpiresOn', 'energyRegistryNumber',
  'bookingUrl', 'calEventId', 'bookingEnabled', 'bookingMode', 'visitDurationMinutes', 'visitScheduleEs', 'visitScheduleEn', 'visitInstructionsEs', 'visitInstructionsEn', 'contactPhone', 'contactEmail',
  'callEnabled', 'callBookingUrl', 'callEventId', 'callDurationMinutes',
  'seoTitleEs', 'seoTitleEn', 'seoDescriptionEs', 'seoDescriptionEn', 'ogMediaId', 'campaignId'];

const isNum = new Set(NUM); const isInt = new Set(INT); const isTri = new Set(TRI); const isBool = new Set(BOOL); const isArr = new Set(ARR);

/** Server property → form values (null → '' so inputs stay controlled). */
export function toForm(p) {
  const f = {};
  for (const k of KEYS) {
    const v = p[k];
    if (isArr.has(k)) f[k] = Array.isArray(v) ? [...v] : [];
    else if (isBool.has(k)) f[k] = !!v;
    else if (isTri.has(k)) f[k] = v === true ? 'yes' : v === false ? 'no' : '';
    else f[k] = v === null || v === undefined ? '' : String(v);
  }
  return f;
}

/** One form value → what the API takes (empty → null = «not provided», never 0). */
export function toApi(k, v) {
  if (isArr.has(k)) return v;
  if (isBool.has(k)) return !!v;
  if (isTri.has(k)) return v === 'yes' ? true : v === 'no' ? false : null;
  const s = typeof v === 'string' ? v.trim() : v;
  if (s === '' || s === undefined || s === null) return null;
  if (isNum.has(k) || isInt.has(k)) return s; // the server parses and validates (decimal comma included)
  return s;
}

/** Only what changed since the last save. */
export function diff(base, form) {
  const out = {};
  for (const k of KEYS) {
    const a = JSON.stringify(toApi(k, base[k])); const b = JSON.stringify(toApi(k, form[k]));
    if (a !== b) out[k] = toApi(k, form[k]);
  }
  return out;
}

export const STATUS = {
  draft: { label: 'Borrador', bg: '#EDEDEA', fg: '#3A3A38', icon: 'ri-draft-line' },
  published: { label: 'Publicado', bg: '#DCF1E6', fg: '#1F7A4D', icon: 'ri-global-line' },
  reserved: { label: 'Reservado', bg: '#FFF1D6', fg: '#7A4E0E', icon: 'ri-bookmark-line' },
  sold: { label: 'Vendido', bg: '#E4E8F7', fg: '#3E4D85', icon: 'ri-check-double-line' },
  withdrawn: { label: 'Retirado', bg: '#F7E3E3', fg: '#9B2C2C', icon: 'ri-eye-off-line' },
  archived: { label: 'Archivado', bg: '#F2F2EF', fg: '#6B6B68', icon: 'ri-archive-line' },
};
export const TRANSITIONS = {
  draft: ['published', 'archived'],
  published: ['reserved', 'sold', 'withdrawn', 'archived'],
  reserved: ['published', 'sold', 'withdrawn', 'archived'],
  sold: ['published', 'reserved', 'archived'],
  withdrawn: ['published', 'draft', 'archived'],
  archived: ['draft'],
};
export const ACTION = {
  published: { label: 'Publicar', icon: 'ri-global-line', primary: true },
  withdrawn: { label: 'Despublicar', icon: 'ri-eye-off-line' },
  reserved: { label: 'Marcar reservado', icon: 'ri-bookmark-line' },
  sold: { label: 'Marcar vendido', icon: 'ri-check-double-line' },
  archived: { label: 'Archivar', icon: 'ri-archive-line' },
  draft: { label: 'Volver a borrador', icon: 'ri-draft-line' },
};
export const OPTIONS = {
  operation: [['sale', 'Venta'], ['rent', 'Alquiler']],
  propertyType: [['flat', 'Piso'], ['penthouse', 'Ático'], ['duplex', 'Dúplex'], ['villa', 'Chalet / villa'], ['townhouse', 'Adosado'], ['studio', 'Estudio'], ['commercial', 'Local comercial'], ['land', 'Terreno'], ['other', 'Otro']],
  condition: [['new_build', 'Obra nueva'], ['excellent', 'Excelente estado'], ['recently_renovated', 'Recién reformado'], ['good', 'Buen estado'], ['needs_partial_reform', 'Necesita reforma parcial'], ['needs_full_reform', 'Necesita reforma integral']],
  furnished: [['yes', 'Amueblado'], ['partial', 'Parcialmente amueblado'], ['no', 'Sin amueblar']],
  locationPrecision: [['municipality', 'Solo municipio'], ['area', 'Zona o urbanización'], ['street', 'Calle (sin número)'], ['full', 'Dirección completa y mapa']],
  energyStatus: [['certificate', 'Con certificado'], ['in_process', 'En trámite'], ['exempt', 'Exento']],
  rating: ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((x) => [x, x]),
  bookingMode: [['embed', 'Calendario en la ficha'], ['link', 'Enlace a Cal.com']],
  orientation: ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'],
  room: [['living_room', 'Salón'], ['kitchen', 'Cocina'], ['bedroom', 'Dormitorio'], ['bathroom', 'Baño'], ['terrace', 'Terraza'], ['facade', 'Fachada'], ['garage', 'Garaje'], ['storage', 'Trastero'], ['common_areas', 'Zonas comunes'], ['pool', 'Piscina'], ['before_renovation', 'Antes de la reforma'], ['after_renovation', 'Después de la reforma'], ['other', 'Otra']],
  docType: [['floor_plan', 'Plano'], ['brochure', 'Dossier / folleto'], ['video', 'Vídeo (enlace)'], ['virtual_tour', 'Visita virtual (enlace)'], ['quality_report', 'Memoria de calidades'], ['energy_certificate', 'Certificado energético (PDF)'], ['energy_label', 'Etiqueta energética (imagen)'], ['renovation', 'Reforma'], ['title_deed', 'Escritura / titularidad'], ['other_admin', 'Otro documento interno'], ['other_public', 'Otro documento']],
};
export const PRIVATE_ONLY = ['title_deed', 'renovation', 'other_admin'];
export const LINK_TYPES = ['video', 'virtual_tour'];
export const label = (list, v) => (list.find(([k]) => k === v) || [])[1] || v || '';
