import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sumLines, withDiscount, storedFigures, countedLines } from '../src/components/plataforma/obras/totales.js';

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
