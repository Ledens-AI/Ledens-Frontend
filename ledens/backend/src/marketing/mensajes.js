// Correos de la comercialización de inmuebles, para la cola de avisos
// (src/notifications/service.js). En la cola solo se guardan ids: el mensaje se
// compone al reclamarlo, leyendo la base, y no incluye datos económicos.
import { VISIT_TZ } from './schedule.js';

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

const row = (k, v) => `<tr><th align="left" style="padding:2px 12px 2px 0">${esc(k)}</th><td>${esc(v)}</td></tr>`;

/** Aviso interno a Ledens (destinatarios fijos). Sin ahorros ni estado de la hipoteca: esos solo están en la base. */
export async function staffMessage(pool, alert) {
  const p = alert.payload || {};
  const kind = KINDS[p.kind] ? p.kind : p.kind === 'unmatched' ? 'unmatched' : null;
  if (!kind) return null;
  if (kind === 'unmatched') {
    return {
      subject: '[Ledens] Reserva de visita sin consulta asociada',
      html: `<h2>Reserva de Cal.com sin consulta asociada</h2><p>Cal.com notificó una reserva con un código de consulta que no se reconoce (reserva ${esc(p.booking_uid)}).
        Revísala en Cal.com y, si corresponde a un interesado, atiéndelo manualmente.</p>`,
    };
  }
  const r = (await pool.query(
    `SELECT i.id, i.status, i.utm_source, i.utm_medium, i.utm_campaign, p.slug, p.title,
            c.full_name, c.email, c.phone, c.language,
            q.purchase_mode, q.purchase_timeframe,
            a.starts_at, a.status AS appt_status
       FROM marketing.property_inquiries i
       JOIN marketing.properties p ON p.id = i.property_id
       JOIN marketing.contacts c ON c.id = i.contact_id
       LEFT JOIN LATERAL (SELECT * FROM marketing.buyer_qualifications WHERE inquiry_id = i.id ORDER BY created_at DESC LIMIT 1) q ON true
       LEFT JOIN marketing.appointments a ON a.id = $2
      WHERE i.id = $1`, [p.inquiry_id, p.appointment_id || null])).rows[0];
  if (!r) return null;
  const rows = [
    row('Inmueble', r.title), row('Nombre', r.full_name), row('Teléfono', r.phone), row('Correo', r.email),
    row('Idioma', r.language === 'en' ? 'Inglés' : 'Español'),
    row('Modalidad de compra', MODES[r.purchase_mode]), row('Plazo previsto', TIMEFRAMES[r.purchase_timeframe]),
    row('Origen', [r.utm_source, r.utm_medium, r.utm_campaign].filter(Boolean).join(' / ') || 'directo / sin parámetros'),
    row('Estado comercial', r.status),
  ];
  if (kind !== 'inquiry' && r.starts_at) rows.splice(5, 0, row('Visita', when(r.starts_at, 'es')));
  const warn = p.outside_hours ? '<p><strong>⚠ La hora queda fuera del horario de visitas previsto (L–V 17:00–19:00, sáb 10:00–14:00): revisa la configuración de Cal.com.</strong></p>' : '';
  const hint = kind === 'appointment_conflict' ? '<p><strong>Cal.com ha confirmado esta reserva en una hora que ya tenía otra visita confirmada. Contacta con uno de los dos compradores.</strong></p>' : '';
  return {
    subject: `[Ledens] ${KINDS[kind]} · ${oneLine(r.slug)}`,
    html: `<h2>${esc(KINDS[kind])}</h2>${hint}${warn}<table>${rows.join('')}</table>
      <p style="color:#6b6b68;font-size:13px">Consulta ${esc(r.id)}. Los datos completos (incluida la precualificación) están en el panel de administración. No reenvíes este correo.</p>`,
  };
}
