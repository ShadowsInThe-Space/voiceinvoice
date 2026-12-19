import { createHash } from 'node:crypto';
import type { Prisma } from '@/generated/prisma';
import {
  dateOf,
  requireThat,
  today,
  openStatus,
  cents,
  outstanding,
  normalize,
  type Doc,
  type Entry,
  type State,
  type Contract,
  type Preference,
} from './model';
export type Tx = Prisma.TransactionClient;

// Both German CSV readers construct a local midnight, not a UTC timestamp.
/**
 * Preserve the calendar date parsed by the local bank CSV reader.
 * @param value - Input value.
 * @returns Booking day in ISO format.
 */
export function bookingDay(value: Date): string {
  return dateOf(new Date(Date.UTC(value.getFullYear(), value.getMonth(), value.getDate())));
}

export const hash = (value: string | Uint8Array): string =>
  createHash('sha256').update(value).digest('hex');

/**
 * Also bootstrap existing desktop profiles without altering the invoice schema.
 * @param tx - Active local database transaction.
 */
export async function initialize(tx: Tx): Promise<void> {
  await tx.$executeRaw`CREATE TABLE IF NOT EXISTS FinanceLog (seq INTEGER PRIMARY KEY AUTOINCREMENT, payload TEXT NOT NULL, digest TEXT NOT NULL)`;
  await tx.$executeRaw`CREATE TABLE IF NOT EXISTS FinanceSource (digest TEXT PRIMARY KEY, content BLOB NOT NULL)`;
  await tx.$executeRaw`CREATE TABLE IF NOT EXISTS FinanceOption (id TEXT PRIMARY KEY, value TEXT NOT NULL)`;
  await tx.$executeRaw`INSERT OR IGNORE INTO FinanceOption(id,value) VALUES ('head','')`;
}
/**
 * Store one local preference, billing key or current ledger head.
 * @param tx - Active local database transaction.
 * @param key - Local option identifier.
 * @param value - Input value.
 */
export async function option(tx: Tx, key: string, value: string): Promise<void> {
  await tx.$executeRaw`INSERT INTO FinanceOption(id,value) VALUES (${key},${value}) ON CONFLICT(id) DO UPDATE SET value=excluded.value`;
}
/**
 * Verify content before returning any stored bytes.
 * @param tx - Active local database transaction.
 * @param digest - Expected SHA-256 digest.
 * @returns Verified payload.
 */
export async function original(tx: Tx, digest: string): Promise<Uint8Array> {
  const [row] = await tx.$queryRaw<
    { content: Uint8Array }[]
  >`SELECT content FROM FinanceSource WHERE digest=${digest}`;
  requireThat(row && hash(row.content) === digest, 'Integritätsfehler im Original.');
  return row.content;
}
async function head(tx: Tx): Promise<string> {
  const [row] = await tx.$queryRaw<
    { value: string }[]
  >`SELECT value FROM FinanceOption WHERE id='head'`;
  return row.value;
}
/**
 * Commit the next immutable snapshot and update the journal head atomically.
 * @param tx - Active local database transaction.
 * @param doc - Document snapshot.
 * @param action - Operation recorded in the document history.
 * @param reason - Optional explanation of a change.
 * @param source - Optional source bytes to preserve.
 */
export async function append(
  tx: Tx,
  doc: Doc,
  action: string,
  reason = '',
  source?: Buffer
): Promise<void> {
  if (source) {
    const sourceId = hash(source);
    requireThat(
      sourceId === doc.digest || doc.exports?.some((e) => e.digest === sourceId),
      'Prüfsumme ungültig.'
    );
    await tx.$executeRaw`INSERT OR IGNORE INTO FinanceSource(digest,content) VALUES (${sourceId},${source})`;
  }
  const payload = JSON.stringify({
    time: new Date().toISOString(),
    action,
    doc,
    reason,
  } satisfies Entry);
  const digest = hash((await head(tx)) + payload);
  await tx.$executeRaw`INSERT INTO FinanceLog(payload,digest) VALUES (${payload},${digest})`;
  await option(tx, 'head', digest);
}
/**
 * Verify the full chain before projecting the latest version of each document.
 * @param tx - Active local database transaction.
 * @returns Latest document versions and event history.
 */
export async function readDocs(tx: Tx): Promise<Pick<State, 'docs' | 'history'>> {
  const events = await tx.$queryRaw<
    { payload: string; digest: string }[]
  >`SELECT payload,digest FROM FinanceLog ORDER BY seq`;
  let last = '';
  const current = new Map<string, Doc>();
  const history: State['history'] = [];
  for (const event of events) {
    requireThat(hash(last + event.payload) === event.digest, 'Integritätsfehler im Journal.');
    const { time, doc, action, reason } = JSON.parse(event.payload) as Entry;
    current.set(doc.id, doc);
    history.push({ id: doc.id, time, action, reason });
    last = event.digest;
  }
  requireThat(last === (await head(tx)), 'Journal unvollständig.');
  return { docs: [...current.values()].reverse(), history: history.reverse() };
}
/**
 * Build the desktop view and rank open bank matches without settling any payments.
 * @param tx - Active local database transaction.
 * @returns Data visible to the authenticated desktop operator.
 */
export async function snapshot(tx: Tx): Promise<State> {
  const { docs, history } = await readDocs(tx);
  const options = await tx.$queryRaw<
    { id: string; value: string }[]
  >`SELECT id,value FROM FinanceOption WHERE id!='head'`;
  const profiles: Preference[] = [],
    contracts: Contract[] = [],
    periods: string[] = [];
  for (const o of options) {
    if (o.id.startsWith('profile:')) profiles.push(JSON.parse(o.value));
    if (o.id.startsWith('contract:')) contracts.push(JSON.parse(o.value));
    if (o.id.startsWith('bill:')) periods.push(o.id.slice(5));
  }
  const customers = await tx.customer.findMany({
    where: { deletedAt: null },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  });
  const rows = await tx.invoice.findMany({
    where: { deletedAt: null, customer: { deletedAt: null }, currency: 'EUR' },
    include: { customer: { select: { name: true } }, items: { orderBy: { id: 'asc' } } },
    orderBy: { createdAt: 'desc' },
  });
  const documents = new Map(docs.map((doc) => [doc.id, doc]));
  const corrections = new Map(
    docs.filter((d) => d.replacement && d.fields.breakdown).map((d) => [d.replacement, d.lineRates])
  );
  const invoices = rows.map((r) => ({
    ...(corrections.get(r.id)?.length === r.items.length
      ? { lineRates: corrections.get(r.id)! }
      : {}),
    outstanding: documents.has(r.id)
      ? outstanding(documents.get(r.id)!)
      : openStatus(r.status)
        ? r.total
        : 0,
    id: r.id,
    customerId: r.customerId,
    party: r.customer.name,
    number: r.number,
    status: r.status,
    total: r.total,
    taxAmount: r.taxAmount,
    taxRate: r.taxRate,
    subtotal: r.subtotal,
    date: dateOf(r.issuedAt ?? r.createdAt),
    due: r.dueAt ? dateOf(r.dueAt) : '',
    terms: r.paymentTerms && /^\d+$/.test(r.paymentTerms) ? Number(r.paymentTerms) : 30,
    version: r.updatedAt.toISOString(),
    items: r.items.map(({ description, quantity, unitPrice, total }) => ({
      description,
      quantity,
      unitPrice,
      total,
    })),
  }));
  const pending = await tx.bankTransaction.findMany({
    where: { deletedAt: null, reconciled: false, currency: 'EUR' },
    orderBy: { transactionDate: 'desc' },
  });
  const candidates = [
    ...invoices
      .filter((r) => openStatus(r.status))
      .map((r) => ({
        id: r.id,
        allowPartial: documents.has(r.id),
        amount: r.outstanding,
        number: r.number,
        party: r.party,
      })),
    ...docs
      .filter(
        (d) => (d.direction === 'in' || d.kind === 'credit') && d.state === 'approved' && !d.paid
      )
      .map((d) => ({
        id: d.id,
        allowPartial: true,
        amount: (d.kind === 'credit' && d.direction === 'in' ? 1 : -1) * outstanding(d),
        number: d.fields.number,
        party: d.fields.party,
      })),
  ];
  const bank = pending.map((r) => {
    const ref = normalize(r.purpose ?? '');
    const matches = candidates
      .filter(
        (c) =>
          c.amount === r.amount ||
          (c.allowPartial &&
            Math.sign(c.amount) === Math.sign(r.amount) &&
            !!r.amount &&
            Math.abs(cents(c.amount)) > Math.abs(cents(r.amount)))
      )
      .map((c) => ({
        id: c.id,
        rank:
          4 * Number(c.amount === r.amount) +
          Number(normalize(c.party) === normalize(r.counterparty)) +
          2 * Number(normalize(c.number).length >= 3 && ref.includes(normalize(c.number))),
      }))
      .sort((a, b) => b.rank - a.rank)
      .map((m) => m.id);
    return {
      id: r.id,
      amount: r.amount,
      date: bookingDay(r.transactionDate),
      purpose: r.purpose ?? '',
      party: r.counterparty,
      matches,
    };
  });
  return {
    docs,
    history,
    invoices,
    customers,
    profiles,
    contracts,
    periods,
    bank,
    today: today(),
    versions: Object.fromEntries(contracts.map((p) => [p.id, hash(JSON.stringify(p))])),
  };
}
/**
 * Keep the later of the document and ingestion years as the retention baseline.
 * @param id - Local record identifier.
 * @param digest - Expected SHA-256 digest.
 * @param issue - Invoice date in ISO format.
 * @returns Stable metadata shared by incoming and outgoing records.
 */
export function archiveBase(
  id: string,
  digest: string,
  issue: string
): Pick<Doc, 'id' | 'digest' | 'created' | 'keep' | 'paid' | 'reversed'> {
  const created = today();
  const year = Math.max(Number(issue.slice(0, 4)) || 0, Number(created.slice(0, 4)));
  return { id, digest, created, keep: String(year + 8) + '-12-31', paid: '', reversed: '' };
}
