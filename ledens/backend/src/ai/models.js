// Modelo de Claude de cada agente, en un solo sitio. Manda la variable propia
// del agente; sin ella, AGENTES_MODEL (todos a la vez); sin ninguna, DEFAULT_MODEL.
// Se leen en cada petición. Cualquier id de modelo de Anthropic vale: los
// parámetros que no todos admiten (effort, fallbacks) se deciden según el id
// (asistente/agente.js).
export const DEFAULT_MODEL = 'claude-haiku-5-5';

const modelo = (variable) => () => process.env[variable] || process.env.AGENTES_MODEL || DEFAULT_MODEL;

export const asistenteModel = modelo('ASISTENTE_MODEL');
export const presupuestosModel = modelo('AGENTE_PRESUPUESTOS_MODEL'); // borrador de visita y su chat
export const ganttModel = modelo('GANTT_AGENTE_MODEL');
export const partidaAgenteModel = modelo('PARTIDAS_AGENTE_MODEL');
