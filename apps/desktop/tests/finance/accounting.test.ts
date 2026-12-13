// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { confirmMatchHandler } from '../../electron/ipc/banking-handlers';
import { BankingService } from '../../src/lib/banking/banking-service';
vi.mock('electron', () => ({ dialog: {} }));
import { cii } from '../../src/lib/export/einvoice/cii';
import { prepareInvoice } from '../../src/lib/export/einvoice/invoice';
import { sample } from '../export/fixture';
import { it, expect, beforeAll, afterAll, vi } from 'vitest';
import {
  command,
  today,
  type Command,
  type InvoiceRow,
  type State,
  outstanding,
  inspect,
} from '../../src/lib/finance/model';
import { summary, analyze } from '../../src/lib/finance/advisors';
import { readXml } from '../../src/lib/finance/receive';
import { datev } from '../../src/lib/finance/datev';

let api: typeof import('../../src/lib/finance/service');
let db: typeof import('../../src/lib/server/prisma').prisma;
let customerId: string;
const path = mkdtempSync(join(tmpdir(), 'posting-test-'));
const file = join(path, 'books.db');
beforeAll(async () => {
  writeFileSync(file, '');
  vi.stubEnv('DATABASE_URL', 'file:' + file);
  execFileSync(process.execPath, [
    createRequire(import.meta.url).resolve('prisma'),
    'db',
    'push',
    '--skip-generate',
  ]);
  api = await import('../../src/lib/finance/service');
  db = (await import('../../src/lib/server/prisma')).prisma;
  const [profile] = await db.$queryRaw<{ file: string }[]>`PRAGMA database_list`;
  if (profile.file !== file) throw new Error('Temporary profile required');
  customerId = (await db.customer.create({ data: { name: 'Beispiel-Buchwerk GmbH' } })).id;
}, 30000);
afterAll(async () => {
  await db?.$disconnect();
  vi.unstubAllEnvs();
  rmSync(path, { recursive: true, force: true });
});
async function post(input: Command): Promise<State> {
  return (await api.execute(command.parse(input))).state!;
}
async function draft(values: number[]): Promise<InvoiceRow> {
  const request = randomUUID();
  const s = await post({
    type: 'draft',
    request,
    proposal: {
      customerId,
      terms: 14,
      rate: 19,
      items: values.map((unitPrice, i) => ({
        quantity: 1,
        unitPrice,
        description: 'Druck ' + (i + 1),
      })),
    },
  });
  return s.invoices.find((i) => i.id === 'assistant-' + request)!;
}
function issue(i: InvoiceRow): Extract<Command, { type: 'issue' }> {
  return { type: 'issue', id: i.id, version: i.version, terms: 14 };
}
async function pay(id: string, amount: string): Promise<State> {
  const csv =
    'Datum;Betrag;Name;Verwendungszweck\n05.01.2027;' + amount + ';Beispiel-Buchwerk GmbH;' + id;
  const s = await post({ type: 'bank', csv });
  const row = s.bank.find(
    (r) => r.purpose === id && r.amount === Number(amount.replace(',', '.'))
  )!;
  return post({ type: 'match', id, transaction: row.id });
}
const settings = {
  month: today().slice(0, 7),
  advisor: '1234',
  client: '123',
  debtor: '10000',
  creditor: '70000',
};
it('applies partial payments only once and limits credit notes to the open claim', async () => {
  const i = await draft([100]);
  await post(issue(i));
  const s = await pay(i.id, '30,50');
  const d = s.docs.find((d) => d.id === i.id)!;
  expect(d.paid).toBe('');
  expect(outstanding(d)).toBe(88.5);
  expect(analyze('liquidity', s).lines[0]).toContain('88,50');
  await expect(
    post({ type: 'match', id: i.id, transaction: d.payments![0].transaction })
  ).rejects.toThrow();
  await expect(pay(i.id, '88,51')).rejects.toThrow();
  await expect(post({ type: 'reverse', id: i.id, reason: 'Fehler' })).rejects.toThrow();
  const c = {
    type: 'credit',
    request: randomUUID(),
    id: i.id,
    reason: 'Rabatt',
    rate: 19,
    net: 10,
  } as const;
  await expect(post({ ...c, net: 100 })).rejects.toThrow();
  const settled = await post(c);
  await expect(post(c)).rejects.toThrow();
  expect(outstanding(settled.docs.find((d) => d.id === i.id)!)).toBe(76.6);
  const finished = await pay(i.id, '76,60');
  expect(finished.invoices.find((r) => r.id === i.id)?.status).toBe('PAID');
  const data = finished.docs.filter((d) => d.id === i.id || d.relatedId === i.id);
  expect(summary({ ...finished, docs: data })).toMatchObject({ vat: 17.1, outgoing: 107.1 });
  expect(datev(data, settings).toString('latin1')).toContain('11,90;"H"');
  const refund = await post({ ...c, request: randomUUID(), net: 90 });
  const credit = refund.docs.find((d) => d.relatedId === i.id && !d.paid)!;
  expect(outstanding(credit)).toBe(107.1);
  await expect(post({ ...c, request: randomUUID() })).rejects.toThrow();
  const closed = await pay(credit.id, '-107,10');
  expect(closed.docs.find((d) => d.id === credit.id)?.paid).toBe('2027-01-05');
});
it('rounds mixed rates per basis and posts matching DATEV rows', async () => {
  const i = await draft([0.03, 0.03, 10]);
  await expect(post({ ...issue(i), rates: [19, 7] })).rejects.toThrow();
  const s = await post({ ...issue(i), rates: [19, 19, 7] });
  const d = s.docs.find((d) => d.id === i.id)!;
  expect(d.fields).toMatchObject({ net: 10.06, tax: 0.71, gross: 10.77 });
  expect(d.fields.breakdown).toContainEqual({ rate: 19, net: 0.06, tax: 0.01, gross: 0.07 });
  expect(s.invoices.find((r) => r.id === i.id)?.total).toBe(10.77);
  const exported = datev([d], settings).toString('latin1');
  expect(exported).toContain('0,07;"S";"EUR";;;;10000;8400;');
  expect(exported).toContain('10,70;"S";"EUR";;;;10000;8300;');
  const credit = {
    type: 'credit',
    id: i.id,
    net: 11,
    rate: 7,
    reason: 'Gutschrift',
    request: randomUUID(),
  } as const;
  await expect(post(credit)).rejects.toThrow();
  await post({ ...credit, net: 10 });
});
it('separates an advance and only releases the remaining amount after payment', async () => {
  const i = await draft([200]);
  const c = { ...issue(i), type: 'advance', net: 50 } as const;
  await expect(post({ ...c, net: 200 })).rejects.toThrow();
  const s = await post(c);
  await expect(post(c)).rejects.toThrow();
  const a = s.docs.find((d) => d.kind === 'advance' && d.relatedId === i.id)!;
  expect(a.fields.gross).toBe(59.5);
  const final = s.invoices.find((r) => r.id === i.id)!;
  expect(final.total).toBe(178.5);
  await expect(post(issue(final))).rejects.toThrow();
  await pay(a.id, '59,50');
  const complete = await post(issue(final));
  expect(complete.docs.find((d) => d.id === i.id)).toMatchObject({
    kind: 'final',
    relatedId: a.id,
  });
  expect(
    summary({ ...complete, docs: complete.docs.filter((d) => d.id === a.id || d.id === i.id) })
  ).toMatchObject({ outgoing: 238, vat: 38 });
});
const ubl =
  '<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"><ID>IN-9</ID><IssueDate>2026-12-01</IssueDate><InvoiceTypeCode>380</InvoiceTypeCode><DocumentCurrencyCode>EUR</DocumentCurrencyCode><AccountingSupplierParty><Party><PartyLegalEntity><RegistrationName>Testfall KG</RegistrationName></PartyLegalEntity></Party></AccountingSupplierParty><TaxTotal><TaxAmount>26</TaxAmount>' +
  [7, 19]
    .map(
      (rate) =>
        '<TaxSubtotal><TaxableAmount>100</TaxableAmount><TaxAmount>' +
        rate +
        '</TaxAmount><TaxCategory><Percent>' +
        rate +
        '</Percent></TaxCategory></TaxSubtotal>'
    )
    .join('') +
  '</TaxTotal><LegalMonetaryTotal><TaxExclusiveAmount>200</TaxExclusiveAmount><TaxInclusiveAmount>226</TaxInclusiveAmount></LegalMonetaryTotal><InvoiceLine><LineExtensionAmount>100</LineExtensionAmount><Item><Name>Papier</Name></Item></InvoiceLine><InvoiceLine><LineExtensionAmount>100</LineExtensionAmount><Item><Name>Buch</Name></Item></InvoiceLine></Invoice>';
it('validates incoming VAT groups before approval and supports partial expenses', async () => {
  const f = readXml(Buffer.from(ubl)).fields;
  expect(f.breakdown).toHaveLength(2);
  expect(inspect(f, []).errors).toEqual([]);
  expect(inspect({ ...f, tax: 27 }, []).errors).not.toEqual([]);
  expect(() =>
    readXml(Buffer.from(ubl.replace('<TaxableAmount>100', '<TaxableAmount>90')))
  ).toThrow();
  const { selected } = await api.execute({
    type: 'import',
    format: 'xml',
    file: Buffer.from(ubl).toString('base64'),
    vision: false,
  });
  const s = await post({ type: 'approve', id: selected!, fields: f, acceptWarnings: true });
  const batch = datev(
    s.docs.filter((d) => d.id === selected),
    { ...settings, month: '2026-12' }
  ).toString('latin1');
  expect(batch).toContain(';4930;8;');
  expect(batch).toContain(';4930;9;');
  const state = await pay(selected!, '-26,00');
  expect(outstanding(state.docs.find((d) => d.id === selected)!)).toBe(200);
});
it('restores a final draft when an unpaid advance is reversed and rolls back an invalid split', async () => {
  const tiny = await draft([0.06]);
  await expect(post({ ...issue(tiny), type: 'advance', net: 0.03 })).rejects.toThrow(
    'Rundungsdifferenz'
  );
  expect((await api.load()).docs.some((d) => d.relatedId === tiny.id)).toBe(false);
  const i = await draft([100]);
  const s = await post({ ...issue(i), type: 'advance', net: 20 });
  const advance = s.docs.find((d) => d.relatedId === i.id)!;
  const after = await post({ type: 'reverse', id: advance.id, reason: 'Auftrag geändert' });
  const restored = after.invoices.find((r) => r.id === i.id)!;
  expect(restored).toMatchObject({ total: 119, subtotal: 100, taxAmount: 19 });
  expect(restored.items).toHaveLength(1);
  await expect(post({ type: 'correct', id: advance.id })).rejects.toThrow();
});
it('archives a mixed invoice only if both groups and the reviewed line rates match', async () => {
  const i = await draft([100, 20]);
  const s = await post({ ...issue(i), rates: [19, 7] });
  const d = s.docs.find((d) => d.id === i.id)!;
  const model = prepareInvoice({
    ...sample,
    number: i.number,
    issue: d.fields.issue,
    due: d.fields.due,
    delivery: d.fields.issue,
    buyer: { ...sample.buyer, name: i.party },
    taxRate: -1,
    lineRates: [19, 7],
    items: i.items.map((r) => ({ ...r, unit: 'C62' })),
    subtotal: 120,
    taxAmount: 20.4,
    total: 140.4,
  });
  const xml = cii(model, 'xrechnung');
  const payload = { type: 'archiveExport', format: 'xml', id: d.id } as const;
  await expect(
    post({
      ...payload,
      file: Buffer.from(
        xml.replace('>19</ram:RateApplicablePercent>', '>7</ram:RateApplicablePercent>')
      ).toString('base64'),
    })
  ).rejects.toThrow();
  await post({ ...payload, file: Buffer.from(xml).toString('base64') });
  expect((await api.load()).docs.find((row) => row.id === i.id)?.exports).toHaveLength(1);
  const corrected = await post({ type: 'reverse', id: d.id, reason: 'Fehler' });
  expect(
    datev(
      corrected.docs.filter((r) => r.id === i.id),
      settings
    ).toString('latin1')
  ).toContain('21,40;"H"');
  const restored = await post({ type: 'correct', id: d.id });
  const newId = restored.docs.find((r) => r.id === i.id)?.replacement;
  expect(restored.invoices.find((r) => r.id === newId)?.lineRates).toEqual([19, 7]);
});
it('uses residual VAT for multiple credits without losing a cent', async () => {
  const i = await draft([0.06]);
  await post(issue(i));
  await post({
    type: 'credit',
    rate: 19,
    id: i.id,
    request: randomUUID(),
    net: 0.03,
    reason: 'Rabatt',
  });
  const after = await post({
    type: 'credit',
    rate: 19,
    id: i.id,
    request: randomUUID(),
    net: 0.03,
    reason: 'Ermäßigung',
  });
  expect(after.invoices.find((r) => r.id === i.id)?.status).toBe('PAID');
  const docs = after.docs.filter((r) => r.id === i.id || r.relatedId === i.id);
  expect(summary({ ...after, docs })).toMatchObject({ outgoing: 0, vat: 0 });
});
it('protects remaining balances when the legacy IPC sees a subsequently overdue invoice', async () => {
  const i = await draft([80]);
  await post(issue(i));
  await pay(i.id, '15,20');
  await db.invoice.update({ where: { id: i.id }, data: { status: 'OVERDUE' } });
  const tx = await db.bankTransaction.create({
    data: { amount: i.total, counterparty: 'Buchladen Probe', transactionDate: new Date() },
  });
  const result = await confirmMatchHandler(
    { prisma: db, bankingService: new BankingService() },
    tx.id,
    i.id,
    1
  );
  expect(result.success).toBe(false);
  expect((await db.bankTransaction.findUniqueOrThrow({ where: { id: tx.id } })).reconciled).toBe(
    false
  );
});
