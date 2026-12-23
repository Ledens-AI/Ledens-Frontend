// Fuente de iconos recortada a los que usa la aplicación (Remix Icon 4.2.0, la de antes por CDN).
// Se ejecuta a mano al usar un icono nuevo (test/iconos.test.js avisa):
//   npm i --no-save remixicon@4.2.0 subset-font && node scripts/subset-iconos.mjs
import fs from 'node:fs';
import subsetFont from 'subset-font';
import { iconosUsados } from './iconos-usados.mjs';

const root = new URL('../', import.meta.url).pathname;
const RI = `${root}node_modules/remixicon/fonts/`;
const css = fs.readFileSync(`${RI}remixicon.css`, 'utf8');
const codigos = new Map([...css.matchAll(/\.(ri-[a-z0-9-]+):before\s*\{\s*content:\s*"\\([0-9a-f]+)";/g)].map((m) => [m[1], m[2]]));
const usados = iconosUsados(`${root}src`).filter((n) => codigos.has(n));

const texto = usados.map((n) => String.fromCodePoint(parseInt(codigos.get(n), 16))).join('');
const fuente = await subsetFont(fs.readFileSync(`${RI}remixicon.ttf`), texto, { targetFormat: 'woff2' });
fs.mkdirSync(`${root}src/assets/fonts`, { recursive: true });
fs.writeFileSync(`${root}src/assets/fonts/iconos.woff2`, fuente);
fs.writeFileSync(`${root}src/styles/iconos.css`, `/* Generado por scripts/subset-iconos.mjs a partir de Remix Icon 4.2.0 (Apache 2.0). No editar a mano. */
@font-face {
  font-family: 'remixicon';
  src: url('../assets/fonts/iconos.woff2') format('woff2');
  font-display: swap;
}
[class^='ri-'], [class*=' ri-'] {
  font-family: 'remixicon' !important;
  font-style: normal;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}
${usados.map((n) => `.${n}:before { content: '\\${codigos.get(n)}'; }`).join('\n')}
`);
console.log(`${usados.length} iconos, ${(fuente.length / 1024).toFixed(1)} KB`);
