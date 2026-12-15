/** Exercise the encrypted handoff against the temporary profile of smoke_voice_multipart.py. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { seal } from '../../../mobile/transfer.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const [origin, source] = process.argv.slice(2);
assert.equal(new URL(origin).hostname, '127.0.0.1');
assert(process.env.VOICEINVOICE_DESKTOP_TOKEN);
const audio = await readFile(source);
const photo = await readFile(new URL('../../../mobile/icon-192.png', import.meta.url));
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const browser = await chromium.launch();
const page = await browser.newPage();
page.setDefaultTimeout(9000);
try {
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    return route.continue({
      headers: {
        ...route.request().headers(),
        'x-voiceinvoice-desktop': process.env.VOICEINVOICE_DESKTOP_TOKEN,
      },
    });
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  async function upload(bytes, type) {
    const { file, key } = await seal(new Blob([bytes], { type }));
    await page.getByLabel('Datei vom Smartphone (.vimobile)').setInputFiles({
      name: file.name,
      mimeType: file.type,
      buffer: Buffer.from(await file.arrayBuffer()),
    });
    await page.getByLabel('Übertragungscode').fill(key);
    await button('Lokal entschlüsseln').click();
  }
  await page.goto(origin + '/finance?tab=Mobil');
  await upload(audio, 'audio/webm');
  await button('Diktat auf der Neobox auswerten').click();
  await button('Als lokalen Entwurf speichern').click();
  await page.getByRole('link', { name: 'Entwurf bearbeiten' }).waitFor();
  await button('Weitere Datei öffnen').click();
  await upload(photo, 'image/png');
  await button('Als ungeprüften Beleg übernehmen').click();
  await page.getByRole('link', { name: 'Zum Eingang' }).waitFor();
  const state = await page.evaluate(async () => (await (await fetch('/api/finance')).json()).state);
  const number = 'MOB-' + digest(audio).slice(0, 20).toUpperCase();
  const draft = state.invoices.find((i) => i.number === number);
  assert.equal(draft.status, 'DRAFT');
  assert.equal(draft.total, 190.4);
  assert.equal(state.docs.find((d) => d.digest === digest(photo)).state, 'pending');
  console.log(
    'Mobile desktop import verified: encrypted dictation saved as 190.40 EUR draft, exact photo held for review.'
  );
} finally {
  await browser.close();
}
