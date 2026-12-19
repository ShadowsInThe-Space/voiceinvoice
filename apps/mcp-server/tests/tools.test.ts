import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { beforeAll, afterAll, afterEach, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { PrismaClient } from '../../desktop/src/generated/prisma/index.js';
import { DesktopInvoices } from '../src/invoices.js';
import { createServer, scopes } from '../src/server.js';

const dir = mkdtempSync(join(tmpdir(), 'voiceinvoice-mcp-'));
const file = join(dir, 'fixture.db');
const db = new PrismaClient({ datasourceUrl: 'file:' + file });
let profile: DesktopInvoices;
const client = new Client({ name: 'test', version: '1' });
const draft = {
  currency: 'EUR',
  taxRate: '19',
  customerId: 'demo-1',
  requestId: randomUUID(),
  items: [
    { description: 'Beratung', unitPrice: '125', quantity: '37.5', discountPercent: '7.5' },
    { description: 'Fahrtkosten', unitPrice: '185', quantity: '1' },
  ],
};
const call = (name: string, args: Record<string, unknown>): ReturnType<Client['callTool']> =>
  client.callTool({ name, arguments: args });

beforeAll(async () => {
  writeFileSync(file, '');
  const resolve = createRequire(new URL('../../desktop/package.json', import.meta.url)).resolve;
  execFileSync(
    process.execPath,
    [
      resolve('prisma'),
      'db',
      'push',
      '--schema=../desktop/prisma/schema.prisma',
      '--skip-generate',
    ],
    { env: { ...process.env, DATABASE_URL: 'file:' + file } }
  );
  await db.customer.createMany({
    data: [
      {
        name: 'Testfalter GmbH',
        id: 'demo-1',
        email: 'synthetic@example.invalid',
        taxId: 'private-id',
      },
      { name: 'Entfernt', id: 'demo-2', deletedAt: new Date() },
    ],
  });
  profile = new DesktopInvoices(file);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer({ actor: 'fixture', scopes }, profile).connect(a);
  await client.connect(b);
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await client.close();
  await profile?.close();
  await db.$disconnect();
  rmSync(dir, { recursive: true, force: true });
});

it('lists only authorized tools and never offers finalization', async () => {
  const tools = await client.listTools();
  expect(tools.tools).toHaveLength(8);
  expect(tools.tools.map((tool) => tool.name)).not.toContain('invoice_finalize');
  expect(
    tools.tools.find((t) => t.name === 'invoice_create_draft')?.annotations?.readOnlyHint
  ).toBe(false);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const limited = new Client({ name: 'limited', version: '1' });
  await createServer({ actor: 'limited', scopes: ['finance:calculate'] }, profile).connect(a);
  await limited.connect(b);
  expect((await limited.listTools()).tools).toHaveLength(3);
  expect((await limited.callTool({ name: 'invoice_create_draft', arguments: draft })).isError).toBe(
    true
  );
  expect((await limited.callTool({ name: 'finance_briefing', arguments: {} })).isError).toBe(true);
  await limited.close();
});

it('recalculates the invoice and identifies incorrect sums without writing', async () => {
  const input = { currency: 'EUR', taxRate: '19', items: draft.items };
  expect((await call('invoice_calculate', input)).structuredContent).toMatchObject({
    total: '5379.92',
  });
  expect(
    (
      await call('invoice_validate', {
        ...input,
        expected: { subtotal: '4520.94', taxAmount: '858.98', total: '5000.00' },
      })
    ).structuredContent
  ).toMatchObject({ valid: false, mismatches: ['total'] });
  expect(
    (await call('finance_calculate_vat', { net: '160', taxRate: '19' })).structuredContent
  ).toMatchObject({ total: '190.40' });
  expect(await db.invoice.count()).toBe(0);
});

it('keeps contact fields, free text and unknown tool names out of audit records', async () => {
  const audit = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const result = await call('customer_search', { name: 'Testfalter GmbH' });
  expect(result.structuredContent).toEqual({ matches: [{ id: 'demo-1' }] });
  expect((await call('customer_search', { name: 'Entfernt' })).structuredContent).toEqual({
    matches: [],
  });
  expect((await call('synthetic@example.invalid', {})).isError).toBe(true);
  expect(
    (await call('invoice_create_draft', { ...draft, status: 'PAID', tenantId: 'other' })).isError
  ).toBe(true);
  expect((await call('invoice_create_draft', { ...draft, customerId: 'demo-2' })).isError).toBe(
    true
  );
  expect(audit).toHaveBeenCalledTimes(5);
  expect(JSON.stringify([audit.mock.calls, result])).not.toMatch(
    /Testfalter|synthetic@|private-id|Beratung/
  );
});

it('persists one unissued draft on concurrent retries, including a separate discount', async () => {
  const create = 'invoice_create_draft';
  const results = await Promise.all([call(create, draft), call(create, draft)]);
  expect(
    results.map((r) => (r.structuredContent as { replayed: boolean }).replayed).sort()
  ).toEqual([false, true]);
  const rows = await db.invoice.findMany({ include: { items: true } });
  expect(rows).toHaveLength(1);
  const [saved] = rows;
  expect(saved).toMatchObject({
    status: 'DRAFT',
    issuedAt: null,
    paidAt: null,
    customerId: 'demo-1',
    total: 5379.92,
    taxAmount: 858.98,
  });
  expect(saved.items.map((item) => item.total).sort()).toEqual([-351.56, 185, 4687.5]);
  expect((await call('invoice_search', { number: saved.number })).structuredContent).toEqual({
    invoice: { id: saved.id, status: 'DRAFT', currency: 'EUR', total: '5379.92' },
  });
  expect((await call(create, { ...draft, taxRate: '0' })).isError).toBe(true);
  await db.invoice.update({ where: { id: saved.id }, data: { deletedAt: new Date() } });
  expect((await call(create, draft)).isError).toBe(true);
  expect((await call('invoice_search', { number: saved.number })).structuredContent).toEqual({
    invoice: null,
  });
  expect(await db.invoice.count()).toBe(1);
});

it('rolls back all rows on a failed item write and hides database errors', async () => {
  await db.$executeRaw`CREATE TRIGGER reject_test_item BEFORE INSERT ON InvoiceItem BEGIN SELECT RAISE(ABORT, 'fixture-private'); END`;
  const count = await db.invoice.count();
  const result = await call('invoice_create_draft', { ...draft, requestId: randomUUID() });
  expect(result.content).toEqual([{ type: 'text', text: 'OPERATION_FAILED' }]);
  expect(await db.invoice.count()).toEqual(count);
  expect(() => new DesktopInvoices('relative.db')).toThrow();
  expect(() => new DesktopInvoices(dir)).toThrow();
});

it('enforces another connection’s decisions on a live session, bound to the exact draft', async () => {
  const { AgentControl } = await import('@voiceinvoice/agent-control');
  const desktop = new AgentControl(db);
  await db.$executeRaw`DROP TRIGGER IF EXISTS reject_test_item`;
  const args = { ...draft, requestId: randomUUID() };
  const send = (input = args) => call('invoice_create_draft', input);
  const count = await db.invoice.count();
  try {
    await desktop.update({ type: 'review', enabled: true });
    expect((await send()).content).toEqual([{ type: 'text', text: 'APPROVAL_REQUIRED' }]);
    const state = await desktop.snapshot();
    expect(JSON.stringify(state)).not.toMatch(/Testfalter|demo-1|Beratung/);
    expect(state.requests[0]).toMatchObject({ total: '5379.92', count: 2 });
    await desktop.update({ type: 'decide', id: state.requests[0].id, approve: true });
    expect((await send({ ...args, customerId: 'demo-2' })).isError).toBe(true);
    expect(await db.invoice.count()).toBe(count);
    expect((await send()).structuredContent).toMatchObject({ requiresReview: true });
    expect((await send()).isError).toBe(true);
    await desktop.update({ type: 'stop', enabled: true });
    expect((await client.listTools()).tools).toEqual([]);
    expect((await call('customer_search', { name: 'Testfalter GmbH' })).isError).toBe(true);
  } finally {
    await desktop.update({ type: 'stop', enabled: false });
    await desktop.update({ type: 'review', enabled: false });
  }
});

it('returns only verified profile aggregates and honors independent summary controls', async () => {
  const { createHash } = await import('node:crypto');
  const doc = {
    id: 'sensitive',
    direction: 'out',
    paid: '',
    reversed: '',
    state: 'approved',
    fields: {
      party: 'Testfalter GmbH',
      account: '8400',
      net: 100,
      tax: 19,
      gross: 119,
      issue: new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(new Date()),
      due: '2026-03-30',
    },
  };
  const payload = JSON.stringify({ doc });
  const digest = createHash('sha256').update(payload).digest('hex');
  await db.financeLog.create({ data: { payload, digest } });
  await db.financeOption.createMany({
    data: [
      { id: 'head', value: digest },
      { id: 'contract:demo', value: JSON.stringify({ active: true, end: '', notice: 0 }) },
    ],
  });
  const result = await call('finance_briefing', {});
  expect(result.structuredContent).toMatchObject({
    currency: 'EUR',
    tax: { sales: '100.00', vat: '19.00' },
  });
  expect(JSON.stringify(result)).not.toMatch(/sensitive|Testfalter|demo-1/);
  const tax = 'finance_tax_forecast';
  expect((await call(tax, { period: 'year', reservePercent: 20 })).structuredContent).toMatchObject(
    { reserve: '39.00' }
  );
  expect((await call(tax, { path: 'other' })).isError).toBe(true);
  const block = { type: 'block', actor: 'fixture', scope: 'finance:summary' } as const;
  await profile.control.update({ ...block, enabled: true });
  expect((await call(tax, {})).isError).toBe(true);
  expect((await client.listTools()).tools.some((t) => t.name === tax)).toBe(false);
  await profile.control.update({ ...block, enabled: false });
  await db.financeOption.delete({ where: { id: 'head' } });
  expect((await call(tax, {})).isError).toBe(true);
  await db.financeLog.updateMany({ data: { payload: '{}' } });
  expect((await call(tax, {})).isError).toBe(true);
});
