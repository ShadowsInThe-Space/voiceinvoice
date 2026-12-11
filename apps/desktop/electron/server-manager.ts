import { app } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { ensureDatabaseExists, getDatabaseUrl } from './lib/database-path';

/** Runs the packaged Next.js API and renderer together on loopback. */
export class ServerManager {
  readonly origin = 'http://127.0.0.1:3000';
  private child: ChildProcess | undefined;

  /** Starts the packaged server and waits for this child to report readiness. */
  async start(): Promise<void> {
    await ensureDatabaseExists();
    const cwd = join(app.getAppPath(), '.next', 'standalone', 'apps', 'desktop');
    const child = spawn(process.execPath, [join(cwd, 'server.js')], {
      cwd,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        HOSTNAME: '127.0.0.1',
        PORT: '3000',
        NODE_ENV: 'production',
        DATABASE_URL: getDatabaseUrl(),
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
