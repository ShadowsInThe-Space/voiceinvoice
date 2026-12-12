/** Example host for an OpenAI-compatible Neobox model. Only arithmetic tools are exposed. */
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const client = new Client({ name: 'neobox-example', version: '1' });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [fileURLToPath(new URL('../dist/index.js', import.meta.url))],
  env: { MCP_SCOPES: 'finance:calculate' },
});

async function calculate() {
  const url = new URL(process.env.NEOBOX_BASE_URL);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !process.env.NEOBOX_TEXT_MODEL
  )
    throw new Error();
  url.pathname = url.pathname.replace(/\/$/, '') + '/chat/completions';
  let text = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    text += chunk;
    if (text.length > 8000) throw new Error();
  }
  if (!text.trim()) throw new Error();
  await client.connect(transport);
  const { tools } = await client.listTools();
  const tool = tools.find((t) => t.name === 'invoice_calculate');
  const headers = { 'Content-Type': 'application/json' };
  if (process.env.NEOBOX_API_KEY) headers.Authorization = 'Bearer ' + process.env.NEOBOX_API_KEY;
  const response = await fetch(url, {
    method: 'POST',
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(60000),
    body: JSON.stringify({
      model: process.env.NEOBOX_TEXT_MODEL,
      temperature: 0,
      messages: [
        {
          role: 'system',
          content:
            'Extrahiere ausschließlich die genannten Positionen, Rabatte und den genannten Steuersatz. Fehlen Werte, frage nach. Nutze Dezimalstrings mit Punkt und invoice_calculate.',
        },
        { role: 'user', content: text },
      ],
      tools: [
        {
          type: 'function',
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.inputSchema,
          },
        },
      ],
      tool_choice: 'auto',
    }),
  });
  if (!response.ok) throw new Error();
  const calls = (await response.json()).choices[0].message.tool_calls;
  if (calls?.length !== 1 || calls[0].function.name !== tool.name) throw new Error();
  const args = calls[0].function.arguments;
  const result = await client.callTool({
    name: tool.name,
    arguments: typeof args === 'string' ? JSON.parse(args) : args,
  });
  if (result.isError || !result.structuredContent) throw new Error();
  // Print the authoritative tool result directly. Do not send it back to the model.
  console.log(JSON.stringify(result.structuredContent));
}

try {
  await calculate();
} catch {
  console.error('Berechnung nicht möglich. Modell, Positionen und Steuersatz prüfen.');
  process.exitCode = 1;
} finally {
  await client.close();
}
