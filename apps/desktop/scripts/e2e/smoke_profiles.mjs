/** Run from apps/desktop after building Electron. Supply the stock Electron executable. */
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

if (!process.argv[2]) throw new Error('Provide the unmodified Electron executable');
const root = mkdtempSync(join(tmpdir(), 'voiceinvoice-profile-smoke-'));
try {
  const seed = join(root, 'prisma', 'data');
  mkdirSync(seed, { recursive: true });
  const file = join(seed, 'voiceinvoice.db');
  writeFileSync(file, '', { mode: 0o600 });
  execFileSync(
    process.execPath,
    [createRequire(import.meta.url).resolve('prisma'), 'db', 'push', '--skip-generate'],
    {
      env: { ...process.env, DATABASE_URL: 'file:' + file },
    }
  );
  const entry = join(root, 'profile.cjs');
  await build({
    entryPoints: ['scripts/e2e/profile_fixture.cjs'],
    outfile: entry,
    bundle: true,
    platform: 'node',
    external: ['electron'],
  });
  copyFileSync('dist/electron/preload.js', join(root, 'preload.js'));
  for (const phase of ['first', 'second', 'restored', 'original']) {
    const output = execFileSync(
      resolve(process.argv[2]),
      ['--ozone-platform=headless', '--disable-gpu', entry, phase],
      {
        env: {
          PATH: process.env.PATH,
          HOME: root,
          XDG_CONFIG_HOME: root,
          XDG_CACHE_HOME: root,
          SYNTH_ROOT: root,
          NODE_ENV: 'production',
        },
        timeout: 30000,
        encoding: 'utf8',
      }
    );
    if (!output.includes('verified ' + phase)) throw new Error('Missing confirmation for ' + phase);
    console.log('Verified profile step', phase);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
