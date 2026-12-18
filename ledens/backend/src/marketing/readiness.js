import { RESIDENTIAL_TYPES, readFields } from './fields.js';
import { areaOf } from './publicView.js';

// Requisitos para publicar y indicador de completitud. Se evalúa sobre lo GUARDADO.
//   · `required`: sin ellos no se puede publicar (el servidor lo comprueba al cambiar el
//     estado a «publicado»; el formulario solo lo muestra).
//   · recomendados: mejoran la ficha pero no bloquean.
// No se completa ni se supone ningún dato: un campo vacío es un campo pendiente.
// Un inmueble ya publicado no se despublica por esto; se avisa en el indicador.

export const isPlaceholderSlug = (slug) => /^borrador-[0-9a-f]{8}$/.test(slug || '');

function energyPending(f, ctx, today) {
  if (f.propertyType === 'land') return []; // un terreno no tiene certificado energético
  if (!f.energyStatus) return ['indicar si el inmueble tiene certificado, está en trámite o está exento'];
  if (f.energyStatus === 'in_process') return [];
  if (f.energyStatus === 'exempt') return f.energyExemptReason ? [] : ['motivo de la exención'];
  const missing = [];
  if (!f.energyRating) missing.push('calificación de consumo');
  if (f.energyConsumption === null) missing.push('consumo (kWh/m²·año)');
  if (!f.emissionsRating) missing.push('calificación de emisiones');
  if (f.emissionsKgCo2 === null) missing.push('emisiones (kg CO₂/m²·año)');
  if (!f.energyIssuedOn) missing.push('fecha de emisión');
  if (!f.energyExpiresOn) missing.push('fecha de caducidad');
  else if (f.energyExpiresOn < today) missing.push('el certificado está caducado');
  if (!f.energyRegistryNumber) missing.push('número de registro');
  if (!ctx.hasEnergyPdf) missing.push('PDF del certificado');
  return missing;
}

/**
 * @param row  fila de marketing.properties (con las columnas *_text de fechas)
 * @param ctx  { photos: nº de fotografías, hasEnergyPdf, hasFloorPlan, features: nº, today }
 */
export function evaluate(row, ctx) {
  const f = readFields(row);
  const today = ctx.today || new Date().toISOString().slice(0, 10);
  const residential = RESIDENTIAL_TYPES.includes(f.propertyType);
  const items = [];
  const add = (key, section, label, required, done, hint = null) => items.push({ key, section, label, required, done: !!done, hint: done ? null : hint });

  add('slug', 'general', 'Identificador URL definitivo', true, f.slug && !isPlaceholderSlug(f.slug), 'Sustituye el identificador provisional');
  add('titleEs', 'general', 'Título comercial (español)', true, f.titleEs);
  add('descriptionEs', 'general', 'Descripción completa (español)', true, (f.descriptionEs || '').length >= 30, 'Al menos 30 caracteres');
  add('propertyType', 'general', 'Tipo de inmueble', true, f.propertyType);
  add('price', 'general', f.operation === 'rent' ? 'Precio mensual del alquiler' : 'Precio de venta', true, f.price);
  add('location', 'location', 'Ubicación (municipio y provincia)', true, f.municipality && f.province, 'Indica municipio y provincia');
  add('area', 'features', f.propertyType === 'land' ? 'Superficie de la parcela' : 'Superficie', true, f.propertyType === 'land' ? (f.plotAreaM2 ?? areaOf(f)) : areaOf(f));
  if (residential) add('rooms', 'features', 'Habitaciones y baños', true, f.bedrooms !== null && f.bathrooms !== null, 'Indica el número de habitaciones y de baños (0 si no tiene)');
  if (f.operation === 'sale') add('condition', 'features', 'Estado de conservación', true, f.condition);
  else {
    add('furnished', 'features', 'Amueblado (alquiler)', true, f.furnished);
    add('depositMonths', 'general', 'Fianza en meses (alquiler)', true, f.depositMonths !== null);
  }
  add('photos', 'photos', 'Al menos una fotografía real del inmueble', true, ctx.photos > 0, 'Sube fotografías reales; nunca imágenes de relleno');
  const pending = energyPending(f, ctx, today);
  add('energy', 'energy', 'Certificado energético', true, pending.length === 0, pending.length ? `Falta: ${pending.join(', ')}` : null);

  add('titleEn', 'general', 'Título comercial (inglés)', false, f.titleEn);
  add('descriptionEn', 'general', 'Descripción (inglés)', false, f.descriptionEn);
  add('features', 'amenities', 'Equipamiento y zonas comunes', false, ctx.features > 0);
  add('coordinates', 'location', 'Latitud y longitud', false, f.latitude !== null && f.longitude !== null);
  add('floorPlan', 'documents', 'Plano', false, ctx.hasFloorPlan);
  add('expenses', 'expenses', 'Gastos (IBI, comunidad)', false, f.ibiAnnual !== null || f.communityFeeMonthly !== null);
  add('booking', 'booking', 'Reservas de visita configuradas', false, f.bookingEnabled && (f.bookingUrl || ctx.bookingConfigured), 'Falta la URL de Cal.com del inmueble');
  add('contact', 'booking', 'Teléfono o correo comercial', false, f.contactPhone || f.contactEmail);

  const missing = items.filter((i) => i.required && !i.done);
  const done = items.filter((i) => i.done).length;
  return {
    items,
    percent: Math.round((done / items.length) * 100),
    done, total: items.length,
    missing,
    recommended: items.filter((i) => !i.required && !i.done),
    canPublish: missing.length === 0,
  };
}
