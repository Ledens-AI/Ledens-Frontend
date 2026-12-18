// Llamadas a /api/inmuebles/admin (backend: ledens/backend/src/routes/inmuebles.js). Solo administradores:
// el servidor lo comprueba en cada petición; ocultar el menú no protege nada. Rutas relativas, la cookie
// de sesión viaja sola. Nada de lo que devuelve (ni de lo que se busca) se guarda en el navegador: ni localStorage,
// ni sessionStorage, ni cookies, ni la URL, ni caché; solo memoria mientras la pantalla está abierta.
import { ApiError } from '../finanzas/api.js';

const base = '/api/inmuebles/admin';

// PRIVACIDAD: lo que se busca (nombre, correo, teléfono) NUNCA viaja en la URL: las URL acaban en registros de
// proxies, balanceadores y monitorización. Listado, indicadores y estadísticas son POST de solo lectura con los
// criterios en el cuerpo JSON. Los GET llevan solo parámetros sin datos personales (`rango`, `inmueble`).
const PAGING = ['orden', 'dir', 'pagina', 'tam'];
const FILTERS_ONLY = ['q'];   // claves que jamás pueden ir en una query string

/** Cuerpo `{ filtros, orden?, dir?, pagina?, tam? }` a partir de los criterios de la pantalla (los vacíos se omiten). */
export function searchBody(criteria = {}, { paging = false } = {}) {
  const filtros = {}, body = {};
  for (const [k, v] of Object.entries(criteria)) {
    if (v === '' || v === null || v === undefined) continue;
    if (PAGING.includes(k)) { if (paging) body[k] = v; } else filtros[k] = v;
  }
  if (Object.keys(filtros).length) body.filtros = filtros;
  return body;
}

/** URL y opciones de `fetch` de una petición. Exportada para poder comprobar que nada personal va en la URL. */
export function buildRequest(method, path, { query, body } = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query || {})) {
    if (FILTERS_ONLY.includes(k)) throw new Error('La búsqueda no puede ir en la URL: usa el cuerpo de un POST');
    if (v !== '' && v !== null && v !== undefined) qs.set(k, String(v));
  }
  const url = `${base}${path}${qs.size ? `?${qs}` : ''}`;
  return {
    url,
    init: {
      method, cache: 'no-store', credentials: 'same-origin', referrerPolicy: 'no-referrer',
      headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
    },
  };
}

async function request(method, path, opts = {}) {
  const { url, init } = buildRequest(method, path, opts);
  let r;
  try {
    r = await fetch(url, init);
  } catch {
    throw new ApiError(0, 'Error de conexión. Comprueba tu red e inténtalo de nuevo.');
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const fallback = r.status === 401 ? 'Tu sesión ha caducado. Vuelve a iniciar sesión.'
      : r.status === 403 ? 'Solo los administradores pueden ver los interesados en inmuebles.'
      : r.status === 410 ? 'El panel está desactualizado. Recarga la página.'
      : r.status === 429 ? 'Demasiadas solicitudes. Espera un momento.'
      : r.status >= 500 ? 'No se pudo completar la solicitud. Inténtalo de nuevo.' : 'No se pudo completar la operación.';
    throw new ApiError(r.status, data.error || fallback, data, data.code);
  }
  return data;
}

export const api = {
  list: (criteria) => request('POST', '/consultas/buscar', { body: searchBody(criteria, { paging: true }) }),
  summary: (filters) => request('POST', '/resumen', { body: searchBody(filters) }),
  options: () => request('GET', '/opciones'),
  detail: (id) => request('GET', `/consultas/${encodeURIComponent(id)}`),
  update: (id, body) => request('PATCH', `/consultas/${encodeURIComponent(id)}`, { body }),
  withdraw: (id, purpose, via) => request('POST', `/consultas/${encodeURIComponent(id)}/consentimientos/${encodeURIComponent(purpose)}/retirada`, { body: { via } }),
  visits: (query) => request('GET', '/visitas', { query }),
  stats: (filters) => request('POST', '/estadisticas', { body: searchBody(filters) }),
};
