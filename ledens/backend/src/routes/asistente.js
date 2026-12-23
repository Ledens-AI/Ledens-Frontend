import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { getPool, isDbConfigured } from '../db/pool.js';
import { requireAuth, checkRole } from '../auth/sessions.js';
import { requireSameOrigin } from '../auth/origin.js';
import { AsistenteService } from '../asistente/agente.js';
import { asistenteModel } from '../ai/models.js';
import { agenteFromEnv } from '../presupuestos/agente.js';

// Asistente IA (/api/asistente): the team's chat with the agent that answers
// questions from the platform's data (src/asistente/). Admins and jefes de obra
// only; each person sees only their own conversations, and every tool the
// agent calls runs with that person's permissions. Not available «viewing as»
// someone else: a question is a write (it stores the conversation) and «Ver
// como» is read-only. `authenticate`/`pool`/`anthropic` replace the session
// lookup, the database and the Anthropic client in tests.
export function createAsistenteRouter({ authenticate, pool, anthropic, origin = process.env.CORS_ORIGIN } = {}) {
  const router = Router();
  router.use((_req, res, next) => {
    if (!pool && !isDbConfigured()) return res.status(503).json({ error: 'El asistente no está disponible todavía' });
    next();
  });
  router.use(authenticate || requireAuth);
  router.use((req, res, next) => {
    if (req.get('x-ledens-view-as')) return res.status(403).json({ error: 'El asistente no está disponible en «Ver como»' });
    next();
  });
  router.use(checkRole('admin', 'jefe'));
  router.use(rateLimit({ windowMs: 60 * 1000, max: 120, standardHeaders: true, legacyHeaders: false }));
  router.use(requireSameOrigin({ origin }));

  const agent = anthropic !== undefined ? anthropic : agenteFromEnv();
  const svc = (req) => new AsistenteService(pool || getPool(), req.user, { anthropic: agent });
  const handle = (fn) => async (req, res, next) => {
    try { res.json(await fn(req)); } catch (e) {
      if (e?.status && e.status < 600 && typeof e.message === 'string') return res.status(e.status).json({ error: e.message });
      next(e);
    }
  };
  // Each question can mean several model calls: a tighter limit, per person.
  const askLimit = rateLimit({ windowMs: 60 * 1000, max: 12, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => req.user.id,
    message: { error: 'Demasiadas preguntas seguidas: espera un minuto' } });
  const texto = (req) => (typeof req.body?.texto === 'string' ? req.body.texto : '');

  router.get('/', handle(async (req) => ({ disponible: !!agent, modelo: agent ? asistenteModel() : null, conversaciones: await svc(req).list() })));
  router.get('/conversaciones/:id', handle((req) => svc(req).get(req.params.id)));
  router.post('/conversaciones', askLimit, handle((req) => svc(req).ask({ texto: texto(req) })));
  router.post('/conversaciones/:id/mensajes', askLimit, handle((req) => svc(req).ask({ conversacionId: req.params.id, texto: texto(req) })));
  router.delete('/conversaciones/:id', handle((req) => svc(req).remove(req.params.id)));
  return router;
}
