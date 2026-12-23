import Anthropic from '@anthropic-ai/sdk';
import { PresupuestoError } from './service.js';
import { loadCatalog, matchLines, unitLabel } from './catalog.js';
import { judgeLines } from './agenteSimilares.js';
import { readBudgetPdf } from './pdf.js';

// Turns the loose documentation of a client visit (notes typed by the jefe,
// transcribed voice notes, photos, plans, provider quotes...) into a budget
// draft, the same shape pdfDraft() returns, so it goes through the same
// editor and the same save/send flow. Nothing here invents a measurement,
// a price or a decision: what the model cannot support from the files
// becomes a warning the jefe must resolve before sending, exactly like a
// line whose figures do not add up already does in the PDF-import flow.
// Matching a partida, pricing it and proposing a new one when nothing fits
// is never decided by that reading: each line is then compared with the base
// (agenteSimilares.js, the partida agent's «igual / parecida» check; text
// matching in strict mode if the AI cannot judge it). Only an equal partida with
// the same unit is taken by itself; anything else the person chooses or creates.
// A «presupuesto y mediciones» PDF among the files gives the chapters, lines and
// quantities itself (pdfMediciones.js) and the model only reviews them.
const fail = (status, message) => { throw new PresupuestoError(status, message); };

export function agenteFromEnv() {
  const key = process.env.ANTHROPIC_API_KEY;
  return key ? new Anthropic({ apiKey: key }) : null;
}

export const MODEL = process.env.AGENTE_PRESUPUESTOS_MODEL || 'claude-sonnet-5-5';
const MAX_FILES = 40;
export const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
// The model's thinking is spent from the same limit as the draft itself: 8000
// was used up before a long visit (tens of PDF pages) got to call the tool.
// An answer this long only goes through as a stream.
const MAX_TOKENS = 64000;

export const SYSTEM = `Eres el asistente de un jefe de obra de Ledens, una empresa de reformas en Málaga. Te da la documentación de la visita a un posible cliente (notas, notas de voz ya transcritas a texto, fotos, planos, presupuestos de proveedores) y debes extraer, con disciplina, qué reforma se ha pedido.

No puedes inventar: mediciones, cantidades, precios, materiales, modelos de producto, soluciones constructivas, recorridos de instalaciones, condiciones del inmueble, decisiones del cliente, alcances no mencionados, permisos, ni quién suministra un producto. Cualquier dato que no puedas demostrar con los archivos queda pendiente, nunca adivinado.
No calculas ni asignas precios: eso lo hace otro sistema a partir de la base de partidas de Ledens. Nunca pongas un precio.
Distingue alcance confirmado de lo meramente comentado: expresiones como "podríamos", "habría que ver", "quizás", "se puede valorar" son propuestas pendientes o actuaciones condicionadas, nunca alcance firme.
Una medida solo es válida si puedes decir qué elemento mide, desde dónde hasta dónde, en qué unidad y si es del estado actual o del reformado. Si falta alguna de esas cuatro cosas, la cantidad queda sin rellenar (null) y explicas en "motivoPendiente" qué medición exacta falta (no una pregunta genérica).
No deduzcas medidas usando como escala azulejos, muebles, puertas u otros objetos de tamaño no confirmado. No interpretes fotografías en perspectiva para calcular dimensiones.
Cada partida que identifiques debe llevar su estado: "confirmada" (alcance y cantidad respaldados), "pendiente_medicion" (trabajo confirmado, falta medir), "pendiente_decision" (depende de una elección del cliente todavía no hecha), "condicionada" (depende de una cata, demolición previa, inspección, permiso o hallazgo), "opcional" (mejora o alternativa comentada, no parte del alcance principal), "no_incluida" (se menciona pero queda fuera).
Registra en "contradicciones" cualquier dato que se contradiga entre archivos distintos, citando los archivos. Registra en "archivosNoLegibles" cualquier archivo que no hayas podido interpretar. Registra en "pendientes" cada pregunta concreta que haya que resolver antes de poder cerrar el presupuesto (evita preguntas genéricas: cita la estancia y el elemento exacto). Registra en "referencias" cualquier producto, marca, modelo o precio visto por el cliente o en un presupuesto de un proveedor — son referencias, nunca el precio de venta de Ledens.
Agrupa las partidas en los capítulos habituales de una reforma (trabajos previos, demoliciones, albañilería, fontanería, electricidad, climatización, pladur, revestimientos y pavimentos, pintura, carpintería, mobiliario, sanitarios, gestión de residuos, limpieza, partidas condicionadas, opciones y mejoras) cuando corresponda; no incluyas capítulos sin partidas.
Devuelve siempre tu respuesta llamando a la herramienta "registrar_borrador", sin texto adicional.`;

export const DRAFT_TOOL = {
  name: 'registrar_borrador',
  description: 'Registra el borrador del presupuesto extraído de la documentación de la visita.',
  input_schema: {
    type: 'object',
    required: ['resumen', 'capitulos'],
    properties: {
      titulo: { type: ['string', 'null'], description: 'Nombre del proyecto o del cliente, si se identifica.' },
      direccion: { type: ['string', 'null'] },
      resumen: { type: 'string', description: 'Descripción general de la reforma: objetivo, estancias afectadas, alcance confirmado.' },
      capitulos: {
        type: 'array',
        items: {
          type: 'object',
          required: ['nombre', 'partidas'],
          properties: {
            nombre: { type: 'string' },
            partidas: {
              type: 'array',
              items: {
                type: 'object',
                required: ['nombre', 'descripcion', 'unidad', 'estado'],
                properties: {
                  nombre: { type: 'string' },
                  descripcion: { type: 'string' },
                  unidad: { type: 'string', description: 'ud, m2, ml, m3, kg, h, dia...' },
                  cantidad: { type: ['number', 'null'] },
                  estado: { type: 'string', enum: ['confirmada', 'pendiente_medicion', 'pendiente_decision', 'condicionada', 'opcional', 'no_incluida'] },
                  motivoPendiente: { type: ['string', 'null'] },
                  suministra: { type: ['string', 'null'], enum: ['ledens', 'cliente', 'proveedor_externo', 'pendiente_de_confirmar', null] },
                  archivoProcedencia: { type: ['string', 'null'] },
                },
              },
            },
          },
        },
      },
      mediciones: { type: 'array', items: { type: 'string' }, description: 'Una línea por medida calculada: elemento, fórmula, dimensiones y archivo de origen.' },
      pendientes: { type: 'array', items: { type: 'string' }, description: 'Preguntas concretas que hay que resolver antes de cerrar el presupuesto.' },
      referencias: { type: 'array', items: { type: 'string' }, description: 'Productos, marcas o precios vistos por el cliente; nunca precio de venta de Ledens.' },
      contradicciones: { type: 'array', items: { type: 'string' } },
      archivosNoLegibles: { type: 'array', items: { type: 'string' } },
    },
  },
};

const IMAGE_MIME = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

// One file → its content block(s), shared with the chat agent's
// leer_archivo_obra tool result (same rules: images/PDFs go in as-is, by
// media type Claude understands; anything else is read as text).
export function fileBlocks(f) {
  const blocks = [];
  if (IMAGE_MIME.has(f.mime)) blocks.push({ type: 'image', source: { type: 'base64', media_type: f.mime, data: f.dataBase64 } });
  else if (f.mime === 'application/pdf') blocks.push({ type: 'document', source: { type: 'base64', media_type: f.mime, data: f.dataBase64 } });
  else blocks.push({ type: 'text', text: `--- ${f.name} ---\n${Buffer.from(f.dataBase64, 'base64').toString('utf8')}` });
  blocks.push({ type: 'text', text: `(archivo: ${f.name})` });
  return blocks;
}

function contentBlocks({ notes, files = [] } = {}) {
  const blocks = [];
  if (notes && notes.trim()) blocks.push({ type: 'text', text: `Notas del jefe de obra:\n${notes.trim()}` });
  for (const f of files) blocks.push(...fileBlocks(f));
  if (!blocks.length) fail(400, 'No hay notas ni archivos que leer.');
  return blocks;
}

function validateInput({ notes, files = [] } = {}) {
  if ((!notes || !notes.trim()) && !files.length) fail(400, 'Escribe algo o adjunta al menos un archivo de la visita.');
  if (files.length > MAX_FILES) fail(400, `Demasiados archivos (máximo ${MAX_FILES}).`);
  let total = 0;
  for (const f of files) {
    if (!f?.name || !f?.mime || !f?.dataBase64) fail(400, 'Archivo incompleto (falta nombre, tipo o contenido).');
    const bytes = Buffer.byteLength(f.dataBase64, 'base64');
    if (bytes > MAX_FILE_BYTES) fail(400, `«${f.name}» supera el máximo por archivo (8 MB).`);
    total += bytes;
  }
  if (total > MAX_TOTAL_BYTES) fail(400, 'El conjunto de archivos supera el máximo (20 MB).');
}

const REVIEW_TOOL = {
  name: 'registrar_revision',
  description: 'Registra la revisión de la documentación frente a las líneas ya leídas del presupuesto y mediciones.',
  input_schema: {
    type: 'object',
    required: ['resumen'],
    properties: {
      titulo: DRAFT_TOOL.input_schema.properties.titulo,
      direccion: { type: ['string', 'null'] },
      resumen: { type: 'string' },
      lineas: {
        type: 'array', description: 'Solo las líneas que necesitan un aviso o no son alcance firme.',
        items: { type: 'object', required: ['codigo'], properties: {
          codigo: { type: 'string' }, estado: { type: ['string', 'null'], enum: ['confirmada', 'condicionada', 'opcional', 'pendiente_decision', null] }, nota: { type: ['string', 'null'] },
        } },
      },
      ...Object.fromEntries(['pendientes', 'referencias', 'contradicciones', 'archivosNoLegibles'].map((k) => [k, DRAFT_TOOL.input_schema.properties[k]])),
    },
  },
};

// The first PDF that is a «presupuesto y mediciones», read without any model.
async function findMediciones(files = []) {
  for (const f of files.filter((x) => x.mime === 'application/pdf')) {
    try {
      const b = await readBudgetPdf(Buffer.from(f.dataBase64, 'base64'), { ocr: null });
      if (b.referencePrices) return { ...b, file: f.name };
    } catch { /* a report or a plan: not a budget */ }
  }
  return null;
}

async function askAgent(anthropic, input, mediciones) {
  // tool_choice: {type:'tool', ...} (forcing this one tool) is rejected by
  // some models ("not supported for this model") — 'auto' plus the system
  // prompt's explicit instruction to always call it is what actually works
  // across models, at the cost of needing the fallback below.
  const r = await anthropic.messages.stream({
    model: MODEL, max_tokens: MAX_TOKENS,
    system: mediciones ? SYSTEM.replace('"registrar_borrador"', '"registrar_revision"') : SYSTEM,
    tools: [mediciones ? REVIEW_TOOL : DRAFT_TOOL], tool_choice: { type: 'auto' },
    messages: [{ role: 'user', content: [...contentBlocks(input), ...(mediciones ? [{ type: 'text', text:
      `Los capítulos, partidas, unidades y mediciones de «${mediciones.file}» ya están leídos y se presupuestan tal cual: no los repitas. Revisa la documentación y las instrucciones y llama a "registrar_revision" (no a "registrar_borrador") con las incoherencias, lo pendiente de comprobar, los riesgos y las líneas que no son alcance firme.\nLíneas:\n${mediciones.chapters.flatMap((c) => c.items.map((i) => `${i.code} (${i.quantity} ${i.unit}) ${i.name}`)).join('\n')}` }] : [])] }],
  }).finalMessage();
  // A draft cut short would silently lose lines: never accept it.
  if (r.stop_reason === 'max_tokens') fail(502, 'La documentación es demasiado extensa para generarla de una vez. Divídela (por capítulos o con menos archivos); si ya tienes un presupuesto con mediciones en PDF, impórtalo con «Subir PDF de presupuesto».');
  if (r.stop_reason === 'refusal') fail(502, 'La IA ha rechazado la documentación. Revisa los archivos y las notas.');
  const use = r.content.find((b) => b.type === 'tool_use');
  if (!use) {
    console.error('[agente-presupuesto] sin borrador', r.stop_reason, r.content.filter((b) => b.type === 'text').map((b) => b.text).join(' ').slice(0, 500));
    fail(502, 'El agente no ha devuelto un borrador. Inténtalo de nuevo con unas notas centradas en lo que se ha visto en la visita.');
  }
  return use.input;
}

const KIND = { confirmada: 'confirmada', condicionada: 'condicionada', opcional: 'opcion', pendiente_decision: 'decision' };
const round = (n, d) => Math.round(n * 10 ** d) / 10 ** d;
const net = (priceIncl, vat) => (priceIncl == null ? null : String(round(priceIncl / (1 + vat / 100), 6)));

// lines: flattened partidas, in the order they will be matched (matchLines
// returns one result per line, same order).
// A presupuesto_partidas row always needs a quantity greater than zero
// (service.js's own rule, true for every source: manual entry, PDF import,
// this agent) — so a line with no usable measurement can never be saved as
// one. It is left out of the chapters entirely and only described in
// warnings; the jefe adds it by hand, with the real quantity, once it is
// known (and a proposal for a new partida, if nothing in the base covers it,
// follows naturally once that line exists).
function buildItems(capitulos, matches, judged, catalog, vat) {
  let n = 0;
  const warnings = [];
  const chapters = [];
  for (const cap of capitulos) {
    const items = [];
    for (const p of cap.partidas || []) {
      const similar = judged[n];
      let m = matches[n++];
      if (p.estado === 'no_incluida') {
        warnings.push(`Fuera de alcance: «${p.nombre}»${p.archivoProcedencia ? ` (${p.archivoProcedencia})` : ''} — mencionado pero no forma parte del presupuesto.`);
        continue;
      }
      const pending = p.cantidad == null || p.estado === 'pendiente_medicion';
      if (pending) {
        const sinBase = m && !m.baseCode ? ' No hay una partida clara de la base: búscala al añadir la línea con su medición real.' : '';
        warnings.push(`Falta medición para «${p.nombre}» (capítulo ${cap.nombre}): ${p.motivoPendiente || 'no se ha podido determinar la cantidad con la documentación disponible.'}${sinBase}`);
        continue;
      }
      if (similar) { // the AI's verdict replaces the text match
        const same = similar[0]?.parecido === 'igual' && similar[0].sameUnit ? similar[0] : null;
        m = same
          ? { baseCode: same.code, baseName: same.name, proposal: null, translation: null, annotations: [{ type: 'codigo', text: `Partida igual de la base según la IA: ${same.code}. ${same.motivo || ''}`.trim() }] }
          : { baseCode: null, baseName: null, proposal: null, translation: null, candidates: similar, annotations: [] };
      }
      const base = m?.baseCode ? catalog.byCode.get(m.baseCode.toUpperCase()) : null;
      const extra = [
        p.referencia ? { type: 'precio', text: p.referencia } : null,
        p.nota ? { type: 'nota', text: String(p.nota).slice(0, 900) } : null,
      ].filter(Boolean);
      const unit = base ? unitLabel(base.unit) : p.unidad;
      items.push({
        code: p.codigo || '', name: p.nombre.slice(0, 300), description: (p.descripcion || '').slice(0, 4000), unit,
        quantity: String(round(Number(p.cantidad), 3)),
        unitPrice: net(base?.priceIncl, vat) ?? '0',
        kind: KIND[p.estado] || 'confirmada',
        suppliedBy: p.suministra || null, sourceFile: p.archivoProcedencia || null,
        ...(m ? { baseCode: m.baseCode, baseName: m.baseName, annotations: m.annotations, translation: m.translation, proposal: m.proposal } : {}),
        // No clear partida: the person chooses. A new one is only made by the partida agent, confirmed by an admin: never on save.
        ...(m && !m.baseCode ? { pendingChoice: true, candidates: m.candidates, proposal: null, ...(similar ? { compared: true } : {}) } : {}),
        annotations: [...extra, ...(m?.annotations || []).filter((x) => m.baseCode || x.type !== 'nueva')],
      });
      if (!base && !m?.proposal) warnings.push(`«${p.nombre}»: no se ha podido comparar con la base de partidas.`);
    }
    if (items.length) chapters.push({ name: cap.nombre.slice(0, 200), items });
  }
  return { chapters, warnings };
}

// The step both agenteDraft() (one-shot) and the chat agent share once a
// registrar_borrador call exists, from either path: match against the base,
// build the saveable items (a line without a usable quantity never reaches
// the chapters, only the warnings — service.js never accepts quantity 0) and
// the notes shown to the jefe.
export async function finalizeDraft(draft, { db, translator, anthropic } = {}) {
  if (!Array.isArray(draft?.capitulos)) fail(502, 'El agente no ha devuelto capítulos.');
  const catalog = await loadCatalog(db);
  const lines = draft.capitulos.flatMap((c) => (c.partidas || []).filter((p) => p.estado !== 'no_incluida')
    .map((p) => ({ code: null, name: p.nombre, description: p.descripcion, unit: p.unidad, unitPrice: null })));
  const judged = anthropic && lines.length ? await judgeLines(anthropic, MODEL, lines, catalog) : [];
  const vat = 21;
  const matches = lines.length ? await matchLines(lines, catalog, { translator, pricesIncludeVat: true, vatRate: vat, strict: true }) : [];
  const { chapters, warnings } = buildItems(draft.capitulos, matches, judged, catalog, vat);
  const unjudged = judged.filter((x) => !x).length;
  if (unjudged) warnings.unshift(`${unjudged} líneas no se han podido comparar con la IA: se han comparado solo por texto.`);

  const notes = [draft.resumen, ...(draft.pendientes || []).map((p) => `Pendiente: ${p}`), ...(draft.mediciones || []).map((m) => `Medición: ${m}`),
    ...(draft.referencias || []).map((r) => `Referencia del cliente: ${r}`), ...(draft.contradicciones || []).map((c) => `Contradicción: ${c}`),
    ...(draft.archivosNoLegibles || []).map((a) => `Archivo no legible: ${a}`)].filter(Boolean).join('\n');

  const totalDocument = chapters.flatMap((c) => c.items).reduce((a, i) => a + Number(i.quantity) * Number(i.unitPrice), 0);
  return {
    source: 'agente', title: draft.titulo || null, address: draft.direccion || null, vatRate: String(vat), pricesIncludeVat: true,
    notes: notes.slice(0, 5000) || null, totalDocument: round(totalDocument, 2).toFixed(2), warnings, chapters,
  };
}

export function checkAgenteRequest(user, input, { db, anthropic } = {}) {
  if (!['admin', 'jefe'].includes(user?.role)) fail(403, 'Solo el equipo puede generar presupuestos con el agente');
  if (!anthropic) fail(503, 'El agente de presupuestos no está configurado');
  if (!db) fail(503, 'No se ha podido consultar la base de partidas');
  validateInput(input);
}

// user: who uploads (admin/jefe only, like pdfDraft). input: { notes, files:
// [{ name, mime, dataBase64 }] }. db: required to match against the base de
// partidas — without it every line would become a proposal, so it fails loud
// instead. anthropic: injectable for tests.
export async function agenteDraft(user, input, { db, translator, anthropic } = {}) {
  checkAgenteRequest(user, input, { db, anthropic });
  const mediciones = await findMediciones(input.files);
  const answer = await askAgent(anthropic, input, mediciones);
  if (!mediciones) return finalizeDraft(answer, { db, translator, anthropic });
  const review = new Map((answer.lineas || []).map((l) => [String(l.codigo).trim(), l]));
  const eur = (v) => `${Number(v).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: 'always' })} €`;
  const d = await finalizeDraft({ ...answer, titulo: answer.titulo || mediciones.title, direccion: answer.direccion || mediciones.address,
    capitulos: mediciones.chapters.map((c) => ({ nombre: c.name, partidas: c.items.map((i) => ({
      codigo: i.code, nombre: i.name, descripcion: i.description, unidad: i.unit, cantidad: i.quantity,
      estado: review.get(i.code)?.estado || 'confirmada', nota: review.get(i.code)?.nota,
      referencia: `Referencia del arquitecto: ${eur(i.unitPrice)} por ${i.unit}, ${eur(i.total)} en total, sin IVA.`,
    })) })) }, { db, translator, anthropic });
  d.warnings.unshift(`Capítulos, partidas y mediciones leídos de «${mediciones.file}»; los precios son los de nuestra base.`, ...mediciones.warnings);
  return d;
}
