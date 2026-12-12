import { afterAll, beforeAll, expect, it } from 'vitest';
import { generateKeyPair, SignJWT } from 'jose';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { accessFrom, authenticate, oauthFrom, type OAuth } from '../src/access.js';
import { httpServer } from '../src/http.js';

const { publicKey, privateKey } = await generateKeyPair('ES256');
const oauth: OAuth = {
  resource: 'https://mcp.example.invalid/mcp',
  issuer: 'https://issuer.example.invalid',
  keys: async () => publicKey,
};
const access = accessFrom({ MCP_TENANT: 'alpha', MCP_TRANSPORT: 'http' });
const http = httpServer(oauth, access);
let url: string;
let bearer: string;
async function token(extra: Record<string, unknown> = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return (
    'Bearer ' +
    (await new SignJWT({
      sub: 'local-agent',
      aud: oauth.resource,
      iss: oauth.issuer,
      tenant_id: 'alpha',
      scope: 'finance:calculate invoices:draft',
      iat: now,
      exp: now + 60,
      ...extra,
    })
      .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt' })
      .sign(privateKey))
  );
}
beforeAll(async () => {
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const address = http.address();
  if (!address || typeof address === 'string') throw new Error('No listener');
  url = 'http://127.0.0.1:' + address.port;
  oauth.resource = 'https://127.0.0.1:' + address.port + '/mcp';
  bearer = await token();
});
afterAll(() => {
  http.close();
  http.closeAllConnections();
});

it('fails closed for missing tenant, missing profile, unsafe OAuth URLs and unknown scopes', () => {
  expect(accessFrom({})).toEqual({ tenant: 'local', allowed: ['finance:calculate'] });
  expect(() => accessFrom({ MCP_SCOPES: 'admin' })).toThrow();
  expect(() => accessFrom({ MCP_DATABASE_PATH: '/tmp/example' })).toThrow();
  expect(() => accessFrom({ MCP_SCOPES: 'invoices:draft' })).toThrow();
  expect(() => accessFrom({ MCP_TRANSPORT: 'http' })).toThrow();
  const env = {
    MCP_RESOURCE: oauth.resource,
    MCP_ISSUER: oauth.issuer,
    MCP_JWKS_URL: oauth.issuer + '/jwks',
  };
  expect(oauthFrom(env).resource).toBe(oauth.resource);
  expect(() => oauthFrom({ ...env, MCP_JWKS_URL: 'http://example.invalid' })).toThrow();
  expect(() => oauthFrom({ ...env, MCP_RESOURCE: oauth.issuer })).toThrow();
  expect(() => oauthFrom({})).toThrow();
});

it('rejects bearer tokens for other tenants, recipients, issuers or lifetimes', async () => {
  for (const payload of [
    { tenant_id: 'beta' },
    { aud: 'other' },
    { iss: 'other' },
    { exp: 1 },
    { exp: Math.floor(Date.now() / 1000) + 3600 },
    { scope: 4 },
    { exp: undefined },
    { sub: '  ' },
  ]) {
    await expect(authenticate(await token(payload), oauth, access)).rejects.toThrow();
  }
  expect((await authenticate(bearer, oauth, access)).scopes).toEqual(['finance:calculate']);
});

it('rejects a token signed by a different key', async () => {
  const other = await generateKeyPair('ES256');
  const untrusted: OAuth = { ...oauth, keys: async () => other.publicKey };
  await expect(authenticate(bearer, untrusted, access)).rejects.toThrow();
});

async function request(
  path: string,
  method: string,
  authorization?: string,
  body?: string,
  origin?: string
): Promise<Response> {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (authorization) headers.set('authorization', authorization);
  if (origin) headers.set('origin', origin);
  return fetch(url + path, { method, headers, ...(body === undefined ? {} : { body }) });
}

it('advertises protected resource metadata and rejects invalid requests', async () => {
  const discovery = await request('/.well-known/oauth-protected-resource/mcp', 'GET');
  expect(await discovery.json()).toMatchObject({
    resource: oauth.resource,
    authorization_servers: [oauth.issuer],
  });
  expect((await request('/mcp', 'GET')).status).toBe(405);
  expect((await request('/other', 'POST')).status).toBe(404);
  expect((await request('/mcp', 'POST')).status).toBe(401);
  expect((await request('/mcp', 'POST', bearer, '{}', 'https://other.invalid')).status).toBe(403);
  expect((await request('/mcp', 'POST', await token({ scope: 'invoices:draft' }))).status).toBe(
    403
  );
  expect((await request('/mcp', 'POST', bearer, '{')).status).toBe(400);
  expect((await request('/mcp', 'POST', bearer, 'x'.repeat(140000))).status).toBe(413);
  expect(
    (await fetch(url + '/mcp', { method: 'POST', headers: { authorization: bearer } })).status
  ).toBe(415);
});
it('negotiates real stateless Streamable HTTP and calls a scoped tool', async () => {
  const client = new Client({ name: 'fixture', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(url + '/mcp'), {
    requestInit: { headers: { authorization: bearer } },
  });
  await client.connect(transport);
  expect((await client.listTools()).tools).toHaveLength(3);
  const result = await client.callTool({
    name: 'finance_calculate_vat',
    arguments: { taxRate: '19', net: '160' },
  });
  expect(result.structuredContent).toMatchObject({ total: '190.40' });
  await client.close();
});
