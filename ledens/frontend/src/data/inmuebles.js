// Textos de consentimiento de las consultas de inmuebles. Los inmuebles ya NO viven aquí:
// se administran desde el panel (/plataforma → Inmuebles) y la web los lee de
// /api/inmuebles/catalogo, de modo que publicar o editar no requiere desplegar nada.

// Versión de los textos de consentimiento (abajo, `consents`). Al cambiar cualquiera de
// ellos (ES o EN): versión nueva aquí Y en backend/src/marketing/validation.js.
export const CONSENT_VERSION = 'inmuebles-2026-12-18';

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

