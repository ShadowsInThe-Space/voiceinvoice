/** Human-readable provisional number shared by the voice and manual forms. */
export function provisionalInvoiceNumber(): string {
  const suffix = crypto.randomUUID().slice(0, 8).toUpperCase();
  return `RE-${new Date().getFullYear()}-${suffix}`;
}

/**
 * Compare monetary amounts at the precision shown in a euro invoice.
 * @param actual
 * @param expected
 */
function sameCents(actual: number, expected: number): boolean {
  const cents = Math.round(expected * 100);
  return Number.isSafeInteger(cents) && Math.round(actual * 100) === cents;
}

/**
 * Check item and invoice amounts before persisting a confirmed preview.
 * @param invoice
 * @param invoice.items
 * @param invoice.subtotal
 * @param invoice.taxRate
 * @param invoice.taxAmount
 * @param invoice.total
 */
export function hasConsistentAmounts(invoice: {
  items: { quantity: number; unitPrice: number; total: number }[];
  subtotal: number;
  taxRate: number;
  taxAmount: number;
  total: number;
}): boolean {
  let subtotal = 0;
  for (const item of invoice.items) {
    if (!sameCents(item.total, item.quantity * item.unitPrice)) return false;
    subtotal += item.total;
  }
  return (
    sameCents(invoice.subtotal, subtotal) &&
    sameCents(invoice.taxAmount, invoice.subtotal * (invoice.taxRate / 100)) &&
    sameCents(invoice.total, invoice.subtotal + invoice.taxAmount)
  );
}
