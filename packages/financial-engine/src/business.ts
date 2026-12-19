import { Decimal } from 'decimal.js';
import { z } from 'zod';

const cents = z.number().finite().multipleOf(0.01);
const date = z.iso.date();
const entry = z.object({
  id: z.string().min(1),
  direction: z.enum(['in', 'out']),
  state: z.enum(['approved', 'pending', 'rejected', 'reversed']),
  kind: z.enum(['credit', 'advance', 'final']).optional(),
  reversed: z.string(),
  paid: z.string(),
  credited: cents.nonnegative().optional(),
  payments: z.array(z.object({ amount: cents.positive() })).optional(),
  fields: z.object({
    issue: z.string(),
    due: z.string(),
    gross: cents,
    net: cents,
    tax: cents,
    account: z.string(),
  }),
});
const invoice = z.object({ id: z.string(), status: z.string(), total: cents, due: z.string() });
const agreement = z.object({ end: z.string(), notice: z.int().nonnegative(), active: z.boolean() });
const data = z.object({
  today: date,
  docs: z.array(entry),
  invoices: z.array(invoice),
  contracts: z.array(agreement),
});
const planned = z.strictObject({
  net: cents.nonnegative().max(99999999.99),
  rate: z.union([z.literal(0), z.literal(7), z.literal(19)]),
});
export const forecastInput = z.strictObject({
  expected: z.strictObject({ sales: planned, costs: planned }).optional(),
  period: z.enum(['month', 'quarter', 'year']).default('month'),
  reservePercent: z.number().min(0).max(100).multipleOf(0.01).default(0),
});
type Doc = z.output<typeof entry>;
const money = (n: number): string => new Decimal(n).div(100).toFixed(2);
function minor(amount: number): number {
  const result = new Decimal(amount).times(100).toNumber();
  if (!Number.isSafeInteger(result)) throw new RangeError('INVALID_AMOUNT');
  return result;
}
function balance(d: Doc): number {
  if (d.paid) return 0;
  const settled = (d.payments ?? []).reduce(
    (total, p) => total + minor(p.amount),
    minor(d.credited ?? 0)
  );
  return Math.max(0, minor(d.fields.gross) - settled);
}

function openItems({ docs, invoices, today, contracts }: z.output<typeof data>) {
  let incoming = 0,
    outgoing = 0,
    overdue = 0,
    overdueTotal = 0,
    openCount = 0,
    dueCount = 0;
  function add(receivable: boolean, value: number, due: string): void {
    if (!value) return;
    if (receivable) {
      incoming += value;
      openCount++;
      if (due && due < today) {
        overdue++;
        overdueTotal += value;
      }
    } else {
      outgoing += value;
      dueCount++;
    }
  }
  const byId = new Map(docs.map((d) => [d.id, d]));
  for (const row of invoices) {
    if (!['SENT', 'PENDING', 'OVERDUE'].includes(row.status)) continue;
    const d = byId.get(row.id);
    add(true, d ? balance(d) : minor(row.total), row.due);
  }
  for (const d of docs) {
    if (d.state !== 'approved') continue;
    if (d.kind === 'credit') add(d.direction === 'in', balance(d), d.fields.due);
    else if (d.direction === 'in') add(false, balance(d), d.fields.due);
  }
  const notices = contracts.filter((c) => {
    if (!c.active || !c.end || c.end < today) return false;
    const days = (Date.parse(date.parse(c.end)) - Date.parse(today)) / 86400000 - c.notice;
    return days >= 0 && days <= 30;
  }).length;
  return {
    openCount,
    receivables: money(incoming),
    overdue,
    overdueTotal: money(overdueTotal),
    dueCount,
    payables: money(outgoing),
    notices,
    drafts: invoices.filter((i) => ['DRAFT', 'ENTWURF'].includes(i.status)).length,
    pending: docs.filter((d) => d.state === 'pending').length,
  };
}

/**
 * Compute a dated EUR snapshot. Bookings use the issue date and a separate reversal date.
 * @param input - Active invoices, latest verified journal versions and contract dates.
 * @param options - Planning period and the operator's assumed profit reserve percentage.
 * @returns Aggregates without customer references, line descriptions or bank data.
 */
export function businessReport(input: unknown, options: z.input<typeof forecastInput> = {}) {
  const source = data.parse(input);
  const { period, reservePercent, expected } = forecastInput.parse(options);
  const { today } = source;
  const month = Number(today.slice(5, 7));
  const first =
    period === 'year' ? 1 : period === 'quarter' ? 1 + 3 * Math.floor((month - 1) / 3) : month;
  const from = today.slice(0, 5) + String(first).padStart(2, '0') + '-01';
  const inPeriod = (value: string): number => Number(value >= from && value <= today);
  let sales = 0,
    costs = 0,
    outputVat = 0,
    inputVat = 0;
  const buckets = new Map<string, number>();
  for (const d of source.docs) {
    if (d.state !== 'approved' && d.state !== 'reversed') continue;
    const f = d.fields;
    const movement =
      inPeriod(date.parse(f.issue)) -
      (d.state === 'reversed' ? inPeriod(date.parse(d.reversed)) : 0);
    if (!movement) continue;
    const factor = d.kind === 'credit' ? -movement : movement;
    const net = factor * minor(f.net),
      vat = factor * minor(f.tax);
    if (net + vat !== factor * minor(f.gross)) throw new RangeError('INCONSISTENT_BOOKING');
    if (d.direction === 'out') {
      sales += net;
      outputVat += vat;
    } else {
      costs += net;
      inputVat += vat;
      const key = /^\d{4}$/.test(f.account) ? f.account : 'other';
      buckets.set(key, (buckets.get(key) ?? 0) + net);
    }
  }
  const profit = sales - costs;
  const share = (amount: number, percent: number): number =>
    new Decimal(Math.max(0, amount))
      .times(percent)
      .div(100)
      .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
      .toNumber();
  const profitReserve = share(profit, reservePercent);
  const vat = outputVat - inputVat;
  const futureSales = minor(expected?.sales.net ?? 0),
    futureCosts = minor(expected?.costs.net ?? 0);
  const projectedProfit = profit + futureSales - futureCosts;
  const projectedVat =
    vat +
    share(futureSales, expected?.sales.rate ?? 0) -
    share(futureCosts, expected?.costs.rate ?? 0);
  const expenses = Array.from(buckets.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([account, value]) => ({ account, net: money(value) }));
  const tax = {
    period,
    from,
    through: today,
    sales: money(sales),
    costs: money(costs),
    profit: money(profit),
    outputVat: money(outputVat),
    inputVat: money(inputVat),
    vat: money(vat),
    reservePercent,
    profitReserve: money(profitReserve),
    reserve: money(profitReserve + Math.max(0, vat)),
    expenses,
    projection: expected
      ? {
          expected,
          profit: money(projectedProfit),
          vat: money(projectedVat),
          reserve: money(Math.max(0, projectedVat) + share(projectedProfit, reservePercent)),
        }
      : null,
  };
  return { today, currency: 'EUR' as const, ...openItems(source), tax };
}
export type BusinessReport = ReturnType<typeof businessReport>;
