// Aviso interno de una solicitud de reforma nueva (cola de src/notifications/service.js). Se compone al
// reclamarlo, con los datos de la solicitud (en la cola solo viaja el id), y va a los destinatarios fijos.
import { siteUrlFrom } from '../common.js';
import { BUDGET_LABEL, ORIGIN_LABEL, PROPERTY_LABEL, QUALIFICATION_LABEL } from './labels.js';

const esc = (v) => String(v ?? '—').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const row = (k, v) => `<tr><th align="left" style="padding:2px 12px 2px 0">${esc(k)}</th><td>${esc(v)}</td></tr>`;

export async function reformLeadMessage(pool, alert, { env = process.env } = {}) {
  const id = alert.payload?.lead_id;
  if (typeof id !== 'string') return null;
  const lead = (await pool.query(
    `SELECT id, full_name, phone, email, property_type, municipality, area_m2, budget_band, to_char(start_date, 'YYYY-MM-DD') AS start_date,
      message, qualification, origin_kind, intake, captured_at FROM marketing.reform_leads WHERE id = $1`, [id])).rows[0];
  if (!lead) return null;
  const priority = lead.qualification === 'en_rango';
  const qualification = QUALIFICATION_LABEL[lead.qualification];
  const rows = [
    row('Nombre', lead.full_name),
    row('Teléfono', lead.phone),
    row('Email', lead.email || '—'),
    row('Municipio', lead.municipality || 'Sin indicar'),
    row('Superficie', lead.area_m2 ? `${Number(lead.area_m2)} m²` : 'Sin indicar'),
    row('Fecha prevista de inicio', lead.start_date || 'Sin indicar'),
    row('Cualificación', qualification),
    row('Presupuesto orientativo', BUDGET_LABEL[lead.budget_band] || 'Sin indicar'),
    row('Tipo de inmueble', PROPERTY_LABEL[lead.property_type] || 'Sin indicar'),
    row('Origen', ORIGIN_LABEL[lead.origin_kind]),
    row('Mensaje', lead.message || '—'),
    row('Recibida', new Date(lead.captured_at).toLocaleString('es-ES', { timeZone: 'Europe/Madrid' })),
  ];
  const link = `${siteUrlFrom(env)}/plataforma?lead=${lead.id}`;
  return {
    subject: [`[Ledens] ${priority ? '★ PRIORITARIO · ' : ''}Nueva solicitud`, lead.full_name, lead.municipality, BUDGET_LABEL[lead.budget_band]]
      .filter(Boolean).join(' · ').replace(/[\r\n]+/g, ' ').slice(0, 250),
    html: `<h2>Nueva solicitud de reforma</h2>${priority ? '<p><strong>Encaja en el rango objetivo (20.000–50.000 €): contactar primero.</strong></p>' : ''}
      ${lead.intake === 'respaldo' ? '<p>Se recibió con la base de datos no disponible y se ha registrado ahora.</p>' : ''}
      <table>${rows.join('')}</table>
      <p><a href="${esc(link)}">Abrir la ficha en el panel</a></p>`,
  };
}
