// @vitest-environment node
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { prepareInvoice } from '../../src/lib/export/einvoice/invoice';
import { cii } from '../../src/lib/export/einvoice/cii';
import { zugferd } from '../../src/lib/export/einvoice/zugferd';
import { readXml, attachment } from '../../src/lib/finance/receive';
import { sample } from '../export/fixture';

const mixed = {
  ...sample,
  taxRate: -1,
  lineRates: [19, 7],
  items: [
    { description: 'Druck', unit: 'C62', quantity: 1, unitPrice: 100, total: 100 },
    { description: 'Fachbuch', unit: 'C62', quantity: 2, unitPrice: 10, total: 20 },
  ],
  subtotal: 120,
  taxAmount: 20.4,
  total: 140.4,
};

it('renders two reviewed VAT groups consistently in CII, the visible PDF and its attachment', async () => {
  const invoice = prepareInvoice(mixed);
  const xml = cii(invoice, 'xrechnung');
  const parsed = readXml(Buffer.from(xml));
  expect(parsed.fields.breakdown).toEqual([
    { rate: 19, net: 100, tax: 19, gross: 119 },
    { rate: 7, net: 20, tax: 1.4, gross: 21.4 },
  ]);
  expect(parsed.lineRates).toEqual([19, 7]);
  const pdf = await zugferd(
    invoice,
    readFileSync('public/einvoice/NotoSans-Latin.ttf'),
    readFileSync('public/einvoice/srgb.icc')
  );
  expect(readXml((await attachment(Buffer.from(pdf)))!)).toEqual(parsed);
  if (process.env.EINVOICE_FIXTURES) {
    writeFileSync(join(process.env.EINVOICE_FIXTURES, 'mixed.xml'), xml);
    writeFileSync(join(process.env.EINVOICE_FIXTURES, 'mixed.pdf'), pdf);
  }
});
it.each([
  { lineRates: undefined },
  { lineRates: [19, 19] },
  { lineRates: [19, 0] },
  { lineRates: [7, 19] },
  { lineRates: [19] },
  { total: 140.41 },
  { taxAmount: 20.39 },
  { items: [{ ...mixed.items[0], unitPrice: 123 }, mixed.items[1]] },
])('rejects inconsistent mixed invoices %#', (patch) => {
  expect(() => prepareInvoice({ ...mixed, ...patch })).toThrow();
});
