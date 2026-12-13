import { randomBytes } from 'node:crypto';
import { app, type WebContents } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { serverEnvironment } from './lib/profiles';
import { ensureDatabaseExists, getDatabaseUrl } from './lib/database-path';

/** Runs the packaged Next.js API and renderer together on loopback. */
export class ServerManager {
  /**
   * Bind the child server to the profile chosen by the desktop process.
   * @param active - Immutable tenant ID.
   */
  constructor(private readonly active = 'default') {}
  readonly origin = 'http://127.0.0.1:3000';
  private readonly token = randomBytes(32).toString('hex');
  private child: ChildProcess | undefined;

  /**
   * Attach credentials only to local API calls from the app window.
   * @param contents - Web contents of the selected desktop session.
   */
  authorize(contents: WebContents): void {
    const id = contents.id;
    contents.session.webRequest.onBeforeSendHeaders(
      { urls: ['http://127.0.0.1/api/*'] },
      (details, callback) => {
        if (details.webContentsId === id && new URL(details.url).origin === this.origin) {
          details.requestHeaders['X-VoiceInvoice-Desktop'] = this.token;
        }
        callback({ requestHeaders: details.requestHeaders });
      }
    );
  }

  /** Starts the packaged server and waits for this child to report readiness. */
  async start(): Promise<void> {
    await ensureDatabaseExists();
    const cwd = join(app.getAppPath(), '.next', 'standalone', 'apps', 'desktop');
    const child = spawn(process.execPath, [join(cwd, 'server.js')], {
      cwd,
      env: {
        ...serverEnvironment(process.env, this.active, getDatabaseUrl()),
        VOICEINVOICE_DESKTOP_TOKEN: this.token,
        VOICEINVOICE_DATA_DIR: join(app.getPath('userData'), 'data'),
        ELECTRON_RUN_AS_NODE: '1',
        HOSTNAME: '127.0.0.1',
        PORT: '3000',
        NODE_ENV: 'production',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;
    // Consume output without copying request data or provider errors to a permanent log.
    child.stderr?.resume();
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        child.kill();
        reject(new Error('Desktop server startup timed out'));
      }, 30_000);
      let output = '';
      const onOutput = (data: Buffer): void => {
        output = (output + data.toString()).slice(-2048);
        if (/Ready in\s/i.test(output)) {
          clearTimeout(timeout);
          child.stdout?.off('data', onOutput);
          child.stdout?.resume();
          resolve();
        }
      };
      child.stdout?.on('data', onOutput);
      child.once('error', () => {
        clearTimeout(timeout);
        reject(new Error('Desktop server could not start'));
      });
      child.once('exit', () => {
        clearTimeout(timeout);
        if (this.child === child) {
          this.child = undefined;
          reject(new Error('Desktop server exited'));
          app.quit();
        }
      });
    });
  }

  /** Stops the owned process when Electron exits. */
  stop(): void {
    const child = this.child;
    this.child = undefined;
    child?.kill();
  }
}
