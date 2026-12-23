// Prueba con la API real de Anthropic que el modelo configurado (src/ai/models.js)
// admite lo que envía cada agente: herramientas, búsqueda web, effort y la forma
// de sus respuestas. No usa la base de datos ni datos de Ledens. Cuesta unos
// céntimos (tokens y hasta 8 búsquedas web).
//
//   ANTHROPIC_API_KEY=... npm run probar-modelo
import { agenteFromEnv, SYSTEM, DRAFT_TOOL } from '../presupuestos/agente.js';
import { SYSTEM as GANTT_SYSTEM, DEP_TOOL } from '../presupuestos/ganttAgente.js';
import { PartidaAgenteService } from '../presupuestos/partidaAgente.js';
import { AsistenteService } from '../asistente/agente.js';
import { presupuestosModel, ganttModel } from '../ai/models.js';

const anthropic = agenteFromEnv();
if (!anthropic) { console.error('Falta ANTHROPIC_API_KEY.'); process.exit(1); }
const user = { id: 'prueba', role: 'admin', name: 'Prueba' };
const ask = (text) => [{ role: 'user', content: [{ type: 'text', text }] }];
const simple = (model, system, tool, text) => anthropic.messages.create({ model, max_tokens: 8000, system, tools: [tool], tool_choice: { type: 'auto' }, messages: ask(text) });
const partidas = new PartidaAgenteService({}, user, { anthropic });

// The web search can pause a long turn: resume it as the agent does.
async function investigar() {
  const messages = ask('Prueba técnica: busca en la web el precio en Málaga del alicatado por m² y después llama a proponer_partida. No uses las demás herramientas.');
  let r; let busquedas = 0;
  for (let i = 0; i < 5; i++) {
    r = await partidas.call(messages, r?.container?.id);
    busquedas += r.usage?.server_tool_use?.web_search_requests || 0;
    if (r.stop_reason !== 'pause_turn') break;
    messages.push({ role: 'assistant', content: r.content });
  }
  if (!busquedas) throw new Error('no ha hecho ninguna búsqueda web');
  console.log(`   búsquedas web: ${busquedas}`);
  return r;
}

const PRUEBAS = [
  ['Asistente (consulta con herramientas)', 'buscar_proyectos', () => new AsistenteService({}, user, { anthropic }).call(ask('¿Cuánto llevamos gastado en el proyecto de prueba?'))],
  ['Presupuesto desde una visita', 'registrar_borrador', () => simple(presupuestosModel(), SYSTEM, DRAFT_TOOL, 'Notas de la visita: alicatar las paredes del baño, 18 m² medidos de pared a pared, obra reformada.')],
  ['Planificación (Gantt)', 'proponer_dependencias', () => simple(ganttModel(), GANTT_SYSTEM, DEP_TOOL, 'Tareas: 1. Demolición de alicatado — 2 días. 2. Alicatado nuevo — 3 días. La obra: 1 cuadrilla. Propón predecesoras para 1 y 2.')],
  ['Partidas: comprobar duplicados', 'informar_similares', () => partidas.call(ask('Trabajo: alicatado de baño. No hay partidas cercanas. No busques: llama a informar_similares con la lista vacía.'), null, true)],
  ['Partidas: investigar precio en internet', 'proponer_partida', investigar],
];

let fallos = 0;
for (const [nombre, herramienta, run] of PRUEBAS) {
  try {
    const r = await run();
    const usos = r.content.filter((b) => b.type === 'tool_use');
    const uso = usos.find((b) => b.name === herramienta);
    if (!uso) throw new Error(`no ha llamado a ${herramienta} (stop_reason ${r.stop_reason}; llamó a ${usos.map((b) => b.name).join(', ') || 'nada'})`);
    const schema = [DRAFT_TOOL, DEP_TOOL].find((t) => t.name === herramienta)?.input_schema;
    const faltan = (schema?.required || []).filter((k) => uso.input?.[k] === undefined);
    if (faltan.length) throw new Error(`respuesta sin ${faltan.join(', ')}`);
    console.log(`OK    ${nombre} · ${r.model} · ${r.usage.input_tokens} tokens de entrada, ${r.usage.output_tokens} de salida`);
  } catch (e) {
    fallos++;
    console.log(`FALLO ${nombre}: ${e.status || ''} ${e.message}`);
  }
}
process.exit(fallos ? 1 : 0);
