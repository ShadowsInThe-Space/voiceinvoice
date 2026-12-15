import { append, archiveBase, hash, original, type Tx } from './journal';
import {
  cents,
  openStatus,
  creditAmount,
  requireThat,
  revenueAccount,
  type Command,
  type Doc,
  type State,
} from './model';

/**
 * Issue an auditable price correction against a particular rate of an approved document.
 * Open balances are offset. Already settled invoices create a refund awaiting bank confirmation.
 * @param tx - Active database transaction.
 * @param s - Current ledger and invoices.
 * @param c - Explicit credit note request.
 */
export async function credit(
  tx: Tx,
  s: State,
  c: Extract<Command, { type: 'credit' }>
): Promise<void> {
  const d = s.docs.find((d) => d.id === c.id);
  requireThat(
    d && d.state === 'approved' && d.kind !== 'credit' && d.kind !== 'advance',
    'Dieser Beleg kann nicht gutgeschrieben werden.'
  );
  await original(tx, d.digest);
  const id = 'credit-' + c.request;
  requireThat(!s.docs.some((d) => d.id === id), 'Gutschrift bereits gebucht.');
  const { tax, gross, refund, remaining } = creditAmount(d, s.docs, c.rate, c.net);
  const number = 'GK-' + s.today.slice(0, 4) + '-' + c.request.slice(0, 12).toUpperCase();
  const fields = {
    number,
    party: d.fields.party,
    issue: s.today,
    due: s.today,
    iban: '',
    net: c.net,
    tax: tax / 100,
    gross: gross / 100,
    rate: c.rate,
    account: d.direction === 'out' ? revenueAccount(c.rate) : d.fields.account,
    description: 'Korrektur zu ' + d.fields.number,
  };
  const bytes = Buffer.from(
    JSON.stringify({ fields, reference: d.fields.number, reason: c.reason }, null, 2)
  );
  const credit: Doc = {
    ...archiveBase(id, hash(bytes), s.today),
    kind: 'credit',
    relatedId: d.id,
    format: 'json',
    direction: d.direction,
    fields,
    paid: refund ? '' : s.today,
    state: 'approved',
    items: [c.reason],
    notes: [],
  };
  await append(tx, credit, refund ? 'Erstattung offen' : 'Gutschrift verrechnet', c.reason, bytes);
  const paid = !refund && remaining === gross;
  if (paid && d.direction === 'out') {
    const row = s.invoices.find((i) => i.id === d.id);
    requireThat(row && openStatus(row.status), 'Rechnung nicht mehr offen.');
    await tx.invoice.update({
      where: { id: d.id, status: row.status, deletedAt: null },
      data: { status: 'PAID', paidAt: new Date(s.today) },
    });
  }
  await append(
    tx,
    {
      ...d,
      credited: refund ? (d.credited ?? 0) : (cents(d.credited ?? 0) + gross) / 100,
      paid: paid ? s.today : d.paid,
    },
    'Rechnungskorrektur',
    number + ' · ' + c.reason
  );
}
