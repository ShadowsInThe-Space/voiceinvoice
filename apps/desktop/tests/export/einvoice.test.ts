// @vitest-environment node
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { prepareInvoice } from '../../src/lib/export/einvoice/invoice';
import { cii } from '../../src/lib/export/einvoice/cii';
import { zugferd } from '../../src/lib/export/einvoice/zugferd';
import { sample } from './fixture';

it('exports escaped XRechnung CII without transcripts or unrelated fields', () => {
  const xml = cii(prepareInvoice({ ...sample, transcription: 'private' }), 'xrechnung');
  expect(xml).toContain('kosit:xrechnung_3.0');
  expect(xml).toContain('Schnitt &amp; Ton &lt;Probe&gt;');
  expect(xml).toContain('unitCode="C62">-1<');
  expect(xml).toContain('<ram:DuePayableAmount>119.00');
  expect(xml).not.toContain('private');
  if (process.env.EINVOICE_FIXTURES)
    writeFileSync(join(process.env.EINVOICE_FIXTURES, 'sample.xml'), xml);
});

it.each([
  { total: 118 },
  { taxAmount: 20 },
  { taxRate: 0 },
  { due: '2026-01-01' },
  { delivery: '2027-02-31' },
  { number: 'bad\u0000' },
  { buyer: { ...sample.buyer, email: '' } },
  { seller: { ...sample.seller, vat: 'DE123456789' } },
  { seller: { ...sample.seller, iban: 'DE00000000000000000000' } },
  { items: [{ ...sample.items[0], unit: '"/>' }] },
])('rejects invalid data before creating a document %#', (patch) => {
  expect(() => prepareInvoice({ ...sample, ...patch })).toThrow();
});

const resources = [
  readFileSync('public/einvoice/NotoSans-Latin.ttf'),
  readFileSync('public/einvoice/srgb.icc'),
] as const;
it('links the visible PDF to the exact EN 16931 invoice via the associated file', async () => {
  const data = prepareInvoice(sample);
  const bytes = await zugferd(data, ...resources);
  const pdf = await PDFDocument.load(bytes);
  const files = pdf.catalog.lookup(PDFName.of('AF'), PDFArray);
  expect(files.size()).toBe(1);
  const spec = files.lookup(0, PDFDict);
  expect(spec.get(PDFName.of('F'))?.toString()).toBe('(factur-x.xml)');
  expect(spec.get(PDFName.of('AFRelationship'))?.toString()).toBe('/Alternative');
  const stream = spec.lookup(PDFName.of('EF'), PDFDict).lookup(PDFName.of('F'), PDFRawStream);
  const attachment = inflateSync(stream.contents).toString();
  expect(attachment).toEqual(cii(data, 'zugferd'));
  expect(attachment).not.toContain('xrechnung_3.0');
  if (process.env.EINVOICE_FIXTURES)
    writeFileSync(join(process.env.EINVOICE_FIXTURES, 'sample.pdf'), bytes);
});
it('does not silently drop unsupported glyphs', async () => {
  await expect(
    zugferd(prepareInvoice({ ...sample, reference: '漢字' }), ...resources)
  ).rejects.toThrow('XRechnung');
});
