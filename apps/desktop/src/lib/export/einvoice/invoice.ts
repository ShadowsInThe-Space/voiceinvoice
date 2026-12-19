import { z } from 'zod';
import { priceInvoice } from '@voiceinvoice/financial-engine';
import { vatGroups, cents, type TaxGroup } from '../../finance/model';
import { hasConsistentAmounts } from '../../pipeline/invoice-amounts';

const text = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\p{Cc}\p{Cs}\p{Cf}\uFFFE\uFFFF]+$/u);
const party = z.object({
  name: text,
  street: text,
  zip: z.string().regex(/^\d{5}$/),
  city: text,
  email: text.pipe(z.email()),
});
const iban = z
  .string()
  .transform((s) => s.replace(/\s/g, '').toUpperCase())
  .refine((s) => /^DE\d{20}$/.test(s) && BigInt(s.slice(4) + '1314' + s.slice(2, 4)) % 97n === 1n);
const vat = z
  .string()
  .regex(/^DE\d{9}$/)
  .refine((s) => {
    let product = 10;
    for (const digit of s.slice(2, 10)) product = (((Number(digit) + product) % 10 || 10) * 2) % 11;
    return (11 - product) % 10 === Number(s[10]);
  });
const item = z.object({
  description: text,
  quantity: z.number().positive().max(99999).multipleOf(0.0001),
  unitPrice: z.number().min(-99999999).max(99999999).multipleOf(0.01),
  total: z.number(),
  unit: z.enum(['C62', 'HUR', 'DAY', 'KGM', 'MTR', 'LTR']),
});
const schema = z.object({
  number: text.max(50),
  issue: z.iso.date(),
  delivery: z.iso.date(),
  due: z.iso.date(),
  currency: z.literal('EUR'),
  reference: text,
  seller: party.extend({ vat, contact: text, phone: text.regex(/^[+\d][\d ()/-]{4,40}$/), iban }),
  buyer: party,
  items: z.array(item).min(1).max(200),
  subtotal: z.number(),
  taxAmount: z.number(),
  total: z.number().positive(),
  taxRate: z.union([z.literal(7), z.literal(19), z.literal(-1)]),
  lineRates: z
    .array(z.union([z.literal(7), z.literal(19)]))
    .min(1)
    .max(200)
    .optional(),
});
export type ElectronicInvoice = z.infer<typeof schema> & { breakdown?: TaxGroup[] };

const hints: Record<string, string> = {
  'seller.vat': 'USt-IdNr. mit Prüfziffer',
  'seller.iban': 'Deutsche IBAN mit Prüfziffer',
  taxRate: 'Steuersatz von 7 oder 19 % je Position',
  lineRates: 'Steuersätze der Positionen',
  items: 'Positionen, Mengen und Centpreise',
  total: 'Positiver Rechnungsbetrag',
  delivery: 'Leistungsdatum',
  due: 'Fälligkeitsdatum',
  issue: 'Rechnungsdatum',
  currency: 'Währung EUR',
  number: 'Rechnungsnummer',
  reference: 'Käuferreferenz',
};

/**
 * Accept only explicitly completed, consistent domestic invoices for standard-rated services.
 * @param data - Invoice amounts and user-confirmed billing details.
 * @returns Whitelisted data shared by both renderers.
 */
export function prepareInvoice(data: unknown): ElectronicInvoice {
  const result = schema.safeParse(data);
  if (!result.success) {
    const paths = result.error.issues.map((i) => i.path.join('.'));
    const fields = paths.map(
      (path) =>
        hints[path] ??
        hints[path.split('.')[0]] ??
        (path.startsWith('seller') ? 'Ausstellerangaben' : 'Empfängerangaben')
    );
    throw new Error('Bitte prüfen Sie ' + [...new Set(fields)].join(', ') + '.');
  }
  const invoice = result.data;
  if (invoice.due < invoice.issue) throw new Error('Fälligkeit liegt vor dem Rechnungsdatum.');
  if (invoice.taxRate === -1) {
    const rates = invoice.lineRates;
    if (!rates || new Set(rates).size !== 2) throw new Error('Zwei Steuersätze erwartet.');
    const { items, subtotal } = priceInvoice(invoice.items, 0);
    const breakdown = vatGroups(items, rates);
    const tax = breakdown.reduce((sum, g) => sum + cents(g.tax), 0);
    if (
      !items.every((item, i) => item.total === invoice.items[i].total) ||
      subtotal !== invoice.subtotal ||
      invoice.taxAmount !== tax / 100 ||
      invoice.total !== (cents(subtotal) + tax) / 100
    )
      throw new Error('Steuergruppen stimmen nicht mit den gespeicherten Beträgen überein.');
    return { ...invoice, breakdown };
  }
  if (
    invoice.lineRates &&
    (invoice.lineRates.length !== invoice.items.length ||
      invoice.lineRates.some((r) => r !== invoice.taxRate))
  )
    throw new Error('Steuersätze der Positionen prüfen.');
  if (!hasConsistentAmounts(invoice))
    throw new Error('Positionen und gespeicherte Beträge stimmen nicht überein.');
  return invoice;
}

export const units = {
  C62: 'Stück',
  HUR: 'Stunden',
  DAY: 'Tage',
  KGM: 'Kilogramm',
  MTR: 'Meter',
  LTR: 'Liter',
};

/**
 * Express discounts as negative quantities.
 * @param line - Signed adjustment or normal row.
 * @returns Signed quantity and nonnegative net price as required by EN 16931.
 */
export function price(line: ElectronicInvoice['items'][number]): {
  quantity: number;
  unitPrice: string;
} {
  return {
    quantity: line.unitPrice < 0 ? -line.quantity : line.quantity,
    unitPrice: Math.abs(line.unitPrice).toFixed(2),
  };
}
