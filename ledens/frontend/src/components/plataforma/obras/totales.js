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
// backend will once it is saved (service.js: lineFigures, obra(), versionFigures),
// so the importe consumido of each line, its chapter and the obra follow the bar.
// `executed`: { [lineId]: executed quantity } of the lines changed on screen
// (the rest keep the figures the server sent). Executed amount caps a line at
// its budgeted quantity (% de ejecución); consumed does not, as on the server.
// Lines and chapters keep their own prices; the obra's amounts are after each
// presupuesto's discount, spread over its lines (base ÷ gross).
const centsOf = (v) => Number(v || 0) * 100;
const moneyOf = (c) => (Math.round(c) / 100).toFixed(2);
const pctOf = (part, whole) => (whole > 0 ? Math.round(part / whole * 1000) / 10 : 0);
const lineFigures = (i, executed) => {
  const price = Number(i.unitPrice), qty = Number(i.quantity), ex = Number(executed);
  return { executedAmount: Math.min(ex, qty) * price * 100, consumed: ex * price * 100 };
};

export function avanceEnVivo(obra, executed = {}) {
  const gross = new Map();
  for (const c of obra.chapters) for (const i of c.items) gross.set(c.presupuesto.id, (gross.get(c.presupuesto.id) || 0) + centsOf(i.amount));
  const off = new Map((obra.discounts || []).map((d) => [d.presupuesto?.id, centsOf(d.amount)]));
  const factor = (id) => { const g = gross.get(id) || 0; return g > 0 ? (g - (off.get(id) || 0)) / g : 1; };
  const items = {}, chapters = {};
  let changed = false, dExecuted = 0, dConsumed = 0;
  // What did not change keeps the server's own figures; what did moves them by the difference.
  for (const c of obra.chapters) {
    let edits = false, dEx = 0, dCons = 0;
    for (const i of c.items) {
      const edited = executed[i.id] != null && executed[i.id] !== i.executed;
      const e = edited ? executed[i.id] : i.executed;
      if (edited) {
        const was = lineFigures(i, i.executed), now = lineFigures(i, e), k = factor(c.presupuesto.id);
        edits = true; dEx += now.executedAmount - was.executedAmount; dCons += now.consumed - was.consumed;
        dExecuted += (now.executedAmount - was.executedAmount) * k; dConsumed += (now.consumed - was.consumed) * k;
        items[i.id] = { executed: e, executedAmount: moneyOf(now.executedAmount), consumed: moneyOf(now.consumed),
          executionPct: pctOf(Math.min(Number(e), Number(i.quantity)), Number(i.quantity)), excess: Number(e) > Number(i.quantity) };
      } else items[i.id] = { executed: i.executed, executedAmount: i.executedAmount, consumed: i.consumed, executionPct: i.executionPct, excess: !!i.excess };
    }
    if (!edits) { chapters[c.id] = { executedAmount: c.executedAmount, consumed: c.consumed, executionPct: c.executionPct, consumedPct: c.consumedPct }; continue; }
    changed = true;
    const base = centsOf(c.base), ex = centsOf(c.executedAmount) + dEx, cons = centsOf(c.consumed) + dCons;
    chapters[c.id] = { executedAmount: moneyOf(ex), consumed: moneyOf(cons), executionPct: pctOf(ex, base), consumedPct: pctOf(cons, base) };
  }
  if (!changed) return { items, chapters, executedAmount: obra.executedAmount, consumed: obra.consumed, executionPct: obra.executionPct, consumedPct: obra.consumedPct };
  const base = centsOf(obra.base);
  const exT = centsOf(obra.executedAmount) + dExecuted, consT = centsOf(obra.consumed) + dConsumed;
  return { items, chapters, executedAmount: moneyOf(exT), consumed: moneyOf(consT), executionPct: pctOf(exT, base), consumedPct: pctOf(consT, base) };
}
