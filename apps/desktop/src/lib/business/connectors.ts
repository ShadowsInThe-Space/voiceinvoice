import { z } from 'zod';
import { control } from '../server/agents';
import { hash, option } from '../finance/journal';
import { FinanceError, requireThat } from '../finance/model';
import { transaction } from '../finance/service';
import { mailbox, pullMail } from './connectors-mail';
import { account, pullBank } from './connectors-bank';
import type { Pull } from './connectors-http';

const source = z.enum(['mail', 'bank']);
type Source = z.infer<typeof source>;
export const connectorAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('poll') }),
  z.strictObject({ action: z.literal('schedule'), source, enabled: z.boolean() }),
  z.strictObject({ action: z.literal('sync'), source }),
  z.strictObject({ action: z.literal('reset'), source }),
]);
type Action = z.infer<typeof connectorAction>;
const checkpoint = z.strictObject({
  enabled: z.boolean(),
  last: z.int().nonnegative(),
  imported: z.int().nonnegative(),
  skipped: z.int().nonnegative(),
  failed: z.boolean(),
  cursor: z.string().max(16384),
});
const publicStatus = checkpoint.omit({ cursor: true }).strip();
const initial = { enabled: false, last: 0, imported: 0, skipped: 0, failed: false, cursor: '' };
export type Status = Omit<z.infer<typeof checkpoint>, 'cursor'> & { configured: boolean };
export type Statuses = Record<Source, Status>;

type Connection = { key: string; pull: (p: Pull) => Promise<void> };
function connections(): Partial<Record<Source, Connection>> {
  const profile = process.env.VOICEINVOICE_PROFILE_ID ?? 'default';
  let value: unknown;
  try {
    const all = JSON.parse(process.env.VOICEINVOICE_CONNECTIONS || '{}');
    if (!Object.hasOwn(all, profile)) return {};
    value = all[profile];
  } catch {
    return {};
  }
  const data = z
    .object({ mail: z.unknown().optional(), bank: z.unknown().optional() })
    .safeParse(value);
  if (!data.success) return {};
  const options: Partial<Record<Source, Connection>> = {};
  // The opt-in and checkpoint are tied to the source, never to a user-provided request parameter.
  const mail = mailbox.safeParse(data.data.mail);
  if (mail.success) {
    const { tenantId, clientId, mailboxId, folderId } = mail.data;
    options.mail = {
      key: 'mail:' + hash(JSON.stringify([profile, tenantId, clientId, mailboxId, folderId])),
      pull: (p): Promise<void> => pullMail(mail.data, p),
    };
  }
  const bank = account.safeParse(data.data.bank);
  if (bank.success) {
    options.bank = {
      key: 'bank:' + hash(JSON.stringify([profile, bank.data.accountId])),
      pull: (p): Promise<void> => pullBank(bank.data, p),
    };
  }
  return options;
}

async function processSource(
  name: Source,
  connection: Connection | undefined,
  action: Action | undefined
): Promise<Status> {
  if (!connection) {
    if (action && action.action !== 'poll')
      throw new FinanceError('Quelle für diesen Mandanten nicht eingerichtet.');
    return { ...publicStatus.parse(initial), configured: false };
  }
  const { key, pull } = connection;
  const record = await transaction((tx) => tx.financeOption.findUnique({ where: { id: key } }));
  const state = record ? checkpoint.parse(JSON.parse(record.value)) : { ...initial };
  const interval = (name === 'mail' ? 15 : 720) * 60_000;
  const due = state.enabled && Date.now() - state.last >= interval;
  if (action && (action.action !== 'poll' || due)) {
    if (action.action === 'schedule') state.enabled = action.enabled;
    else if (action.action === 'reset') Object.assign(state, initial);
    else {
      const scope = name === 'mail' ? 'search' : 'invoices:lookup';
      const pending: Pull = {
        imported: 0,
        skipped: 0,
        cursor: state.cursor,
        signal: AbortSignal.timeout(60000),
      };
      try {
        await control.run({ actor: name + '-import', scopes: [scope] }, scope, name + '_sync', () =>
          pull(pending)
        );
        state.failed = false;
      } catch {
        state.failed = true;
      }
      state.cursor = pending.cursor;
      state.imported = pending.imported;
      state.skipped = pending.skipped;
      state.last = Date.now();
    }
    await transaction((tx) => option(tx, key, JSON.stringify(state)));
  }
  return { ...publicStatus.parse(state), configured: true };
}

// One standalone desktop server per profile. Serialize polls and user clicks so a
// background run cannot overwrite the latest schedule preference or checkpoint.
let busy = false;
/**
 * Read connector state or run an explicitly requested or scheduled import.
 * @param action - A validated command. Omitting it is strictly read-only.
 * @returns Counts and scheduling flags with credentials and cursors omitted.
 */
export async function connectors(action?: Action): Promise<Statuses> {
  if (action) {
    requireThat(!busy, 'Ein Abruf läuft bereits. Bitte kurz warten.');
    busy = true;
  }
  try {
    const configured = connections();
    const selected = (name: Source): Action | undefined =>
      action && (action.action === 'poll' || action.source === name) ? action : undefined;
    const mail = await processSource('mail', configured.mail, selected('mail'));
    const bank = await processSource('bank', configured.bank, selected('bank'));
    return { mail, bank };
  } finally {
    if (action) busy = false;
  }
}
