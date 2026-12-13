// @vitest-environment node
import { it, expect, vi } from 'vitest';
import type { NextApiRequest, NextApiResponse } from 'next';
import handler from '../../src/pages/api/invoices/save';
const transaction = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/server/prisma', () => ({ prisma: { $transaction: transaction } }));
it('does not trust a payment status from the editor or a model', async () => {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  const invoice = {
    number: 'S-1',
    customer: { name: 'Beispiel GmbH' },
    status: 'PAID',
    items: [{ description: 'Demo', quantity: 1, unitPrice: 10, total: 10 }],
    subtotal: 10,
    taxRate: 19,
    taxAmount: 1.9,
    total: 11.9,
  };
  await handler(
    { method: 'POST', body: { invoice } } as NextApiRequest,
    res as unknown as NextApiResponse
  );
  expect(res.status).toHaveBeenCalledWith(400);
  expect(transaction).not.toHaveBeenCalled();
});
