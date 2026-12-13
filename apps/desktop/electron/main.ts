/**
 * Electron Main Process for VoiceInvoice Enterprise.
 *
 * This is the entry point for the Electron application.
 * It handles:
 * - Application lifecycle (ready, window-all-closed, activate)
 * - Window creation and management
 * - IPC handler registration
 * - Next.js integration (loads rendered pages)
 *
 * @module electron/main
 */

import { app, BrowserWindow, ipcMain } from 'electron';
import { selectProfile } from './lib/profile-session';
import { registerProfiles } from './ipc/profiles';
import * as path from 'path';
import { createWindowConfig } from './window-manager';
import { ServerManager } from './server-manager';
import { context } from './context';
import { registerIpcHandlers } from './ipc';
import { PrismaClient } from '../src/generated/prisma';
import {
  selectCsvFilesHandler,
  selectFolderHandler,
  importCsvHandler,
  getAllTransactionsHandler,
  getUnmatchedTransactionsHandler,
  findMatchesHandler,
  confirmMatchHandler,
  BankingIpcContext,
} from './ipc/banking-handlers';
import { BankingService } from '../src/lib/banking/banking-service';
import { registerSyncHandlers, cleanupSyncService } from './ipc/sync-handlers';

/**
 * Main application window reference.
 *
 * Kept in module scope to prevent garbage collection
 * and for future use (e.g., menu bar, tray icon).
 */
let mainWindow: BrowserWindow | null = null;

/**
 * Returns the main window instance.
 *
 * @returns {BrowserWindow | null} The main window or null
 */
export function getMainWindow(): BrowserWindow | null {
  return mainWindow;
}

/**
 * Whether the app is running in development mode.
 */
const isDev = !app.isPackaged && process.env.NODE_ENV === 'development';
const profiles = selectProfile();
const server = new ServerManager(profiles?.list().active);
const rendererUrl = isDev
  ? (process.env.ELECTRON_DEV_URL ?? 'http://localhost:3002')
  : server.origin;

/**
 * Path to the preload script.
 */
const preloadPath = path.join(__dirname, 'preload.js');

/**
 * Creates the main application window.
 *
 * Sets up the BrowserWindow with secure defaults and
 * loads either the dev server or production build.
 *
 * @returns {BrowserWindow} The created window
 */
function createMainWindow(): BrowserWindow {
  const config = createWindowConfig(
    {
      title: 'VoiceInvoice Enterprise',
      width: 1280,
      height: 800,
      show: false, // Show after ready-to-show
    },
    preloadPath
  );

  // Cast to satisfy exactOptionalPropertyTypes with Electron types
  const win = new BrowserWindow(config as Electron.BrowserWindowConstructorOptions);

  if (profiles) {
    const { tenants, active } = profiles.list();
    win.on('page-title-updated', (event) => event.preventDefault());
    win.setTitle('VoiceInvoice · ' + tenants.find((t) => t.id === active)?.label);
  }

  // Show window when ready to prevent visual flash
  win.once('ready-to-show', () => {
    win.show();
  });

  // Handle window closed
  win.on('closed', () => {
    mainWindow = null;
  });

  if (!isDev) server.authorize(win.webContents);
  void win.loadURL(rendererUrl);
  if (isDev) win.webContents.openDevTools();

  return win;
}

/**
 * Banking context for IPC handlers.
 * Initialized lazily when first banking operation is called.
 */
let bankingContext: BankingIpcContext | null = null;

/**
 * Initializes the banking context with Prisma client.
 *
 * @returns {BankingIpcContext} Banking context
 */
function getBankingContext(): BankingIpcContext {
  if (!bankingContext) {
    bankingContext = {
      prisma: new PrismaClient(),
      bankingService: new BankingService(),
    };
  }
  return bankingContext;
}

// Setup handlers
function setupHandlers(): void {
  registerIpcHandlers(context);
  if (profiles) registerProfiles(profiles, getMainWindow);

  // Banking handlers
  ipcMain.handle('banking:selectCsvFiles', () => selectCsvFilesHandler());
  ipcMain.handle('banking:selectFolder', () => selectFolderHandler());
  ipcMain.handle('banking:importCsv', (_event, filePath) =>
    importCsvHandler(getBankingContext(), filePath)
  );
  ipcMain.handle('banking:getAllTransactions', () =>
    getAllTransactionsHandler(getBankingContext())
  );
  ipcMain.handle('banking:getUnmatchedTransactions', () =>
    getUnmatchedTransactionsHandler(getBankingContext())
  );
  ipcMain.handle('banking:findMatches', (_event, transactionId) =>
    findMatchesHandler(getBankingContext(), transactionId)
  );
  ipcMain.handle('banking:confirmMatch', (_event, transactionId, invoiceId, confidence) =>
    confirmMatchHandler(getBankingContext(), transactionId, invoiceId, confidence)
  );

  // Sync handlers (offline-first synchronization)
  registerSyncHandlers();
  // Sync remains offline until an authenticated tenant and client are available.
}

// App lifecycle
app
  .whenReady()
  .then(async () => {
    if (!isDev) await server.start();
    setupHandlers();
    mainWindow = createMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow();
      }
    });
  })
  .catch(() => {
    console.error('[Desktop] Failed to initialize application');
    app.quit();
  });

app.on('before-quit', () => server.stop());

app.on('window-all-closed', () => {
  cleanupSyncService();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// Security: Disable navigation to external URLs
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event, url) => {
    const parsedUrl = new URL(url);
    const isAllowed = parsedUrl.origin === new URL(rendererUrl).origin;

    if (!isAllowed) {
      console.warn('[Security] Blocked external navigation');
      event.preventDefault();
    }
  });
});
