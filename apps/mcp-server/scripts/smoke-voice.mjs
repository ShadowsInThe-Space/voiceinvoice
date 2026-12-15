/** Called only by the multipart smoke test with its disposable SQLite profile. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const [profile, customerName, number, invoiceId] = process.argv.slice(2);
assert.ok(
  profile && customerName && number && invoiceId,
  'Run smoke_voice_multipart.py --with-mcp'
);
const client = new Client({ name: 'voice-integration', version: '1' });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL('../dist/index.js', import.meta.url))],
  env: {
    MCP_DATABASE_PATH: profile,
    MCP_TENANT: 'fixture',
    MCP_AGENT_ID: 'voice-test',
    MCP_SCOPES: 'finance:summary customers:lookup invoices:lookup invoices:draft',
  },
});

async function call(name, args) {
  const result = await client.callTool({ name, arguments: args });
  assert.ok(!result.isError && result.structuredContent, name);
  return result.structuredContent;
}

try {
  await client.connect(transport);
  const { invoice } = await call('invoice_search', { number });
  assert.deepEqual(invoice, { id: invoiceId, status: 'DRAFT', currency: 'EUR', total: '190.40' });
  const { matches } = await call('customer_search', { name: customerName });
  assert.equal(matches.length, 1);
  const draft = await call('invoice_create_draft', {
    requestId: randomUUID(),
    customerId: matches[0].id,
    currency: 'EUR',
    taxRate: '0',
    items: [{ description: 'Folgetermin', quantity: '1', unitPrice: '80' }],
  });
  assert.equal(draft.requiresReview, true);
  assert.equal(draft.replayed, false);
  const report = await call('finance_briefing', {});
  assert.equal(report.drafts, 2);
  assert.equal(report.openCount, 0);
  assert.equal((await call('finance_tax_forecast', { period: 'year' })).reserve, '0.00');
  // Return only the new identifier. The parent holds the separate desktop API token.
  process.stdout.write(draft.id);
} finally {
  await client.close();
}
