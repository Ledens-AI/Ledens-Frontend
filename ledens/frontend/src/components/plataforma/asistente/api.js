// Calls to /api/asistente (backend: ledens/backend/src/routes/asistente.js).
// Same-origin relative paths; the session cookie travels by itself. Never sent
// «viewing as» someone else: the backend refuses it (a question is a write).
import { ApiError } from '../finanzas/api.js';

async function request(method, url, body) {
  let r;
  try {
    r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new ApiError(0, 'Error de conexión. Comprueba tu red e inténtalo de nuevo.');
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const fallback = r.status === 401 ? 'Tu sesión ha caducado. Vuelve a iniciar sesión.'
      : r.status === 403 ? 'No tienes permiso para usar el asistente.'
      : r.status >= 500 ? 'La respuesta está tardando o ha fallado.' : 'No se pudo completar la operación.';
    throw new ApiError(r.status, data.error || fallback, data);
  }
  return data;
}

const base = '/api/asistente';
export const api = {
  home: () => request('GET', base),
  get: (id) => request('GET', `${base}/conversaciones/${encodeURIComponent(id)}`),
  ask: (texto) => request('POST', `${base}/conversaciones`, { texto }),
  reply: (id, texto) => request('POST', `${base}/conversaciones/${encodeURIComponent(id)}/mensajes`, { texto }),
  remove: (id) => request('DELETE', `${base}/conversaciones/${encodeURIComponent(id)}`),
};
