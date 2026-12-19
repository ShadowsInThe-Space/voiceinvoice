import { z } from 'zod';

export type Pull = {
  imported: number;
  skipped: number;
  cursor: string;
  signal: AbortSignal;
};
export const secret = z.string().min(1).max(8192);

/**
 * Fetch a bounded provider response without forwarding credentials via redirects.
 * @param url - Fixed provider URL or validated pagination link.
 * @param authorization - Provider bearer token or a POST body for token issuance.
 * @param signal - Time budget shared by the batch.
 * @param limit - Maximum bytes after decompression.
 * @returns The raw response bytes.
 */
export async function readProvider(
  url: string,
  authorization: string | URLSearchParams | { secret_id: string; secret_key: string },
  signal: AbortSignal,
  limit: number
): Promise<Buffer> {
  const init: RequestInit =
    typeof authorization === 'string'
      ? {
          method: 'GET',
          headers: {
            Authorization: 'Bearer ' + authorization,
            ...(url.startsWith('https://graph.microsoft.com/')
              ? { Prefer: 'odata.maxpagesize=10' }
              : {}),
          },
        }
      : authorization instanceof URLSearchParams
        ? { method: 'POST', body: authorization }
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(authorization),
          };
  const response = await fetch(url, {
    ...init,
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw new Error('Remote request failed');
  }
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return Buffer.concat(parts, size);
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new Error('Response too large');
    }
    parts.push(value);
  }
}

/**
 * Decode a bounded response and discard fields outside the provider schema.
 * @param schema - Allowed provider response.
 * @param args - URL, credentials, time and size budget.
 * @returns Validated subset of the response.
 */
export async function providerJson<T>(
  schema: z.ZodType<T>,
  ...args: Parameters<typeof readProvider>
): Promise<T> {
  return schema.parse(JSON.parse((await readProvider(...args)).toString('utf8')));
}
