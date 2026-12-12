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

interface Totals extends Record<string, unknown> {
  currency: 'EUR';
  taxRate: InvoiceInput['taxRate'];
  subtotal: string;
  taxAmount: string;
  total: string;
}

function totals(net: Decimal, rate: InvoiceInput['taxRate']): Totals {
  const tax = net.times(rate).div(100).toDecimalPlaces(2);
  return {
    currency: 'EUR',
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
  let net = new Amount(0);
  const items = invoice.items.map((item) => {
    const base = new Amount(item.quantity).times(item.unitPrice).toDecimalPlaces(2);
    const discount = base
      .times(item.discountPercent ?? '0')
      .div(100)
      .toDecimalPlaces(2);
    const total = base.minus(discount);
    net = net.plus(total);
    return { base: base.toFixed(2), discount: discount.toFixed(2), total: total.toFixed(2) };
  });
  // Bound values before conversion to the desktop's existing SQLite REAL columns.
  if (net.greaterThan('99999999999.99')) throw new RangeError('Invoice exceeds supported range');
  return { ...totals(net, invoice.taxRate), items };
}
