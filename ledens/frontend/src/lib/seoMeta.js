// Metadatos SEO y de compartición (título, descripción, canonical, Open Graph, datos
// estructurados). Puro: lo usan la página (para cambiar <head> al navegar) y
// vite.config.js (para escribir el HTML estático que leen WhatsApp, Facebook o Google,
// que no ejecutan JavaScript). Solo se usan fotografías reales: sin fotos no hay og:image.
import { featureLabels } from '../data/inmuebles.js';

// Dominio público de la web. Con dominio propio: VITE_PUBLIC_SITE_URL en el build.
export const DEFAULT_SITE_URL = 'https://ambitious-island-05d1d8a03.2.azurestaticapps.net';
const LOCALES = { es: 'es_ES', en: 'en_GB' };
const money = (n, lang) => new Intl.NumberFormat(lang === 'en' ? 'en-GB' : 'es-ES', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(n);

export const propertyPath = (slug) => `/inmuebles/${slug}`;

export function buildPropertySeo(property, lang, siteUrl = DEFAULT_SITE_URL) {
  const t = property.text[lang];
  const canonical = `${siteUrl}${propertyPath(property.slug)}`;
  const images = property.photos.map((p) => `${siteUrl}${p.src}`);
  const a = property.address;
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'RealEstateListing',
    name: t.title,
    description: t.seoDescription,
    url: canonical,
    inLanguage: lang,
    ...(images.length ? { image: images } : {}),
    about: {
      '@type': 'Accommodation',
      name: t.title,
      numberOfBedrooms: property.bedrooms,
      numberOfBathroomsTotal: property.bathrooms,
      floorSize: { '@type': 'QuantitativeValue', value: property.areaM2, unitCode: 'MTK' },
      address: { '@type': 'PostalAddress', streetAddress: a.street, addressLocality: a.locality, addressRegion: a.province, addressCountry: a.country },
      amenityFeature: property.features.map((f) => ({ '@type': 'LocationFeatureSpecification', name: featureLabels[lang][f], value: true })),
    },
    offers: { '@type': 'Offer', price: property.price, priceCurrency: property.currency, availability: 'https://schema.org/InStock', url: canonical },
  };
  return {
    title: t.seoTitle,
    description: t.seoDescription,
    canonical,
    locale: LOCALES[lang],
    localeAlt: LOCALES[lang === 'en' ? 'es' : 'en'],
    image: images[0] || null,
    price: money(property.price, lang),
    jsonLd,
  };
}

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
