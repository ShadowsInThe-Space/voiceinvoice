/** Verify that a desktop build cannot pick up a developer's SQLite rows or recordings. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '../../src/generated/prisma/index.js';

const cwd = mkdtempSync(join(tmpdir(), 'invoice-package-'));
try {
  const local = join(cwd, 'prisma', 'data');
  mkdirSync(local, { recursive: true });
  copyFileSync(
    fileURLToPath(new URL('../../prisma/schema.prisma', import.meta.url)),
    join(cwd, 'prisma', 'schema.prisma')
  );
  writeFileSync(join(local, 'voiceinvoice.db'), 'synthetic local file');
  writeFileSync(join(local, 'private.webm'), 'synthetic recording');
  mkdirSync(join(cwd, '.next', 'standalone'), { recursive: true });
  execFileSync(
    process.execPath,
    [fileURLToPath(new URL('../prepare-standalone.mjs', import.meta.url))],
    { cwd }
  );
  const data = join(cwd, '.next', 'standalone', 'apps', 'desktop', 'prisma', 'data');
  assert.deepEqual(readdirSync(data), ['voiceinvoice.db']);
  const db = new PrismaClient({ datasourceUrl: 'file:' + join(data, 'voiceinvoice.db') });
  try {
    assert.equal(await db.invoice.count(), 0);
    assert.equal(await db.customer.count(), 0);
  } finally {
    await db.$disconnect();
  }
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
