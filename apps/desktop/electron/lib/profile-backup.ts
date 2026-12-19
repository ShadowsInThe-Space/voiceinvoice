import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
  scrypt,
} from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import {
  appendFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

// Electron embeds Node 24. The workspace still targets older @types/node for unrelated packages.
type Row = Record<string, string | Uint8Array>;
type Database = {
  close(): void;
  exec(sql: string): void;
  prepare(sql: string): {
    iterate(): Iterable<Row>;
    get(): Row | undefined;
    run(...args: (string | Buffer)[]): void;
  };
};
const sqlite = process.getBuiltinModule('node:sqlite') as {
  DatabaseSync: new (file: string, options?: { readOnly: boolean }) => Database;
  backup: (db: Database, file: string) => Promise<number>;
};

const magic = Buffer.from('VI-BK-01');
const headerSize = magic.length + 16 + 12;
const tagSize = 16;
const privateWrite = { mode: 0o600, flags: 'wx' };
const folders = [
  { name: 'recordings', pattern: /^rec-[a-zA-Z0-9-]+\.(?:webm|wav|m4a|ogg|audio)$/ },
  { name: 'data/documents', pattern: /^[a-f0-9-]{36}(?:\.[\p{L}\d_-]{1,20})?$/u },
];

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid VoiceInvoice backup');
}

function keyFor(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      salt,
      32,
      { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 },
      (error, key) => {
        if (error) reject(error);
        else resolve(key);
      }
    );
  });
}

function validateDatabase(db: Database): void {
  db.exec('PRAGMA trusted_schema = OFF');
  check(db.prepare('PRAGMA integrity_check').get()?.integrity_check === 'ok');
  check(!db.prepare('PRAGMA foreign_key_check').get());
  const tables = new Set(
    Array.from(
      db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").iterate(),
      (r) => r.name
    )
  );
  for (const name of ['Customer', 'Invoice', 'InvoiceItem']) check(tables.has(name));
  if (!tables.has('FinanceLog')) return;
  const originals = new Set<string>();
  for (const row of db.prepare('SELECT digest,content FROM FinanceSource').iterate()) {
    check(
      typeof row.digest === 'string' &&
        createHash('sha256').update(row.content).digest('hex') === row.digest
    );
    originals.add(row.digest);
  }
  let head = '';
  for (const row of db.prepare('SELECT payload,digest FROM FinanceLog ORDER BY seq').iterate()) {
    check(typeof row.payload === 'string');
    head = createHash('sha256')
      .update(head + row.payload)
      .digest('hex');
    check(head === row.digest);
    const { doc } = JSON.parse(row.payload);
    check(originals.has(doc.digest));
    for (const file of doc.exports ?? []) check(originals.has(file.digest));
  }
  check(
    head === (db.prepare("SELECT value FROM FinanceOption WHERE id='head'").get()?.value ?? '')
  );
}

async function collectAssets(db: Database, dir: string): Promise<void> {
  db.exec('CREATE TABLE BackupAsset(folder TEXT,name TEXT,bytes BLOB,PRIMARY KEY(folder,name))');
  const insert = db.prepare('INSERT INTO BackupAsset VALUES (?,?,?)');
  for (const folder of folders) {
    const path = join(dir, folder.name);
    const meta = await lstat(path).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
      return undefined;
    });
    if (!meta) continue;
    check(meta.isDirectory());
    for (const name of await readdir(path)) {
      if (!folder.pattern.test(name)) continue;
      const file = join(path, name);
      const info = await lstat(file);
      check(info.isFile() && info.nlink === 1 && info.size <= 67108864);
      const bytes = await readFile(file);
      check(bytes.length === info.size);
      insert.run(folder.name, name, bytes);
    }
  }
}

async function snapshot(dir: string, file: string): Promise<void> {
  const path = join(dir, 'data', 'voiceinvoice.db');
  check((await lstat(path)).isFile());
  const source = new sqlite.DatabaseSync(path, { readOnly: true });
  try {
    await sqlite.backup(source, file);
  } finally {
    source.close();
  }
  const db = new sqlite.DatabaseSync(file);
  try {
    db.exec('PRAGMA journal_mode=DELETE');
    validateDatabase(db);
    await collectAssets(db, dir);
  } finally {
    db.close();
  }
}

async function decrypt(input: string, output: string, password: string): Promise<void> {
  const file = await open(input, 'r');
  try {
    const { size } = await file.stat();
    check(size > headerSize + tagSize);
    const header = Buffer.alloc(headerSize);
    const tag = Buffer.alloc(tagSize);
    await file.read(header, 0, headerSize, 0);
    check(header.subarray(0, magic.length).equals(magic));
    await file.read(tag, 0, tagSize, size - tagSize);
    const key = await keyFor(password, header.subarray(magic.length, magic.length + 16));
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(-12));
      decipher.setAAD(header);
      decipher.setAuthTag(tag);
      await pipeline(
        file.createReadStream({ start: headerSize, end: size - tagSize - 1, autoClose: false }),
        decipher,
        createWriteStream(output, privateWrite)
      );
    } finally {
      key.fill(0);
    }
  } finally {
    await file.close();
  }
}

async function hashFile(file: string): Promise<string> {
  const sum = createHash('sha256');
  for await (const chunk of createReadStream(file)) sum.update(chunk);
  return sum.digest('hex');
}

/**
 * Stage an online SQLite snapshot, encrypt it and decrypt once for byte-for-byte verification.
 * @param profile - Isolated application directory.
 * @param directory - User-selected backup destination.
 * @param password - Recovery passphrase held in memory.
 * @returns Generated file path in the chosen directory.
 */
export async function secureBackup(
  profile: string,
  directory: string,
  password: string
): Promise<string> {
  const temp = await mkdtemp(join(profile, '.snapshot-'));
  const file = join(temp, 'copy.db');
  const target = join(
    directory,
    'VoiceInvoice-' + new Date().toISOString().slice(0, 10) + '-' + randomUUID() + '.vib'
  );
  const part = target + '.part';
  try {
    await snapshot(profile, file);
    const salt = randomBytes(16),
      iv = randomBytes(12);
    const header = Buffer.concat([magic, salt, iv]);
    const key = await keyFor(password, salt);
    try {
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(header);
      await writeFile(part, header, { mode: 0o600, flag: 'wx' });
      await pipeline(createReadStream(file), cipher, createWriteStream(part, { flags: 'a' }));
      await appendFile(part, cipher.getAuthTag(), { flush: true });
    } finally {
      key.fill(0);
    }
    const digest = await hashFile(file);
    await rm(file);
    await decrypt(part, file, password);
    check((await hashFile(file)) === digest);
    await rename(part, target);
    return target;
  } finally {
    await rm(temp, { recursive: true, force: true });
    await rm(part, { force: true });
  }
}

/**
 * Authenticate the complete backup before any SQLite reads or file extraction.
 * @param input - File chosen in a native open dialog.
 * @param profile - Newly created, unpublished profile. Existing databases cannot be overwritten.
 * @param password - Recovery passphrase.
 */
export async function unpackBackup(
  input: string,
  profile: string,
  password: string
): Promise<void> {
  const data = join(profile, 'data');
  await mkdir(data, { recursive: true, mode: 0o700 });
  check(!(await readdir(data)).length);
  const temp = await mkdtemp(join(profile, '.restore-'));
  const file = join(temp, 'restore.db');
  try {
    await decrypt(input, file, password);
    const db = new sqlite.DatabaseSync(file);
    try {
      validateDatabase(db);
      for (const row of db.prepare('SELECT folder,name,bytes FROM BackupAsset').iterate()) {
        const folder = folders.find((f) => f.name === row.folder);
        check(folder && typeof row.name === 'string' && folder.pattern.test(row.name));
        check(row.bytes instanceof Uint8Array && row.bytes.length <= 67108864);
        const dir = join(profile, folder.name);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await writeFile(join(dir, row.name), row.bytes, { flag: 'wx', mode: 0o600 });
      }
      db.exec('DROP TABLE BackupAsset;VACUUM');
    } finally {
      db.close();
    }
    await rename(file, join(data, 'voiceinvoice.db'));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
