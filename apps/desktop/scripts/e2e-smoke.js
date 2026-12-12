/* eslint-disable @typescript-eslint/no-var-requires, @typescript-eslint/explicit-function-return-type */
// Requires Playwright with Chromium and a local server using an isolated test profile.
const { chromium } = require('playwright');

async function run() {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      baseURL: 'http://localhost:3002',
      viewport: { width: 1280, height: 800 },
    });
    const page = await context.newPage();
    const screenshot = (name) => page.screenshot({ path: 'test-results/' + name + '.png' });
    const heading = (name) => page.getByRole('heading', { name, exact: true, level: 1 }).waitFor();

    await page.goto('/dashboard');
    await page.getByText('Offene Rechnungen', { exact: true }).waitFor();
    await screenshot('dashboard');

    await page.getByRole('link', { name: 'Rechnungen', exact: true }).click();
    await heading('Rechnungen');
    await screenshot('invoices_list');

    await page.getByRole('button', { name: 'Neue Rechnung', exact: true }).click();
    await heading('Neue Rechnung');
    await screenshot('invoice_form');

    await page.goto('/settings');
    await heading('Einstellungen');
    await page.getByRole('checkbox', { name: 'Webhooks aktivieren' }).waitFor();
    await screenshot('settings');

    // Keep the synthetic chat exchange local, including speech output.
    await page.addInitScript(() =>
      globalThis.localStorage.setItem('voiceinvoice_auto_speak', 'false')
    );
    const answer = 'Lokale Testantwort';
    await page.route('**/api/chat/rag-mock', (route) => route.fulfill({ json: { answer } }));
    await page.goto('/chat');
    const input = page.getByPlaceholder('Nachricht eingeben...');
    await input.waitFor();
    await screenshot('chat');
    await input.fill('Hallo!');
    await input.press('Enter');
    await page.getByText(answer, { exact: true }).waitFor();
    await screenshot('chat_response');
    console.log('Test complete.');
  } finally {
    await browser.close();
  }
}

run().catch((error) => {
  console.error('Test failed:', error);
  process.exitCode = 1;
});
