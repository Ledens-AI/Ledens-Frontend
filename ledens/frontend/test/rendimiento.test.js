// Fase 2 del SEO técnico: fotos, tipografías e iconos (CLAUDE.md, «Rendimiento de la web pública»).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ANCHOS, ANCHOS_MOVIL, PRINCIPALES } from '../src/lib/fotos.js';
import { scriptPrecarga } from '../src/lib/precarga.js';
import { SERVICIOS } from '../src/data/servicios.js';
import { iconosUsados } from '../scripts/iconos-usados.mjs';

const raiz = new URL('../', import.meta.url).pathname;
const leer = (f) => fs.readFileSync(`${raiz}${f}`, 'utf8');
const kb = (f) => fs.statSync(`${raiz}${f}`).size / 1024;

// Nombres escritos en el código que Remix Icon 4.2.0 no tiene (ya no se veían con la fuente del CDN).
const SIN_GLIFO = ['ri-cookie-line', 'ri-hard-hat-line'];

test('todos los iconos usados están en la fuente recortada (si falla: scripts/subset-iconos.mjs)', () => {
  const css = leer('src/styles/iconos.css');
  const faltan = iconosUsados(`${raiz}src`).filter((n) => !SIN_GLIFO.includes(n) && !css.includes(`.${n}:before`));
  assert.deepEqual(faltan, []);
});

test('tipografías e iconos se sirven desde nuestro dominio, sin hojas externas que bloqueen', () => {
  const html = leer('index.html');
  assert.doesNotMatch(html, /fonts\.googleapis|fonts\.gstatic|jsdelivr/);
  for (const hoja of ['src/styles/fonts.css', 'src/styles/iconos.css']) {
    assert.doesNotMatch(leer(hoja), /url\(['"]?https?:/);
    assert.match(leer(hoja), /font-display: swap/);
  }
  assert.ok(kb('src/assets/fonts/iconos.woff2') < 30);
});

const claves = [...new Set([
  ...SERVICIOS.flatMap((s) => [s.hero.imgKey, ...(s.cases || []).map((c) => c.imgKey)]),
  ...[...(leer('src/components/Carousel.jsx') + leer('src/components/Galeria.jsx')).matchAll(/img: '(\w+)'/g)].map((m) => m[1]),
])];

test('cada foto tiene sus variantes AVIF y WebP, y los héroes su recorte para móvil', () => {
  assert.ok(claves.length >= 10);
  for (const f of ['avif', 'webp']) {
    for (const c of claves) for (const w of ANCHOS) assert.ok(kb(`src/images/opt/${c}-${w}.${f}`), `${c}-${w}.${f}`);
    for (const s of SERVICIOS) for (const w of ANCHOS_MOVIL) assert.ok(kb(`src/images/opt/${s.hero.imgKey}-s${w}.${f}`));
    for (const w of ANCHOS_MOVIL) assert.ok(kb(`src/images/opt/tilos19-v${w}.${f}`));
  }
});

test('las fotos principales y el logo pesan poco', () => {
  assert.ok(kb('src/images/opt/tilos19-v960.avif') < 60);
  for (const s of SERVICIOS) assert.ok(kb(`src/images/opt/${s.hero.imgKey}-s960.avif`) < 120, s.slug);
  assert.ok(kb('src/assets/logo-ledens-isotype.png') < 15);
});

test('la foto principal nunca va en diferido y lleva prioridad alta', () => {
  assert.match(leer('src/components/Carousel.jsx'), /prioridad=\{i === 0 \? 'alta' : 'normal'\}/);
  assert.match(leer('src/components/ServicioPage.jsx'), /uso=\{PRINCIPALES\.servicio\} prioridad="alta"/);
  assert.match(leer('src/components/Foto.jsx'), /fetchpriority: 'high'/);
});

test('el HTML precarga la foto principal de la portada y de cada servicio, y solo ahí', () => {
  const codigo = scriptPrecarga({ '/': { clave: 'tilos19', uso: 'portada' }, '/servicios/pladur': { clave: 'tilos03', uso: 'servicio' } }, (n) => `/assets/${n}`);
  const ejecutar = (pathname, movil) => {
    const puestos = [];
    const document = { createElement: () => ({ a: {}, setAttribute(k, v) { this.a[k] = v; } }), head: { appendChild: (l) => puestos.push(l) } };
    new Function('location', 'matchMedia', 'document', codigo)({ pathname }, () => ({ matches: movil }), document);
    return puestos.map((l) => l.a.imagesrcset);
  };
  assert.match(ejecutar('/', true)[0], /tilos19-v600\.avif 600w/);
  assert.match(ejecutar('/', false)[0], /tilos19-1600\.avif 1600w/);
  assert.match(ejecutar('/servicios/pladur/', true)[0], /tilos03-s960\.avif/);
  assert.deepEqual(ejecutar('/auth', true), []);
  assert.ok(PRINCIPALES.portada.sizes && PRINCIPALES.servicio.sizesMovil);
});
