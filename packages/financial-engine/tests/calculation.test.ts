import { describe, it, expect } from 'vitest';
import { calculateInvoice, calculateVat, invoiceInput } from '../src/index.js';

const item = {
  description: 'Beratung',
  quantity: '37.5',
  unitPrice: '125.00',
  discountPercent: '7.5',
};
const invoice = {
  currency: 'EUR',
  taxRate: '19',
  items: [item, { description: 'Fahrtkosten', quantity: '1', unitPrice: '185.00' }],
} as const;

describe('EUR invoice arithmetic', () => {
  it('calculates a discount only on the specified line', () => {
    expect(calculateInvoice(invoiceInput.parse(invoice))).toEqual({
      currency: 'EUR',
      taxRate: '19',
      subtotal: '4520.94',
      taxAmount: '858.98',
      total: '5379.92',
      items: [
        { base: '4687.50', discount: '351.56', total: '4335.94' },
        { base: '185.00', discount: '0.00', total: '185.00' },
      ],
    });
  });
  it('rounds each half cent up and VAT once on the subtotal', () => {
    const half = { description: 'Test', unitPrice: '1.00', quantity: '1.005' };
    expect(calculateInvoice({ ...invoice, items: [half, half, half], taxRate: '0' })).toMatchObject(
      { total: '3.03', taxAmount: '0.00' }
    );
    expect(
      calculateInvoice({ ...invoice, items: Array(3).fill({ ...half, quantity: '0.01' }) })
    ).toMatchObject({ total: '0.04', taxAmount: '0.01' });
    expect(calculateVat({ net: '0.50', taxRate: '7' })).toMatchObject({
      total: '0.54',
      taxAmount: '0.04',
    });
  });
  it('accepts a full discount and rejects unrepresentable totals', () => {
    expect(
      calculateInvoice({ ...invoice, items: [{ ...item, discountPercent: '100' }] }).total
    ).toBe('0.00');
    expect(() =>
      calculateInvoice({
        ...invoice,
        items: [{ ...item, quantity: '99999', unitPrice: '99999999' }],
      })
    ).toThrow(RangeError);
  });
  it.each([
    { quantity: '0' },
    { quantity: '-1' },
    { unitPrice: 1 },
    { quantity: '1e2' },
    { unitPrice: '1,55' },
    { unitPrice: '0.123' },
    { discountPercent: '100.01' },
    { description: '  ' },
    { total: '9' },
  ])('rejects invalid input %j', (change) => {
    expect(() => invoiceInput.parse({ ...invoice, items: [{ ...item, ...change }] })).toThrow();
  });
});
