import { it, expect, vi } from 'vitest';
import { AgentControl } from '../src/index.js';

const agent = { actor: 'test', scopes: ['invoices:draft', 'customers:lookup'] } as const;
const summary = { id: 'digest', count: 1, total: '123.45' };
function fixture(initial?: string) {
  let state = initial;
  const control = new AgentControl({
    $transaction: async (fn) =>
      fn({
        $executeRaw: async (sql, value) => {
          if (sql[0].startsWith('UPDATE') || (!state && sql[0].startsWith('INSERT')))
            state = String(value);
          return 1;
        },
        $queryRaw: async <T>() => [{ state }] as T,
      }),
  });
  const run = vi.fn(async () => 42);
  return { control, run, call: () => control.run(agent, 'invoices:draft', 'create', run, summary) };
}
it('checks current rights for every call and invalidates grants on stop', async () => {
  const { control, run, call } = fixture();
  expect(await control.available(agent)).toEqual(agent.scopes);
  const block = { type: 'block', actor: agent.actor, scope: 'invoices:draft' };
  await control.update({ ...block, enabled: true });
  expect(await control.available(agent)).toEqual(['customers:lookup']);
  await expect(call()).rejects.toThrow('AGENT_BLOCKED');
  await control.update({ ...block, enabled: false });
  await control.update({ type: 'review', enabled: true });
  await expect(call()).rejects.toThrow('APPROVAL_REQUIRED');
  await control.update({ type: 'stop', enabled: true });
  expect((await control.snapshot()).requests).toEqual([]);
  await expect(call()).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
});
it('consumes only the exact pending request once, handles refusal, timeout and failures', async () => {
  const { control, run, call } = fixture();
  await control.update({ type: 'review', enabled: true });
  await expect(control.run(agent, 'invoices:draft', 'create', run)).rejects.toThrow();
  await expect(call()).rejects.toThrow('APPROVAL_REQUIRED');
  const approve = { type: 'decide', id: summary.id, approve: true };
  await control.update(approve);
  await expect(control.update(approve)).rejects.toThrow();
  expect(await call()).toEqual(42);
  await expect(call()).rejects.toThrow('APPROVAL_REQUIRED');
  await control.update({ ...approve, approve: false });
  await expect(call()).rejects.toThrow('APPROVAL_DENIED');
  expect(run).toHaveBeenCalledTimes(1);
  vi.useFakeTimers();
  try {
    vi.advanceTimersByTime(600001);
    expect((await control.snapshot()).requests).toHaveLength(0);
    await expect(
      control.run(agent, 'customers:lookup', 'lookup', async () => {
        expect((await control.snapshot()).events[0].status).toBe('running');
        vi.advanceTimersByTime(120001);
        expect((await control.snapshot()).events[0].status).toBe('expired');
        throw new Error('private');
      })
    ).rejects.toThrow();
    expect((await control.snapshot()).events[0].status).toBe('failed');
    expect(JSON.stringify(await control.snapshot())).not.toContain('private');
  } finally {
    vi.useRealTimers();
  }
});
it('fails closed on unreadable policies and refuses new capabilities', async () => {
  const { control, call, run } = fixture('{}');
  await expect(call()).rejects.toThrow();
  await expect(control.update({ type: 'grant', scope: 'send' })).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
});
