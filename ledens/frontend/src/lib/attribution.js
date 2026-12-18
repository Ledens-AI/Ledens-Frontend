// Origen del tráfico (UTM, URL de entrada, referrer) de quien llega a la web, p. ej. desde
// Idealista o Fotocasa. Se guarda SOLO EN MEMORIA (nada en cookies, localStorage ni
// sessionStorage) y únicamente viaja al servidor si la persona envía el formulario de un
// inmueble. Nunca se envía a herramientas de analítica o publicidad.
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'];
let current = null;

const clip = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n) : '');

/** Pura: de una URL y un referrer saca la atribución, o null si no hay nada que registrar. */
export function parseAttribution({ href, referrer = '', ownOrigin = '', now = new Date() }) {
  let url;
  try { url = new URL(href); } catch { return null; }
  const out = {};
  const keep = new URLSearchParams();
  for (const k of UTM_KEYS) {
    const v = clip(url.searchParams.get(k) || '', 100);
    if (v) { out[k] = v; keep.set(k, v); }
  }
  // Solo ruta + parámetros utm_*: el resto de la query podría llevar datos personales.
  out.entryUrl = url.pathname + (keep.toString() ? `?${keep}` : '');
  try {
    const r = new URL(referrer);
    if ((r.protocol === 'https:' || r.protocol === 'http:') && r.origin !== ownOrigin) out.referrer = r.origin + (r.pathname === '/' ? '' : r.pathname);
  } catch { /* sin referrer */ }
  out.capturedAt = now.toISOString();
  return out;
}

/** Se llama una vez al cargar la web (main.jsx). Una recarga vuelve a leer la URL, que conserva los UTM. */
export function captureAttribution(win = typeof window !== 'undefined' ? window : null) {
  if (!win || current) return current;
  current = parseAttribution({ href: win.location.href, referrer: win.document.referrer, ownOrigin: win.location.origin });
  return current;
}

export const getAttribution = () => current;
export const resetAttributionForTests = () => { current = null; };
