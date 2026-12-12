/** Run stdio against a disposable copy of the desktop schema, optionally in Docker on Linux. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { PrismaClient } from '../../desktop/src/generated/prisma/index.js';

const image = process.argv[2];
const dir = mkdtempSync(join(tmpdir(), 'voiceinvoice-profile-'));
const file = join(dir, 'test.db');
const db = new PrismaClient({ datasourceUrl: 'file:' + file });
const client = new Client({ name: 'desktop-smoke', version: '1' });
const env = {
  MCP_TENANT: 'fixture',
  MCP_AGENT_ID: 'invoice-test',
  MCP_SCOPES: 'customers:lookup invoices:draft invoices:lookup',
  MCP_DATABASE_PATH: image ? '/profile/test.db' : file,
};
const transport = new StdioClientTransport(
  image
    ? {
        command: 'docker',
        args: [
          'run',
          '--rm',
          '--network=none',
          '--read-only',
          '--cap-drop=ALL',
          '--user',
          process.getuid() + ':' + process.getgid(),
          '-i',
          '-v',
          dir + ':/profile',
          ...Object.entries(env).flatMap(([key, value]) => ['-e', key + '=' + value]),
          image,
        ],
      }
    : {
        command: process.execPath,
        args: [fileURLToPath(new URL('../dist/index.js', import.meta.url))],
        env,
      }
);
try {
  writeFileSync(file, '');
  const desktop = new URL('../../desktop/', import.meta.url);
  const prisma = createRequire(new URL('package.json', desktop)).resolve('prisma');
  execFileSync(process.execPath, [prisma, 'db', 'push', '--skip-generate'], {
    cwd: desktop,
    env: { ...process.env, DATABASE_URL: 'file:' + file },
  });
  const customer = await db.customer.create({ data: { name: 'Musterfalter GmbH' } });
  await client.connect(transport);
  const lookup = await client.callTool({
    name: 'customer_search',
    arguments: { name: customer.name },
  });
  assert.deepEqual(lookup.structuredContent.matches, [{ id: customer.id }]);
  const input = {
    requestId: randomUUID(),
    customerId: customer.id,
    currency: 'EUR',
    taxRate: '19',
    items: [{ description: 'Beratung', quantity: '2', unitPrice: '80' }],
  };
  const create = () => client.callTool({ name: 'invoice_create_draft', arguments: input });
  const first = await create();
  assert.equal(first.structuredContent.replayed, false);
  assert.equal((await create()).structuredContent.replayed, true);
  const invoice = await client.callTool({
    name: 'invoice_search',
    arguments: { number: first.structuredContent.number },
  });
  assert.equal(invoice.structuredContent.invoice.total, '190.40');
  assert.equal(await db.invoice.count(), 1);
  assert.equal(await db.invoiceItem.count(), 1);
  const row = await db.invoice.findFirstOrThrow();
  assert.equal(row.status, 'DRAFT');
  assert.equal(row.issuedAt, null);
  console.log('Desktop SQLite: one unissued draft, one item, 190.40 EUR.');
} finally {
  await client.close();
  await db.$disconnect();
  rmSync(dir, { recursive: true, force: true });
}
