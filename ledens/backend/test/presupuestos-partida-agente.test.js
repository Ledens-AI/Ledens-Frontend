import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import fs from 'node:fs/promises';
import { PartidaAgenteService } from '../src/presupuestos/partidaAgente.js';
import { partidaAgenteModel } from '../src/ai/models.js';
import { resetSyncCache } from '../src/presupuestos/materiales.js';

// Agente que crea partidas (src/presupuestos/partidaAgente.js, migration 055). The model is a
// scripted fake (same idea as presupuestos-gantt-agente.test.js): no network, no API key.
// What matters is what the app does around it: only catalogue materials reach the recipe, the
// draft is checked and never touches the base, and `create` re-validates everything.
let db, pool, admin, jefe, cliente, azulejo, adhesivo, jabon;
const migration = (m) => fs.readFile(new URL(`../src/db/migrations/${m}`, import.meta.url), 'utf8');
const svc = (user, anthropic) => new PartidaAgenteService(pool, user, { anthropic });

// A fake client that answers with the given responses in order and records every request body
// (and whether it was streamed: the research is, the duplicate check is not).
function fake(responses) {
  const calls = []; const opts = []; const modes = [];
  const queue = [...responses];
  const answer = async (body, o, mode) => {
    calls.push(JSON.parse(JSON.stringify(body))); opts.push(o); modes.push(mode);
    const next = queue.shift();
    if (!next) throw new Error('no more scripted responses');
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next(body) : next;
  };
  return {
    calls,
    opts,
    modes,
    beta: { messages: {
      create: (body, o) => answer(body, o, 'create'),
      stream: (body, o) => ({ finalMessage: () => answer(body, o, 'stream') }),
    } },
  };
}
const use = (name, input, id = `tu_${name}`) => ({ type: 'tool_use', id, name, input });
const turn = (content, stop_reason = 'tool_use', extra = {}) => ({ content, stop_reason, model: 'claude-opus-5-5', ...extra });

// The check that comes before the research: «no similar partida in the base».
const SIN = () => turn([use('informar_similares', { similares: [] }, 'tu_check')]);

const PROPUESTA = () => ({
  nombre: 'Alicatado de paredes con azulejo porcelánico 60x30', descripcion: 'Suministro y colocación de azulejo porcelánico 60x30 con adhesivo C2 y rejuntado. Incluye cortes y limpieza.',
  unidad: 'm²', categoriaCodigo: 'CAT-002', palabrasClave: ['alicatado', 'azulejo', 'baño'], incluyeMateriales: 'SI',
  precio: { sinIva: 48.5, minimo: 38, maximo: 65, resumen: 'Mediana de tres referencias de Málaga, algo por debajo.', fuentes: [
    { titulo: 'Precio alicatado Málaga', url: 'https://precios.example.es/alicatado-malaga', importe: 52 },
    { titulo: 'Fuente inventada', url: 'https://inventado.example.com/x', importe: 10 }] },
  rendimiento: { cantidad: 9, oficiales: 1, peones: 1, horasJornada: 8, confianza: 'media', fuente: 'Rendimientos habituales de alicatado' },
  materiales: [
    { materialId: azulejo, unidad: 'm²', cantidad: 1, mermaPct: 10 },
    { materialId: adhesivo, unidad: 'kg', cantidad: 5, mermaPct: 0, notas: 'C2' },
    { materialId: '11111111-1111-4111-8111-111111111111', unidad: 'ud', cantidad: 1 },
    { materialId: jabon, unidad: 'l', cantidad: 1 },
  ],
  materialesFaltantes: ['Cruceta de 2 mm'],
  herramientas: [
    { nombre: 'Escalera de tijera', cantidad: 1 }, { nombre: 'Cortadora de azulejos', categoria: 'Corte', cantidad: 1 },
    { nombre: 'Cinta adhesiva', cantidad: 1 }, { nombre: 'Llana dentada', cantidad: 2, notas: 'dos tamaños' },
  ],
  advertencias: ['Precio orientativo'], razonamiento: 'Receta con lo registrado.',
});

before(async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  db = new PGlite();
  pool = { query: (...a) => db.query(...a), connect: async () => ({ query: (...a) => db.query(...a), release() {} }) };
  await db.exec(`CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL, name text, role text NOT NULL,
    email_verified boolean NOT NULL DEFAULT false, access_held boolean NOT NULL DEFAULT false, registered_at timestamptz);
    CREATE TABLE audit_log(id bigint GENERATED ALWAYS AS IDENTITY, at timestamptz NOT NULL DEFAULT now(), actor_id uuid REFERENCES users(id), actor_label text NOT NULL, action text NOT NULL,
      target_id uuid REFERENCES users(id), target_label text, detail text);
    CREATE SCHEMA ledens;
    CREATE TABLE ledens.projects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), project_id text, name text);
    CREATE TABLE ledens.work_categories(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), id_categoria text, name text);
    CREATE TABLE ledens.work_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source_id text, id_partida text, category_id uuid, categoria text, name text,
      definicion_partida text, unit_source text, unit_id uuid, sale_price_including_vat numeric, sale_price_excluding_vat numeric, incluye_materiales text, activa text,
      subcategoria text, palabrasclave text, observacionesagente text, rendimientovalidado text, observacionesplanificacion text,
      rendimientodiariocuadrilla numeric, unidadrendimiento text, cuadrillabase integer, horasjornada numeric, nivelconfianzarendimiento text,
      fuenterendimiento text, fechaestimacionrendimiento date);
    INSERT INTO ledens.work_categories(id_categoria, name) VALUES ('CAT-001','Albañilería'),('CAT-002','Revestimientos');
    INSERT INTO ledens.work_items(id_partida, categoria, name, unit_source, sale_price_including_vat, sale_price_excluding_vat, activa, rendimientodiariocuadrilla) VALUES
      ('PA-001','Revestimientos','Alicatado de paredes con azulejo cerámico','m²', 60.5, 50, 'SI', 10),
      ('PA-002','Albañilería','Tabique de ladrillo hueco doble','m²', 30.25, 25, 'SI', 12);`);
  for (const m of ['020_presupuestos_cliente.sql', '021_presupuestos_precision.sql', '057_presupuesto_elecciones.sql', '023_invitaciones_cliente.sql', '025_presupuestos_dimpartida.sql', '033_presupuestos_proyecto.sql', '041_mantenimientos.sql',
    '044_herramientas.sql', '046_partida_recetas.sql', '048_partidas_eliminadas.sql', '053_presupuestos_descuento.sql', '054_materiales.sql', '058_material_generico.sql', '055_partida_agente.sql', '059_partida_agente_similares.sql']) await db.exec(await migration(m));
  [admin, jefe, cliente] = (await db.query(`INSERT INTO users(email,name,role) VALUES ('a@pa.test','Admin','admin'),('j@pa.test','Jefe','jefe'),('c@pa.test','Cliente','client') RETURNING id,email,name,role`)).rows;
  await db.query(`INSERT INTO inventory.tool_types(name, category, tracking) VALUES ('Escalera de tijera','Acceso','individual'),('Llana dentada','Albañilería','individual'),('Cinta adhesiva','Consumibles','consumible')`);
  const mat = async (code, name, unit, content, net, min, max) => (await db.query(`INSERT INTO materiales(supplier_key, supplier_name, supplier_code, identity, name, purchase_unit, content_qty, content_unit, last_net, min_net, max_net, purchases)
    VALUES ('B1','Obramat',$1,$2,$3,$4,$5,$6,$7,$8,$9,3) RETURNING id`, [code, `codigo:${code}`, name, unit, content ? content[0] : null, content ? content[1] : null, net, min, max])).rows[0].id;
  azulejo = await mat('AZ6030', 'AZULEJO PORCELANICO 60X30 BLANCO', 'caja', [1.44, 'm²'], 28.8, 26, 30); // 20 € / m²
  adhesivo = await mat('CEM25', 'CEMENTO COLA C2 GRIS 25KG', 'saco', [25, 'kg'], 7.5, 7, 8); // 0,30 € / kg
  jabon = await mat('JAB1', 'JABON LIQUIDO 5L', 'ud', null, 9, 9, 9);
});
after(() => db?.close());

test('only an admin, with a configured client, can start it; the text is checked', async () => {
  const ok = fake([]);
  await assert.rejects(svc(jefe, ok).start({ texto: 'Alicatado de paredes' }), { status: 403 });
  await assert.rejects(svc(cliente, ok).start({ texto: 'Alicatado de paredes' }), { status: 403 });
  await assert.rejects(svc(admin, null).start({ texto: 'Alicatado de paredes' }), { status: 503 });
  await assert.rejects(svc(admin, ok).start({ texto: '  ' }), { status: 400 });
  await assert.rejects(svc(admin, ok).start({ texto: 'Alicatado', unidad: 'x'.repeat(30) }), { status: 400 });
  assert.equal(ok.calls.length, 0);
  assert.equal(partidaAgenteModel(), 'claude-haiku-5-5');
});

let draftId;
test('research: catalogue and base tools, web search in Málaga, pause_turn resumed, a draft that saves nothing', async () => {
  resetSyncCache();
  const before = (await db.query('SELECT count(*)::int n FROM ledens.work_items')).rows[0].n;
  const client = fake([
    SIN(),
    turn([use('buscar_partidas_base', { texto: 'alicatado azulejo' }, 'tu_1'), use('buscar_materiales', { texto: 'azulejo 60x30' }, 'tu_2')]),
    turn([{ type: 'server_tool_use', id: 'srv_1', name: 'web_search', input: { query: 'precio alicatado m2 Málaga 2026' } }], 'pause_turn'),
    turn([{ type: 'web_search_tool_result', tool_use_id: 'srv_1', content: [{ type: 'web_search_result', url: 'https://www.precios.example.es/alicatado-malaga/', title: 'Precio alicatado Málaga' }] },
      use('calcular_coste_materiales', { materiales: [{ materialId: azulejo, unidad: 'm²', cantidad: 1, mermaPct: 10 }, { materialId: adhesivo, unidad: 'ud', cantidad: 5 }] }, 'tu_3')]),
    turn([use('proponer_partida', PROPUESTA(), 'tu_4')]),
  ]);
  const s = svc(admin, client);
  const started = await s.start({ texto: 'Alicatado de paredes de baño con azulejo porcelánico 60x30', unidad: 'm²' });
  assert.equal(started.estado, 'trabajando');
  await s.pending;
  const r = await s.get(started.id);
  draftId = r.id;
  assert.equal(r.estado, 'lista', r.error);
  assert.equal((await db.query('SELECT count(*)::int n FROM ledens.work_items')).rows[0].n, before, 'the base is untouched');

  // The check came first: cheap (low effort), no web search, and it saw the closest partidas of the base.
  const check = client.calls[0];
  assert.deepEqual(check.output_config, { effort: 'low' });
  assert.deepEqual(client.opts[0], { timeout: 90000, maxRetries: 0 }, 'the check is short and never retried');
  assert.equal(client.opts[1].timeout, 300000, 'the research keeps its long timeout');
  assert.ok(client.opts[1].signal instanceof AbortSignal, 'and a limit on the whole streamed answer');
  assert.deepEqual(client.modes, ['create', 'stream', 'stream', 'stream', 'stream'], 'the research answers are streamed');
  assert.equal(check.max_tokens, 8000);
  assert.ok(client.calls.slice(1).every((c) => c.max_tokens === 64000), 'room for thinking, web searches and the proposal');
  assert.deepEqual(check.tools.map((t) => t.name), ['buscar_partidas_base', 'informar_similares']);
  assert.match(check.messages[0].content[0].text, /PA-001 · Alicatado de paredes con azulejo cerámico · m²/);

  // What was sent: the model, the web search localised in Málaga, effort and fallbacks, our tools.
  const first = client.calls[1];
  assert.equal(first.model, 'claude-haiku-5-5');
  assert.deepEqual(first.output_config, { effort: 'high' });
  assert.equal(first.fallbacks, undefined);
  const web = first.tools.find((t) => t.name === 'web_search');
  assert.equal(web.type, 'web_search_20260318');
  assert.equal(web.user_location.city, 'Málaga');
  assert.ok(first.tools.some((t) => t.name === 'buscar_materiales') && first.tools.some((t) => t.name === 'proponer_partida'));
  const ctx = first.messages[0].content[0].text;
  assert.match(ctx, /CAT-002 · Revestimientos/);
  assert.match(ctx, /Escalera de tijera — Acceso/);
  assert.doesNotMatch(ctx, /Cinta adhesiva/, 'consumables are not offered as tools');
  assert.match(ctx, /Unidad deseada: m²/);

  // The tool results the model got: the catalogue with ids and net prices, similar partidas of the base.
  const res1 = client.calls[2].messages.at(-1).content;
  const partidas = JSON.parse(res1.find((b) => b.tool_use_id === 'tu_1').content);
  assert.equal(partidas[0].id_partida, 'PA-001');
  const mats = JSON.parse(res1.find((b) => b.tool_use_id === 'tu_2').content);
  assert.equal(mats[0].materialId, azulejo);
  assert.equal(mats[0].ultimoPrecioNetoPorUnidadCompra, 28.8);
  assert.match(mats[0].contenido, /1\.44 m² por caja/);
  // pause_turn: the paused turn goes back as is, with no extra user message.
  assert.equal(client.calls[3].messages.at(-1).role, 'assistant');
  assert.equal(client.calls[3].messages.at(-1).content[0].type, 'server_tool_use');
  const cost = JSON.parse(client.calls[4].messages.at(-1).content[0].content);
  assert.equal(cost.errores.length, 1, 'adhesive measured in ud is refused');
  assert.match(cost.errores[0], /tiene que ser kg o saco|kg/);
  assert.equal(cost.filas[0].costePorUnidadDePartida.net, 22, '1 m² × 1,10 × 20 €');

  // The draft.
  const d = r.borrador;
  assert.equal(d.name, 'Alicatado de paredes con azulejo porcelánico 60x30');
  assert.equal(d.unit, 'm²');
  assert.equal(d.categoryCode, 'CAT-002');
  assert.equal(d.priceInclVat, 58.69, '48,5 € + 21 % IVA');
  assert.equal(d.precio.sinIva, 48.5);
  assert.equal(d.palabrasClave, 'alicatado, azulejo, baño');
  assert.deepEqual(d.materiales.map((m) => m.materialId), [azulejo, adhesivo, jabon].filter((id) => id !== jabon), 'the invented id and the unit that does not fit are left out');
  assert.equal(d.materiales[0].coste.net, 22);
  assert.equal(d.materiales[1].coste.net, 1.5, '5 kg × 0,30 €');
  assert.equal(d.costeMateriales.net, 23.5);
  assert.ok(d.advertencias.some((a) => /no está en el catálogo de Materiales/.test(a)), 'the invented id is explained');
  assert.ok(d.advertencias.some((a) => /JABON LIQUIDO.*tiene que ser ud/.test(a)), 'the unit that does not fit is explained');
  assert.ok(d.advertencias.some((a) => /Alicatado de paredes con azulejo cerámico/.test(a) || /Ya existe/.test(a)) === false, 'PA-001 has another name: no duplicate warning');
  assert.deepEqual(d.herramientas.map((h) => [h.name, h.nueva, h.quantity]), [['Escalera de tijera', false, 1], ['Cortadora de azulejos', true, 1], ['Llana dentada', false, 2]]);
  assert.ok(d.advertencias.some((a) => /Cinta adhesiva es un consumible/.test(a)));
  assert.deepEqual(d.precio.fuentes.map((f) => f.verificada), [true, false], 'only the page seen in the search is verified');
  assert.ok(d.advertencias.some((a) => /fuente/.test(a)));
  assert.equal(d.rendimiento.cantidad, 9);
  assert.equal(d.rendimiento.unidad, 'm²/día');
  assert.deepEqual(d.materialesFaltantes, ['Cruceta de 2 mm']);
  assert.ok(r.pasos.some((p) => p.tipo === 'web' && /Málaga/.test(p.texto)));
  assert.ok(r.pasos.some((p) => /catálogo de Materiales/.test(p.texto)));
  // Own drafts only.
  await assert.rejects(svc(jefe, client).get(draftId), { status: 403 });
  await assert.rejects(svc({ ...admin, id: cliente.id }, client).get(draftId), { status: 404 });
});

test('a price below the cost of the materials is flagged; a text-only answer is pushed once, then fails', async () => {
  const cheap = PROPUESTA(); cheap.precio.sinIva = 10;
  const a = svc(admin, fake([SIN(), turn([use('proponer_partida', cheap)])]));
  const s = await a.start({ texto: 'Alicatado barato' }); await a.pending;
  assert.ok((await a.get(s.id)).borrador.advertencias.some((x) => /no cubre ni el coste de los materiales/.test(x)));

  const idle = fake([SIN(), turn([{ type: 'text', text: 'Creo que…' }], 'end_turn'), turn([{ type: 'text', text: 'No sé' }], 'end_turn')]);
  const b = svc(admin, idle);
  const s2 = await b.start({ texto: 'Algo que no sabe hacer' }); await b.pending;
  const r2 = await b.get(s2.id);
  assert.equal(r2.estado, 'error');
  assert.match(r2.error, /no ha llegado a proponer una partida/);
  assert.match(idle.calls[2].messages.at(-1).content[0].text, /proponer_partida/);
});

test('an answer cut at the output limit is dropped and asked again, shorter, once; a second cut is an error', async () => {
  const cut = () => turn([{ type: 'server_tool_use', id: 'srv_c', name: 'web_search', input: { query: 'precio m2' } },
    { type: 'web_search_tool_result', tool_use_id: 'srv_c', content: [{ type: 'web_search_result', url: 'https://cortada.example.es/precio', title: 'x' }] },
    use('proponer_partida', { nombre: 'Alic' }, 'tu_cut')], 'max_tokens');
  const retry = PROPUESTA(); retry.precio.fuentes = [{ titulo: 'De la respuesta cortada', url: 'https://cortada.example.es/precio', importe: 50 }];
  const once = fake([SIN(), cut(), turn([use('proponer_partida', retry, 'tu_ok')])]);
  const a = svc(admin, once);
  const s = await a.start({ texto: 'Reparación de frente de forjado con armadura vista' }); await a.pending;
  const r = await a.get(s.id);
  assert.equal(r.estado, 'lista', r.error);
  const again = once.calls[2].messages;
  assert.equal(again.length, 1, 'the cut answer is not sent back');
  assert.equal(again[0].content.length, 2);
  assert.match(again[0].content[1].text, /se ha cortado por superar el límite de longitud/);
  assert.deepEqual(r.borrador.precio.fuentes.map((f) => f.verificada), [false], 'a page seen only in the dropped answer is not verified');

  const twice = svc(admin, fake([SIN(), cut(), cut()]));
  const s2 = await twice.start({ texto: 'Reparación de frente de forjado con armadura vista' }); await twice.pending;
  const r2 = await twice.get(s2.id);
  assert.equal(r2.estado, 'error');
  assert.match(r2.error, /superado el límite de longitud/);
  assert.doesNotMatch(r2.error, /descripción más concreta/, 'it no longer blames the description');

  const slow = svc(admin, fake([SIN(), new Anthropic.APIUserAbortError()]));
  const s3 = await slow.start({ texto: 'Reparación de frente de forjado con armadura vista' }); await slow.pending;
  assert.match((await slow.get(s3.id)).error, /no ha terminado a tiempo/);
});

test('the model proposes an invalid partida: it is told so and can fix it; an API failure becomes a clear error', async () => {
  const fixed = fake([SIN(), turn([use('proponer_partida', { nombre: 'X', descripcion: 'd', unidad: 'm²', precio: { sinIva: 0, resumen: 'r' }, razonamiento: 'r' }, 'tu_a')]),
    turn([use('proponer_partida', PROPUESTA(), 'tu_b')])]);
  const a = svc(admin, fixed);
  const s = await a.start({ texto: 'Alicatado de paredes' }); await a.pending;
  assert.equal((await a.get(s.id)).estado, 'lista');
  const err = fixed.calls[2].messages.at(-1).content[0];
  assert.equal(err.is_error, true);
  assert.match(err.content, /precio de venta/);

  const boom = Object.assign(new Error('rate'), { status: 429 });
  const b = svc(admin, fake([SIN(), boom]));
  const s2 = await b.start({ texto: 'Alicatado de paredes' }); await b.pending;
  const r2 = await b.get(s2.id);
  assert.equal(r2.estado, 'error');
  assert.match(r2.error, /saturada/);
  const c = svc(admin, fake([SIN(), turn([{ type: 'text', text: 'no' }], 'refusal')]));
  const s3 = await c.start({ texto: 'Alicatado de paredes' }); await c.pending;
  assert.match((await c.get(s3.id)).error, /no ha podido atender/);
});

test('a run that died with its replica stops showing as working', async () => {
  const s = svc(admin, fake([]));
  const id = (await db.query("INSERT INTO partida_agente_borradores(user_id, request, status, updated_at) VALUES ($1,'x trabajo largo','trabajando', now() - interval '30 minutes') RETURNING id", [admin.id])).rows[0].id;
  const r = await s.get(id);
  assert.equal(r.estado, 'error');
  assert.match(r.error, /interrumpido/);
  // A run that is alive keeps touching its row (the heartbeat), so only a silent one is declared dead.
  const recent = (await db.query("INSERT INTO partida_agente_borradores(user_id, request, status, updated_at) VALUES ($1,'x trabajo en marcha','trabajando', now() - interval '60 seconds') RETURNING id", [admin.id])).rows[0].id;
  assert.equal((await s.get(recent)).estado, 'trabajando');
  const silent = (await db.query("INSERT INTO partida_agente_borradores(user_id, request, status, updated_at) VALUES ($1,'x trabajo parado','trabajando', now() - interval '3 minutes') RETURNING id", [admin.id])).rows[0].id;
  assert.equal((await s.get(silent)).estado, 'error');
  await db.query('DELETE FROM partida_agente_borradores WHERE id=$1', [recent]);
});

test('create: re-validates, adds the partida with its recipe and rendimiento in one transaction', async () => {
  const s = svc(admin, fake([]));
  const d = (await s.get(draftId)).borrador;
  const body = () => ({ ...d, materiales: d.materiales.map((m) => ({ materialId: m.materialId, unit: m.unit, quantity: m.quantity, wastePct: m.wastePct, notes: m.notes })), herramientas: d.herramientas });
  await assert.rejects(svc(jefe, fake([])).create(draftId, body()), { status: 403 });
  await assert.rejects(s.create(draftId, { ...body(), categoryCode: null, newCategoryName: null }), { status: 400 });
  await assert.rejects(s.create(draftId, { ...body(), categoryCode: 'CAT-999' }), { status: 400 });
  await assert.rejects(s.create(draftId, { ...body(), name: '' }), { status: 400 });
  await assert.rejects(s.create(draftId, { ...body(), priceInclVat: 'abc' }), { status: 400 });
  await assert.rejects(s.create(draftId, { ...body(), materiales: [{ materialId: azulejo, unit: 'caja', quantity: 0 }] }), { status: 400 });
  await assert.rejects(s.create(draftId, { ...body(), materiales: [{ materialId: azulejo, unit: 'kg', quantity: 1 }] }), { status: 400 }, 'unit that is neither the purchase unit nor the content');
  await assert.rejects(s.create(draftId, { ...body(), materiales: [{ materialId: '11111111-1111-4111-8111-111111111111', unit: 'ud', quantity: 1 }] }), { status: 400 }, 'not in the catalogue');
  await assert.rejects(s.create(draftId, { ...body(), herramientas: [{ name: 'Cinta adhesiva', quantity: 1 }] }), { status: 400 }, 'a consumable is not a tool');
  await assert.rejects(s.create(draftId, { ...body(), name: 'Alicatado de paredes con azulejo cerámico', unit: 'm²' }), { status: 409 }, 'same name and unit as PA-001');
  assert.equal((await db.query('SELECT count(*)::int n FROM ledens.work_items')).rows[0].n, 2, 'nothing was created by the failures');
  assert.equal((await db.query('SELECT count(*)::int n FROM inventory.tool_types')).rows[0].n, 3);

  // The admin edits the draft: more waste on the tiles, a different price.
  const edited = body();
  edited.materiales[0].wastePct = 12;
  edited.priceInclVat = '60,50';
  const r = await s.create(draftId, edited);
  assert.equal(r.code, 'PA-003');
  assert.equal(r.category, 'CAT-002');
  assert.equal(r.active, true);
  assert.deepEqual(r.avisos, []);
  const w = (await db.query("SELECT * FROM ledens.work_items WHERE id_partida='PA-003'")).rows[0];
  assert.equal(w.name, d.name);
  assert.equal(w.unit_source, 'm²');
  assert.equal(Number(w.sale_price_including_vat), 60.5);
  assert.equal(Number(w.sale_price_excluding_vat), 50);
  assert.equal(w.activa, 'SI');
  assert.equal(w.categoria, 'Revestimientos');
  assert.equal(w.palabrasclave, 'alicatado, azulejo, baño');
  assert.equal(w.rendimientovalidado, 'NO');
  assert.equal(Number(w.rendimientodiariocuadrilla), 9);
  assert.equal(w.unidadrendimiento, 'm²/día');
  assert.equal(w.cuadrillabase, 2, 'a numeric column gets the number of people');
  assert.equal(Number(w.horasjornada), 8);
  assert.equal(w.nivelconfianzarendimiento, 'Media');
  assert.match(w.fuenterendimiento, /sin validar/);
  assert.match(w.observacionesagente, /Creada con el agente de partidas por Admin/);
  assert.match(w.observacionesagente, /https:\/\/precios\.example\.es\/alicatado-malaga/);
  assert.match(w.observacionesplanificacion, /9 m² por jornada de 8 h con 1 oficial \+ 1 peón/);
  // Recipe: materials linked to the catalogue (not free text), tools of the inventory (+ the new type).
  assert.deepEqual(r.receta.materiales.map((m) => [m.materialId, m.unit, m.quantity, m.wastePct, m.name]), [
    [azulejo, 'm²', '1', '12', 'AZULEJO PORCELANICO 60X30 BLANCO'], [adhesivo, 'kg', '5', '0', 'CEMENTO COLA C2 GRIS 25KG']]);
  assert.equal(r.receta.materiales[0].coste.net, 22.4, '1 × 1,12 × 20 €');
  assert.deepEqual(r.receta.herramientas.map((h) => [h.name, h.quantity]).sort(), [['Cortadora de azulejos', 1], ['Escalera de tijera', 1], ['Llana dentada', 2]]);
  assert.equal((await db.query("SELECT count(*)::int n FROM inventory.tool_types WHERE lower(name)='escalera de tijera'")).rows[0].n, 1, 'an existing type is reused');
  assert.equal((await db.query("SELECT category FROM inventory.tool_types WHERE name='Cortadora de azulejos'")).rows[0].category, 'Corte');
  const acts = (await db.query("SELECT action, detail FROM audit_log ORDER BY id")).rows;
  assert.ok(acts.some((a) => a.action === 'Tipo de herramienta creado' && /Cortadora de azulejos/.test(a.detail)));
  const log = acts.find((a) => a.action === 'Partida creada con el agente');
  assert.match(log.detail, /PA-003/); assert.match(log.detail, /2 materiales del catálogo/);
  const row = (await s.get(draftId));
  assert.equal(row.estado, 'creada'); assert.equal(row.codigo, 'PA-003');
  await assert.rejects(s.create(draftId, edited), { status: 409 }, 'a draft is created once');
});

test('create: a new category gets the next CAT-###; a base that refuses the rendimiento columns still gets the partida', async () => {
  const client = fake([SIN(), turn([use('proponer_partida', { ...PROPUESTA(), nombre: 'Rodapié cerámico', unidad: 'ml', categoriaCodigo: null, categoriaNueva: 'Remates', materiales: [], herramientas: [] })])]);
  const s = svc(admin, client);
  const st = await s.start({ texto: 'Rodapié cerámico en baño' }); await s.pending;
  const d = (await s.get(st.id)).borrador;
  assert.equal(d.newCategoryName, 'Remates'); assert.equal(d.categoryCode, null);
  assert.ok(d.advertencias.some((a) => /no tiene ninguno del catálogo/.test(a)));
  await db.exec("ALTER TABLE ledens.work_items ADD CONSTRAINT corta CHECK (fuenterendimiento IS NULL OR length(fuenterendimiento) < 5) NOT VALID");
  const r = await s.create(st.id, { ...d, materiales: [], herramientas: [] });
  await db.exec('ALTER TABLE ledens.work_items DROP CONSTRAINT corta');
  assert.equal(r.code, 'PA-004');
  assert.equal(r.category, 'CAT-003');
  assert.equal(r.avisos.length, 1);
  const w = (await db.query("SELECT * FROM ledens.work_items WHERE id_partida='PA-004'")).rows[0];
  assert.equal(w.categoria, 'Remates');
  assert.equal(w.rendimientodiariocuadrilla, null);
  assert.match(w.observacionesplanificacion, /9 ml por jornada/, 'the estimate is kept in the text');
  assert.equal((await db.query("SELECT count(*)::int n FROM ledens.work_categories WHERE name='Remates'")).rows[0].n, 1);
});

// ── Similar partidas: the admin decides before anything is researched ───────
const SIMILARES = () => turn([use('informar_similares', { similares: [
  { codigo: 'PA-001', parecido: 'muy_parecida', motivo: 'Mismo alicatado; la existente es cerámico y no porcelánico.' },
  { codigo: 'PA-999', parecido: 'igual', motivo: 'Una partida que no existe' },
  { codigo: 'pa-001', parecido: 'igual', motivo: 'repetida' },
] }, 'tu_check')]);

test('a similar partida in the base stops the run before the research and waits for the admin', async () => {
  const before = (await db.query('SELECT count(*)::int n FROM ledens.work_items')).rows[0].n;
  const client = fake([turn([use('buscar_partidas_base', { texto: 'revestimiento cerámico' }, 'tu_s')]), SIMILARES()]);
  const s = svc(admin, client);
  const st = await s.start({ texto: 'Alicatado de paredes de baño con azulejo porcelánico 60x30', unidad: 'm²' });
  await s.pending;
  const r = await s.get(st.id);
  assert.equal(r.estado, 'similares', r.error);
  assert.equal(r.borrador, null, 'nothing was researched');
  assert.equal(client.calls.length, 2, 'only the check ran: no web search was paid for');
  assert.ok(client.calls.every((c) => !c.tools.some((t) => t.name === 'web_search')));
  // The model searched the base with its own words; the result only keeps real partidas, once, with the base's own data.
  assert.equal(JSON.parse(client.calls[1].messages.at(-1).content[0].content)[0].id_partida, 'PA-001');
  assert.equal(r.similares.length, 1, 'an invented code and a repeated one are dropped');
  const x = r.similares[0];
  assert.deepEqual([x.code, x.name, x.unit, x.priceIncl, x.active, x.parecido, x.mismaUnidad], ['PA-001', 'Alicatado de paredes con azulejo cerámico', 'm²', 60.5, true, 'muy_parecida', true]);
  assert.match(x.motivo, /cerámico y no porcelánico/);
  assert.ok(r.pasos.some((p) => /ya tiene una igual o parecida/.test(p.texto)));
  assert.equal((await db.query('SELECT count(*)::int n FROM ledens.work_items')).rows[0].n, before);
  await assert.rejects(s.create(st.id, {}), { status: 409 }, 'it cannot be created while the decision is pending');
});

test('decide: use an existing partida (nothing is created) — only the admin, only once, only one of those shown', async () => {
  const s = svc(admin, fake([SIMILARES()]));
  const st = await s.start({ texto: 'Alicatado de paredes de baño con azulejo porcelánico 60x30' });
  await s.pending;
  await assert.rejects(svc(jefe, fake([])).decide(st.id, { accion: 'existente', code: 'PA-001' }), { status: 403 });
  await assert.rejects(s.decide(st.id, { accion: 'otra' }), { status: 400 });
  await assert.rejects(s.decide(st.id, { accion: 'existente', code: 'PA-002' }), { status: 400 }, 'PA-002 was not offered');
  await assert.rejects(s.decide(st.id, {}), { status: 400 });
  await assert.rejects(s.decide(draftId, { accion: 'nueva' }), { status: 409 }, 'a draft that is not waiting');
  const r = await s.decide(st.id, { accion: 'existente', code: 'pa-001' });
  assert.equal(r.estado, 'existente'); assert.equal(r.existente, 'PA-001');
  await assert.rejects(s.decide(st.id, { accion: 'nueva' }), { status: 409 });
  assert.equal((await s.get(st.id)).existente, 'PA-001');
});

test('decide: create a new one anyway — the research runs, told which partidas exist and that the new one must differ', async () => {
  const total = async () => (await db.query('SELECT count(*)::int n FROM ledens.work_items')).rows[0].n;
  const antes = await total();
  const client = fake([SIMILARES(), turn([use('proponer_partida', { ...PROPUESTA(), nombre: 'Alicatado de paredes con porcelánico rectificado 60x30' }, 'tu_p')])]);
  const s = svc(admin, client);
  const st = await s.start({ texto: 'Alicatado de paredes de baño con azulejo porcelánico 60x30', unidad: 'm²' });
  await s.pending;
  assert.equal((await s.get(st.id)).estado, 'similares');
  const started = await s.decide(st.id, { accion: 'nueva' });
  assert.equal(started.estado, 'trabajando');
  await s.pending;
  const r = await s.get(st.id);
  assert.equal(r.estado, 'lista', r.error);
  assert.equal(client.calls.length, 2, 'the check is not repeated');
  const research = client.calls[1];
  assert.ok(research.tools.some((t) => t.name === 'web_search'));
  assert.match(research.messages[0].content[0].text, /decidido crear una NUEVA igualmente:\nPA-001 · Alicatado de paredes con azulejo cerámico · m² · muy parecida — Mismo alicatado/);
  assert.equal(r.borrador.name, 'Alicatado de paredes con porcelánico rectificado 60x30');
  assert.equal(r.similares.length, 1, 'what was shown stays on record');
  await assert.rejects(s.decide(st.id, { accion: 'nueva' }), { status: 409 });
  assert.equal(await total(), antes, 'a draft only: nothing in the base until the admin creates it');
});

test('if the model cannot do the check, the text similarity still stops an obvious duplicate; an unrelated job goes on', async () => {
  const boom = Object.assign(new Error('rate'), { status: 429 });
  const a = svc(admin, fake([boom]));
  const st = await a.start({ texto: 'Alicatado de paredes con azulejo cerámico', unidad: 'm²' });
  await a.pending;
  const r = await a.get(st.id);
  assert.equal(r.estado, 'similares');
  assert.equal(r.similares[0].code, 'PA-001');
  assert.match(r.similares[0].motivo, /solo por texto/);

  const b = svc(admin, fake([boom, turn([use('proponer_partida', { ...PROPUESTA(), nombre: 'Instalación de placa de inducción', unidad: 'ud' }, 'tu_i')])]));
  const st2 = await b.start({ texto: 'Instalación de placa de inducción' });
  await b.pending;
  assert.equal((await b.get(st2.id)).estado, 'lista');
});
