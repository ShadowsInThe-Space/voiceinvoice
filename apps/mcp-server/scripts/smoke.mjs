/** Verify the compiled stdio server or run the same checks against a network-isolated container. */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const image = process.argv[2];
const transport = new StdioClientTransport(
  image
    ? {
        command: 'docker',
        args: ['run', '--rm', '--network=none', '--read-only', '--cap-drop=ALL', '-i', image],
        stderr: 'pipe',
      }
    : {
        command: process.execPath,
        args: [fileURLToPath(new URL('../dist/index.js', import.meta.url))],
        stderr: 'pipe',
      }
);
let audit = '';
transport.stderr.on('data', (chunk) => {
  audit += chunk;
});
const client = new Client({ name: 'smoke', version: '1' });
try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    'finance_calculate_vat',
    'invoice_calculate',
    'invoice_validate',
  ]);
  const result = await client.callTool({
    name: 'invoice_calculate',
    arguments: {
      currency: 'EUR',
      taxRate: '19',
      items: [{ description: 'Demo-Beratung', quantity: '2', unitPrice: '80' }],
    },
  });
  assert.equal(result.structuredContent.total, '190.40');
  assert.equal(
    (await client.callTool({ name: 'invoice_create_draft', arguments: {} })).isError,
    true
  );
} finally {
  await client.close();
}
assert.match(audit, /"tool":"invoice_calculate"/);
assert.doesNotMatch(audit, /Demo-Beratung|190\.40/);
console.log('MCP stdio: 190.40 EUR, draft access denied, audit redacted.');
