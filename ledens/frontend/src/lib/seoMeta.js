// Metadatos SEO y de compartición (título, descripción, canonical, Open Graph, datos
// estructurados). Puro: lo usan la página (para cambiar <head> al navegar) y
// vite.config.js (para escribir el HTML estático que leen WhatsApp, Facebook o Google,
// que no ejecutan JavaScript). Los metadatos de CADA inmueble los calcula el backend
// (`property.seo[lang]` en /api/inmuebles/catalogo/:slug) y cambian al guardar, sin
// desplegar; aquí solo queda el listado, que es estático, y el renderizado de etiquetas.

// Dominio público de la web. Con dominio propio: VITE_PUBLIC_SITE_URL en el build.
export const DEFAULT_SITE_URL = 'https://ambitious-island-05d1d8a03.2.azurestaticapps.net';
const LOCALES = { es: 'es_ES', en: 'en_GB' };

export const propertyPath = (slug) => `/inmuebles/${slug}`;

export function buildListingSeo(lang, siteUrl = DEFAULT_SITE_URL) {
  const es = lang !== 'en';
  return {
    title: es ? 'Inmuebles en venta en la Costa del Sol · Ledens' : 'Properties for sale on the Costa del Sol · Ledens',
    description: es
      ? 'Inmuebles en venta seleccionados por Ledens en Málaga y la Costa del Sol. Consulta las características y concierta una visita.'
      : 'Properties for sale selected by Ledens in Málaga and the Costa del Sol. See the details and book a viewing.',
    canonical: `${siteUrl}/inmuebles`,
    locale: LOCALES[lang], localeAlt: LOCALES[lang === 'en' ? 'es' : 'en'], image: null, jsonLd: null,
  };
}

const attr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// Dentro de <script type="application/ld+json"> «</» o «<!--» cerrarían el bloque.
const jsonScript = (o) => JSON.stringify(o).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');

/** Etiquetas <head> (texto) para el HTML estático. */
export function renderHeadTags(seo, { type = 'website' } = {}) {
  const tags = [
    `<meta name="description" content="${attr(seo.description)}" />`,
    `<link rel="canonical" href="${attr(seo.canonical)}" />`,
    `<meta property="og:type" content="${type}" />`,
    `<meta property="og:site_name" content="Ledens" />`,
    `<meta property="og:title" content="${attr(seo.title)}" />`,
    `<meta property="og:description" content="${attr(seo.description)}" />`,
    `<meta property="og:url" content="${attr(seo.canonical)}" />`,
    `<meta property="og:locale" content="${seo.locale}" />`,
    `<meta property="og:locale:alternate" content="${seo.localeAlt}" />`,
    `<meta name="twitter:card" content="${seo.image ? 'summary_large_image' : 'summary'}" />`,
    `<meta name="twitter:title" content="${attr(seo.title)}" />`,
    `<meta name="twitter:description" content="${attr(seo.description)}" />`,
  ];
  if (seo.image) tags.push(`<meta property="og:image" content="${attr(seo.image)}" />`, `<meta name="twitter:image" content="${attr(seo.image)}" />`);
  if (seo.jsonLd) tags.push(`<script type="application/ld+json" data-seo="ld">${jsonScript(seo.jsonLd)}</script>`);
  return tags.join('\n    ');
}

/** HTML de index.html con el <head> de una página concreta (título + etiquetas anteriores). */
export function renderPageHtml(indexHtml, seo, opts) {
  const withTitle = indexHtml
    .replace(/<title>[\s\S]*?<\/title>/, `<title>${attr(seo.title)}</title>`)
    .replace(/\s*<meta name="description"[^>]*>/, '');
  return withTitle.replace('</head>', `    ${renderHeadTags(seo, opts)}\n  </head>`);
}
