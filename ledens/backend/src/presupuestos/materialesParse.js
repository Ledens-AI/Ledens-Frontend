// Lee lo que una descripción de factura de un proveedor (Obramat, Leroy Merlin…)
// dice del producto: sus medidas (31x60 cm, Ø32, espesor) y lo que trae una unidad
// de compra (caja de 1,44 m², saco de 25 kg, bote de 5 l, bolsa de 200 uds).
// Es una lectura **orientativa** del texto impreso: la descripción original se
// conserva siempre entera y un administrador corrige el contenido a mano (lo
// corregido no lo vuelve a tocar la sincronización). Nunca inventa: lo que no se
// reconoce con claridad no se rellena.

const NUM = '(\\d+(?:[.,]\\d+)?)';
const num = (s) => Number(String(s).replace(',', '.'));
const round = (n, d = 4) => Math.round(n * 10 ** d) / 10 ** d;
const MM = { mm: 1, cm: 10, m: 1000 };

// Unidades canónicas de una receta: m², m³, m, kg, l, ud.
export function canonUnit(unit) {
  const s = String(unit || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/²/g, '2').replace(/³/g, '3').replace(/[.\s]/g, '');
  if (!s) return null;
  if (/^(m2|mt2|mts2|metro2|metros2|metrocuadrado|metroscuadrados)$/.test(s)) return 'm²';
  if (/^(m3|mt3|mts3|metrocubico|metroscubicos)$/.test(s)) return 'm³';
  if (/^(m|ml|mt|mts|metro|metros|metrolineal|metroslineales)$/.test(s)) return 'm';
  if (/^(kg|kgs|kilo|kilos|kilogramo|kilogramos)$/.test(s)) return 'kg';
  if (/^(l|lt|lts|litro|litros)$/.test(s)) return 'l';
  if (/^(ud|uds|u|un|und|unid|unidad|unidades|pza|pzas|pieza|piezas)$/.test(s)) return 'ud';
  return s; // caja, saco, rollo, bote…: se compara tal cual
}

// "UNID." de Obramat → ud; otras unidades se conservan en minúsculas.
export function purchaseUnit(unit) {
  const c = canonUnit(unit);
  return c || 'ud';
}

// Medidas impresas: 31X60, 60 x 60 x 2 cm, 2,5x40x1,2 m. Sin unidad se supone cm
// (mm por encima de 300) y se marca como inferida.
function medidas(text) {
  const m = text.match(new RegExp(`${NUM}\\s*[x×]\\s*${NUM}(?:\\s*[x×]\\s*${NUM})?\\s*(mm|cm|m)?(?![a-z0-9])`, 'i'));
  if (!m) return null;
  const values = [m[1], m[2], m[3]].filter(Boolean).map(num);
  if (values.some((v) => !(v > 0))) return null;
  const explicit = m[4] ? m[4].toLowerCase() : null;
  const unit = explicit || (Math.max(...values) > 300 ? 'mm' : 'cm');
  const mm = values.map((v) => round(v * MM[unit], 2));
  const out = { medidas_mm: mm, medidas_texto: m[0].trim() };
  if (!explicit) out.unidad_inferida = true;
  if (mm.length === 2) { out.largo_mm = Math.max(...mm); out.ancho_mm = Math.min(...mm); }
  return out;
}

function diametro(text) {
  const m = text.match(new RegExp(`(?:Ø|ø|\\bDI[AÁ]M(?:ETRO)?\\.?)\\s*${NUM}\\s*(mm|cm)?`, 'i'));
  if (!m) return null;
  return round(num(m[1]) * MM[(m[2] || 'mm').toLowerCase()], 2);
}

function espesor(text) {
  const m = text.match(new RegExp(`(?:\\bESP(?:ESOR)?\\.?|\\bGROSOR|\\bE\\s*=)\\s*[=:]?\\s*${NUM}\\s*(mm|cm)\\b`, 'i'))
    || text.match(new RegExp(`${NUM}\\s*(mm|cm)\\s*(?:DE\\s+)?(?:ESPESOR|GROSOR)`, 'i'));
  if (!m) return null;
  return round(num(m[1]) * MM[m[2].toLowerCase()], 2);
}

// Lo que trae UNA unidad de compra. Por orden: superficie, peso, volumen, unidades, longitud.
function contenido(text) {
  let m = text.match(new RegExp(`${NUM}\\s*(?:m2|m²|mt2|mts2)(?![a-z0-9])`, 'i'));
  if (m && num(m[1]) > 0) return { qty: round(num(m[1])), unit: 'm²' };
  m = text.match(new RegExp(`${NUM}\\s*(kgs?|kilos?)(?![a-z])`, 'i'));
  if (m && num(m[1]) > 0) return { qty: round(num(m[1])), unit: 'kg' };
  m = text.match(new RegExp(`${NUM}\\s*(grs?|g)(?![a-z0-9])`, 'i'));
  if (m && num(m[1]) >= 10) return { qty: round(num(m[1]) / 1000), unit: 'kg' };
  m = text.match(new RegExp(`${NUM}\\s*(litros?|lts?|l)(?![a-z0-9])`, 'i'));
  if (m && num(m[1]) > 0) return { qty: round(num(m[1])), unit: 'l' };
  // «ML» son mililitros en cartuchos y botes (≥ 100) y metros lineales en el resto.
  m = text.match(new RegExp(`${NUM}\\s*ml(?![a-z0-9])`, 'i'));
  if (m && num(m[1]) >= 100) return { qty: round(num(m[1]) / 1000), unit: 'l' };
  m = text.match(new RegExp(`(?:\\bpack|\\bcaja|\\bbolsa|\\bblister|\\bset|\\bjuego|\\blote|\\bde)\\s*(?:de\\s*)?(\\d{1,5})\\s*(?:uds?|unidades|pzas?|piezas|u)(?![a-z])`, 'i'))
    || text.match(/\b(\d{1,5})\s*(?:uds?|unidades|pzas?|piezas)(?![a-z])/i);
  if (m && num(m[1]) > 1) return { qty: num(m[1]), unit: 'ud' };
  m = text.match(new RegExp(`(?:\\brollo|\\bbarra|\\btubo|\\bcable|\\bmanguera|\\bperfil)[^\\d]{0,20}${NUM}\\s*(?:m|mt|mts|metros|ml)(?![a-z0-9])`, 'i'));
  if (m && num(m[1]) > 0) return { qty: round(num(m[1])), unit: 'm' };
  return null;
}

// description → { dims, content }. `dims` es un objeto plano (jsonb); `content`
// { qty, unit } o null.
export function parseProducto(description) {
  const text = String(description || '').replace(/\s+/g, ' ').trim();
  const dims = {};
  const med = medidas(text);
  if (med) Object.assign(dims, med);
  const d = diametro(text);
  if (d) dims.diametro_mm = d;
  const e = espesor(text);
  if (e) dims.espesor_mm = e;
  return { dims, content: text ? contenido(text) : null };
}
