import express, { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { getPool, isDbConfigured } from '../db/pool.js';
import { requireAuth, requireRole } from '../auth/sessions.js';
import { requireSameOrigin } from '../auth/origin.js';
import { HttpError, InmueblesService } from '../marketing/service.js';
import { newToken } from '../marketing/cal.js';
import { ValidationError } from '../marketing/validation.js';

// /api/inmuebles — comercialización de inmuebles (ver ledens/backend/INMUEBLES.md).
//   Público (sin sesión, sin devolver datos de otras personas):
//     GET  /:slug/estado           ¿admite consultas? ¿hay agenda de visitas?
//     POST /consultas/estado       { token } → estado de la visita de esa consulta (código con caducidad; heredado)
//   Con cuenta (sesión de cualquier rol; pedir una visita exige registrarse con Google, Microsoft o correo + contraseña):
//     GET  /:slug/mi-consulta      estado de MI consulta y enlace de reserva
//     POST /:slug/consultas        formulario de precualificación. El correo es el de la cuenta. Con el correo verificado
//                                  registra la consulta (201); si no, deja una verificación pendiente (202) y envía un
//                                  código al correo de la cuenta, sin guardar al contacto ni sus consentimientos
//     POST /consultas/verificar-email  { verificationId, code } → consolida (solo la cuenta que pidió el código)
//     POST /consultas/reenviar-codigo  { verificationId } → nuevo código (60 s entre envíos, 3 cada 15 min por correo)
//   Solo administradores (panel «Inmuebles» de /plataforma; datos personales y económicos):
//     GET   /admin/consultas        interesados: filtros, búsqueda, orden y paginación en el servidor
//     GET   /admin/consultas/:id    ficha: contacto, precualificaciones, visitas, estados, atribución, consentimientos
//     PATCH /admin/consultas/:id    cambia el estado comercial y/o la nota interna (auditado)
//     POST  /admin/consultas/:id/consentimientos/:finalidad/retirada   registra una retirada pedida por el interesado
//     GET   /admin/resumen          indicadores de la cabecera (mismos filtros que el listado)
//     GET   /admin/opciones         inmuebles y orígenes para los filtros
//     GET   /admin/visitas          agenda de visitas por día (Europe/Madrid)
//     GET   /admin/estadisticas     captación: fuentes, modalidades, plazos y consentimientos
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
  // Pedir visita exige una cuenta (cualquier rol); es la sesión, no el cuerpo, quien dice quién es el comprador.
  userAuth = requireAuth,
  consultLimiter = limiter(15 * 60_000, 8), verifyLimiter = limiter(15 * 60_000, 30), resendLimiter = limiter(15 * 60_000, 8),
  // Los cambios del panel llevan la cookie de sesión: solo se aceptan desde nuestro propio origen.
  sameOrigin = requireSameOrigin(), adminLimiter = limiter(60_000, 240),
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

  // Pedir una visita exige cuenta: sesión (cookie o, en la app, Bearer) y origen propio en cada
  // escritura. El inmueble y su estado público siguen abiertos; solo esto pide cuenta.
  const privateAnswer = (res) => res.set({ 'Cache-Control': 'private, no-store, max-age=0', Vary: 'Cookie' });

  router.get('/:slug/mi-consulta', read, userAuth, wrap(async (req, res) => {
    if (!SLUG.test(req.params.slug)) throw new HttpError(404, 'property_not_found', 'Inmueble no encontrado');
    privateAnswer(res).json(await get().myInquiry(req.params.slug, req.user));
  }));

  router.post('/consultas/verificar-email', verifyLimiter, userAuth, sameOrigin, wrap(async (req, res) => {
    privateAnswer(res).json(await get().verifyEmail(req.body?.verificationId, req.body?.code, req.user));
  }));

  router.post('/consultas/reenviar-codigo', resendLimiter, userAuth, sameOrigin, wrap(async (req, res) => {
    privateAnswer(res).json(await get().resendCode(req.body?.verificationId, req.user));
  }));

  router.post('/:slug/consultas', consultLimiter, userAuth, sameOrigin, wrap(async (req, res) => {
    if (!SLUG.test(req.params.slug)) throw new HttpError(404, 'property_not_found', 'Inmueble no encontrado');
    // Honeypot: un campo que una persona no ve ni rellena. Al bot se le responde igual que a todos, sin guardar ni enviar nada.
    if (typeof req.body?.website === 'string' && req.body.website.trim() !== '') {
      return privateAnswer(res).status(202).json({ verificationId: newToken(), status: 'pending_verification', resendAfterSeconds: 60, codeValidMinutes: 10 });
    }
    const out = await get().createInquiry(req.params.slug, req.body, req.user);
    // 202: falta el código del correo (nada guardado todavía). 201: consulta registrada.
    privateAnswer(res).status(out.status === 'pending_verification' ? 202 : 201).json(out);
  }));

  // ── Administración ───────────────────────────────────────────────────────
  // Todo lo de /admin exige sesión de administrador (comprobado aquí, en el servidor; ocultar
  // el menú en el navegador no protege nada), nunca se guarda en cachés y el origen se
  // comprueba en cada cambio.
  router.use('/admin', (_req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store, max-age=0', Pragma: 'no-cache', Vary: 'Cookie' });
    next();
  }, authenticate, adminLimiter, sameOrigin);

  router.get('/admin/consultas', wrap(async (req, res) => { res.json(await get().adminList(req.query)); }));
  router.get('/admin/resumen', wrap(async (req, res) => { res.json(await get().adminSummary(req.query)); }));
  router.get('/admin/opciones', wrap(async (_req, res) => { res.json(await get().adminOptions()); }));
  router.get('/admin/visitas', wrap(async (req, res) => { res.json(await get().adminVisits(req.query)); }));
  router.get('/admin/estadisticas', wrap(async (req, res) => { res.json(await get().adminStats(req.query)); }));
  router.get('/admin/consultas/:id', wrap(async (req, res) => { res.json(await get().adminDetail(req.params.id)); }));
  router.patch('/admin/consultas/:id', wrap(async (req, res) => {
    res.json(await get().adminSetStatus(req.user, req.params.id, req.body && typeof req.body === 'object' ? req.body : {}));
  }));
  router.post('/admin/consultas/:id/consentimientos/:finalidad/retirada', wrap(async (req, res) => {
    res.status(201).json(await get().adminWithdrawConsent(req.user, req.params.id, req.params.finalidad, req.body?.via));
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
