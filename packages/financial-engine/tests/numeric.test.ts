import { expect, it } from 'vitest';
import { priceInvoice, lineAmount, calculateInvoice } from '../src/index.js';

it('agrees across numeric and string boundaries, including signed discount rows', () => {
  const calc = calculateInvoice({
    currency: 'EUR',
    taxRate: '19',
    items: [{ description: 'Probe', quantity: '0.5', unitPrice: '2.01', discountPercent: '10' }],
  });
  const result = priceInvoice(
    [
      { quantity: 0.5, unitPrice: 2.01, total: 900, discountPercent: '100' },
      { quantity: 1, unitPrice: -0.1 },
    ],
    19
  );
  expect(result.items.map((x) => x.total)).toEqual([1.01, -0.1]);
  for (const key of ['subtotal', 'taxAmount', 'total'] as const)
    expect(result[key].toFixed(2)).toBe(calc[key]);
  expect(lineAmount(-0.5, 2.01)).toBe(-1.01);
  expect(() => priceInvoice([], 101)).toThrow();
  expect(() => lineAmount(Infinity, 1)).toThrow();
});
