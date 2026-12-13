import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const id = z.union([z.literal('default'), z.uuid()]);
const label = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine((v) => !/[\p{Cc}\p{Cf}]/u.test(v));
const password = z
  .string()
  .min(14)
  .max(512)
  .refine((v) => v.trim().length >= 14);
const tenant = z.strictObject({ id, label });
const catalog = z.strictObject({ next: id, tenants: z.array(tenant).min(1).max(500) });

export const profileCommand = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('status') }),
  z.strictObject({ type: z.literal('create'), label }),
  z.strictObject({ type: z.literal('choose'), id }),
  z.strictObject({ type: z.literal('backup'), password }),
  z.strictObject({ type: z.literal('restore'), password, label }),
  z.strictObject({ type: z.literal('schedule'), password }),
  z.strictObject({ type: z.literal('disable') }),
]);

export type ProfileCommand = z.infer<typeof profileCommand>;
export type ProfileList = z.infer<typeof catalog> & { active: string };
export type ProfileStatus = ProfileList & {
  automatic: boolean;
  secure: boolean;
  failed: boolean;
  last: string | null;
};
export type ProfileResult = { state?: ProfileStatus; message?: string; error?: string };

function ensureDirectory(dir: string): void {
  if (!existsSync(dir)) mkdirSync(dir, { mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw new Error('Invalid profile directory');
}

/**
 * Publish a private settings file only after the entire update has been written.
 * @param path - Destination inside the user's application directory.
 * @param data - Validated catalog or keychain-wrapped schedule.
 */
export function savePrivate(path: string, data: string | Buffer): void {
  const tmp = path + '-' + randomUUID() + '.tmp';
  try {
    writeFileSync(tmp, data, { flag: 'wx', mode: 0o600, flush: true });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

function assertDatabase(dir: string): void {
  const data = join(dir, 'data');
  const db = lstatSync(join(data, 'voiceinvoice.db'));
  if (
    !lstatSync(dir).isDirectory() ||
    !lstatSync(data).isDirectory() ||
    !db.isFile() ||
    db.nlink !== 1 ||
    !db.size
  )
    throw new Error('Invalid profile database');
}

type ProfileStore = {
  directory: string;
  list: () => ProfileList;
  choose: (requested: string) => void;
  create: (
    name: string,
    seed: (file: string, directory: string) => Promise<void>
  ) => Promise<string>;
};

/**
 * Resolve exactly one immutable active profile per process, before any Chromium session is opened.
 * @param root - Original userData location of the existing installation.
 * @returns The selected profile directory and catalog operations for future starts.
 */
export function openProfiles(root: string): ProfileStore {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const index = join(root, 'companies.json');
  const base = join(root, 'companies');
  ensureDirectory(base);
  let entries = catalog.parse(
    existsSync(index)
      ? JSON.parse(readFileSync(index, 'utf8'))
      : { next: 'default', tenants: [{ id: 'default', label: 'Hauptmandant' }] }
  );
  const ids = new Set(entries.tenants.map((t) => t.id));
  if (!ids.has('default') || !ids.has(entries.next) || ids.size !== entries.tenants.length)
    throw new Error('Invalid profile selection');
  const active = entries.next;
  const directory = active === 'default' ? root : join(base, active);
  if (active !== 'default') assertDatabase(directory);

  function update(data: z.infer<typeof catalog>): void {
    const next = catalog.parse(data);
    savePrivate(index, JSON.stringify(next));
    entries = next;
  }
  return {
    directory,
    list: () => ({ ...entries, active }),
    choose(requested): void {
      if (!entries.tenants.some((t) => t.id === requested)) throw new Error('Unknown profile');
      if (requested !== 'default') assertDatabase(join(base, requested));
      update({ ...entries, next: requested });
    },
    async create(name, seed): Promise<string> {
      const parsed = label.parse(name);
      if (
        entries.tenants.some(
          (t) => t.label.localeCompare(parsed, 'de', { sensitivity: 'accent' }) === 0
        )
      )
        throw new Error('Duplicate company');
      const key = randomUUID();
      const dir = join(base, key);
      mkdirSync(dir, { mode: 0o700 });
      try {
        const data = join(dir, 'data');
        mkdirSync(data, { mode: 0o700 });
        await seed(join(data, 'voiceinvoice.db'), dir);
        assertDatabase(dir);
        update({ ...entries, tenants: [...entries.tenants, { id: key, label: parsed }] });
        return key;
      } catch (error) {
        rmSync(dir, { recursive: true, force: true });
        throw error;
      }
    },
  };
}

/**
 * Never inherit another profile's DB or global document/sync destinations in a new tenant.
 * @param env - Host environment.
 * @param active - Selected profile key.
 * @param database - Database URL computed from the selected directory.
 * @returns Child environment pinned to that profile.
 */
export function serverEnvironment(
  env: NodeJS.ProcessEnv,
  active: string,
  database: string
): NodeJS.ProcessEnv {
  const result = { ...env };
  for (const key of Object.keys(result)) {
    if (/^VOICEINVOICE_CONNECTIONS$/i.test(key)) {
      delete result[key];
      try {
        const map = JSON.parse(env[key] ?? '{}');
        if (map && typeof map === 'object' && !Array.isArray(map) && Object.hasOwn(map, active))
          result.VOICEINVOICE_CONNECTIONS = JSON.stringify({ [active]: map[active] });
      } catch {
        // Malformed credentials disable sync. Do not copy the master list as a fallback.
      }
    }
    if (
      /^(?:DATABASE_URL|VOICEINVOICE_PROFILE_ID)$/i.test(key) ||
      (active !== 'default' &&
        /^(?:(?:NEXT_PUBLIC_)?(?:SUPABASE_|N8N_)|NEOBOX_EMBEDDING_MODEL|VOICEINVOICE_SYNC_|SYNC_|TENANT_ID)/i.test(
          key
        ))
    )
      delete result[key];
  }
  return { ...result, VOICEINVOICE_PROFILE_ID: active, DATABASE_URL: database };
}
