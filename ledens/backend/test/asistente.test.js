import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { PresupuestosService } from '../src/presupuestos/service.js';
import { FinanzasService } from '../src/finanzas/service.js';
import { HerramientasService } from '../src/herramientas/service.js';
import { runTool, HERRAMIENTAS, anthropicTools, mcpTools } from '../src/asistente/herramientas.js';
import { AsistenteService, display, echoable } from '../src/asistente/agente.js';
import { createAsistenteRouter } from '../src/routes/asistente.js';
import { createMcpRouter } from '../src/routes/mcp.js';

// Asistente IA (src/asistente/, migration 052) and the MCP server (/api/mcp) on
// PGlite: the shared finance fixture plus the presupuestos, Gantt and Ledens
// Tools migrations, synthetic rows only. Claude is a scripted fake: these tests
// check the tools, the permissions, the stored conversation and the protocol,
// never the model's judgement.
const ORIGIN = 'https://ledens.test';
const migration = (m) => fs.readFile(new URL(`../src/db/migrations/${m}`, import.meta.url), 'utf8');
let db, pool, admin, jefe, cliente, marbella, velez, ajeno, obraMarbella, lineaAire, rozadora, server, base, users;

before(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  db = new PGlite();
  pool = { query: (...a) => db.query(...a), connect: async () => ({ query: (...a) => db.query(...a), release() {} }) };
  await db.exec(await fs.readFile(new URL('./finance-fixture.sql', import.meta.url), 'utf8'));
  await db.exec(`ALTER TABLE users ADD COLUMN name text, ADD COLUMN email_verified boolean NOT NULL DEFAULT false,
      ADD COLUMN access_held boolean NOT NULL DEFAULT false, ADD COLUMN registered_at timestamptz;
    ALTER TABLE audit_log ADD COLUMN at timestamptz NOT NULL DEFAULT now(), ADD COLUMN target_label text;
    ALTER TABLE ledens.projects ADD COLUMN customer_name_source text, ADD COLUMN municipio text;
    CREATE TABLE ledens.project_statuses (id uuid PRIMARY KEY, code text NOT NULL UNIQUE, name text NOT NULL);
    CREATE TABLE ledens.customers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), display_name text NOT NULL);
    CREATE TABLE ledens.work_items (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_partida text, name text, unit_source text, rendimiento_cuadrilla numeric);`);
  for (const m of ['004_invoice_ingestion.sql', '005_bank_bridge.sql', '006_project_finance.sql', '010_finanzas_imputacion.sql', '013_pago_trabajadores.sql',
    '016_cash_movements.sql', '027_transferencias_internas.sql', '028_treasury_movements.sql', '030_efectivo_importado.sql',
    '020_presupuestos_cliente.sql', '021_presupuestos_precision.sql', '057_presupuesto_elecciones.sql', '023_invitaciones_cliente.sql', '025_presupuestos_dimpartida.sql', '033_presupuestos_proyecto.sql',
    '035_gantt_planificacion.sql', '039_gantt_inicio_obra.sql', '040_gantt_duracion_decimal.sql', '042_gantt_cuadrillas.sql', '043_gantt_cuadrilla_miembros.sql',
    '045_gantt_festivos.sql', '044_herramientas.sql', '048_partidas_eliminadas.sql', '053_presupuestos_descuento.sql', '052_asistente_conversaciones.sql']) await db.exec(await migration(m));

  [admin, jefe, cliente] = (await db.query(`INSERT INTO users(email,name,role) VALUES
    ('admin@as.test','Admin','admin'),('jefe@as.test','Jefe Marbella','jefe'),('cliente@as.test','Cliente Ruiz','client') RETURNING id,email,name,role`)).rows;
  users = Object.fromEntries([admin, jefe, cliente].map((u) => [u.id, u]));
  [marbella, velez, ajeno] = (await db.query(`INSERT INTO ledens.projects(project_id,name,address,municipio,customer_name_source) VALUES
    ('P2026-014','Casa Marbella','Calle Sol 4','Marbella','Familia Ruiz'),
    ('P2026-026','Comunidad Concepción Vélez','C/ Concepción 12','Vélez-Málaga','Comunidad Monte Azul'),
    ('P2026-030','Nave Polígono','Polígono 3','Málaga','Otro') RETURNING id`)).rows.map((r) => r.id);

  // The jefe runs the obra of Casa Marbella and may see its finances; nothing of Vélez.
  const P = (u) => new PresupuestosService(pool, u);
  let d = await P(admin).create({ title: 'Reforma Casa Marbella', clientId: cliente.id, jefeId: jefe.id, projectId: marbella, chapters: [
    { name: 'Climatización', items: [{ name: 'Suministro e instalación de aire acondicionado por conductos', unit: 'ud', quantity: '1', unitPrice: '4200' }] },
    { name: 'Pintura', items: [{ name: 'Pintura plástica', unit: 'm2', quantity: '100', unitPrice: '9' }] }] });
  obraMarbella = d.id;
  d = await P(admin).send(obraMarbella);
  await P(cliente).approve(obraMarbella, { versionId: d.version.id });
  d = await P(jefe).schedule(obraMarbella, { startDate: '2026-10-01' });
  lineaAire = d.obra.chapters[0].items[0].id;
  await P(jefe).declare(obraMarbella, { items: [{ partidaId: lineaAire, executed: '0.5', note: 'Máquinas colocadas' }] });
  await db.query('INSERT INTO ledens.finance_project_permissions(user_id,project_id,can_write) VALUES ($1,$2,false)', [jefe.id, marbella]);

  // Purchases: the AC bought for Marbella, a «climatización» line with accents
  // imputed to nobody, and a worker paid on Vélez.
  const fin = new FinanzasService(pool, admin);
  const material = async (description, total, date, projectId) => {
    const id = (await db.query('INSERT INTO ledens.material_expenses(total,description,occurred_on) VALUES ($1,$2,$3) RETURNING id', [total, description, date])).rows[0].id;
    if (projectId) {
      const r = await fin.getRecord('material', id);
      await fin.assign({ type: 'material', id, projectId, version: r.version, requestId: randomUUID(), reason: 'Asignación de prueba' });
    }
    return id;
  };
  await material('Split Daikin aire acondicionado 3x1', -2350.5, '2026-10-12', marbella);
  await material('Cemento cola gris', -80, '2026-10-02', marbella);
  await material('Bomba de calor CLIMATIZACIÓN salón', -990, '2026-11-02', null);
  await material('Pintura plástica blanca', -400, '2026-11-05', velez);
  const worker = (await db.query("INSERT INTO ledens.worker_payments(occurred_on,empleado,amount) VALUES ('2026-11-06','Oficial Pérez',-600) RETURNING id")).rows[0].id;
  const wr = await fin.getRecord('trabajador', worker);
  await fin.assign({ type: 'trabajador', id: worker, projectId: velez, version: wr.version, requestId: randomUUID(), reason: 'Asignación de prueba' });

  // Ledens Tools: the rozadora sits in the obra of Casa Marbella.
  const H = new HerramientasService(pool, admin);
  const tipo = (await H.createType({ name: 'Rozadora', category: 'Corte' })).id;
  rozadora = (await H.create({ typeId: tipo, name: 'Rozadora Hilti DC-SE 20', brand: 'Hilti' })).herramienta;
  const obraLoc = (await db.query("INSERT INTO inventory.locations(kind,name,project_id) VALUES ('obra','Obra Casa Marbella',$1) RETURNING id", [marbella])).rows[0].id;
  await db.query('UPDATE inventory.assets SET location_id=$1 WHERE id=$2', [obraLoc, rozadora.id]);

  // Recursos: a worker in the cuadrilla of the Marbella obra.
  const emp = (await db.query("INSERT INTO ledens.employees(name,activo) VALUES ('Juan Pérez Gómez', true) RETURNING id")).rows[0].id;
  await db.query("INSERT INTO gantt_cuadrilla_miembros(obra_id,cuadrilla,rol,employee_id) VALUES ($1,1,'oficial',$2)", [obraMarbella, emp]);
});
after(async () => { server?.close(); await db?.close(); });

const ctx = (u) => ({ db: pool, user: u });
const ok = async (u, name, input) => { const o = await runTool(ctx(u), name, input); assert.equal(o.ok, true, o.error); return o.result; };

test('catálogo: nueve herramientas, solo lectura, con esquema; el mismo para Claude y para MCP', () => {
  assert.equal(HERRAMIENTAS.length, 9);
  assert.deepEqual(anthropicTools().map((t) => t.name), mcpTools().map((t) => t.name));
  for (const t of mcpTools()) {
    assert.equal(t.annotations.readOnlyHint, true);
    assert.equal(t.inputSchema.type, 'object');
    assert.ok(t.description.length > 40);
  }
});

test('buscar_proyectos: sin tildes ni mayúsculas, y cada jefe solo los suyos', async () => {
  let r = await ok(admin, 'buscar_proyectos', { texto: 'casa marbella' });
  assert.equal(r.proyectos[0].codigo, 'P2026-014');
  assert.equal(r.proyectos[0].coincidencia, 'todas las palabras');
  r = await ok(admin, 'buscar_proyectos', { texto: 'Concepcion Velez' });
  assert.equal(r.proyectos[0].id, velez, 'sin tildes encuentra «Concepción Vélez»');
  r = await ok(admin, 'buscar_proyectos', { texto: 'P2026-030' });
  assert.equal(r.proyectos[0].id, ajeno);
  r = await ok(jefe, 'buscar_proyectos', { texto: 'velez' });
  assert.equal(r.proyectos.length, 0, 'un jefe no ve proyectos ajenos');
  assert.ok(r.nota);
  r = await ok(admin, 'buscar_proyectos', {});
  assert.equal(r.total, 3);
});

test('costes_proyecto: total y desglose como Rentabilidad por proyecto; sin permiso, error claro', async () => {
  let r = await ok(admin, 'costes_proyecto', { proyectoId: velez });
  assert.equal(Number(r.costes), 1000);
  assert.equal(Number(r.costesPorTipo.materiales), 400);
  assert.equal(Number(r.costesPorTipo.manoDeObra), 600);
  assert.equal(r.proyecto.codigo, 'P2026-026');
  assert.match(r.criterio, /Rentabilidad por proyecto/);
  r = await ok(jefe, 'costes_proyecto', { proyectoId: marbella });
  assert.equal(Number(r.costes), 2430.5);
  assert.equal(r.mayoresCostes[0].proveedorOTercero === undefined, false);
  const denied = await runTool(ctx(jefe), 'costes_proyecto', { proyectoId: velez });
  assert.equal(denied.ok, false);
  assert.equal(denied.error, 'No tienes acceso a las finanzas de este proyecto.');
  const bad = await runTool(ctx(admin), 'costes_proyecto', { proyectoId: 'Casa Marbella' });
  assert.match(bad.error, /proyectoId no válido/);
  r = await ok(admin, 'costes_proyecto', { proyectoId: velez, desde: '2026-11-06' });
  assert.equal(Number(r.costes), 600, 'entre fechas');
});

test('buscar_movimientos: varios términos, sin tildes, dice a qué proyecto está imputado', async () => {
  let r = await ok(admin, 'buscar_movimientos', { terminos: ['aire acondicionado', 'split'], proyectoId: marbella });
  assert.equal(r.encontrados, 1);
  assert.equal(r.movimientos[0].fecha, '2026-10-12');
  assert.equal(r.movimientos[0].proyectos[0].codigo, 'P2026-014');
  assert.equal(r.movimientos[0].imputacion, 'imputado');
  r = await ok(admin, 'buscar_movimientos', { terminos: ['climatizacion'] });
  assert.equal(r.encontrados, 1, 'encuentra «CLIMATIZACIÓN» escrito con tilde y mayúsculas');
  assert.equal(r.movimientos[0].proyectos.length, 0);
  assert.equal(r.movimientos[0].imputacion, 'sin proyecto');
  r = await ok(admin, 'buscar_movimientos', { terminos: ['velez'] });
  assert.equal(r.encontrados, 2, 'también busca por el nombre del proyecto');
  r = await ok(jefe, 'buscar_movimientos', { terminos: ['pintura', 'oficial'] });
  assert.equal(r.encontrados, 0, 'el jefe no ve lo imputado a proyectos ajenos');
  r = await ok(admin, 'buscar_movimientos', { terminos: ['100%_\\'] });
  assert.equal(r.encontrados, 0, 'los comodines se buscan como texto');
  const bad = await runTool(ctx(admin), 'buscar_movimientos', { terminos: [] });
  assert.equal(bad.ok, false);
});

test('partidas_obra, resumen_proyecto y listar_obras: avance de la partida de climatización', async () => {
  const p = await ok(admin, 'partidas_obra', { obraId: obraMarbella, texto: 'aire acondicionado' });
  assert.equal(p.partidas.length, 1);
  assert.equal(Number(p.partidas[0].porcentajeAvance), 50);
  assert.equal(p.partidas[0].ultimoAvance.nota, 'Máquinas colocadas');
  const s = await ok(jefe, 'resumen_proyecto', { proyectoId: marbella });
  assert.equal(s.presupuestos[0].fase, 'en_curso');
  assert.equal(s.presupuestos[0].jefe, 'Jefe Marbella');
  const l = await ok(admin, 'listar_obras', { fase: 'en_curso', texto: 'marbella' });
  assert.equal(l.obras.length, 1);
  assert.equal(l.obras[0].proyecto.codigo, 'P2026-014');
  const denied = await runTool(ctx(jefe), 'resumen_proyecto', { proyectoId: velez });
  assert.equal(denied.ok, false);
});

test('buscar_herramientas: dice en qué obra y proyecto está la rozadora', async () => {
  const r = await ok(admin, 'buscar_herramientas', { texto: 'rozadora' });
  assert.equal(r.total, 1);
  assert.equal(r.herramientas[0].codigo, rozadora.code);
  assert.match(r.herramientas[0].ubicacion, /Obra Casa Marbella/);
  assert.match(r.herramientas[0].ubicacion, /P2026-014/);
  assert.equal((await ok(jefe, 'buscar_herramientas', { texto: 'rozadora' })).herramientas[0].ubicacion.includes('Casa Marbella'), true, 'es de su obra');
});

test('recursos_trabajadores: en qué obra está cada trabajador', async () => {
  const r = await ok(jefe, 'recursos_trabajadores', { texto: 'juan perez' });
  assert.equal(r.trabajadores.length, 1);
  assert.match(r.trabajadores[0].obras[0].obra, /Reforma Casa Marbella/);
});

test('solo el equipo: un cliente no consulta nada; una herramienta desconocida es un error', async () => {
  assert.equal((await runTool(ctx(cliente), 'buscar_proyectos', {})).ok, false);
  assert.equal((await runTool(ctx(admin), 'borrar_todo', {})).error, 'Herramienta desconocida: borrar_todo');
});

// ---------- the agent ----------

// A scripted Claude: each call returns the next response and records the request.
function fakeClaude(responses) {
  const calls = [];
  let i = 0;
  return {
    calls,
    beta: { messages: { create: async (body) => {
      calls.push(JSON.parse(JSON.stringify(body)));
      const r = responses[Math.min(i++, responses.length - 1)];
      if (r instanceof Error) throw r;
      return typeof r === 'function' ? r(body) : r;
    } } },
  };
}
const toolUse = (id, name, input, extra = []) => ({ model: 'claude-opus-5-5', stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 5 }, content: [...extra, { type: 'tool_use', id, name, input }] });
const answer = (text, extra = []) => ({ model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 }, content: [...extra, { type: 'text', text }] });
const thinking = { type: 'thinking', thinking: '', signature: 'sig-abc-123' };

test('agente: busca el proyecto, consulta los costes y responde; guarda la conversación', async () => {
  const claude = fakeClaude([
    toolUse('t1', 'buscar_proyectos', { texto: 'Concepción Vélez' }, [thinking]),
    (body) => {
      const results = body.messages.at(-1).content;
      const found = JSON.parse(results[0].content);
      return toolUse('t2', 'costes_proyecto', { proyectoId: found.proyectos[0].id });
    },
    answer('En **P2026-026 Comunidad Concepción Vélez** llevamos **1.000,00 €** de costes.'),
  ]);
  const svc = new AsistenteService(pool, admin, { anthropic: claude, now: () => new Date('2026-11-30T10:00:00Z') });
  const c = await svc.ask({ texto: '¿Cuánto dinero en costes llevamos gastados en el proyecto Concepción Vélez?' });
  assert.equal(c.estado, 'lista');
  assert.equal(c.titulo, '¿Cuánto dinero en costes llevamos gastados en el proyecto Concepción Vélez?');
  assert.equal(c.mensajes.length, 2);
  assert.equal(c.mensajes[1].rol, 'asistente');
  assert.match(c.mensajes[1].texto, /1\.000,00 €/);
  assert.deepEqual(c.mensajes[1].pasos.map((p) => p.herramienta), ['buscar_proyectos', 'costes_proyecto']);

  const first = claude.calls[0];
  assert.equal(first.model, 'claude-haiku-5-5');
  assert.deepEqual(first.output_config, { effort: 'medium' });
  // Haiku 5.5 has no server-side fallback: sending it would be refused.
  assert.equal(first.betas, undefined);
  assert.equal(first.fallbacks, undefined);
  assert.deepEqual(first.cache_control, { type: 'ephemeral' });
  assert.equal(first.tools.length, 9);
  assert.match(first.system[1].text, /lunes, 30 de noviembre de 2026 \(2026-11-30\)/);
  assert.match(first.system[1].text, /administrador/);
  // The tool's real result travelled back to Claude.
  const costes = JSON.parse(claude.calls[2].messages.at(-1).content[0].content);
  assert.equal(Number(costes.costes), 1000);
  const stored = (await db.query('SELECT role, model, usage FROM asistente_mensajes WHERE conversacion_id=$1 ORDER BY seq', [c.id])).rows;
  assert.deepEqual(stored.map((m) => m.role), ['user', 'assistant', 'user', 'assistant', 'user', 'assistant']);
  assert.equal(stored[1].model, 'claude-opus-5-5');

  // A follow-up replays the stored history unchanged (thinking block and signature included).
  const claude2 = fakeClaude([answer('De ellos, 600,00 € son mano de obra.')]);
  const c2 = await new AsistenteService(pool, admin, { anthropic: claude2 }).ask({ conversacionId: c.id, texto: '¿Y cuánto es mano de obra?' });
  assert.equal(c2.mensajes.length, 4);
  const replay = claude2.calls[0].messages;
  assert.equal(replay.length, 7);
  assert.deepEqual(replay[1].content[0], thinking);
  assert.equal(replay[6].content[0].text, '¿Y cuánto es mano de obra?');
  assert.equal((await svc.list())[0].id, c.id);
});

test('agente: los errores de la API, los rechazos y el límite de pasos quedan como respuesta', async () => {
  const limited = Object.assign(new Error('rate'), { status: 429 });
  let c = await new AsistenteService(pool, jefe, { anthropic: fakeClaude([limited]) }).ask({ texto: '¿En qué obra está la rozadora?' });
  assert.equal(c.mensajes[1].error, 'saturado');
  assert.match(c.mensajes[1].texto, /saturado/);
  assert.equal(c.estado, 'lista');

  const claude = fakeClaude([toolUse('r1', 'buscar_herramientas', { texto: 'rozadora' }), answer('La rozadora está en la obra de Casa Marbella.')]);
  c = await new AsistenteService(pool, jefe, { anthropic: claude }).ask({ conversacionId: c.id, texto: 'Inténtalo otra vez' });
  assert.equal(c.mensajes.length, 4);
  assert.match(c.mensajes[3].texto, /Casa Marbella/);
  const result = JSON.parse(claude.calls[1].messages.at(-1).content[0].content);
  assert.match(result.herramientas[0].ubicacion, /Casa Marbella/);
  assert.match(claude.calls[0].system[1].text, /jefe de obra/);

  const refusal = { model: 'claude-opus-5-5', stop_reason: 'refusal', content: [{ type: 'text', text: 'parcial' }, { type: 'tool_use', id: 'x', name: 'buscar_proyectos', input: {} }] };
  c = await new AsistenteService(pool, jefe, { anthropic: fakeClaude([refusal]) }).ask({ texto: 'algo' });
  assert.equal(c.mensajes[1].texto, 'No puedo ayudarte con esa consulta.');
  assert.equal(c.mensajes[1].pasos.length, 0, 'un tool_use cortado no se guarda');

  const loop = fakeClaude([(body) => toolUse(`l${body.messages.length}`, 'buscar_proyectos', { texto: 'marbella' })]);
  c = await new AsistenteService(pool, jefe, { anthropic: loop }).ask({ texto: 'bucle' });
  assert.equal(loop.calls.length, 10);
  assert.equal(c.mensajes[1].error, 'limite');
  assert.equal(c.mensajes[1].pasos.length, 10);

  const failing = fakeClaude([toolUse('e1', 'costes_proyecto', { proyectoId: velez }), answer('No tienes acceso.')]);
  c = await new AsistenteService(pool, jefe, { anthropic: failing }).ask({ texto: 'costes de velez' });
  assert.equal(c.mensajes[1].pasos[0].error, true);
  const toolResult = failing.calls[1].messages.at(-1).content[0];
  assert.equal(toolResult.is_error, true);
  assert.match(toolResult.content, /No tienes acceso a las finanzas/);
});

test('agente: una pregunta a la vez, cada uno sus conversaciones, y se cierra un turno interrumpido', async () => {
  const svc = new AsistenteService(pool, admin, { anthropic: fakeClaude([answer('Hola')]) });
  const c = await svc.ask({ texto: 'Hola' });
  await assert.rejects(new AsistenteService(pool, jefe, { anthropic: fakeClaude([answer('x')]) }).get(c.id), { status: 404 });
  await assert.rejects(new AsistenteService(pool, jefe, { anthropic: fakeClaude([answer('x')]) }).ask({ conversacionId: c.id, texto: 'x' }), { status: 404 });
  await db.query("UPDATE asistente_conversaciones SET estado='respondiendo' WHERE id=$1", [c.id]);
  await assert.rejects(svc.ask({ conversacionId: c.id, texto: 'otra' }), { status: 409 });
  await assert.rejects(svc.remove(c.id), { status: 409 });
  // Stuck for more than 5 minutes (a crashed run, its question stored without an answer): taken over.
  await db.query("UPDATE asistente_conversaciones SET updated_at=now() - interval '10 minutes' WHERE id=$1", [c.id]);
  await db.query(`INSERT INTO asistente_mensajes(conversacion_id,seq,role,content) VALUES ($1,2,'user','[{"type":"text","text":"perdida"}]')`, [c.id]);
  const claude = fakeClaude([answer('Aquí estoy')]);
  const again = await new AsistenteService(pool, admin, { anthropic: claude }).ask({ conversacionId: c.id, texto: '¿Sigues?' });
  assert.equal(again.mensajes[3].error, 'interrumpida');
  assert.deepEqual(claude.calls[0].messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant', 'user']);
  await assert.rejects(svc.ask({ texto: '' }), { status: 400 });
  await assert.rejects(svc.ask({ texto: 'x'.repeat(2001) }), { status: 400 });
  await assert.rejects(new AsistenteService(pool, admin, { anthropic: null }).ask({ texto: 'hola' }), { status: 503 });
  assert.throws(() => new AsistenteService(pool, cliente, {}), { status: 403 });
  assert.deepEqual(await svc.remove(c.id), { ok: true });
  assert.equal((await db.query('SELECT count(*)::int n FROM asistente_mensajes WHERE conversacion_id=$1', [c.id])).rows[0].n, 0);
});

test('echoable y display: frontera de fallback y pasos de cada respuesta', () => {
  const content = [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'tool_use', id: 'a', name: 'x', input: {} },
    { type: 'fallback', from: { model: 'a' }, to: { model: 'b' } }, { type: 'thinking', thinking: '', signature: 't' }, { type: 'text', text: 'ok' }];
  assert.deepEqual(echoable(content).map((b) => b.type), ['fallback', 'thinking', 'text']);
  assert.equal(echoable([{ type: 'text', text: 'x' }]).length, 1);
  const shown = display([
    { role: 'user', content: [{ type: 'text', text: 'pregunta' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Voy a mirar' }, { type: 'tool_use', id: 'u', name: 'buscar_proyectos', input: { texto: 'x' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'u', content: '{}', is_error: true }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Respuesta final' }] },
  ]);
  assert.equal(shown.length, 2);
  assert.equal(shown[1].texto, 'Respuesta final');
  assert.deepEqual(shown[1].pasos.map((p) => [p.titulo, p.error]), [['Buscar proyectos', true]]);
});

// ---------- HTTP: /api/asistente and /api/mcp ----------

const call = (path, { user, method = 'GET', body, headers = {}, transport = 'cookie', origin = ORIGIN } = {}) => fetch(`${base}${path}`, {
  method,
  body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  headers: { ...(origin ? { origin } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(user ? { 'x-test-user': user.id, 'x-test-transport': transport } : {}), ...headers },
});
const json = async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) });

test('rutas: /api/asistente y /api/mcp', async (t) => {
  const authenticate = (req, res, next) => {
    const u = users[req.get('x-test-user')];
    if (!u) return res.status(401).json({ error: 'No autenticado' });
    req.user = { ...u }; req.authTransport = req.get('x-test-transport'); next();
  };
  const claude = fakeClaude([answer('Hola, ¿en qué te ayudo?')]);
  const app = express();
  app.use('/api/mcp', createMcpRouter({ pool, authenticate, enabled: true, origin: ORIGIN }));
  app.use('/api/mcp-off', createMcpRouter({ pool, authenticate, enabled: false, origin: ORIGIN }));
  app.use(express.json({ limit: '64kb' }));
  app.use('/api/asistente', createAsistenteRouter({ pool, authenticate, anthropic: claude, origin: ORIGIN }));
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}/api`;

  await t.test('asistente', async () => {
    let r = await json(await call('/asistente', { user: jefe }));
    assert.equal(r.status, 200);
    assert.equal(r.body.disponible, true);
    assert.equal(r.body.modelo, 'claude-haiku-5-5');
    r = await json(await call('/asistente/conversaciones', { user: jefe, method: 'POST', body: { texto: 'Hola' } }));
    assert.equal(r.status, 200);
    assert.equal(r.body.mensajes[1].texto, 'Hola, ¿en qué te ayudo?');
    assert.equal((await call(`/asistente/conversaciones/${r.body.id}`, { user: jefe })).status, 200);
    assert.equal((await call(`/asistente/conversaciones/${r.body.id}`, { user: admin })).status, 404);
    assert.equal((await call('/asistente', { user: cliente })).status, 403);
    assert.equal((await call('/asistente')).status, 401);
    assert.equal((await call('/asistente', { user: admin, headers: { 'x-ledens-view-as': jefe.id } })).status, 403);
    assert.equal((await call('/asistente/conversaciones', { user: jefe, method: 'POST', body: { texto: 'x' }, origin: 'https://evil.test' })).status, 403);
    assert.equal((await call(`/asistente/conversaciones/${r.body.id}`, { user: jefe, method: 'DELETE' })).status, 200);
  });

  await t.test('mcp', async () => {
    const rpc = (method, params, { user = jefe, id = 1, ...o } = {}) => call('/mcp', { user, transport: 'bearer', origin: null, method: 'POST', body: { jsonrpc: '2.0', id, method, params }, ...o });
    assert.equal((await call('/mcp-off', { user: jefe, transport: 'bearer', origin: null, method: 'POST', body: {} })).status, 404);
    assert.equal((await rpc('ping', {}, { transport: 'cookie' })).status, 401, 'una cookie no basta');
    assert.equal((await rpc('ping', {}, { user: cliente })).status, 403);
    assert.equal((await rpc('ping', {}, { origin: 'https://evil.test' })).status, 403, 'protección DNS rebinding');

    let r = await json(await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '9.9' } }));
    assert.equal(r.body.result.protocolVersion, '2025-06-18');
    assert.equal(r.body.result.serverInfo.name, 'ledens');
    assert.deepEqual(r.body.result.capabilities, { tools: { listChanged: false } });
    assert.equal((await db.query("SELECT detail FROM audit_log WHERE action='Conexión MCP' ORDER BY id DESC LIMIT 1")).rows[0].detail, 'Cliente: claude-code 9.9');
    r = await json(await rpc('initialize', { protocolVersion: '1999-01-01' }));
    assert.equal(r.body.result.protocolVersion, '2025-11-25');
    assert.equal((await call('/mcp', { user: jefe, transport: 'bearer', origin: null, method: 'POST', body: { jsonrpc: '2.0', method: 'notifications/initialized' } })).status, 202);

    r = await json(await rpc('tools/list', {}, { headers: { 'mcp-protocol-version': '2025-06-18' } }));
    assert.equal(r.body.result.tools.length, 9);
    r = await json(await rpc('tools/call', { name: 'buscar_herramientas', arguments: { texto: 'rozadora' } }));
    assert.equal(r.body.result.isError, false);
    assert.match(r.body.result.structuredContent.herramientas[0].ubicacion, /Casa Marbella/);
    assert.match(r.body.result.content[0].text, /Rozadora Hilti/);
    r = await json(await rpc('tools/call', { name: 'costes_proyecto', arguments: { proyectoId: velez } }));
    assert.equal(r.body.result.isError, true, 'con los permisos del usuario del token');
    r = await json(await rpc('tools/call', { name: 'borrar_todo', arguments: {} }));
    assert.equal(r.body.error.code, -32602);
    r = await json(await rpc('resources/list', {}));
    assert.equal(r.body.error.code, -32601);
    assert.equal((await rpc('ping', {}, { headers: { 'mcp-protocol-version': '2000-01-01' } })).status, 400);
    r = await json(await call('/mcp', { user: jefe, transport: 'bearer', origin: null, method: 'POST', body: '{nope', headers: {} }));
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, -32700);
    assert.equal((await call('/mcp', { user: jefe, transport: 'bearer', origin: null })).status, 405);
  });
});
