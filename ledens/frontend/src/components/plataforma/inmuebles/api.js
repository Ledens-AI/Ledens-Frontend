// Llamadas a /api/inmuebles/admin (backend: ledens/backend/src/routes/inmuebles.js). Solo administradores:
// el servidor lo comprueba en cada petición; ocultar el menú no protege nada. Rutas relativas, la cookie
// de sesión viaja sola. Nada de lo que devuelve se guarda en el navegador (ni localStorage ni caché).
import { ApiError } from '../finanzas/api.js';

const base = '/api/inmuebles/admin';

async function request(method, path, { query, body } = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query || {})) if (v !== '' && v !== null && v !== undefined) qs.set(k, String(v));
  const url = `${base}${path}${qs.size ? `?${qs}` : ''}`;
  let r;
  try {
    r = await fetch(url, {
      method, cache: 'no-store', credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'Error de conexión. Comprueba tu red e inténtalo de nuevo.');
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const fallback = r.status === 401 ? 'Tu sesión ha caducado. Vuelve a iniciar sesión.'
      : r.status === 403 ? 'Solo los administradores pueden ver los interesados en inmuebles.'
      : r.status === 429 ? 'Demasiadas solicitudes. Espera un momento.'
      : r.status >= 500 ? 'No se pudo completar la solicitud. Inténtalo de nuevo.' : 'No se pudo completar la operación.';
    throw new ApiError(r.status, data.error || fallback, data, data.code);
  }
  return data;
}

export const api = {
  list: (query) => request('GET', '/consultas', { query }),
  summary: (query) => request('GET', '/resumen', { query }),
  options: () => request('GET', '/opciones'),
  detail: (id) => request('GET', `/consultas/${encodeURIComponent(id)}`),
  update: (id, body) => request('PATCH', `/consultas/${encodeURIComponent(id)}`, { body }),
  setOrigin: (id, origin, reason) => request('PUT', `/consultas/${encodeURIComponent(id)}/origen`, { body: { origin, reason } }),
  withdraw: (id, purpose, via) => request('POST', `/consultas/${encodeURIComponent(id)}/consentimientos/${encodeURIComponent(purpose)}/retirada`, { body: { via } }),
  // Llamadas: resultado y nota de una cita (nunca crea, mueve ni cancela la reserva de Cal.com) y paso a la visita presencial.
  setAppointment: (id, body) => request('PATCH', `/citas/${encodeURIComponent(id)}`, { body }),
  inviteToVisit: (id) => request('POST', `/consultas/${encodeURIComponent(id)}/invitar-visita`, { body: {} }),
  visits: (query) => request('GET', '/visitas', { query }),
  stats: (query) => request('GET', '/estadisticas', { query }),
};
