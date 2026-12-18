import express, { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { getPool, isDbConfigured } from '../db/pool.js';
import { requireRole } from '../auth/sessions.js';
import { requireSameOrigin } from '../auth/origin.js';
import { HttpError, InmueblesService } from '../marketing/service.js';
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
//     POST /:slug/consultas        formulario de precualificación → código + enlace de reserva
//     POST /consultas/estado       { token } → estado de la visita de esa consulta
//   Solo administradores (sesión + rol admin + origen; ver inmueblesAdmin.js):
//     GET  /admin/consultas        interesados con su precualificación (datos personales y económicos)
//     PATCH /admin/consultas/:id   cambia el estado comercial
//     /admin/propiedades…, /admin/fotos…, /admin/documentos…, /admin/caracteristicas, /admin/visitas
//   Webhook de Cal.com (cuerpo sin parsear, firma HMAC): ver createInmueblesWebhookRouter.

const limiter = (windowMs, max) => rateLimit({
  windowMs, max, standardHeaders: true, legacyHeaders: false,
  message: { error: 'Demasiadas solicitudes. Inténtalo de nuevo en unos minutos.', code: 'rate_limited' },
});

function send(res, err) {
  if (err instanceof ValidationError) return res.status(400).json({ error: err.message, code: err.code, field: err.field || undefined });
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, code: err.code, ...(err.missing ? { missing: err.missing } : {}) });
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
  pool, service, properties, assets, storage, env = process.env, authenticate = requireRole('admin'), consultLimiter = limiter(15 * 60_000, 8),
  origin = process.env.CORS_ORIGIN, fetchShell,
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

  router.post('/consultas/estado', read, wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await get().inquiryState(req.body?.token));
  }));

  router.post('/:slug/consultas', consultLimiter, wrap(async (req, res) => {
    if (!SLUG.test(req.params.slug)) throw new HttpError(404, 'property_not_found', 'Inmueble no encontrado');
    // Honeypot: un campo que una persona no ve ni rellena. Al bot se le responde «bien» sin guardar nada.
    if (typeof req.body?.website === 'string' && req.body.website.trim() !== '') {
      return res.status(201).json({ token: null, status: 'nuevo_interesado', booking: null });
    }
    res.set('Cache-Control', 'no-store').status(201).json(await get().createInquiry(req.params.slug, req.body));
  }));

  // ── Administración ───────────────────────────────────────────────────────
  // Sesión de administrador + origen propio en las escrituras (como el resto de routers con cookie).
  router.use('/admin', authenticate, requireSameOrigin({ origin }), limiter(60_000, 600));
  router.use('/admin', createInmueblesAdminRouter({ props: getProps, assets: getAssets, limits, wrap, sendFile }));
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
