// Calls to /api/inmuebles/admin (backend: ledens/backend/src/routes/inmueblesAdmin.js).
// Same-origin relative paths; the session cookie travels by itself and every write is
// origin-checked by the server. Nothing secret is ever sent to or read by the browser.
import { ApiError } from '../finanzas/api.js';

const base = '/api/inmuebles/admin';

const FALLBACK = (status) => (status === 401 ? 'Tu sesión ha caducado. Vuelve a iniciar sesión.'
  : status === 403 ? 'No tienes permiso para gestionar inmuebles.'
  : status === 409 ? 'Otra persona ha cambiado este dato. Recarga la página.'
  : status === 413 ? 'El archivo supera el tamaño máximo permitido.'
  : status === 503 ? 'El servicio no está disponible ahora mismo.'
  : status >= 500 ? 'No se pudo completar la operación. Inténtalo de nuevo.' : 'No se pudo completar la operación.');

async function request(method, path, body, headers = {}) {
  let r;
  try {
    r = await fetch(base + path, { method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch {
    throw new ApiError(0, 'Error de conexión. Comprueba tu red e inténtalo de nuevo.');
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(r.status, data.error || FALLBACK(r.status), data, data.code);
  return data;
}

/**
 * Raw upload with progress (fetch cannot report upload progress). `meta` goes in headers
 * (names URL-encoded). Returns { promise, abort } so a retry or cancel is possible.
 */
export function upload(path, file, headers = {}, onProgress) {
  const xhr = new XMLHttpRequest();
  const promise = new Promise((resolve, reject) => {
    xhr.open('POST', base + path);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100)); };
    xhr.onerror = () => reject(new ApiError(0, 'Error de conexión. Comprueba tu red e inténtalo de nuevo.'));
    xhr.onabort = () => reject(new ApiError(0, 'Subida cancelada', null, 'aborted'));
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText || '{}'); } catch { /* respuesta no JSON */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new ApiError(xhr.status, data.error || FALLBACK(xhr.status), data, data.code));
    };
    xhr.send(file);
  });
  return { promise, abort: () => xhr.abort() };
}

const id = encodeURIComponent;
export const api = {
  list: ({ estado = 'active', q = '' } = {}) => request('GET', `/propiedades?estado=${id(estado)}${q ? `&q=${id(q)}` : ''}`),
  get: (pid) => request('GET', `/propiedades/${id(pid)}`),
  create: (fields) => request('POST', '/propiedades', { fields }),
  update: (pid, version, fields, featureKeys) => request('PATCH', `/propiedades/${id(pid)}`, { version, fields, ...(featureKeys ? { featureKeys } : {}) }),
  remove: (pid) => request('DELETE', `/propiedades/${id(pid)}`),
  setStatus: (pid, to, extra = {}) => request('POST', `/propiedades/${id(pid)}/estado`, { to, ...extra }),
  preview: (pid) => request('GET', `/propiedades/${id(pid)}/vista-previa`),
  getPrivate: (pid) => request('GET', `/propiedades/${id(pid)}/privado`),
  setPrivate: (pid, body) => request('PUT', `/propiedades/${id(pid)}/privado`, body),

  uploadPhoto: (pid, file, { room, onProgress } = {}) => upload(`/propiedades/${id(pid)}/fotos`, file,
    { 'X-Archivo-Nombre': encodeURIComponent(file.name || 'foto'), ...(room ? { 'X-Foto-Habitacion': room } : {}) }, onProgress),
  reorderPhotos: (pid, ids) => request('PUT', `/propiedades/${id(pid)}/fotos/orden`, { ids }),
  updatePhoto: (fid, body) => request('PATCH', `/fotos/${id(fid)}`, body),
  setCover: (fid) => request('POST', `/fotos/${id(fid)}/portada`),
  removePhoto: (fid) => request('DELETE', `/fotos/${id(fid)}`),

  uploadDocument: (pid, file, meta, onProgress) => upload(`/propiedades/${id(pid)}/documentos`, file,
    { 'X-Documento': encodeURIComponent(JSON.stringify(meta)), 'X-Archivo-Nombre': encodeURIComponent(file.name || 'documento') }, onProgress),
  addLink: (pid, body) => request('POST', `/propiedades/${id(pid)}/documentos/enlace`, body),
  updateDocument: (did, body) => request('PATCH', `/documentos/${id(did)}`, body),
  reorderDocuments: (pid, ids) => request('PUT', `/propiedades/${id(pid)}/documentos/orden`, { ids }),
  removeDocument: (did) => request('DELETE', `/documentos/${id(did)}`),

  features: () => request('GET', '/caracteristicas'),
  createFeature: (body) => request('POST', '/caracteristicas', body),
  updateFeature: (key, body) => request('PATCH', `/caracteristicas/${id(key)}`, body),

  leads: ({ inmueble, estado } = {}) => request('GET', `/consultas?${new URLSearchParams({ ...(inmueble ? { inmueble } : {}), ...(estado ? { estado } : {}) })}`),
  setLeadStatus: (lid, status, note) => request('PATCH', `/consultas/${id(lid)}`, { status, ...(note !== undefined ? { note } : {}) }),
  visits: ({ inmueble, estado, desde, hasta } = {}) => request('GET', `/visitas?${new URLSearchParams({ ...(inmueble ? { inmueble } : {}), ...(estado ? { estado } : {}), ...(desde ? { desde } : {}), ...(hasta ? { hasta } : {}) })}`),
};
