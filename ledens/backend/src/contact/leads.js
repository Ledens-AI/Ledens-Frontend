// Solicitudes del formulario de contacto: el fichero leads.jsonl y el aviso por correo al equipo.
// En la cola de avisos solo viaja el id; el mensaje se compone al reclamarlo, leyendo el fichero.
import fs from 'node:fs/promises';
import path from 'node:path';

export const dataDir = () => process.env.DATA_DIR || '/data';
export const leadsFile = () => path.join(dataDir(), 'leads.jsonl');

export async function saveLead(lead) {
  await fs.mkdir(dataDir(), { recursive: true });
  await fs.appendFile(leadsFile(), JSON.stringify(lead) + '\n', 'utf8');
}

async function findLead(id) {
  const lines = (await fs.readFile(leadsFile(), 'utf8')).split('\n');
  const line = lines.findLast((l) => l.includes(id));
  return line ? JSON.parse(line) : null;
}

/** Pone el aviso en la cola de correo (la Logic App lo envía a los destinatarios del equipo). */
export async function enqueueLead(pool, id) {
  await pool.query(
    `INSERT INTO ledens.transaction_alerts (event_key, event_type, status, payload)
     VALUES ($1, 'contact_lead', 'contact_lead', $2) ON CONFLICT (event_key) DO NOTHING`,
    [`contact_lead:${id}`, JSON.stringify({ lead_id: id })],
  );
}

const esc = (v) => String(v ?? '—').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TYPES = { piso: 'Piso', chalet: 'Chalet', unifamiliar: 'Vivienda unifamiliar', otro: 'Otro' };
const BUDGETS = {
  menos_10k: 'Menos de 10.000 €', '10k_20k': '10.000 – 20.000 €', '20k_35k': '20.000 – 35.000 €',
  '35k_50k': '35.000 – 50.000 €', mas_50k: 'Más de 50.000 €', no_se: 'No lo sabe todavía',
};
const QUALIFICATIONS = {
  en_rango: 'En rango (20.000 – 50.000 €)', por_debajo: 'Por debajo del rango',
  por_encima: 'Por encima del rango', sin_definir: 'Sin definir',
};

export async function leadMessage(_pool, alert) {
  const id = alert.payload?.lead_id;
  if (typeof id !== 'string') return null;
  let lead = null;
  try { lead = await findLead(id); } catch (e) { console.error('[contact] no se pudo leer la solicitud:', e.code || 'error'); }
  // Nunca se descarta en silencio: si no se puede leer, se avisa igualmente.
  if (!lead) {
    return {
      subject: '[Ledens] Nueva solicitud de la web (sin detalle)',
      html: `<p>Ha llegado una solicitud por la web, pero no se han podido leer sus datos. Búscala en <code>leads.jsonl</code> (id ${esc(id)}).</p>`,
    };
  }
  const rows = [
    ['Nombre', lead.name], ['Teléfono', lead.phone], ['Email', lead.email],
    ['Tipo de inmueble', TYPES[lead.propertyType]], ['Municipio', lead.municipality],
    ['Superficie', lead.areaM2 && `${lead.areaM2} m²`], ['Presupuesto orientativo', BUDGETS[lead.budget]],
    ['Cualificación', QUALIFICATIONS[lead.qualification]], ['Fecha prevista de inicio', lead.startDate],
    ['Mensaje', lead.message], ['Recibida', new Date(lead.receivedAt).toLocaleString('es-ES', { timeZone: 'Europe/Madrid' })],
  ];
  return {
    subject: ['[Ledens] Nueva solicitud', lead.name, lead.municipality, BUDGETS[lead.budget]]
      .filter(Boolean).join(' · ').replace(/[\r\n]+/g, ' ').slice(0, 250),
    html: `<h2>Nueva solicitud de la web</h2><table>${rows.map(([k, v]) => `<tr><th align="left" style="padding:2px 12px 2px 0;vertical-align:top">${esc(k)}</th><td style="white-space:pre-wrap">${esc(v || '—')}</td></tr>`).join('')}</table>`,
  };
}
