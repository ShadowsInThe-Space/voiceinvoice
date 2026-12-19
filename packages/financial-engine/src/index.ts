import { Decimal } from 'decimal.js';
import { z } from 'zod';

// Isolate precision and rounding from other consumers of decimal.js in the host process.
const Amount = Decimal.clone({ precision: 36, rounding: Decimal.ROUND_HALF_UP });
const cents = z.string().regex(/^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/);
const quantity = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,4})(?:\.\d{1,4})?$/)
  .refine((value) => Number(value) > 0);
const percent = z.string().regex(/^(?:100(?:\.0{1,2})?|(?:0|[1-9]\d?)(?:\.\d{1,2})?)$/);
const taxRate = z.enum(['0', '7', '19']);
const line = z.strictObject({
  description: z.string().trim().min(1).max(250),
  quantity,
  unitPrice: cents,
  discountPercent: percent.optional(),
});

/** Decimal strings avoid binary rounding before calculation. The desktop supports one VAT rate. */
export const invoiceInput = z.strictObject({
  currency: z.literal('EUR'),
  taxRate,
  items: z.array(line).min(1).max(100),
});

/** A single net amount and a German VAT percentage. */
export const vatInput = z.strictObject({ net: cents, taxRate });

/** Canonical inputs for the desktop draft adapter. */
export type InvoiceInput = z.infer<typeof invoiceInput>;

interface Totals<T = InvoiceInput['taxRate']> extends Record<string, unknown> {
  currency: 'EUR';
  taxRate: T;
  subtotal: string;
  taxAmount: string;
  total: string;
}

function totals<T extends string | number>(net: Decimal, rate: T): Totals<T> {
  const tax = net.times(rate).div(100).toDecimalPlaces(2);
  return {
    currency: 'EUR' as const,
    taxRate: rate,
    subtotal: net.toFixed(2),
    taxAmount: tax.toFixed(2),
    total: net.plus(tax).toFixed(2),
  };
}

/**
 * Compute VAT and gross amount from a validated net amount.
 * @param input - EUR net as a decimal string and explicit VAT rate.
 * @returns Net, VAT and gross in two-decimal notation.
 */
export function calculateVat(input: z.infer<typeof vatInput>): Totals {
  const { net, taxRate } = vatInput.parse(input);
  return totals(new Amount(net), taxRate);
}

/**
 * Round line bases and discounts to cents, then calculate VAT on their net sum.
 * @param input - German invoice with net unit prices and a single VAT rate.
 * @returns Line amounts in input order and invoice totals, without customer data.
 */
export function calculateInvoice(input: InvoiceInput): Totals & {
  items: { base: string; discount: string; total: string }[];
} {
  const invoice = invoiceInput.parse(input);
  return calculate(invoice.items, invoice.taxRate);
}

type Price = {
  quantity: string | number;
  unitPrice: string | number;
  discountPercent?: string | undefined;
};

function calculate<T extends number | string>(
  lines: readonly Price[],
  rate: T
): Totals<T> & { items: { base: string; discount: string; total: string }[] } {
  let net = new Amount(0);
  const items = lines.map((item) => {
    const base = new Amount(item.quantity).times(item.unitPrice).toDecimalPlaces(2);
    if (!base.isFinite() || base.abs().greaterThan('99999999999.99'))
      throw new RangeError('Line exceeds supported range');
    const discount = base
      .times(item.discountPercent ?? '0')
      .div(100)
      .toDecimalPlaces(2);
    const total = base.minus(discount);
    net = net.plus(total);
    return { base: base.toFixed(2), discount: discount.toFixed(2), total: total.toFixed(2) };
  });
  // Bound values before conversion to the desktop's existing SQLite REAL columns.
  if (!net.isFinite() || net.abs().greaterThan('99999999999.99'))
    throw new RangeError('Invoice exceeds supported range');
  return { ...totals(net, rate), items };
}

/**
 * Calculate stored EUR amounts using the same rounding as the decimal-string MCP contract.
 * @param lines - Numeric desktop or provider rows, including signed adjustments.
 * @param rate - Single percentage for the invoice.
 * @returns Cent-rounded rows and sums compatible with existing SQLite columns.
 */
export function priceInvoice<T extends { quantity: number; unitPrice: number }>(
  lines: readonly T[],
  rate: number
): { items: (T & { total: number })[]; subtotal: number; taxAmount: number; total: number } {
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new RangeError('Invalid VAT rate');
  // Do not honor extra properties (e.g. a provider-supplied discount or line total).
  const result = calculate(
    lines.map(({ quantity, unitPrice }) => ({ quantity, unitPrice })),
    rate
  );
  return {
    items: lines.map((item, index) => ({ ...item, total: Number(result.items[index].total) })),
    subtotal: Number(result.subtotal),
    taxAmount: Number(result.taxAmount),
    total: Number(result.total),
  };
}

/**
 * Price a single line without VAT.
 * @param quantity - Number of units.
 * @param unitPrice - Net price per unit.
 * @returns Net line amount in euros.
 */
export function lineAmount(quantity: number, unitPrice: number): number {
  return priceInvoice([{ quantity, unitPrice }], 0).subtotal;
}
export { businessReport, forecastInput, type BusinessReport } from './business.js';
