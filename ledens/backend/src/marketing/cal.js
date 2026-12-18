import crypto from 'node:crypto';

// Integración con Cal.com: configuración, enlace de reserva con datos
// precargados y verificación de la firma de los webhooks. Sin dependencias.

export const INQUIRY_METADATA_KEY = 'ledens_inquiry';

/** Origen de Cal.com configurado (para construir el enlace de gestión de una reserva). */
export function calOrigin(bookingUrl) {
  try { return new URL(bookingUrl).origin; } catch { return null; }
}

/** Enlace de reserva del inmueble (su propia configuración, o CAL_BOOKING_URL), o null si no es utilizable. */
export function bookingBaseUrl(property, env = process.env) {
  const raw = property?.booking_url || env.CAL_BOOKING_URL || '';
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' ? u.toString() : null;
  } catch { return null; }
}

/** Último tramo de la ruta del enlace de reserva = «slug» del tipo de evento en Cal.com (o null). */
export function eventTypeSlug(bookingUrl) {
  try { return new URL(bookingUrl).pathname.split('/').filter(Boolean).pop() || null; } catch { return null; }
}

/** La agenda solo se ofrece si hay enlace Y secreto de webhook: sin él nunca sabríamos qué se reservó. */
export function isBookingEnabled(property, env = process.env) {
  // El administrador puede apagar la reserva online de un inmueble (marketing.properties.booking_enabled).
  if (property?.booking_enabled === false) return false;
  return Boolean(bookingBaseUrl(property, env) && env.CAL_WEBHOOK_SECRET);
}

/**
 * Enlace de reserva con nombre y correo precargados y el código de CORRELACIÓN como metadato
 * (Cal.com lo devuelve en el webhook). Es un código distinto del que da acceso a la consulta.
 */
export function buildBookingUrl(property, { token, name, email, lang } = {}, env = process.env) {
  if (!isBookingEnabled(property, env)) return null;
  const u = new URL(bookingBaseUrl(property, env));
  if (name) u.searchParams.set('name', name);
  if (email) u.searchParams.set('email', email);
  if (lang) u.searchParams.set('lang', lang);
  u.searchParams.set('layout', 'month_view');
  if (token) u.searchParams.set(`metadata[${INQUIRY_METADATA_KEY}]`, token);
  return u.toString();
}

/** Enlace donde el comprador ve, cambia o cancela su reserva. */
export function manageUrl(bookingUrl, uid) {
  const origin = calOrigin(bookingUrl);
  return origin && typeof uid === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(uid) ? `${origin}/booking/${uid}` : null;
}

/**
 * Cal.com firma el cuerpo EXACTO recibido con HMAC-SHA256 (hex) en `X-Cal-Signature-256`.
 * Comparación en tiempo constante; `raw` es el Buffer sin parsear.
 */
export function verifyCalSignature(raw, header, secret) {
  if (!secret || typeof header !== 'string' || !Buffer.isBuffer(raw)) return false;
  const given = header.trim().replace(/^sha256=/i, '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(given)) return false;
  const expected = crypto.createHmac('sha256', secret).update(raw).digest();
  return crypto.timingSafeEqual(expected, Buffer.from(given, 'hex'));
}

export const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
export const newToken = () => crypto.randomBytes(32).toString('base64url');
export const isToken = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v);
