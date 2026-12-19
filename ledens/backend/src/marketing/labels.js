// Textos de los códigos que el servidor usa al generar SEO y datos estructurados (la web
// y el panel tienen los suyos para la interfaz).
export const TYPE_LABELS = {
  es: { flat: 'Piso', penthouse: 'Ático', duplex: 'Dúplex', villa: 'Chalet', townhouse: 'Adosado', studio: 'Estudio', commercial: 'Local', land: 'Terreno', other: 'Inmueble' },
  en: { flat: 'Flat', penthouse: 'Penthouse', duplex: 'Duplex', villa: 'Villa', townhouse: 'Townhouse', studio: 'Studio', commercial: 'Commercial property', land: 'Plot of land', other: 'Property' },
};
export const CONDITION_LABELS = {
  es: { new_build: 'Obra nueva', excellent: 'Excelente estado', recently_renovated: 'Recién reformado', good: 'Buen estado', needs_partial_reform: 'Necesita reforma parcial', needs_full_reform: 'Necesita reforma integral' },
  en: { new_build: 'New build', excellent: 'Excellent condition', recently_renovated: 'Recently renovated', good: 'Good condition', needs_partial_reform: 'Needs partial refurbishment', needs_full_reform: 'Needs full refurbishment' },
};
export const OPERATION_LABELS = {
  es: { sale: 'en venta', rent: 'en alquiler' },
  en: { sale: 'for sale', rent: 'for rent' },
};
export const eur = (n, lang) => new Intl.NumberFormat(lang === 'en' ? 'en-GB' : 'es-ES', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(n);
