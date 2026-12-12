// @vitest-environment node
import type { NextApiRequest, NextApiResponse } from 'next';
import { afterEach, expect, vi, it } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function invoke(url: string) {
  const request = vi.fn().mockResolvedValue(Response.json({ message: 'ok' }));
  vi.stubGlobal('fetch', request);
  vi.stubEnv('N8N_INGEST_WEBHOOK', url);
  const { default: trigger } = await import('../../src/pages/api/workflows/trigger');
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  await trigger(
    { method: 'POST', body: { workflow: 'INGEST' } } as NextApiRequest,
    res as unknown as NextApiResponse
  );
  return { request, status: res.status.mock.calls[0][0] };
}

it.each(['', 'http://example.invalid'])(
  'keeps workflow data local without a configured HTTPS destination (%s)',
  async (url) => {
    const { request, status } = await invoke(url);
    expect(request).not.toHaveBeenCalled();
    expect(status).toBe(400);
  }
);
it('uses only the explicitly configured destination', async () => {
  const url = 'https://workflow.example.invalid/test';
  const { request, status } = await invoke(url);
  expect(status).toBe(200);
  expect(request).toHaveBeenCalledWith(url, expect.objectContaining({ redirect: 'error' }));
});
