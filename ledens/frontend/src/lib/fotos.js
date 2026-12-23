// Lo que comparten <Foto> y la precarga que escribe el build (vite.config.js): los dos tienen que
// pedir exactamente el mismo fichero, o la foto principal se descargaría dos veces.
export const ANCHOS = [640, 960, 1600];
export const ANCHOS_MOVIL = [600, 960];
export const MOVIL = '(max-width: 600px) and (orientation: portrait)';

// `recorte`: variante vertical para móvil. `sizes` tiene en cuenta que la foto cubre el hueco
// (object-fit: cover): manda la altura del hueco, no solo su ancho.
export const PRINCIPALES = {
  portada: { recorte: 'v', sizes: '(min-width: 1001px) max(60vw, 130vh), max(100vw, 135vh)', sizesMovil: 'max(100vw, 62.5vh)' },
  servicio: { recorte: 's', sizes: '(min-width: 1001px) max(100vw, 900px), max(100vw, 900px)', sizesMovil: '130vw' },
};
