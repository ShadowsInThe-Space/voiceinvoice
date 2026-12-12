import { z } from 'zod';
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
  taxRate: z.union([z.literal(7), z.literal(19)]),
});
export type ElectronicInvoice = z.infer<typeof schema>;

const hints: Record<string, string> = {
  'seller.vat': 'USt-IdNr. mit Prüfziffer',
  'seller.iban': 'Deutsche IBAN mit Prüfziffer',
  taxRate: 'Einheitlicher Steuersatz von 7 oder 19 %',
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
