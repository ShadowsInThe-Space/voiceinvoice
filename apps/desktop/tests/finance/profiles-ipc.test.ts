// @vitest-environment node
import { join } from 'node:path';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { openProfiles, type ProfileResult } from '../../electron/lib/profiles';
import { registerProfiles } from '../../electron/ipc/profiles';
import { createPreloadApi } from '../../electron/preload-api';

const mocks = vi.hoisted(() => ({
  handle: vi.fn(),
  once: vi.fn(),
  dialog: vi.fn(),
  secure: vi.fn(() => true),
  backup: vi.fn(),
  restore: vi.fn(),
  seed: vi.fn(),
}));
vi.mock('electron', () => ({
  ipcMain: { handle: mocks.handle },
  app: { once: mocks.once },
  dialog: { showOpenDialog: mocks.dialog },
  safeStorage: {
    isEncryptionAvailable: mocks.secure,
    getSelectedStorageBackend: (): string => 'gnome_libsecret',
    encryptString: (text: string): Buffer => Buffer.from(Buffer.from(text).toString('base64')),
    decryptString: (bytes: Buffer): string => Buffer.from(bytes.toString(), 'base64').toString(),
  },
}));
vi.mock('../../electron/lib/database-path', () => ({ getSeedDatabasePath: mocks.seed }));
vi.mock('../../electron/lib/profile-backup', () => ({
  secureBackup: mocks.backup,
  unpackBackup: mocks.restore,
}));

const frame = { url: 'http://127.0.0.1:3000/finance' };
const win = { webContents: { mainFrame: frame } };
const event = { sender: win.webContents, senderFrame: frame };
let root: string;
let call: (input: unknown, source?: unknown) => Promise<ProfileResult>;
const password = 'Only synthetic 2027 ♥';
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  root = mkdtempSync(join(tmpdir(), 'vi-profile-ipc-'));
  const store = openProfiles(root);
  registerProfiles(store, () => win as never);
  const [channel, handler] = mocks.handle.mock.calls[0];
  expect(channel).toBe('profiles:manage');
  call = (input, source = event): Promise<ProfileResult> => handler(source, input);
});
afterEach(() => {
  mocks.once.mock.calls[0][1]();
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

it('limits IPC to a trusted main frame and uses the selected profile on the next launch', async () => {
  const invoke = vi.fn();
  await createPreloadApi(invoke).profiles({ type: 'status' });
  expect(invoke).toHaveBeenCalledWith('profiles:manage', { type: 'status' });
  expect(await call({ type: 'status' }, { ...event, senderFrame: { ...frame } })).toHaveProperty(
    'error'
  );
  expect(await call({ type: 'backup', path: '/outside', password })).toHaveProperty('error');
  expect(await call({ type: 'status' })).toMatchObject({
    state: { active: 'default', next: 'default' },
  });
  const seed = join(root, 'seed.db');
  writeFileSync(seed, 'empty');
  mocks.seed.mockReturnValue(seed);
  const created = await call({ type: 'create', label: 'Beispiel AG' });
  const id = created.state!.tenants[1].id;
  expect(await call({ type: 'choose', id })).toMatchObject({
    state: { active: 'default', next: id },
  });
  expect(await call({ type: 'choose', id: 'default' })).toMatchObject({
    state: { next: 'default' },
  });
  expect(await call({ type: 'create', label: 'Beispiel AG' })).toHaveProperty('error');
});
it('supports explicit encrypted snapshots and non-destructive recovery through native dialogs', async () => {
  mocks.dialog.mockResolvedValueOnce({ canceled: true }).mockResolvedValue({ filePaths: [root] });
  expect(await call({ type: 'backup', password })).toHaveProperty('message', 'Abgebrochen.');
  expect(mocks.backup).not.toHaveBeenCalled();
  expect(await call({ type: 'backup', password })).toMatchObject({ state: { automatic: false } });
  expect(mocks.backup).toHaveBeenCalledWith(root, root, password);
  mocks.restore.mockRejectedValueOnce(new Error('sensitive private path'));
  const result = await call({ type: 'restore', label: 'Kopie', password });
  expect(result.error).toContain('Wiederherstellung');
  expect(JSON.stringify(result)).not.toContain('private');
  expect(result.state!.tenants).toHaveLength(1);
  mocks.restore.mockImplementationOnce(async (_input, dir) => {
    writeFileSync(join(dir, 'data', 'voiceinvoice.db'), 'restored');
  });
  expect((await call({ type: 'restore', label: 'Kopie', password })).state!.tenants).toHaveLength(
    2
  );
});
it('gates automatic backups on secure storage, retries failures and can stop the schedule', async () => {
  mocks.secure.mockReturnValueOnce(false);
  expect(await call({ type: 'schedule', password })).toHaveProperty('error');
  expect(mocks.dialog).not.toHaveBeenCalled();
  mocks.dialog.mockResolvedValue({ filePaths: [root] });
  const scheduled = await call({ type: 'schedule', password });
  expect(scheduled.state).toMatchObject({ automatic: true, secure: true });
  expect(readFileSync(join(root, 'backup-plan.enc'), 'utf8')).not.toContain(password);
  await vi.advanceTimersByTimeAsync(23 * 3600000);
  expect(mocks.backup).toHaveBeenCalledTimes(1);
  mocks.backup.mockRejectedValueOnce(new Error('disk full'));
  await vi.advanceTimersByTimeAsync(3600000);
  expect((await call({ type: 'status' })).state?.failed).toBe(true);
  await vi.advanceTimersByTimeAsync(3600000);
  expect(mocks.backup).toHaveBeenCalledTimes(3);
  expect((await call({ type: 'disable' })).state?.automatic).toBe(false);
  expect(existsSync(join(root, 'backup-plan.enc'))).toBe(false);
  await vi.advanceTimersByTimeAsync(2 * 86400000);
  expect(mocks.backup).toHaveBeenCalledTimes(3);
});
