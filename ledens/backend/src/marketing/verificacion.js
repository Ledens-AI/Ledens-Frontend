import crypto from 'node:crypto';

// Primitivas de la verificación del correo de un comprador (código de 6 cifras, sin cuentas ni
// contraseñas). Sin dependencias; todo con node:crypto. Nada de lo que se calcula aquí se
// escribe en logs.

export const OTP_TTL_MS = 10 * 60_000; // vida del código desde que se envía
export const REQUEST_TTL_MS = 30 * 60_000; // vida máxima de la solicitud pendiente
export const MAX_ATTEMPTS = 5; // intentos por código
export const RESEND_MIN_MS = 60_000; // antelación mínima entre envíos
export const MAX_CODES_PER_WINDOW = 3; // códigos por correo...
export const CODES_WINDOW_MS = 15 * 60_000; // ...cada 15 minutos
export const ACCESS_TTL_MS = 7 * 24 * 3600_000; // vida del código que consulta el estado de la visita

const b64u = (buf) => Buffer.from(buf).toString('base64url');

/**
 * Clave maestra del servidor. Prioridad: INMUEBLES_OTP_SECRET (recomendado; secreto propio en
 * Key Vault) y, si no existe, una derivada de JWT_SECRET (que ya está en el Container App). Con
 * ninguno de los dos devuelve null y el flujo falla cerrado: no se guarda ni se concede nada.
 */
export function serverKey(env = process.env) {
  for (const name of ['INMUEBLES_OTP_SECRET', 'JWT_SECRET']) {
    const v = env[name];
    if (typeof v === 'string' && v.length >= 32) return crypto.createHmac('sha256', v).update('ledens:inmuebles:master:v1').digest();
  }
  return null;
}

// Una subclave por uso: la del correo, la del código, la del cifrado y la de correlación nunca se mezclan.
const sub = (key, label) => crypto.createHmac('sha256', key).update(`ledens:inmuebles:${label}`).digest();

/** HMAC del correo normalizado: permite limitar e invalidar por correo sin guardarlo en claro en esa columna. */
export const emailHash = (key, email) => crypto.createHmac('sha256', sub(key, 'email')).update(String(email).trim().toLowerCase()).digest('hex');

/** Código de 6 cifras con generador criptográficamente seguro (uniforme, sin sesgo de módulo). */
export const newOtp = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');

/** HMAC del código, ligado a su verificación: un hash no vale en otra fila. */
export const otpHash = (key, verificationId, code) => crypto.createHmac('sha256', sub(key, 'otp')).update(`${verificationId}:${code}`).digest('hex');

/** Comparación en tiempo constante de dos hex de igual longitud (si difieren en longitud, falso). */
export function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length % 2 !== 0) return false;
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

/** Cifra los datos pendientes (AES-256-GCM). El id de la verificación va como dato asociado: el texto no vale en otra fila. */
export function seal(key, verificationId, value) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', sub(key, 'payload'), iv);
  c.setAAD(Buffer.from(verificationId));
  const ct = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  return `v1.${b64u(iv)}.${b64u(c.getAuthTag())}.${b64u(ct)}`;
}

export function open(key, verificationId, text) {
  const [v, iv, tag, ct] = String(text).split('.');
  if (v !== 'v1' || !iv || !tag || !ct) throw new Error('payload');
  const d = crypto.createDecipheriv('aes-256-gcm', sub(key, 'payload'), Buffer.from(iv, 'base64url'));
  d.setAAD(Buffer.from(verificationId));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8'));
}

/**
 * Código de correlación de la reserva de una consulta (el que viaja como metadato de Cal.com).
 * Derivado del servidor, de la consulta y de una rotación: el servidor puede reconstruirlo para
 * enseñarlo al dueño verificado, y NO tiene relación con el código de acceso a la consulta.
 */
export const correlationToken = (key, inquiryId, rotation) => b64u(crypto.createHmac('sha256', sub(key, 'correlation')).update(`${inquiryId}:${rotation}`).digest());
