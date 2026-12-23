// «Presupuesto y mediciones», the layout architects export (Presto and the
// like): CÓDIGO · RESUMEN · UDS · LONGITUD · ANCHURA · ALTURA · PARCIALES ·
// CANTIDAD · PRECIO · IMPORTE. A partida is a code, unit and title line, its
// long description, the measurement lines and, last, a line with only
// CANTIDAD, PRECIO and IMPORTE. The table ends at the grand total; the
// «Cuadro de descompuestos» that follows repeats every code and is not read.
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const DECIMAL = /^-?(\d{1,3}(\.\d{3})*|\d+),\d{2,4}$/;
const num = (s) => Number(s.replace(/\./g, '').replace(',', '.'));
const CODE = /^\d{1,3}(\.\d{1,3}){1,3}$/;
const UNIT = /^(pa|p\.a\.|ud|uds|u|m|ml|m2|m²|m3|m³|kg|t|h|l|d|mes|dia|día)$/i;

const headerCells = (line) => {
  const t = norm(line.cells.map((c) => c.str).join(' '));
  if (!['codigo', 'resumen', 'cantidad', 'precio', 'importe'].every((w) => t.includes(w))) return null;
  // Where the CANTIDAD column starts; the measurement columns are left of it.
  const items = line.cells.flatMap((c) => c.parts || [c]);
  const at = (re) => items.find((i) => re.test(norm(i.str)))?.x;
  return { descompuestos: t.includes('subtotal'), quantityX: at(/cantidad/) ?? Infinity, measureX: at(/^uds/) ?? at(/longitud|parciales/) ?? 240 };
};

// → { records, total, chapterTotals } or null when this is not the layout.
export function readMediciones(pages) {
  const records = [];
  const chapterTotals = [];
  let total = null, found = false, ended = false;
  let chapter = null; // { number, title } being read
  let item = null;    // partida waiting for its figures
  let textX = null;   // where the text of the RESUMEN column starts
  for (const lines of pages) {
    if (ended) break;
    let header = null;
    for (const line of lines) {
      const h = headerCells(line);
      if (h) { if (h.descompuestos) { ended = true; break; } header = h; found = true; continue; }
      if (!header) continue;
      const cells = line.cells;
      const first = cells[0].str;
      const all = cells.map((c) => c.str).join(' ');
      if (/^total\b/i.test(first)) {
        const value = cells[cells.length - 1].str.match(/(\d[\d.]*,\d{2})$/);
        const amount = value ? num(value[1]) : null;
        if (/^total cap[ií]tulo/i.test(all)) { chapterTotals.push({ index: records.filter((r) => r.chapterHeader).length - 1, amount }); item = null; continue; }
        total = amount; ended = true; break;
      }
      if (/^cap[ií]tulo\b/i.test(first)) {
        const rest = all.replace(/^cap[ií]tulo\s*/i, '');
        const m = rest.match(/^(\d+)?\s*(.*)$/);
        chapter = { number: m[1] || null, title: m[2] || '' };
        records.push({ chapterHeader: chapter.title || 'Capítulo', chapter });
        item = null;
        continue;
      }
      if (CODE.test(first) && cells.length > 1) {
        let [unit, ...title] = cells.slice(1).map((c) => c.str);
        const joined = unit.match(/^(\S{1,4})\s+(.+)$/);
        if (joined && UNIT.test(joined[1])) { unit = joined[1]; title.unshift(joined[2]); }
        if (UNIT.test(unit)) {
          item = { code: first, unit, name: title.join(' '), description: [], measured: false };
          textX = null; chapter = null;
          continue;
        }
      }
      if (chapter) { // the title and number lines under «CAPÍTULO»
        if (/^\d{1,3}$/.test(first) && cells.length === 1) chapter.number = first;
        else chapter.title = `${chapter.title} ${all}`.trim();
        records[records.length - 1].chapterHeader = chapter.title || 'Capítulo';
        continue;
      }
      if (!item) continue;
      if (cells.length === 3 && cells.every((c) => DECIMAL.test(c.str)) && cells[0].x >= header.quantityX - 15) {
        const [quantity, unitPrice, amount] = cells.map((c) => num(c.str));
        records.push({ code: item.code, unit: item.unit, name: item.name, description: item.description.join(' '), quantity, unitPrice, total: amount });
        item = null;
        continue;
      }
      // A measurement line: a label and only figures in the measurement columns.
      if (cells.length > 1 && cells.slice(1).every((c) => DECIMAL.test(c.str) && c.x >= header.measureX - 15)) { item.measured = true; continue; }
      // Description: only what starts where the RESUMEN text does (never a footer).
      textX ??= cells[0].x;
      if (!item.measured && Math.abs(cells[0].x - textX) <= 3) item.description.push(all);
    }
  }
  if (!found || !records.some((r) => !r.chapterHeader)) return null;
  return { records, total, chapterTotals };
}
