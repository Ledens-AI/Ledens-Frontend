import express, { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { getPool, isDbConfigured } from '../db/pool.js';
import { requireAuth, requireRole } from '../auth/sessions.js';
import { requireSameOrigin } from '../auth/origin.js';
import { HttpError, InmueblesService } from '../marketing/service.js';
import { newToken } from '../marketing/cal.js';
import { ValidationError } from '../marketing/validation.js';
import { PropertiesService } from '../marketing/properties.js';
import { PropertyAssetsService } from '../marketing/assets.js';
import { getInmueblesStorage } from '../marketing/storage.js';
import { limitsFrom, siteUrlFrom } from '../marketing/common.js';
import { renderPageHtml } from '../marketing/seo.js';
import { createInmueblesAdminRouter } from './inmueblesAdmin.js';

// /api/inmuebles — comercialización de inmuebles (ver ledens/backend/INMUEBLES.md).
//   Público (sin sesión, sin devolver datos de otras personas):
//     GET  /catalogo               inmuebles publicados (lista blanca de campos)
//     GET  /catalogo/:slug         ficha pública (un slug anterior devuelve { redirectTo })
//     GET  /media/:id/:variant     fotografía (full | thumb) de un inmueble publicado
//     GET  /documentos/:id         documento público de un inmueble publicado
//     GET  /seo/:slug              HTML con título, Open Graph y JSON-LD al día (ver SEO dinámico)
//     GET  /:slug/estado           ¿admite consultas? ¿hay agenda de visitas?
//     POST /:slug/atribucion       { attribution } → { token } atribución temporal (2 h) de quien va a registrarse o iniciar sesión
//     POST /consultas/estado       { token } → estado de la visita de esa consulta (código con caducidad; heredado)
//   Con cuenta (sesión de cualquier rol; pedir una visita exige registrarse con Google, Microsoft o correo + contraseña):
//     GET  /:slug/mi-consulta      estado de MI consulta y enlace de reserva
//     POST /:slug/llamadas         solicitud de llamada con el propietario (nombre, teléfono con prefijo, idioma, motivo
//                                  opcional; SIN precualificación). Misma verificación del correo que una visita (201 o 202)
//     POST /:slug/consultas        formulario de precualificación. El correo es el de la cuenta. Con el correo verificado
//                                  registra la consulta (201); si no, deja una verificación pendiente (202) y envía un
//                                  código al correo de la cuenta, sin guardar al contacto ni sus consentimientos
//     POST /consultas/verificar-email  { verificationId, code } → consolida (solo la cuenta que pidió el código)
//     POST /consultas/reenviar-codigo  { verificationId } → nuevo código (60 s entre envíos, 3 cada 15 min por correo)
//   Solo administradores (panel «Inmuebles» de /plataforma; datos personales y económicos):
//     GET   /admin/consultas        interesados: filtros, búsqueda, orden y paginación en el servidor
//     GET   /admin/consultas/:id    ficha: contacto, precualificaciones, visitas, estados, atribución, consentimientos
//     PATCH /admin/consultas/:id    cambia el estado comercial y/o la nota interna (auditado)
//     PUT   /admin/consultas/:id/origen   asigna a mano el origen (o vuelve al capturado), con motivo, histórico y auditoría
//     POST  /admin/consultas/:id/consentimientos/:finalidad/retirada   registra una retirada pedida por el interesado
//     GET   /admin/resumen          indicadores de la cabecera (mismos filtros que el listado)
//     GET   /admin/opciones         inmuebles y orígenes para los filtros
//     GET   /admin/visitas          agenda de visitas y llamadas por día (Europe/Madrid); filtros tipo e inmueble
//     PATCH /admin/citas/:id        resultado de una llamada (realizada, no atendida, cancelada) y nota de la cita (auditado)
//     POST  /admin/consultas/:id/invitar-visita   tras una llamada realizada, invita al interesado a concertar la visita
//     GET   /admin/estadisticas     captación: fuentes, modalidades, plazos y consentimientos
//   Administración de fichas (sesión + rol admin + origen; ver inmueblesAdmin.js):
//     /admin/propiedades…, /admin/fotos…, /admin/documentos…, /admin/caracteristicas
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
      ...(err.missing ? { missing: err.missing } : {}),
      ...(err.attemptsLeft !== undefined ? { attemptsLeft: err.attemptsLeft } : {}),
      ...(err.retryAfterSeconds !== undefined ? { retryAfterSeconds: err.retryAfterSeconds } : {}),
    });
  }
  // Nunca se registra el mensaje de error: puede contener valores del formulario.
  console.error('[inmuebles] error interno:', err?.code || err?.name || 'error');
  return res.status(500).json({ error: 'No se pudo completar la solicitud. Inténtalo de nuevo.', code: 'internal' });
}
const wrap = (fn) => async (req, res) => { try { await fn(req, res); } catch (e) { send(res, e); } };

// Un archivo del almacenamiento hacia la respuesta. Nunca se confía en el nombre guardado:
// se sanea y se envía como adjunto, con `nosniff` y sandbox, para que nada se ejecute.
function sendFile(res, f, { cache, attachment = false } = {}) {
  const headers = {
    'Content-Type': f.mime, 'Content-Length': String(f.size), 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
  };
  if (attachment) {
    const name = String(f.name || 'documento').replace(/[^\x20-\x7e]|["\\]/g, '_');
    headers['Content-Disposition'] = `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(f.name || 'documento')}`;
  }
  res.set(headers);
  f.stream.on('error', (e) => { console.error('[inmuebles] stream failed', e.code || e.name); res.destroy(e); });
  f.stream.pipe(res);
}

// Dirección original cuando Azure Static Web Apps reescribe /inmuebles/* hacia /api/inmuebles/seo.
const slugFromHeaders = (req) => {
  for (const h of ['x-ms-original-url', 'x-original-url', 'x-forwarded-uri', 'x-rewrite-url']) {
    const v = req.get(h);
    if (!v) continue;
    try {
      const m = /^\/inmuebles\/([a-z0-9]+(?:-[a-z0-9]+)*)\/?$/.exec(new URL(v, 'https://x.invalid').pathname);
      if (m) return m[1];
    } catch { /* cabecera no válida: se ignora */ }
  }
  return null;
};
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function createInmueblesRouter({
  pool, service, properties, assets, storage, env = process.env, authenticate = requireRole('admin'),
  // Pedir visita exige una cuenta (cualquier rol); es la sesión, no el cuerpo, quien dice quién es el comprador.
  userAuth = requireAuth,
  flowLimiter = limiter(15 * 60_000, 30), consultLimiter = limiter(15 * 60_000, 8), verifyLimiter = limiter(15 * 60_000, 30), resendLimiter = limiter(15 * 60_000, 8),
  origin = process.env.CORS_ORIGIN, fetchShell,
  // Los cambios del panel llevan la cookie de sesión: solo se aceptan desde nuestro propio origen.
  sameOrigin = requireSameOrigin({ origin }), adminLimiter = limiter(60_000, 600),
} = {}) {
  const router = Router();
  let svc = service;
  let props = properties;
  let ast = assets;
  const dbPool = () => {
    if (!pool && !isDbConfigured()) throw new HttpError(503, 'db_unavailable', 'El servicio no está disponible ahora mismo');
    return pool || getPool();
  };
  const getProps = () => props || (props = new PropertiesService(dbPool(), { env }));
  const getAssets = () => ast || (ast = new PropertyAssetsService(dbPool(), { storage: storage === undefined ? getInmueblesStorage() : storage, env }));
  const limits = limitsFrom(env);
  const get = () => {
    if (svc) return svc;
    if (!pool && !isDbConfigured()) throw new HttpError(503, 'db_unavailable', 'El servicio no está disponible ahora mismo');
    svc = new InmueblesService(pool || getPool());
    return svc;
  };
  const read = limiter(60_000, 60);
  const files = limiter(60_000, 600);

  // ── Público: catálogo, archivos y SEO (solo lo publicado) ─────────────────
  router.get('/catalogo', read, wrap(async (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ propiedades: await getProps().publicList() });
  }));
  router.get('/catalogo/:slug', read, wrap(async (req, res) => {
    if (!SLUG.test(req.params.slug)) throw new HttpError(404, 'property_not_found', 'Inmueble no encontrado');
    const out = await getProps().publicBySlug(req.params.slug);
    if (!out) throw new HttpError(404, 'property_not_found', 'Inmueble no encontrado');
    res.set('Cache-Control', 'no-store').json(out);
  }));
  router.get('/media/:id/:variant', files, wrap(async (req, res) => {
    sendFile(res, await getAssets().openPhoto(req.params.id, req.params.variant, { publicOnly: true }), { cache: 'public, max-age=86400' });
  }));
  router.get('/documentos/:id', files, wrap(async (req, res) => {
    sendFile(res, await getAssets().openDocument(req.params.id, { publicOnly: true }), { cache: 'public, max-age=3600', attachment: true });
  }));

  // SEO dinámico: el HTML de la web con el <head> de la ficha ya al día. Se usa de dos formas:
  // a mano (`/seo/<slug>`, para comprobar qué verá un rastreador) o como destino de la
  // regla de reescritura de Static Web Apps `/inmuebles/*` → `/api/inmuebles/seo`, que es
  // opcional y está desactivada de serie (ver INMUEBLES.md, «SEO dinámico»).
  let shell = { html: null, at: 0 };
  const loadShell = async () => {
    if (shell.html && Date.now() - shell.at < 5 * 60_000) return shell.html;
    const html = fetchShell ? await fetchShell() : await (await fetch(`${siteUrlFrom(env)}/index.html`, { signal: AbortSignal.timeout(4000), headers: { accept: 'text/html' } })).text();
    if (typeof html !== 'string' || !html.includes('</head>')) throw new HttpError(502, 'shell_unavailable', 'No se pudo cargar la página base');
    shell = { html, at: Date.now() };
    return html;
  };
  const seoPage = async (req, res, slug) => {
    if (!slug || !SLUG.test(slug)) throw new HttpError(404, 'property_not_found', 'Inmueble no encontrado');
    const out = await getProps().publicBySlug(slug);
    if (out?.redirectTo) return res.redirect(301, `${siteUrlFrom(env)}/inmuebles/${out.redirectTo}`);
    const html = await loadShell();
    res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    if (!out) return res.status(404).send(html);
    const lang = req.query.lang === 'en' || (!req.query.lang && /^en\b/i.test(req.get('accept-language') || '')) ? 'en' : 'es';
    return res.send(renderPageHtml(html, out.property.seo[lang]));
  };
  router.get('/seo', read, wrap((req, res) => seoPage(req, res, slugFromHeaders(req))));
  router.get('/seo/:slug', read, wrap((req, res) => seoPage(req, res, req.params.slug)));

  router.get('/:slug/estado', read, wrap(async (req, res) => {
    if (!SLUG.test(req.params.slug)) throw new HttpError(404, 'property_not_found', 'Inmueble no encontrado');
    res.set('Cache-Control', 'no-store').json(await get().publicState(req.params.slug));
  }));

  // Atribución temporal del que va a crear una cuenta o iniciar sesión para pedir una visita (ver
  // INMUEBLES.md, «Atribución»). Pública (aún no hay sesión) y con origen propio: solo guarda campaña y
  // procedencia, nunca IP, agente ni datos personales. Devuelve un identificador opaco o `token: null`.
  router.post('/:slug/atribucion', flowLimiter, sameOrigin, wrap(async (req, res) => {
    if (!SLUG.test(req.params.slug)) throw new HttpError(404, 'property_not_found', 'Inmueble no encontrado');
    res.set('Cache-Control', 'no-store').json(await get().createAttributionFlow(req.params.slug, req.body));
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

  router.post('/:slug/llamadas', consultLimiter, userAuth, sameOrigin, wrap(async (req, res) => {
    if (!SLUG.test(req.params.slug)) throw new HttpError(404, 'property_not_found', 'Inmueble no encontrado');
    if (typeof req.body?.website === 'string' && req.body.website.trim() !== '') {
      return privateAnswer(res).status(202).json({ verificationId: newToken(), status: 'pending_verification', resendAfterSeconds: 60, codeValidMinutes: 10 });
    }
    const out = await get().createCallRequest(req.params.slug, req.body, req.user);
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

  router.use('/admin', createInmueblesAdminRouter({ props: getProps, assets: getAssets, limits, wrap, sendFile }));

  router.get('/admin/consultas', wrap(async (req, res) => { res.json(await get().adminList(req.query)); }));
  router.get('/admin/resumen', wrap(async (req, res) => { res.json(await get().adminSummary(req.query)); }));
  router.get('/admin/opciones', wrap(async (_req, res) => { res.json(await get().adminOptions()); }));
  router.get('/admin/visitas', wrap(async (req, res) => { res.json(await get().adminVisits(req.query)); }));
  router.get('/admin/estadisticas', wrap(async (req, res) => { res.json(await get().adminStats(req.query)); }));
  router.get('/admin/consultas/:id', wrap(async (req, res) => { res.json(await get().adminDetail(req.params.id)); }));
  router.patch('/admin/consultas/:id', wrap(async (req, res) => {
    res.json(await get().adminSetStatus(req.user, req.params.id, req.body && typeof req.body === 'object' ? req.body : {}));
  }));
  router.patch('/admin/citas/:id', wrap(async (req, res) => {
    res.json(await get().adminSetAppointment(req.user, req.params.id, req.body));
  }));
  router.post('/admin/consultas/:id/invitar-visita', wrap(async (req, res) => {
    res.status(201).json(await get().adminInviteVisit(req.user, req.params.id));
  }));
  router.put('/admin/consultas/:id/origen', wrap(async (req, res) => {
    res.json(await get().adminSetOrigin(req.user, req.params.id, req.body));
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
