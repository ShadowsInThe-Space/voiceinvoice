// @vitest-environment node
import type { NextApiRequest, NextApiResponse } from 'next';
import { it, expect, vi, afterEach } from 'vitest';
import detail from '../../src/pages/api/invoices/[id]';

const { findUnique } = vi.hoisted(() => ({ findUnique: vi.fn() }));
vi.mock('@/lib/server/prisma', () => ({ prisma: { invoice: { findUnique } } }));
afterEach(() => vi.restoreAllMocks());

it('keeps reference and internal database failures out of detail logs and error bodies', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  findUnique.mockRejectedValueOnce(new Error('private-example@example.invalid'));
  await detail(
    { method: 'GET', query: { id: 'private-reference' } } as unknown as NextApiRequest,
    res as unknown as NextApiResponse
  );
  expect(res.status).toHaveBeenCalledWith(500);
  expect(JSON.stringify([log.mock.calls, error.mock.calls, res.json.mock.calls])).not.toContain(
    'private-'
  );
});
