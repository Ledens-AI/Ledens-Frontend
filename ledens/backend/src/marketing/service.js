import { randomUUID } from 'node:crypto';
import { HttpError } from './errors.js';
import * as admin from './admin.js';
import {
  INQUIRY_METADATA_KEY, buildBookingUrl, eventTypeSlug, isBookingEnabled, isToken, manageUrl,
  bookingBaseUrl, newToken, sha256, verifyCalSignature,
  appointmentKindOf, buildCallBookingUrl, callBaseUrl, isCallEnabled, payloadEventId, payloadEventSlug,
} from './cal.js';
import {
  ACCESS_TTL_MS, CODES_WINDOW_MS, MAX_ATTEMPTS, MAX_CODES_PER_WINDOW, OTP_TTL_MS, REQUEST_TTL_MS, RESEND_MIN_MS,
  correlationToken, emailHash, open, otpHash, safeEqualHex, seal, serverKey,
} from './verificacion.js';
import { isWithinVisitHours } from './schedule.js';
import { cleanText, validateAttribution, validateCallRequest, validateInquiry, KIND_RANK, attributionKind } from './validation.js';
import { createFlow, purgeFlows, rankSql, resolveAttribution } from './atribucion.js';
import { ownHostsFrom } from './common.js';

// Casos de uso de la comercialización de inmuebles (ver ledens/backend/INMUEBLES.md).
// Todas las consultas SQL van parametrizadas. Nada de lo que se guarda (datos de
// contacto, respuestas económicas) se escribe en logs: los errores solo registran el
// código del fallo.

export { HttpError };

const MAX_SUBMISSIONS_PER_HOUR = 5;
const REMINDER_LEAD_MS = 24 * 3600_000;
const CALL_REMINDER_LEAD_MS = 2 * 3600_000;
const MAX_CALL_REQUESTS_PER_HOUR = 5;
const HANDLED_TRIGGERS = new Set(['BOOKING_CREATED', 'BOOKING_RESCHEDULED', 'BOOKING_CANCELLED']);

export async function tx(pool, fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/**
 * Pone un aviso en la cola de correo de Ledens (ledens.transaction_alerts). Va dentro de
 * un SAVEPOINT: si la cola no existe o falla, la consulta o la cita se guardan igual
 * y solo se pierde el aviso (nunca un dato del comprador).
 */
async function enqueue(db, { key, type, payload, at = null }) {
  await db.query('SAVEPOINT marketing_alert');
  try {
    await db.query(
      `INSERT INTO ledens.transaction_alerts (event_key, event_type, status, payload, next_attempt_at)
       VALUES ($1, $2, $2, $3, COALESCE($4::timestamptz, now())) ON CONFLICT (event_key) DO NOTHING`,
      [key, type, JSON.stringify(payload), at],
    );
    await db.query('RELEASE SAVEPOINT marketing_alert');
  } catch (e) {
    await db.query('ROLLBACK TO SAVEPOINT marketing_alert');
    console.error('[inmuebles] no se pudo encolar el aviso:', e.code || 'error');
  }
}

/**
 * Igual que enqueue() pero SIN tragarse el error: el código de verificación solo sirve si el
 * correo se puede enviar; si la cola no está, la solicitud entera se deshace (falla cerrado).
 */
async function enqueueStrict(db, { key, type, payload }) {
  try {
    await db.query(
      `INSERT INTO ledens.transaction_alerts (event_key, event_type, status, payload, next_attempt_at)
       VALUES ($1, $2, $2, $3, now()) ON CONFLICT (event_key) DO NOTHING`,
      [key, type, JSON.stringify(payload)],
    );
  } catch (e) {
    console.error('[inmuebles] no se pudo encolar el código:', e.code || 'error');
    throw new HttpError(503, 'verification_unavailable', 'No podemos enviarte el código ahora mismo. Inténtalo en unos minutos o escríbenos por WhatsApp.');
  }
}

const PENDING = (extra = {}) => ({
  status: 'pending_verification', resendAfterSeconds: RESEND_MIN_MS / 1000, codeValidMinutes: OTP_TTL_MS / 60_000, ...extra,
});

/** El inmueble de un slug; un slug anterior (la ficha cambió de dirección) lleva al mismo inmueble. */
async function findBySlug(db, slug) {
  const p = (await db.query('SELECT * FROM marketing.properties WHERE slug = $1', [slug])).rows[0];
  if (p) return p;
  return (await db.query(
    `SELECT p.* FROM marketing.property_slug_history h JOIN marketing.properties p ON p.id = h.property_id WHERE h.slug = $1`, [slug])).rows[0];
}

export class InmueblesService {
  constructor(pool, { env = process.env, now = () => new Date() } = {}) {
    this.pool = pool;
    this.env = env;
    this.now = now;
  }

  // ── Público ────────────────────────────────────────────────────────────────
  /** Estado público de un inmueble: ¿admite consultas? ¿hay agenda real de visitas? */
  async publicState(slug) {
    const p = await findBySlug(this.pool, slug);
    if (!p) throw new HttpError(404, 'property_not_found', 'Inmueble no encontrado');
    return {
      slug: p.slug, status: p.status, acceptsInquiries: p.status === 'published',
      bookingEnabled: p.status === 'published' && isBookingEnabled(p, this.env),
      callEnabled: p.status === 'published' && isCallEnabled(p, this.env),
    };
  }

  #key() {
    const key = serverKey(this.env);
    // Sin secreto no se puede verificar a nadie: falla cerrado, sin guardar ni conceder nada.
    if (!key) throw new HttpError(503, 'verification_unavailable', 'No podemos verificar tu correo ahora mismo. Inténtalo más tarde o escríbenos por WhatsApp.');
    return key;
  }

  /**
   * Pide una visita. Exige una cuenta con sesión (`user`, de requireAuth): el correo es el de la
   * cuenta (nunca el que llegue en el cuerpo) y el nombre, el de la cuenta salvo que se corrija.
   *  · Cuenta con el correo verificado (Google, Microsoft de confianza, enlace) o que ya demostró
   *    el correo para una consulta anterior → se consolida al momento y devuelve el enlace de reserva.
   *  · Cuenta con contraseña sin correo verificado → VERIFICACIÓN PENDIENTE (código de 6 cifras al
   *    correo de la cuenta); no se toca contacto, consulta, precualificación ni consentimiento
   *    hasta que el código sea correcto. La respuesta solo trae un identificador opaco.
   */
  async createInquiry(slug, body, user) {
    if (!user?.id || !user.email) throw new HttpError(401, 'login_required', 'Para pedir una visita necesitas iniciar sesión.');
    const raw = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const accountName = user.name && user.name !== user.email ? user.name : '';
    const data = validateInquiry({ ...raw, email: user.email, fullName: typeof raw.fullName === 'string' && raw.fullName.trim() ? raw.fullName : accountName }, this.now(), { ownHosts: ownHostsFrom(this.env) });
    const key = this.#key();
    const prop = await findBySlug(this.pool, slug);
    if (!prop) throw new HttpError(404, 'property_not_found', 'Inmueble no encontrado');
    if (prop.status !== 'published') throw new HttpError(409, 'property_unavailable', 'Este inmueble ya no admite nuevas consultas');
    const now = this.now();
    // La atribución original puede haberse quedado en el servidor (Google/Microsoft, recarga, otra página):
    // gana la primera con información. Si el servidor no puede leerla, la consulta sigue con la del navegador.
    try {
      data.attribution = await resolveAttribution(this.pool, { propertyId: prop.id, userId: user.id, token: raw.attributionToken, attribution: data.attribution, now });
    } catch (e) {
      console.error('[inmuebles] no se pudo leer la atribución temporal:', e.code || 'error');
    }

    return this.#startOrVerify(prop, data, user, key, now);
  }

  /**
   * Pide una llamada telefónica con el propietario. Mismas garantías que una visita (cuenta con sesión, correo de
   * la cuenta, código de 6 cifras si la cuenta no lo ha demostrado, atribución original), pero SIN precualificación:
   * nombre, teléfono con prefijo internacional, idioma y, si quiere, el motivo. Solo si el inmueble tiene la llamada
   * activada y el webhook de Cal.com configurado.
   */
  async createCallRequest(slug, body, user) {
    if (!user?.id || !user.email) throw new HttpError(401, 'login_required', 'Para pedir una llamada necesitas iniciar sesión.');
    const raw = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const accountName = user.name && user.name !== user.email ? user.name : '';
    const data = validateCallRequest({ ...raw, email: user.email, fullName: typeof raw.fullName === 'string' && raw.fullName.trim() ? raw.fullName : accountName }, this.now(), { ownHosts: ownHostsFrom(this.env) });
    const key = this.#key();
    const prop = await findBySlug(this.pool, slug);
    if (!prop) throw new HttpError(404, 'property_not_found', 'Inmueble no encontrado');
    if (prop.status !== 'published') throw new HttpError(409, 'property_unavailable', 'Este inmueble ya no admite nuevas consultas');
    if (!isCallEnabled(prop, this.env)) throw new HttpError(409, 'call_unavailable', 'Este inmueble no admite reservar una llamada ahora mismo');
    const now = this.now();
    try {
      data.attribution = await resolveAttribution(this.pool, { propertyId: prop.id, userId: user.id, token: raw.attributionToken, attribution: data.attribution, now });
    } catch (e) {
      console.error('[inmuebles] no se pudo leer la atribución temporal:', e.code || 'error');
    }
    return this.#startOrVerify(prop, data, user, key, now);
  }

  /**
   * Cuenta con el correo demostrado → se consolida al momento; si no, verificación pendiente (el cuerpo validado, de
   * visita o de llamada, queda cifrado hasta que el código sea correcto). `data.intent` solo lo pone el servidor.
   */
  async #startOrVerify(prop, data, user, key, now) {
    if (user.email_verified === true || await this.#accountProvedEmail(this.pool, user)) {
      return tx(this.pool, (db) => this.#consolidateAny(db, key, prop.id, data, now, user.id));
    }

    const id = randomUUID();
    const challenge = newToken();
    const hash = emailHash(key, data.email);
    await this.purgeVerifications().catch(() => {});
    await tx(this.pool, async (db) => {
      // Serializa las solicitudes del mismo correo para que el límite no se salte con peticiones simultáneas.
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`inmuebles:${hash}`]);
      await this.#assertSendAllowed(db, hash, now);
      // Un código nuevo invalida los anteriores de ese correo y ese inmueble.
      await db.query(
        `UPDATE marketing.email_verifications SET invalidated_at = $3, otp_hash = NULL, pending_payload = NULL
          WHERE property_id = $1 AND email_hash = $2 AND consumed_at IS NULL AND invalidated_at IS NULL`, [prop.id, hash, now]);
      await db.query(
        `INSERT INTO marketing.email_verifications (id, property_id, email_hash, challenge_token_hash, pending_payload, sent_count, last_sent_at, created_at, expires_at, user_id)
         VALUES ($1, $2, $3, $4, $5, 1, $6, $6, $7, $8)`,
        [id, prop.id, hash, sha256(challenge), seal(key, id, data), now, new Date(now.getTime() + REQUEST_TTL_MS), user.id]);
      await db.query('INSERT INTO marketing.email_verification_sends (email_hash, sent_at) VALUES ($1, $2)', [hash, now]);
      await enqueueStrict(db, { key: `email_verification:${id}:1`, type: 'email_verification', payload: { verification_id: id, sent_count: 1 } });
    });
    return PENDING({ verificationId: challenge });
  }

  #consolidateAny(db, key, propertyId, data, now, userId) {
    return data.intent === 'call' ? this.#consolidateCall(db, key, propertyId, data, now, userId) : this.#consolidate(db, key, propertyId, data, now, userId);
  }

  /**
   * Guarda unas horas la atribución de quien va a crear una cuenta o iniciar sesión para pedir una visita y
   * devuelve su identificador opaco (`token: null` si no hay nada que conservar). Es público (todavía no hay
   * sesión) y no devuelve ni guarda datos personales: ni IP, ni agente, ni correo.
   */
  async createAttributionFlow(slug, body) {
    const prop = await findBySlug(this.pool, slug);
    if (!prop || prop.status !== 'published') throw new HttpError(404, 'property_not_found', 'Inmueble no encontrado');
    const now = this.now();
    const raw = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const attribution = validateAttribution(raw.attribution, now, { ownHosts: ownHostsFrom(this.env) });
    const flow = await createFlow(this.pool, { propertyId: prop.id, attribution, now });
    return flow ? { token: flow.token, expiresAt: flow.expiresAt.toISOString() } : { token: null };
  }

  /** ¿Esta cuenta ya demostró, con el código, que el correo es suyo? (contacto enlazado solo al consolidar con identidad verificada) */
  async #accountProvedEmail(db, user) {
    const { rows } = await db.query(
      `SELECT 1 FROM marketing.contacts c
         JOIN marketing.property_inquiries i ON i.contact_id = c.id AND i.identity_verified_at IS NOT NULL
        WHERE c.user_id = $1 AND lower(c.email) = lower($2) LIMIT 1`, [user.id, user.email]);
    return rows.length > 0;
  }

  async #assertSendAllowed(db, hash, now) {
    const { rows: [r] } = await db.query(
      'SELECT count(*)::int AS n FROM marketing.email_verification_sends WHERE email_hash = $1 AND sent_at > $2', [hash, new Date(now.getTime() - CODES_WINDOW_MS)]);
    if (r.n >= MAX_CODES_PER_WINDOW) {
      throw new HttpError(429, 'too_many_codes', 'Se han pedido demasiados códigos para este correo. Espera unos minutos antes de pedir otro.');
    }
  }

  /** Reenvío del código de una verificación pendiente (mínimo 60 s entre envíos; 3 por correo cada 15 min). */
  async resendCode(verificationId, user) {
    if (!isToken(verificationId)) throw new HttpError(410, 'verification_expired', 'La verificación ha caducado. Vuelve a empezar.');
    this.#key(); // sin secreto el nuevo código no podría generarse: falla cerrado
    const now = this.now();
    return tx(this.pool, async (db) => {
      const row = (await db.query('SELECT * FROM marketing.email_verifications WHERE challenge_token_hash = $1 FOR UPDATE', [sha256(verificationId)])).rows[0];
      if (!row || row.consumed_at || row.invalidated_at || new Date(row.expires_at) <= now || !user?.id || row.user_id !== user.id) {
        throw new HttpError(410, 'verification_expired', 'La verificación ha caducado. Vuelve a empezar.');
      }
      const wait = RESEND_MIN_MS - (now.getTime() - new Date(row.last_sent_at).getTime());
      if (wait > 0) {
        const e = new HttpError(429, 'resend_too_soon', 'Espera unos segundos antes de pedir otro código.');
        e.retryAfterSeconds = Math.ceil(wait / 1000);
        throw e;
      }
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`inmuebles:${row.email_hash}`]);
      await this.#assertSendAllowed(db, row.email_hash, now);
      const n = row.sent_count + 1;
      // El código anterior deja de valer ya; el nuevo se genera cuando la cola envía el correo.
      await db.query(
        `UPDATE marketing.email_verifications SET sent_count = $2, last_sent_at = $3, otp_hash = NULL, otp_expires_at = NULL, attempts = 0 WHERE id = $1`,
        [row.id, n, now]);
      await db.query('INSERT INTO marketing.email_verification_sends (email_hash, sent_at) VALUES ($1, $2)', [row.email_hash, now]);
      await enqueueStrict(db, { key: `email_verification:${row.id}:${n}`, type: 'email_verification', payload: { verification_id: row.id, sent_count: n } });
      return PENDING();
    });
  }

  /**
   * Paso 2. Comprueba el código y, solo si es correcto, consolida contacto, consulta,
   * precualificación y consentimientos en la misma transacción que consume el código. Todo
   * sale de lo guardado al pedir el código: la petición solo aporta el identificador y el
   * código, así que no puede cambiar el correo, el inmueble ni los datos.
   */
  async verifyEmail(verificationId, code, user) {
    if (!isToken(verificationId)) throw new HttpError(410, 'verification_expired', 'La verificación ha caducado. Vuelve a empezar.');
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw new HttpError(400, 'code_invalid', 'El código no es correcto.');
    const key = this.#key();
    const now = this.now();
    const out = await tx(this.pool, async (db) => {
      // El bloqueo de la fila hace atómicos la comprobación y el consumo: dos verificaciones
      // simultáneas se turnan y la segunda ya encuentra el código consumido.
      const row = (await db.query('SELECT * FROM marketing.email_verifications WHERE challenge_token_hash = $1 FOR UPDATE', [sha256(verificationId)])).rows[0];
      // Solo la cuenta que pidió el código puede usarlo (otra sesión recibe lo mismo que ante un código caducado).
      if (!row || row.consumed_at || row.invalidated_at || new Date(row.expires_at) <= now || !row.pending_payload || !user?.id || row.user_id !== user.id) {
        return { fail: new HttpError(410, 'verification_expired', 'La verificación ha caducado o ya se usó. Vuelve a empezar.') };
      }
      if (!row.otp_hash) return { fail: new HttpError(409, 'code_not_sent', 'Todavía no te hemos enviado el código. Puede tardar unos minutos.') };
      if (row.attempts >= MAX_ATTEMPTS) return { fail: new HttpError(429, 'too_many_attempts', 'Has agotado los intentos de este código. Pide uno nuevo.') };
      if (new Date(row.otp_expires_at) <= now) return { fail: new HttpError(410, 'code_expired', 'El código ha caducado. Pide uno nuevo.') };

      if (!safeEqualHex(otpHash(key, row.id, code), row.otp_hash)) {
        const attempts = row.attempts + 1;
        await db.query('UPDATE marketing.email_verifications SET attempts = $2 WHERE id = $1', [row.id, attempts]);
        const fail = attempts >= MAX_ATTEMPTS
          ? new HttpError(429, 'too_many_attempts', 'Has agotado los intentos de este código. Pide uno nuevo.')
          : new HttpError(400, 'code_invalid', 'El código no es correcto.');
        fail.attemptsLeft = Math.max(0, MAX_ATTEMPTS - attempts);
        return { fail }; // el intento fallido se guarda (COMMIT) aunque se responda con error
      }

      let data;
      try { data = open(key, row.id, row.pending_payload); } catch {
        return { fail: new HttpError(410, 'verification_expired', 'La verificación ha caducado o ya se usó. Vuelve a empezar.') };
      }
      // Se consume en esta misma transacción: o se consolida todo, o no se gasta el código.
      await db.query(
        `UPDATE marketing.email_verifications SET verified_at = $2, consumed_at = $2, otp_hash = NULL, otp_expires_at = NULL, pending_payload = NULL WHERE id = $1`, [row.id, now]);
      return { ok: await this.#consolidateAny(db, key, row.property_id, data, now, row.user_id) };
    });
    if (out.fail) throw out.fail;
    return out.ok;
  }

  /**
   * Guarda al interesado ya verificado, su precualificación y sus consentimientos, y devuelve el
   * código de acceso a SU consulta y el enlace de reserva. Repetir el proceso con el mismo correo no
   * duplica nada: reutiliza el contacto y la consulta del inmueble y añade una precualificación.
   */
  async #consolidate(db, key, propertyId, data, now, userId) {
    const prop = (await db.query('SELECT * FROM marketing.properties WHERE id = $1', [propertyId])).rows[0];
    if (!prop || prop.status !== 'published') throw new HttpError(409, 'property_unavailable', 'Este inmueble ya no admite nuevas consultas');
    const bookingOn = isBookingEnabled(prop, this.env);
    const token = newToken();

    const { contact, inquiry, correlation } = await this.#upsertInterested(db, key, prop, data, now, userId, { token, initialStatus: bookingOn ? 'pendiente_de_visita' : 'nuevo_interesado', promote: bookingOn });

    const { rows: [recent] } = await db.query(
      `SELECT count(*)::int AS n FROM marketing.buyer_qualifications WHERE inquiry_id = $1 AND created_at > now() - interval '1 hour'`, [inquiry.id]);
    if (recent.n >= MAX_SUBMISSIONS_PER_HOUR) throw new HttpError(429, 'too_many_submissions', 'Has enviado el formulario varias veces seguidas. Inténtalo de nuevo más tarde.');

    const q = data.qualification;
    const qual = (await db.query(
      `INSERT INTO marketing.buyer_qualifications (inquiry_id, buyer_type, agency_name, agency_message, purchase_mode, savings_range, mortgage_status, purchase_timeframe)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [inquiry.id, q.buyerType, q.agencyName, q.agencyMessage, q.purchaseMode, q.savingsRange, q.mortgageStatus, q.purchaseTimeframe],
    )).rows[0];

    await this.#recordConsents(db, contact, inquiry, prop, data);

    await enqueue(db, { key: `property_inquiry:inquiry:${qual.id}`, type: 'property_inquiry', payload: { kind: 'inquiry', inquiry_id: inquiry.id, qualification_id: qual.id } });

    const url = bookingOn ? buildBookingUrl(prop, { token: correlation, name: data.fullName, email: data.email, lang: data.lang }, this.env) : null;
    return { token, status: inquiry.status, booking: url ? { url } : null };
  }

  /**
   * Guarda al interesado que pide una LLAMADA: el mismo contacto y la misma consulta del inmueble que tendría por
   * una visita (nunca un duplicado), una solicitud de llamada y sus consentimientos. No hay precualificación y el
   * estado comercial no cambia (una consulta nueva nace «Nuevo interesado»; una existente conserva el suyo).
   */
  async #consolidateCall(db, key, propertyId, data, now, userId) {
    const prop = (await db.query('SELECT * FROM marketing.properties WHERE id = $1', [propertyId])).rows[0];
    if (!prop || prop.status !== 'published') throw new HttpError(409, 'property_unavailable', 'Este inmueble ya no admite nuevas consultas');
    if (!isCallEnabled(prop, this.env)) throw new HttpError(409, 'call_unavailable', 'Este inmueble no admite reservar una llamada ahora mismo');
    const token = newToken();
    const { contact, inquiry, correlation } = await this.#upsertInterested(db, key, prop, data, now, userId, { token, initialStatus: 'nuevo_interesado', promote: false });

    const { rows: [recent] } = await db.query(
      `SELECT count(*)::int AS n FROM marketing.call_requests WHERE inquiry_id = $1 AND created_at > now() - interval '1 hour'`, [inquiry.id]);
    if (recent.n >= MAX_CALL_REQUESTS_PER_HOUR) throw new HttpError(429, 'too_many_submissions', 'Has enviado el formulario varias veces seguidas. Inténtalo de nuevo más tarde.');

    const req = (await db.query(
      `INSERT INTO marketing.call_requests (inquiry_id, contact_id, property_id, preferred_language, reason) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [inquiry.id, contact.id, prop.id, data.lang, data.reason])).rows[0];

    await this.#recordConsents(db, contact, inquiry, prop, data);
    await enqueue(db, { key: `property_inquiry:call_request:${req.id}`, type: 'property_inquiry', payload: { kind: 'call_request', inquiry_id: inquiry.id, call_request_id: req.id } });

    const url = buildCallBookingUrl(prop, { token: correlation, name: data.fullName, email: data.email, lang: data.lang }, this.env);
    return { token, status: inquiry.status, call: url ? { url } : null };
  }

  /**
   * Contacto único por correo, consulta única por (inmueble, contacto), atribución original, historial y código de
   * correlación de la reserva. Lo comparten la visita y la llamada: pedir una llamada y luego una visita (o al revés)
   * reutiliza el mismo contacto y la misma consulta.
   */
  async #upsertInterested(db, key, prop, data, now, userId, { token, initialStatus, promote }) {
    const contact = (await db.query(
      `INSERT INTO marketing.contacts (full_name, email, phone, language) VALUES ($1, $2, $3, $4)
       ON CONFLICT ((lower(email))) DO UPDATE SET full_name = EXCLUDED.full_name, phone = EXCLUDED.phone,
         language = EXCLUDED.language, updated_at = now()
       RETURNING id`,
      [data.fullName, data.email, data.phone, data.lang],
    )).rows[0];
    // El contacto queda enlazado a la cuenta que lo ha demostrado (a lo sumo un contacto por cuenta).
    await db.query('UPDATE marketing.contacts SET user_id = NULL WHERE user_id = $1 AND id <> $2', [userId, contact.id]);
    await db.query('UPDATE marketing.contacts SET user_id = $2 WHERE id = $1', [contact.id, userId]);

    const prev = (await db.query(
      'SELECT status FROM marketing.property_inquiries WHERE property_id = $1 AND contact_id = $2', [prop.id, contact.id])).rows[0];
    const a = data.attribution;
    const inquiry = (await db.query(
      `INSERT INTO marketing.property_inquiries
         (property_id, contact_id, status, access_token_hash, access_token_expires_at, identity_verified_at, utm_source, utm_medium, utm_campaign, utm_content, utm_term, entry_url, referrer, captured_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT (property_id, contact_id) DO UPDATE SET
         access_token_hash = EXCLUDED.access_token_hash, access_token_expires_at = EXCLUDED.access_token_expires_at,
         identity_verified_at = EXCLUDED.identity_verified_at, updated_at = now(),
         status = CASE WHEN property_inquiries.status = 'nuevo_interesado' AND $15::boolean THEN 'pendiente_de_visita' ELSE property_inquiries.status END
       RETURNING id, status`,
      [prop.id, contact.id, initialStatus, sha256(token), new Date(now.getTime() + ACCESS_TTL_MS), now,
        a.utm_source, a.utm_medium, a.utm_campaign, a.utm_content, a.utm_term, a.entry_url, a.referrer, a.captured_at, promote],
    )).rows[0];
    // La PRIMERA atribución con información se conserva: campaña o referido (3) > directo (2) > desconocido (1).
    // Una consulta ya atribuida no se pisa con un acceso posterior (volver de Google, un enlace directo, otro
    // dispositivo); solo una sin información (consultas anteriores, atribución perdida) puede completarse. La fecha
    // de captación del interesado no se mueve, y el origen asignado a mano (`origin_override`) nunca se toca aquí.
    await db.query(
      `UPDATE marketing.property_inquiries i
          SET utm_source = $2, utm_medium = $3, utm_campaign = $4, utm_content = $5, utm_term = $6, entry_url = $7, referrer = $8
        WHERE i.id = $1 AND ${rankSql('i')} < $9`,
      [inquiry.id, a.utm_source, a.utm_medium, a.utm_campaign, a.utm_content, a.utm_term, a.entry_url, a.referrer, KIND_RANK[attributionKind(a)]]);

    if (!prev || prev.status !== inquiry.status) {
      await admin.recordEvent(db, { inquiryId: inquiry.id, from: prev?.status ?? null, to: inquiry.status, source: 'formulario' });
    }

    // Código de correlación de la reserva (distinto del de acceso): se rota al verificar de nuevo. Sirve para los
    // dos eventos de Cal.com (visita y llamada); qué se reservó lo dice el tipo de evento, no el código.
    const { rows: [rot] } = await db.query(
      'UPDATE marketing.property_inquiries SET correlation_rotation = correlation_rotation + 1 WHERE id = $1 RETURNING correlation_rotation', [inquiry.id]);
    const correlation = correlationToken(key, inquiry.id, rot.correlation_rotation);
    await db.query(
      'UPDATE marketing.property_inquiries SET booking_correlation_hash = $2, booking_correlation_expires_at = $3 WHERE id = $1',
      [inquiry.id, sha256(correlation), new Date(now.getTime() + ACCESS_TTL_MS)]);
    return { contact, inquiry, correlation };
  }

  /** Un registro por finalidad, solo con lo que esta persona marcó expresamente (ver la nota en el cuerpo). */
  async #recordConsents(db, contact, inquiry, prop, data) {
    // Marcada: 'granted'. Sin marcar: 'not_granted' solo la primera vez (así no se revoca por error un
    // consentimiento previo al reenviar). Verificar el correo no consiente nada.
    const a = data.attribution;
    const source = `inmueble:${prop.slug}${a.utm_source ? ` · ${a.utm_source}` : ''}`.slice(0, 160);
    for (const purpose of ['property_alerts', 'renovation_marketing']) {
      const granted = data.consents[purpose];
      await db.query(
        `INSERT INTO marketing.consents (contact_id, inquiry_id, purpose, status, text_version, language, source)
         SELECT $1, $2, $3, $4, $5, $6, $7
          WHERE $8::boolean OR NOT EXISTS (SELECT 1 FROM marketing.consents WHERE contact_id = $1 AND purpose = $3)`,
        [contact.id, inquiry.id, purpose, granted ? 'granted' : 'not_granted', data.consents.version, data.lang, source, granted],
      );
    }
  }

  /** Borra lo caducado: solicitudes pendientes (con sus datos personales cifrados), consumidas hace más de un día y el registro de envíos. */
  async purgeVerifications() {
    const now = this.now();
    const day = new Date(now.getTime() - 24 * 3600_000);
    await this.pool.query(
      `DELETE FROM marketing.email_verifications
        WHERE expires_at < $1 OR consumed_at < $2 OR invalidated_at < $2`, [now, day]);
    await this.pool.query('DELETE FROM marketing.email_verification_sends WHERE sent_at < $1', [day]);
    await purgeFlows(this.pool, now);
  }

  /**
   * Estado de una consulta a partir de su código de acceso (el que guarda el navegador de quien la
   * verificó). Solo sirve el código vigente, con caducidad y de una consulta verificada; devuelve
   * estado y datos de la cita, nunca datos de otras personas.
   */
  async inquiryState(token) {
    if (!isToken(token)) throw new HttpError(404, 'inquiry_not_found', 'Consulta no encontrada');
    const row = (await this.pool.query(
      `SELECT i.id, i.status, i.correlation_rotation, p.slug, p.title, p.status AS property_status, p.booking_url, p.booking_enabled, c.full_name, c.email, c.language
         FROM marketing.property_inquiries i
         JOIN marketing.properties p ON p.id = i.property_id
         JOIN marketing.contacts c ON c.id = i.contact_id
        WHERE i.access_token_hash = $1 AND i.identity_verified_at IS NOT NULL AND i.access_token_expires_at > $2`, [sha256(token), this.now()])).rows[0];
    if (!row) throw new HttpError(404, 'inquiry_not_found', 'Consulta no encontrada');
    const appt = (await this.pool.query(
      `SELECT starts_at, ends_at, manage_url FROM marketing.appointments
        WHERE inquiry_id = $1 AND status = 'confirmed' AND kind = 'property_viewing' ORDER BY starts_at DESC LIMIT 1`, [row.id])).rows[0];
    const key = serverKey(this.env);
    // Ya no se ofrece reservar si el inmueble dejó de estar publicado o se apagó la reserva online.
    const bookingOn = row.property_status === 'published' && isBookingEnabled(row, this.env) && key;
    return {
      status: row.status,
      property: { slug: row.slug },
      appointment: appt ? { startsAt: appt.starts_at, endsAt: appt.ends_at, manageUrl: appt.manage_url } : null,
      booking: bookingOn && !appt
        ? { url: buildBookingUrl(row, { token: correlationToken(key, row.id, row.correlation_rotation), name: row.full_name, email: row.email, lang: row.language }, this.env) }
        : null,
    };
  }

  /**
   * Estado de la consulta de ESTA cuenta para un inmueble (sustituye al código de acceso guardado en
   * el navegador: la sesión es la credencial). Solo una consulta con identidad verificada. Si falta
   * la cita y la reserva está activa, devuelve el enlace de reserva; su código de correlación se
   * renueva solo cuando ha caducado, para no invalidar un enlace ya abierto en otra pestaña.
   */
  async myInquiry(slug, user) {
    if (!user?.id) throw new HttpError(401, 'login_required', 'Para pedir una visita necesitas iniciar sesión.');
    const now = this.now();
    return tx(this.pool, async (db) => {
      const row = (await db.query(
        `SELECT i.id, i.status, i.correlation_rotation, i.booking_correlation_expires_at, p.slug, p.booking_url, p.booking_enabled, p.status AS property_status,
                p.call_enabled, p.call_booking_url, p.call_event_id, p.call_duration_minutes,
                c.full_name, c.email, c.phone, c.language
           FROM marketing.property_inquiries i
           JOIN marketing.properties p ON p.id = i.property_id
           JOIN marketing.contacts c ON c.id = i.contact_id
          WHERE p.slug = $1 AND c.user_id = $2 AND i.identity_verified_at IS NOT NULL
          FOR UPDATE OF i`, [slug, user.id])).rows[0];
      if (!row) return { exists: false };
      // Solo las citas de ESTA consulta, de la cuenta con sesión (la consulta se busca por `c.user_id`): nunca las de otros.
      const appt = (await db.query(
        `SELECT starts_at, ends_at, manage_url FROM marketing.appointments
          WHERE inquiry_id = $1 AND status = 'confirmed' AND kind = 'property_viewing' ORDER BY starts_at DESC LIMIT 1`, [row.id])).rows[0];
      const callAppt = (await db.query(
        `SELECT starts_at, ends_at, manage_url FROM marketing.appointments
          WHERE inquiry_id = $1 AND status = 'confirmed' AND kind = 'phone_call' AND ends_at > $2 ORDER BY starts_at ASC LIMIT 1`, [row.id, now])).rows[0];
      const callRequested = (await db.query('SELECT 1 FROM marketing.call_requests WHERE inquiry_id = $1 LIMIT 1', [row.id])).rows.length > 0;
      // Tipo y nombre comercial vigentes: el formulario y los textos de la reserva se retoman con ellos. Una consulta
      // nacida de una llamada no tiene precualificación: la visita todavía no se ha pedido.
      const qual = (await db.query(
        `SELECT buyer_type, agency_name FROM marketing.buyer_qualifications WHERE inquiry_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`, [row.id])).rows[0];
      const key = serverKey(this.env);
      const published = row.property_status === 'published';
      const visitOffer = !!qual && !appt && key && isBookingEnabled(row, this.env) && published;
      const callOn = !!key && published && isCallEnabled(row, this.env);
      const callOffer = callOn && !callAppt;
      let booking = null;
      let call = null;
      if (visitOffer || callOffer) {
        let rotation = row.correlation_rotation;
        if (!row.booking_correlation_expires_at || new Date(row.booking_correlation_expires_at) <= now) {
          rotation = (await db.query('UPDATE marketing.property_inquiries SET correlation_rotation = correlation_rotation + 1 WHERE id = $1 RETURNING correlation_rotation', [row.id])).rows[0].correlation_rotation;
          const fresh = correlationToken(key, row.id, rotation);
          await db.query('UPDATE marketing.property_inquiries SET booking_correlation_hash = $2, booking_correlation_expires_at = $3 WHERE id = $1',
            [row.id, sha256(fresh), new Date(now.getTime() + ACCESS_TTL_MS)]);
        }
        const args = { token: correlationToken(key, row.id, rotation), name: row.full_name, email: row.email, lang: row.language };
        if (visitOffer) booking = { url: buildBookingUrl(row, args, this.env) };
        if (callOffer) call = { url: buildCallBookingUrl(row, args, this.env) };
      }
      return {
        exists: true,
        status: row.status,
        property: { slug: row.slug },
        contact: { fullName: row.full_name, phone: row.phone },
        buyerType: qual?.buyer_type || 'particular',
        agencyName: qual?.agency_name || null,
        visitRequested: !!qual,
        appointment: appt ? { startsAt: appt.starts_at, endsAt: appt.ends_at, manageUrl: appt.manage_url } : null,
        booking,
        callRequested,
        callAppointment: callAppt ? { startsAt: callAppt.starts_at, endsAt: callAppt.ends_at, manageUrl: callAppt.manage_url } : null,
        call,
      };
    });
  }

  // ── Webhook de Cal.com ─────────────────────────────────────────────────────
  /**
   * Procesa una entrega de Cal.com. Autenticada por la firma HMAC del cuerpo exacto;
   * idempotente (la misma entrega, repetida, no cambia nada); una entrega fallida se
   * revierte entera para que el reintento de Cal.com la procese de nuevo.
   */
  async handleCalWebhook(raw, signature) {
    if (!verifyCalSignature(raw, signature, this.env.CAL_WEBHOOK_SECRET)) throw new HttpError(401, 'invalid_signature', 'Firma no válida');
    let event;
    try { event = JSON.parse(raw.toString('utf8')); } catch { throw new HttpError(400, 'invalid_json', 'Cuerpo no válido'); }
    if (!event || typeof event !== 'object') throw new HttpError(400, 'invalid_json', 'Cuerpo no válido');
    const trigger = cleanText(String(event.triggerEvent || ''), 60);
    const payload = event.payload && typeof event.payload === 'object' ? event.payload : {};
    const uid = typeof payload.uid === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(payload.uid) ? payload.uid : null;

    return tx(this.pool, async (db) => {
      const ev = await db.query(
        `INSERT INTO marketing.webhook_events (event_key, trigger_event, booking_uid, outcome) VALUES ($1, $2, $3, 'ignored')
         ON CONFLICT (event_key) DO NOTHING RETURNING id`, [sha256(raw), trigger || 'UNKNOWN', uid]);
      if (!ev.rows.length) return { outcome: 'duplicate' };
      const finish = async (outcome) => {
        await db.query('UPDATE marketing.webhook_events SET outcome = $2 WHERE id = $1', [ev.rows[0].id, outcome]);
        return { outcome };
      };
      if (!HANDLED_TRIGGERS.has(trigger)) return finish('ignored');

      const start = new Date(payload.startTime);
      const end = new Date(payload.endTime);
      if (!uid || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
        throw new HttpError(400, 'invalid_booking', 'La reserva no es válida');
      }
      const eventAt = new Date(event.createdAt);
      const at = Number.isNaN(eventAt.getTime()) ? this.now() : eventAt;

      let appt = (await db.query(
        `SELECT * FROM marketing.appointments WHERE provider = 'cal.com' AND provider_booking_uid = $1 FOR UPDATE`, [uid])).rows[0];
      let inq;
      if (appt) {
        inq = (await db.query(
          `SELECT i.id, i.contact_id, i.property_id, i.status, p.booking_url, p.call_booking_url FROM marketing.property_inquiries i
             JOIN marketing.properties p ON p.id = i.property_id WHERE i.id = $1`, [appt.inquiry_id])).rows[0];
        inq.kind = appt.kind;
      } else {
        const { row, reason, tokenGiven } = await this.#resolveInquiry(db, payload);
        if (!row) {
          // Nunca se asocia «a ojo» (p. ej. por el correo). Si la reserva es de uno de nuestros
          // eventos y no se puede atar con certeza a una consulta verificada, va a revisión manual.
          if (tokenGiven || await this.#isOurEventType(db, payload)) {
            await db.query('UPDATE marketing.webhook_events SET review_reason = $2 WHERE id = $1', [ev.rows[0].id, reason]);
            await enqueue(db, { key: `property_inquiry:manual_review:${uid}`, type: 'property_inquiry', payload: { kind: 'manual_review', booking_uid: uid, reason } });
            return finish('manual_review');
          }
          return finish('unmatched');
        }
        inq = row;
      }

      if (appt?.last_event_at && at < appt.last_event_at) return finish('stale');
      if (appt?.status === 'rescheduled' && trigger === 'BOOKING_CANCELLED') return finish('stale');

      const status = trigger === 'BOOKING_CANCELLED' ? 'cancelled' : 'confirmed';
      const oldUid = typeof payload.rescheduleUid === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(payload.rescheduleUid) ? payload.rescheduleUid : null;
      if (status === 'confirmed' && oldUid && oldUid !== uid) {
        await db.query(
          `UPDATE marketing.appointments SET status = 'rescheduled', updated_at = now()
            WHERE provider = 'cal.com' AND provider_booking_uid = $1 AND inquiry_id = $2 AND kind = $3 AND status IN ('confirmed', 'conflict')`, [oldUid, inq.id, inq.kind]);
      }

      const isCall = inq.kind === 'phone_call';
      const manage = manageUrl(isCall ? callBaseUrl({ call_enabled: true, call_booking_url: inq.call_booking_url }) : bookingBaseUrl({ booking_url: inq.booking_url }, this.env), uid);
      const upsert = (st) => db.query(
        `INSERT INTO marketing.appointments (inquiry_id, contact_id, property_id, provider_booking_uid, starts_at, ends_at, status, manage_url, last_event_at, kind)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (provider, provider_booking_uid) DO UPDATE SET starts_at = EXCLUDED.starts_at, ends_at = EXCLUDED.ends_at,
           status = EXCLUDED.status, manage_url = COALESCE(EXCLUDED.manage_url, marketing.appointments.manage_url),
           last_event_at = EXCLUDED.last_event_at, updated_at = now()
         RETURNING id, status`,
        [inq.id, inq.contact_id, inq.property_id, uid, start, end, st, manage, at, inq.kind]);

      let saved;
      let conflict = false;
      await db.query('SAVEPOINT marketing_slot');
      try {
        saved = (await upsert(status)).rows[0];
        await db.query('RELEASE SAVEPOINT marketing_slot');
      } catch (e) {
        await db.query('ROLLBACK TO SAVEPOINT marketing_slot');
        if (e.code !== '23505') throw e;
        // Hora ya ocupada por otra cita confirmada del mismo tipo y del mismo inmueble: no se confirma una segunda.
        conflict = true;
        saved = (await upsert('conflict')).rows[0];
      }

      // El estado comercial del interesado solo lo mueven las visitas: una llamada confirmada o cancelada no lo cambia.
      if (!isCall) await this.#syncInquiryStatus(db, inq);

      const warnOutside = !isCall && status === 'confirmed' && !isWithinVisitHours(start, end);
      const prefix = isCall ? 'call' : 'appointment';
      const kind = conflict ? `${prefix}_conflict` : status === 'cancelled' ? `${prefix}_cancelled`
        : trigger === 'BOOKING_RESCHEDULED' || oldUid ? `${prefix}_rescheduled` : `${prefix}_confirmed`;
      await enqueue(db, {
        key: `property_inquiry:${kind}:${saved.id}:${start.getTime()}`, type: 'property_inquiry',
        payload: { kind, inquiry_id: inq.id, appointment_id: saved.id, outside_hours: warnOutside },
      });
      if (status === 'confirmed' && !conflict && isCall) {
        // Cal.com ya envía su propia confirmación al comprador: Ledens solo añade un recordatorio poco antes de la
        // llamada (sin él si falta menos de ese margen).
        const remindAt = new Date(start.getTime() - CALL_REMINDER_LEAD_MS);
        if (remindAt > this.now()) {
          await enqueue(db, {
            key: `call_reminder:${saved.id}:${start.getTime()}`, type: 'call_reminder',
            payload: { appointment_id: saved.id, starts_at: start.toISOString() }, at: remindAt.toISOString(),
          });
        }
      } else if (status === 'confirmed' && !conflict) {
        const remindAt = new Date(start.getTime() - REMINDER_LEAD_MS);
        // Sin recordatorio si la visita es dentro de menos de 24 h (ya se acaba de confirmar).
        if (remindAt > this.now()) {
          await enqueue(db, {
            key: `visit_reminder:${saved.id}:${start.getTime()}`, type: 'visit_reminder',
            payload: { appointment_id: saved.id, starts_at: start.toISOString() }, at: remindAt.toISOString(),
          });
        }
      }
      return finish(conflict ? 'conflict' : 'applied');
    });
  }

  /**
   * Asocia una reserva nueva con una consulta, solo con garantías:
   *   · reprogramación de una reserva ya atada a una consulta (id de la reserva anterior en Cal.com), o
   *   · código de correlación válido (no caducado) que Ledens puso en el enlace de reserva;
   * y, en ambos casos: consulta con el correo verificado, tipo de evento del mismo inmueble y
   * correo de algún asistente igual al del contacto verificado. Cualquier otra cosa → revisión manual.
   * El código de correlación solo sirve aquí: no consulta ni gestiona citas.
   */
  async #resolveInquiry(db, payload) {
    const t = payload?.metadata?.[INQUIRY_METADATA_KEY];
    const tokenGiven = typeof t === 'string' && t.length > 0;
    const base = `SELECT i.id, i.contact_id, i.property_id, i.status, i.identity_verified_at, c.email AS contact_email,
                         p.booking_url, p.cal_event_id, p.call_enabled, p.call_booking_url, p.call_event_id
                    FROM marketing.property_inquiries i
                    JOIN marketing.properties p ON p.id = i.property_id
                    JOIN marketing.contacts c ON c.id = i.contact_id`;
    const oldUid = typeof payload?.rescheduleUid === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(payload.rescheduleUid) ? payload.rescheduleUid : null;
    let row = null;
    let oldKind = null;
    if (oldUid) {
      row = (await db.query(
        `${base} JOIN marketing.appointments a ON a.inquiry_id = i.id WHERE a.provider = 'cal.com' AND a.provider_booking_uid = $1`, [oldUid])).rows[0] || null;
      if (row) oldKind = (await db.query(`SELECT kind FROM marketing.appointments WHERE provider = 'cal.com' AND provider_booking_uid = $1`, [oldUid])).rows[0]?.kind || null;
    }
    if (!row && isToken(t)) {
      row = (await db.query(`${base} WHERE i.booking_correlation_hash = $1 AND i.booking_correlation_expires_at > $2`, [sha256(t), this.now()])).rows[0] || null;
    }
    // Una reserva que ya enlazaba con una de nuestras reservas (reprogramación) también es «nuestra».
    const fail = (reason) => ({ row: null, reason, tokenGiven: tokenGiven || !!row });
    if (!row) return fail(tokenGiven ? 'token_invalid' : 'no_token');
    if (!row.identity_verified_at) return fail('not_verified');
    // Qué se ha reservado lo dice el TIPO DE EVENTO de Cal.com (su identificador y su «slug»), nunca el código de
    // correlación: una llamada y una visita se distinguen por el evento y deben ser de ESTE inmueble.
    const given = payloadEventId(payload) || payloadEventSlug(payload);
    let kind = appointmentKindOf(row, payload, this.env);
    if (!kind) {
      // Sin identificador ni «slug» en la reserva solo se admite el comportamiento anterior (visita) si el inmueble no
      // tiene evento de llamada: con dos eventos, una reserva sin tipo no se puede atar con certeza.
      if (!given && !row.call_booking_url && !row.call_event_id) kind = 'property_viewing';
      else return fail(given ? 'property_mismatch' : 'event_unknown');
    }
    if (oldKind && oldKind !== kind) return fail('property_mismatch');
    // Una visita solo se admite de quien la pidió (tiene precualificación): quien solo pidió una llamada no reserva visita por esta vía.
    if (kind === 'property_viewing' && !(await db.query('SELECT 1 FROM marketing.buyer_qualifications WHERE inquiry_id = $1 LIMIT 1', [row.id])).rows.length) return fail('visit_not_requested');
    const emails = Array.isArray(payload.attendees) ? payload.attendees.map((x) => (typeof x?.email === 'string' ? x.email.trim().toLowerCase() : '')) : [];
    if (!emails.includes(String(row.contact_email).toLowerCase())) return fail('attendee_mismatch');
    return { row: { ...row, kind }, reason: null, tokenGiven };
  }

  /** ¿La reserva es de un tipo de evento de Cal.com que pertenece a alguno de nuestros inmuebles (visita o llamada)? */
  async #isOurEventType(db, payload) {
    const slug = payloadEventSlug(payload);
    const id = payloadEventId(payload);
    if (!slug && !id) return false;
    const { rows } = await db.query('SELECT booking_url, cal_event_id, call_booking_url, call_event_id FROM marketing.properties');
    return rows.some((r) => (slug && (eventTypeSlug(bookingBaseUrl({ booking_url: r.booking_url }, this.env)) === slug
        || eventTypeSlug(r.call_booking_url) === slug))
      || (id && (r.cal_event_id === id || r.call_event_id === id)));
  }

  /** Estado comercial: con visita confirmada → «Visita confirmada»; sin ninguna → vuelve a «Pendiente de visita». */
  async #syncInquiryStatus(db, inq) {
    const confirmed = (await db.query(`SELECT 1 FROM marketing.appointments WHERE inquiry_id = $1 AND status = 'confirmed' AND kind = 'property_viewing' LIMIT 1`, [inq.id])).rows.length > 0;
    const [to, fromStates] = confirmed ? ['visita_confirmada', ['nuevo_interesado', 'pendiente_de_visita']] : ['pendiente_de_visita', ['visita_confirmada']];
    // El estado anterior se lee con la fila bloqueada: el histórico dice lo que de verdad había.
    const moved = await db.query(
      `WITH old AS (SELECT id, status FROM marketing.property_inquiries WHERE id = $1 FOR UPDATE)
       UPDATE marketing.property_inquiries i SET status = $2, updated_at = now()
         FROM old WHERE i.id = old.id AND old.status = ANY($3::text[]) RETURNING old.status AS from_status`, [inq.id, to, fromStates]);
    if (moved.rows.length) await admin.recordEvent(db, { inquiryId: inq.id, from: moved.rows[0].from_status, to, source: 'cal' });
  }

  // ── Administración (solo admin; datos personales y económicos) ───────────────
  // La lógica y sus consultas viven en ./admin.js; aquí solo se enlazan con el pool y el reloj.
  adminList(query) { return admin.list(this.pool, query || {}, this.now()); }
  adminSummary(query) { return admin.summary(this.pool, query || {}, this.now()); }
  adminOptions() { return admin.options(this.pool); }
  adminDetail(id) { return admin.detail(this.pool, id, this.now()); }
  adminVisits(query) { return admin.visits(this.pool, query || {}, this.now()); }
  adminStats(query) { return admin.stats(this.pool, query || {}, this.now()); }
  adminSetStatus(actor, id, body) { return admin.update((fn) => tx(this.pool, fn), actor, id, body || {}); }
  adminSetOrigin(actor, id, body) { return admin.setOrigin((fn) => tx(this.pool, fn), actor, id, body && typeof body === 'object' ? body : {}); }
  adminSetAppointment(actor, id, body) { return admin.setAppointment((fn) => tx(this.pool, fn), actor, id, body && typeof body === 'object' ? body : {}, this.now()); }
  adminInviteVisit(actor, id) {
    return admin.inviteToVisit((fn) => tx(this.pool, fn), actor, id, { now: this.now(), enqueue, bookingOn: (row) => isBookingEnabled(row, this.env) });
  }
  adminWithdrawConsent(actor, id, purpose, via) { return admin.withdrawConsent((fn) => tx(this.pool, fn), actor, id, purpose, via); }
}
