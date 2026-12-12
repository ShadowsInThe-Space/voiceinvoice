import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import {
  MultiTenantSupabaseClient,
  createMultiTenantClientFromEnv,
} from '../src/rag/supabase-client';
import { createRAGAgentFromEnv, RAGAgent } from '../src/rag-agent';
import {
  aggregateRoutingStatistics,
  batchRoute,
  canAutoSave,
  requiresManualInput,
  requiresUserConfirmation,
} from '../src/routing';

const db = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn().mockReturnThis(),
  select: vi.fn().mockReturnThis(),
  insert: vi.fn().mockReturnThis(),
  update: vi.fn().mockReturnThis(),
  eq: vi.fn().mockReturnThis(),
  single: vi.fn(),
}));
const model = vi.hoisted(() => ({ embedContent: vi.fn(), generateContent: vi.fn() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => db }));
vi.mock('@google/generative-ai', () => ({
  GoogleGenerativeAI: class {
    getGenerativeModel() {
      return model;
    }
  },
}));
const config = {
  supabaseUrl: 'https://demo.invalid',
  supabaseKey: 'fixture',
  geminiApiKey: 'fixture',
};
const document = {
  id: 'a',
  document_type: 'invoice' as const,
  encrypted_content: 'synthetic',
  iv: 'demo',
};
beforeEach(() => {
  vi.clearAllMocks();
  db.rpc.mockResolvedValue({ data: null });
  db.single.mockResolvedValue({ data: document });
  model.embedContent.mockResolvedValue({ embedding: { values: [0.5] } });
  model.generateContent.mockResolvedValue({ response: { text: () => ' Testantwort ' } });
});
afterEach(() => vi.unstubAllEnvs());

it('isolates two active tenant clients and rejects an unconfirmed context', async () => {
  const first = new MultiTenantSupabaseClient(config);
  const second = new MultiTenantSupabaseClient(config);
  await first.setTenantContext('one');
  await second.setTenantContext('two');
  await first.storeDocument(document);
  expect(db.insert).toHaveBeenCalledWith(expect.objectContaining({ tenant_id: 'one' }));
  db.rpc.mockResolvedValueOnce({ error: { message: 'unavailable' } });
  await expect(second.setTenantContext('three')).rejects.toThrow();
  await expect(second.storeDocument(document)).rejects.toThrow();
});

it('scopes encrypted document reads, changes and sync to the active tenant', async () => {
  const client = new MultiTenantSupabaseClient(config);
  expect(client.getClient()).toBe(db);
  await client.setTenantContext('demo');
  const details = { ...document, metadata: { tag: 'a' }, embedding: [1], sync_version: 2 };
  expect(await client.storeDocument(details)).toBe('a');
  db.rpc.mockResolvedValueOnce({ data: 'a' });
  expect(await client.upsertDocument(details)).toBe('a');
  await client.upsertDocument(document);
  expect(db.rpc).toHaveBeenCalledWith(
    'upsert_encrypted_document',
    expect.objectContaining({
      p_id: 'a',
      p_tenant_id: 'demo',
      p_embedding: null,
      p_sync_version: 1,
    })
  );
  for (const type of [undefined, 'invoice'] as const) {
    expect(await client.similaritySearch([1], 2, type)).toEqual([]);
    expect(await client.getDocumentsSince(new Date(0), type)).toEqual([]);
  }
  db.rpc.mockResolvedValue({ data: [document] });
  expect(await client.similaritySearch([1])).toEqual([document]);
  expect(await client.getDocumentsSince(new Date(0))).toEqual([document]);
  expect(await client.getDocument('a')).toEqual(document);
  db.single.mockResolvedValueOnce({ error: { code: 'PGRST116' } });
  expect(await client.getDocument('missing')).toBeNull();
  await client.softDeleteDocument('a');
  expect(db.eq).toHaveBeenCalledWith('tenant_id', 'demo');
  expect(db.update).toHaveBeenCalledWith({ is_deleted: true });
});

it('surfaces storage and search failures', async () => {
  const client = new MultiTenantSupabaseClient(config);
  await client.setTenantContext('demo');
  const failure = { error: { message: 'offline' } };
  db.rpc.mockResolvedValue(failure);
  db.single.mockResolvedValue(failure);
  await expect(client.storeDocument(document)).rejects.toThrow('store');
  await expect(client.upsertDocument(document)).rejects.toThrow('upsert');
  await expect(client.getDocument('a')).rejects.toThrow('get document');
  await expect(client.similaritySearch([1])).rejects.toThrow('search');
  await expect(client.getDocumentsSince(new Date())).rejects.toThrow('since');
  db.eq.mockReturnValueOnce(db).mockReturnValueOnce(failure);
  await expect(client.softDeleteDocument('a')).rejects.toThrow('delete');
});

it('builds the prompt from matched documents and reports average similarity', async () => {
  const agent = new RAGAgent({ ...config, chatModel: 'demo', embeddingModel: 'test' });
  const docs = [
    {
      id: 1,
      content: 'Demo',
      metadata: { invoiceNumber: 'X-1', customerName: 'Test', date: '2025-01-03', amount: 3 },
      similarity: 0.9,
    },
    { id: 2, metadata: {}, content: 'Test', similarity: 0.7 },
  ];
  db.rpc.mockResolvedValueOnce({ data: docs });
  expect(
    await agent.query({ query: 'Betrag?', maxDocuments: 2, similarityThreshold: 0.6 })
  ).toMatchObject({ answer: 'Testantwort', confidence: 0.8, sources: docs });
  expect(model.generateContent).toHaveBeenCalledWith(expect.stringContaining('X-1'));
  expect(await agent.query({ query: 'Weitere?' })).toMatchObject({ confidence: 0, sources: [] });
  expect(await agent.ingestDocument('Test', {})).toBe('a');
  db.single.mockResolvedValueOnce({ error: new Error('offline') });
  await expect(agent.ingestDocument('Test', {})).rejects.toThrow('ingestion');
});
it('propagates retrieval failures without invented sources', async () => {
  const agent = new RAGAgent(config);
  model.embedContent.mockRejectedValueOnce(new Error('offline'));
  await expect(agent.query({ query: 'test' })).rejects.toThrow('embedding');
  db.rpc.mockResolvedValueOnce({ error: new Error('offline') });
  await expect(agent.query({ query: 'test' })).rejects.toThrow('search');
  model.generateContent.mockRejectedValueOnce(new Error('offline'));
  await expect(agent.query({ query: 'test' })).rejects.toThrow('generation');
});
it('requires service configuration before creating clients', () => {
  for (const key of [
    'SUPABASE_KEY',
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'NEXT_PUBLIC_SUPABASE_URL',
    'NEXT_PUBLIC_SUPABASE_ANON_KEY',
    'GEMINI_API_KEY',
    'NEXT_PUBLIC_GOOGLE_API_KEY',
  ])
    vi.stubEnv(key, '');
  expect(createRAGAgentFromEnv).toThrow('GEMINI');
  vi.stubEnv('GEMINI_API_KEY', 'fixture');
  for (const create of [createMultiTenantClientFromEnv, createRAGAgentFromEnv])
    expect(create).toThrow('URL');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', config.supabaseUrl);
  for (const create of [createMultiTenantClientFromEnv, createRAGAgentFromEnv])
    expect(create).toThrow('KEY');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'fixture');
  expect(createMultiTenantClientFromEnv()).toBeInstanceOf(MultiTenantSupabaseClient);
  expect(createRAGAgentFromEnv()).toBeInstanceOf(RAGAgent);
});
it('routes boundary scores and reports empty and mixed batches', () => {
  const decisions = batchRoute(
    [0.85, 0.6, 0.59].map((confidence) => ({
      intent: 'INVOICE' as const,
      confidence,
      method: 'RULES' as const,
      latencyMs: 1,
    }))
  );
  expect(decisions.map(canAutoSave)).toEqual([true, false, false]);
  expect(decisions.map(requiresManualInput)).toEqual([false, false, true]);
  expect(decisions.map(requiresUserConfirmation)).toEqual([false, true, true]);
  expect(aggregateRoutingStatistics([]).total).toBe(0);
  expect(aggregateRoutingStatistics(decisions)).toMatchObject({
    autoSaveRate: 1 / 3,
    manualRate: 1 / 3,
    avgConfidenceByRoute: { auto_save: 0.85, preview: 0.6, manual: 0.59 },
  });
  expect(aggregateRoutingStatistics(decisions.slice(0, 1)).avgConfidenceByRoute.manual).toBe(0);
  expect(aggregateRoutingStatistics(decisions.slice(2)).avgConfidenceByRoute.auto_save).toBe(0);
});
it('blocks competing selections and clears access on an empty tenant', async () => {
  const client = new MultiTenantSupabaseClient(config);
  const pending = client.setTenantContext('one');
  await expect(client.setTenantContext('two')).rejects.toThrow('in progress');
  await pending;
  await expect(client.setTenantContext(' ')).rejects.toThrow('required');
  await expect(client.storeDocument(document)).rejects.toThrow();
});
