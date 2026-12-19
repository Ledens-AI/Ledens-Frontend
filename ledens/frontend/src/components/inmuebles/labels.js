// Etiquetas de los códigos que devuelve la API pública (tipo, estado de conservación…).
// Las características (ascensor, piscina…) llegan ya con su texto ES/EN desde el catálogo.
export const TYPE = {
  es: { flat: 'Piso', penthouse: 'Ático', duplex: 'Dúplex', villa: 'Chalet', townhouse: 'Adosado', studio: 'Estudio', commercial: 'Local', land: 'Terreno', other: 'Inmueble' },
  en: { flat: 'Flat', penthouse: 'Penthouse', duplex: 'Duplex', villa: 'Villa', townhouse: 'Townhouse', studio: 'Studio', commercial: 'Commercial property', land: 'Plot of land', other: 'Property' },
};
export const CONDITION = {
  es: { new_build: 'Obra nueva', excellent: 'Excelente estado', recently_renovated: 'Recién reformado', good: 'Buen estado', needs_partial_reform: 'Necesita reforma parcial', needs_full_reform: 'Necesita reforma integral' },
  en: { new_build: 'New build', excellent: 'Excellent condition', recently_renovated: 'Recently renovated', good: 'Good condition', needs_partial_reform: 'Needs partial refurbishment', needs_full_reform: 'Needs full refurbishment' },
};
export const FURNISHED = {
  es: { yes: 'Amueblado', partial: 'Parcialmente amueblado', no: 'Sin amueblar' },
  en: { yes: 'Furnished', partial: 'Partly furnished', no: 'Unfurnished' },
};
export const STATUS_BADGE = {
  es: { reserved: 'Reservado', sold: 'Vendido' },
  en: { reserved: 'Reserved', sold: 'Sold' },
};
export const DOC_TYPE = {
  es: { floor_plan: 'Plano', brochure: 'Dossier', video: 'Vídeo', virtual_tour: 'Visita virtual', quality_report: 'Memoria de calidades', energy_certificate: 'Certificado energético', renovation: 'Reforma', other_public: 'Documento' },
  en: { floor_plan: 'Floor plan', brochure: 'Brochure', video: 'Video', virtual_tour: 'Virtual tour', quality_report: 'Specification', energy_certificate: 'Energy certificate', renovation: 'Renovation', other_public: 'Document' },
};
export const ORIENTATION = { N: 'N', NE: 'NE', E: 'E', SE: 'SE', S: 'S', SO: 'SO', O: 'O', NO: 'NO' };

/** El texto en el idioma de la web (con respaldo al otro). */
export const pick = (bi, lang) => (bi ? bi[lang] || bi.es || bi.en || '' : '');

// Estancia de una fotografía (filtro de la galería ampliada).
export const ROOM = {
  es: { living_room: 'Salón', kitchen: 'Cocina', bedroom: 'Dormitorios', bathroom: 'Baños', terrace: 'Terraza', facade: 'Fachada', garage: 'Garaje', storage: 'Trastero', common_areas: 'Zonas comunes', pool: 'Piscina', before_renovation: 'Antes de la reforma', after_renovation: 'Después de la reforma', other: 'Otras' },
  en: { living_room: 'Living room', kitchen: 'Kitchen', bedroom: 'Bedrooms', bathroom: 'Bathrooms', terrace: 'Terrace', facade: 'Façade', garage: 'Garage', storage: 'Storage room', common_areas: 'Common areas', pool: 'Pool', before_renovation: 'Before renovation', after_renovation: 'After renovation', other: 'Other' },
};
