import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { fingerprint } from './invoices.js';
import { scopes, type Scope, type Principal } from './server.js';

/** Host configuration. A database belongs to exactly one configured tenant. */
export interface Access {
  tenant: string;
  allowed: Scope[];
}

/**
 * Restrict available capabilities to a validated administrator-defined ceiling.
 * @param env - Process environment, never request parameters.
 * @returns The fixed tenant and allowed capabilities.
 */
export function accessFrom(env: NodeJS.ProcessEnv): Access {
  const allowed = (env.MCP_SCOPES ?? 'finance:calculate').split(/\s+/);
  if (!allowed.every((scope): scope is Scope => scopes.some((value) => value === scope)))
    throw new Error('Invalid scopes');
  const tenant = env.MCP_TENANT;
  if (!tenant && (env.MCP_DATABASE_PATH || env.MCP_TRANSPORT === 'http'))
    throw new Error('Missing tenant');
  if (allowed.some((scope) => scope !== 'finance:calculate') && !env.MCP_DATABASE_PATH)
    throw new Error('Missing profile');
  return { tenant: tenant ?? 'local', allowed };
}

/** OAuth resource server configuration, independent of user-supplied token claims. */
export interface OAuth {
  issuer: string;
  resource: string;
  keys: JWTVerifyGetKey;
}

/**
 * Read the pinned authorization server and protected resource URLs.
 * @param env - Administrator supplied settings.
 * @returns HTTPS configuration for stateless JWT verification.
 */
export function oauthFrom(env: NodeJS.ProcessEnv): OAuth {
  function https(value?: string): string {
    if (!value) throw new Error('Missing OAuth URL');
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
      throw new Error('Invalid OAuth URL');
    return value;
  }
  const resource = https(env.MCP_RESOURCE);
  if (new URL(resource).pathname !== '/mcp') throw new Error('Expected /mcp');
  return {
    resource,
    issuer: https(env.MCP_ISSUER),
    keys: createRemoteJWKSet(new URL(https(env.MCP_JWKS_URL))),
  };
}

/**
 * Accept short-lived access tokens with an explicit audience, tenant and tool scopes.
 * @param authorization - HTTP bearer header.
 * @param oauth - Trusted issuer, resource and key set.
 * @param access - Host's maximum permissions.
 * @returns An isolated principal. A token without effective scopes grants no tools.
 */
export async function authenticate(
  authorization: string | undefined,
  oauth: OAuth,
  access: Access
): Promise<Principal> {
  const match = authorization?.match(/^Bearer (\S+)$/i);
  if (!match) throw new Error('Missing bearer');
  const { payload } = await jwtVerify(match[1], oauth.keys, {
    algorithms: ['RS256', 'ES256'],
    typ: 'at+jwt',
    issuer: oauth.issuer,
    audience: oauth.resource,
    requiredClaims: ['sub', 'exp', 'iat', 'tenant_id', 'scope'],
    maxTokenAge: 900,
  });
  if (
    typeof payload.sub !== 'string' ||
    !payload.sub.trim() ||
    payload.tenant_id !== access.tenant ||
    typeof payload.scope !== 'string' ||
    typeof payload.exp !== 'number' ||
    typeof payload.iat !== 'number' ||
    payload.exp - payload.iat > 900
  )
    throw new Error('Invalid claims');
  const granted = payload.scope.split(' ');
  return {
    actor: fingerprint(access.tenant, payload.sub),
    scopes: access.allowed.filter((scope) => granted.includes(scope)),
  };
}
