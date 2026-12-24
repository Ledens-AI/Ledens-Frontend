// /api/reformas — CRM de captación de reformas (ver ledens/backend/REFORMAS.md). Solo administradores:
//   GET   /leads          filtros, búsqueda, orden y paginación en el servidor
//   GET   /leads/:id      ficha: datos, atribución, histórico, posibles repeticiones y presupuesto vinculado
//   PATCH /leads/:id      { status?, ownerId?, nextFollowUp?, presupuestoId?, note?, updatedAt? } (auditado)
//   GET   /resumen        indicadores (mismos filtros)
//   GET   /opciones       municipios, fuentes y responsables
//   GET   /estado         recuentos de avisos y respaldos pendientes, y la última pasada de mantenimiento
//   GET   /presupuestos   presupuestos u obras que se pueden vincular (?q=)
// El alta pública es POST /api/contact (routes/contact.js).
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { getPool, isDbConfigured } from '../db/pool.js';
import { requireRole } from '../auth/sessions.js';
import { requireSameOrigin } from '../auth/origin.js';
import { HttpError } from '../marketing/errors.js';
import * as admin from '../marketing/reformas/admin.js';
import { backlog, lastMaintenance } from '../marketing/reformas/mantenimiento.js';
import { leadsFile } from '../marketing/reformas/importar.js';
import { dbHealth } from '../db/status.js';

const defaultLimiter = () => rateLimit({
  windowMs: 60_000, max: 240, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Demasiadas solicitudes. Inténtalo de nuevo en unos minutos.', code: 'rate_limited' },
});

const wrap = (fn) => async (req, res) => {
  try {
    res.json(await fn(req));
  } catch (e) {
    if (e instanceof HttpError) return res.status(e.status).json({ error: e.message, code: e.code });
    console.error('[reformas] error interno:', e?.code || e?.name || 'error');
    res.status(500).json({ error: 'No se pudo completar la solicitud. Inténtalo de nuevo.', code: 'internal' });
  }
};

export function createReformasRouter({
  env = process.env, pool, now = () => new Date(), authenticate = requireRole('admin'), origin = process.env.CORS_ORIGIN, limiter = defaultLimiter(),
} = {}) {
  const router = Router();
  const db = () => {
    if (pool) return pool;
    if (!isDbConfigured()) throw new HttpError(503, 'db_unavailable', 'El servicio no está disponible ahora mismo');
    return getPool();
  };
  router.use((_req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store, max-age=0', Pragma: 'no-cache', Vary: 'Cookie' });
    next();
  }, authenticate, limiter, requireSameOrigin({ origin }));

  router.get('/leads', wrap((req) => admin.list(db(), req.query, now())));
  router.get('/leads/:id', wrap((req) => admin.detail(db(), req.params.id)));
  router.patch('/leads/:id', wrap((req) => admin.update(db(), req.user, req.params.id, req.body, now())));
  router.get('/resumen', wrap((req) => admin.summary(db(), req.query, now())));
  router.get('/opciones', wrap(() => admin.options(db())));
  router.get('/estado', wrap(async () => ({
    baseDatos: await dbHealth({ pool: db() }), ...await backlog(db(), { file: leadsFile(env) }), ultimaPasada: lastMaintenance(),
  })));
  router.get('/presupuestos', wrap((req) => admin.linkable(db(), req.query)));
  return router;
}
