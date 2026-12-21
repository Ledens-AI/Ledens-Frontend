import { PUBLIC_STATUSES, readFields } from './fields.js';
import { buildSeo } from './seo.js';

// Lo ÚNICO que llega a la API pública y a los metadatos. Se construye con una lista
// blanca campo a campo: nunca se serializa la fila ni se devuelve `SELECT *`, de modo que
// una columna nueva o privada no puede acabar publicada por accidente. Nada de
// `marketing.property_private`, de documentos privados, del enlace de reserva de Cal.com,
// de quién creó o modificó el inmueble ni de la referencia interna.

const bi = (es, en) => ({ es: es || en || '', en: en || es || '' });
const paragraphs = (s) => (s ? s.split(/\n{2,}/).map((p) => p.replace(/\n/g, ' ').trim()).filter(Boolean) : []);
const joinParts = (parts) => parts.filter(Boolean).join(', ');

/**
 * La dirección pública según el nivel de precisión elegido. El resto de la dirección
 * (número, portal, planta, puerta, código postal y coordenadas) solo sale con `full`.
 */
export function publicLocation(row) {
  const f = readFields(row);
  const level = ['municipality', 'area', 'street', 'full'].indexOf(f.locationPrecision);
  const loc = { country: f.country, region: f.region, province: f.province, municipality: f.municipality, precision: f.locationPrecision };
  if (level >= 1) { loc.area = f.area; loc.urbanization = f.urbanization; }
  if (level >= 2) loc.street = f.street;
  if (level >= 3) {
    Object.assign(loc, { streetNumber: f.streetNumber, block: f.block, portal: f.portal, floor: f.floor, door: f.door, postalCode: f.postalCode, latitude: f.latitude, longitude: f.longitude });
  }
  const place = f.municipality ? `${f.municipality}${f.province && f.province !== f.municipality ? ` (${f.province})` : ''}` : f.province || '';
  const street = level >= 2 && f.street ? `${f.street}${level >= 3 && f.streetNumber ? ` ${f.streetNumber}` : ''}` : '';
  const zone = level === 1 || level === 2 || level === 3 ? joinParts([f.urbanization, f.area]) : '';
  loc.label = joinParts([street, level >= 1 && !street ? zone : '', place]);
  return loc;
}

export function areaOf(f) { return f.builtAreaM2 ?? f.usableAreaM2 ?? f.declaredAreaM2 ?? (f.propertyType === 'land' ? f.plotAreaM2 : null); }

/** Una línea por elemento (se descartan las vacías y se recorta a `max`). */
const lines = (s, max) => (s ? s.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, max) : []);
const biLines = (es, en, max) => ({ es: lines(es || en, max), en: lines(en || es, max) });

/** «Lugar | distancia» → { label, distance }; una línea sin «|» es solo el lugar. */
function nearbyOf(s) {
  return lines(s, 8).map((l) => { const [label, ...rest] = l.split('|'); return { label: label.trim(), distance: rest.join('|').trim() || null }; }).filter((n) => n.label);
}

function publicEnergy(f, today) {
  if (!f.energyStatus) return null;
  if (f.energyStatus === 'certificate') {
    return {
      status: 'certificate', rating: f.energyRating, consumption: f.energyConsumption, emissionsRating: f.emissionsRating, emissions: f.emissionsKgCo2,
      issuedOn: f.energyIssuedOn, expiresOn: f.energyExpiresOn, registryNumber: f.energyRegistryNumber, expired: !!(f.energyExpiresOn && f.energyExpiresOn < today),
    };
  }
  return { status: f.energyStatus, exemptReason: f.energyStatus === 'exempt' ? f.energyExemptReason : null };
}

/** Solo importes facilitados (nunca un NULL convertido en 0) y solo si el administrador decidió publicarlos. */
function publicExpenses(f) {
  if (!f.expensesPublic) return null;
  const e = {
    ibiAnnual: f.ibiAnnual, communityFeeMonthly: f.communityFeeMonthly, wasteFeeAnnual: f.wasteFeeAnnual,
    pendingAssessments: f.pendingAssessments, pendingAssessmentsAmount: f.pendingAssessments === false ? null : f.pendingAssessmentsAmount,
    additionalExpenses: f.additionalExpenses, garageIncludedInPrice: f.garageIncludedInPrice, storageIncludedInPrice: f.storageIncludedInPrice,
    parkingSpaces: f.parkingSpaces, notes: bi(f.economicNotesEs, f.economicNotesEn),
  };
  const known = Object.entries(e).some(([k, v]) => (k === 'notes' ? v.es : v !== null && v !== undefined));
  return known ? e : null;
}

/**
 * Ficha pública completa de un inmueble.
 * ctx: { features, photos, documents, mediaUrl(id, variant), docUrl(id), siteUrl, today }
 * (`photos` y `documents` ya vienen ordenados; los documentos privados se descartan aquí).
 */
export function publicDetail(row, ctx) {
  const f = readFields(row);
  const today = ctx.today || new Date().toISOString().slice(0, 10);
  const photos = ctx.photos.map((m) => ({
    id: m.id, src: ctx.mediaUrl(m.id, 'full'), thumb: ctx.mediaUrl(m.id, 'thumb'), width: m.width, height: m.height,
    room: m.room, title: m.title || null, alt: bi(m.alt_es || m.title, m.alt_en || m.title), cover: !!m.is_cover,
  }));
  const documents = ctx.documents.filter((d) => d.visibility === 'public').map((d) => ({
    id: d.id, type: d.doc_type, title: bi(d.title, d.title_en), description: bi(d.description, d.description_en),
    external: !!d.external_url, url: d.external_url || ctx.docUrl(d.id), mime: d.mime || null, sizeBytes: d.size_bytes ?? null,
  }));
  // Reforma: solo si el administrador la activó (la reforma la ha hecho Ledens) y hay algo que mostrar.
  const before = photos.find((p) => p.room === 'before_renovation') || null;
  const after = photos.find((p) => p.room === 'after_renovation') || null;
  const works = biLines(f.renovationWorksEs, f.renovationWorksEn, 8);
  const materials = biLines(f.renovationMaterialsEs, f.renovationMaterialsEn, 8);
  const hasReno = f.renovationShowcase === true && ((before && after) || works.es.length || materials.es.length);
  const pub = {
    slug: f.slug,
    status: row.status,
    operation: f.operation,
    propertyType: f.propertyType,
    featured: f.featured,
    price: f.price,
    previousPrice: f.previousPrice && f.price && f.previousPrice > f.price ? f.previousPrice : null,
    currency: 'EUR',
    depositMonths: f.operation === 'rent' ? f.depositMonths : null,
    title: bi(f.titleEs, f.titleEn),
    description: { es: paragraphs(f.descriptionEs || f.descriptionEn), en: paragraphs(f.descriptionEn || f.descriptionEs) },
    areaM2: areaOf(f),
    builtAreaM2: f.builtAreaM2, usableAreaM2: f.usableAreaM2, terraceAreaM2: f.terraceAreaM2, plotAreaM2: f.plotAreaM2,
    bedrooms: f.bedrooms, bathrooms: f.bathrooms, toilets: f.toilets, floorLevel: f.floorLevel, buildingFloors: f.buildingFloors,
    yearBuilt: f.yearBuilt, yearRenovated: f.yearRenovated, condition: f.condition, orientation: f.orientation,
    exterior: f.exterior, furnished: f.furnished, equippedKitchen: f.equippedKitchen, accessible: f.accessible,
    location: publicLocation(row),
    highlights: biLines(f.highlightsEs, f.highlightsEn, 6),
    nearby: { es: nearbyOf(f.nearbyEs || f.nearbyEn), en: nearbyOf(f.nearbyEn || f.nearbyEs) },
    renovation: hasReno ? { by: 'ledens', before: before && after ? before : null, after: before && after ? after : null, works, materials } : null,
    features: ctx.features.map((c) => ({ key: c.key, icon: c.icon || null, label: { es: c.label_es, en: c.label_en } })),
    photos,
    documents,
    energy: publicEnergy(f, today),
    expenses: publicExpenses(f),
    booking: {
      // Solo si la ficha admite visitas ahora. La disponibilidad real la decide Cal.com.
      enabled: f.bookingEnabled && row.status === 'published',
      mode: f.bookingMode,
      durationMinutes: f.visitDurationMinutes,
      schedule: bi(f.visitScheduleEs, f.visitScheduleEn),
      instructions: bi(f.visitInstructionsEs, f.visitInstructionsEn),
    },
    // Llamada de 15 min con el propietario (evento de Cal.com aparte). Solo si está activada, la ficha admite consultas
    // y hay enlace y secreto de webhook (sin ellos nunca sabríamos qué se reservó). Nunca se expone el identificador del evento.
    call: { enabled: f.callEnabled === true && !!f.callBookingUrl && row.status === 'published', durationMinutes: f.callDurationMinutes || 15 },
    contact: { phone: f.contactPhone, email: f.contactEmail },
    publishedAt: row.published_at ? new Date(row.published_at).toISOString() : null,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
  };
  const og = photos.find((p) => p.id === f.ogMediaId) || photos.find((p) => p.cover) || photos[0] || null;
  pub.seo = {
    es: buildSeo(pub, 'es', ctx.siteUrl, { title: f.seoTitleEs, description: f.seoDescriptionEs, ogImage: og?.src }),
    en: buildSeo(pub, 'en', ctx.siteUrl, { title: f.seoTitleEn, description: f.seoDescriptionEn, ogImage: og?.src }),
  };
  return pub;
}

/** Tarjeta del listado público. */
export function publicSummary(row, cover, ctx) {
  const f = readFields(row);
  return {
    slug: f.slug, status: row.status, operation: f.operation, propertyType: f.propertyType, featured: f.featured,
    price: f.price, currency: 'EUR', title: bi(f.titleEs, f.titleEn), condition: f.condition,
    areaM2: areaOf(f), bedrooms: f.bedrooms, bathrooms: f.bathrooms,
    location: { label: publicLocation(row).label, municipality: f.municipality },
    cover: cover ? { src: ctx.mediaUrl(cover.id, 'full'), thumb: ctx.mediaUrl(cover.id, 'thumb'), width: cover.width, height: cover.height, alt: bi(cover.alt_es || cover.title, cover.alt_en || cover.title) } : null,
  };
}

export const isPubliclyVisible = (status) => PUBLIC_STATUSES.includes(status);
