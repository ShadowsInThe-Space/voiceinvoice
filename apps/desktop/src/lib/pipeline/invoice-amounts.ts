import { priceInvoice } from '@voiceinvoice/financial-engine';
/** Human-readable provisional number shared by the voice and manual forms. */
export function provisionalInvoiceNumber(): string {
  const suffix = crypto.randomUUID().slice(0, 8).toUpperCase();
  return `RE-${new Date().getFullYear()}-${suffix}`;
}

/**
 * Check item and invoice amounts before persisting a confirmed preview.
 * @param invoice - Confirmed preview or existing record.
 * @param invoice.items - Net rows.
 * @param invoice.subtotal - Net sum.
 * @param invoice.taxRate - VAT percentage.
 * @param invoice.taxAmount - VAT sum.
 * @param invoice.total - Gross sum.
 * @returns Whether every value equals the canonical cent amount.
 */
export function hasConsistentAmounts(invoice: {
  items: { quantity: number; unitPrice: number; total: number }[];
  subtotal: number;
  taxRate: number;
  taxAmount: number;
  total: number;
}): boolean {
  try {
    const priced = priceInvoice(invoice.items, invoice.taxRate);
    return (
      priced.items.every((item, i) => item.total === invoice.items[i].total) &&
      priced.subtotal === invoice.subtotal &&
      priced.taxAmount === invoice.taxAmount &&
      priced.total === invoice.total
    );
  } catch {
    return false;
  }
}

/**
 * Keep forms editable when a partially typed amount exceeds the invoice range.
 * @param items - Rows from the editor.
 * @param taxRate - Current VAT percentage.
 * @returns Calculated preview or null for unsupported amounts.
 */
export function previewAmounts(
  items: { quantity: number; unitPrice: number }[],
  taxRate: number
): ReturnType<typeof priceInvoice> | null {
  try {
    return priceInvoice(items, taxRate);
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}
