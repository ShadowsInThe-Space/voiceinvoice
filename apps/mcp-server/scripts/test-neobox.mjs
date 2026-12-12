/** Exercise the example through a local model fixture and a real MCP subprocess. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const fixture = createServer(async (req, res) => {
  assert.equal(req.url, '/v1/chat/completions');
  let body = '';
  for await (const chunk of req) body += chunk;
  const { tools, messages } = JSON.parse(body);
  assert.deepEqual(
    tools.map((t) => t.function.name),
    ['invoice_calculate']
  );
  const name = messages[1].content === 'deny' ? 'invoice_create_draft' : 'invoice_calculate';
  const args = {
    currency: 'EUR',
    taxRate: '19',
    items: [{ description: 'Beratung', quantity: '2', unitPrice: '80' }],
  };
  res.end(
    JSON.stringify({
      choices: [
        {
          message: {
            tool_calls: [{ type: 'function', function: { name, arguments: JSON.stringify(args) } }],
          },
        },
      ],
    })
  );
});
await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
try {
  for (const prompt of ['Zwei Stunden Beratung zu je 80 Euro, 19 Prozent Umsatzsteuer', 'deny']) {
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL('../examples/neobox.mjs', import.meta.url))],
      {
        env: {
          NEOBOX_BASE_URL: 'http://127.0.0.1:' + fixture.address().port + '/v1',
          NEOBOX_TEXT_MODEL: 'fixture',
        },
        timeout: 15000,
      }
    );
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.stdin.end(prompt);
    const code = await new Promise((resolve) => child.once('close', resolve));
    if (prompt === 'deny') {
      assert.equal(code, 1);
      assert.equal(output, '');
    } else {
      assert.equal(code, 0);
      assert.equal(JSON.parse(output).total, '190.40');
    }
  }
  console.log('Neobox fixture: calculation succeeded, unapproved tool rejected.');
} finally {
  fixture.close();
}
