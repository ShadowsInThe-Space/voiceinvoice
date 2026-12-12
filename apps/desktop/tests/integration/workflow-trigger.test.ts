import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as workflow from '../../src/lib/workflow/workflow-trigger';
const intent = 'WORKFLOW_MAHNWESEN';
const webhook = {
  intent,
  name: 'Demo',
  description: 'Mahnung',
  path: 'invoice',
  enabled: true,
} as const;
const config = { enabled: true, baseUrl: 'https://demo.invalid/', webhooks: [webhook] };
const request = vi.fn();
beforeEach(() => {
  vi.stubGlobal('voiceinvoice', undefined);
  vi.stubGlobal('fetch', request);
  request.mockReset();
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  workflow.setWorkflowRecordCallback(null);
  localStorage.clear();
});
it('keeps disabled and missing workflows offline', async () => {
  expect(await workflow.getWebhookUrl(intent)).toBeNull();
  expect((await workflow.triggerWorkflow(intent)).errorType).toBe('WORKFLOW_NOT_CONFIGURED');
  await workflow.saveWorkflowConfig({ ...config, webhooks: [] });
  expect(await workflow.getAvailableWorkflows()).toEqual([]);
  expect(await workflow.getWebhookUrl(intent)).toBeNull();
  expect(await workflow.getWorkflowName(intent)).toBe('MAHNWESEN');
  expect(await workflow.getWorkflowDescription(intent)).toBe('');
  expect((await workflow.triggerWorkflowWithRecording(intent)).success).toBe(false);
  expect(request).not.toHaveBeenCalled();
});
it('resolves enabled webhooks and records a completed workflow exactly once', async () => {
  await workflow.saveWorkflowConfig(config);
  expect(await workflow.getWebhookUrl(intent)).toBe('https://demo.invalid/invoice');
  expect(await workflow.getWorkflowDescription(intent)).toBe('Mahnung');
  expect(await workflow.getAvailableWorkflows()).toEqual([webhook]);
  const record = vi.fn();
  workflow.setWorkflowRecordCallback(record);
  request.mockResolvedValueOnce(Response.json({ success: true, data: { count: 1 } }));
  const result = await workflow.triggerWorkflowWithRecording(intent);
  expect(result.success).toBe(true);
  expect(record).toHaveBeenCalledWith(intent, 'Demo', result, {});
  expect(request).toHaveBeenCalledWith(
    '/api/workflows/trigger',
    expect.objectContaining({ method: 'POST' })
  );
  request.mockResolvedValueOnce(
    Response.json({ success: true, message: 'ok', executionTimeMs: 3 })
  );
  record.mockRejectedValueOnce(new Error('offline'));
  expect(await workflow.triggerWorkflowWithRecording(intent)).toMatchObject({
    success: true,
    message: 'ok',
    executionTimeMs: 3,
  });
});
it('hydrates workflow settings from IPC and survives unavailable or malformed settings', async () => {
  const settings = { get: vi.fn(), update: vi.fn() };
  vi.stubGlobal('voiceinvoice', { settings });
  await workflow.saveWorkflowConfig(config);
  const values = settings.update.mock.calls[0][0];
  settings.get
    .mockResolvedValueOnce(values)
    .mockResolvedValueOnce({})
    .mockRejectedValueOnce(new Error('offline'));
  for (let i = 0; i < 3; i++) expect(await workflow.getWorkflowConfig()).toEqual(config);
  const key = workflow.WORKFLOW_STORAGE_KEYS.webhooks;
  localStorage.setItem(key, 'invalid');
  settings.get.mockResolvedValueOnce({ [key]: 'invalid' }).mockResolvedValueOnce({});
  for (let i = 0; i < 3; i++)
    expect((await workflow.getWorkflowConfig()).webhooks.length).toBeGreaterThan(1);
  settings.update.mockRejectedValueOnce(new Error('offline'));
  await workflow.saveWorkflowConfig({ ...config, webhooks: [{ ...webhook, path: '/invoice' }] });
  expect(await workflow.getWebhookUrl(intent)).toBe('https://demo.invalid/invoice');
  for (const url of ['', 'none', 'file:///demo']) expect(workflow.isValidBaseUrl(url)).toBe(false);
});
it.each([
  ['401', 'CREDENTIALS_MISSING'],
  ['network', 'N8N_NOT_REACHABLE'],
  ['aborted', 'TIMEOUT'],
  ['execution failed drive', 'CREDENTIALS_MISSING'],
  ['execution failed', 'EXECUTION_FAILED'],
  ['unavailable', 'UNKNOWN'],
])('reports %s after bounded retries', async (message, errorType) => {
  vi.useFakeTimers();
  await workflow.saveWorkflowConfig(config);
  request.mockImplementation(async () => Response.json({ error: message }, { status: 503 }));
  const result = workflow.triggerWorkflow(intent);
  await vi.runAllTimersAsync();
  expect(await result).toMatchObject({ success: false, errorType });
  expect(request.mock.calls.length).toBeGreaterThan(1);
});
