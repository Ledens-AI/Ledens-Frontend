import { PDFDocument, StandardFonts } from 'pdf-lib';
// Fictitious budget PDF exported from a spreadsheet whose cells are aligned to
// the top: the first line of every cell sits on the baseline of the figures
// and wraps downwards; headers are centred in their columns. It reproduces
// what the old reader misplaced (presupuestos-reparar-textos.test.js):
// «pared lisa.», the short last line of a description, nearer the next
// partida's figures and the name column's centre; a name line that runs up to
// the description (fewer than 4 pt between them); «campana)», a short last
// line of a name, nearer the code column's centre.
export async function celdasArriba() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([842, 595]);
  const size = 8, width = (s) => font.widthOfTextAtSize(s, size);
  const t = (s, x, y) => page.drawText(s, { x, y, size, font });
  const touching = 'Adecuación local de tomas de agua fría y';
  const X = { chapter: 30, code: 95, name: 162, desc: Math.ceil(162 + width(touching)) + 2, unit: 600, qty: 640, price: 690, total: 760, end: 830 };
  const centred = (s, from, to, y) => t(s, (from + to) / 2 - width(s) / 2, y);
  centred('Capítulo', X.chapter, X.code, 520); centred('Código', X.code, X.name, 520); centred('Partida', X.name, X.desc, 520);
  centred('Descripción', X.desc, X.unit, 520); centred('Unidad', X.unit, X.qty, 520); centred('Cantidad', X.qty, X.price, 520);
  centred('Precio unitario', X.price, X.total, 526); centred('con IVA', X.price, X.total, 514); centred('Importe con IVA', X.total, X.end, 520);
  const row = (y, { chapter, code, name, desc, unit, qty, price, total } = {}) => {
    if (chapter) t(chapter, X.chapter + 2, y); if (code) centred(code, X.code, X.name, y);
    if (name) t(name, X.name, y); if (desc) t(desc, X.desc, y); if (unit) centred(unit, X.unit, X.qty, y);
    if (qty) centred(qty, X.qty, X.price, y); if (price) t(price, X.total - 4 - width(price), y); if (total) t(total, X.end - 4 - width(total), y);
  };
  row(500, { chapter: '1. Demoliciones', desc: 'Subtotal de partidas CONFIRMADAS', total: '342,80 €' });
  row(485, { chapter: '1. Demoliciones', code: 'PA-144', name: 'Demolición de alicatado de paredes de', desc: 'Demolición del alicatado cerámico existente en paredes', unit: 'm²', qty: '1,90', price: '12,00 €', total: '22,80 €' });
  row(475, { name: 'la cocina y el lavadero', desc: 'de la cocina, con carga de residuos, para dejar la' });
  row(465, { desc: 'pared lisa.' });
  row(453, { chapter: '1. Demoliciones', code: 'PA-157', name: touching, unit: 'ud', qty: '2', price: '160,00 €', total: '320,00 €' });
  t('Adecuación de tomas para un aparato sanitario,', X.desc, 453);
  row(443, { name: 'caliente para aparato sanitario', desc: 'con desplazamiento máximo de 1 m.' });
  row(420, { chapter: '2. Electricidad', desc: 'Subtotal de partidas CONFIRMADAS', total: '480,00 €' });
  row(405, { chapter: '2. Electricidad', code: 'SIN PARTIDA', name: 'Instalación eléctrica en cocina (horno,', desc: 'Puntos de toma de corriente para los', unit: 'ud', qty: '6', price: '20,00 €', total: '120,00 €' });
  row(395, { name: 'vitrocerámica y', desc: 'electrodomésticos, con cajas y cableado.' });
  row(385, { name: 'campana)' });
  row(373, { chapter: '2. Electricidad', code: 'PA-022', name: 'Montaje de puntos de luz', desc: 'Montaje y conexionado de puntos de luz.', unit: 'ud', qty: '18', price: '20,00 €', total: '360,00 €' });
  t('Página 1 de 1', 400, 40);
  return Buffer.from(await doc.save());
}

// What the PDF says, line by line.
export const PARTIDAS_CELDAS_ARRIBA = [
  ['PA-144', 'Demolición de alicatado de paredes de la cocina y el lavadero', 'Demolición del alicatado cerámico existente en paredes de la cocina, con carga de residuos, para dejar la pared lisa.'],
  ['PA-157', 'Adecuación local de tomas de agua fría y caliente para aparato sanitario', 'Adecuación de tomas para un aparato sanitario, con desplazamiento máximo de 1 m.'],
  ['SIN PARTIDA', 'Instalación eléctrica en cocina (horno, vitrocerámica y campana)', 'Puntos de toma de corriente para los electrodomésticos, con cajas y cableado.'],
  ['PA-022', 'Montaje de puntos de luz', 'Montaje y conexionado de puntos de luz.'],
];

// The same columns with every cell centred on its figures, where the first
// partida of each chapter fits on one line: no text between a chapter row and
// its first figures, as in a top-aligned table, but a three-line name has a
// line above its figures as well as below. Read by proximity, as always.
export async function celdasCentradas() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([842, 595]);
  const size = 8, width = (s) => font.widthOfTextAtSize(s, size);
  const t = (s, x, y) => page.drawText(s, { x, y, size, font });
  const X = { chapter: 30, code: 95, name: 162, desc: 250, unit: 450, qty: 640, price: 690, total: 760, end: 830 };
  const centred = (s, from, to, y) => t(s, (from + to) / 2 - width(s) / 2, y);
  centred('Capítulo', X.chapter, X.code, 520); centred('Código', X.code, X.name, 520); centred('Partida', X.name, X.desc, 520);
  centred('Descripción', X.desc, X.unit, 520); centred('Unidad', X.unit, X.qty, 520); centred('Cantidad', X.qty, X.price, 520);
  centred('Precio unitario', X.price, X.total, 520); centred('Importe con IVA', X.total, X.end, 520);
  const row = (y, { chapter, code, name, desc, unit, qty, price, total } = {}) => {
    if (chapter) t(chapter, X.chapter + 2, y); if (code) centred(code, X.code, X.name, y);
    if (name) t(name, X.name + 2, y); if (desc) t(desc, X.desc + 2, y); if (unit) centred(unit, X.unit, X.qty, y);
    if (qty) centred(qty, X.qty, X.price, y); if (price) t(price, X.total - 4 - width(price), y); if (total) t(total, X.end - 4 - width(total), y);
  };
  const figures = (qty, price, total) => ({ unit: 'ud', qty, price, total });
  row(500, { chapter: '1. Albañilería', desc: 'Subtotal de partidas CONFIRMADAS', total: '300,00 €' });
  row(485, { chapter: '1. Albañilería', code: 'PA-001', name: 'Partida A', desc: 'Descripción de la partida A.', ...figures('1', '100,00 €', '100,00 €') });
  row(468, { name: 'Primera línea B' });
  row(458, { chapter: '1. Albañilería', code: 'PA-002', name: 'Centro B', desc: 'Descripción de la partida B.', ...figures('2', '100,00 €', '200,00 €') });
  row(448, { name: 'Última línea B' });
  row(425, { chapter: '2. Pintura', desc: 'Subtotal de partidas CONFIRMADAS', total: '150,00 €' });
  row(410, { chapter: '2. Pintura', code: 'PA-003', name: 'Partida C', desc: 'Descripción de la partida C.', ...figures('1', '50,00 €', '50,00 €') });
  row(393, { name: 'Primera línea D' });
  row(383, { chapter: '2. Pintura', code: 'PA-004', name: 'Centro D', desc: 'Descripción de la partida D.', ...figures('1', '100,00 €', '100,00 €') });
  row(373, { name: 'Última línea D' });
  t('Página 1 de 1', 400, 40);
  return Buffer.from(await doc.save());
}
export const PARTIDAS_CELDAS_CENTRADAS = [
  ['PA-001', 'Partida A', 'Descripción de la partida A.'],
  ['PA-002', 'Primera línea B Centro B Última línea B', 'Descripción de la partida B.'],
  ['PA-003', 'Partida C', 'Descripción de la partida C.'],
  ['PA-004', 'Primera línea D Centro D Última línea D', 'Descripción de la partida D.'],
];
