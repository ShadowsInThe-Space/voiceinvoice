// @vitest-environment node
import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { NextApiRequest, NextApiResponse } from 'next';
import handler from '../../src/pages/api/briefing';
import { configuredWebhook } from '../../src/lib/server/webhook';
import { ControlError } from '@voiceinvoice/agent-control';
const { load, model, run } = vi.hoisted(() => ({ load: vi.fn(), model: vi.fn(), run: vi.fn() }));
vi.mock('@/lib/finance/service', () => ({ load }));
vi.mock('@/lib/server/neobox', () => ({ completeOnNeobox: model }));
vi.mock('@/lib/server/agents', () => ({ control: { run } }));
beforeEach(() => {
  vi.stubEnv('VOICEINVOICE_DESKTOP_TOKEN', 'test');
  run.mockImplementation((_agent, _scope, _action, work) => work());
  load.mockResolvedValue({
    today: '2026-04-04',
    docs: [],
    contracts: [{ active: true, end: '2026-04-30', notice: 10 }],
    invoices: [
      { id: 'secret-ref', party: 'Testkunde', due: '2026-04-01', status: 'PENDING', total: 120.35 },
    ],
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
async function post(body: unknown, token = 'test', method = 'POST') {
  const res = { setHeader: vi.fn(), end: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
  await handler(
    {
      body,
      method,
      headers: {
        'x-voiceinvoice-desktop': token,
        'content-type': 'application/json',
        host: 'localhost',
      },
      socket: { remoteAddress: '127.0.0.1' },
    } as unknown as NextApiRequest,
    res as unknown as NextApiResponse
  );
  return res;
}
it('guards reports and rejects unrecognized client-side figures or profile paths', async () => {
  expect((await post({}, '')).status).toHaveBeenCalledWith(403);
  expect((await post({}, 'test', 'GET')).status).toHaveBeenCalledWith(405);
  expect((await post({ income: 200, profile: 'other' })).status).toHaveBeenCalledWith(400);
  expect(run).not.toHaveBeenCalled();
  run.mockRejectedValueOnce(new ControlError('BLOCKED'));
  expect((await post({})).status).toHaveBeenCalledWith(403);
  expect(load).not.toHaveBeenCalled();
});
it('keeps values local, enforces exact priority permutations and only sends task labels', async () => {
  const basic = await post({});
  expect(basic.json).toHaveBeenCalledWith(
    expect.objectContaining({ order: ['late', 'notice', 'cash'] })
  );
  expect(model).not.toHaveBeenCalled();
  model.mockResolvedValueOnce('{"order":["cash","late","notice"]}');
  const ranked = await post({ prioritize: true });
  expect(ranked.json).toHaveBeenCalledWith({
    report: expect.objectContaining({ overdueTotal: '120.35' }),
    order: ['cash', 'late', 'notice'],
  });
  expect(model.mock.calls[0][0]).not.toMatch(/secret-ref|Testkunde|120|2026/);
  for (const order of [
    ['late', 'late', 'cash'],
    ['fake', 'cash', 'late'],
  ]) {
    model.mockResolvedValueOnce(JSON.stringify({ order }));
    expect((await post({ prioritize: true })).status).toHaveBeenCalledWith(422);
  }
});
it('keeps shared legacy hooks out of a second company profile', () => {
  vi.stubEnv('VOICEINVOICE_PROFILE_ID', 'default');
  expect(configuredWebhook('https://fixture.invalid')).toBe('https://fixture.invalid/');
  vi.stubEnv('VOICEINVOICE_PROFILE_ID', 'tenant-a');
  expect(configuredWebhook('https://fixture.invalid')).toBeUndefined();
});
