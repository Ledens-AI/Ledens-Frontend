import { HttpError } from './service.js';
import { isUuid } from './fields.js';

export { HttpError, tx } from './service.js';

export const notFound = (what = 'Inmueble') => new HttpError(404, 'not_found', `${what} no encontrado`);
export const uuidOr404 = (id, what) => { if (!isUuid(id)) throw notFound(what); return String(id).toLowerCase(); };
// audit_log.target_id es una clave ajena a users (004_roles_and_audit.sql): un inmueble no es un
// usuario, así que va solo en la etiqueta (la referencia INM-000n no cambia), como hacen las demás
// auditorías sin usuario. Con su id ahí, cada cambio de una ficha fallaba (23503) y se deshacía.
export const targetOf = (row) => ({ id: null, label: `${row.reference || 'Inmueble'} · ${row.slug}` });

const mb = (v, def) => { const n = Number(v); return (Number.isFinite(n) && n > 0 ? n : def) * 1024 * 1024; };
const count = (v, def) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : def; };

/** Límites configurables por entorno (INMUEBLES_MAX_PHOTO_MB, INMUEBLES_MAX_DOC_MB, INMUEBLES_MAX_PHOTOS, INMUEBLES_MAX_DOCS). */
export function limitsFrom(env = process.env) {
  return {
    photoBytes: mb(env.INMUEBLES_MAX_PHOTO_MB, 15),
    docBytes: mb(env.INMUEBLES_MAX_DOC_MB, 20),
    maxPhotos: count(env.INMUEBLES_MAX_PHOTOS, 60),
    maxDocs: count(env.INMUEBLES_MAX_DOCS, 40),
  };
}

// Rutas por las que el navegador pide un archivo. Las públicas solo responden si el
// inmueble está publicado; las de admin exigen sesión de administrador.
export const PUBLIC_URLS = {
  media: (id, variant) => `/api/inmuebles/media/${id}/${variant}`,
  doc: (id) => `/api/inmuebles/documentos/${id}`,
};
export const ADMIN_URLS = {
  media: (id, variant) => `/api/inmuebles/admin/fotos/${id}/${variant}`,
  doc: (id) => `/api/inmuebles/admin/documentos/${id}/archivo`,
};

export const DEFAULT_SITE_URL = 'https://ambitious-island-05d1d8a03.2.azurestaticapps.net';
export const siteUrlFrom = (env = process.env) => (env.PUBLIC_APP_URL || DEFAULT_SITE_URL).replace(/\/+$/, '');
/** Webs propias: un referrer de ellas es navegar por Ledens, no una procedencia del tráfico. */
export function ownHostsFrom(env = process.env) {
  const hosts = new Set(['ledens.es', 'www.ledens.es']);
  for (const u of [siteUrlFrom(env), env.CORS_ORIGIN]) {
    try { if (u) hosts.add(new URL(u).hostname.toLowerCase()); } catch { /* valor no válido: se ignora */ }
  }
  return [...hosts];
}
