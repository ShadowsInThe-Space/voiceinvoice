/**
 * Get Invoice by ID API Route
 *
 * Retrieves a single invoice from SQLite database by ID.
 *
 * @module api/invoices/[id]
 */

import type { NextApiRequest, NextApiResponse } from 'next';
import { initialize, readDocs } from '@/lib/finance/journal';
import { outstanding, type TaxGroup, type Rate } from '@/lib/finance/model';
import { prisma } from '@/lib/server/prisma';

interface InvoiceDetail {
  id: string;
  invoiceNumber: string;
  date: string;
  dueDate: string | null;
  netAmount: number;
  taxRate: number;
  breakdown?: TaxGroup[];
  lineRates?: Rate[];
  outstanding?: number;
  awaitingAdvance?: boolean;
  taxAmount: number;
  grossAmount: number;
  currency: string;
  status: string;
  description: string;
  customerId: string;
  customer: {
    id: string;
    name: string;
    email: string | null;
    phone: string | null;
    address: string | null;
    city: string | null;
    zipCode: string | null;
    country: string;
  };
  items: Array<{
    id: string;
    description: string;
    quantity: number;
    unitPrice: number;
    total: number;
    category: string | null;
  }>;
  createdAt: string;
  updatedAt: string;
}

interface InvoiceDetailResponse {
  success: boolean;
  invoice?: InvoiceDetail;
  error?: string;
}

/**
 * Show invoice detail or remove a draft without an active advance.
 * @param req - Local request including the invoice ID.
 * @param res - Stored details or a generic failure.
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<InvoiceDetailResponse>
): Promise<void> {
  if (req.method === 'DELETE' && typeof req.query.id === 'string') {
    const id = req.query.id;
    try {
      const removed = await prisma.$transaction(async (tx) => {
        await initialize(tx);
        const { docs } = await readDocs(tx);
        if (docs.some((d) => d.kind === 'advance' && d.relatedId === id && d.state === 'approved'))
          return false;
        const result = await tx.invoice.updateMany({
          where: { id, status: { in: ['ENTWURF', 'DRAFT'] }, deletedAt: null },
          data: { deletedAt: new Date() },
        });
        return result.count === 1;
      });
      res.status(removed ? 200 : 409).json({ success: removed });
    } catch {
      res.status(500).json({ success: false, error: 'Entwurf kann nicht gelöscht werden.' });
    }
    return;
  }
  if (req.method !== 'GET') {
    res.status(405).json({ success: false, error: 'Method not allowed' });
    return;
  }

  try {
    const { id } = req.query;

    if (!id || typeof id !== 'string') {
      res.status(400).json({ success: false, error: 'Invalid invoice ID' });
      return;
    }

    // Fetch invoice with customer and items
    const invoice = await prisma.invoice.findUnique({
      where: { id, deletedAt: null, customer: { deletedAt: null } },
      include: {
        customer: true,
        items: { orderBy: { id: 'asc' } },
      },
    });

    if (!invoice) {
      res.status(404).json({ success: false, error: 'Invoice not found' });
      return;
    }

    const { docs } = await prisma.$transaction(async (tx) => {
      await initialize(tx);
      return readDocs(tx);
    });
    const doc = docs.find((d) => d.id === id);
    const awaitingAdvance = docs.some(
      (d) => d.kind === 'advance' && d.relatedId === id && d.state === 'approved' && !d.paid
    );
    // Transform to match frontend format
    const transformedInvoice: InvoiceDetail = {
      id: invoice.id,
      invoiceNumber: invoice.number,
      date: invoice.issuedAt?.toISOString() || invoice.createdAt.toISOString(),
      dueDate: invoice.dueAt?.toISOString() || null,
      netAmount: invoice.subtotal,
      taxRate: invoice.taxRate,
      ...(doc?.fields.breakdown ? { breakdown: doc.fields.breakdown } : {}),
      ...(doc?.lineRates ? { lineRates: doc.lineRates } : {}),
      ...(doc?.state === 'approved' ? { outstanding: outstanding(doc) } : {}),
      ...(awaitingAdvance ? { awaitingAdvance } : {}),
      taxAmount: invoice.taxAmount,
      grossAmount: invoice.total,
      currency: invoice.currency,
      status: invoice.status,
      description: invoice.items[0]?.description || 'Keine Beschreibung',
      customerId: invoice.customerId,
      customer: {
        id: invoice.customer.id,
        name: invoice.customer.name,
        email: invoice.customer.email,
        phone: invoice.customer.phone,
        address: invoice.customer.address,
        city: invoice.customer.city,
        zipCode: invoice.customer.zipCode,
        country: invoice.customer.country,
      },
      items: invoice.items.map((item) => ({
        id: item.id,
        description: item.description,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        total: item.total,
        category: item.category,
      })),
      createdAt: invoice.createdAt.toISOString(),
      updatedAt: invoice.updatedAt.toISOString(),
    };

    res.status(200).json({
      success: true,
      invoice: transformedInvoice,
    });
  } catch {
    res.status(500).json({ success: false, error: 'Failed to fetch invoice' });
  }
}
