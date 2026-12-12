import { provisionalInvoiceNumber } from './invoice-amounts';
import { z } from 'zod';
import { matchCustomer } from '../database/match-customer';
import type { Customer, Invoice, InvoiceItem } from '../../generated/prisma';

// The extraction prompt permits nulls for missing fields. Only consume fields used in the preview.
const optionalNumber = z.number().finite().nullish();
const itemSchema = z
  .object({
    description: z.string().nullish(),
    quantity: optionalNumber,
    unitPrice: optionalNumber,
    category: z.string().nullish(),
  })
  .refine((item) => Boolean(item.description?.trim()) || item.unitPrice != null);

const extractionSchema = z.object({
  customerName: z.string().nullish(),
  invoiceNumber: z.string().nullish(),
  status: z.string().nullish(),
  taxRate: optionalNumber,
  confidence: z.number().min(0).max(1).nullish(),
  items: z.array(itemSchema).min(1),
});

/** Fields consumed from a model reply after validation. */
export type VoiceExtraction = z.infer<typeof extractionSchema>;
type DraftCustomer = Pick<Customer, 'id' | 'name'>;
type DraftItem = Pick<
  InvoiceItem,
  'id' | 'description' | 'quantity' | 'unitPrice' | 'total' | 'category'
>;

/** Unsaved invoice preview returned to the recording page. */
export interface VoiceInvoiceDraft extends Pick<
  Invoice,
  'id' | 'number' | 'customerId' | 'subtotal' | 'taxRate' | 'taxAmount' | 'total' | 'status'
> {
  customer: DraftCustomer;
  items: DraftItem[];
  createdAt: string;
  isExistingCustomer: boolean;
}

/**
 * Reads an invoice extraction, accepting JSON wrapped in Markdown code fences.
 * @param reply - Text returned by the extraction model.
 * @returns Fields used by the desktop preview.
 * @throws If the reply is invalid JSON or contains unusable invoice fields.
 */
export function parseVoiceExtraction(reply: string): VoiceExtraction {
  const json = reply
    .replace(/```json\n?/g, '')
    .replace(/```\n?/g, '')
    .trim();
  return extractionSchema.parse(JSON.parse(json));
}

/**
 * Matches a local customer and calculates the line amounts and totals for the preview.
 * @param extraction - Validated invoice fields or the transcript-only fallback.
 * @param customers - Active customers available for local matching.
 * @returns An editable draft with the desktop API's provisional identifiers.
 */
export function buildVoiceInvoiceDraft(
  extraction: VoiceExtraction,
  customers: DraftCustomer[]
): VoiceInvoiceDraft {
  const name = extraction.customerName?.trim() || 'Unbekannter Kunde';
  const match = matchCustomer(name, customers, 0.5);
  const customer = match ?? { id: 'c-new', name };
  const items = extraction.items.map((item, index) => {
    const quantity = item.quantity || 1;
    const unitPrice = item.unitPrice ?? 0;
    return {
      id: `item-${index + 1}`,
      description: item.description || 'Leistung',
      quantity,
      unitPrice,
      total: quantity * unitPrice,
      category: item.category || null,
    };
  });

  const subtotal = items.reduce((sum, item) => sum + item.total, 0);
  const taxRate = extraction.taxRate ?? 19;
  const taxAmount = subtotal * (taxRate / 100);
  return {
    id: 'inv-' + Date.now(),
    number: extraction.invoiceNumber || provisionalInvoiceNumber(),
    customerId: customer.id,
    customer,
    items,
    subtotal,
    taxRate,
    taxAmount,
    total: subtotal + taxAmount,
    status: extraction.status || 'DRAFT',
    createdAt: new Date().toISOString(),
    isExistingCustomer: Boolean(match),
  };
}
