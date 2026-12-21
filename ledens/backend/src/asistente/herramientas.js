import { PresupuestosService, isUuid } from '../presupuestos/service.js';
import { GanttService } from '../presupuestos/gantt.js';
import { RecursosService } from '../presupuestos/recursos.js';
import { FinanzasService, foldText } from '../finanzas/service.js';
import { HerramientasService } from '../herramientas/service.js';

// The Ledens assistant's tools: what the AI agent (agente.js, the in-app chat)
// and the MCP server (routes/mcp.js) may ask the application. One catalogue,
// in MCP's own shape (name, title, description, inputSchema, annotations), so
// both clients see exactly the same capabilities.
//
// Every tool is READ-ONLY and runs as the person asking: it calls the same
// services the screens use (PresupuestosService, FinanzasService,
// HerramientasService, RecursosService) with that person's user, so a jefe de
// obra only gets his obras and the projects Gestión financiera lets him see,
// exactly as on the web. No SQL or column name ever comes from the model: it
// only fills the arguments below, which each tool validates.

export class AsistenteToolError extends Error {
  constructor(message) { super(message); this.status = 400; }
}
const bad = (message) => { throw new AsistenteToolError(message); };

// Readable Spanish for the domain errors' codes (FinanceService fails with codes).
const CODES = {
  finance_forbidden: 'No tienes acceso a las finanzas de este proyecto.',
  project_not_found: 'Proyecto no encontrado.',
};

const STOP = new Set(['de', 'del', 'la', 'las', 'el', 'los', 'en', 'y', 'a', 'al', 'proyecto', 'proyectos', 'obra', 'obras', 'la', 'para']);
const words = (s) => foldText(s).split(/[^a-z0-9-]+/).filter((w) => w.length >= 2 && !STOP.has(w));
const ymd = (v) => {
  if (!v) return null;
  if (v instanceof Date) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  return String(v).slice(0, 10);
};
const date = (v, label) => {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) bad(`${label}: usa el formato AAAA-MM-DD.`);
  return v;
};
const id = (v, label) => {
  if (!isUuid(v)) bad(`${label} no válido: usa el id que devuelve otra herramienta (buscar_proyectos, listar_obras…).`);
  return v;
};
const str = (v, label, { max = 200, optional = false } = {}) => {
  if (v === undefined || v === null || v === '') { if (optional) return ''; bad(`Falta ${label}.`); }
  if (typeof v !== 'string') bad(`${label} debe ser texto.`);
  return v.trim().slice(0, max);
};
const projectLabel = (p) => (p ? [p.code, p.name].filter(Boolean).join(' · ') : null);

const services = ({ db, user }) => ({
  presupuestos: () => new PresupuestosService(db, user),
  finanzas: () => new FinanzasService(db, user),
  herramientas: () => new HerramientasService(db, user),
  recursos: () => new RecursosService(db, user, (u) => new GanttService(db, u)),
});

// ---------- the tools ----------

async function buscarProyectos(ctx, input) {
  const texto = str(input.texto, 'el texto', { optional: true });
  const all = await services(ctx).presupuestos().projectsList();
  const pool = input.soloAbiertos ? all.filter((p) => p.open) : all;
  const out = (p, extra = {}) => ({ id: p.id, codigo: p.code, nombre: p.name, cliente: p.cliente || null, direccion: p.address || null, municipio: p.municipio || null, estado: p.status || null, abierto: p.open, ...extra });
  if (!texto) return { proyectos: pool.slice(0, 30).map((p) => out(p)), total: pool.length, nota: 'Sin texto: los proyectos más recientes (código más alto primero).' };
  const q = words(texto);
  if (!q.length) bad('Indica alguna palabra del nombre, cliente, dirección o código.');
  const phrase = foldText(texto).trim();
  const scored = pool.map((p) => {
    const hay = foldText([p.code, p.name, p.cliente, p.address, p.municipio].filter(Boolean).join(' '));
    const hits = q.filter((w) => hay.includes(w)).length;
    return { p, hits, score: hits + (hay.includes(phrase) ? q.length : 0) };
  }).filter((s) => s.hits > 0).sort((a, b) => b.score - a.score);
  return {
    proyectos: scored.slice(0, 10).map((s) => out(s.p, { coincidencia: s.hits === q.length ? 'todas las palabras' : `${s.hits} de ${q.length} palabras` })),
    total: scored.length,
    ...(scored.length ? {} : { nota: 'Ningún proyecto coincide. Prueba con otra palabra (cliente, calle, municipio) o sin texto para ver la lista.' }),
  };
}

async function resumenProyecto(ctx, input) {
  const v = await services(ctx).presupuestos().projectView(id(input.proyectoId, 'proyectoId'));
  const k = v.kpis;
  return {
    proyecto: { id: v.project.id, codigo: v.project.code, nombre: v.project.name, cliente: v.project.cliente, direccion: v.project.address, municipio: v.project.municipio, estado: v.project.status, inicio: v.project.startDate, fin: v.project.endDate },
    cifras: {
      obras: k.obras, presupuestos: k.presupuestos,
      aprobado: { numero: k.aprobado.n, baseSinIva: k.aprobado.base, totalConIva: k.aprobado.total },
      enNegociacion: { numero: k.enNegociacion.n, baseSinIva: k.enNegociacion.base, totalConIva: k.enNegociacion.total },
      borradores: k.borradores, rechazados: k.rechazados,
      ejecucion: { importeEjecutado: k.ejecucion.executedAmount, porcentajeEjecucion: k.ejecucion.executionPct, porcentajePresupuestoConsumido: k.ejecucion.consumedPct },
    },
    presupuestos: v.presupuestos.map((r) => ({
      id: r.id, ref: r.ref, titulo: r.title, fase: r.phase, ampliacionDe: r.parent ? r.parent.ref : null,
      cliente: r.client?.name || null, jefe: r.jefe?.name || null, inicio: r.startDate, fin: r.endDate,
      baseSinIva: r.base, totalConIva: r.total,
      ...(r.obra ? { avance: { porcentajeEjecucion: r.obra.executionPct, porcentajeConsumido: r.obra.consumedPct, importeEjecutado: r.obra.executedAmount } } : {}),
    })),
    nota: 'Fases: borrador, pendiente (enviado al cliente), cambios (pide cambios), rechazado, aprobado, en_curso (aprobado y con fecha de inicio). El avance solo existe en obras aprobadas.',
  };
}

async function listarObras(ctx, input) {
  const FASES = ['borrador', 'pendiente', 'cambios', 'rechazado', 'aprobado', 'en_curso'];
  if (input.fase !== undefined && input.fase !== null && !FASES.includes(input.fase)) bad(`fase debe ser una de: ${FASES.join(', ')}.`);
  const texto = str(input.texto, 'el texto', { optional: true });
  const q = words(texto);
  let rows = (await services(ctx).presupuestos().list()).filter((r) => !r.parent);
  if (input.fase) rows = rows.filter((r) => r.phase === input.fase);
  if (q.length) rows = rows.filter((r) => { const hay = foldText([r.ref, r.title, r.address, r.client?.name, r.project?.code, r.project?.name, r.project?.cliente].filter(Boolean).join(' ')); return q.every((w) => hay.includes(w)); });
  return {
    obras: rows.slice(0, 40).map((r) => ({
      id: r.id, ref: r.ref, titulo: r.title, fase: r.phase, cliente: r.client?.name || null, jefe: r.jefe?.name || null,
      proyecto: r.project ? { id: r.project.id, codigo: r.project.code, nombre: r.project.name } : null,
      inicio: r.startDate, totalConIva: r.total,
      ...(r.obra ? { porcentajeEjecucion: r.obra.executionPct, porcentajeConsumido: r.obra.consumedPct } : {}),
    })),
    total: rows.length,
    nota: 'Una obra es el presupuesto principal; sus ampliaciones suman a ella cuando se aprueban. Usa partidas_obra con el id para ver sus partidas y avance.',
  };
}

async function partidasObra(ctx, input) {
  const d = await services(ctx).presupuestos().get(id(input.obraId, 'obraId'));
  const q = words(str(input.texto, 'el texto', { optional: true }));
  const fits = (...parts) => !q.length || q.some((w) => foldText(parts.filter(Boolean).join(' ')).includes(w));
  const lines = [];
  if (d.obra) {
    for (const c of d.obra.chapters) for (const l of c.items) {
      if (!fits(c.name, l.name, l.description, l.code)) continue;
      lines.push({ capitulo: c.name, presupuesto: c.presupuesto.ref + (c.presupuesto.ampliacion ? ' (ampliación)' : ''), codigo: l.code || null, nombre: l.name, unidad: l.unit,
        cantidad: l.quantity, ejecutado: l.executed, porcentajeAvance: l.executionPct, importeSinIva: l.amount,
        ultimoAvance: l.lastDeclared ? { fecha: ymd(l.lastDeclared.at), por: l.lastDeclared.by, nota: l.lastDeclared.note } : null });
    }
  } else {
    for (const c of d.version.chapters || []) for (const l of c.items || []) {
      if (!fits(c.name, l.name, l.description, l.code)) continue;
      lines.push({ capitulo: c.name, codigo: l.code || null, nombre: l.name, unidad: l.unit, cantidad: l.quantity, precioSinIva: l.unitPrice, tipo: l.kind, retirada: !!l.removed });
    }
  }
  return {
    obra: { id: d.id, ref: d.ref, titulo: d.title, fase: d.phase, inicio: d.startDate, fin: d.endDate, proyecto: projectLabel(d.project) },
    ...(d.obra ? { avanceTotal: { porcentajeEjecucion: d.obra.executionPct, porcentajeConsumido: d.obra.consumedPct, importeEjecutado: d.obra.executedAmount, totalConIva: d.obra.total,
      ...(d.obra.discount ? { subtotalSinIva: d.obra.subtotal, descuentoSinIva: d.obra.discount, baseSinIva: d.obra.base, nota: 'Los importes de las partidas son antes del descuento; el total, la base y lo ejecutado ya lo descuentan.' } : {}) } } : { nota: 'Presupuesto todavía no aprobado: son las partidas de su última versión, sin avance.' }),
    partidas: lines.slice(0, 80),
    total: lines.length,
    ...(lines.length > 80 ? { aviso: `Solo se muestran 80 de ${lines.length} partidas: filtra con texto.` } : {}),
  };
}

const TIPOS_REGISTRO = { material: 'material', trabajador: 'trabajador', servicio: 'servicio', cliente: 'cliente', concepto: 'concepto' };
const ESTADO_REGISTRO = { pendiente: 'sin proyecto', asignado: 'imputado', parcial: 'imputado en parte', revision: 'marcado para revisión' };

async function buscarMovimientos(ctx, input) {
  const terminos = Array.isArray(input.terminos) ? input.terminos : typeof input.terminos === 'string' ? [input.terminos] : [];
  if (!terminos.length || terminos.some((t) => typeof t !== 'string')) bad('terminos debe ser una lista de textos a buscar.');
  if (input.tipo !== undefined && input.tipo !== null && !TIPOS_REGISTRO[input.tipo]) bad('tipo debe ser material, trabajador, servicio, cliente o concepto.');
  const projectId = input.proyectoId ? id(input.proyectoId, 'proyectoId') : undefined;
  const r = await services(ctx).finanzas().searchRecords({
    terms: terminos.slice(0, 8).map((t) => t.slice(0, 80)), type: input.tipo || undefined, project: projectId,
    from: date(input.desde, 'desde'), to: date(input.hasta, 'hasta'), limit: 40,
  });
  return {
    terminosBuscados: r.terms,
    encontrados: r.total,
    importeTotal: r.totalImporte,
    movimientos: r.rows.map((x) => ({
      fecha: ymd(x.fecha), tipo: x.type, proveedorOTercero: x.tercero || null, concepto: x.concepto || null,
      cantidad: x.quantity ? `${x.quantity}${x.unidad ? ` ${x.unidad}` : ''}` : null, precioUnitario: x.unit_price || null,
      importe: x.importe, documento: x.numerodocumento || null,
      proyectos: (x.proyectos || []).map((p) => ({ codigo: p.codigo, nombre: p.nombre, importeAsignado: p.importe })),
      imputacion: ESTADO_REGISTRO[x.estado] || x.estado, contabilidad: x.accounting_status === 'approved' ? 'validado' : 'pendiente de validar',
    })),
    ...(r.total > r.rows.length ? { aviso: `Solo se muestran los ${r.rows.length} más recientes de ${r.total}.` } : {}),
    nota: 'Importes con su signo contable: un gasto es negativo, un cobro positivo. Tipos: material (compras y gastos), trabajador (pagos a trabajadores), cliente (cobros), concepto (líneas de factura).',
  };
}

async function costesProyecto(ctx, input) {
  const projectId = id(input.proyectoId, 'proyectoId');
  const fin = services(ctx).finanzas();
  await fin.finance.permission(fin.pool, ctx.user, projectId);
  const [project] = await fin.listProjects({ ids: [projectId], limit: 1 });
  if (!project) bad('Proyecto no encontrado.');
  const f = { project: projectId, from: date(input.desde, 'desde'), to: date(input.hasta, 'hasta') };
  const all = await fin.projectResults({ ...f, sort: 'importe', dir: 'asc', pageSize: 10 });
  const part = async (tipo) => (await fin.projectResults({ ...f, tipo, pageSize: 1 })).totales.costes;
  const [materiales, trabajadores, otros] = await Promise.all([part('materiales'), part('trabajadores'), part('otros')]);
  const cobros = await fin.projectCollections(projectId).catch(() => null);
  return {
    proyecto: { id: project.id, codigo: project.code, nombre: project.label, cliente: project.cliente || null },
    periodo: f.from || f.to ? { desde: f.from || null, hasta: f.to || null } : 'todo',
    costes: all.totales.costes,
    costesPorTipo: { materiales, manoDeObra: trabajadores, otros },
    ingresos: all.totales.ingresos,
    resultado: all.totales.resultado,
    movimientosImputados: all.totales.movimientos,
    mayoresCostes: all.rows.filter((x) => !x.ingreso).map((x) => ({ fecha: ymd(x.fecha), proveedorOTercero: x.tercero, concepto: x.concepto, documento: x.numerodocumento || null, importeAsignado: x.asignado, contabilidad: x.accounting_status === 'approved' ? 'validado' : 'pendiente de validar' })),
    ...(cobros ? { cobradoDelCliente: cobros.cobrado, ingresosRegistradosSinCobrar: cobros.sinCobrar } : {}),
    criterio: 'Igual que «Rentabilidad por proyecto»: cuenta todo lo imputado al proyecto (materiales, mano de obra y otros), validado o no, por la parte asignada a este proyecto. Costes en positivo; resultado = ingresos − costes. «Cobrado» es dinero realmente recibido.',
  };
}

async function resultadosProyectos(ctx, input) {
  const fin = services(ctx).finanzas();
  const r = await fin.projectResults({ from: date(input.desde, 'desde'), to: date(input.hasta, 'hasta'), pageSize: 1 });
  return {
    proyectos: r.proyectos.slice(0, 40).map((p) => ({ id: p.id, codigo: p.code, nombre: p.label, ingresos: p.ingresos, costes: p.costes, resultado: p.resultado, movimientos: p.movimientos })),
    total: r.proyectos.length,
    criterio: 'Rentabilidad por proyecto: ingresos − costes de todo lo imputado a cada proyecto, validado o no. Ordenados de mayor a menor resultado.',
  };
}

async function buscarHerramientas(ctx, input) {
  const texto = str(input.texto, 'el texto', { max: 100 });
  const svc = services(ctx).herramientas();
  let r = await svc.list({ q: texto, estado: input.incluirBajas ? 'baja' : undefined });
  const plain = foldText(texto);
  if (!r.total && plain !== texto.toLowerCase()) r = await svc.list({ q: plain, estado: input.incluirBajas ? 'baja' : undefined });
  const where = (l) => {
    if (!l) return null;
    if (l.hidden) return 'Otra obra (no es de tus proyectos)';
    const p = l.project ? ` — proyecto ${projectLabel(l.project)}` : '';
    return `${l.name || l.kind}${l.kind ? ` (${l.kind})` : ''}${p}`;
  };
  return {
    herramientas: r.herramientas.slice(0, 30).map((h) => ({
      codigo: h.code, nombre: h.name, marcaModelo: [h.brand, h.model].filter(Boolean).join(' ') || null, tipo: h.type?.name || null,
      estado: h.status, condicion: h.condition, ubicacion: where(h.location),
      responsable: h.custodian?.name || null,
      asignadaA: h.assignment?.project ? { proyecto: h.assignment.project.hidden ? 'Otra obra' : projectLabel(h.assignment.project), desde: ymd(h.assignment.since), devolucionPrevista: ymd(h.assignment.expectedReturnOn) } : null,
      trasladoPendiente: h.pending ? { hacia: h.pending.to?.hidden ? 'Otra obra' : h.pending.to?.name, enviado: ymd(h.pending.sentAt) } : null,
      ultimoMovimiento: ymd(h.lastMovementAt), dadaDeBaja: !!h.retiredAt,
    })),
    total: r.total,
    nota: 'La ubicación es donde está físicamente ahora; si hay un traslado pendiente, todavía no ha llegado a su destino.',
  };
}

async function recursosTrabajadores(ctx, input) {
  const q = words(str(input.texto, 'el texto', { optional: true }));
  const r = await services(ctx).recursos().list();
  const list = r.trabajadores.filter((t) => !q.length || q.every((w) => foldText(t.name).includes(w)));
  const ESTADO = { en_obra: 'en obra', reservado: 'reservado para una obra que aún no ha empezado', libre: 'libre', solape: 'en dos obras a la vez' };
  return {
    hoy: r.today,
    resumen: q.length ? undefined : r.resumen,
    trabajadores: list.slice(0, 40).map((t) => ({
      nombre: t.name, puesto: t.puesto || null, activo: t.activo, estado: ESTADO[t.estado] || t.estado,
      obras: t.asignaciones.map((a) => ({ obra: `${a.ref} ${a.title}`, proyecto: projectLabel(a.project), cuadrilla: a.cuadrilla, rol: a.rol, desde: a.desde, hasta: a.hasta, terminada: a.terminada, planificada: a.planificada })),
    })),
    total: list.length,
    nota: 'Las obras de cada trabajador salen de las cuadrillas de la Planificación (Gantt); las fechas son el periodo planificado de la obra.',
  };
}

// MCP-shaped catalogue. `inputSchema` is plain JSON Schema; `run` is ours.
export const HERRAMIENTAS = [
  {
    name: 'buscar_proyectos',
    title: 'Buscar proyectos',
    description: 'Busca proyectos (obras de Gestión financiera) por nombre, cliente, dirección, municipio o código (p. ej. P2026-014), sin distinguir tildes ni mayúsculas. Úsala primero siempre que la pregunta nombre un proyecto, una obra, un cliente o una calle («Casa Marbella», «Concepción Vélez»): devuelve el id que piden las demás herramientas. Sin texto, lista los más recientes.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {
      texto: { type: 'string', description: 'Palabras del nombre, cliente, dirección, municipio o código.' },
      soloAbiertos: { type: 'boolean', description: 'true para excluir proyectos cerrados, terminados o cancelados.' },
    } },
    run: buscarProyectos,
  },
  {
    name: 'resumen_proyecto',
    title: 'Resumen de un proyecto',
    description: 'Datos de un proyecto y sus presupuestos (obras y ampliaciones): fase de cada uno, cliente, jefe de obra, fechas, importes aprobados y en negociación, y avance de ejecución de las obras.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['proyectoId'], properties: {
      proyectoId: { type: 'string', description: 'id del proyecto (de buscar_proyectos).' },
    } },
    run: resumenProyecto,
  },
  {
    name: 'listar_obras',
    title: 'Listar obras',
    description: 'Lista las obras (presupuestos principales) que el usuario puede ver, con su fase, cliente, jefe de obra, proyecto, total y avance. Filtra por fase y/o por texto (título, referencia, cliente, dirección o proyecto).',
    inputSchema: { type: 'object', additionalProperties: false, properties: {
      fase: { type: 'string', enum: ['borrador', 'pendiente', 'cambios', 'rechazado', 'aprobado', 'en_curso'], description: 'en_curso = aprobada y con fecha de inicio.' },
      texto: { type: 'string' },
    } },
    run: listarObras,
  },
  {
    name: 'partidas_obra',
    title: 'Partidas de una obra',
    description: 'Partidas de una obra o presupuesto: en una obra aprobada, cada partida aprobada (también de sus ampliaciones) con cantidad, ejecutado y % de avance; si aún no está aprobada, las partidas de su última versión. Filtra por texto para encontrar una partida concreta (p. ej. «climatización»).',
    inputSchema: { type: 'object', additionalProperties: false, required: ['obraId'], properties: {
      obraId: { type: 'string', description: 'id del presupuesto/obra (de resumen_proyecto o listar_obras), no el del proyecto.' },
      texto: { type: 'string', description: 'Palabras de la partida o del capítulo; basta con que aparezca una.' },
    } },
    run: partidasObra,
  },
  {
    name: 'buscar_movimientos',
    title: 'Buscar compras, pagos y cobros',
    description: 'Busca en la contabilidad de Gestión financiera (compras y gastos de materiales, líneas de facturas de proveedores, pagos de servicios, pagos a trabajadores y cobros de clientes) por proveedor, concepto, número de factura o código de producto, sin distinguir tildes. Pasa varios términos a la vez (basta con que aparezca uno): el nombre corriente, sinónimos, marcas. Cada resultado dice a qué proyectos está imputado. Sirve para saber si se ha comprado o pagado algo y cuándo.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['terminos'], properties: {
      terminos: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 8, description: 'Textos a buscar, p. ej. ["aire acondicionado", "climatizacion", "split", "daikin"].' },
      proyectoId: { type: 'string', description: 'Solo lo imputado a este proyecto (id de buscar_proyectos). Omítelo para buscar en todo.' },
      tipo: { type: 'string', enum: ['material', 'trabajador', 'servicio', 'cliente', 'concepto'], description: 'servicio = pagos de servicios (subcontratas, alquileres, transportes…).' },
      desde: { type: 'string', description: 'AAAA-MM-DD' },
      hasta: { type: 'string', description: 'AAAA-MM-DD' },
    } },
    run: buscarMovimientos,
  },
  {
    name: 'costes_proyecto',
    title: 'Costes e ingresos de un proyecto',
    description: 'Cuánto se lleva gastado e ingresado en un proyecto, con el mismo criterio que «Rentabilidad por proyecto»: costes totales y por tipo (materiales, mano de obra, otros), ingresos, resultado, los mayores costes y lo realmente cobrado del cliente. Opcionalmente entre dos fechas.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['proyectoId'], properties: {
      proyectoId: { type: 'string', description: 'id del proyecto (de buscar_proyectos).' },
      desde: { type: 'string', description: 'AAAA-MM-DD' },
      hasta: { type: 'string', description: 'AAAA-MM-DD' },
    } },
    run: costesProyecto,
  },
  {
    name: 'resultados_proyectos',
    title: 'Rentabilidad de todos los proyectos',
    description: 'Ingresos, costes y resultado de cada proyecto (los que el usuario puede ver), de mayor a menor resultado. Para comparar proyectos o ver los más y menos rentables.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {
      desde: { type: 'string', description: 'AAAA-MM-DD' },
      hasta: { type: 'string', description: 'AAAA-MM-DD' },
    } },
    run: resultadosProyectos,
  },
  {
    name: 'buscar_herramientas',
    title: 'Buscar herramientas',
    description: 'Busca en el inventario de Ledens Tools (máquinas, herramientas, kits) por nombre, código (LED-TOOL-…), marca, modelo o tipo, y dice dónde está cada una ahora (almacén, obra y su proyecto, vehículo, taller), quién la tiene, si está asignada a un proyecto y si hay un traslado pendiente.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['texto'], properties: {
      texto: { type: 'string', description: 'p. ej. «rozadora», «LED-TOOL-000042», «Hilti».' },
      incluirBajas: { type: 'boolean', description: 'true para buscar solo entre las dadas de baja.' },
    } },
    run: buscarHerramientas,
  },
  {
    name: 'recursos_trabajadores',
    title: 'Trabajadores y obras',
    description: 'Trabajadores de la empresa y en qué obras están según las cuadrillas de la Planificación (Gantt): obra, proyecto, rol (oficial/peón), periodo planificado y si están libres, en obra o en dos obras a la vez. Filtra por nombre del trabajador.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {
      texto: { type: 'string', description: 'Nombre o apellido del trabajador.' },
    } },
    run: recursosTrabajadores,
  },
];

const BY_NAME = new Map(HERRAMIENTAS.map((t) => [t.name, t]));
export const toolNames = () => HERRAMIENTAS.map((t) => t.name);

// Tool definitions in the Messages API format (the in-app agent).
export const anthropicTools = () => HERRAMIENTAS.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));

// Tool definitions in MCP's tools/list format (routes/mcp.js).
export const mcpTools = () => HERRAMIENTAS.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: { title: t.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } }));

// Runs one tool as ctx.user. Never throws: { ok: true, result } or { ok: false,
// error } with a message the model (or the MCP client) can act on. Domain
// errors (permissions, not found, invalid input) keep their message; anything
// else is logged and reported generically.
export async function runTool(ctx, name, input) {
  const tool = BY_NAME.get(name);
  if (!tool) return { ok: false, error: `Herramienta desconocida: ${name}` };
  if (!['admin', 'jefe'].includes(ctx.user?.role)) return { ok: false, error: 'Solo el equipo de Ledens puede consultar estos datos.' };
  try {
    return { ok: true, result: await tool.run(ctx, input && typeof input === 'object' && !Array.isArray(input) ? input : {}) };
  } catch (e) {
    const status = Number(e?.status);
    if (status >= 400 && status < 500 || status === 503) return { ok: false, error: CODES[e.message] || e.message || 'Consulta no válida' };
    console.error(`[asistente] ${name}:`, e);
    return { ok: false, error: 'Error interno al consultar los datos.' };
  }
}
