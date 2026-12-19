/** Offline mobile PWA smoke using synthetic input and the actual desktop decryption function. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { openCapture } from '../../src/lib/business/mobile.ts';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = new URL('../../../mobile/', import.meta.url);
const mime = {
  '/': 'text/html',
  '/index.html': 'text/html',
  '/app.mjs': 'text/javascript',
  '/transfer.mjs': 'text/javascript',
  '/sw.mjs': 'text/javascript',
  '/style.css': 'text/css',
  '/manifest.webmanifest': 'application/manifest+json',
  '/icon-192.png': 'image/png',
  '/icon-512.png': 'image/png',
};
const requests = [];
const server = createServer(async (req, res) => {
  requests.push(req.method);
  if (!Object.hasOwn(mime, req.url) || req.method !== 'GET') {
    res.writeHead(404).end();
    return;
  }
  const bytes = await readFile(new URL(req.url.slice(1) || 'index.html', root));
  res.writeHead(200, { 'Content-Type': mime[req.url] }).end(bytes);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});
try {
  const page = await browser.newPage({
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
    acceptDownloads: true,
  });
  page.setDefaultTimeout(7500);
  page.on('dialog', (d) => d.accept());
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.goto(origin);
  await page.getByText('Offline bereit', { exact: true }).waitFor();
  await page.evaluate(async () => navigator.serviceWorker.ready.then(() => true));
  await page.context().setOffline(true);
  await page.reload();
  await page.getByText('Offline bereit', { exact: true }).waitFor();
  const button = (name) => page.getByRole('button', { name, exact: true });
  async function download() {
    await button('Datei verschlüsseln').click();
    const event = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Datei speichern' }).click();
    const item = await event;
    assert(item.suggestedFilename().endsWith('.vimobile'));
    const bytes = await readFile(await item.path());
    const key = await page.locator('#code').innerText();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      true
    );
    const plain = await openCapture(new Blob([bytes]), key);
    await button('Code löschen und neu starten').click();
    assert.equal(await page.locator('#code').textContent(), '');
    return plain;
  }
  const photo = await readFile(new URL('icon-192.png', root));
  await page
    .locator('#photo')
    .setInputFiles({ name: 'test.png', mimeType: 'image/png', buffer: photo });
  const image = await download();
  assert.equal(image.type, 'image/png');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), photo);
  await button('Rechnung diktieren').click();
  await button('Aufnahme beenden').waitFor();
  await page.waitForTimeout(1200);
  await button('Aufnahme beenden').click();
  const audio = await download();
  assert.equal(audio.type, 'audio/webm');
  assert(audio.size > 100);
  await button('Rechnung diktieren').click();
  await button('Abbrechen').click();
  await button('Rechnung diktieren').waitFor();
  assert(requests.every((method) => method === 'GET'));
  assert.deepEqual(errors, []);
  console.log(
    'Offline PWA verified: photo and dictation decrypted on desktop, no uploads, cancellation works.'
  );
} finally {
  await browser.close();
  server.close();
}
