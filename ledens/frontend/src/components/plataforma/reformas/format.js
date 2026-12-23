// Etiquetas y colores de «Captación de reformas» (solo español, como el resto de pantallas del equipo).
// Los identificadores son los del backend (ledens/backend/src/marketing/reformas/).
export const STATUS = {
  nuevo: { label: 'Nuevo', bg: '#E3E7F3', fg: '#3E4D85', icon: 'ri-user-add-line' },
  contactado: { label: 'Contactado', bg: '#E8E4F7', fg: '#4B3FA0', icon: 'ri-phone-line' },
  cualificado: { label: 'Cualificado', bg: '#DEF3F0', fg: '#2F6B63', icon: 'ri-user-follow-line' },
  visita_programada: { label: 'Visita programada', bg: '#FBF1DE', fg: '#7A4E0E', icon: 'ri-calendar-check-line' },
  presupuesto_enviado: { label: 'Presupuesto enviado', bg: '#FDF0F4', fg: '#B84371', icon: 'ri-file-list-3-line' },
  ganado: { label: 'Ganado', bg: '#DCF1E3', fg: '#1F7A4D', icon: 'ri-checkbox-circle-line' },
  perdido: { label: 'Perdido', bg: '#FDECEC', fg: '#A23B3B', icon: 'ri-close-circle-line' },
  descartado: { label: 'Descartado', bg: '#EDEDEA', fg: '#3A3A38', icon: 'ri-delete-bin-line' },
};
const UNKNOWN = { bg: '#EDEDEA', fg: '#3A3A38', icon: 'ri-question-line' };
export const statusInfo = (id) => STATUS[id] || { ...UNKNOWN, label: id || '—' };

export const QUALIFICATION = {
  en_rango: { label: 'En rango objetivo', bg: '#DCF1E3', fg: '#1F7A4D', icon: 'ri-star-fill' },
  por_encima: { label: 'Por encima del rango', bg: '#E3E7F3', fg: '#3E4D85', icon: 'ri-arrow-up-line' },
  por_debajo: { label: 'Por debajo del rango', bg: '#FBF1DE', fg: '#7A4E0E', icon: 'ri-arrow-down-line' },
  sin_definir: { label: 'Pendiente de cualificar', bg: '#EDEDEA', fg: '#3A3A38', icon: 'ri-question-line' },
};
export const BUDGET = {
  menos_10k: 'Menos de 10.000 €', '10k_20k': '10.000 – 20.000 €', '20k_35k': '20.000 – 35.000 €',
  '35k_50k': '35.000 – 50.000 €', mas_50k: 'Más de 50.000 €', no_se: 'Aún no lo sabe',
};
export const PROPERTY = { piso: 'Piso', chalet: 'Chalet', unifamiliar: 'Vivienda unifamiliar', otro: 'Otro' };
export const ORIGIN = {
  campaign: { label: 'Campaña', bg: '#E3E7F3', fg: '#3E4D85', icon: 'ri-megaphone-line' },
  organic: { label: 'Orgánico', bg: '#DCF1E3', fg: '#1F7A4D', icon: 'ri-search-line' },
  referral: { label: 'Referido', bg: '#E8E4F7', fg: '#4B3FA0', icon: 'ri-links-line' },
  direct: { label: 'Directo', bg: '#DEF3F0', fg: '#2F6B63', icon: 'ri-cursor-line' },
  unknown: { label: 'Desconocido', bg: '#EDEDEA', fg: '#3A3A38', icon: 'ri-question-line' },
};
export const originInfo = (k) => ORIGIN[k] || { ...UNKNOWN, label: k || '—' };
export const PRESUPUESTO_STATE = {
  draft: 'Borrador', sent: 'Enviado al cliente', approved: 'Aprobado', changes_requested: 'Cambios pedidos', rejected: 'Rechazado', superseded: 'Sustituido',
};
export const INTAKE = { web: 'Formulario web', respaldo: 'Formulario web (respaldo)', historico: 'Importado del histórico' };
export const LANGUAGE = { es: 'Español', en: 'Inglés' };

export const EMPTY_FILTERS = { q: '', municipio: '', presupuesto: '', cualificacion: '', origen: '', fuente: '', estado: '', responsable: '', seguimiento: '', desde: '', hasta: '' };
export const followDate = (d) => (d ? d.split('-').reverse().join('/') : '—');
