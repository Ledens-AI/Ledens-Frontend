import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useI18n } from '../i18n/I18nContext.jsx';
import { DEFAULT_SITE_URL } from '../lib/seoMeta.js';
import { buildPageSeo, routeKind } from '../lib/pageSeo.js';
import useSeo from '../lib/useSeo.js';

const SITE_URL = import.meta.env.VITE_PUBLIC_SITE_URL || DEFAULT_SITE_URL;

/**
 * Metadatos según la ruta: título, descripción y canonical en las públicas; `noindex` en las
 * privadas y en las direcciones que no existen. Solo toca el <head>: no decide quién entra.
 */
export default function RouteSeo() {
  const { pathname } = useLocation();
  const { lang } = useI18n();
  useSeo(buildPageSeo(pathname, lang, SITE_URL));
  const kind = routeKind(pathname);
  useEffect(() => {
    if (kind !== 'private' && kind !== 'unknown') return undefined;
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, [kind]);
  return null;
}
