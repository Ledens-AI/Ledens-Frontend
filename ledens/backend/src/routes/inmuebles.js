import express, { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { getPool, isDbConfigured } from '../db/pool.js';
import { requireRole } from '../auth/sessions.js';
import { HttpError, InmueblesService } from '../marketing/service.js';
import { newToken } from '../marketing/cal.js';
import { ValidationError } from '../marketing/validation.js';

// /api/inmuebles — comercialización de inmuebles (ver ledens/backend/INMUEBLES.md).
//   Público (sin sesión, sin devolver datos de otras personas):
//     GET  /:slug/estado           ¿admite consultas? ¿hay agenda de visitas?
//     POST /:slug/consultas        formulario de precualificación → verificación pendiente (envía un código al correo;
//                                  no guarda al contacto ni sus consentimientos hasta verificarlo)
//     POST /consultas/verificar-email  { verificationId, code } → consolida los datos y devuelve el código de
//                                  la consulta y el enlace de reserva
//     POST /consultas/reenviar-codigo  { verificationId } → nuevo código (60 s entre envíos, 3 cada 15 min por correo)
//     POST /consultas/estado       { token } → estado de la visita de esa consulta (código con caducidad)
//   Solo administradores:
//     GET  /admin/consultas        interesados con su precualificación (datos personales y económicos)
//     PATCH /admin/consultas/:id   cambia el estado comercial
//   Webhook de Cal.com (cuerpo sin parsear, firma HMAC): ver createInmueblesWebhookRouter.

const limiter = (windowMs, max) => rateLimit({
  windowMs, max, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Demasiadas solicitudes. Inténtalo de nuevo en unos minutos.', code: 'rate_limited' },
});

function send(res, err) {
  if (err instanceof ValidationError) return res.status(400).json({ error: err.message, code: err.code, field: err.field || undefined });
  if (err instanceof HttpError) {
    return res.status(err.status).json({
      error: err.message, code: err.code,
      ...(err.attemptsLeft !== undefined ? { attemptsLeft: err.attemptsLeft } : {}),
      ...(err.retryAfterSeconds !== undefined ? { retryAfterSeconds: err.retryAfterSeconds } : {}),
    });
  }
  // Nunca se registra el mensaje de error: puede contener valores del formulario.
  console.error('[inmuebles] error interno:', err?.code || err?.name || 'error');
  return res.status(500).json({ error: 'No se pudo completar la solicitud. Inténtalo de nuevo.', code: 'internal' });
}
const wrap = (fn) => async (req, res) => { try { await fn(req, res); } catch (e) { send(res, e); } };
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function createInmueblesRouter({
  pool, service, authenticate = requireRole('admin'),
  consultLimiter = limiter(15 * 60_000, 8), verifyLimiter = limiter(15 * 60_000, 30), resendLimiter = limiter(15 * 60_000, 8),
} = {}) {
  const router = Router();
  let svc = service;
  const get = () => {
    if (svc) return svc;
    if (!pool && !isDbConfigured()) throw new HttpError(503, 'db_unavailable', 'El servicio no está disponible ahora mismo');
    svc = new InmueblesService(pool || getPool());
    return svc;
  };
  const read = limiter(60_000, 60);

  router.get('/:slug/estado', read, wrap(async (req, res) => {
    if (!SLUG.test(req.params.slug)) throw new HttpError(404, 'property_not_found', 'Inmueble no encontrado');
    res.set('Cache-Control', 'no-store').json(await get().publicState(req.params.slug));
  }));

  router.post('/consultas/estado', read, wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await get().inquiryState(req.body?.token));
  }));

  router.post('/consultas/verificar-email', verifyLimiter, wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await get().verifyEmail(req.body?.verificationId, req.body?.code));
  }));

  router.post('/consultas/reenviar-codigo', resendLimiter, wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await get().resendCode(req.body?.verificationId));
  }));

  router.post('/:slug/consultas', consultLimiter, wrap(async (req, res) => {
    if (!SLUG.test(req.params.slug)) throw new HttpError(404, 'property_not_found', 'Inmueble no encontrado');
    // Honeypot: un campo que una persona no ve ni rellena. Al bot se le responde igual que a todos, sin guardar ni enviar nada.
    if (typeof req.body?.website === 'string' && req.body.website.trim() !== '') {
      return res.status(202).set('Cache-Control', 'no-store').json({ verificationId: newToken(), status: 'pending_verification', resendAfterSeconds: 60, codeValidMinutes: 10 });
    }
    res.set('Cache-Control', 'no-store').status(202).json(await get().createInquiry(req.params.slug, req.body));
  }));

  // ── Administración ───────────────────────────────────────────────────────
  router.use('/admin', authenticate);
  router.get('/admin/consultas', wrap(async (req, res) => {
    const slug = typeof req.query.inmueble === 'string' && SLUG.test(req.query.inmueble) ? req.query.inmueble : null;
    const status = typeof req.query.estado === 'string' ? req.query.estado : null;
    res.set('Cache-Control', 'no-store').json({ consultas: await get().adminList({ slug, status }) });
  }));
  router.patch('/admin/consultas/:id', wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await get().adminSetStatus(req.user, req.params.id, req.body || {}));
  }));

  return router;
}

/**
 * POST /api/inmuebles/webhooks/cal — se monta ANTES de express.json() (la firma se calcula
 * sobre el cuerpo exacto). Apagado (404) mientras no exista CAL_WEBHOOK_SECRET.
 */
export function createInmueblesWebhookRouter({ pool, service, env = process.env } = {}) {
  const router = Router();
  router.post('/cal', limiter(60_000, 120), express.raw({ type: '*/*', limit: '256kb' }), wrap(async (req, res) => {
    if (!env.CAL_WEBHOOK_SECRET) return res.status(404).json({ error: 'No encontrado' });
    if (!isDbConfigured() && !pool && !service) throw new HttpError(503, 'db_unavailable', 'El servicio no está disponible ahora mismo');
    const svc = service || new InmueblesService(pool || getPool(), { env });
    const out = await svc.handleCalWebhook(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), req.get('x-cal-signature-256'));
    res.json({ ok: true, outcome: out.outcome });
  }));
  return router;
}
