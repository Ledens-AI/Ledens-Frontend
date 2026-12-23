// Genera las variantes AVIF/WebP de las fotos de la web pública en src/images/opt (se versionan).
// Se ejecuta a mano al añadir o cambiar una foto; sharp no es dependencia del build:
//   npm i --no-save sharp && node scripts/optimizar-imagenes.mjs
import fs from 'node:fs';
import sharp from 'sharp';
import { SERVICIOS } from '../src/data/servicios.js';

// clave (la «imgKey» de data/servicios.js) → original en src/images
const FOTOS = {
  tilos02: 'Tilos 57-02', tilos03: 'Tilos 57-03', tilos04: 'Tilos 57-04', tilos05: 'Tilos 57-05',
  tilos17: 'Tilos 57-17', tilos19: 'Tilos 57-19', tilos23: 'Tilos 57-23', tilos24: 'Tilos 57-24',
  img1470: 'IMG_1470', img1478: 'IMG_1478', img1492: 'IMG_1492', img1640: 'IMG_1640', img1641: 'IMG_1641',
};
const ANCHOS = [640, 960, 1600];
// Recortes centrados para móvil (ancho / alto): el hueco vertical solo enseña el centro de una
// foto apaisada. «v» = hero de portada (pantalla completa), «s» = hero de servicio.
const RECORTES = { v: { ratio: 5 / 8, anchos: [600, 960], claves: ['tilos19', 'tilos05', 'img1478', 'tilos02', 'tilos17', 'img1641'] },
  s: { ratio: 3 / 4, anchos: [600, 960], claves: null } };

const src = new URL('../src/images/', import.meta.url).pathname;
const out = `${src}opt/`;
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

async function guardar(imagen, nombre) {
  await imagen.clone().avif({ quality: 50, effort: 6 }).toFile(`${out}${nombre}.avif`);
  await imagen.clone().webp({ quality: 72, effort: 6 }).toFile(`${out}${nombre}.webp`);
}

RECORTES.s.claves = [...new Set(SERVICIOS.map((s) => s.hero.imgKey))];

for (const [clave, original] of Object.entries(FOTOS)) {
  const base = await sharp(`${src}${original}.webp`).rotate().toBuffer({ resolveWithObject: true });
  const { width, height } = base.info;
  for (const w of ANCHOS) await guardar(sharp(base.data).resize({ width: Math.min(w, width) }), `${clave}-${w}`);
  for (const [sufijo, { ratio, anchos, claves }] of Object.entries(RECORTES)) {
    if (!claves.includes(clave)) continue;
    const cw = Math.min(width, Math.round(height * ratio));
    const recorte = await sharp(base.data).extract({ left: Math.round((width - cw) / 2), top: 0, width: cw, height }).toBuffer();
    for (const w of anchos) await guardar(sharp(recorte).resize({ width: Math.min(w, cw) }), `${clave}-${sufijo}${w}`);
  }
}
console.log(`${fs.readdirSync(out).length} ficheros en src/images/opt`);
