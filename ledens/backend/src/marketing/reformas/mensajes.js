// Aviso interno de una solicitud de reforma nueva (cola de src/notifications/service.js). Se compone al
// reclamarlo. Sin nombre, teléfono, correo ni la descripción: esos datos solo están en el panel.
import { siteUrlFrom } from '../common.js';
import { BUDGET_LABEL, ORIGIN_LABEL, PROPERTY_LABEL, QUALIFICATION_LABEL } from './labels.js';

const esc = (v) => String(v ?? '—').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const row = (k, v) => `<tr><th align="left" style="padding:2px 12px 2px 0">${esc(k)}</th><td>${esc(v)}</td></tr>`;

export async function reformLeadMessage(pool, alert, { env = process.env } = {}) {
  const id = alert.payload?.lead_id;
  if (typeof id !== 'string') return null;
  const lead = (await pool.query(
    'SELECT id, qualification, budget_band, property_type, origin_kind, intake FROM marketing.reform_leads WHERE id = $1', [id])).rows[0];
  if (!lead) return null;
  const priority = lead.qualification === 'en_rango';
  const qualification = QUALIFICATION_LABEL[lead.qualification];
  // El municipio es texto libre del visitante: no va en el correo (podría llevar una dirección o un nombre).
  const rows = [
    row('Cualificación', qualification),
    row('Presupuesto orientativo', BUDGET_LABEL[lead.budget_band] || 'Sin indicar'),
    row('Tipo de inmueble', PROPERTY_LABEL[lead.property_type] || 'Sin indicar'),
    row('Origen', ORIGIN_LABEL[lead.origin_kind]),
  ];
  const link = `${siteUrlFrom(env)}/plataforma?lead=${lead.id}`;
  return {
    subject: `[Ledens] ${priority ? '★ PRIORITARIO · ' : ''}Nueva solicitud de reforma · ${qualification}`,
    html: `<h2>Nueva solicitud de reforma</h2>${priority ? '<p><strong>Encaja en el rango objetivo (20.000–50.000 €): contactar primero.</strong></p>' : ''}
      ${lead.intake === 'respaldo' ? '<p>Se recibió con la base de datos no disponible y se ha registrado ahora.</p>' : ''}
      <table>${rows.join('')}</table>
      <p><a href="${esc(link)}">Abrir la ficha en el panel</a></p>
      <p style="color:#6b6b68;font-size:13px">Los datos de contacto solo están en el panel de administración.</p>`,
  };
}
