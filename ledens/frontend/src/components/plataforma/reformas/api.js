// Llamadas a /api/reformas (ledens/backend/src/routes/reformas.js). Solo administradores: el servidor lo
// comprueba en cada petición. Nada de lo que devuelve se guarda en el navegador.
import { ApiError } from '../finanzas/api.js';

async function request(method, path, { query, body } = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query || {})) if (v !== '' && v !== null && v !== undefined) qs.set(k, String(v));
  let r;
  try {
    r = await fetch(`/api/reformas${path}${qs.size ? `?${qs}` : ''}`, {
      method, cache: 'no-store', credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'Error de conexión. Comprueba tu red e inténtalo de nuevo.');
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const fallback = r.status === 401 ? 'Tu sesión ha caducado. Vuelve a iniciar sesión.'
      : r.status === 403 ? 'Solo los administradores pueden ver la captación de reformas.'
        : r.status === 429 ? 'Demasiadas solicitudes. Espera un momento.' : 'No se pudo completar la solicitud. Inténtalo de nuevo.';
    throw new ApiError(r.status, data.error || fallback, data, data.code);
  }
  return data;
}

export const api = {
  list: (query) => request('GET', '/leads', { query }),
  summary: (query) => request('GET', '/resumen', { query }),
  options: () => request('GET', '/opciones'),
  status: () => request('GET', '/estado'),
  detail: (id) => request('GET', `/leads/${encodeURIComponent(id)}`),
  update: (id, body) => request('PATCH', `/leads/${encodeURIComponent(id)}`, { body }),
  presupuestos: (q) => request('GET', '/presupuestos', { query: { q } }),
};
