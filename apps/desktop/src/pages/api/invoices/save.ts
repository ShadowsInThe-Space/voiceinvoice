import type { NextApiRequest, NextApiResponse } from 'next';
import { z } from 'zod';
import { hasConsistentAmounts } from '@/lib/pipeline/invoice-amounts';
import { matchCustomer } from '@/lib/database/match-customer';
import { prisma } from '@/lib/server/prisma';

const amount = z.number().finite();
const saveRequest = z.object({
  transcription: z.string().nullish(),
  invoice: z.object({
    number: z.string().min(1),
    customer: z.object({ name: z.string() }),
    items: z
      .array(
        z.object({ description: z.string(), quantity: amount, unitPrice: amount, total: amount })
      )
      .min(1),
    subtotal: amount,
    taxRate: amount,
    taxAmount: amount,
    total: amount,
    status: z.string().min(1),
  }),
});

interface SaveInvoiceResponse {
  success: boolean;
  invoiceId?: string;
  error?: string;
}

/**
 * Persists the confirmed preview, its customer and all items in one SQLite transaction.
 * @param req - Confirmed invoice and optional transcription.
 * @param res - Receives the committed invoice ID or a non-sensitive error.
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<SaveInvoiceResponse>
): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Method not allowed' });
    return;
  }
  const parsed = saveRequest.safeParse(req.body);
  if (!parsed.success || !hasConsistentAmounts(parsed.data.invoice)) {
    res.status(400).json({ success: false, error: 'Invalid invoice data' });
    return;
  }
  const { invoice, transcription } = parsed.data;
  try {
    const saved = await prisma.$transaction(async (tx) => {
      const name = invoice.customer.name.trim() || 'Unbekannter Kunde';
      let customer = await tx.customer.findFirst({
        where: { name, deletedAt: null },
        select: { id: true },
      });
      if (!customer) {
        const candidates = await tx.customer.findMany({
          where: { deletedAt: null },
          select: { id: true, name: true },
        });
        customer =
          matchCustomer(name, candidates, 0.6) ??
          (await tx.customer.create({ data: { name }, select: { id: true } }));
      }
      return tx.invoice.create({
        data: {
          number: invoice.number,
          customerId: customer.id,
          subtotal: invoice.subtotal,
          taxRate: invoice.taxRate,
          taxAmount: invoice.taxAmount,
          total: invoice.total,
          currency: 'EUR',
          status: invoice.status,
          issuedAt: new Date(),
          dueAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
          notes: transcription || null,
          items: { create: invoice.items },
        },
        select: { id: true },
      });
    });
    res.status(200).json({ success: true, invoiceId: saved.id });
  } catch {
    res.status(500).json({ success: false, error: 'Failed to save invoice' });
  }
}
