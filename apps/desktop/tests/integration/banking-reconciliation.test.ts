// @vitest-environment node
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BankingService } from '../../src/lib/banking/banking-service';
import * as handlers from '../../electron/ipc/banking-handlers';

const show = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ dialog: { showOpenDialog: show } }));
const bankingService = new BankingService();
let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'invoice-csv-'));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));
function csv(text: string) {
  const path = join(folder, 'demo.csv');
  writeFileSync(path, text);
  return path;
}
const headers = 'Buchungstag;Betrag;Beguenstigter/Zahlungspflichtiger;Verwendungszweck';
const row = '01.03.2026;100,00;Testfalter;RE-1234';

it('parses German dates, quoted fields and currency without including invalid rows', () => {
  const path = csv(
    [
      headers + ';Valuta;Waehrung',
      '',
      'bad',
      'invalid;1',
      row + ';02.03.2026;USD',
      '03.03.2026;1.234,56;"A; ""B""";;;',
      '04.03.2026;;;;;',
    ].join('\n')
  );
  const rows = bankingService.parseCsvFile(path);
  expect(rows).toHaveLength(3);
  expect(rows[0]).toMatchObject({ currency: 'USD', valueDate: new Date(2026, 2, 2), amount: 100 });
  expect(rows[1]).toMatchObject({ amount: 1234.56, counterparty: 'A; "B"', currency: 'EUR' });
  expect(rows[2]).toMatchObject({ counterparty: 'Unbekannt', amount: 0 });
  expect(bankingService.scanDirectory(folder)).toEqual([path]);
  expect(bankingService.scanDirectory(path)).toEqual([]);
});

it.each([
  'Datum;Betrag;Name;Zweck',
  'Date;Amount;Partner;Description',
  'Buchung;Betrag;Empfaenger;Verwendung',
  'Buchungstag;Betrag;Auftraggeber;Verwendungszweck;Buchungsdatum;IBAN',
])('reads statement format %s', (header) => {
  const path = csv(
    [header, '', 'bad', 'x;1', row + ';01.03.2026;DEMO', '02.03.2026;99;;;02.03.2026;'].join('\n')
  );
  const rows = bankingService.parseCsvFile(path);
  expect(rows[0]).toMatchObject({ amount: 100, counterparty: 'Testfalter', purpose: 'RE-1234' });
  expect(rows[1].counterparty).toBe('Unbekannt');
});
it('handles minimal statements and rejects unsupported inputs', () => {
  expect(bankingService.parseCsvFile(csv('Datum;Betrag\n01.03.2026;10'))[0]).toMatchObject({
    counterparty: 'Unbekannt',
  });
  expect(bankingService.parseCsvFile(csv('Name;Other\nDemo;1'))).toEqual([]);
  const directory = join(folder, 'sub.csv');
  mkdirSync(directory);
  for (const file of ['', folder, directory, csv('')])
    expect(() => bankingService.parseCsvFile(file)).toThrow();
  for (const header of ['Buchungstag;Verwendungszweck', headers.replace('Betrag', '')])
    expect(() => bankingService.parseCsvFile(csv(header + '\n'))).toThrow();
});
it('orders matches by amount, customer similarity and full or partial invoice reference', () => {
  const invoices = [
    ['Testfalter', 100, 'RE-1234'],
    ['Testfaltex', 100.5, 'ABC1234'],
    ['Testfa', 104, 'other'],
    ['', 200, 'RE-1'],
  ].map(([name, total, number], i) => ({
    id: String(i),
    customerName: String(name),
    total: Number(total),
    number: String(number),
  }));
  const matches = bankingService.findMatches(
    { amount: 100, counterparty: 'Testfalter', purpose: 'RE-1234' },
    invoices
  );
  expect(matches.map((m) => m.invoiceId)).toEqual(['0', '1', '2']);
  expect(matches[0].confidence).toBe(1);
  expect(matches[1].reasons).toHaveLength(3);
  expect(bankingService.findMatches({ amount: 300, counterparty: '' }, invoices)).toEqual([]);
});
it('propagates selected paths, cancellation and dialog failures', async () => {
  for (const handler of [handlers.selectCsvFilesHandler, handlers.selectFolderHandler]) {
    show
      .mockResolvedValueOnce({ canceled: true })
      .mockResolvedValueOnce({ filePaths: ['fixture.csv'] })
      .mockRejectedValueOnce(new Error('closed'))
      .mockRejectedValueOnce(null);
    expect((await handler()).success).toBe(true);
    expect((await handler()).data).toContain('fixture.csv');
    expect((await handler()).success).toBe(false);
    expect((await handler()).success).toBe(false);
  }
});
function context() {
  const record = {
    id: 'a',
    number: 'RE-1234',
    customer: { name: 'Testfalter' },
    status: 'SENT',
    total: 100,
  };
  const invoice = {
    findMany: vi.fn().mockResolvedValue([record]),
    findUnique: vi.fn().mockResolvedValue(record),
    update: vi.fn(),
  };
  const bankTransaction = {
    create: vi.fn(),
    findFirst: vi.fn(),
    findMany: vi.fn().mockResolvedValue([]),
    findUnique: vi.fn().mockResolvedValue({
      amount: 100,
      counterparty: 'Testfalter',
      purpose: 'RE-1234',
      transactionDate: new Date(),
    }),
    update: vi.fn(),
  };
  const prisma = {
    invoice,
    bankTransaction,
    $transaction: vi.fn(async (run) =>
      run({
        invoice,
        bankTransaction,
        $executeRaw: vi.fn(),
        $queryRaw: vi
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([{ value: '' }]),
      })
    ),
  };
  return {
    ctx: { prisma, bankingService } as unknown as handlers.BankingIpcContext,
    invoice,
    bankTransaction,
  };
}
it('matches only once per import and distinguishes duplicates from failed rows', async () => {
  const { ctx, invoice, bankTransaction } = context();
  const path = csv([headers, row, '02.03.2026;100;Testfalter;', row, row, row].join('\n'));
  bankTransaction.findFirst
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ id: 'duplicate' })
    .mockRejectedValueOnce(new Error('offline'))
    .mockRejectedValueOnce(null);
  const result = await handlers.importCsvHandler(ctx, path);
  expect(result.data).toMatchObject({ imported: 2, matched: 1, duplicates: 1 });
  expect(result.data?.errors).toHaveLength(2);
  expect(invoice.update).not.toHaveBeenCalled();
  expect((await handlers.importCsvHandler(ctx, '')).success).toBe(false);
});
it('confirms an unpaid invoice once and refuses missing records or a second payment', async () => {
  const { ctx, invoice, bankTransaction } = context();
  expect((await handlers.findMatchesHandler(ctx, 'a')).data).toHaveLength(1);
  expect((await handlers.confirmMatchHandler(ctx, 'a', 'a', 1)).success).toBe(true);
  invoice.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ status: 'PAID' });
  for (let i = 0; i < 2; i++)
    expect((await handlers.confirmMatchHandler(ctx, 'a', 'a', 1)).success).toBe(false);
  bankTransaction.findUnique.mockResolvedValue(null);
  expect((await handlers.findMatchesHandler(ctx, 'a')).success).toBe(false);
  expect((await handlers.confirmMatchHandler(ctx, 'a', 'a', 1)).success).toBe(false);
  expect(bankTransaction.update).toHaveBeenCalledOnce();
  for (const read of [
    handlers.getAllTransactionsHandler,
    handlers.getUnmatchedTransactionsHandler,
  ]) {
    expect((await read(ctx)).data).toEqual([]);
    bankTransaction.findMany
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(null);
    expect((await read(ctx)).success).toBe(false);
    expect((await read(ctx)).success).toBe(false);
  }
});

it('requires confirmation even for a uniquely matched payment', async () => {
  const { ctx, invoice, bankTransaction } = context();
  await handlers.importCsvHandler(ctx, csv(headers + '\n' + row));
  expect(invoice.update).not.toHaveBeenCalled();
  expect(bankTransaction.create).toHaveBeenCalledWith({
    data: expect.objectContaining({ reconciled: false }),
  });
});
it.each([{ amount: -100 }, { amount: 99 }, { currency: 'USD' }, { reconciled: true }])(
  'cannot settle an outbound invoice from %o',
  async (change) => {
    const { ctx, bankTransaction, invoice } = context();
    bankTransaction.findUnique.mockResolvedValueOnce({
      amount: 100,
      transactionDate: new Date(),
      ...change,
    });
    expect((await handlers.confirmMatchHandler(ctx, 'a', 'a', 1)).success).toBe(false);
    expect(invoice.update).not.toHaveBeenCalled();
  }
);
