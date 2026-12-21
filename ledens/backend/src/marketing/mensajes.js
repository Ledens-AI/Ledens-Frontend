// Correos de la comercialización de inmuebles, para la cola de avisos
// (src/notifications/service.js). En la cola solo se guardan ids: el mensaje se
// compone al reclamarlo, leyendo la base, y no incluye datos económicos.
import { VISIT_TZ } from './schedule.js';
import { originText } from './atribucion.js';
import { siteUrlFrom } from './common.js';
import { OTP_TTL_MS, newOtp, open, otpHash, serverKey } from './verificacion.js';

const esc = (v) => String(v ?? '—').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => (typeof u === 'string' && /^https:\/\/[^\s"'<>]+$/.test(u) ? u : null);
const oneLine = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').slice(0, 200);

const dateFmt = (lang) => new Intl.DateTimeFormat(lang === 'en' ? 'en-GB' : 'es-ES', {
  timeZone: VISIT_TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const when = (date, lang) => `${dateFmt(lang).format(new Date(date))} (${lang === 'en' ? 'Madrid time' : 'hora de Madrid'})`;

const MODES = { contado: 'Contado', hipoteca: 'Hipoteca', condicionada_venta: 'Condicionada a vender otra vivienda', valorando: 'Valorando opciones' };
const TIMEFRAMES = { lt_30d: 'Menos de 30 días', '1_3m': '1–3 meses', '3_6m': '3–6 meses', gt_6m: 'Más de 6 meses', explorando: 'Explorando el mercado' };
const KINDS = {
  inquiry: 'Nuevo interesado', appointment_confirmed: 'Visita confirmada', appointment_rescheduled: 'Visita modificada',
  appointment_cancelled: 'Visita cancelada', appointment_conflict: 'Reserva en conflicto: hora ya ocupada',
  call_request: 'Solicitud de llamada', call_confirmed: 'Llamada confirmada', call_rescheduled: 'Llamada modificada',
  call_cancelled: 'Llamada cancelada', call_conflict: 'Llamada en conflicto: hora ya ocupada',
};
const CALL_KINDS = new Set(['call_request', 'call_confirmed', 'call_rescheduled', 'call_cancelled', 'call_conflict']);

const REVIEW_REASONS = {
  no_token: 'no trae el código de correlación de Ledens (¿se reservó fuera de la página del inmueble?)',
  token_invalid: 'el código de correlación no existe o ha caducado',
  not_verified: 'la consulta asociada no tiene el correo verificado',
  property_mismatch: 'el tipo de evento no corresponde al inmueble de la consulta',
  attendee_mismatch: 'el correo del asistente no coincide con el del contacto verificado',
  visit_not_requested: 'el interesado solo había pedido una llamada y no había pedido la visita en Ledens',
  event_unknown: 'la reserva no indica a qué evento (visita o llamada) corresponde',
};

const WHATSAPP = 'https://wa.me/34655638219';

/** Recordatorio de visita al comprador, 24 h antes. Null si la visita ya no está vigente. */
export async function visitReminderMessage(pool, alert) {
  const id = alert.payload?.appointment_id;
  if (typeof id !== 'string') return null;
  const row = (await pool.query(
    `SELECT a.starts_at, a.status, a.manage_url, c.full_name, c.email, c.language, p.title
       FROM marketing.appointments a
       JOIN marketing.contacts c ON c.id = a.contact_id
       JOIN marketing.properties p ON p.id = a.property_id
      WHERE a.id = $1`, [id])).rows[0];
  // Cancelada, cambiada de hora (la fila avisada ya no coincide) o ya pasada: no se envía.
  if (!row || row.status !== 'confirmed' || new Date(row.starts_at).toISOString() !== alert.payload.starts_at || new Date(row.starts_at) < new Date()) return null;
  const en = row.language === 'en';
  const manage = safeUrl(row.manage_url);
  const first = esc(row.full_name.split(' ')[0]);
  const subject = en ? `Reminder: your visit to ${oneLine(row.title)}` : `Recordatorio: tu visita a ${oneLine(row.title)}`;
  const html = en
    ? `<p>Hello ${first},</p><p>This is a reminder of your viewing at <strong>${esc(row.title)}</strong>:</p>
       <p><strong>${esc(when(row.starts_at, 'en'))}</strong></p>
       ${manage ? `<p>Need to change or cancel it? <a href="${manage}">Manage your visit</a>.</p>` : ''}
       <p>Questions? Write to us on <a href="${WHATSAPP}">WhatsApp</a>.</p>
       <p style="color:#6b6b68;font-size:13px">A viewing is not a reservation of the property and creates no contractual commitment.</p><p>Ledens</p>`
    : `<p>Hola ${first}:</p><p>Te recordamos tu visita a <strong>${esc(row.title)}</strong>:</p>
       <p><strong>${esc(when(row.starts_at, 'es'))}</strong></p>
       ${manage ? `<p>¿Necesitas cambiarla o cancelarla? <a href="${manage}">Gestiona tu visita</a>.</p>` : ''}
       <p>¿Alguna duda? Escríbenos por <a href="${WHATSAPP}">WhatsApp</a>.</p>
       <p style="color:#6b6b68;font-size:13px">La visita no es una reserva del inmueble ni supone ningún compromiso contractual.</p><p>Ledens</p>`;
  return { to: row.email, subject, html };
}

/**
 * Correo con el código de verificación (a quien rellenó el formulario). En la cola solo viajan
 * el id de la verificación y el número de envío: el código se genera AQUÍ, al reclamar el
 * mensaje, y en la base solo queda su HMAC. Si la verificación ya no está vigente (consumida,
 * caducada, invalidada o sustituida por un reenvío posterior) no se envía nada (null).
 * Entrega al menos una vez: si el correo se reintenta, el último código enviado es el válido.
 */
export async function emailVerificationMessage(pool, alert, { now = () => new Date(), env = process.env } = {}) {
  const id = alert.payload?.verification_id;
  const n = alert.payload?.sent_count;
  const key = serverKey(env);
  if (typeof id !== 'string' || !Number.isInteger(n) || !key) return null;
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const v = (await c.query('SELECT * FROM marketing.email_verifications WHERE id = $1 FOR UPDATE', [id])).rows[0];
    const t = now();
    if (!v || v.consumed_at || v.invalidated_at || !v.pending_payload || new Date(v.expires_at) <= t || v.sent_count !== n) {
      await c.query('COMMIT');
      return null;
    }
    let data;
    try { data = open(key, id, v.pending_payload); } catch { await c.query('COMMIT'); return null; }
    const code = newOtp();
    await c.query('UPDATE marketing.email_verifications SET otp_hash = $2, otp_expires_at = $3, attempts = 0 WHERE id = $1',
      [id, otpHash(key, id, code), new Date(t.getTime() + OTP_TTL_MS)]);
    await c.query('COMMIT');
    const en = data.lang === 'en';
    const minutes = OTP_TTL_MS / 60_000;
    const first = esc(String(data.fullName || '').split(' ')[0]);
    const big = `<p style="font-size:32px;letter-spacing:8px;font-weight:700;font-family:ui-monospace,Menlo,Consolas,monospace;margin:16px 0">${esc(code)}</p>`;
    return {
      to: data.email,
      subject: en ? 'Your Ledens verification code' : 'Tu código de verificación de Ledens',
      html: en
        ? `<p>Hello ${first},</p><p>Use this code to confirm your email and continue booking your viewing:</p>${big}
           <p>It is valid for ${minutes} minutes and can only be used once. Never share it with anyone.</p>
           <p style="color:#6b6b68;font-size:13px">If you did not ask for it, you can ignore this email: nothing has been saved or booked.</p><p>Ledens</p>`
        : `<p>Hola ${first}:</p><p>Usa este código para confirmar tu correo y continuar con la reserva de tu visita:</p>${big}
           <p>Es válido durante ${minutes} minutos y solo puede usarse una vez. No lo compartas con nadie.</p>
           <p style="color:#6b6b68;font-size:13px">Si no lo has pedido, ignora este correo: no se ha guardado ni reservado nada.</p><p>Ledens</p>`,
    };
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

const row = (k, v) => `<tr><th align="left" style="padding:2px 12px 2px 0">${esc(k)}</th><td>${esc(v)}</td></tr>`;

/** Aviso interno a Ledens (destinatarios fijos). Sin ahorros ni estado de la hipoteca: esos solo están en la base. */
export async function staffMessage(pool, alert) {
  const p = alert.payload || {};
  const kind = KINDS[p.kind] ? p.kind : p.kind === 'manual_review' || p.kind === 'unmatched' ? 'manual_review' : null;
  if (!kind) return null;
  if (kind === 'manual_review') {
    const why = REVIEW_REASONS[p.reason] || 'no se pudo asociar con certeza a una consulta verificada';
    return {
      subject: '[Ledens] Reserva de Cal.com pendiente de revisión manual',
      html: `<h2>Reserva de Cal.com pendiente de revisión manual</h2><p>Cal.com notificó la reserva ${esc(p.booking_uid)}, pero ${esc(why)}.
        No se ha guardado ninguna cita ni se ha asociado a ningún comprador. Revísala en Cal.com y atiende al interesado manualmente si corresponde.</p>`,
    };
  }
  const r = (await pool.query(
    `SELECT i.id, i.status, i.utm_source, i.utm_medium, i.utm_campaign, i.utm_content, i.utm_term, i.entry_url, i.referrer, i.origin_override, p.slug, p.title,
            c.full_name, c.email, c.phone, c.language,
            q.buyer_type, q.agency_name, q.purchase_mode, q.purchase_timeframe,
            cr.preferred_language AS call_language, cr.reason AS call_reason,
            a.starts_at, a.status AS appt_status
       FROM marketing.property_inquiries i
       JOIN marketing.properties p ON p.id = i.property_id
       JOIN marketing.contacts c ON c.id = i.contact_id
       LEFT JOIN LATERAL (SELECT * FROM marketing.buyer_qualifications WHERE inquiry_id = i.id ORDER BY created_at DESC LIMIT 1) q ON true
       LEFT JOIN marketing.call_requests cr ON cr.id = $3
       LEFT JOIN marketing.appointments a ON a.id = $2
      WHERE i.id = $1`, [p.inquiry_id, p.appointment_id || null, p.call_request_id || null])).rows[0];
  if (!r) return null;
  const isCall = CALL_KINDS.has(kind);
  const rows = [
    row('Inmueble', r.title), row('Nombre', r.full_name), row('Teléfono', r.phone), row('Correo', r.email),
    row(isCall ? 'Idioma preferido' : 'Idioma', (isCall && r.call_language ? r.call_language : r.language) === 'en' ? 'Inglés' : 'Español'),
    // Una llamada no lleva precualificación; una inmobiliaria no responde la parte de compra. Lo que quieran contarnos
    // (el motivo de la llamada, el mensaje de la inmobiliaria) solo está en el panel (texto libre).
    ...(isCall ? (r.call_reason ? [row('Motivo', 'Indicado en la solicitud (ver el panel)')] : [])
      : r.buyer_type === 'inmobiliaria'
        ? [row('Tipo de interesado', 'Inmobiliaria'), row('Inmobiliaria', r.agency_name)]
        : [row('Tipo de interesado', 'Particular'), row('Modalidad de compra', MODES[r.purchase_mode]), row('Plazo previsto', TIMEFRAMES[r.purchase_timeframe])]),
    row('Origen', originText(r)),
    row('Estado comercial', r.status),
  ];
  if (kind !== 'inquiry' && kind !== 'call_request' && r.starts_at) rows.splice(5, 0, row(isCall ? 'Llamada' : 'Visita', when(r.starts_at, 'es')));
  const warn = p.outside_hours && !isCall ? '<p><strong>⚠ La hora queda fuera del horario de visitas previsto (L–V 17:00–19:00, sáb 10:00–14:00): revisa la configuración de Cal.com.</strong></p>' : '';
  const hint = kind === 'call_conflict'
    ? '<p><strong>Cal.com ha confirmado esta llamada en una hora que ya tenía otra llamada confirmada. Contacta con uno de los dos compradores.</strong></p>'
    : kind === 'call_request' ? '<p>Ha pedido una llamada: en cuanto elija hora en Cal.com recibirás otro aviso con la llamada confirmada.</p>'
    : kind === 'appointment_conflict' ? '<p><strong>Cal.com ha confirmado esta reserva en una hora que ya tenía otra visita confirmada. Contacta con uno de los dos compradores.</strong></p>' : '';
  return {
    subject: `[Ledens] ${KINDS[kind]} · ${oneLine(r.slug)}`,
    html: `<h2>${esc(KINDS[kind])}</h2>${hint}${warn}<table>${rows.join('')}</table>
      <p style="color:#6b6b68;font-size:13px">Consulta ${esc(r.id)}. Los datos completos (incluida la precualificación) están en el panel de administración. No reenvíes este correo.</p>`,
  };
}

/** Recordatorio de la llamada al comprador, poco antes. Null si la llamada ya no está vigente (cancelada, movida, pasada o con resultado). */
export async function callReminderMessage(pool, alert) {
  const id = alert.payload?.appointment_id;
  if (typeof id !== 'string') return null;
  const row = (await pool.query(
    `SELECT a.starts_at, a.status, a.kind, a.outcome, a.manage_url, c.full_name, c.email, c.language, p.title
       FROM marketing.appointments a
       JOIN marketing.contacts c ON c.id = a.contact_id
       JOIN marketing.properties p ON p.id = a.property_id
      WHERE a.id = $1`, [id])).rows[0];
  if (!row || row.kind !== 'phone_call' || row.status !== 'confirmed' || row.outcome
    || new Date(row.starts_at).toISOString() !== alert.payload.starts_at || new Date(row.starts_at) < new Date()) return null;
  const en = row.language === 'en';
  const manage = safeUrl(row.manage_url);
  const first = esc(row.full_name.split(' ')[0]);
  const subject = en ? `Reminder: your phone call about ${oneLine(row.title)}` : `Recordatorio: tu llamada sobre ${oneLine(row.title)}`;
  const html = en
    ? `<p>Hello ${first},</p><p>This is a reminder of your phone call about <strong>${esc(row.title)}</strong>:</p>
       <p><strong>${esc(when(row.starts_at, 'en'))}</strong></p><p>We will call you on the number you gave us. Please keep your phone at hand.</p>
       ${manage ? `<p>Need to change or cancel it? <a href="${manage}">Manage your call</a>.</p>` : ''}
       <p style="color:#6b6b68;font-size:13px">The call is free and creates no commitment.</p><p>Ledens</p>`
    : `<p>Hola ${first}:</p><p>Te recordamos tu llamada sobre <strong>${esc(row.title)}</strong>:</p>
       <p><strong>${esc(when(row.starts_at, 'es'))}</strong></p><p>Te llamaremos al teléfono que nos diste. Ten el móvil a mano.</p>
       ${manage ? `<p>¿Necesitas cambiarla o cancelarla? <a href="${manage}">Gestiona tu llamada</a>.</p>` : ''}
       <p style="color:#6b6b68;font-size:13px">La llamada es gratuita y no supone ningún compromiso.</p><p>Ledens</p>`;
  return { to: row.email, subject, html };
}

/** Invitación del equipo a concertar la visita presencial tras una llamada (el enlace es la ficha pública, sin datos personales). */
export async function visitInvitationMessage(pool, alert, { env = process.env } = {}) {
  const id = alert.payload?.inquiry_id;
  if (typeof id !== 'string') return null;
  const row = (await pool.query(
    `SELECT c.full_name, c.email, c.language, p.title, p.slug, p.status
       FROM marketing.property_inquiries i
       JOIN marketing.contacts c ON c.id = i.contact_id
       JOIN marketing.properties p ON p.id = i.property_id
      WHERE i.id = $1`, [id])).rows[0];
  if (!row || row.status !== 'published') return null;
  const site = siteUrlFrom(env);
  const link = safeUrl(`${site}/inmuebles/${encodeURIComponent(row.slug)}#visita`);
  if (!link) return null;
  const en = row.language === 'en';
  const first = esc(row.full_name.split(' ')[0]);
  return {
    to: row.email,
    subject: en ? `Book a viewing of ${oneLine(row.title)}` : `Concierta tu visita a ${oneLine(row.title)}`,
    html: en
      ? `<p>Hello ${first},</p><p>Thank you for your call. If you would like to see <strong>${esc(row.title)}</strong> in person, you can choose a time here:</p>
         <p><a href="${link}">Book a viewing</a></p><p style="color:#6b6b68;font-size:13px">A viewing is not a reservation and creates no commitment.</p><p>Ledens</p>`
      : `<p>Hola ${first}:</p><p>Gracias por tu llamada. Si quieres ver <strong>${esc(row.title)}</strong> en persona, puedes elegir hora aquí:</p>
         <p><a href="${link}">Concertar visita presencial</a></p><p style="color:#6b6b68;font-size:13px">La visita no es una reserva ni supone ningún compromiso.</p><p>Ledens</p>`,
  };
}
