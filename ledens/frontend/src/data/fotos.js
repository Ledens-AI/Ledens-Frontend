// Variantes generadas por scripts/optimizar-imagenes.mjs (src/images/opt).
import { ANCHOS, ANCHOS_MOVIL } from '../lib/fotos.js';

const URLS = import.meta.glob('../images/opt/*.{avif,webp}', { eager: true, query: '?url', import: 'default' });
const url = (nombre) => URLS[`../images/opt/${nombre}`];

export const srcSet = (clave, formato, recorte = '') => (recorte ? ANCHOS_MOVIL : ANCHOS)
  .map((w) => `${url(`${clave}-${recorte}${w}.${formato}`)} ${w}w`).join(', ');

export const respaldo = (clave) => url(`${clave}-960.webp`);
