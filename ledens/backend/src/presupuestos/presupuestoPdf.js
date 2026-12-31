import fs from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { EMISOR } from '../facturas/emisor.js';
import { euros } from '../facturas/pdf.js';

// The PDF of a presupuesto (A4), in Ledens' budget format: the company's header
// (same as its invoices), the client and the work, the lines by chapter with
// the chapter's subtotal, the totals (discount and VAT) and the conditions and
// exclusions. It is the document the team downloads to send to the client, so
// it carries only what the client may read: never the base de partidas links,
// annotations or team notes. Built from what `PresupuestosService.get` answers
// for the version, so it is exactly what the screen shows for that version.
const LOGO = fs.readFileSync(new URL('../facturas/logo.png', import.meta.url));
const hex = (h) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
const C = {
  ink: hex('#1F1F1F'), muted: hex('#6B6B68'), brand: hex('#5567AE'), band: hex('#8B96C8'), bandSoft: hex('#DDE3F3'),
  teal: hex('#C5E8E3'), line: hex('#3A3A38'), light: hex('#D4D4D0'), white: rgb(1, 1, 1),
};
const W = 595.28, H = 841.89, L = 40, R = W - 40, BOTTOM = 56;
// Table columns: code, partida, unit, quantity, unit price, amount.
const COLS = [L, L + 58, L + 300, L + 338, L + 392, L + 450, R];
const MAX_DESC_LINES = 24;

// 12345.678 → «12.345,678»: Spanish format with at least `min` and at most `max` decimals.
export function num(v, min, max) {
  const [i, f = ''] = Number(v).toFixed(max).split('.');
  let dec = f.replace(/0+$/, '');
  while (dec.length < min) dec += '0';
  return i.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + (dec ? `,${dec}` : '');
}
const madrid = new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', day: '2-digit', month: '2-digit', year: 'numeric' });

// The fixed texts and formats of each language. The English PDF reads the
// translated fields (`nameEn`, …, added by traducciones.js) and falls back to
// the text as written, which is what the translator leaves when it is English already.
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const UNITS_EN = { ud: 'unit', uds: 'units', u: 'unit', ml: 'lm', pa: 'l.s.', gl: 'l.s.', global: 'l.s.', dia: 'day', 'día': 'day', mes: 'month', hora: 'h' };
const english = (v) => Number(v).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const TEXTS = {
  es: {
    file: 'Presupuesto', heading: 'PRESUPUESTO', doc: 'Presupuesto', version: 'Versión', continued: 'continuación',
    columns: ['Código', 'Partida y descripción', 'Ud', 'Cantidad', 'Precio (€)', 'Importe (€)'],
    date: 'Fecha:', client: 'Cliente:', work: 'Obra:', address: 'Dirección:', extensionOf: 'Ampliación de:', phone: 'Teléfono',
    kind: { condicionada: 'Condicionada', decision: 'Pendiente de decisión del cliente', opcion: 'Opcional' }, notCounted: 'no suma en el total',
    summary: 'Resumen', amount: 'Importe', subtotal: 'Suma de partidas', discount: 'Descuento', base: 'Base imponible', vat: 'IVA', total: 'Total presupuesto',
    optional: (a) => `Las partidas opcionales o pendientes de decisión (${a} sin IVA) no están incluidas en el total: solo se suman si las elige el cliente al aprobar.`,
    notes: 'Condiciones y exclusiones', page: (i, n) => `Página ${i} de ${n}`,
    money: euros, num, pct: (v) => `${String(Number(v)).replace('.', ',')} %`, unit: (u) => u,
    day: (d) => madrid.format(d),
  },
  en: {
    file: 'Quote', heading: 'QUOTE', doc: 'Quote', version: 'Version', continued: 'continued',
    columns: ['Code', 'Item and description', 'Unit', 'Quantity', 'Price (€)', 'Amount (€)'],
    date: 'Date:', client: 'Client:', work: 'Project:', address: 'Address:', extensionOf: 'Extension of:', phone: 'Phone',
    kind: { condicionada: 'Conditional', decision: 'Awaiting the client’s decision', opcion: 'Option' }, notCounted: 'not included in the total',
    summary: 'Summary', amount: 'Amount', subtotal: 'Items subtotal', discount: 'Discount', base: 'Taxable base', vat: 'VAT', total: 'Total incl. VAT',
    optional: (a) => `Optional items and items awaiting a decision (${a} excl. VAT) are not included in the total: they are only added if the client chooses them when approving.`,
    notes: 'Terms and exclusions', page: (i, n) => `Page ${i} of ${n}`,
    money: (v) => `€${english(v)}`.replace('€-', '-€'),
    num: (v, min, max) => Number(v).toLocaleString('en-GB', { minimumFractionDigits: min, maximumFractionDigits: max }),
    pct: (v) => `${Number(v)}%`,
    unit: (u) => UNITS_EN[String(u || '').trim().toLowerCase().replace(/\.$/, '')] || u,
    day: (d) => {
      const [dd, mm, yyyy] = madrid.format(d).split('/');
      return `${Number(dd)} ${MONTHS[mm - 1]} ${yyyy}`;
    },
  },
};
export const plain = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);

export async function presupuestoPdf(d, { now = new Date(), lang = 'es' } = {}) {
  const v = d.version;
  const T = TEXTS[lang] || TEXTS.es;
  const tr = (o, k) => (lang === 'en' && o?.[`${k}En`]) || o?.[k];
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${T.doc} ${d.ref}`);
  pdf.setLanguage(lang === 'en' ? 'en-GB' : 'es-ES');
  pdf.setAuthor(EMISOR.nombre);
  pdf.setCreator('Ledens');
  pdf.setProducer('Ledens');
  pdf.setCreationDate(now);
  let page = pdf.addPage([W, H]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const italic = await pdf.embedFont(StandardFonts.HelveticaOblique);
  const logo = await pdf.embedPng(LOGO);

  // Standard fonts only encode WinAnsi: anything else becomes «?» instead of failing the document.
  const ok = new Map();
  const safe = (fnt, s) => [...String(s ?? '').replace(/[\r\n\t]+/g, ' ')].map((ch) => {
    const k = fnt.name + ch;
    if (!ok.has(k)) { try { fnt.encodeText(ch); ok.set(k, true); } catch { ok.set(k, false); } }
    return ok.get(k) ? ch : '?';
  }).join('');
  const width = (fnt, s, size) => fnt.widthOfTextAtSize(s, size);
  const text = (s, x, y, { f: fnt = font, size = 9.5, color = C.ink, align = 'left' } = {}) => {
    const t = safe(fnt, s);
    const w = width(fnt, t, size);
    page.drawText(t, { x: align === 'right' ? x - w : align === 'center' ? x - w / 2 : x, y, size, font: fnt, color });
  };
  const wrap = (s, fnt, size, maxWidth) => {
    const lines = [];
    for (const para of String(s ?? '').split(/\r?\n/)) {
      let line = '';
      for (let word of safe(fnt, para).split(/\s+/).filter(Boolean)) {
        while (width(fnt, word, size) > maxWidth) {
          let n = word.length - 1;
          while (n > 1 && width(fnt, word.slice(0, n), size) > maxWidth) n--;
          if (line) { lines.push(line); line = ''; }
          lines.push(word.slice(0, n));
          word = word.slice(n);
        }
        const next = line ? `${line} ${word}` : word;
        if (width(fnt, next, size) <= maxWidth) line = next;
        else { lines.push(line); line = word; }
      }
      lines.push(line);
    }
    return lines.length ? lines : [''];
  };
  const rect = (x, y, w, h, { fill, border, borderWidth = 0.6 } = {}) =>
    page.drawRectangle({ x, y, width: w, height: h, color: fill, borderColor: border, borderWidth: border ? borderWidth : 0 });
  const hline = (y, color = C.light, x1 = L, x2 = R) => page.drawLine({ start: { x: x1, y }, end: { x: x2, y }, thickness: 0.5, color });

  // Header: logo and wordmark on the left, the issuer on the right (as on the invoices).
  const top = H - 40;
  page.drawImage(logo, { x: L, y: top - 58, width: 58, height: 58 });
  text('Ledens', L + 66, top - 34, { f: bold, size: 30, color: C.brand });
  text('DESCUBRE  |  ANALIZA  |  RENTABILIZA', L + 68, top - 47, { size: 5.5, color: C.muted });
  [EMISOR.nombre, `CIF: ${EMISOR.cif}`, EMISOR.direccion, `${T.phone}: ${EMISOR.telefono} - Email: ${EMISOR.email}`]
    .forEach((s, i) => text(s, R, top - 10 - i * 15, { f: bold, size: 9, align: 'right' }));

  let y = top - 96;
  // A block of height h that does not fit above the bottom margin starts a new page
  // (with the running head, and the table header again when `table` is set).
  const header = () => {
    rect(L, y - 22, R - L, 22, { fill: C.band });
    T.columns.forEach((h, i) => {
      const [a, b] = [COLS[i], COLS[i + 1]];
      if (i === 1) text(h, a + 5, y - 15, { size: 8.5, color: C.white, f: bold });
      else if (i === 0) text(h, a + 4, y - 15, { size: 8.5, color: C.white, f: bold });
      else text(h, b - 5, y - 15, { size: 8.5, color: C.white, f: bold, align: i === 2 ? 'center' : 'right' });
    });
    y -= 22;
  };
  const ensure = (h, table = false) => {
    if (y - h >= BOTTOM) return;
    page = pdf.addPage([W, H]);
    text(`${T.doc} ${d.ref} · ${T.version} ${v.number} (${T.continued})`, L, H - 40, { f: bold, size: 9, color: C.muted });
    y = H - 64;
    if (table) header();
  };

  // Title and the data of the budget.
  text(T.heading, L, y, { f: bold, size: 18, color: C.brand });
  text(`Nº ${d.ref}  ·  ${T.version} ${v.number}`, R, y, { f: bold, size: 10, align: 'right' });
  y -= 26;
  const date = T.day(v.sentAt ? new Date(v.sentAt) : now);
  const rows = [[T.date, date], [T.client, d.client?.name || '—'], [T.work, tr(d, 'title')], [T.address, d.address || ''],
    ...(d.parent ? [[T.extensionOf, `${d.parent.ref} · ${tr(d.parent, 'title')}`]] : [])].filter(([, val]) => val);
  const valueX = L + 82;
  for (const [label, value] of rows) {
    const lines = wrap(value, bold, 9.5, R - valueX);
    ensure(13 * lines.length + 2);
    text(label, L, y);
    lines.forEach((l, i) => text(l, valueX, y - i * 13, { f: bold }));
    y -= 13 * lines.length + 2;
  }
  y -= 14;

  // Chapters and lines. Lines removed from an approved budget are not printed.
  const chapters = (v.chapters || []).map((c) => ({ ...c, items: (c.items || []).filter((i) => !i.removed) })).filter((c) => c.items.length);
  if (chapters.length) { ensure(22 + 24 + 40); header(); }
  const nameW = COLS[2] - COLS[1] - 10;
  chapters.forEach((c, ci) => {
    ensure(24 + 40, true);
    rect(L, y - 20, R - L, 20, { fill: C.bandSoft });
    const title = wrap(`${ci + 1}. ${tr(c, 'name')}`, bold, 9.5, COLS[5] - L - 90)[0];
    text(title, L + 5, y - 13.5, { f: bold });
    text(T.money(c.base), R - 5, y - 13.5, { f: bold, align: 'right' });
    y -= 20;
    c.items.forEach((it, ii) => {
      const name = wrap(tr(it, 'name'), bold, 9, nameW);
      let desc = it.description ? wrap(tr(it, 'description'), font, 7.5, nameW) : [];
      if (desc.length > MAX_DESC_LINES) desc = [...desc.slice(0, MAX_DESC_LINES - 1), `${desc[MAX_DESC_LINES - 1].replace(/\s*\S*$/, '')} …`];
      const note = T.kind[it.kind] ? `${T.kind[it.kind]}${it.counted ? '' : ` · ${T.notCounted}`}` : '';
      // Baselines: the name from 14 below the row's top, then the description and the note.
      const h = 14 + 11 * (name.length - 1) + (desc.length ? 10 + 9.5 * (desc.length - 1) : 0) + (note ? 11 : 0) + 9;
      ensure(h, true);
      let by = y - 14;
      name.forEach((l, k) => text(l, COLS[1] + 5, by - 11 * k, { f: bold, size: 9 }));
      by -= 11 * (name.length - 1);
      desc.forEach((l, k) => text(l, COLS[1] + 5, by - 10 - 9.5 * k, { size: 7.5, color: C.muted }));
      if (desc.length) by -= 10 + 9.5 * (desc.length - 1);
      if (note) text(note, COLS[1] + 5, by - 11, { f: italic, size: 7.5, color: C.brand });
      const first = y - 14, dim = it.counted ? C.ink : C.muted;
      text(it.code || `${ci + 1}.${ii + 1}`, COLS[0] + 4, first, { size: 8.5, color: C.muted });
      text(T.unit(it.unit), (COLS[2] + COLS[3]) / 2, first, { align: 'center', size: 8.5, color: dim });
      text(T.num(it.quantity, 0, 3), COLS[4] - 5, first, { align: 'right', size: 8.5, color: dim });
      text(T.num(it.unitPrice, 2, 4), COLS[5] - 5, first, { align: 'right', size: 8.5, color: dim });
      text(T.money(it.amount), COLS[6] - 5, first, { align: 'right', size: 8.5, f: bold, color: dim });
      y -= h;
      hline(y);
    });
    y -= 10;
  });

  // Totals: the lines that count, the discount, VAT and the total.
  const split = COLS[4] - 10, rowT = 21;
  const d2 = v.discount;
  const totals = [
    ...(d2 ? [[T.subtotal, T.money(v.subtotal), font],
      [`${T.discount}${d2.concept ? ` (${tr(d2, 'concept')})` : ''}${d2.type === 'porcentaje' ? ` ${T.pct(d2.value)}` : ''}`, `-${T.money(d2.amount)}`, font]] : []),
    [T.base, T.money(v.base), bold], [`${T.vat} (${T.pct(v.vatRate)})`, T.money(v.vat), font],
  ];
  ensure(20 + rowT * (totals.length + 1) + 30);
  y -= 8;
  rect(L, y - 20, R - L, 20, { fill: C.teal });
  text(T.summary, split - 8, y - 13.5, { align: 'right' });
  text(T.amount, R - 6, y - 13.5, { align: 'right' });
  y -= 20;
  for (const [label, value, fnt] of totals) {
    rect(L, y - rowT, R - L, rowT, { border: C.light });
    text(label, split - 8, y - 14, { f: fnt, align: 'right' });
    text(value, R - 6, y - 14, { f: fnt, align: 'right' });
    y -= rowT;
  }
  rect(L, y - rowT, R - L, rowT, { fill: C.band });
  text(T.total, split - 8, y - 14, { f: bold, color: C.white, align: 'right' });
  text(T.money(v.total), R - 6, y - 14, { f: bold, color: C.white, align: 'right' });
  y -= rowT + 14;
  if (Number(v.optionalBase) > 0) {
    const t = wrap(T.optional(T.money(v.optionalBase)), italic, 8, R - L);
    ensure(t.length * 10 + 6);
    t.forEach((l) => { text(l, L, y, { f: italic, size: 8, color: C.muted }); y -= 10; });
    y -= 6;
  }

  // Conditions and exclusions: line by line, so a long text flows onto the next pages.
  if ((v.notes || '').trim()) {
    ensure(22 + 3 * 11 + 16);
    y -= 12;
    rect(L, y - 22, R - L, 22, { fill: C.band });
    text(T.notes, L + 8, y - 15, { f: bold, color: C.white });
    y -= 22 + 6;
    for (const l of wrap(tr(v, 'notes'), font, 8.5, R - L - 16)) {
      ensure(12);
      text(l, L + 8, y - 8);
      y -= 11.5;
    }
  }

  // Running foot on every page.
  pdf.getPages().forEach((p, i, all) => {
    page = p;
    text(`${T.doc} ${d.ref} · ${T.version} ${v.number}`, L, 26, { size: 7.5, color: C.muted });
    text(T.page(i + 1, all.length), R, 26, { size: 7.5, color: C.muted, align: 'right' });
  });
  return pdf.save();
}

export const pdfName = (d, lang = 'es') => `${(TEXTS[lang] || TEXTS.es).file}_${plain(d.ref)}_v${d.version.number}_${plain((lang === 'en' && d.titleEn) || d.title)}.pdf`;
