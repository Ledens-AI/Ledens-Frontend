import { useEffect, useState } from 'react';

// Lectura de la API pública de inmuebles (/api/inmuebles/catalogo). Nada se cachea en el
// navegador: lo que se publica, edita o retira en el panel se ve en la siguiente carga.
async function getJson(url, signal) {
  const res = await fetch(url, { signal, headers: { Accept: 'application/json' } });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

/** Listado público. { state: 'loading' | 'ready' | 'error', items } */
export function useCatalog() {
  const [st, setSt] = useState({ state: 'loading', items: [] });
  useEffect(() => {
    const ctl = new AbortController();
    getJson('/api/inmuebles/catalogo', ctl.signal)
      .then(({ status, data }) => setSt(status === 200 ? { state: 'ready', items: data.propiedades || [] } : { state: 'error', items: [] }))
      .catch((e) => { if (e.name !== 'AbortError') setSt({ state: 'error', items: [] }); });
    return () => ctl.abort();
  }, []);
  return st;
}

/**
 * Ficha pública. { state: 'loading' | 'ready' | 'notfound' | 'redirect' | 'error', property, redirectTo }
 * Un slug anterior (renombrado) responde `redirect` con el slug vigente.
 */
export function useProperty(slug) {
  const [st, setSt] = useState({ state: 'loading', property: null, redirectTo: null });
  useEffect(() => {
    const ctl = new AbortController();
    setSt({ state: 'loading', property: null, redirectTo: null });
    getJson(`/api/inmuebles/catalogo/${encodeURIComponent(slug)}`, ctl.signal)
      .then(({ status, data }) => {
        if (status === 200 && data.redirectTo) setSt({ state: 'redirect', property: null, redirectTo: data.redirectTo });
        else if (status === 200 && data.property) setSt({ state: 'ready', property: data.property, redirectTo: null });
        else if (status === 404) setSt({ state: 'notfound', property: null, redirectTo: null });
        else setSt({ state: 'error', property: null, redirectTo: null });
      })
      .catch((e) => { if (e.name !== 'AbortError') setSt({ state: 'error', property: null, redirectTo: null }); });
    return () => ctl.abort();
  }, [slug]);
  return st;
}
