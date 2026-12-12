// @vitest-environment node
import type { NextApiRequest, NextApiResponse } from 'next';
import { afterEach, expect, it, vi } from 'vitest';
import invoiceChat from '../../src/pages/api/chat/rag-mock';
import documentChat from '../../src/pages/api/chat/rag';

const { invoices, customers } = vi.hoisted(() => ({ invoices: vi.fn(), customers: vi.fn() }));
vi.mock('@/lib/server/prisma', () => ({
  prisma: { invoice: { findMany: invoices }, customer: { findMany: customers } },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each([invoiceChat, documentChat])(
  'answers a local SQLite invoice query using the configured chat service',
  async (handler) => {
    invoices.mockResolvedValue([
      {
        number: 'DEMO-9',
        total: 80,
        customerId: 'fixture',
        customer: { name: 'Testfalter GmbH' },
        status: 'PAID',
      },
    ]);
    customers.mockResolvedValue([]);
    vi.stubEnv('NEOBOX_EMBEDDING_MODEL', '');
    vi.stubEnv('NEOBOX_TEXT_MODEL', 'fixture-text');
    vi.stubEnv('NEOBOX_BASE_URL', 'https://neobox.example.invalid/v1');
    const fetch = vi.fn().mockResolvedValue(
      Response.json({
        choices: [{ message: { content: 'Achtzig Euro.' } }],
      })
    );
    vi.stubGlobal('fetch', fetch);
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    await handler(
      { method: 'POST', body: { query: 'Wie hoch war der Betrag?' } } as NextApiRequest,
      res as unknown as NextApiResponse
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ answer: 'Achtzig Euro.' }));
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(String(url)).toBe('https://neobox.example.invalid/v1/chat/completions');
    expect(init.body).toContain('Testfalter GmbH');
  }
);

vi.mock('@/lib/server/agents', () => ({
  voiceAgent: {},
  chatAgent: {},
  control: {
    available: async () => ['chat'],
    run: (_agent: unknown, _scope: string, _name: string, run: () => Promise<unknown>) => run(),
  },
}));
