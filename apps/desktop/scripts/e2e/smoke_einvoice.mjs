/** Drive the built desktop against the synthetic profile from smoke_voice_multipart.py. */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');

const [origin, invoice, output] = process.argv.slice(2);
assert.equal(new URL(origin).hostname, '127.0.0.1');
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ acceptDownloads: true });
  page.setDefaultTimeout(15000);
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
  await page.goto(origin + '/agents');
  await page.getByText('neobox_stt', { exact: true }).waitFor();
  await page.getByText('neobox_extract', { exact: true }).waitFor();
  assert(!(await page.locator('main').last().innerText()).includes('Musterfalter'));
  await page.getByRole('button', { name: 'Notstopp' }).click();
  const resume = page.getByRole('button', { name: 'Agenten wieder zulassen' });
  await resume.waitFor();
  const status = await page.evaluate(
    async () =>
      (
        await fetch('/api/chat/rag-mock', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: 'Demo' }),
        })
      ).status
  );
  assert.equal(status, 403);
  await resume.click();
  await page.getByRole('button', { name: 'Notstopp' }).waitFor();
  await page.goto(origin + '/invoices/' + invoice);
  await page.locator('summary').filter({ hasText: 'E-Rechnung exportieren' }).click();
  const fields = {
    sellerName: 'Teststudio & Co. KG',
    sellerStreet: 'Fiktivweg 1',
    sellerZip: '12345',
    sellerCity: 'Musterstadt',
    sellerEmail: 'rechnung@example.invalid',
    contact: 'Testkontakt',
    phone: '+49 30 000000',
    iban: 'DE36000000000000000000',
    vat: 'DE123456788',
    buyerStreet: 'Testweg 4',
    buyerZip: '54321',
    buyerCity: 'Beispielort',
    buyerEmail: 'einkauf@example.invalid',
    reference: 'DEMO-17',
    issue: '2027-01-03',
    delivery: '2027-01-02',
    due: '2027-02-02',
  };
  for (const [name, value] of Object.entries(fields))
    await page.locator('input[name="' + name + '"]').fill(value);
  await page.locator('select[name="unit0"]').selectOption('HUR');
  await page.locator('details input[type=checkbox]').check();
  for (const [name, extension] of [
    ['xrechnung', 'xml'],
    ['zugferd', 'pdf'],
  ]) {
    await page.locator('select[name=format]').selectOption(name);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'E-Rechnung herunterladen' }).click();
    const file = await download;
    assert(file.suggestedFilename().endsWith('.' + extension));
    await file.saveAs(join(output, 'desktop.' + extension));
  }
  console.log('Verified activity, emergency stop and both invoice downloads.');
} finally {
  await browser.close();
}
