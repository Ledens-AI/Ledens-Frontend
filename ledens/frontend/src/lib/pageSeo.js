// Título, descripción, canonical y visibilidad en buscadores de cada ruta de la web.
// Puro (sin React): lo usan la aplicación (<RouteSeo />), vite.config.js (sitemap.xml) y
// los tests. /inmuebles y sus fichas tienen sus propios metadatos (seoMeta.js y backend).
import { DEFAULT_SITE_URL } from './seoMeta.js';

/** Rutas privadas o de un solo uso: nunca en buscadores. Cada una cubre también lo que cuelga de ella.
 * La misma lista está en public/staticwebapp.config.json (X-Robots-Tag); test/swa-config.test.js las compara.
 * Solo afecta a la indexación: el acceso lo siguen controlando RequireAuth y el backend. */
export const PRIVATE_PATHS = ['/auth', '/registro', '/contrasena', '/invitacion', '/obra-compartida', '/plataforma', '/h'];

export const SERVICE_SLUGS = ['albanileria', 'electricidad', 'fontaneria', 'climatizacion', 'pladur', 'carpinteria'];

/** ruta → idioma → [título, descripción] */
export const PAGES = {
  '/': {
    es: ['Empresa de reformas en Málaga · Reformas integrales | Ledens', 'Reformas integrales de pisos, chalets y casas en Málaga y Marbella. Presupuesto cerrado, plazos por contrato y un único jefe de obra.'],
    en: ['Home Renovation Company in Málaga and Marbella | Ledens', 'Full renovations of apartments, villas and houses in Málaga and Marbella. Fixed price, deadlines in the contract and a single site manager.'],
  },
  '/servicios/albanileria': {
    es: ['Albañilería en Málaga · Alicatado y solados | Ledens', 'Demolición controlada, alicatado, solados y reparación de fachadas en Málaga. Presupuesto detallado por escrito.'],
    en: ['Masonry and tiling in Málaga | Ledens', 'Controlled demolition, tiling, flooring and façade repairs in Málaga. Itemised written quote.'],
  },
  '/servicios/electricidad': {
    es: ['Electricista en Málaga · Instalaciones eléctricas | Ledens', 'Del cuadro de distribución a la última toma: instalación eléctrica en Málaga con certificado incluido. Presupuesto por escrito.'],
    en: ['Electrician in Málaga · Electrical installations | Ledens', 'From the fuse board to the last socket: electrical work in Málaga with certificate included. Itemised written quote.'],
  },
  '/servicios/fontaneria': {
    es: ['Fontanería en Málaga · Tuberías, sanitarios y fugas | Ledens', 'Fontanería en Málaga: tuberías, sanitarios y reparación de fugas, con presupuesto detallado por escrito.'],
    en: ['Plumbing in Málaga · Pipes, fittings and leaks | Ledens', 'Plumbing in Málaga: pipes, bathroom fittings and leak repairs, with an itemised written quote.'],
  },
  '/servicios/climatizacion': {
    es: ['Climatización en Málaga · Aire y aerotermia | Ledens', 'Aire acondicionado y aerotermia en Málaga: suministro e instalación con presupuesto detallado por escrito.'],
    en: ['Air conditioning and heat pumps in Málaga | Ledens', 'Air conditioning and heat pumps in Málaga: supply and installation, with an itemised written quote.'],
  },
  '/servicios/pladur': {
    es: ['Pladur en Málaga · Tabiques, techos y armarios | Ledens', 'Tabiques, techos y armarios de pladur en Málaga, con presupuesto detallado por escrito.'],
    en: ['Drywall in Málaga · Partitions and ceilings | Ledens', 'Drywall partitions, ceilings and wardrobes in Málaga, with an itemised written quote.'],
  },
  '/servicios/carpinteria': {
    es: ['Carpintería en Málaga · Puertas y muebles a medida | Ledens', 'Carpintería en Málaga: madera, puertas y muebles a medida, con presupuesto detallado por escrito.'],
    en: ['Carpentry in Málaga · Doors and bespoke pieces | Ledens', 'Carpentry in Málaga: woodwork, doors and bespoke furniture, with an itemised written quote.'],
  },
  '/privacidad': {
    es: ['Política de privacidad | Ledens', 'Cómo trata Ledens tus datos personales: responsable, finalidades, plazos de conservación y tus derechos.'],
    en: ['Privacy policy | Ledens', 'How Ledens processes your personal data: controller, purposes, retention periods and your rights.'],
  },
  '/terminos': {
    es: ['Términos, condiciones y aviso legal | Ledens', 'Datos identificativos de Ledens y condiciones de sus servicios de reforma: contratación, precios, ejecución y garantías.'],
    en: ['Terms, conditions and legal notice | Ledens', 'Ledens company details and the terms of its renovation services: contracting, prices, works and guarantees.'],
  },
  '/cookies': {
    es: ['Política de cookies | Ledens', 'Qué cookies usa ledens.es, para qué sirven, cuánto duran y cómo cambiarlas.'],
    en: ['Cookie policy | Ledens', 'Which cookies ledens.es uses, what they are for, how long they last and how to change them.'],
  },
};

/** Las rutas del sitemap estático. Las fichas de inmuebles van en /api/inmuebles/sitemap.xml. */
export const SITEMAP_PATHS = [...Object.keys(PAGES), '/inmuebles'];

export const normalizePath = (pathname) => (pathname === '/index.html' ? '/' : pathname.replace(/(?!^)\/+$/, ''));

export const isPrivatePath = (pathname) => {
  const p = normalizePath(pathname);
  return PRIVATE_PATHS.some((x) => p === x || p.startsWith(`${x}/`));
};

/** Metadatos de una página pública, o null si la ruta no tiene los suyos aquí. */
export function buildPageSeo(pathname, lang, siteUrl = DEFAULT_SITE_URL) {
  const path = normalizePath(pathname);
  const page = PAGES[path];
  if (!page) return null;
  const en = lang === 'en';
  const [title, description] = page[en ? 'en' : 'es'];
  return {
    title, description, canonical: `${siteUrl}${path}`,
    locale: en ? 'en_GB' : 'es_ES', localeAlt: en ? 'es_ES' : 'en_GB', image: null, jsonLd: null,
  };
}

/** 'page' (con metadatos), 'own' (los pone la propia página), 'private' o 'unknown' (cae en la portada). */
export function routeKind(pathname) {
  const p = normalizePath(pathname);
  if (PAGES[p]) return 'page';
  if (isPrivatePath(p)) return 'private';
  if (p === '/inmuebles' || /^\/inmuebles\/[^/]+$/.test(p)) return 'own';
  return 'unknown';
}

export function buildSitemap(siteUrl = DEFAULT_SITE_URL) {
  const urls = SITEMAP_PATHS.map((p) => `  <url><loc>${siteUrl}${p}</loc></url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}
