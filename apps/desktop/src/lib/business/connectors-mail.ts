import { z } from 'zod';
import { hash, snapshot } from '../finance/journal';
import { receive } from '../finance/operations';
import { prepareReceipt, transaction } from '../finance/service';
import { providerJson, readProvider, secret, type Pull } from './connectors-http';

const graphId = z.string().regex(/^[A-Za-z0-9_+=/-]{1,2048}$/);
export const mailbox = z.strictObject({
  tenantId: z.guid(),
  clientId: z.guid(),
  clientSecret: secret,
  mailboxId: z.guid(),
  folderId: graphId,
});
const messagePage = z.object({
  value: z
    .array(
      z.object({
        id: graphId,
        hasAttachments: z.boolean().optional(),
        '@removed': z.unknown().optional(),
      })
    )
    .max(100),
  '@odata.deltaLink': z.string().optional(),
  '@odata.nextLink': z.string().optional(),
});
const filePage = z.object({
  value: z
    .array(
      z.object({
        id: graphId,
        name: z.string(),
        size: z.int().nonnegative(),
        isInline: z.boolean(),
        '@odata.type': z.string(),
      })
    )
    .max(100),
  '@odata.nextLink': z.string().optional(),
});

function checkedLink(url: string, endpoint: string): string {
  const parsed = new URL(url);
  // Graph can spell folder keys as /mailFolders('id') or /mailFolders/id.
  // Never reuse a host, path or credentials from the remote response.
  const path = parsed.pathname.replace(/\('([^']+)'\)/g, '/$1');
  if (
    url.length > 16384 ||
    parsed.origin + path !== endpoint ||
    parsed.username ||
    parsed.password ||
    parsed.hash
  )
    throw new Error('Unexpected Graph link');
  return endpoint + parsed.search;
}

function formatOf(name: string): 'xml' | 'png' | 'pdf' | 'jpg' | undefined {
  const ext = name.toLowerCase().split('.').pop();
  if (ext === 'jpeg') return 'jpg';
  if (ext === 'xml' || ext === 'png' || ext === 'pdf' || ext === 'jpg') return ext;
  return undefined;
}

async function ingestFiles(endpoint: string, token: string, pull: Pull): Promise<void> {
  let url: string | undefined = endpoint + '?$select=id,name,size,isInline';
  for (let i = 0; url; i++) {
    if (i >= 5) throw new Error('Too many attachment pages');
    const files: z.infer<typeof filePage> = await providerJson(
      filePage,
      checkedLink(url, endpoint),
      token,
      pull.signal,
      512000
    );
    for (const item of files.value) {
      if (item.isInline) continue;
      const format = formatOf(item.name);
      if (
        !format ||
        item.size > 8388608 ||
        item['@odata.type'] !== '#microsoft.graph.fileAttachment'
      ) {
        pull.skipped++;
        continue;
      }
      const bytes = await readProvider(
        endpoint + '/' + encodeURIComponent(item.id) + '/$value',
        token,
        pull.signal,
        8388608
      );
      const digest = hash(bytes);
      if (
        await transaction((tx) =>
          tx.financeSource.findUnique({ where: { digest }, select: { digest: true } })
        )
      ) {
        pull.skipped++;
        continue;
      }
      // Isolate only parser failures. Storage errors must stop this page so
      // provider retries can resume without silently losing an attachment.
      const staged = await prepareReceipt({
        type: 'import',
        file: bytes.toString('base64'),
        format,
        vision: false,
      }).catch(() => undefined);
      if (!staged) {
        pull.skipped++;
        continue;
      }
      await transaction(async (tx) => receive(tx, await snapshot(tx), staged.data, bytes, format));
      pull.imported++;
    }
    url = files['@odata.nextLink'];
  }
}

/**
 * Process a folder delta in pages, saving only attachments for operator review.
 * @param settings - Mailbox and folder assigned to the local profile.
 * @param pull - Counts, previously confirmed checkpoint and overall deadline.
 */
export async function pullMail(settings: z.infer<typeof mailbox>, pull: Pull): Promise<void> {
  const { tenantId, clientId, clientSecret, mailboxId, folderId } = settings;
  const { access_token: token } = await providerJson(
    z.object({ access_token: secret }),
    'https://login.microsoftonline.com/' + tenantId + '/oauth2/v2.0/token',
    new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'client_credentials',
      scope: 'https://graph.microsoft.com/.default',
    }),
    pull.signal,
    64000
  );
  const base = 'https://graph.microsoft.com/v1.0/users/' + mailboxId;
  const endpoint = base + '/mailFolders/' + encodeURIComponent(folderId) + '/messages/delta';
  const since = new Date(Date.now() - 30 * 86400000).toISOString();
  let url =
    pull.cursor ||
    endpoint +
      '?$select=id,hasAttachments&$filter=receivedDateTime%20ge%20' +
      encodeURIComponent(since);
  for (let page = 0; page < 4; page++) {
    const batch = await providerJson(
      messagePage,
      checkedLink(url, endpoint),
      token,
      pull.signal,
      512000
    );
    for (const message of batch.value) {
      if (message['@removed'] || !message.hasAttachments) continue;
      await ingestFiles(
        base + '/messages/' + encodeURIComponent(message.id) + '/attachments',
        token,
        pull
      );
    }
    const next = batch['@odata.nextLink'];
    // Accept a checkpoint only after all corresponding downloads and DB writes.
    const checkpoint = next ?? batch['@odata.deltaLink'];
    if (!checkpoint) throw new Error('Missing Graph checkpoint');
    pull.cursor = checkedLink(checkpoint, endpoint);
    if (!next) break;
    url = next;
  }
}
