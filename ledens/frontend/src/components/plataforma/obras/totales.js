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
