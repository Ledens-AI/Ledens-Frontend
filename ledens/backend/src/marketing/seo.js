import { CONDITION_LABELS, OPERATION_LABELS, TYPE_LABELS, eur } from './labels.js';

// SEO y compartición. Se generan en el servidor a partir de la ficha PÚBLICA (la misma
// que ve cualquier visitante): título, descripción, canonical, Open Graph y datos
// estructurados cambian en cuanto se guarda, sin desplegar la web. Lo escrito a mano en
// el panel tiene prioridad; si no hay nada escrito se genera un valor recomendado.
const LOCALES = { es: 'es_ES', en: 'en_GB' };
const AVAILABILITY = { published: 'https://schema.org/InStock', reserved: 'https://schema.org/LimitedAvailability', sold: 'https://schema.org/SoldOut' };

const clip = (s, max) => (s.length <= max ? s : `${s.slice(0, max - 1).replace(/[\s,.;:·-]+\S*$/, '')}…`);
export const propertyPath = (slug) => `/inmuebles/${slug}`;

/** Título y descripción recomendados (ignoran lo escrito a mano). */
export function defaultSeoText(pub, lang) {
  const es = lang !== 'en';
  const title = pub.title[lang] || pub.title.es || pub.title.en || '';
  const suffix = ` | Ledens`;
  const price = pub.price ? ` · ${eur(pub.price, lang)}` : '';
  const seoTitle = clip(`${title}${price}`, 70 - suffix.length) + suffix;
  const place = pub.location.municipality || pub.location.label || '';
  const facts = [
    pub.areaM2 ? `${pub.areaM2} m²` : '',
    pub.bedrooms ? (es ? `${pub.bedrooms} ${pub.bedrooms === 1 ? 'habitación' : 'habitaciones'}` : `${pub.bedrooms} ${pub.bedrooms === 1 ? 'bedroom' : 'bedrooms'}`) : '',
    pub.bathrooms ? (es ? `${pub.bathrooms} ${pub.bathrooms === 1 ? 'baño' : 'baños'}` : `${pub.bathrooms} ${pub.bathrooms === 1 ? 'bathroom' : 'bathrooms'}`) : '',
  ].filter(Boolean).join(', ');
  const feats = pub.features.slice(0, 3).map((x) => x.label[lang]).join(', ');
  const type = TYPE_LABELS[lang][pub.propertyType || 'other'];
  const head = es ? `${type} ${OPERATION_LABELS.es[pub.operation]}${place ? ` en ${place}` : ''}` : `${type} ${OPERATION_LABELS.en[pub.operation]}${place ? ` in ${place}` : ''}`;
  const desc = [head + (facts || feats ? ':' : ''), [facts, feats].filter(Boolean).join(', ') + (facts || feats ? '.' : ''), pub.price ? `${eur(pub.price, lang)}.` : '', es ? 'Concierta tu visita.' : 'Book a viewing.']
    .filter(Boolean).join(' ').replace(/\s+/g, ' ').replace(':.', '.');
  return { title: seoTitle, description: clip(desc, 155) };
}

export function buildSeo(pub, lang, siteUrl, custom = {}) {
  const def = defaultSeoText(pub, lang);
  const canonical = `${siteUrl}${propertyPath(pub.slug)}`;
  const image = custom.ogImage ? `${siteUrl}${custom.ogImage}` : null;
  const title = custom.title || def.title;
  const description = custom.description || def.description;
  const loc = pub.location;
  const address = {
    '@type': 'PostalAddress',
    ...(loc.street ? { streetAddress: `${loc.street}${loc.streetNumber ? ` ${loc.streetNumber}` : ''}` } : {}),
    ...(loc.postalCode ? { postalCode: loc.postalCode } : {}),
    ...(loc.municipality ? { addressLocality: loc.municipality } : {}),
    ...(loc.province || loc.region ? { addressRegion: loc.province || loc.region } : {}),
    ...(loc.country ? { addressCountry: loc.country } : {}),
  };
  const about = {
    '@type': 'Accommodation',
    name: pub.title[lang],
    ...(pub.bedrooms !== null ? { numberOfBedrooms: pub.bedrooms } : {}),
    ...(pub.bathrooms !== null ? { numberOfBathroomsTotal: pub.bathrooms } : {}),
    ...(pub.areaM2 ? { floorSize: { '@type': 'QuantitativeValue', value: pub.areaM2, unitCode: 'MTK' } } : {}),
    address,
    ...(loc.latitude != null && loc.longitude != null ? { geo: { '@type': 'GeoCoordinates', latitude: loc.latitude, longitude: loc.longitude } } : {}),
    ...(pub.features.length ? { amenityFeature: pub.features.map((x) => ({ '@type': 'LocationFeatureSpecification', name: x.label[lang], value: true })) } : {}),
  };
  const images = pub.photos.map((p) => `${siteUrl}${p.src}`);
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'RealEstateListing',
    name: pub.title[lang],
    description,
    url: canonical,
    inLanguage: lang,
    ...(images.length ? { image: images } : {}),
    ...(pub.publishedAt ? { datePosted: pub.publishedAt } : {}),
    ...(pub.updatedAt ? { dateModified: pub.updatedAt } : {}),
    about,
    ...(pub.price ? { offers: { '@type': 'Offer', price: pub.price, priceCurrency: pub.currency, availability: AVAILABILITY[pub.status] || AVAILABILITY.published, url: canonical, businessFunction: pub.operation === 'rent' ? 'http://purl.org/goodrelations/v1#LeaseOut' : 'http://purl.org/goodrelations/v1#Sell' } } : {}),
  };
  return { title, description, canonical, locale: LOCALES[lang], localeAlt: LOCALES[lang === 'en' ? 'es' : 'en'], image, jsonLd, defaults: def };
}

// ── HTML con las etiquetas del <head> (rastreadores que no ejecutan JavaScript) ──────
const attr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const jsonScript = (o) => JSON.stringify(o).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');

export function renderHeadTags(seo) {
  const tags = [
    `<meta name="description" content="${attr(seo.description)}" />`,
    `<link rel="canonical" href="${attr(seo.canonical)}" />`,
    `<meta property="og:type" content="website" />`,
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

/** index.html de la web con el <head> de una ficha (título + etiquetas anteriores). */
export function renderPageHtml(indexHtml, seo) {
  const withTitle = indexHtml
    .replace(/<title>[\s\S]*?<\/title>/, () => `<title>${attr(seo.title)}</title>`)
    .replace(/\s*<meta name="description"[^>]*>/, '');
  return withTitle.replace('</head>', () => `    ${renderHeadTags(seo)}\n  </head>`);
}
