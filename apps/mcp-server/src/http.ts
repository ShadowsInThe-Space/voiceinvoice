import {
  createServer as createHttpServer,
  type Server as HttpServer,
  type IncomingMessage,
} from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { authenticate, type OAuth, type Access } from './access.js';
import { type DesktopInvoices } from './invoices.js';
import { createServer } from './server.js';

const metadataPath = '/.well-known/oauth-protected-resource/mcp';

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 128 * 1024) throw new RangeError();
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/**
 * Serve stateless MCP POST requests behind an HTTPS reverse proxy preserving Host.
 * @param oauth - Public resource and authorization server configuration.
 * @param access - Fixed tenant and permission ceiling.
 * @param db - Desktop storage for this tenant only.
 * @returns An unbound HTTP server. GET event streams and sessions are not enabled.
 */
export function httpServer(oauth: OAuth, access: Access, db?: DesktopInvoices): HttpServer {
  return createHttpServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    const resource = new URL(oauth.resource);
    res.setHeader('Cache-Control', 'no-store');
    if (
      req.headers.host !== resource.host ||
      (req.headers.origin !== undefined && req.headers.origin !== resource.origin)
    ) {
      res.writeHead(403).end();
      return;
    }
    if (req.method === 'GET' && req.url === metadataPath) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          resource: oauth.resource,
          authorization_servers: [oauth.issuer],
          scopes_supported: access.allowed,
          bearer_methods_supported: ['header'],
        })
      );
      return;
    }
    if (req.url !== '/mcp') {
      res.writeHead(404).end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    const principal = await authenticate(req.headers.authorization, oauth, access).catch(
      () => null
    );
    if (!principal) {
      res
        .writeHead(401, {
          'WWW-Authenticate': 'Bearer resource_metadata="' + resource.origin + metadataPath + '"',
        })
        .end();
      return;
    }
    if (!principal.scopes.length) {
      res.writeHead(403).end();
      return;
    }
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
      res.writeHead(415).end();
      return;
    }
    let body;
    try {
      body = await readJson(req);
    } catch (error) {
      res.writeHead(error instanceof RangeError ? 413 : 400, { Connection: 'close' }).end();
      return;
    }
    const server = createServer(principal, db);
    try {
      const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    } finally {
      await server.close();
    }
  });
}
