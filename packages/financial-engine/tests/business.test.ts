import { expect, it } from 'vitest';
import { businessReport } from '../src/business.js';
const doc = {
  id: 'a',
  direction: 'out',
  state: 'approved',
  paid: '',
  reversed: '',
  fields: {
    due: '2026-03-30',
    issue: '2026-03-12',
    gross: 119,
    net: 100,
    tax: 19,
    account: '8400',
  },
};
const invoice = { id: 'a', total: 119, due: '2026-03-30', status: 'PENDING' };
const purchase = {
  ...doc,
  id: 'p',
  direction: 'in',
  fields: { ...doc.fields, account: '4930', issue: '2026-04-04', net: 50, tax: 9.5, gross: 59.5 },
};
const base = { today: '2026-04-10', docs: [doc, purchase], invoices: [invoice], contracts: [] };
it('keeps cash balances separate from booking dates and sums tax by period in cents', () => {
  const source = {
    ...base,
    docs: [{ ...doc, payments: [{ amount: 10.01 }], credited: 11.9 }, purchase],
  };
  expect(businessReport(source)).toMatchObject({
    receivables: '97.09',
    overdue: 1,
    payables: '59.50',
    tax: {
      from: '2026-04-01',
      vat: '-9.50',
      profit: '-50.00',
      reserve: '0.00',
      expenses: [{ account: '4930', net: '50.00' }],
    },
  });
  expect(businessReport(source, { period: 'year', reservePercent: 25.01 }).tax).toMatchObject({
    from: '2026-01-01',
    vat: '9.50',
    profit: '50.00',
    profitReserve: '12.51',
    reserve: '22.01',
  });
});
it('applies reversals and credit notes once, ignores future entries and counts deadlines inclusively', () => {
  const result = businessReport(
    {
      ...base,
      today: '2026-05-01',
      docs: [
        { ...doc, state: 'reversed', reversed: '2026-04-19' },
        { ...doc, id: 'f', kind: 'credit', fields: purchase.fields },
        { ...purchase, paid: '2026-04-30' },
        { ...purchase, id: 'i', kind: 'credit' },
        { ...doc, id: 'future', fields: { ...doc.fields, issue: '2026-05-02' } },
        { ...doc, id: 'd', state: 'pending' },
      ],
      invoices: [
        { ...invoice, status: 'DRAFT' },
        { ...invoice, id: 'legacy', due: '' },
      ],
      contracts: [
        { end: '2026-06-30', notice: 30, active: true },
        { end: '', notice: 5, active: true },
        { end: '2026-06-30', notice: 29, active: true },
      ],
    },
    { period: 'quarter' }
  );
  expect(result).toMatchObject({
    notices: 1,
    drafts: 1,
    pending: 1,
    overdue: 1,
    openCount: 2,
    payables: '59.50',
    receivables: '178.50',
    tax: { from: '2026-04-01', sales: '-150.00', vat: '-28.50', costs: '0.00' },
  });
});
it('rejects invalid tax assumptions and inconsistent amounts, withholds arbitrary account text', () => {
  expect(() => businessReport(base, { reservePercent: 101 })).toThrow();
  expect(() =>
    businessReport({ ...base, docs: [{ ...purchase, fields: { ...purchase.fields, tax: 9.51 } }] })
  ).toThrow('INCONSISTENT');
  const part = { ...purchase, fields: { ...purchase.fields, account: 'secret' } };
  const result = businessReport({
    ...base,
    docs: [part, { ...part, id: 'b' }, purchase],
    invoices: [{ ...invoice, due: '2026-04-10' }],
  });
  expect(result.tax.expenses).toEqual([
    { account: 'other', net: '100.00' },
    { account: '4930', net: '50.00' },
  ]);
  expect(result.overdue).toBe(0);
});

it('keeps projected costs separate from posted expenses and rounds each planned VAT rate', () => {
  const expected = { sales: { net: 200, rate: 19 }, costs: { net: 100, rate: 7 } } as const;
  const { tax } = businessReport(base, { expected, reservePercent: 20 });
  expect(tax).toMatchObject({
    profit: '-50.00',
    vat: '-9.50',
    reserve: '0.00',
    projection: { profit: '50.00', vat: '21.50', reserve: '31.50' },
  });
  expect(() =>
    businessReport(base, { expected: { ...expected, costs: { net: -1, rate: 7 } } })
  ).toThrow();
});
