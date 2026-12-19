import { z } from 'zod';
import type { Prisma } from '@/generated/prisma';
import { hash } from '../finance/journal';
import { transaction } from '../finance/service';
import { plusDays, today } from '../finance/model';
import { providerJson, secret, type Pull } from './connectors-http';

export const account = z.strictObject({ accountId: z.uuid(), secretId: secret, secretKey: secret });
const api = 'https://bankaccountdata.gocardless.com/api/v2/';
const identifier = z.string().trim().min(1).max(512).nullish();
const label = z.string().trim().max(512).nullish();
const booking = z.object({
  internalTransactionId: identifier,
  transactionId: identifier,
  bookingDate: z.iso.date(),
  transactionAmount: z.object({
    currency: z.literal('EUR'),
    amount: z.string().regex(/^-?\d{1,8}(?:\.\d{1,2})?$/),
  }),
  debtorName: label,
  creditorName: label,
  remittanceInformationUnstructured: label,
  remittanceInformationUnstructuredArray: z.array(z.string().max(512)).max(16).nullish(),
});

/**
 * Read booked account entries, preserving separate payments with identical amounts.
 * @param settings - Credentials and previously authorized GoCardless account.
 * @param pull - Import counters, date checkpoint and batch deadline.
 */
export async function pullBank(settings: z.infer<typeof account>, pull: Pull): Promise<void> {
  const { access } = await providerJson(
    z.object({ access: secret }),
    api + 'token/new/',
    {
      secret_id: settings.secretId,
      secret_key: settings.secretKey,
    },
    pull.signal,
    64000
  );
  const end = today();
  const start = pull.cursor ? plusDays(z.iso.date().parse(pull.cursor), -7) : plusDays(end, -30);
  const endpoint =
    api +
    'accounts/' +
    settings.accountId +
    '/transactions/?date_from=' +
    start +
    '&date_to=' +
    end;
  const { transactions } = await providerJson(
    z.object({ transactions: z.object({ booked: z.array(z.unknown()).max(3000) }) }),
    endpoint,
    access,
    pull.signal,
    8388608
  );
  const rows: (Prisma.BankTransactionCreateManyInput & { id: string })[] = [];
  const ids = new Set<string>();
  for (const entry of transactions.booked) {
    const result = booking.safeParse(entry);
    const key = result.success && (result.data.internalTransactionId || result.data.transactionId);
    if (!result.success || !key || /^NOTPROVIDED$/i.test(key)) {
      pull.skipped++;
      continue;
    }
    const id = 'psd2-' + hash(JSON.stringify([settings.accountId, key]));
    if (ids.has(id)) {
      pull.skipped++;
      continue;
    }
    ids.add(id);
    const row = result.data;
    const amount = Number(row.transactionAmount.amount);
    rows.push({
      id,
      sourceFile: 'PSD2',
      transactionDate: new Date(row.bookingDate + 'T00:00:00'),
      amount,
      currency: 'EUR',
      counterparty: (amount < 0 ? row.creditorName : row.debtorName) || 'Unbekannt',
      purpose:
        row.remittanceInformationUnstructured ||
        row.remittanceInformationUnstructuredArray?.join(' ') ||
        '',
    });
  }
  // Existing IDs include settled and deleted rows. Replaying a statement must
  // never reopen a receivable or discard an operator's decision.
  const added = await transaction(async (tx) => {
    const found = await tx.bankTransaction.findMany({
      where: { id: { in: rows.map((r) => r.id) } },
      select: { id: true },
    });
    const existing = new Set(found.map((r) => r.id));
    const fresh = rows.filter((r) => !existing.has(r.id));
    if (!fresh.length) return 0;
    return (await tx.bankTransaction.createMany({ data: fresh })).count;
  });
  pull.imported += added;
  pull.skipped += rows.length - added;
  pull.cursor = end;
}
