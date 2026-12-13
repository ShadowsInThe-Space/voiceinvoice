/** Invoked by smoke_voice_multipart.py after the invoice was exported in the same profile. */
import assert from 'node:assert/strict';
import { smokeOrders } from './smoke_orders.mjs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { PDFDocument } from 'pdf-lib';
const { chromium } = createRequire(import.meta.url)('playwright');
const [origin, invoice, dir] = process.argv.slice(2);
assert.equal(new URL(origin).hostname, '127.0.0.1');
const browser = await chromium.launch();
const page = await browser.newPage({ acceptDownloads: true });
page.setDefaultTimeout(7500);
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
  page.on('dialog', (d) => d.accept('Testkorrektur'));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const tab = (name) =>
    page
      .getByRole('navigation', { name: 'Finanzbüro' })
      .getByRole('button', { name: new RegExp('^' + name) })
      .click();
  const text = (name) => page.getByText(name, { exact: false }).first().waitFor();
  const open = async () => {
    await page.goto(origin + '/finance?invoice=' + invoice);
    await text('Verbindlich freigeben');
  };
  await page.goto(origin + '/invoices/' + invoice);
  await button('Zur Freigabe').first().waitFor();
  assert.equal(await button('Zur Freigabe').count(), 1);
  await open();
  await button('Verbindlich freigeben').first().click();
  await text('Verbindlich freigegeben');
  await page.goto(origin + '/invoices/' + invoice);
  await page.locator('summary').filter({ hasText: 'E-Rechnung exportieren' }).click();
  const issue = await page.locator('input[name=issue]').inputValue();
  const fields = {
    sellerName: 'Teststudio',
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
    delivery: issue,
  };
  for (const [name, value] of Object.entries(fields))
    await page.locator('input[name="' + name + '"]').fill(value);
  await page.locator('select[name="unit0"]').selectOption('HUR');
  await page.locator('details input[type=checkbox]').check();
  for (const format of ['xrechnung', 'zugferd']) {
    await page.locator('select[name=format]').selectOption(format);
    const downloaded = page.waitForEvent('download');
    await button('E-Rechnung herunterladen').click();
    await (
      await downloaded
    ).saveAs(join(dir, 'approved.' + (format === 'xrechnung' ? 'xml' : 'pdf')));
  }
  await button('Buchung und Verlauf').click();
  await text('Export 2 (PDF)');

  await tab('Finanzdialog');
  await button('Welche Rechnungen sind offen?').click();
  await button('Frage auswerten').click();
  await text('DEMO-NEO-1');
  await tab('Kundenwissen');
  await page.getByRole('combobox', { name: 'Kunde' }).selectOption({ label: 'Musterfalter GmbH' });
  await page.getByLabel('Wiederkehrende Leistung').fill('Wartung');
  await page.getByLabel('Stunden- oder Stückpreis').fill('120');
  await button('Profil lokal freigeben').click();
  await text('Kundenwissen lokal freigegeben');
  await tab('Finanzdialog');
  await page.getByLabel('Finanzfrage').fill('Die übliche Rechnung für Musterfalter');
  await button('Frage auswerten').click();
  await button('Als Entwurf übernehmen').click();
  await text('142,80');
  await tab('Verträge');
  await page.getByRole('combobox', { name: 'Kunde' }).selectOption({ label: 'Musterfalter GmbH' });
  await page.getByLabel('Leistung', { exact: true }).fill('Wartung');
  await page.getByLabel('Einzelpreis netto').fill('40');
  await button('Vertrag speichern').click();
  await page.getByRole('button', { name: /Entwurf erstellen/ }).click();
  await text('Vertragsentwurf gespeichert');
  await tab('Eingang');
  const upload = async (file) => {
    await page.locator('input[type=file]').setInputFiles(file);
    await button('Beleg einlesen').click();
    await text('Original archiviert');
  };
  await upload(join(dir, 'desktop.pdf'));
  await button('Eingang freigeben').click();
  await text('Beleg freigegeben');
  await upload(join(dir, 'desktop.xml'));
  await text('Doppelte Rechnungsnummer');
  await button('Verwerfen').click();
  await text('Beleg verworfen');
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText('Synthetic local test receipt');
  await page.getByRole('checkbox').first().check();
  await upload({
    name: 'scan.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(await pdf.save()),
  });
  await text('Papierprobe GmbH');
  await tab('Bankabgleich');
  await page.locator('input[type=file]').setInputFiles({
    name: 'bank.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      'Datum;Betrag;Name;Verwendungszweck\n02.02.2027;190,40;Musterfalter GmbH;DEMO-NEO-1'
    ),
  });
  await button('Zahlung bestätigen').click();
  await text('Zahlung zugeordnet');
  await tab('Archiv');
  await button('Integrität prüfen').click();
  await text('Prüfsummen überein');
  await tab('DATEV');
  await page.getByLabel('Monat', { exact: true }).fill('2027-01');
  await page.getByLabel('Beraternummer').fill('1234');
  await page.getByLabel('Mandantennummer').fill('12');
  const wait = page.waitForEvent('download');
  await button('DATEV-Stapel herunterladen').click();
  const file = await wait;
  assert.match(file.suggestedFilename(), /^EXTF_/);
  await file.saveAs(join(dir, 'batch.csv'));
  await tab('Agenten');
  await text('Liquiditätsagent');
  await tab('Briefing');
  await text('Gebuchte Belege');
  await page.getByLabel('Zusätzliche Gewinnrücklage in %').fill('20');
  await button('Auswertung aktualisieren').click();
  await text('Gewinnrücklage bei 20 %');
  await tab('Datenquellen');
  await text('Verbindungen dieses Mandanten');
  await tab('Kundenportal');
  await text('Pro Link wird genau ein Dokument');
  await tab('Mandanten');
  await text('Mandanten & Datensicherung');
  await tab('Mobil');
  await text('Mobil erfasste Belege und Diktate');
  await smokeOrders(page);
  console.log('Verified business briefing, tax scenario, orders, project time and all finance sections.');
  console.log(
    'Finance verified: issue, queries, memory, contract, PDF/XML, duplicate, local vision, bank, archive, DATEV and agents.'
  );
} catch (error) {
  console.error((await page.locator('main').last().innerText()).slice(0, 900));
  throw error;
} finally {
  await browser.close();
}
