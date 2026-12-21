// Etiquetas, colores y utilidades del panel «Inmuebles → Interesados» (solo español: como el resto
// de pantallas del equipo). Los identificadores son los del backend (ledens/backend/src/marketing/
// validation.js); si el backend añade uno que aquí no se conoce, se muestra tal cual en gris en
// lugar de ocultarlo.

export const TZ = 'Europe/Madrid';

// Estados comerciales, en el orden del flujo comercial (el mismo con el que ordena el servidor).
export const STATUS = {
  nuevo_interesado: { label: 'Nuevo interesado', bg: '#E3E7F3', fg: '#3E4D85', icon: 'ri-user-add-line' },
  pendiente_de_visita: { label: 'Pendiente de visita', bg: '#FBF1DE', fg: '#7A4E0E', icon: 'ri-time-line' },
  visita_confirmada: { label: 'Visita confirmada', bg: '#DEF3F0', fg: '#2F6B63', icon: 'ri-calendar-check-line' },
  visita_realizada: { label: 'Visita realizada', bg: '#E8E4F7', fg: '#4B3FA0', icon: 'ri-home-smile-line' },
  oferta_recibida: { label: 'Oferta recibida', bg: '#FDF0F4', fg: '#B84371', icon: 'ri-hand-coin-line' },
  no_interesado: { label: 'No interesado', bg: '#EDEDEA', fg: '#3A3A38', icon: 'ri-close-circle-line' },
  operacion_cerrada: { label: 'Operación cerrada', bg: '#DCF1E3', fg: '#1F7A4D', icon: 'ri-checkbox-circle-line' },
};
export const STATUS_IDS = Object.keys(STATUS);
const UNKNOWN = { bg: '#EDEDEA', fg: '#3A3A38', icon: 'ri-question-line' };
export const statusInfo = (id) => STATUS[id] || { ...UNKNOWN, label: id || '—' };

export const BUYER_TYPE = {
  particular: { label: 'Particular', bg: '#EDEDEA', fg: '#3A3A38', icon: 'ri-user-line' },
  inmobiliaria: { label: 'Inmobiliaria', bg: '#E8E4F7', fg: '#4B3FA0', icon: 'ri-building-2-line' },
};
export const buyerTypeInfo = (id) => BUYER_TYPE[id] || { ...UNKNOWN, label: id || '—' };
export const isAgency = (r) => r?.buyer_type === 'inmobiliaria';

export const MODE = {
  contado: { label: 'Al contado', bg: '#DCF1E3', fg: '#1F7A4D', icon: 'ri-bank-card-line' },
  hipoteca: { label: 'Con hipoteca', bg: '#E3E7F3', fg: '#3E4D85', icon: 'ri-bank-line' },
  condicionada_venta: { label: 'Condicionada a venta', bg: '#FBF1DE', fg: '#7A4E0E', icon: 'ri-exchange-line' },
  valorando: { label: 'Valorando opciones', bg: '#EDEDEA', fg: '#3A3A38', icon: 'ri-scales-line' },
};
export const modeInfo = (id) => MODE[id] || { ...UNKNOWN, label: id || '—' };

// Ahorros declarados: corto para la tabla, completo para la ficha.
export const SAVINGS = {
  lt_50k: ['< 50.000 €', 'Menos de 50.000 €'],
  '50k_75k': ['50–75.000 €', 'Entre 50.000 € y 75.000 €'],
  '75k_100k': ['75–100.000 €', 'Entre 75.000 € y 100.000 €'],
  '100k_150k': ['100–150.000 €', 'Entre 100.000 € y 150.000 €'],
  gt_150k: ['> 150.000 €', 'Más de 150.000 €'],
  prefiero_comentarlo: ['Prefiere comentarlo', 'Prefiere comentarlo con Ledens'],
};
export const savingsLabel = (id, long = false) => (id ? (SAVINGS[id] ? SAVINGS[id][long ? 1 : 0] : id) : null);

export const MORTGAGE = {
  preaprobada: { label: 'Preaprobada', bg: '#DCF1E3', fg: '#1F7A4D', long: 'Hipoteca preaprobada o estudio favorable' },
  solicitando: { label: 'En trámite', bg: '#FBF1DE', fg: '#7A4E0E', long: 'Solicitando financiación actualmente' },
  sin_consultar: { label: 'Sin consultar', bg: '#EDEDEA', fg: '#3A3A38', long: 'Todavía no ha consultado con ningún banco' },
};
export const mortgageInfo = (id) => (id ? MORTGAGE[id] || { ...UNKNOWN, label: id, long: id } : null);

export const TIMEFRAME = {
  lt_30d: ['< 30 días', 'Menos de 30 días'],
  '1_3m': ['1–3 meses', 'Entre 1 y 3 meses'],
  '3_6m': ['3–6 meses', 'Entre 3 y 6 meses'],
  gt_6m: ['> 6 meses', 'Más de 6 meses'],
  explorando: ['Explorando', 'Solo explorando el mercado'],
};
export const timeframeLabel = (id, long = false) => (id ? (TIMEFRAME[id] ? TIMEFRAME[id][long ? 1 : 0] : id) : null);

// Origen del contacto. El servidor agrupa con claves propias (ver INMUEBLES.md, «Atribución»):
// `fotocasa` (utm_source en minúsculas), `referido:<web>`, `(directo)`, `(desconocido)` y `(sin fuente)`
// (campaña sin utm_source). Directo, referido, campaña y desconocido son cosas distintas.
export const ORIGIN_KIND = {
  campaign: { label: 'Campaña', bg: '#E3E7F3', fg: '#3E4D85', icon: 'ri-megaphone-line' },
  referral: { label: 'Referido', bg: '#E8E4F7', fg: '#4B3FA0', icon: 'ri-links-line' },
  direct: { label: 'Directo', bg: '#DEF3F0', fg: '#2F6B63', icon: 'ri-cursor-line' },
  unknown: { label: 'Desconocido', bg: '#EDEDEA', fg: '#3A3A38', icon: 'ri-question-line' },
};
export const originKindInfo = (k) => ORIGIN_KIND[k] || { ...UNKNOWN, label: k || '—' };
const KNOWN_SOURCES = {
  fotocasa: 'Fotocasa', habitaclia: 'Habitaclia', idealista: 'Idealista', pisos_com: 'Pisos.com', yaencontre: 'Yaencontre',
  google: 'Google', meta: 'Meta', facebook: 'Facebook', instagram: 'Instagram', whatsapp: 'WhatsApp', linkedin: 'LinkedIn', newsletter: 'Newsletter',
};
export const sourceLabel = (s) => {
  if (!s || s === '(directo)' || s === 'directo') return 'Directo';
  if (s === '(desconocido)') return 'Desconocido';
  if (s === '(sin fuente)') return 'Campaña sin fuente';
  if (s.startsWith('referido:')) return `Referido · ${s.slice(9)}`;
  return KNOWN_SOURCES[s.toLowerCase()] || s;
};
/** Etiqueta del origen efectivo de una fila de lista o de la ficha (`origin_kind` + `source`). */
export const originLabel = (o) => {
  if (!o) return '—';
  if (o.kind === 'direct') return 'Directo';
  if (o.kind === 'unknown') return 'Desconocido';
  if (o.kind === 'referral') return `Referido · ${o.source || '—'}`;
  return o.source ? sourceLabel(String(o.source).toLowerCase()) : 'Campaña sin fuente';
};

export const VISIT_STATUS = {
  confirmed: { label: 'Confirmada', bg: '#DEF3F0', fg: '#2F6B63', icon: 'ri-calendar-check-line' },
  cancelled: { label: 'Cancelada', bg: '#EDEDEA', fg: '#3A3A38', icon: 'ri-calendar-close-line' },
  rescheduled: { label: 'Cambiada de hora', bg: '#E3E7F3', fg: '#3E4D85', icon: 'ri-calendar-event-line' },
  conflict: { label: 'En conflicto', bg: '#FDECEC', fg: '#A23B3B', icon: 'ri-alert-line' },
};
export const visitInfo = (id) => VISIT_STATUS[id] || { ...UNKNOWN, label: id || '—' };

// Tipos de cita. Una llamada (fase de interés) y una visita presencial son cosas distintas: no se mezclan en las cuentas.
export const APPT_KIND = {
  property_viewing: { label: 'Visita presencial', short: 'Visita', bg: '#DEF3F0', fg: '#2F6B63', icon: 'ri-home-smile-line', band: '#2F6B63' },
  phone_call: { label: 'Llamada telefónica', short: 'Llamada', bg: '#E8E4F7', fg: '#4B3FA0', icon: 'ri-phone-line', band: '#6A55C9' },
};
export const apptKindInfo = (k) => APPT_KIND[k] || { ...UNKNOWN, short: k || '—', label: k || '—', band: '#9A9A96' };

// Estado de cada llamada: lo que dice Cal.com (confirmada, cancelada, cambiada, en conflicto) y lo que apunta el equipo
// (realizada, no atendida). «Pendiente» = pidió la llamada y todavía no la ha reservado. El estado COMERCIAL del interesado es otro.
export const CALL_STATE = {
  pendiente: { label: 'Pendiente', bg: '#FBF1DE', fg: '#7A4E0E', icon: 'ri-time-line' },
  confirmada: { label: 'Confirmada', bg: '#DEF3F0', fg: '#2F6B63', icon: 'ri-calendar-check-line' },
  realizada: { label: 'Realizada', bg: '#DCF1E3', fg: '#1F7A4D', icon: 'ri-check-double-line' },
  no_atendida: { label: 'No atendida', bg: '#FDECEC', fg: '#A23B3B', icon: 'ri-phone-fill' },
  cancelada: { label: 'Cancelada', bg: '#EDEDEA', fg: '#3A3A38', icon: 'ri-calendar-close-line' },
  reprogramada: { label: 'Cambiada de hora', bg: '#E3E7F3', fg: '#3E4D85', icon: 'ri-calendar-event-line' },
  conflicto: { label: 'En conflicto', bg: '#FDECEC', fg: '#A23B3B', icon: 'ri-alert-line' },
};
export const callStateInfo = (id) => CALL_STATE[id] || { ...UNKNOWN, label: id || '—' };
/** Filtro «Llamada» de Interesados (valores del servidor, ver admin.js `CALL_FILTERS`). */
export const CALL_FILTERS = [['con', 'Con llamada pedida'], ['sin', 'Sin llamada'], ['pendiente', 'Pendiente de reservar'], ['proxima', 'Con llamada próxima'], ['realizada', 'Realizada'], ['no_atendida', 'No atendida']];
/** Resultado que apunta el equipo tras la hora de la llamada. */
export const CALL_OUTCOME_ACTIONS = [
  ['done', 'Realizada', 'ri-check-double-line'],
  ['no_answer', 'No atendida', 'ri-phone-fill'],
  ['cancelled', 'Cancelada', 'ri-close-circle-line'],
];

export const CONSENT_PURPOSE = {
  property_alerts: 'Información sobre futuros inmuebles',
  renovation_marketing: 'Publicidad de reformas de Ledens',
};
export const CONSENT_STATUS = {
  granted: { label: 'Concedido', bg: '#DCF1E3', fg: '#1F7A4D', icon: 'ri-checkbox-circle-line' },
  not_granted: { label: 'No concedido', bg: '#EDEDEA', fg: '#3A3A38', icon: 'ri-close-circle-line' },
  withdrawn: { label: 'Retirado', bg: '#FDECEC', fg: '#A23B3B', icon: 'ri-forbid-line' },
};
export const consentInfo = (id) => CONSENT_STATUS[id] || { ...UNKNOWN, label: id || '—' };
export const WITHDRAWAL_VIAS = [['email', 'Correo electrónico'], ['telefono', 'Teléfono'], ['whatsapp', 'WhatsApp'], ['presencial', 'En persona'], ['otro', 'Otro medio']];

export const EVENT_SOURCE = { formulario: 'Formulario web', cal: 'Reserva de Cal.com', admin: 'Cambio manual' };
export const LANGUAGE = { es: 'Español', en: 'Inglés' };

// ── Fechas: siempre hora de Madrid, estés donde estés ─────────────────────────
const fmt = (opts) => new Intl.DateTimeFormat('es-ES', { timeZone: TZ, ...opts });
const F = {
  date: fmt({ day: 'numeric', month: 'short', year: 'numeric' }),
  dateShort: fmt({ day: 'numeric', month: 'short' }),
  time: fmt({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
  weekday: fmt({ weekday: 'long', day: 'numeric', month: 'long' }),
  parts: new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }),
};
const valid = (v) => { if (v === null || v === undefined || v === '') return null; const d = v instanceof Date ? v : new Date(v); return Number.isNaN(d.getTime()) ? null : d; };
export const fmtDate = (v) => { const d = valid(v); return d ? F.date.format(d).replace(/\./g, '') : '—'; };
export const fmtTime = (v) => { const d = valid(v); return d ? F.time.format(d) : '—'; };
export const fmtDateTime = (v) => { const d = valid(v); return d ? `${fmtDate(d)}, ${fmtTime(d)}` : '—'; };
/** Día de Madrid de un instante, como «YYYY-MM-DD». */
export const madridDay = (v) => { const d = valid(v); return d ? F.parts.format(d) : null; };

/** «Hoy», «Mañana» o «viernes, 18 de diciembre» para un día «YYYY-MM-DD» (hora de Madrid). */
export function dayLabel(day, today) {
  if (!day) return '—';
  if (day === today) return 'Hoy';
  const t = new Date(`${today}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  if (day === t.toISOString().slice(0, 10)) return 'Mañana';
  const s = F.weekday.format(new Date(`${day}T12:00:00Z`));
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ── Acciones de contacto ──────────────────────────────────────────────────────
/** Teléfono para marcar: solo `+` inicial y cifras. */
export const dialNumber = (phone) => {
  const p = String(phone || '').trim();
  const digits = p.replace(/\D/g, '');
  return digits ? `${p.startsWith('+') ? '+' : ''}${digits}` : '';
};
export const telUrl = (phone) => { const n = dialNumber(phone); return n ? `tel:${n}` : null; };
export const mailtoUrl = (email) => (/^[^\s@]+@[^\s@]+$/.test(String(email || '')) ? `mailto:${email}` : null);
/**
 * Enlace de WhatsApp (wa.me exige el número internacional solo con cifras). Un número de 9 cifras
 * sin prefijo que empieza por 6, 7, 8 o 9 es español (+34); cualquier otro sin `+` se usa tal cual.
 * Sin texto precargado: el mensaje lo escribe quien contacta.
 */
export function whatsappUrl(phone) {
  const n = dialNumber(phone);
  if (!n) return null;
  let digits = n.replace(/\D/g, '');
  if (!n.startsWith('+') && /^[6-9]\d{8}$/.test(digits)) digits = `34${digits}`;
  return digits.length >= 8 ? `https://wa.me/${digits}` : null;
}

/** Cuántos filtros activos hay (sin contar la búsqueda). */
export const FILTER_KEYS = ['inmueble', 'estado', 'tipo', 'modalidad', 'ahorros', 'hipoteca', 'plazo', 'origen', 'desde', 'hasta', 'visitas', 'llamada'];
export const activeFilters = (f) => FILTER_KEYS.filter((k) => f[k]).length;
export const EMPTY_FILTERS = { q: '', ...Object.fromEntries(FILTER_KEYS.map((k) => [k, ''])) };

export const pct = (v) => (v === null || v === undefined ? '—' : `${String(v).replace('.', ',')} %`);

/** Origen de una fila de consentimientos, en palabras. */
export function consentSource(source) {
  if (!source) return '—';
  const m = /^admin:retirada:(\w+)$/.exec(source);
  if (m) return `Retirada registrada por el equipo (pedida por ${(WITHDRAWAL_VIAS.find(([k]) => k === m[1]) || [, m[1]])[1].toLowerCase()})`;
  const f = /^inmueble:([a-z0-9-]+)(?: · (.+))?$/.exec(source);
  if (f) return `Formulario del inmueble ${f[1]}${f[2] ? ` · ${f[2]}` : ''}`;
  return source;
}
