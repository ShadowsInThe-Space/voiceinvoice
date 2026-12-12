import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { accessFrom, oauthFrom } from './access.js';
import { httpServer } from './http.js';
import { DesktopInvoices, fingerprint } from './invoices.js';
import { createServer } from './server.js';

/**
 * Start one stdio agent or the explicitly selected OAuth-protected HTTP transport.
 * @param env - Administrator supplied settings.
 */
async function start(env: NodeJS.ProcessEnv): Promise<void> {
  const mode = env.MCP_TRANSPORT ?? 'stdio';
  const access = accessFrom(env);
  if (mode !== 'stdio' && mode !== 'http') throw new Error('Invalid transport');
  const db = env.MCP_DATABASE_PATH ? new DesktopInvoices(env.MCP_DATABASE_PATH) : undefined;
  if (mode === 'http') {
    const http = httpServer(oauthFrom(env), access, db);
    http.once('close', () => void db?.close());
    http.once('error', () => {
      console.error('MCP listener unavailable');
      process.exitCode = 1;
    });
    process.once('SIGTERM', () => http.close());
    http.listen(8787, env.MCP_BIND ?? '127.0.0.1');
    return;
  }
  const actor = fingerprint(access.tenant, env.MCP_AGENT_ID ?? 'local');
  const server = createServer({ actor, scopes: access.allowed }, db);
  server.onclose = (): void => void db?.close();
  await server.connect(
    new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 128 * 1024 })
  );
}

start(process.env).catch(() => {
  console.error('MCP startup failed. Check the transport, profile and permissions.');
  process.exitCode = 1;
});
