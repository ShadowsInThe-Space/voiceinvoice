// @vitest-environment node
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { globalEncryptionContext as encryption } from '../../src/lib/encryption';
import { createEncryptedSyncClientFromEnv } from '../../src/lib/sync/encrypted-sync-client';
import type { SyncQueueEntry } from '../../src/lib/sync/sync-queue';
const request = vi.fn();
const token = vi.fn();
const embed = vi.fn();
const client = createEncryptedSyncClientFromEnv(token, embed);
let entry: SyncQueueEntry;
beforeEach(() => {
  encryption.initialize('VI-DEMO-00000001', 'fixture-device');
  vi.stubGlobal('fetch', request);
  request.mockReset().mockImplementation(async () => Response.json({ id: 'doc-1' }));
  token.mockReset().mockResolvedValue('fixture-token');
  embed.mockReset().mockResolvedValue([0.3]);
  entry = {
    id: 'a',
    tenantId: encryption.getTenantId(),
    entityType: 'invoice',
    entityId: 'inv-1',
    operation: 'CREATE',
    data: { customerName: 'Testfalter', items: [{ description: 'Beratung' }] },
    timestamp: 1,
    retryCount: 0,
    status: 'PENDING',
  };
});
afterEach(() => {
  encryption.clear();
  vi.unstubAllGlobals();
});
it('rejects pending entries belonging to another tenant before embedding or sending', async () => {
  await expect(client.pushEncrypted({ ...entry, tenantId: 'other' })).rejects.toThrow();
  expect(embed).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});
it('round trips encrypted changes without transmitting invoice data as plain text', async () => {
  expect(await client.pushEncrypted(entry)).toEqual({ success: true, documentId: 'doc-1' });
  const [, init] = request.mock.calls[0];
  expect(init.headers.get('x-tenant-id')).toBe(entry.tenantId);
  expect(init.headers.get('Authorization')).toBe('Bearer fixture-token');
  expect(init.body).not.toContain('Testfalter');
  expect(embed).toHaveBeenCalledWith('Testfalter Beratung');
  const payload = JSON.parse(init.body);
  request.mockResolvedValueOnce(
    Response.json({ timestamp: 123, documents: [payload, { ...payload, is_deleted: true }] })
  );
  const result = await client.pullEncrypted(new Date(0), ['invoice']);
  expect(result.changes.map((c) => c.data)).toEqual([entry.data, {}]);
});
it('stops a batch when decryption fails rather than advancing its timestamp', async () => {
  request.mockResolvedValueOnce(
    Response.json({ timestamp: 123, documents: [{ encrypted_content: 'invalid', metadata: {} }] })
  );
  await expect(client.pullEncrypted(null)).rejects.toThrow();
});
it('keeps delete operations and missing fields out of embedding requests', async () => {
  for (const entityType of ['customer', 'invoice', 'recording', 'category'] as const)
    await client.pushEncrypted({ ...entry, entityType, data: {} });
  await client.pushEncrypted({ ...entry, operation: 'DELETE' });
  expect(embed).not.toHaveBeenCalled();
  embed.mockRejectedValueOnce(new Error('offline'));
  await client.pushEncrypted({ ...entry, entityType: 'customer', data: { name: 'Demo' } });
  await client.pushEncrypted({ ...entry, entityType: 'recording', data: { transcript: 'Test' } });
  expect(embed).toHaveBeenCalledTimes(2);
});
it('requires valid credentials and encryption context and reports network failures', async () => {
  const local = createEncryptedSyncClientFromEnv(token);
  token.mockResolvedValueOnce(null);
  await expect(local.pushEncrypted(entry)).rejects.toThrow('authentication');
  request.mockRejectedValueOnce(new Error('offline'));
  expect(await local.checkConnection()).toBe(false);
  expect(await local.checkConnection()).toBe(true);
  request.mockImplementation(async () => new Response(null, { status: 503 }));
  await expect(local.pullEncrypted(null)).rejects.toThrow('503');
  await expect(local.pushEncrypted(entry)).rejects.toThrow('503');
  encryption.clear();
  await expect(local.pushEncrypted(entry)).rejects.toThrow('initialized');
  await expect(local.pullEncrypted(null)).rejects.toThrow('initialized');
});
it('discards a delayed sync response when the user has switched tenants', async () => {
  request.mockImplementationOnce(async () => {
    encryption.initialize('VI-DEMO-00000002', 'fixture-device');
    return Response.json({ timestamp: 123, documents: [] });
  });
  await expect(client.pullEncrypted(null)).rejects.toThrow('tenant changed');
});
