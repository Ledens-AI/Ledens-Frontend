// Precarga de la foto principal (LCP). La página se pinta con JavaScript, así que sin esto el
// navegador no sabe qué foto pedir hasta haber descargado y ejecutado todo. La escribe el build.
import { ANCHOS, ANCHOS_MOVIL, MOVIL, PRINCIPALES } from './fotos.js';

/** `fichero(nombre)` → URL publicada de src/images/opt/<nombre>. */
export function scriptPrecarga(paginas, fichero) {
  const conjunto = (nombre, anchos) => anchos.map((w) => `${fichero(`${nombre}${w}.avif`)} ${w}w`).join(', ');
  const mapa = Object.fromEntries(Object.entries(paginas).map(([ruta, { clave, uso }]) => {
    const { recorte, sizes, sizesMovil } = PRINCIPALES[uso];
    return [ruta, { d: [conjunto(`${clave}-`, ANCHOS), sizes], m: [conjunto(`${clave}-${recorte}`, ANCHOS_MOVIL), sizesMovil] }];
  }));
  return `(function(){var p=${JSON.stringify(mapa)}[location.pathname.replace(/(.)\\/$/,'$1')];if(!p)return;`
    + `var f=matchMedia(${JSON.stringify(MOVIL)}).matches?p.m:p.d,l=document.createElement('link');`
    + `l.rel='preload';l.as='image';l.type='image/avif';l.setAttribute('imagesrcset',f[0]);l.setAttribute('imagesizes',f[1]);`
    + `l.setAttribute('fetchpriority','high');document.head.appendChild(l)})()`;
}
