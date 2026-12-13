import { app, dialog } from 'electron';
import { openProfiles } from './profiles';
import { getDatabaseUrl } from './database-path';

/**
 * Pin both the local server and Chromium to the selected company before Electron is ready.
 * @returns The selected company, only when launched in the managed desktop environment.
 */
export function selectProfile(): ReturnType<typeof openProfiles> | undefined {
  if (!app.isPackaged) return undefined;
  if (!app.requestSingleInstanceLock()) {
    app.exit(0);
    return undefined;
  }
  try {
    const store = openProfiles(app.getPath('userData'));
    app.setPath('userData', store.directory);
    app.setPath('sessionData', store.directory);
    process.env.DATABASE_URL = getDatabaseUrl();
    process.env.VOICEINVOICE_PROFILE_ID = store.list().active;
    return store;
  } catch {
    dialog.showErrorBox(
      'VoiceInvoice',
      'Mandantenprofil beschädigt oder nicht lesbar. Bitte Speicherort und Zugriffsrechte prüfen.'
    );
    app.exit(1);
    return undefined;
  }
}
