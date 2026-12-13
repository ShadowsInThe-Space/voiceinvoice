// Temporary synthetic profile harness. The real preload and IPC run against a
// minimal local page. Only the native file chooser and packaged flag are simulated.
const { app, dialog, session, BrowserWindow } = require('electron');
const { join } = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const assert = require('node:assert/strict');
const root = process.env.SYNTH_ROOT;
const entry = process.argv.at(-1);
const home = join(root, 'desktop');

fs.mkdirSync(home, { recursive: true });
app.setPath('userData', home);
app.setAppPath(root);
Object.defineProperty(app, 'isPackaged', { value: true });
const { selectProfile } = require('../../electron/lib/profile-session.ts');
const { registerProfiles } = require('../../electron/ipc/profiles.ts');
const { ensureDatabaseExists, getDatabasePath } = require('../../electron/lib/database-path.ts');
const profiles = selectProfile();
const { active } = profiles.list();
assert.equal(profiles.directory, app.getPath('sessionData'));
assert.equal(profiles.directory, app.getPath('userData'));
assert.equal(process.env.VOICEINVOICE_PROFILE_ID, active);
assert.equal(
  process.env.DATABASE_URL,
  'file:' + join(profiles.directory, 'data', 'voiceinvoice.db')
);
dialog.showOpenDialog = async (_win, options) => ({
  canceled: false,
  filePaths: [
    options.properties.includes('openFile')
      ? join(
          root,
          fs.readdirSync(root).find((x) => x.endsWith('.vib'))
        )
      : root,
  ],
});
app
  .whenReady()
  .then(async () => {
    await ensureDatabaseExists();
    session.defaultSession.protocol.handle(
      'http',
      () =>
        new Response('<html><body>test</body></html>', { headers: { 'content-type': 'text/html' } })
    );
    const win = new BrowserWindow({
      show: false,
      webPreferences: {
        preload: join(root, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    registerProfiles(profiles, () => win);
    await win.loadURL('http://127.0.0.1:3000/finance');
    const exec = (js) => win.webContents.executeJavaScript(js);
    const call = async (input) => {
      const result = await exec('window.voiceinvoice.profiles(' + JSON.stringify(input) + ')');
      assert(!result.error, result.error);
      return result.state;
    };
    const db = new DatabaseSync(getDatabasePath());
    const count = () => db.prepare('SELECT count(*) AS n FROM Customer').get().n;
    const password = 'Synthetic-2027-passphrase';
    if (entry === 'first') {
      assert.equal(active, 'default');
      db.exec("INSERT INTO Customer(id,name,updatedAt) VALUES ('demo','Synthetische GmbH',0)");
      await exec("localStorage.setItem('first_test','first-only')");
      await call({ type: 'backup', password });
      const { tenants } = await call({ type: 'create', label: 'Synthetic B' });
      assert.equal(tenants.length, 2);
      await call({ type: 'choose', id: tenants[1].id });
    } else if (entry === 'second') {
      assert.notEqual(active, 'default');
      assert.equal(count(), 0);
      assert.equal(await exec("localStorage.getItem('first_test')"), null);
      const { tenants } = await call({ type: 'restore', label: 'Restored', password });
      assert.equal(tenants.length, 3);
      await call({ type: 'choose', id: tenants[2].id });
    } else if (entry === 'restored') {
      assert.notEqual(active, 'default');
      assert.equal(count(), 1);
      assert.equal(await exec("localStorage.getItem('first_test')"), null);
      await call({ type: 'choose', id: 'default' });
    } else {
      assert.equal(active, 'default');
      assert.equal(count(), 1);
      assert.equal(await exec("localStorage.getItem('first_test')"), 'first-only');
    }
    db.close();
    console.log('verified', entry);
    app.quit();
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
