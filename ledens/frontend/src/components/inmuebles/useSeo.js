import { useEffect } from 'react';
import { setTitleOverride } from '../../i18n/I18nContext.jsx';
import { renderHeadTags } from '../../lib/seoMeta.js';

/**
 * Aplica los metadatos de una página al <head> mientras está en pantalla y los quita al
 * salir. (Los rastreadores que no ejecutan JavaScript leen el HTML estático que genera
 * vite.config.js con los mismos datos.)
 */
export default function useSeo(seo, { type } = {}) {
  const key = seo ? JSON.stringify([seo.title, seo.description, seo.canonical, seo.locale, seo.image]) : '';
  useEffect(() => {
    if (!seo) return undefined;
    setTitleOverride(seo.title);
    document.head.querySelectorAll('[data-seo]').forEach((n) => n.remove());
    document.head.querySelector('meta[name="description"]')?.remove();
    const tpl = document.createElement('template');
    tpl.innerHTML = renderHeadTags(seo, { type });
    tpl.content.querySelectorAll('meta,link,script').forEach((n) => {
      n.setAttribute('data-seo', '1');
      document.head.appendChild(n.cloneNode(true));
    });
    return () => {
      setTitleOverride(null);
      document.head.querySelectorAll('[data-seo]').forEach((n) => n.remove());
      // The base description of index.html comes back for the other pages.
      const d = document.createElement('meta');
      d.name = 'description';
      d.content = 'Ledens · Reformas inteligentes en Málaga. Presupuesto cerrado en 24h, equipo trabajando en 48h.';
      document.head.appendChild(d);
    };
    // `key` summarises seo's content; the object itself changes identity on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, type]);
}
