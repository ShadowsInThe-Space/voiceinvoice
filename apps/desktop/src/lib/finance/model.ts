import { z } from 'zod';
import { priceInvoice } from '@voiceinvoice/financial-engine';

/**
 * Safe validation feedback for the local operator.
 */
export class FinanceError extends Error {}
/**
 * Abort the current operation with a user-facing validation message.
 * @param value - Input value.
 * @param message - Explanation safe for the operator.
 */
export function requireThat(value: unknown, message: string): asserts value {
  if (!value) throw new FinanceError(message);
}
const id = z.string().trim().min(1).max(128);
const text = z.string().trim().max(250);
const amount = z.number().finite().min(0).max(99999999.99).multipleOf(0.01);
const count = z.number().positive().max(99999).multipleOf(0.0001);
const days = z.int().min(0).max(365);
const rate = z.union([z.literal(19), z.literal(7), z.literal(0)]);
export const day = z.iso.date();
export const dateOf = (d: Date): string => d.toISOString().slice(0, 10);
/**
 * Use the business date in Germany, independent of the host time zone.
 * @returns The Berlin calendar day in ISO format.
 */
export function today(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(new Date());
}
/**
 * Add calendar days without daylight saving time transitions.
 * @param value - Input value.
 * @param n - Signed number of calendar days.
 * @returns The resulting ISO calendar date.
 */
export function plusDays(value: string, n: number): string {
  return dateOf(new Date(Date.parse(value) + n * 86400000));
}
export const cents = (v: number): number => Math.round(v * 100);
export const eur = (v: number): string =>
  new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(v);
export const draftStatus = (status: string): boolean => ['DRAFT', 'ENTWURF'].includes(status);
export const openStatus = (status: string): boolean =>
  ['SENT', 'PENDING', 'OVERDUE'].includes(status);
const taxGroup = z.strictObject({ rate, net: amount, tax: amount, gross: amount });
export type TaxGroup = z.infer<typeof taxGroup>;
export type Rate = TaxGroup['rate'];
export const fields = z.strictObject({
  breakdown: z.array(taxGroup).min(2).max(3).optional(),
  party: text,
  number: text,
  issue: text,
  due: text,
  iban: text,
  description: text,
  net: amount,
  tax: amount,
  gross: amount,
  rate,
  account: z.string().regex(/^[1-9]\d{3}$/),
});
export type Fields = z.infer<typeof fields>;
export const profile = z
  .strictObject({
    customerId: id,
    service: text.min(1).max(230),
    price: amount.positive(),
    quantity: count,
    discount: z.number().min(0).max(99.99).multipleOf(0.01),
    terms: days,
    rate,
    phrase: text,
    offer: text,
    approved: z.literal(true),
  })
  .refine((v) => v.service.length + v.phrase.length <= 247);
export const agreement = z
  .strictObject({
    id: z.uuid().optional(),
    customerId: id,
    service: text.min(1).max(230),
    price: amount.positive(),
    quantity: count,
    rate,
    terms: days,
    cycle: z.union([z.literal(1), z.literal(3), z.literal(12)]),
    start: day,
    end: z.union([day, z.literal('')]),
    notice: days,
    usage: z.boolean(),
    priceFrom: z.union([day, z.literal('')]),
    newPrice: amount,
    active: z.boolean(),
  })
  .refine(
    (a) =>
      (!a.end || a.end >= a.start) && (!a.priceFrom || (a.priceFrom >= a.start && a.newPrice > 0))
  );
export type Preference = z.infer<typeof profile>;
export type Contract = z.infer<typeof agreement> & { id: string };
export const item = z.strictObject({
  description: text.min(1),
  quantity: count,
  unitPrice: z.number().finite().min(-99999999).max(99999999).multipleOf(0.01),
});
export const proposal = z.strictObject({
  customerId: id,
  terms: days,
  rate,
  items: z.array(item).min(1).max(100),
});
export type Proposal = z.infer<typeof proposal>;
export const taxConfig = z.object({
  advisor: z.string().regex(/^\d{4,7}$/),
  client: z.string().regex(/^\d{1,5}$/),
  debtor: z.string().regex(/^[1-6]\d{4}$/),
  creditor: z.string().regex(/^[7-9]\d{4}$/),
  month: z.string().regex(/^(?:19|20)\d\d-(?:0[1-9]|1[012])$/),
});
export type TaxConfig = z.infer<typeof taxConfig>;
export const command = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('import'),
    file: z.string().max(11200000),
    format: z.enum(['xml', 'pdf', 'jpg', 'png']),
    pages: z.array(z.string().max(2400000)).max(5).optional(),
    vision: z.boolean(),
  }),
  z.strictObject({
    type: z.literal('archiveExport'),
    id,
    format: z.enum(['xml', 'pdf']),
    file: z.string().max(11200000),
  }),
  z.strictObject({ type: z.literal('approve'), id, fields, acceptWarnings: z.boolean() }),
  z.strictObject({
    type: z.literal('issue'),
    id,
    version: id,
    terms: days,
    rates: z.array(rate).min(1).max(500).optional(),
  }),
  z.strictObject({
    type: z.literal('credit'),
    id,
    request: z.uuid(),
    reason: text.min(3),
    net: amount.positive(),
    rate,
  }),
  z.strictObject({
    type: z.literal('advance'),
    id,
    version: id,
    terms: days,
    net: amount.positive(),
  }),
  z.strictObject({ type: z.literal('correct'), id }),
  z.strictObject({ type: z.literal('reverse'), id, reason: text.min(3) }),
  z.strictObject({ type: z.literal('reject'), id, reason: text.min(3) }),
  z.strictObject({ type: z.literal('match'), id, transaction: id }),
  z.strictObject({ type: z.literal('bank'), csv: z.string().min(1).max(1000000) }),
  z.strictObject({ type: z.literal('saveProfile'), profile }),
  z.strictObject({ type: z.literal('forget'), customerId: id }),
  z.strictObject({ type: z.literal('contract'), agreement }),
  z.strictObject({ type: z.literal('bill'), id, period: day, quantity: count, version: id }),
  z.strictObject({ type: z.literal('draft'), proposal, request: z.uuid() }),
  z.strictObject({ type: z.literal('ask'), question: text.min(1), model: z.boolean() }),

  z.strictObject({ type: z.literal('agents') }),
  z.strictObject({ type: z.literal('monitor') }),
  z.strictObject({ type: z.literal('review'), id }),
  z.strictObject({ type: z.literal('verify') }),
  z.strictObject({ type: z.literal('datev'), settings: taxConfig }),
]);
export type Command = z.infer<typeof command>;
export type Doc = {
  id: string;
  buyer?: string;
  kind?: 'credit' | 'advance' | 'final';
  relatedId?: string;
  credited?: number;
  payments?: { transaction: string; date: string; amount: number }[];
  lineRates?: Rate[];
  replacement?: string;
  direction: 'in' | 'out';
  format: 'xml' | 'pdf' | 'jpg' | 'png' | 'json';
  digest: string;
  fields: Fields;
  items: string[];
  notes: string[];
  state: 'pending' | 'approved' | 'reversed' | 'rejected';
  paid: string;
  keep: string;
  created: string;
  reversed: string;
  exports?: { format: 'xml' | 'pdf'; digest: string }[];
};
export type Entry = { time: string; action: string; doc: Doc; reason: string };
export type InvoiceRow = {
  outstanding?: number;
  id: string;
  number: string;
  customerId: string;
  party: string;
  date: string;
  due: string;
  status: string;
  total: number;
  taxAmount: number;
  taxRate: number;
  subtotal: number;
  terms: number;
  lineRates?: Rate[];
  version: string;
  items: { description: string; quantity: number; unitPrice: number; total: number }[];
};
export type BankRow = {
  id: string;
  party: string;
  date: string;
  purpose: string;
  amount: number;
  matches: string[];
};
export type State = {
  docs: Doc[];
  history: { id: string; time: string; action: string; reason: string }[];
  invoices: InvoiceRow[];
  customers: { id: string; name: string }[];
  profiles: Preference[];
  contracts: Contract[];
  periods: string[];
  versions: Record<string, string>;
  bank: BankRow[];
  today: string;
};
export type Answer = { message: string; proposal?: Proposal; request?: string };
export type Advice = { name: string; lines: string[] };
/**
 * Use the shared financial engine and reject non-positive invoice totals.
 * @param p - Invoice proposal.
 * @returns Canonical line amounts and tax totals.
 */
export function priced(p: Proposal): ReturnType<typeof priceInvoice<Proposal['items'][number]>> {
  const result = priceInvoice(p.items, p.rate);
  requireThat(result.total > 0, 'Rechnungsbetrag muss positiv sein.');
  return result;
}
/**
 * Compare identifiers independently of punctuation and letter case.
 * @param value - Input value.
 * @returns Lowercase letters and digits for matching.
 */
export function normalize(value: string): string {
  return value.toLocaleLowerCase('de-DE').replace(/[^\p{L}\d]/gu, '');
}
/**
 * Suggest a SKR03 account for manual review.
 * @param description - Service or expense description.
 * @returns A suggested four-digit expense account.
 */
export function category(description: string): string {
  if (/software|lizenz|hosting/i.test(description)) return '4964';
  if (/telefon|internet/i.test(description)) return '4920';
  if (/büro|papier|drucker/i.test(description)) return '4930';
  return '4900';
}
function validIban(value: string): boolean {
  if (
    !/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(value) ||
    (value.startsWith('DE') && value.length !== 22)
  )
    return false;
  let remainder = 0;
  for (const char of value.slice(4) + value.slice(0, 4))
    remainder = (remainder * (/\d/.test(char) ? 10 : 100) + parseInt(char, 36)) % 97;
  return remainder === 1;
}
/**
 * Separate blocking errors from warnings requiring operator confirmation.
 * @param f - Values under review.
 * @param docs - Current document snapshots.
 * @param id - Local record identifier.
 * @returns Blocking issues and warnings for manual review.
 */
export function inspect(f: Fields, docs: Doc[], id = ''): { errors: string[]; warnings: string[] } {
  const errors: string[] = [],
    warnings: string[] = [];
  if (!normalize(f.party) || !normalize(f.number) || !f.description.trim())
    errors.push('Lieferant, Belegnummer und Leistung sind Pflicht.');
  if (!day.safeParse(f.issue).success || !day.safeParse(f.due).success || f.due < f.issue)
    errors.push('Belegdatum und Fälligkeit prüfen.');
  if (!f.gross || cents(f.net) + cents(f.tax) !== cents(f.gross) || !consistentTax(f))
    errors.push('Netto, Steuer und Brutto stimmen nicht überein.');
  if (f.iban && !validIban(f.iban.replace(/\s/g, '').toUpperCase()))
    errors.push('Die IBAN ist ungültig.');
  const same = docs.filter(
    (d) =>
      d.id !== id &&
      d.direction === 'in' &&
      d.kind !== 'credit' &&
      d.state === 'approved' &&
      normalize(d.fields.party) === normalize(f.party)
  );
  if (same.some((d) => normalize(d.fields.number) === normalize(f.number)))
    errors.push('Doppelte Rechnungsnummer dieses Lieferanten.');
  if (same.some((d) => d.fields.issue === f.issue && d.fields.gross === f.gross))
    warnings.push('Gleicher Lieferant, Betrag und Tag. Doppelbeleg prüfen.');
  const last = same.find((d) => d.fields.iban);
  if (f.iban && last && normalize(last.fields.iban) !== normalize(f.iban))
    warnings.push('Bankverbindung geändert. Unabhängig beim Lieferanten prüfen.');
  if (!f.iban) warnings.push('Keine Bankverbindung angegeben.');
  if (!f.rate || f.breakdown?.some((g) => !g.rate))
    warnings.push('Grund für 0 % Umsatzsteuer prüfen.');
  return { errors, warnings };
}

/**
 * Verify tax on every basis and reconcile all group totals with the invoice header.
 * @param f - Confirmed fields or structured import.
 * @returns Whether all rates, bases and header amounts agree.
 */
export function consistentTax(f: Fields): boolean {
  const groups = f.breakdown ?? [f];
  return (
    (!f.breakdown || groups.length >= 2) &&
    groups[0]?.rate === f.rate &&
    groups.length === new Set(groups.map((g) => g.rate)).size &&
    groups.every(
      (g) =>
        g.net > 0 &&
        Math.round((cents(g.net) * g.rate) / 100) === cents(g.tax) &&
        cents(g.net) + cents(g.tax) === cents(g.gross)
    ) &&
    (['net', 'tax', 'gross'] as const).every(
      (k) => groups.reduce((n, g) => n + cents(g[k]), 0) === cents(f[k])
    )
  );
}
/**
 * Calculate the unpaid balance without changing the historical gross amount.
 * @param doc - Current ledger record.
 * @returns Remaining amount in EUR, including any credit offsets.
 */
export function outstanding(doc: Doc): number {
  if (doc.paid || doc.state !== 'approved') return 0;
  const settled = (doc.payments ?? []).reduce(
    (n, p) => n + cents(p.amount),
    cents(doc.credited ?? 0)
  );
  return (cents(doc.fields.gross) - settled) / 100;
}
/**
 * Group rounded line values by VAT rate before computing tax on each subtotal.
 * @param items - Checked invoice lines.
 * @param rates - One explicitly confirmed rate per line.
 * @returns Amounts for booking and preview.
 */
export function vatGroups(
  items: Pick<InvoiceRow['items'][number], 'total'>[],
  rates: Rate[]
): TaxGroup[] {
  requireThat(rates.length === items.length, 'Steuersatz je Position prüfen.');
  const groups = new Map<Rate, number>();
  rates.forEach((rate, i) => groups.set(rate, (groups.get(rate) ?? 0) + cents(items[i].total)));
  return [...groups].map(([rate, net]) => {
    requireThat(net > 0, 'Nettobetrag je Steuersatz muss positiv sein.');
    const tax = Math.round((net * rate) / 100);
    return { rate, net: net / 100, tax: tax / 100, gross: (net + tax) / 100 };
  });
}
/**
 * Choose the default domestic SKR03 sales account for one VAT group.
 * @param rate - Output VAT percentage.
 * @returns Suggested account number.
 */
export function revenueAccount(rate: Rate): string {
  return rate === 19 ? '8400' : rate === 7 ? '8300' : '8200';
}

/**
 * Calculate the reversible amount and remaining VAT for a commercial credit note.
 * @param d - Original document.
 * @param docs - Current ledger.
 * @param rate - A single statutory tax group of the original.
 * @param net - Requested credit in EUR.
 * @returns Tax, gross and balance in cents and whether a refund must be reconciled.
 */
export function creditAmount(
  d: Doc,
  docs: Doc[],
  rate: Rate,
  net: number
): { gross: number; tax: number; remaining: number; refund: boolean } {
  requireThat(net > 0, 'Positiven Nettobetrag angeben.');
  const base = (d.fields.breakdown ?? [d.fields]).find((b) => b.rate === rate);
  requireThat(base, 'Steuersatz nicht in der Rechnung enthalten.');
  const prior = docs.filter(
    (r) => r.kind === 'credit' && r.relatedId === d.id && r.fields.rate === rate
  );
  const available = cents(base.net) - prior.reduce((n, r) => n + cents(r.fields.net), 0);
  requireThat(cents(net) <= available, 'Gutschrift übersteigt den ursprünglichen Nettobetrag.');
  // Derive VAT from the remaining tax basis so multiple credits never lose a rounding cent.
  const tax =
    cents(base.tax) -
    prior.reduce((n, r) => n + cents(r.fields.tax), 0) -
    Math.round(((available - cents(net)) * rate) / 100);
  const gross = tax + cents(net);
  const remaining = cents(outstanding(d));
  requireThat(!remaining || gross <= remaining, 'Gutschrift übersteigt offenen Betrag.');
  const refund = remaining === 0;

  return { tax, gross, remaining, refund };
}
