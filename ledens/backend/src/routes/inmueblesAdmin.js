import express, { Router } from 'express';
import { ImageError } from '../marketing/images.js';
import { HttpError } from '../marketing/common.js';

// /api/inmuebles/admin/* — gestión de inmuebles (solo administradores; el router padre ya
// aplica sesión + rol + comprobación de origen). Subidas: el archivo va como cuerpo en bruto
// (application/octet-stream) y sus metadatos en cabeceras con la URL codificada, igual que
// las fotos de obra, de modo que no hace falta un analizador multipart.
//
//   GET    /propiedades?estado=&q=                   listado con contadores
//   POST   /propiedades                              { fields } → borrador nuevo
//   GET    /propiedades/:id                          ficha, fotos, documentos, completitud
//   PATCH  /propiedades/:id                          { version, fields, featureKeys }
//   DELETE /propiedades/:id                          solo borradores sin actividad
//   POST   /propiedades/:id/estado                   { to, version, confirmPhotos }
//   GET    /propiedades/:id/vista-previa             ficha como la vería un visitante
//   GET|PUT /propiedades/:id/privado                 sección G
//   POST   /propiedades/:id/fotos                    archivo (X-Archivo-Nombre, X-Foto-Habitacion)
//   PUT    /propiedades/:id/fotos/orden              { ids }
//   PATCH|DELETE /fotos/:fid · POST /fotos/:fid/portada · GET /fotos/:fid/:variant
//   POST   /propiedades/:id/documentos               archivo (X-Documento = JSON, X-Archivo-Nombre)
//   POST   /propiedades/:id/documentos/enlace        { type, title, url, … }
//   PUT    /propiedades/:id/documentos/orden         { ids }
//   PATCH|DELETE /documentos/:did · GET /documentos/:did/archivo
//   GET|POST /caracteristicas · PATCH /caracteristicas/:key
//   GET    /visitas?inmueble=&estado=&desde=&hasta=
export function createInmueblesAdminRouter({ props, assets, limits, wrap, sendFile }) {
  const router = Router();
  const raw = express.raw({ type: () => true, limit: Math.max(limits.photoBytes, limits.docBytes) + 1024 });
  const header = (req, name) => {
    const v = req.get(name);
    if (!v) return undefined;
    try { return decodeURIComponent(v); } catch { throw new HttpError(400, 'header_invalid', 'Cabecera no válida'); }
  };
  const json = (req, name) => {
    const v = header(req, name);
    if (!v) return {};
    try { const o = JSON.parse(v); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch { throw new HttpError(400, 'header_invalid', 'Cabecera no válida'); }
  };
  const ok = (res, body, status = 200) => res.set('Cache-Control', 'no-store').status(status).json(body);
  const user = (req) => req.user;

  router.get('/propiedades', wrap(async (req, res) => ok(res, { propiedades: await props().list({ status: typeof req.query.estado === 'string' ? req.query.estado : null, q: typeof req.query.q === 'string' ? req.query.q : null }) })));
  router.post('/propiedades', wrap(async (req, res) => ok(res, await props().create(user(req), req.body || {}), 201)));
  router.get('/propiedades/:id', wrap(async (req, res) => ok(res, await props().get(req.params.id))));
  router.patch('/propiedades/:id', wrap(async (req, res) => ok(res, await props().update(user(req), req.params.id, req.body))));
  router.delete('/propiedades/:id', wrap(async (req, res) => ok(res, await props().remove(user(req), req.params.id, assets().storage))));
  router.post('/propiedades/:id/estado', wrap(async (req, res) => ok(res, await props().setStatus(user(req), req.params.id, req.body || {}))));
  router.get('/propiedades/:id/vista-previa', wrap(async (req, res) => ok(res, await props().preview(req.params.id))));
  router.get('/propiedades/:id/privado', wrap(async (req, res) => ok(res, await props().getPrivate(req.params.id))));
  router.put('/propiedades/:id/privado', wrap(async (req, res) => ok(res, await props().setPrivate(user(req), req.params.id, req.body))));

  // Fotografías
  router.post('/propiedades/:id/fotos', raw, wrap(async (req, res) => ok(res, await assets().addPhoto(user(req), req.params.id, req.body, {
    filename: header(req, 'x-archivo-nombre'), room: req.get('x-foto-habitacion') || undefined,
  }), 201)));
  router.put('/propiedades/:id/fotos/orden', wrap(async (req, res) => ok(res, { order: await assets().reorderPhotos(user(req), req.params.id, req.body?.ids) })));
  router.patch('/fotos/:fid', wrap(async (req, res) => ok(res, await assets().updatePhoto(user(req), req.params.fid, req.body || {}))));
  router.post('/fotos/:fid/portada', wrap(async (req, res) => ok(res, { order: await assets().setCover(user(req), req.params.fid) })));
  router.delete('/fotos/:fid', wrap(async (req, res) => ok(res, await assets().removePhoto(user(req), req.params.fid))));
  router.get('/fotos/:fid/:variant', wrap(async (req, res) => sendFile(res, await assets().openPhoto(req.params.fid, req.params.variant, { publicOnly: false }), { cache: 'private, max-age=3600' })));

  // Documentos, planos, vídeos y visitas virtuales
  router.post('/propiedades/:id/documentos', raw, wrap(async (req, res) => ok(res, await assets().addDocumentFile(user(req), req.params.id, req.body, json(req, 'x-documento'), header(req, 'x-archivo-nombre')), 201)));
  router.post('/propiedades/:id/documentos/enlace', wrap(async (req, res) => ok(res, await assets().addDocumentLink(user(req), req.params.id, req.body || {}), 201)));
  router.put('/propiedades/:id/documentos/orden', wrap(async (req, res) => ok(res, { order: await assets().reorderDocuments(user(req), req.params.id, req.body?.ids) })));
  router.patch('/documentos/:did', wrap(async (req, res) => ok(res, await assets().updateDocument(user(req), req.params.did, req.body || {}))));
  router.delete('/documentos/:did', wrap(async (req, res) => ok(res, await assets().removeDocument(user(req), req.params.did))));
  router.get('/documentos/:did/archivo', wrap(async (req, res) => sendFile(res, await assets().openDocument(req.params.did, { publicOnly: false }), { cache: 'private, no-store', attachment: true })));

  // Catálogo de características
  router.get('/caracteristicas', wrap(async (_req, res) => ok(res, { caracteristicas: await props().listFeatures() })));
  router.post('/caracteristicas', wrap(async (req, res) => ok(res, await props().createFeature(user(req), req.body || {}), 201)));
  router.patch('/caracteristicas/:key', wrap(async (req, res) => ok(res, await props().updateFeature(user(req), req.params.key, req.body || {}))));

  // Visitas (citas de Cal.com reflejadas por el webhook)
  router.get('/visitas', wrap(async (req, res) => {
    const q = (k) => (typeof req.query[k] === 'string' ? req.query[k] : null);
    ok(res, { visitas: await props().visits({ slug: q('inmueble'), status: q('estado'), from: q('desde'), to: q('hasta') }) });
  }));

  router.use((err, _req, res, next) => {
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'El archivo supera el tamaño máximo permitido', code: 'file_too_large' });
    if (err instanceof ImageError) return res.status(err.status).json({ error: err.message, code: err.code });
    return next(err);
  });
  return router;
}
