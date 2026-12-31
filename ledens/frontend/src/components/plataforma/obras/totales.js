// Totals of a presupuesto previewed on screen exactly as the backend computes
// them (presupuestos/service.js: LINE, totals, discountCents, vatOf), so the
// figure a dialog announces is, to the cent, the one that will be stored.
// Pure: no React, no fetch (tested by `npm test` in ledens/frontend).

// "12.345" → { n: 12345n, scale: 3 }; null when it is not a plain decimal.
function decimalParts(v) {
  const m = /^([-+]?)(\d*)(?:\.(\d*))?$/.exec(String(v ?? '').trim());
  if (!m || (!m[2] && !m[3])) return null;
  const f = m[3] || '';
  return { n: BigInt(`${m[1] === '-' ? '-' : ''}${m[2] || '0'}${f}`), scale: f.length };
}

// Σ quantity × unitPrice of `items`, exact, as a decimal string in euros: the
// server adds the lines up in SQL numeric and only rounds the total, so adding
// the rounded `amount` of each line (or floats) can land one cent away.
// A line whose quantity or price is not a number counts as 0.
export function sumLines(items) {
  let sum = 0n, scale = 0;
  for (const it of items || []) {
    const q = decimalParts(it.quantity), p = decimalParts(it.unitPrice);
    if (!q || !p) continue;
    const s = q.scale + p.scale;
    let n = q.n * p.n;
    if (s > scale) { sum *= 10n ** BigInt(s - scale); scale = s; } else n *= 10n ** BigInt(scale - s);
    sum += n;
  }
  const neg = sum < 0n, digits = (neg ? -sum : sum).toString().padStart(scale + 1, '0');
  return `${neg ? '-' : ''}${scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits}`;
}

// A version's figures with a discount: `gross` is the exact sum of the lines
// that count (euros, preferably sumLines()); a percentage of it or a fixed
// amount without VAT, never more than it; VAT on what is left, unrounded.
// Euros, rounded to cents.
export function withDiscount(gross, discount, vatRate) {
  const g = Math.max(0, Number(gross) || 0) * 100;
  const v = Number(discount?.value);
  const off = !discount?.type || !(v > 0) ? 0 : Math.min(g, discount.type === 'porcentaje' ? g * v / 100 : Math.round(v * 100));
  const b = g - off, vat = Math.round(b * (Number(vatRate) || 0) / 100);
  return { subtotal: Math.round(g) / 100, discount: (Math.round(g) - Math.round(b)) / 100, base: Math.round(b) / 100, vat: vat / 100, total: (Math.round(b) + vat) / 100 };
}

// The figures the server already gave for a version, in withDiscount()'s shape:
// what to show when nothing is being simulated.
export const storedFigures = (v) => ({
  subtotal: Number(v.subtotal), discount: Number(v.discount?.amount || 0),
  base: Number(v.base), vat: Number(v.vat), total: Number(v.total),
});

// The lines of a version (not removed) that count now, plus the options in `selected`.
export const countedLines = (v, selected = []) => v.chapters.flatMap((c) => c.items)
  .filter((i) => !i.removed && (i.counted || selected.includes(i.id)));

// ── «Actualizar avance» ────────────────────────────────────────────────────
// What will be saved for a line set to `pct` % (a decimal string, "45.5"):
// its quantity × % ÷ 100 with 4 decimals, as the executed quantity is stored.
export const executedFromPct = (quantity, pct) => (Math.round(Number(quantity) * Number(pct) / 100 * 10000) / 10000).toFixed(4);

// The obra's figures while its progress is being edited, computed as the
// backend will once it is saved (service.js: LINE, lineFigures, obra(),
// versionFigures, discountCents), so the importe consumido of each line, its
// chapter and the obra follow the bar. `executed`: { [lineId]: executed
// quantity } of the lines changed on screen. Executed amount caps a line at its
// budgeted quantity (% de ejecución); consumed does not, as on the server.
// Lines and chapters keep their own prices; the obra's amounts are after each
// presupuesto's discount, spread over its lines (base ÷ gross). A changed
// chapter and the obra are added up again from every line's unrounded figures,
// as the server does: adding the change to its rounded totals can land a cent
// away. What did not change keeps the figures the server sent.
const centsOf = (v) => Number(v || 0) * 100;
const moneyOf = (c) => (Math.round(c) / 100).toFixed(2);
const pctOf = (part, whole) => (whole > 0 ? Math.round(part / whole * 1000) / 10 : 0);
const lineAmount = (i) => Number(i.quantity) * Number(i.unitPrice) * 100; // LINE, unrounded cents
const lineFigures = (i, executed) => {
  const price = Number(i.unitPrice), qty = Number(i.quantity), ex = Number(executed);
  return { executedAmount: Math.min(ex, qty) * price * 100, consumed: ex * price * 100 };
};
const discountOff = (gross, d) => {
  const v = Number(d?.value), g = Math.max(0, gross);
  if (!d?.type || !(v > 0)) return 0;
  return Math.min(g, d.type === 'porcentaje' ? g * v / 100 : Math.round(v * 100));
};

export function avanceEnVivo(obra, executed = {}) {
  const items = {}, chapters = {};
  const perBudget = new Map(); // presupuesto id → { gross, executed, consumed } in unrounded cents
  let changed = false;
  for (const c of obra.chapters) {
    let edits = false, base = 0, ex = 0, cons = 0;
    for (const i of c.items) {
      const edited = executed[i.id] != null && executed[i.id] !== i.executed;
      const e = edited ? executed[i.id] : i.executed;
      const f = lineFigures(i, e);
      base += lineAmount(i); ex += f.executedAmount; cons += f.consumed;
      if (edited) {
        edits = true;
        items[i.id] = { executed: e, executedAmount: moneyOf(f.executedAmount), consumed: moneyOf(f.consumed),
          executionPct: pctOf(Math.min(Number(e), Number(i.quantity)), Number(i.quantity)), excess: Number(e) > Number(i.quantity) };
      } else items[i.id] = { executed: i.executed, executedAmount: i.executedAmount, consumed: i.consumed, executionPct: i.executionPct, excess: !!i.excess };
    }
    const b = perBudget.get(c.presupuesto.id) || { gross: 0, executed: 0, consumed: 0 };
    b.gross += base; b.executed += ex; b.consumed += cons;
    perBudget.set(c.presupuesto.id, b);
    if (edits) changed = true;
    chapters[c.id] = edits
      ? { executedAmount: moneyOf(ex), consumed: moneyOf(cons), executionPct: pctOf(ex, base), consumedPct: pctOf(cons, base) }
      : { executedAmount: c.executedAmount, consumed: c.consumed, executionPct: c.executionPct, consumedPct: c.consumedPct };
  }
  if (!changed) return { items, chapters, executedAmount: obra.executedAmount, consumed: obra.consumed, executionPct: obra.executionPct, consumedPct: obra.consumedPct };
  const discounts = new Map((obra.discounts || []).map((d) => [d.presupuesto?.id, d]));
  let base = 0, ex = 0, cons = 0;
  for (const [id, b] of perBudget) {
    const net = b.gross - discountOff(b.gross, discounts.get(id)), k = b.gross > 0 ? net / b.gross : 1;
    base += net; ex += b.executed * k; cons += b.consumed * k;
  }
  return { items, chapters, executedAmount: moneyOf(ex), consumed: moneyOf(cons), executionPct: pctOf(ex, base), consumedPct: pctOf(cons, base) };
}
