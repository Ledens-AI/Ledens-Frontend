import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sumLines, withDiscount, storedFigures, countedLines, executedFromPct, avanceEnVivo } from '../src/components/plataforma/obras/totales.js';

// Totals previewed in «Presupuestos y obras» (approve dialog, discount dialog,
// editor) must be the cent the backend will store: `npm test` in ledens/frontend.

test('lines are added up exactly, as SQL numeric does', () => {
  assert.equal(sumLines([{ quantity: '1', unitPrice: '0.1' }, { quantity: '1', unitPrice: '0.2' }]), '0.3');
  assert.equal(sumLines([{ quantity: '12.500', unitPrice: '82.644628' }, { quantity: '3', unitPrice: '1.5' }]), '1037.557850000'); // scale 3 + 6, as numeric
  assert.equal(sumLines([{ quantity: '2', unitPrice: '10' }]), '20');
  assert.equal(sumLines([]), '0');
  // A line still being typed counts as 0, like the editor shows it.
  assert.equal(sumLines([{ quantity: null, unitPrice: '5' }, { quantity: '1', unitPrice: '' }, { quantity: '1', unitPrice: '.' }, { quantity: '2', unitPrice: '0.25' }]), '0.50');
});

test('two lines of 100 € con IVA add back up to 200 €, not 199,99 €', () => {
  // Net prices converted from VAT-inclusive ones (6 decimals): each line rounds
  // to 82,64 €, but the server rounds only the sum (165,289256 €).
  const lines = [{ quantity: '1', unitPrice: '82.644628' }, { quantity: '1', unitPrice: '82.644628' }];
  assert.deepEqual(withDiscount(sumLines(lines), null, '21'), { subtotal: 165.29, discount: 0, base: 165.29, vat: 34.71, total: 200 });
  // Adding the rounded amounts of each line (what the screens did before) is one cent short.
  assert.equal(withDiscount(82.64 + 82.64, null, '21').total, 199.99);
});

test('a percentage discount is taken from the exact sum, not the rounded subtotal', () => {
  // 0,605 € of lines: shown as 0,61 €, but half of it is 0,3025 € → 0,30 €.
  const gross = sumLines([{ quantity: '1', unitPrice: '0.605' }]);
  assert.deepEqual(withDiscount(gross, { type: 'porcentaje', value: '50' }, '0'), { subtotal: 0.61, discount: 0.31, base: 0.3, vat: 0, total: 0.3 });
  assert.equal(withDiscount(0.61, { type: 'porcentaje', value: '50' }, '0').base, 0.31);
  // A fixed amount never goes past the lines.
  assert.deepEqual(withDiscount('100', { type: 'importe', value: '150' }, '21'), { subtotal: 100, discount: 100, base: 0, vat: 0, total: 0 });
});

test('the approve dialog counts what will count once the client chooses', () => {
  const v = { chapters: [
    { items: [{ id: 'a', counted: true, quantity: '1', unitPrice: '82.644628' }, { id: 'b', counted: false, quantity: '1', unitPrice: '82.644628' }] },
    { items: [{ id: 'c', counted: false, quantity: '1', unitPrice: '50' }, { id: 'd', counted: false, removed: { at: 'x' }, quantity: '1', unitPrice: '9' }] },
  ] };
  assert.deepEqual(countedLines(v).map((i) => i.id), ['a']);
  assert.deepEqual(countedLines(v, ['b', 'd']).map((i) => i.id), ['a', 'b']);
  assert.equal(withDiscount(sumLines(countedLines(v, ['b'])), null, '21').total, 200);
});

test('what the server gave is shown as it is', () => {
  assert.deepEqual(storedFigures({ subtotal: '1000.00', discount: { amount: '100.00' }, base: '900.00', vat: '189.00', total: '1089.00' }),
    { subtotal: 1000, discount: 100, base: 900, vat: 189, total: 1089 });
  assert.equal(storedFigures({ subtotal: '10.00', discount: null, base: '10.00', vat: '2.10', total: '12.10' }).discount, 0);
});

// «Actualizar avance»: while the bar moves, each line's importe consumido, its
// chapter and the obra follow it as the backend will compute them once saved.
const obraAvance = () => ({
  base: '900.00', executedAmount: '225.00', consumed: '225.00', executionPct: 25, consumedPct: 25,
  discounts: [{ presupuesto: { id: 'P1' }, type: 'importe', value: '100', concept: null, amount: '100.00' }],
  chapters: [{
    id: 'C1', presupuesto: { id: 'P1' }, base: '1000.00', executedAmount: '250.00', consumed: '250.00', executionPct: 25, consumedPct: 25,
    items: [
      { id: 'L1', quantity: '10', unitPrice: '50', amount: '500.00', executed: '5', executedAmount: '250.00', consumed: '250.00', executionPct: 50, excess: false },
      { id: 'L2', quantity: '5', unitPrice: '100', amount: '500.00', executed: '0', executedAmount: '0.00', consumed: '0.00', executionPct: 0, excess: false },
    ],
  }],
});

test('the executed quantity saved for a % is quantity × % ÷ 100 with 4 decimals', () => {
  assert.equal(executedFromPct('10', '45'), '4.5000');
  assert.equal(executedFromPct('3', '33.33'), '0.9999');
  assert.equal(executedFromPct('7', '0'), '0.0000');
});

test('with nothing changed the screen keeps the server figures', () => {
  const o = obraAvance();
  const r = avanceEnVivo(o, {});
  assert.deepEqual([r.executedAmount, r.consumed, r.executionPct, r.consumedPct], ['225.00', '225.00', 25, 25]);
  assert.deepEqual(r.chapters.C1, { executedAmount: '250.00', consumed: '250.00', executionPct: 25, consumedPct: 25 });
  assert.equal(r.items.L1.consumed, '250.00');
  assert.equal(avanceEnVivo(o, { L1: '5' }).executedAmount, '225.00', 'the same quantity is no change');
});

test('moving a line moves its importe, its chapter and the obra (after the discount)', () => {
  const r = avanceEnVivo(obraAvance(), { L2: executedFromPct('5', '50') });
  assert.deepEqual(r.items.L2, { executed: '2.5000', executedAmount: '250.00', consumed: '250.00', executionPct: 50, excess: false });
  assert.deepEqual(r.chapters.C1, { executedAmount: '500.00', consumed: '500.00', executionPct: 50, consumedPct: 50 });
  // The presupuesto has 100 € off 1000 €: each euro of a line counts 0,90 in the obra.
  assert.deepEqual([r.executedAmount, r.consumed, r.executionPct, r.consumedPct], ['450.00', '450.00', 50, 50]);
});

test('past 100 % the executed amount stops at the budget, the consumed one does not', () => {
  const r = avanceEnVivo(obraAvance(), { L1: executedFromPct('10', '120') });
  assert.deepEqual(r.items.L1, { executed: '12.0000', executedAmount: '500.00', consumed: '600.00', executionPct: 100, excess: true });
  assert.deepEqual(r.chapters.C1, { executedAmount: '500.00', consumed: '600.00', executionPct: 50, consumedPct: 60 });
  assert.deepEqual([r.executedAmount, r.consumed, r.executionPct, r.consumedPct], ['450.00', '540.00', 50, 60]);
});
