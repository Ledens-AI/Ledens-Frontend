import express, { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { getPool, isDbConfigured } from '../db/pool.js';
import { requireAuth, checkRole } from '../auth/sessions.js';
import { viewAs } from '../auth/viewAs.js';
import { requireSameOrigin } from '../auth/origin.js';
import { PresupuestosService, PresupuestoError } from '../presupuestos/service.js';
import { pdfDraft, LayoutOcr } from '../presupuestos/pdf.js';
import { translatorFromEnv } from '../presupuestos/translate.js';
import { translateDoc } from '../presupuestos/traducciones.js';
import { PropuestasService } from '../presupuestos/propuestas.js';
import { PartidasService } from '../presupuestos/partidas.js';
import { CostesService } from '../presupuestos/costes.js';
import { RecetasService } from '../presupuestos/recetas.js';
import { PartidaAgenteService } from '../presupuestos/partidaAgente.js';
import { MaterialesService } from '../presupuestos/materiales.js';
import { GanttService } from '../presupuestos/gantt.js';
import { FestivosService } from '../presupuestos/festivos.js';
import { RecursosService } from '../presupuestos/recursos.js';
import { ganttAgenteDraft } from '../presupuestos/ganttAgente.js';
import { agenteFromEnv } from '../presupuestos/agente.js';
import { startAgenteTrabajo, getAgenteTrabajo } from '../presupuestos/agenteTrabajos.js';
import { agenteChat } from '../presupuestos/agenteChat.js';
import { getStorage } from '../obras/storage.js';
import { FacturasService, attachment } from '../facturas/service.js';
import { presupuestoPdf, pdfName } from '../presupuestos/presupuestoPdf.js';

// Presupuestos para clientes y obras en curso (/api/presupuestos). Every role
// reaches it; what each one sees and may do is decided per row in
// PresupuestosService. «Ver como» answers as the viewed user, read-only.
// `authenticate`/`pool` replace the session lookup and the database in tests.
// `ocr` replaces Azure Document Intelligence (DI_ENDPOINT/DI_KEY) and `translator`
// Azure Translator (AZURE_TRANSLATOR_*) in tests; null turns them off.
export function createPresupuestosRouter({ authenticate, findUser, pool, ocr, translator, anthropic, storage, origin = process.env.CORS_ORIGIN } = {}) {
  const router = Router();
  router.use((_req, res, next) => {
    if (!pool && !isDbConfigured()) return res.status(503).json({ error: 'Presupuestos no disponibles todavía' });
    next();
  });
  router.use(authenticate || requireAuth, viewAs({ findUser }), checkRole('admin', 'jefe', 'client'));
  router.use(rateLimit({ windowMs: 60 * 1000, max: 240, standardHeaders: true, legacyHeaders: false }));
  // Writes: our web Origin, or a validated Bearer without Origin (auth/origin.js).
  router.use(requireSameOrigin({ origin }));

  const svc = (req) => new PresupuestosService(pool || getPool(), req.user);
  const translate = translator !== undefined ? translator : translatorFromEnv();
  // The screen's language (X-Ledens-Lang): a presupuesto read in English also
  // carries its chapters, lines and notes in English (presupuestos/traducciones.js).
  const inLang = (req, doc) => (doc?.version?.chapters ? translateDoc(pool || getPool(), translate, doc, req.get('x-ledens-lang')) : doc);
  const handle = (fn) => async (req, res, next) => {
    try { res.json(await inLang(req, await fn(req))); } catch (e) {
      if (e instanceof PresupuestoError) return res.status(e.status).json({ error: e.message });
      next(e);
    }
  };

  router.get('/', handle(async (req) => ({ presupuestos: await svc(req).list() })));
  // A budget PDF read into chapters and lines (text layer, else OCR). Saves nothing.
  const layout = ocr !== undefined ? ocr : process.env.DI_ENDPOINT && process.env.DI_KEY ? new LayoutOcr(process.env.DI_ENDPOINT, process.env.DI_KEY) : null;
  router.post('/pdf', rateLimit({ windowMs: 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false }),
    express.raw({ type: () => true, limit: 20 * 1024 * 1024 }), handle((req) => pdfDraft(req.user, req.body, { ocr: layout, db: pool || getPool(), translator: translate })));
  // A draft generated from the notes/photos/plans of a client visit, matched
  // against the base de partidas the same way a PDF import is. Saves nothing.
  // It works in the background (presupuestos/agenteTrabajos.js): this answers
  // at once with { id, estado } and GET /agente/:tid gives the draft.
  // Body is read raw (any content-type) and parsed here, same trick as /pdf,
  // so the much larger size limit does not go through the app's 64kb JSON cap.
  const agent = anthropic !== undefined ? anthropic : agenteFromEnv();
  router.post('/agente', rateLimit({ windowMs: 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false }),
    // Base64 of 20 MB of files is about 27 MB of body.
    express.raw({ type: () => true, limit: 30 * 1024 * 1024 }), handle(async (req) => {
      let body;
      try { body = JSON.parse(req.body.toString('utf8')); } catch { throw new PresupuestoError(400, 'Cuerpo no válido'); }
      return (await startAgenteTrabajo(req.user, body, { db: pool || getPool(), translator: translate, anthropic: agent })).job;
    }));
  router.get('/agente/:tid', handle((req) => getAgenteTrabajo(req.user, req.params.tid, { db: pool || getPool() })));
  // Admin-only chat: finds the right project, reads its already-uploaded
  // visita files itself (buscar_proyectos/listar_archivos_obra/leer_archivo_obra,
  // over the same obra archivos Blob storage as /api/obras), and only then
  // proposes a draft. Never runs on its own — only on an explicit message.
  const blobStorage = storage !== undefined ? storage : getStorage();
  router.post('/agente/chat', rateLimit({ windowMs: 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false }),
    express.raw({ type: () => true, limit: 2 * 1024 * 1024 }), handle((req) => {
      let body;
      try { body = JSON.parse(req.body.toString('utf8')); } catch { throw new PresupuestoError(400, 'Cuerpo no válido'); }
      return agenteChat(req.user, body, { db: pool || getPool(), translator: translate, anthropic: agent, storage: blobStorage });
    }));
  router.get('/opciones', handle((req) => svc(req).options()));
  // Proposed new partidas for the base (admins decide).
  const propuestas = (req) => new PropuestasService(pool || getPool(), req.user);
  router.get('/propuestas', handle((req) => propuestas(req).list({ status: req.query.estado || 'pending' })));
  router.post('/propuestas/:pid/aprobar', handle((req) => propuestas(req).approve(req.params.pid, req.body || {})));
  router.post('/propuestas/:pid/rechazar', handle((req) => propuestas(req).reject(req.params.pid, req.body || {})));
  // The base de partidas (ledens.work_items): admins read and correct it.
  const partidas = (req) => new PartidasService(pool || getPool(), req.user);
  // Each partida of the page carries its receta (herramientas + materiales, migration 046).
  const recetas = (req) => new RecetasService(pool || getPool(), req.user);
  router.get('/partidas', handle(async (req) => {
    const d = await partidas(req).list({ q: req.query.q, categoria: req.query.categoria, activa: req.query.activa, page: req.query.pagina });
    const r = await recetas(req).forCodes(d.partidas.map((p) => p.values.id_partida));
    for (const p of d.partidas) p.receta = r.get(p.values.id_partida) || null;
    return d;
  }));
  // Search and categories of the base for the budget editor (admin + jefe, read-only).
  router.get('/partidas/buscar', handle((req) => partidas(req).search({ q: req.query.q, limit: req.query.limite })));
  router.get('/partidas/categorias', handle((req) => partidas(req).categories()));
  // Agente que crea partidas (admins; src/presupuestos/partidaAgente.js): investiga en segundo plano
  // (materiales del catálogo, herramientas, precio de mercado en Málaga) y deja un borrador que el
  // administrador revisa; solo «crear» lo añade a la base. Antes de '/partidas/:code/…'.
  const partidaAgente = (req) => new PartidaAgenteService(pool || getPool(), req.user, { anthropic: agent });
  router.post('/partidas/agente', rateLimit({ windowMs: 60 * 1000, max: 6, standardHeaders: true, legacyHeaders: false }), handle((req) => partidaAgente(req).start(req.body || {})));
  router.get('/partidas/agente/:bid', handle((req) => partidaAgente(req).get(req.params.bid)));
  router.post('/partidas/agente/:bid/decidir', rateLimit({ windowMs: 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false }), handle((req) => partidaAgente(req).decide(req.params.bid, req.body || {})));
  router.post('/partidas/agente/:bid/crear', rateLimit({ windowMs: 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false }), handle((req) => partidaAgente(req).create(req.params.bid, req.body || {})));
  // Recetas de las partidas: tools each one requires and materials per unit (admins edit; team reads).
  router.get('/partidas/herramientas-tipos', handle((req) => recetas(req).toolTypes()));
  router.get('/partidas/:code/receta', handle((req) => recetas(req).get(req.params.code)));
  router.post('/partidas/:code/herramientas', handle((req) => recetas(req).addTool(req.params.code, req.body || {})));
  router.patch('/partidas/:code/herramientas/:rid', handle((req) => recetas(req).updateTool(req.params.code, req.params.rid, req.body || {})));
  router.delete('/partidas/:code/herramientas/:rid', handle((req) => recetas(req).removeTool(req.params.code, req.params.rid)));
  router.post('/partidas/:code/materiales', handle((req) => recetas(req).addMaterial(req.params.code, req.body || {})));
  router.patch('/partidas/:code/materiales/:rid', handle((req) => recetas(req).updateMaterial(req.params.code, req.params.rid, req.body || {})));
  router.delete('/partidas/:code/materiales/:rid', handle((req) => recetas(req).removeMaterial(req.params.code, req.params.rid)));
  // Catálogo de materiales (migration 054): what has been bought and segregated from invoices, by the
  // supplier's own code. Team reads (prices only admins), admins correct and resync. Before '/:id'.
  const materiales = (req) => new MaterialesService(pool || getPool(), req.user);
  router.get('/materiales', handle((req) => materiales(req).list({ q: req.query.q, proveedor: req.query.proveedor, pagina: req.query.pagina })));
  router.get('/materiales/buscar', handle((req) => materiales(req).buscar({ q: req.query.q })));
  router.post('/materiales/sincronizar', rateLimit({ windowMs: 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false }), handle((req) => materiales(req).sincronizar()));
  router.get('/materiales/:mid', handle((req) => materiales(req).get(req.params.mid)));
  router.patch('/materiales/:mid', handle((req) => materiales(req).update(req.params.mid, req.body || {})));
  // Estimación de precio de una partida (admins; src/presupuestos/costes.js, migration 056): materiales + herramientas
  // + mano de obra + margen. Solo «aplicar» cambia el precio de la base. Antes de '/partidas/:wid'.
  const costes = (req) => new CostesService(pool || getPool(), req.user);
  router.get('/costes/ajustes', handle((req) => costes(req).getAjustes()));
  router.put('/costes/ajustes', handle((req) => costes(req).updateAjustes(req.body || {})));
  router.put('/costes/herramientas/:tid', handle((req) => costes(req).setTarifa(req.params.tid, req.body || {})));
  router.get('/partidas/:code/estimacion', handle((req) => costes(req).estimar(req.params.code)));
  router.put('/partidas/:code/margen', handle((req) => costes(req).setMargen(req.params.code, req.body || {})));
  router.post('/partidas/:code/estimacion/aplicar', handle((req) => costes(req).aplicar(req.params.code, req.body || {})));
  router.patch('/partidas/:wid', handle((req) => partidas(req).update(req.params.wid, req.body || {})));
  // A project of Gestión financiera with the presupuestos linked to it (team only).
  router.get('/proyectos', handle(async (req) => ({ proyectos: await svc(req).projectsList() })));
  router.get('/proyectos/:projectId', handle((req) => svc(req).projectView(req.params.projectId)));
  // Facturas a clientes of a project (admins; src/facturas/service.js): what the
  // dialog starts from (client data, next number, VAT), issuing one, its PDF.
  const facturas = (req) => new FacturasService(pool || getPool(), req.user);
  router.get('/proyectos/:projectId/facturacion', handle((req) => facturas(req).prepare(req.params.projectId)));
  router.post('/proyectos/:projectId/facturas', rateLimit({ windowMs: 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false }),
    handle(async (req) => ({ factura: await facturas(req).issue(req.params.projectId, req.body || {}) })));
  router.get('/proyectos/:projectId/facturas/:facturaId/pdf', async (req, res, next) => {
    try {
      const { filename, bytes } = await facturas(req).pdf(req.params.projectId, req.params.facturaId);
      res.set({
        'Content-Type': 'application/pdf',
        'Content-Disposition': attachment(filename),
        'Cache-Control': 'private, no-store',
      });
      res.send(Buffer.from(bytes));
    } catch (e) {
      if (e instanceof PresupuestoError) return res.status(e.status).json({ error: e.message });
      next(e);
    }
  });
  // Planificación (Gantt) of a project with an approved presupuesto.
  const gantt =(req) => new GanttService(pool || getPool(), req.user);
  router.get('/proyectos/:projectId/gantt', handle((req) => gantt(req).get(req.params.projectId)));
  // Calendario laboral of the Gantt: festivos of the company (admin) or of a project
  // (admin or the jefe of one of its obras); src/presupuestos/festivos.js.
  const festivos = (req) => new FestivosService(pool || getPool(), req.user, (u) => new GanttService(pool || getPool(), u));
  router.get('/festivos', handle((req) => festivos(req).list({ projectId: req.query.proyecto || null })));
  router.post('/festivos', handle((req) => festivos(req).add(req.body || {})));
  router.post('/festivos/cargar', handle((req) => festivos(req).cargar(req.body || {})));
  router.delete('/festivos/:fid', handle((req) => festivos(req).remove(req.params.fid)));
  // Gestión de recursos: every worker, the obras whose cuadrillas they are in and overlaps (team).
  router.get('/recursos', handle((req) => new RecursosService(pool || getPool(), req.user, (u) => new GanttService(pool || getPool(), u)).list()));
  router.put('/proyectos/:projectId/gantt/obras/:obraId', handle((req) => gantt(req).setCuadrillas(req.params.projectId, req.params.obraId, req.body || {})));
  router.put('/proyectos/:projectId/gantt/:partidaId', handle((req) => gantt(req).update(req.params.projectId, req.params.partidaId, req.body || {})));
  // Several tasks at once — «guardar en bloque» after reviewing the planning
  // agent's suggestions (or any other multi-row edit): one transaction, the
  // whole plan revalidated once, all of it saved or none of it.
  router.put('/proyectos/:projectId/gantt', handle((req) => gantt(req).updateMany(req.params.projectId, req.body?.tasks || [])));
  // The draft of the Gantt: the plan as those changes would leave it, with its
  // limitaciones (e.g. sobreasignación de cuadrillas). Saves nothing.
  router.post('/proyectos/:projectId/gantt/simular', handle((req) => gantt(req).updateMany(req.params.projectId, req.body?.tasks || [], { simular: true })));
  // Suggests predecessors for the tasks that have none yet; never saves them
  // itself (src/presupuestos/ganttAgente.js). Same Anthropic client as /agente.
  router.post('/proyectos/:projectId/gantt/agente', rateLimit({ windowMs: 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false }),
    handle((req) => ganttAgenteDraft(req.user, req.params.projectId, { db: pool || getPool(), anthropic: agent })));
  // Materials and tools its lines need (version on screen, or the whole obra). Team only.
  // The presupuesto as a PDF in Ledens' format, to download and send to the client (the team of the presupuesto).
  // ?lang=en prints it in English: never half translated, since it goes to the client.
  router.get('/:id/pdf', async (req, res, next) => {
    try {
      const doc = await svc(req).forPdf(req.params.id, { versionId: req.query.version || undefined });
      const lang = req.query.lang === 'en' ? 'en' : 'es';
      if (lang === 'en') {
        await translateDoc(pool || getPool(), translate, doc, 'en', { extra: [[doc, 'title'], [doc.parent, 'title']] });
        if (!doc.translation.complete) return res.status(503).json({ error: 'No se pudo traducir el presupuesto al inglés. Inténtalo de nuevo o descárgalo en español.' });
      }
      const bytes = await presupuestoPdf(doc, { lang });
      res.set({
        'Content-Type': 'application/pdf',
        'Content-Disposition': attachment(pdfName(doc, lang)),
        'Cache-Control': 'private, no-store',
      });
      res.send(Buffer.from(bytes));
    } catch (e) {
      if (e instanceof PresupuestoError) return res.status(e.status).json({ error: e.message });
      next(e);
    }
  });
  router.get('/:id/necesidades', handle((req) => recetas(req).necesidades(req.params.id, { versionId: req.query.version || undefined, ambito: req.query.ambito })));
  router.get('/:id', handle((req) => svc(req).get(req.params.id, { versionId: req.query.version || undefined })));
  router.post('/', handle((req) => svc(req).create(req.body || {})));
  router.put('/:id', handle((req) => svc(req).saveDraft(req.params.id, req.body || {})));
  // «Analizar existentes»: a PDF draft against the obra's approved lines (saves nothing).
  router.post('/:id/comparar', handle((req) => svc(req).compareWithObra(req.params.id, req.body || {})));
  // Remove a line of the latest version (draft: deleted; sent: new draft version without it; approved: marked removed).
  router.put('/:id/partidas/:partidaId/materiales', handle((req) => recetas(req).elegirMaterial(req.params.id, req.params.partidaId, req.body || {})));
  router.post('/:id/partidas/:partidaId/eliminar', handle((req) => svc(req).removeLine(req.params.id, req.params.partidaId, req.body || {})));
  // Discount on the total of the latest version (draft: in place; sent: new draft version; approved: admins, with a reason).
  router.put('/:id/descuento', handle((req) => svc(req).setDiscount(req.params.id, req.body || {})));
  router.post('/:id/enviar', handle((req) => svc(req).send(req.params.id)));
  router.post('/:id/aprobar', handle((req) => svc(req).approve(req.params.id, req.body || {})));
  router.post('/:id/aprobar-en-nombre', handle((req) => svc(req).approveOnBehalf(req.params.id, req.body || {})));
  router.post('/:id/cambios', handle((req) => svc(req).requestChanges(req.params.id, req.body || {})));
  router.post('/:id/rechazar', handle((req) => svc(req).reject(req.params.id, req.body || {})));
  router.post('/:id/comentarios', handle((req) => svc(req).comment(req.params.id, req.body || {})));
  router.put('/:id/jefe', handle((req) => svc(req).assignJefe(req.params.id, req.body || {})));
  router.put('/:id/proyecto', handle((req) => svc(req).setProject(req.params.id, req.body || {})));
  router.put('/:id/obra', handle((req) => svc(req).joinObra(req.params.id, req.body || {})));
  router.put('/:id/nombre', handle((req) => svc(req).rename(req.params.id, req.body || {})));
  router.put('/:id/fechas',handle((req) => svc(req).schedule(req.params.id, req.body || {})));
  router.put('/:id/produccion', handle((req) => svc(req).declare(req.params.id, req.body || {})));
  router.use((err, _req, res, next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'El PDF supera el tamaño máximo (20 MB)' });
    next(err);
  });
  return router;
}
