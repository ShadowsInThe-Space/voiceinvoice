import { app, dialog, ipcMain, safeStorage, type BrowserWindow } from 'electron';
import { copyFile, chmod } from 'node:fs/promises';
import { constants, existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { getSeedDatabasePath } from '../lib/database-path';
import { secureBackup, unpackBackup } from '../lib/profile-backup';
import {
  openProfiles,
  profileCommand,
  savePrivate,
  type ProfileResult,
  type ProfileStatus,
} from '../lib/profiles';

type Store = ReturnType<typeof openProfiles>;
const plan = z.strictObject({
  id: z.string(),
  directory: z.string().min(1),
  password: z.string().min(14),
});
const date = z.iso.datetime();
const daily = 86400000;

function available(): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false;
  return (
    process.platform !== 'linux' ||
    ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(
      safeStorage.getSelectedStorageBackend()
    )
  );
}

async function newDatabase(file: string): Promise<void> {
  const seed = getSeedDatabasePath();
  if (!seed) throw new Error('Empty database unavailable');
  await copyFile(seed, file, constants.COPYFILE_EXCL);
  await chmod(file, 0o600);
}

/**
 * Register the trusted desktop channel. Paths come only from native dialogs.
 * @param store - Active tenant fixed at launch.
 * @param currentWindow - Current primary Electron window.
 */
export function registerProfiles(store: Store, currentWindow: () => BrowserWindow | null): void {
  const path = join(store.directory, 'backup-plan.enc');
  const log = join(store.directory, 'backup-last.json');
  const profile = store.list().active;
  let busy = false;
  let failed = false;
  let last: string | null = null;
  try {
    if (existsSync(log)) last = date.parse(JSON.parse(readFileSync(log, 'utf8')));
  } catch {
    failed = true;
  }

  function state(): ProfileStatus {
    return { ...store.list(), last, failed, automatic: existsSync(path), secure: available() };
  }
  async function run(directory: string, password: string): Promise<void> {
    await secureBackup(store.directory, directory, password);
    last = new Date().toISOString();
    savePrivate(log, JSON.stringify(last));
    failed = false;
  }
  async function scheduled(): Promise<void> {
    if (busy || !existsSync(path) || (last && Date.now() - Date.parse(last) < daily)) return;
    busy = true;
    try {
      if (!available()) throw new Error('System key chain unavailable');
      const record = plan.parse(JSON.parse(safeStorage.decryptString(readFileSync(path))));
      if (record.id !== profile) throw new Error('Different company');
      await run(record.directory, record.password);
    } catch {
      failed = true;
    } finally {
      busy = false;
    }
  }

  ipcMain.handle('profiles:manage', async (event, input: unknown): Promise<ProfileResult> => {
    const win = currentWindow();
    if (
      !win ||
      event.sender !== win.webContents ||
      !event.senderFrame ||
      event.senderFrame !== win.webContents.mainFrame ||
      new URL(event.senderFrame.url).origin !== 'http://127.0.0.1:3000'
    )
      return { error: 'Zugriff verweigert.' };
    const parsed = profileCommand.safeParse(input);
    if (!parsed.success) return { error: 'Eingaben prüfen.' };
    const command = parsed.data;
    if (command.type === 'status') return { state: state() };
    if (busy) return { error: 'Bereits ein Vorgang aktiv. Bitte später erneut versuchen.' };
    busy = true;
    try {
      let message: string;
      switch (command.type) {
        case 'create':
          await store.create(command.label, newDatabase);
          message = 'Leerer Mandant angelegt. Zum Wechsel auswählen.';
          break;
        case 'choose':
          store.choose(command.id);
          message =
            command.id === profile
              ? 'Der aktive Mandant bleibt ausgewählt.'
              : 'Auswahl gespeichert. VoiceInvoice vollständig beenden und neu starten.';
          break;
        case 'disable':
          rmSync(path, { force: true });
          failed = false;
          message = 'Automatische Sicherung deaktiviert. Bisherige Dateien bleiben erhalten.';
          break;
        case 'restore': {
          const source = await dialog.showOpenDialog(win, {
            title: 'Verschlüsselte Sicherung auswählen',
            properties: ['openFile'],
            filters: [{ name: 'VoiceInvoice', extensions: ['vib'] }],
          });
          if (source.canceled || !source.filePaths.length) return { message: 'Abgebrochen.' };
          await store.create(command.label, async (_file, dir) =>
            unpackBackup(source.filePaths[0], dir, command.password)
          );
          message = 'Sicherung geprüft und als separater Mandant wiederhergestellt.';
          break;
        }
        case 'backup':
        case 'schedule': {
          const auto = command.type === 'schedule';
          if (auto && !available()) return { error: 'Sicherer Systemschlüsselbund erforderlich.' };
          const result = await dialog.showOpenDialog(win, {
            title: auto
              ? 'Ordner für tägliche Sicherungen wählen'
              : 'Zielordner für Sicherung wählen',
            properties: ['openDirectory', 'createDirectory'],
          });
          if (result.canceled || !result.filePaths.length) return { message: 'Abgebrochen.' };
          const directory = result.filePaths[0];
          const wrapped = auto
            ? safeStorage.encryptString(
                JSON.stringify({ id: profile, directory, password: command.password })
              )
            : null;
          await run(directory, command.password);
          if (wrapped) savePrivate(path, wrapped);
          message = auto
            ? 'Erste Sicherung geprüft. Tägliche Sicherung aktiv.'
            : 'Verschlüsselte Sicherung erstellt und geprüft.';
          break;
        }
      }
      return { state: state(), message };
    } catch {
      return {
        state: state(),
        error:
          command.type === 'restore'
            ? 'Wiederherstellung fehlgeschlagen. Namen, Passwort und Datei prüfen.'
            : 'Vorgang fehlgeschlagen. Namen, Speicherplatz und Zugriffsrechte prüfen.',
      };
    } finally {
      busy = false;
    }
  });
  const timer = setInterval(() => void scheduled(), 3600000);
  app.once('before-quit', () => clearInterval(timer));
  void scheduled();
}
