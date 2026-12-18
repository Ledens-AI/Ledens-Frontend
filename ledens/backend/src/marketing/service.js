import { audit } from '../db/audit.js';
import {
  INQUIRY_METADATA_KEY, buildAnonymousBookingUrl, buildBookingUrl, isBookingEnabled, isToken, manageUrl,
  bookingBaseUrl, newToken, sha256, verifyCalSignature,
} from './cal.js';
import { isWithinVisitHours } from './schedule.js';
import { INQUIRY_STATUSES, cleanText, validateInquiry } from './validation.js';

// Casos de uso de la comercialización de inmuebles (ver ledens/backend/INMUEBLES.md).
// Todas las consultas SQL van parametrizadas. Nada de lo que se guarda (datos de
// contacto, respuestas económicas) se escribe en logs: los errores solo registran el
// código del fallo.

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const MAX_SUBMISSIONS_PER_HOUR = 5;
const REMINDER_LEAD_MS = 24 * 3600_000;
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
    return { slug: p.slug, status: p.status, acceptsInquiries: p.status === 'published', bookingEnabled: p.status === 'published' && isBookingEnabled(p, this.env) };
  }

  /**
   * Registra (o actualiza) al interesado, su precualificación y sus consentimientos, y
   * devuelve el código con el que consultará su visita y el enlace de reserva real.
   * Reenviar el formulario con el mismo correo NO duplica nada: reutiliza el contacto y
   * la consulta del inmueble y añade una precualificación nueva.
   */
  async createInquiry(slug, body) {
    const data = validateInquiry(body, this.now());
    const token = newToken();
    const out = await tx(this.pool, async (db) => {
      const prop = await findBySlug(db, slug);
      if (!prop) throw new HttpError(404, 'property_not_found', 'Inmueble no encontrado');
      if (prop.status !== 'published') throw new HttpError(409, 'property_unavailable', 'Este inmueble ya no admite nuevas consultas');
      const bookingOn = isBookingEnabled(prop, this.env);

      const contact = (await db.query(
        `INSERT INTO marketing.contacts (full_name, email, phone, language) VALUES ($1, $2, $3, $4)
         ON CONFLICT ((lower(email))) DO UPDATE SET full_name = EXCLUDED.full_name, phone = EXCLUDED.phone,
           language = EXCLUDED.language, updated_at = now()
         RETURNING id`,
        [data.fullName, data.email, data.phone, data.lang],
      )).rows[0];

      const a = data.attribution;
      // Primera captación: si la consulta ya traía atribución no se sobrescribe.
      const keep = `(property_inquiries.utm_source IS NOT NULL OR property_inquiries.entry_url IS NOT NULL OR property_inquiries.referrer IS NOT NULL)`;
      const inquiry = (await db.query(
        `INSERT INTO marketing.property_inquiries
           (property_id, contact_id, status, access_token_hash, utm_source, utm_medium, utm_campaign, utm_content, entry_url, referrer, captured_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (property_id, contact_id) DO UPDATE SET
           access_token_hash = EXCLUDED.access_token_hash, updated_at = now(),
           status = CASE WHEN property_inquiries.status = 'nuevo_interesado' AND $12::boolean THEN 'pendiente_de_visita' ELSE property_inquiries.status END,
           utm_source   = CASE WHEN ${keep} THEN property_inquiries.utm_source   ELSE EXCLUDED.utm_source   END,
           utm_medium   = CASE WHEN ${keep} THEN property_inquiries.utm_medium   ELSE EXCLUDED.utm_medium   END,
           utm_campaign = CASE WHEN ${keep} THEN property_inquiries.utm_campaign ELSE EXCLUDED.utm_campaign END,
           utm_content  = CASE WHEN ${keep} THEN property_inquiries.utm_content  ELSE EXCLUDED.utm_content  END,
           entry_url    = CASE WHEN ${keep} THEN property_inquiries.entry_url    ELSE EXCLUDED.entry_url    END,
           referrer     = CASE WHEN ${keep} THEN property_inquiries.referrer     ELSE EXCLUDED.referrer     END,
           captured_at  = CASE WHEN ${keep} THEN property_inquiries.captured_at  ELSE EXCLUDED.captured_at  END
         RETURNING id, status`,
        [prop.id, contact.id, bookingOn ? 'pendiente_de_visita' : 'nuevo_interesado', sha256(token),
          a.utm_source, a.utm_medium, a.utm_campaign, a.utm_content, a.entry_url, a.referrer, a.captured_at, bookingOn],
      )).rows[0];

      const { rows: [recent] } = await db.query(
        `SELECT count(*)::int AS n FROM marketing.buyer_qualifications WHERE inquiry_id = $1 AND created_at > now() - interval '1 hour'`, [inquiry.id]);
      if (recent.n >= MAX_SUBMISSIONS_PER_HOUR) throw new HttpError(429, 'too_many_submissions', 'Has enviado el formulario varias veces seguidas. Inténtalo de nuevo más tarde.');

      const q = data.qualification;
      const qual = (await db.query(
        `INSERT INTO marketing.buyer_qualifications (inquiry_id, purchase_mode, savings_range, mortgage_status, purchase_timeframe)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [inquiry.id, q.purchaseMode, q.savingsRange, q.mortgageStatus, q.purchaseTimeframe],
      )).rows[0];

      // Un registro por finalidad. Marcada: 'granted'. Sin marcar: 'not_granted' solo la
      // primera vez (así no se revoca por error un consentimiento previo al reenviar).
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

      await enqueue(db, { key: `property_inquiry:inquiry:${qual.id}`, type: 'property_inquiry', payload: { kind: 'inquiry', inquiry_id: inquiry.id, qualification_id: qual.id } });

      const url = bookingOn ? buildBookingUrl(prop, { token, name: data.fullName, email: data.email, lang: data.lang }, this.env) : null;
      return { status: inquiry.status, booking: url ? { url } : null };
    });
    return { token, ...out };
  }

  /**
   * Estado de una consulta a partir de su código (el que guarda el navegador de quien envió
   * el formulario). Solo devuelve estado y datos de la cita; ningún dato personal.
   */
  async inquiryState(token) {
    if (!isToken(token)) throw new HttpError(404, 'inquiry_not_found', 'Consulta no encontrada');
    const row = (await this.pool.query(
      `SELECT i.id, i.status, p.slug, p.title, p.status AS property_status, p.booking_url, p.booking_enabled
         FROM marketing.property_inquiries i JOIN marketing.properties p ON p.id = i.property_id
        WHERE i.access_token_hash = $1`, [sha256(token)])).rows[0];
    if (!row) throw new HttpError(404, 'inquiry_not_found', 'Consulta no encontrada');
    const appt = (await this.pool.query(
      `SELECT starts_at, ends_at, manage_url FROM marketing.appointments
        WHERE inquiry_id = $1 AND status = 'confirmed' ORDER BY starts_at DESC LIMIT 1`, [row.id])).rows[0];
    // Ya no se ofrece reservar si el inmueble dejó de estar publicado o se apagó la reserva online.
    const bookingOn = row.property_status === 'published' && isBookingEnabled(row, this.env);
    return {
      status: row.status,
      property: { slug: row.slug },
      appointment: appt ? { startsAt: appt.starts_at, endsAt: appt.ends_at, manageUrl: appt.manage_url } : null,
      booking: bookingOn && !appt ? { url: buildAnonymousBookingUrl(row, { token }, this.env) } : null,
    };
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
          `SELECT i.id, i.contact_id, i.property_id, i.status, p.booking_url FROM marketing.property_inquiries i
             JOIN marketing.properties p ON p.id = i.property_id WHERE i.id = $1`, [appt.inquiry_id])).rows[0];
      } else {
        const { row, tokenGiven } = await this.#resolveInquiry(db, payload);
        if (!row) {
          // Una reserva ajena a este flujo (otros tipos de evento de la misma cuenta) se ignora;
          // la que trae nuestro código pero no se reconoce, se avisa al equipo.
          if (tokenGiven) await enqueue(db, { key: `property_inquiry:unmatched:${uid}`, type: 'property_inquiry', payload: { kind: 'unmatched', booking_uid: uid } });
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
            WHERE provider = 'cal.com' AND provider_booking_uid = $1 AND inquiry_id = $2 AND status IN ('confirmed', 'conflict')`, [oldUid, inq.id]);
      }

      const manage = manageUrl(bookingBaseUrl({ booking_url: inq.booking_url }, this.env), uid);
      const upsert = (st) => db.query(
        `INSERT INTO marketing.appointments (inquiry_id, contact_id, property_id, provider_booking_uid, starts_at, ends_at, status, manage_url, last_event_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (provider, provider_booking_uid) DO UPDATE SET starts_at = EXCLUDED.starts_at, ends_at = EXCLUDED.ends_at,
           status = EXCLUDED.status, manage_url = COALESCE(EXCLUDED.manage_url, marketing.appointments.manage_url),
           last_event_at = EXCLUDED.last_event_at, updated_at = now()
         RETURNING id, status`,
        [inq.id, inq.contact_id, inq.property_id, uid, start, end, st, manage, at]);

      let saved;
      let conflict = false;
      await db.query('SAVEPOINT marketing_slot');
      try {
        saved = (await upsert(status)).rows[0];
        await db.query('RELEASE SAVEPOINT marketing_slot');
      } catch (e) {
        await db.query('ROLLBACK TO SAVEPOINT marketing_slot');
        if (e.code !== '23505') throw e;
        // Hora ya ocupada por otra visita confirmada del mismo inmueble: no se confirma una segunda.
        conflict = true;
        saved = (await upsert('conflict')).rows[0];
      }

      await this.#syncInquiryStatus(db, inq);

      const warnOutside = status === 'confirmed' && !isWithinVisitHours(start, end);
      const kind = conflict ? 'appointment_conflict' : status === 'cancelled' ? 'appointment_cancelled'
        : trigger === 'BOOKING_RESCHEDULED' || oldUid ? 'appointment_rescheduled' : 'appointment_confirmed';
      await enqueue(db, {
        key: `property_inquiry:${kind}:${saved.id}:${start.getTime()}`, type: 'property_inquiry',
        payload: { kind, inquiry_id: inq.id, appointment_id: saved.id, outside_hours: warnOutside },
      });
      if (status === 'confirmed' && !conflict) {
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

  async #resolveInquiry(db, payload) {
    const t = payload?.metadata?.[INQUIRY_METADATA_KEY];
    const base = `SELECT i.id, i.contact_id, i.property_id, i.status, p.booking_url
                    FROM marketing.property_inquiries i JOIN marketing.properties p ON p.id = i.property_id`;
    const tokenGiven = typeof t === 'string' && t.length > 0;
    if (isToken(t)) {
      const row = (await db.query(`${base} WHERE i.access_token_hash = $1`, [sha256(t)])).rows[0];
      if (row) return { row, tokenGiven };
    }
    // Sin código (o ya rotado por un reenvío del formulario): el correo del asistente.
    const email = payload?.attendees?.[0]?.email;
    if (typeof email === 'string' && email.length <= 254) {
      const row = (await db.query(
        `${base} JOIN marketing.contacts c ON c.id = i.contact_id WHERE lower(c.email) = lower($1) ORDER BY i.updated_at DESC LIMIT 1`, [email.trim()])).rows[0];
      if (row) return { row, tokenGiven };
    }
    return { row: null, tokenGiven };
  }

  /** Estado comercial: con visita confirmada → «Visita confirmada»; sin ninguna → vuelve a «Pendiente de visita». */
  async #syncInquiryStatus(db, inq) {
    const confirmed = (await db.query(`SELECT 1 FROM marketing.appointments WHERE inquiry_id = $1 AND status = 'confirmed' LIMIT 1`, [inq.id])).rows.length > 0;
    if (confirmed) {
      await db.query(`UPDATE marketing.property_inquiries SET status = 'visita_confirmada', updated_at = now()
                       WHERE id = $1 AND status IN ('nuevo_interesado', 'pendiente_de_visita')`, [inq.id]);
    } else {
      await db.query(`UPDATE marketing.property_inquiries SET status = 'pendiente_de_visita', updated_at = now()
                       WHERE id = $1 AND status = 'visita_confirmada'`, [inq.id]);
    }
  }

  // ── Administración (solo admin; datos personales y económicos) ───────────────
  async adminList({ slug = null, status = null } = {}) {
    if (status && !INQUIRY_STATUSES.includes(status)) throw new HttpError(400, 'status_invalid', 'Estado no válido');
    const { rows } = await this.pool.query(
      `SELECT i.id, p.slug, i.status, i.created_at, i.updated_at, i.internal_note,
              c.full_name, c.email, c.phone, c.language,
              i.utm_source, i.utm_medium, i.utm_campaign, i.utm_content, i.entry_url, i.referrer, i.captured_at,
              q.purchase_mode, q.savings_range, q.mortgage_status, q.purchase_timeframe,
              a.starts_at AS visit_starts_at, a.ends_at AS visit_ends_at, a.manage_url AS visit_manage_url,
              (SELECT jsonb_object_agg(x.purpose, x.status) FROM (
                 SELECT DISTINCT ON (purpose) purpose, status FROM marketing.consents WHERE contact_id = c.id ORDER BY purpose, recorded_at DESC) x) AS consents
         FROM marketing.property_inquiries i
         JOIN marketing.properties p ON p.id = i.property_id
         JOIN marketing.contacts c ON c.id = i.contact_id
         LEFT JOIN LATERAL (SELECT * FROM marketing.buyer_qualifications WHERE inquiry_id = i.id ORDER BY created_at DESC LIMIT 1) q ON true
         LEFT JOIN LATERAL (SELECT * FROM marketing.appointments WHERE inquiry_id = i.id AND status = 'confirmed' ORDER BY starts_at DESC LIMIT 1) a ON true
        WHERE ($1::text IS NULL OR p.slug = $1) AND ($2::text IS NULL OR i.status = $2)
        ORDER BY i.created_at DESC LIMIT 200`, [slug, status]);
    return rows;
  }

  async adminSetStatus(actor, id, { status, note }) {
    if (!INQUIRY_STATUSES.includes(status)) throw new HttpError(400, 'status_invalid', 'Estado no válido');
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(404, 'inquiry_not_found', 'Consulta no encontrada');
    const cleanNote = note === undefined ? undefined : cleanText(note, 2000) || null;
    return tx(this.pool, async (db) => {
      const before = (await db.query('SELECT status FROM marketing.property_inquiries WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!before) throw new HttpError(404, 'inquiry_not_found', 'Consulta no encontrada');
      const { rows: [row] } = await db.query(
        `UPDATE marketing.property_inquiries SET status = $2, internal_note = CASE WHEN $4::boolean THEN $3 ELSE internal_note END, updated_at = now()
          WHERE id = $1 RETURNING id, status, internal_note`, [id, status, cleanNote ?? null, cleanNote !== undefined]);
      await audit({ actor, action: 'Estado de interesado modificado', target: { label: `Consulta ${id}` }, detail: `${before.status} → ${status}` }, db);
      return row;
    });
  }
}
