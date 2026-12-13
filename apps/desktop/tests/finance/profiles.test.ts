// @vitest-environment node
import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  mkdirSync,
  existsSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { beforeEach, afterEach, it, expect } from 'vitest';
import { secureBackup, unpackBackup } from '../../electron/lib/profile-backup';
import { profileCommand, openProfiles, serverEnvironment } from '../../electron/lib/profiles';
import { DatabaseSync } from 'node:sqlite';

let root: string, db: DatabaseSync, seed: string;
const pass = 'Synthetic only • passphrase 2026';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vi-profile-test-'));
  mkdirSync(join(root, 'data'));
  seed = join(root, 'data', 'voiceinvoice.db');
  db = new DatabaseSync(seed);
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE Customer(id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE Invoice(id TEXT PRIMARY KEY, total REAL);
    CREATE TABLE InvoiceItem(id TEXT PRIMARY KEY);
    CREATE TABLE FinanceSource(digest TEXT,content BLOB);
    CREATE TABLE FinanceOption(id TEXT,value TEXT);
    CREATE TABLE FinanceLog(seq INTEGER,payload TEXT,digest TEXT);
    INSERT INTO Customer VALUES('demo','Fiktive Firma 4711');
    INSERT INTO Invoice VALUES('demo',119.00);
  `);
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

it('keeps the active DB stable until restart and never silently falls back to default', async () => {
  const store = openProfiles(root);
  expect(store.directory).toBe(root);
  expect(store.list().active).toBe('default');
  const id = await store.create('Zweiter Betrieb', async (file) => {
    writeFileSync(file, 'seed');
  });
  expect(store.list().next).toBe('default');
  expect(() => store.choose('../outside')).toThrow();
  store.choose(id);
  expect(store.list().active).toBe('default');
  const newlyOpened = openProfiles(root);
  expect(newlyOpened.list().active).toBe(id);
  expect(newlyOpened.directory).not.toBe(root);
  await expect(store.create('zweiter Betrieb', async () => {})).rejects.toThrow();
  await expect(
    store.create('Defekt', async () => {
      throw new Error('test');
    })
  ).rejects.toThrow();
  expect(store.list().tenants).toHaveLength(2);
  rmSync(join(newlyOpened.directory, 'data', 'voiceinvoice.db'));
  expect(() => openProfiles(root)).toThrow();
  newlyOpened.choose('default');
  expect(openProfiles(root).directory).toBe(root);
});
it('prevents assigning a tenant through the environment and strips global webhook credentials', () => {
  const env = {
    DATABASE_URL: 'file:other',
    VOICEINVOICE_PROFILE_ID: 'other',
    N8N_INGEST_WEBHOOK: 'private',
    NEOBOX_BASE_URL: 'https://demo.invalid/v1',
    SUPABASE_URL: 'secret',
    NEOBOX_EMBEDDING_MODEL: 'shared',
  };
  expect(serverEnvironment(env, 'default', 'file:current')).toMatchObject({
    VOICEINVOICE_PROFILE_ID: 'default',
    DATABASE_URL: 'file:current',
    N8N_INGEST_WEBHOOK: 'private',
  });
  expect(serverEnvironment(env, 'new-id', 'file:active')).toEqual({
    VOICEINVOICE_PROFILE_ID: 'new-id',
    DATABASE_URL: 'file:active',
    NEOBOX_BASE_URL: env.NEOBOX_BASE_URL,
  });
  const credentials = JSON.stringify({ default: 'reserved', 'new-id': { bank: 'test' } });
  expect(
    serverEnvironment({ VOICEINVOICE_CONNECTIONS: credentials }, 'new-id', 'db')
      .VOICEINVOICE_CONNECTIONS
  ).toBe(JSON.stringify({ 'new-id': { bank: 'test' } }));
  expect(
    serverEnvironment({ VOICEINVOICE_CONNECTIONS: 'bad' }, 'new-id', 'db').VOICEINVOICE_CONNECTIONS
  ).toBeUndefined();
  for (const cmd of [
    { type: 'restore', label: 'X', password: 'short' },
    { type: 'choose', id: '../file' },
    { type: 'backup', password: pass, path: 'out' },
    { type: 'create', label: '   ' },
  ])
    expect(profileCommand.safeParse(cmd).success).toBe(false);
});
it('encrypts a WAL snapshot, verifies archived documents and safely restores an independent copy', async () => {
  const bytes = Buffer.from('DEMO-ORIGINAL');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const payload = JSON.stringify({ doc: { digest } });
  const head = createHash('sha256').update(payload).digest('hex');
  db.prepare('INSERT INTO FinanceSource VALUES(?,?)').run(digest, bytes);
  db.prepare('INSERT INTO FinanceLog VALUES(1,?,?)').run(payload, head);
  db.prepare("INSERT INTO FinanceOption VALUES('head',?)").run(head);
  for (const [dir, file] of [
    ['recordings', 'rec-abc.webm'],
    ['data/documents', 'a9e3f71f-2012-43fa-bae1-b7d86d195854.pdf'],
  ]) {
    mkdirSync(join(root, dir));
    writeFileSync(join(root, dir, file), bytes);
  }
  const file = await secureBackup(root, root, pass);
  const content = readFileSync(file);
  expect(content.includes(Buffer.from('SQLite format'))).toBe(false);
  expect(content.includes(bytes)).toBe(false);
  db.exec('DELETE FROM Customer');
  const target = join(root, 'restored');
  await unpackBackup(file, target, pass);
  const copy = new DatabaseSync(join(target, 'data', 'voiceinvoice.db'), { readOnly: true });
  try {
    expect(copy.prepare('SELECT name FROM Customer').get()?.name).toBe('Fiktive Firma 4711');
    expect(readFileSync(join(target, 'recordings', 'rec-abc.webm'))).toEqual(bytes);
    expect(
      readFileSync(join(target, 'data', 'documents', 'a9e3f71f-2012-43fa-bae1-b7d86d195854.pdf'))
    ).toEqual(bytes);
  } finally {
    copy.close();
  }
  await expect(unpackBackup(file, join(root, 'bad-pass'), pass + 'x')).rejects.toThrow();
  expect(existsSync(join(root, 'bad-pass', 'data', 'voiceinvoice.db'))).toBe(false);
  content[60] ^= 1;
  writeFileSync(file, content);
  await expect(unpackBackup(file, join(root, 'bad-bytes'), pass)).rejects.toThrow();
  expect(existsSync(join(root, 'bad-bytes', 'data', 'voiceinvoice.db'))).toBe(false);
  db.exec("UPDATE FinanceSource SET content=x'00'");
  await expect(secureBackup(root, root, pass)).rejects.toThrow();
  expect(readdirSync(root).filter((name) => name.endsWith('.vib'))).toHaveLength(1);
}, 30000);
it('fails closed on malformed archives, aliased files and unexpected schemas', async () => {
  const fake = join(root, 'bad.vib');
  writeFileSync(fake, 'x');
  await expect(unpackBackup(fake, join(root, 'other'), pass)).rejects.toThrow();
  if (process.platform !== 'win32') {
    mkdirSync(join(root, 'recordings'));
    symlinkSync(seed, join(root, 'recordings', 'rec-a.webm'));
    await expect(secureBackup(root, root, pass)).rejects.toThrow();
    rmSync(join(root, 'recordings'), { recursive: true });
  }
  db.exec('DROP TABLE InvoiceItem');
  await expect(secureBackup(root, root, pass)).rejects.toThrow();
});
