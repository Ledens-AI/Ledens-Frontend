// Inmuebles en comercialización. Módulo sin JSX ni dependencias de React: lo leen
// la página (React) y vite.config.js (para generar el HTML con metadatos).
//
// FUENTE DE VERDAD: solo datos facilitados por Ledens. No añadir ni deducir nada
// (certificado energético, orientación, planta, vistas… no constan y no se muestran).
// Fotografías: cuando existan, copiarlas a public/inmuebles/<slug>/ y añadirlas a
// `photos` ({ src, width, height, alt: { es, en } }); la primera es la portada y la
// imagen de Open Graph. Mientras no haya fotos reales la página muestra un aviso, nunca
// imágenes de relleno.

// Versión de los textos de consentimiento (abajo, `consents`). Al cambiar cualquiera de
// ellos (ES o EN): versión nueva aquí Y en backend/src/marketing/validation.js.
export const CONSENT_VERSION = 'inmuebles-2026-12-18';

export const PROPERTIES = [
  {
    slug: 'mijas-diamante-44',
    published: true,
    price: 365000,
    currency: 'EUR',
    areaM2: 130,
    bedrooms: 3,
    bathrooms: 2,
    // Ubicación aproximada: la página muestra la calle sin número. El número exacto solo
    // llega a quien tiene una visita confirmada (evento de Cal.com y recordatorio).
    address: { street: 'Calle Diamante', locality: 'Mijas', province: 'Málaga', country: 'ES' },
    // Orden de aparición; la clave elige icono y texto en `featureLabels`.
    features: ['elevator', 'garage', 'parking', 'storage', 'pool', 'ac', 'wardrobes'],
    photos: [],
    // 'embed': calendario dentro de la página · 'link': abre Cal.com en otra pestaña
    // (por si Cal.com no admitiera incrustarse).
    bookingMode: 'embed',
    text: {
      es: {
        title: 'Vivienda recién reformada de 130 m² en Mijas',
        headline: 'Recién reformada · 3 habitaciones · 2 baños',
        seoTitle: 'Vivienda reformada de 130 m² y 3 hab. en Mijas · 365.000 € | Ledens',
        seoDescription: 'Vivienda recién reformada en Mijas (Málaga): 130 m², 3 habitaciones, 2 baños, ascensor, garaje, trastero y piscina. 365.000 €. Concierta tu visita.',
        description: [
          'Vivienda recién reformada de 130 m² en Mijas, en la Costa del Sol, con 3 habitaciones y 2 baños.',
          'Cuenta con aire acondicionado en todas las estancias, armarios empotrados y ascensor.',
          'Dispone además de garaje, aparcamiento, trastero y piscina.',
        ],
      },
      en: {
        title: 'Newly renovated 130 m² home in Mijas',
        headline: 'Newly renovated · 3 bedrooms · 2 bathrooms',
        seoTitle: 'Renovated 130 m² home with 3 bedrooms in Mijas · €365,000 | Ledens',
        seoDescription: 'Newly renovated home in Mijas (Málaga): 130 m², 3 bedrooms, 2 bathrooms, lift, garage, storage room and swimming pool. €365,000. Book a viewing.',
        description: [
          'Newly renovated 130 m² home in Mijas, on the Costa del Sol, with 3 bedrooms and 2 bathrooms.',
          'It has air conditioning in every room, built-in wardrobes and a lift.',
          'It also comes with a garage, a parking space, a storage room and a swimming pool.',
        ],
      },
    },
  },
];

export const featureLabels = {
  es: {
    elevator: 'Ascensor', garage: 'Garaje', parking: 'Aparcamiento', storage: 'Trastero', pool: 'Piscina',
    ac: 'Aire acondicionado en todas las estancias', wardrobes: 'Armarios empotrados',
  },
  en: {
    elevator: 'Lift', garage: 'Garage', parking: 'Parking', storage: 'Storage room', pool: 'Swimming pool',
    ac: 'Air conditioning in every room', wardrobes: 'Built-in wardrobes',
  },
};

// Textos de las dos casillas comerciales OPCIONALES (nunca necesarias para reservar una visita).
export const consents = {
  es: {
    propertyAlerts: 'Deseo recibir información sobre futuros inmuebles y oportunidades inmobiliarias de Ledens.',
    renovationMarketing: 'Deseo recibir información comercial sobre servicios, novedades y promociones de reformas de Ledens.',
  },
  en: {
    propertyAlerts: 'I would like to receive information about future properties and real estate opportunities from Ledens.',
    renovationMarketing: 'I would like to receive commercial information about Ledens renovation services, news and offers.',
  },
};

export const findProperty = (slug) => PROPERTIES.find((p) => p.slug === slug && p.published) || null;
export const publishedProperties = () => PROPERTIES.filter((p) => p.published);
