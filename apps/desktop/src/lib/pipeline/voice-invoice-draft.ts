import { z } from 'zod';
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

function normalizeCustomerName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\s*(gmbh|ag|ohg|kg|e\.k\.|ug|gbr|inc\.|ltd\.?|co\.?)\s*/gi, '')
    .trim();
}

function matchCustomer(name: string, customers: DraftCustomer[]): DraftCustomer | undefined {
  const search = normalizeCustomerName(name);
  let best: DraftCustomer | undefined;
  let bestScore = 0.5;
  for (const customer of customers) {
    const candidate = normalizeCustomerName(customer.name);
    if (candidate.includes(search) || search.includes(candidate)) {
      const score =
        Math.min(candidate.length, search.length) / Math.max(candidate.length, search.length);
      if (score > bestScore) {
        best = customer;
        bestScore = score;
      }
    }
  }
  return best;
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
  const match = matchCustomer(name, customers);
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
    number:
      extraction.invoiceNumber ||
      'RE-2025-' + String(Math.floor(Math.random() * 1000)).padStart(3, '0'),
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
