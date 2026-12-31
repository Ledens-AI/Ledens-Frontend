import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PresupuestoError } from './service.js';
import { loadCatalog, matchLines } from './catalog.js';
import { readMediciones } from './pdfMediciones.js';

// Reads a budget PDF (the one presented to the client) into chapters and
// lines: code, name, description, unit, quantity, unit price and total.
// 1. The PDF's own text layer, rebuilt into a table from the header columns
//    (free and exact for PDFs exported from a spreadsheet).
// 2. If that does not give lines whose quantity × price matches their total,
//    OCR with Azure Document Intelligence (prebuilt-layout: tables), which
//    also reads scanned PDFs.
// Nothing is saved here: the result is a draft the team reviews before sending.
const fail = (status, message) => { throw new PresupuestoError(status, message); };
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

// Header text → field, in Spanish or English. Order matters: the first match wins
// («Unit price» is a price, «Unit» alone the unit).
const COLUMNS = [
  ['chapter', /^(capitulo|chapter|section)/],
  ['code', /^(codigo|cod\b|ref\b|referencia|code)/],
  ['description', /^(descripcion|definicion|detalle|description|details)/],
  // «Precio total (partida)» is the line's amount, not a second unit price.
  ['unitPrice', /^(precio(?! total)|p\.\s*unit|pu\b|unit price|unit cost|price(?! total)|rate)/],
  ['total', /^(importe|total|amount|subtotal|precio total|price total)/],
  ['quantity', /^(cantidad|cant\b|medicion|uds\b|quantity|qty|quant)/],
  ['unit', /^(unidad(es)?|unid\b|und\b|ud\b|u\b|unit|units|uom)$/],
  ['name', /^(partida|concepto|unidad de obra|item|work item|concept)/],
];
export const classifyHeader = (text) => { const t = norm(text).replace(/:/g, ''); return (COLUMNS.find(([, re]) => re.test(t)) || [])[0] || null; };

// «1.670,00 €», «1,670.00», «14,00», «55.00», «4,375» → number, or null.
export function parseNumber(s) {
  // Two figures in one cell («26,60 € 380,38 €») are not one number: glued
  // together they read as thousands of millions.
  if (/[.,]\d{1,2}[\s€]+\d/.test(String(s ?? ''))) return null;
  let t = String(s ?? '').replace(/[€\s ]/g, '');
  if (!/^\d[\d.,]*$/.test(t)) return null;
  const c = t.lastIndexOf(','), d = t.lastIndexOf('.');
  if (c >= 0 && d >= 0) { const dec = c > d ? ',' : '.'; t = t.split(dec === ',' ? '.' : ',').join('').replace(dec, '.'); }
  else if (c >= 0) t = t.split(',').length > 2 ? t.split(',').join('') : t.replace(',', '.');
  else if (t.split('.').length > 2) t = t.split('.').join('');
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}
// «con IVA» / «incl. VAT» in the price headers.
const VAT_INCLUDED = (t) => /con iva|iva incl|incl\.? ?vat|including vat|vat incl/.test(t) && !/sin iva|excl\.? ?vat|excluding vat/.test(t);
const VAT_EXCLUDED = (t) => /sin iva|iva no inclu|excl[a-z]*\.? ?(vat|iva)|(vat|iva) excl|without vat/.test(t);
const eur = (v) => (v == null ? '—' : `${Number(v).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: 'always' })} €`);
const matches = (q, p, total) => Math.abs(q * p - total) <= Math.max(0.02, Math.abs(total) * 0.005);

const KIND = (chapter) => { const t = norm(chapter); return /condicionad|conditional/.test(t) ? 'condicionada' : /opcion|option/.test(t) ? 'opcion' : /decision/.test(t) ? 'decision' : 'confirmada'; };
const chapterName = (s) => String(s || '').replace(/^\s*\d+(\.\d+)*\.?\s+/, '').trim();

// Rows of { field: text } (already grouped per line item) → chapters.
export function buildBudget(records, { includesVat, vatRate, notes, title, address, source, statedTotals, excludesVat }) {
  const chapters = [];
  const warnings = [];
  let current = null;
  for (const r of records) {
    if (r.chapterHeader) { current = { name: chapterName(r.chapterHeader) || r.chapterHeader, items: [] }; chapters.push(current); continue; }
    const chName = r.chapter ? chapterName(r.chapter) : null;
    if (chName && (!current || norm(current.name) !== norm(chName))) { current = chapters.find((c) => norm(c.name) === norm(chName)) || null; if (!current) { current = { name: chName, items: [] }; chapters.push(current); } }
    if (!current) { current = { name: 'Presupuesto', items: [] }; chapters.push(current); }
    const quantity = r.quantity, total = r.total;
    const unitPrice = r.unitPrice ?? (total != null && quantity ? Math.round(total / quantity * 1e6) / 1e6 : null);
    let name = (r.name || '').trim(), description = (r.description || '').trim();
    if (!name) { const first = description.split(/(?<=\.)\s/)[0]; name = first.slice(0, 300); description = description === first ? '' : description; }
    const item = { code: (r.code || '').trim() || null, name: name || 'Partida sin nombre', description: description || null, unit: (r.unit || '').trim().slice(0, 20) || 'ud',
      quantity, unitPrice, total: total ?? (unitPrice != null ? Math.round(quantity * unitPrice * 100) / 100 : null), kind: KIND(current.name) };
    if (total != null && r.unitPrice != null && !matches(quantity, r.unitPrice, total)) {
      item.check = true; warnings.push(`«${item.name}»: ${quantity} × ${r.unitPrice} no da ${total}. Revisa la cantidad o el precio.`);
    }
    current.items.push(item);
  }
  const lines = chapters.flatMap((c) => c.items);
  const sum = lines.reduce((a, i) => a + (i.total || 0), 0);
  // A header that says nothing about VAT: the document's own totals tell
  // whether its lines carry it. Only with both totals stated and consistent
  // (net + VAT = gross) and the lines adding up to the gross one: «Total
  // presupuesto» alone can be the net figure.
  const adds = (v) => v != null && Math.abs(sum - v) <= Math.max(0.05, lines.length * 0.005);
  const { net, gross } = statedTotals || {};
  if (!includesVat && !excludesVat && net != null && gross != null && Math.abs(net * (1 + vatRate / 100) - gross) <= 0.05 && adds(gross) && !adds(net)) includesVat = true;
  return { source, title: title || null, address: address || null, vatRate, pricesIncludeVat: !!includesVat, notes: notes || null,
    chapters: chapters.filter((c) => c.items.length), warnings,
    totalDocument: Math.round(sum * 100) / 100 };
}

// ---- 1. Text layer ---------------------------------------------------------

export const MAX_PAGES = 200;

async function textLines(content) {
  let pdf;
  try {
    pdf = await getDocument({ data: new Uint8Array(content), isEvalSupported: false, useSystemFonts: true, disableFontFace: true }).promise;
  } catch { fail(400, 'El fichero no es un PDF válido'); }
  // Every page is read: dropping some would leave whole chapters out unnoticed.
  if (pdf.numPages > MAX_PAGES) fail(400, `El PDF tiene ${pdf.numPages} páginas; el máximo es ${MAX_PAGES}. Divídelo en varios presupuestos.`);
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const items = (await (await pdf.getPage(n)).getTextContent()).items
      .filter((i) => i.str && i.str.trim())
      .map((i) => ({ str: i.str, x: i.transform[4], y: i.transform[5], w: i.width || 0 }));
    // Lines: items whose baselines are within 2.5 pt, left to right; neighbours
    // closer than a space are one cell («Precio» «unitario»).
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const it of items) {
      const line = lines.find((l) => Math.abs(l.y - it.y) <= 2.5);
      if (line) line.items.push(it); else lines.push({ y: it.y, items: [it] });
    }
    for (const l of lines) {
      l.items.sort((a, b) => a.x - b.x);
      const cells = [];
      for (const it of l.items) {
        const last = cells[cells.length - 1];
        if (last && it.x - (last.x + last.w) < 4) { last.str += (it.x - (last.x + last.w) > 0.5 ? ' ' : '') + it.str; last.w = it.x + it.w - last.x; last.parts.push(it); }
        else cells.push({ ...it, parts: [it] });
      }
      l.cells = cells.map((c) => ({ ...c, str: c.str.replace(/\s+/g, ' ').trim(), cx: c.x + c.w / 2 })).filter((c) => c.str);
    }
    pages.push(lines.sort((a, b) => b.y - a.y));
  }
  return pages;
}

// Columns from the header line: its classified cells plus classified cells of
// the lines just above/below (two-line headers such as «Precio unitario / con IVA»).
function headerOf(lines) {
  for (let i = 0; i < lines.length; i++) {
    const keys = lines[i].cells.map((c) => classifyHeader(c.str));
    if (keys.filter(Boolean).length < 3 || !keys.includes('quantity')) continue;
    const near = lines.filter((l) => Math.abs(l.y - lines[i].y) <= 14);
    // The price headers may sit a few points above or below («Precio» /
    // «unitario», centred on the one-line headers beside them).
    if (!near.some((l) => l.cells.some((c) => ['unitPrice', 'total'].includes(classifyHeader(c.str))))) continue;
    const cols = [];
    for (const l of near) for (const c of l.cells) { const k = classifyHeader(c.str); if (k && !cols.some((x) => x.key === k)) cols.push({ key: k, cx: c.cx, text: c.str }); }
    // Other header cells («Avance», «Notas»…) keep their own column, so their
    // values are not taken for the nearest known one.
    lines[i].cells.forEach((c, n) => { if (!keys[n] && !cols.some((x) => Math.abs(x.cx - c.cx) < 8)) cols.push({ key: `_${n}`, cx: c.cx, text: c.str }); });
    const extra = near.flatMap((l) => l.cells).map((c) => norm(c.str)).join(' ');
    const priceText = norm(near.flatMap((l) => l.cells).filter((c) => /precio|importe|total|iva|price|amount|vat/.test(norm(c.str))).map((c) => c.str).join(' '));
    cols.sort((a, b) => a.cx - b.cx);
    return { cols, y: Math.min(...near.map((l) => l.y)), top: Math.max(...near.map((l) => l.y)), includesVat: VAT_INCLUDED(priceText), excludesVat: VAT_EXCLUDED(priceText), extra };
  }
  return null;
}
// Page footers («Página 1 de 3», «Page 2 of 3») are never part of the table.
const FOOTER = /p[aá]gina\s+\d+\s+de\s+\d+|page\s+\d+\s+of\s+\d+/i;
// A chapter row's title: its longest text that is not just a number, whatever
// column it falls in.
const chapterTitle = (f) => Object.entries(f).filter(([k, v]) => !['quantity', 'unitPrice', 'total'].includes(k) && v && !/^[\d.,\s€%]+$/.test(v))
  .map(([, v]) => v.trim()).sort((a, b) => b.length - a.length)[0] || '';
// A numbered row without an amount is a chapter only when nothing else is
// written beside it: in a table whose chapter column repeats on every line
// («2. Demoliciones y / desmontajes» wrapped next to each partida), the first
// wrapped line of a partida's name starts with that number too, and taking it
// for a chapter dropped that part of the name.
const NUMBERED = /^\s*\d+(\.\d+)*\.?\s+\S/;
const TEXT_FIELDS = ['chapter', 'code', 'name', 'description', 'unit'];
export const isChapterRow = (f, total) => {
  const numbered = ['chapter', 'code', 'name'].find((k) => NUMBERED.test(f[k] || ''));
  if (total != null) return true;
  return !!numbered && !TEXT_FIELDS.some((k) => k !== numbered && String(f[k] || '').trim());
};
const columnOf = (cols, cx) => cols.reduce((best, c) => (Math.abs(c.cx - cx) < Math.abs(best.cx - cx) ? c : best), cols[0]).key;

// Cells written from their top edge (a spreadsheet exported to PDF with its
// cells aligned to the top): the first line of every cell sits on the
// baseline of the row's figures and wraps downwards, so a line between two
// line items belongs to the one above it, however near the next one it is —
// read by proximity, the last lines of a long description went to the next
// partida and a long name lost its end (Gracia, El Palo). Recognised when no
// text ever sits between the table header or a chapter row and the figures
// right after it, every line item has a name or description on the baseline
// of its figures, and some line item wraps at all.
const loose = (r) => !r.anchor && !r.chapterHeader && !FOOTER.test(r.text);
function topAligned(parsed) {
  let openings = 0, wraps = 0;
  for (const { rows, anchors, own } of parsed) {
    if (anchors.some((a) => !['name', 'description'].some((k) => String(a.f[k] || '').trim()))) return false;
    const starts = [...(own ? [Infinity] : []), ...rows.filter((r) => r.chapterHeader).map((r) => r.y)];
    for (const s of starts) {
      const next = anchors.find((a) => a.y < s); // anchors run top to bottom
      if (!next || rows.some((r) => r.chapterHeader && r.y < s && r.y > next.y)) continue;
      openings++;
      if (rows.some((r) => loose(r) && r.y < s && r.y > next.y)) return false;
    }
    // A cell centred on its figures puts its lines symmetrically around them:
    // the nearest line above a line item is as far as the nearest below
    // (one leading). Top-aligned, the line above is the end of the item
    // before, wherever its row ends. Checked for every item after the first of
    // its chapter, so a centred table is not taken for a top-aligned one when
    // the first item of every chapter fits on one line. Lines between two
    // items also run on from the upper one without a break.
    const lowest = (r) => r.chapterHeader || r.anchor;
    for (let i = 1; i < anchors.length; i++) {
      const a = anchors[i - 1], b = anchors[i];
      const between = rows.filter((r) => r.y < a.y && r.y > b.y);
      if (between.some((r) => r.chapterHeader)) continue;
      const ys = [a.y, ...between.filter(loose).map((r) => r.y).sort((x, y) => y - x)];
      if (ys.length < 2) continue;
      const gaps = ys.slice(1).map((y, k) => ys[k] - y);
      if (gaps.slice(1).some((g) => g > gaps[0] + Math.max(1, gaps[0] * 0.15))) return false;
      const stop = rows.find((r) => r.y < b.y && lowest(r));
      const below = rows.filter((r) => loose(r) && r.y < b.y && (!stop || r.y > stop.y)).sort((x, y) => y.y - x.y)[0];
      if (below && Math.abs((ys[ys.length - 1] - b.y) - (b.y - below.y)) <= 0.3) return false;
    }
    wraps += rows.filter((r) => loose(r) && r.y > anchors[anchors.length - 1].y).length;
  }
  return openings >= 2 && wraps > 0;
}

// Cells centred on their figures, read cell by cell: the lines of a text column
// that make one cell sit symmetrically around the baseline of their row's
// figures, so each row takes, from the first line not yet taken, down to its
// mirror. Proximity gave the ends of a long description to the neighbouring,
// shorter rows. Used only when every cell of the table fits exactly (else
// null); what is left under the last figures of a page are its notes.
const CENTRED_COLUMNS = ['chapter', 'name', 'description'];
function centredCells(parsed) {
  const parts = new Map(), notes = [];
  let wraps = false;
  for (const { rows, anchors } of parsed) {
    const left = new Set();
    for (const k of CENTRED_COLUMNS) {
      const lines = rows.filter((r) => r.f[k] && !r.chapterHeader && !FOOTER.test(r.text));
      let next = 0, above = Infinity;
      for (const r of rows) {
        if (r.chapterHeader) { if (lines[next]?.y > r.y) return null; above = r.y; continue; }
        if (!r.anchor) continue;
        const top = lines[next];
        if (!top || top.y < r.y - 1.5 || top.y > above) continue;
        const mirror = 2 * r.y - top.y;
        let end = next;
        while (lines[end + 1] && lines[end + 1].y >= mirror - 1.5) end++;
        if (Math.abs(lines[end].y - mirror) > 1.5) return null;
        if (!parts.has(r)) parts.set(r, []);
        for (const l of lines.slice(next, end + 1)) parts.get(r).push({ y: l.y, f: { [k]: l.f[k] } });
        wraps ||= end > next;
        next = end + 1;
      }
      const rest = lines.slice(next);
      if (rest.some((l) => l.y > anchors[anchors.length - 1].y)) return null;
      rest.forEach((l) => left.add(l));
    }
    if (anchors.some((a) => !parts.get(a)?.some((x) => x.f.name || x.f.description))) return null;
    notes.push(...rows.filter((r) => left.has(r)).map((r) => r.text));
  }
  return wraps ? { parts, notes } : null;
}

// Left-aligned text columns (name, description): where their text starts. A
// spreadsheet starts every line of such a cell at the same x, just inside the
// column's left edge, so that x places a short last line («pared lisa.») or a
// name line that runs up to the next column, which the header's centre — far
// from both in a wide column — sent to the neighbouring column (or merged
// with it into one cell). Found when one x (±1 pt) starts at least 3 lines and
// 40 % of those read in the column.
const TEXT_COLUMNS = ['name', 'description'];
function textStarts(tables) {
  const xs = Object.fromEntries(TEXT_COLUMNS.map((k) => [k, []]));
  for (const { body, header } of tables) for (const l of body) for (const c of l.cells) xs[columnOf(header.cols, c.cx)]?.push(Math.round(c.x));
  const out = {};
  for (const [k, list] of Object.entries(xs)) {
    const n = new Map();
    for (const x of list) n.set(x, (n.get(x) || 0) + 1);
    let best = null, most = 0;
    for (const x of n.keys()) { const m = (n.get(x - 1) || 0) + n.get(x) + (n.get(x + 1) || 0); if (m > most || (m === most && x < best)) { most = m; best = x; } }
    if (best != null && most >= 3 && most >= list.length * 0.4) out[k] = best - 2.5;
  }
  return out;
}
// The starts that make sense on this page's header: between the centre of the
// column to the left and the column's own centre.
function pageStarts(cols, starts) {
  const out = {};
  for (const [k, b] of Object.entries(starts)) {
    const i = cols.findIndex((c) => c.key === k);
    if (i > 0 && b > cols[i - 1].cx && b < cols[i].cx) out[k] = b;
  }
  return out;
}
// The column a piece of text starting at `x` begins in, by those starts.
const startedIn = (starts, x) => Object.entries(starts).filter(([, b]) => x >= b).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
// A cell that runs across the start of a text column (two neighbouring cells
// closer than a space) is split there, by the text items it was made of.
function splitCells(cells, starts) {
  if (!Object.keys(starts).length) return cells;
  return cells.flatMap((c) => {
    const groups = [];
    for (const it of c.parts || [c]) {
      const zone = startedIn(starts, it.x), g = groups[groups.length - 1];
      if (g && g.zone === zone) g.items.push(it); else groups.push({ zone, items: [it] });
    }
    if (groups.length < 2) return [c];
    return groups.map(({ items }) => {
      let str = '';
      items.forEach((it, i) => { const prev = items[i - 1]; str += (prev && it.x - (prev.x + prev.w) > 0.5 ? ' ' : '') + it.str; });
      const x = items[0].x, w = items[items.length - 1].x + items[items.length - 1].w - x;
      return { str: str.replace(/\s+/g, ' ').trim(), x, w, cx: x + w / 2 };
    }).filter((g) => g.str);
  });
}
function columnFor(cols, c, starts) {
  const k = columnOf(cols, c.cx), at = startedIn(starts, c.x);
  if (!at) {
    // Starts before every text column: a text column it was read into gives it to its left.
    const left = starts[k] != null ? cols.slice(0, cols.findIndex((x) => x.key === k)) : [];
    return left.length ? columnOf(left, c.cx) : k;
  }
  const i = cols.findIndex((x) => x.key === k), j = cols.findIndex((x) => x.key === at);
  // Starts inside a text column: never in a column to its left; and a text
  // column never takes what starts before its own left edge.
  return i < j || (starts[k] != null && c.x < starts[k]) ? at : k;
}

// `legacy`: read as before 21 Dec 2026 — every column by its header's centre
// and every text line by proximity: how every table that is not top-aligned
// is still read, and what repararTextos.js compares with to recognise what
// that reading saved.
function fromText(pages, fullText, { legacy = false } = {}) {
  let header = null;
  const records = [];
  const notes = [];
  const parsed = [];
  const tables = [];
  for (const lines of pages) {
    const h = headerOf(lines);
    if (h) header = h;
    if (!header) continue;
    tables.push({ body: lines.filter((l) => !h || l.y < h.y - 1), header, own: !!h });
  }
  const starts = legacy ? {} : textStarts(tables);
  for (const { body, header: hd, own } of tables) {
    const st = pageStarts(hd.cols, starts);
    // Each line → { field: text } by header column.
    const rows = body.map((l) => {
      const f = {};
      for (const c of splitCells(l.cells, st)) { const k = columnFor(hd.cols, c, st); f[k] = f[k] ? `${f[k]} ${c.str}` : c.str; }
      return { y: l.y, f, text: l.cells.map((c) => c.str).join(' ') };
    });
    const anchors = [];
    for (const r of rows) {
      const q = parseNumber(r.f.quantity), p = parseNumber(r.f.unitPrice), t = parseNumber(r.f.total);
      // A line with figures is kept even if they do not add up: buildBudget flags it for review.
      if (q != null && q > 0 && (p != null || t != null)) {
        r.anchor = { quantity: q, unitPrice: p, total: t, parts: {} };
        anchors.push(r);
      } else if (q == null && p == null && isChapterRow(r.f, t) && !FOOTER.test(r.text) && chapterTitle(r.f)) {
        r.chapterHeader = chapterTitle(r.f);
      }
    }
    if (!anchors.length) continue;
    // Below the last figures, a numbered line without an amount is a note
    // («1 Buried services…»), not a chapter.
    const lastY = anchors[anchors.length - 1].y;
    for (const r of rows) if (r.chapterHeader && r.y < lastY && parseNumber(r.f.total) == null) delete r.chapterHeader;
    parsed.push({ rows, anchors, own });
  }
  const top = !legacy && topAligned(parsed);
  const centred = !legacy && !top ? centredCells(parsed) : null;
  // Text placed by where its column starts is for top-aligned and exactly
  // centred tables only: any other table is read exactly as before (text
  // centred across its column, for one, starts anywhere).
  if (!legacy && !top && !centred) return fromText(pages, fullText, { legacy: true });
  if (centred) notes.push(...centred.notes);
  for (const { rows, anchors } of centred ? [] : parsed) {
    // Text lines: a name or description belongs to the line item whose figures
    // are nearest, however long it is (cells are centred on their figures) —
    // or, with top-aligned cells, to the one above it. Below the last figures
    // of the page it continues only while the lines run on without a gap;
    // after that come the notes (exclusions, conditions).
    const lastY = anchors[anchors.length - 1].y;
    let tail = lastY, inTail = true, above = null;
    for (const r of rows) {
      if (r.anchor) { above = r; continue; }
      if (FOOTER.test(r.text)) continue;
      if (r.chapterHeader) { above = null; if (r.y < lastY) inTail = false; continue; }
      if (r.y < lastY) {
        if (inTail && tail - r.y <= 16) { tail = r.y; (anchors[anchors.length - 1].anchor.extra ||= []).push(r); continue; }
        inTail = false; notes.push(r.text); continue;
      }
      if (top) { if (above) (above.anchor.extra ||= []).push(r); continue; }
      const a = anchors.reduce((best, x) => (Math.abs(x.y - r.y) < Math.abs(best.y - r.y) ? x : best), anchors[0]);
      if (Math.abs(a.y - r.y) > 150) continue;
      (a.anchor.extra ||= []).push(r);
    }
  }
  for (const { rows } of parsed) {
    for (const r of rows) {
      if (r.chapterHeader) { records.push({ y: r.y, chapterHeader: r.chapterHeader }); continue; }
      if (!r.anchor) continue;
      const parts = (centred ? centred.parts.get(r) : [r, ...(r.anchor.extra || [])]).sort((x, y) => y.y - x.y);
      const join = (k) => parts.map((x) => x.f[k]).filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
      records.push({ y: r.y, chapter: join('chapter'), code: r.f.code, name: join('name'), description: join('description'), unit: r.f.unit,
        quantity: r.anchor.quantity, unitPrice: r.anchor.unitPrice, total: r.anchor.total });
    }
  }
  if (!header) return null;
  const budget = buildBudget(records, { includesVat: header.includesVat, excludesVat: header.excludesVat, ...docFacts(fullText, notes), source: 'texto' });
  if (top) budget.topAligned = true; // repararTextos.js only re-reads these
  return budget;
}

// Title, address, VAT rate and notes found around the table.
function docFacts(fullText, notes = []) {
  const text = String(fullText || '');
  // The value is the next cell after the label (cells are joined with 3+ spaces).
  const after = (label) => { const m = text.match(new RegExp(`${label}[ \\t]*:[ \\t]*([^\\n]{3,200})`, 'i')); const v = m ? m[1].split(/\s{3,}/)[0].replace(/\s*-\s*$/, '').trim() : ''; return v && !/:$/.test(v) ? v : null; };
  const vat = text.match(/(?:IVA|VAT)\s*\(?\s*(\d{1,2}(?:[.,]\d{1,2})?)\s*%/i);
  const amount = (label) => parseNumber(text.match(new RegExp(`${label}[ \\t]*:?[ \\t]*([\\d.,]*\\d)[ \\t]*€`, 'i'))?.[1]);
  return {
    statedTotals: { net: amount('(?:presupuesto|total|importe) sin IVA'), gross: amount('total (?:presupuesto|con IVA)') },
    title: after('Proyecto') || after('Obra') || after('Project'),
    address: after('Direcci[oó]n') || after('Address'),
    vatRate: vat ? Number(vat[1].replace(',', '.')) : 21,
    notes: notes.join('\n').slice(0, 5000) || null,
  };
}

// ---- 2. OCR (Azure Document Intelligence, prebuilt-layout) -----------------

export class LayoutOcr {
  constructor(endpoint, key, fetcher = fetch) { this.endpoint = endpoint?.replace(/\/$/, ''); this.key = key; this.fetch = fetcher; }
  async request(url, options = {}) {
    const r = await this.fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(20000), headers: { 'Ocp-Apim-Subscription-Key': this.key, ...options.headers } });
    if (!r.ok) fail(502, 'El servicio de OCR no ha respondido. Inténtalo de nuevo en un momento.');
    return r;
  }
  trusted(url) {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.origin !== new URL(this.endpoint).origin || !u.pathname.startsWith('/documentintelligence/documentModels/prebuilt-layout/analyzeResults/')) fail(502, 'Respuesta de OCR no válida');
    return u.href;
  }
  async analyze(content, { wait = (ms) => new Promise((r) => setTimeout(r, ms)), tries = 30 } = {}) {
    const r = await this.request(`${this.endpoint}/documentintelligence/documentModels/prebuilt-layout:analyze?api-version=2024-11-30&locale=es-ES`, {
      method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: content });
    const op = this.trusted(r.headers.get('operation-location'));
    for (let i = 0; i < tries; i++) {
      await wait(i ? 1500 : 1000);
      const res = await (await this.request(op)).json();
      if (res.status === 'succeeded') return res.analyzeResult;
      if (res.status === 'failed') fail(422, 'El OCR no ha podido leer el PDF');
    }
    fail(504, 'El OCR está tardando demasiado. Inténtalo de nuevo.');
  }
}

export function fromLayout(result) {
  const records = [];
  let header = null;
  for (const table of result?.tables || []) {
    const grid = [];
    for (const c of table.cells || []) { (grid[c.rowIndex] ||= [])[c.columnIndex] = String(c.content || '').replace(/\s+/g, ' ').trim(); }
    let start = 0;
    const hi = grid.findIndex((row) => { const keys = (row || []).map(classifyHeader); return keys.filter(Boolean).length >= 3 && keys.includes('quantity'); });
    if (hi >= 0) {
      const row = grid[hi];
      header = { keys: row.map(classifyHeader), text: norm(row.join(' ')) };
      start = hi + 1;
    }
    if (!header) continue;
    let last = null;
    for (let i = start; i < grid.length; i++) {
      const f = {};
      (grid[i] || []).forEach((v, j) => { const k = header.keys[j]; if (k && v) f[k] = f[k] ? `${f[k]} ${v}` : v; });
      const q = parseNumber(f.quantity), p = parseNumber(f.unitPrice), t = parseNumber(f.total);
      if (q != null && q > 0 && (p != null || t != null)) {
        last = { chapter: f.chapter, code: f.code, name: f.name, description: f.description, unit: f.unit, quantity: q, unitPrice: p, total: t };
        records.push(last);
      } else if (q == null && p == null && isChapterRow(f, t) && chapterTitle(f)) {
        records.push({ chapterHeader: chapterTitle(f) }); last = null;
      } else if (last) {
        for (const k of ['name', 'description']) if (f[k]) last[k] = `${last[k] || ''} ${f[k]}`.trim();
      }
    }
  }
  if (!header) return null;
  const priceText = header.text;
  return buildBudget(records, { includesVat: VAT_INCLUDED(priceText), excludesVat: VAT_EXCLUDED(priceText), ...docFacts(result.content), source: 'ocr' });
}

// ---- Presupuesto y mediciones (pdfMediciones.js) ---------------------------

// The architect's document: its chapters, codes, units and quantities are the
// budget's, its prices are not Ledens's (`referencePrices`, see pdfDraft).
function fromMediciones(pages, fullText) {
  const m = readMediciones(pages);
  if (!m) return null;
  const b = buildBudget(m.records, { includesVat: false, ...docFacts(fullText), source: 'texto' });
  // The description is long and the title is the name: nothing to take from each other.
  const sum = (items) => Math.round(items.reduce((a, i) => a + (i.total || 0), 0) * 100) / 100;
  const chapters = m.records.filter((r) => r.chapterHeader);
  for (const t of m.chapterTotals) {
    const items = b.chapters.find((c) => c.name === chapterName(chapters[t.index]?.chapterHeader))?.items || [];
    if (t.amount != null && Math.abs(sum(items) - t.amount) > 0.02) b.warnings.push(`El capítulo «${chapterName(chapters[t.index]?.chapterHeader)}» suma ${sum(items)} y el PDF dice ${t.amount}: revisa que no falte ninguna partida.`);
  }
  if (m.total != null && Math.abs(b.totalDocument - m.total) > 0.02) b.warnings.push(`Las partidas leídas suman ${b.totalDocument} y el total del PDF es ${m.total}: revisa que no falte ninguna.`);
  b.referencePrices = true;
  return b;
}

// ---- Entry point -------------------------------------------------------------

const good = (b) => b && b.chapters.length && b.chapters.flatMap((c) => c.items).filter((i) => !i.check).length / b.chapters.flatMap((c) => c.items).length >= 0.8;

export async function readBudgetPdf(content, { ocr, legacy } = {}) {
  if (!Buffer.isBuffer(content) || content.subarray(0, 5).toString('latin1') !== '%PDF-') fail(400, 'Sube el presupuesto en PDF');
  const pages = await textLines(content);
  const fullText = pages.map((lines) => lines.map((l) => l.cells.map((c) => c.str).join('   ')).join('\n')).join('\n');
  const mediciones = legacy ? null : fromMediciones(pages, fullText);
  if (mediciones) return mediciones;
  const fromLayer = fromText(pages, fullText, { legacy });
  if (good(fromLayer)) return fromLayer;
  if (ocr) {
    const viaOcr = fromLayout(await ocr.analyze(content));
    if (viaOcr && viaOcr.chapters.length) return viaOcr;
  }
  if (fromLayer && fromLayer.chapters.length) return fromLayer;
  fail(422, ocr ? 'No se han encontrado partidas en el PDF (tabla con cantidad y precio).' : 'No se han encontrado partidas en el texto del PDF y el OCR no está configurado.');
}

// What the editor receives: net unit prices (6 decimals, like imports), the
// figures as read, and the warnings to review. Only the team may read PDFs.
// With `db`, each line is matched against the base de partidas (catalog.js):
// baseCode, annotations and, when no partida covers it, a proposed new one.
export async function pdfDraft(user, content, { ocr, db, translator } = {}) {
  if (!['admin', 'jefe'].includes(user?.role)) fail(403, 'Solo el equipo puede subir presupuestos');
  const b = await readBudgetPdf(content, { ocr });
  const vat = Number(b.vatRate) >= 0 && Number(b.vatRate) < 100 ? Number(b.vatRate) : 21;
  const lines = b.chapters.flatMap((c) => c.items);
  let matches = lines.map(() => null);
  const warnings = [...b.warnings];
  if (db) {
    try {
      const catalog = await loadCatalog(db);
      // With reference prices the PDF's one is not the line's: matched without it.
      matches = await matchLines(b.referencePrices ? lines.map((l) => ({ ...l, unitPrice: null })) : lines, catalog,
        { translator, pricesIncludeVat: b.pricesIncludeVat, vatRate: vat });
      if (b.referencePrices) matches.forEach((m) => { if (m.baseCode) m.item = catalog.byCode.get(m.baseCode.toUpperCase()); });
    } catch (e) {
      console.error('[presupuestos] base de partidas no disponible', e.message);
      warnings.push('No se ha podido consultar la base de partidas: las líneas no se han casado con ella.');
    }
  }
  let n = 0;
  const net = (p) => (p == null ? null : b.pricesIncludeVat ? (p / (1 + vat / 100)).toFixed(6) : String(Math.round(p * 1e6) / 1e6));
  // Ledens's price of a line read with reference prices: the base's partida,
  // else 0 for the team to set. The architect's figure stays as a team note.
  let unpriced = 0;
  const priced = (i, m) => {
    if (!b.referencePrices) return { unitPrice: net(i.unitPrice) ?? '0', check: !!i.check, ...matchFields(m) };
    const base = m?.item ? m.item.priceExcl ?? (m.item.priceIncl == null ? null : m.item.priceIncl / (1 + vat / 100)) : null;
    if (base == null) unpriced++;
    const reference = { type: 'precio', text: `Referencia del arquitecto: ${eur(i.unitPrice)} por ${i.unit}, ${eur(i.total)} en total, sin IVA.${base == null ? ' Falta nuestro precio.' : ` Nuestro precio es el de la partida ${m.baseCode} de la base.`}` };
    return { unitPrice: base == null ? '0' : String(Math.round(base * 1e6) / 1e6), check: !!i.check || base == null,
      ...matchFields(m), annotations: [reference, ...(m?.annotations || [])] };
  };
  const chapters = b.chapters.map((c) => ({ name: c.name.slice(0, 200), items: c.items.map((i) => ({
    code: i.code ? i.code.slice(0, 40) : '', name: i.name.slice(0, 300), description: (i.description || '').slice(0, 4000), unit: i.unit,
    quantity: String(Math.round(i.quantity * 1000) / 1000), kind: i.kind,
    ...priced(i, matches[n++]),
  })) }));
  if (b.referencePrices) {
    warnings.unshift(`Los precios son los de nuestra base de partidas; los del documento quedan como referencia en cada línea.${unpriced ? ` ${unpriced} partidas no tienen precio nuestro y están a 0: ponlo antes de enviar.` : ''}`);
  }
  return {
    source: b.source, title: b.title, address: b.address, vatRate: String(vat), pricesIncludeVat: b.pricesIncludeVat, notes: b.notes,
    totalDocument: b.totalDocument.toFixed(2), warnings,
    chapters,
  };
}

const matchFields = (m) => (m ? { baseCode: m.baseCode, baseName: m.baseName, annotations: m.annotations, translation: m.translation, proposal: m.proposal } : {});
