/**
 * Get Invoice by ID API Route
 *
 * Retrieves a single invoice from SQLite database by ID.
 *
 * @module api/invoices/[id]
 */

import type { NextApiRequest, NextApiResponse } from 'next';
import { prisma } from '@/lib/server/prisma';

interface InvoiceDetail {
  id: string;
  invoiceNumber: string;
  date: string;
  dueDate: string | null;
  netAmount: number;
  taxRate: number;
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
 *
 * @param req
 * @param res
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<InvoiceDetailResponse>
): Promise<void> {
  if (req.method === 'DELETE' && typeof req.query.id === 'string') {
    const result = await prisma.invoice.updateMany({
      where: { id: req.query.id, status: { in: ['ENTWURF', 'DRAFT'] }, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    res.status(result.count ? 200 : 409).json({ success: result.count === 1 });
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

    // Transform to match frontend format
    const transformedInvoice: InvoiceDetail = {
      id: invoice.id,
      invoiceNumber: invoice.number,
      date: invoice.issuedAt?.toISOString() || invoice.createdAt.toISOString(),
      dueDate: invoice.dueAt?.toISOString() || null,
      netAmount: invoice.subtotal,
      taxRate: invoice.taxRate,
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
