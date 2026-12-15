import assert from 'node:assert/strict';

/** Use the synthetic desktop profile and dialog handling owned by smoke_finance.mjs. */
export async function smokeOrders(page) {
  const tabs = page.getByRole('navigation', { name: 'Finanzbüro' });
  const fill = (label, value) => page.getByLabel(label, { exact: true }).fill(value);
  const customer = () =>
    page
      .getByRole('combobox', { name: 'Kunde', exact: true })
      .selectOption({ label: 'Musterfalter GmbH' });
  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  async function checkDraft(name, total) {
    const saved = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/offers' && r.request().method() === 'POST' && ['bill','convert'].includes(r.request().postDataJSON().type)
    );
    await click(name);
    const response = await saved;
    assert.equal(response.status(), 200);
    const { invoiceId } = await response.json();
    assert.ok(invoiceId);
    const link = page.getByRole('link', { name: 'Zum Rechnungsentwurf' });
    await link.waitFor();
    assert.equal(await link.getAttribute('href'), '/finance?invoice=' + invoiceId);
    const { invoice } = await page.evaluate(
      async (id) => (await fetch('/api/invoices/' + id)).json(),
      invoiceId
    );
    assert.equal(invoice.status, 'DRAFT');
    assert.equal(invoice.grossAmount, total);
    assert.equal(invoice.customer.name, 'Musterfalter GmbH');
  }

  await tabs.getByRole('button', { name: 'Angebote', exact: true }).click();
  await customer();
  await fill('Anbieter und Anschrift', 'Teststudio, Testweg 1, 12345 Musterstadt');
  await fill('Leistung 1', 'Korrektursatz');
  await fill('Menge', '2');
  await fill('Einzelpreis netto (€)', '80');
  await click('Angebot ausstellen');
  await page
    .locator('summary')
    .filter({ hasText: 'Musterfalter GmbH' })
    .filter({ hasText: 'Offen' })
    .first()
    .click();
  assert.equal(await page.getByRole('button', { name: 'Rechnungsentwurf erstellen' }).count(), 0);
  await click('Annahme erfassen');
  await checkDraft('Rechnungsentwurf erstellen', 190.4);

  await tabs.getByRole('button', { name: 'Projektzeiten', exact: true }).click();
  await customer();
  await fill('Projektname', 'Testprojekt Druck');
  await fill('Stundensatz netto (€)', '100');
  await click('Projekt anlegen');
  await fill('Tätigkeit', 'Druckfreigabe');
  await fill('Minuten', '45');
  await click('Zeit eintragen');
  await page.getByRole('checkbox', { name: /Druckfreigabe/ }).check();
  await checkDraft('Auswahl abrechnen (1 von max. 100)', 89.25);
  assert.equal(await page.getByRole('checkbox', { name: /Druckfreigabe/ }).count(), 0);
  console.log(
    'Verified manual quote, acceptance and draft, 45-minute project billing and closed entries.'
  );
}
