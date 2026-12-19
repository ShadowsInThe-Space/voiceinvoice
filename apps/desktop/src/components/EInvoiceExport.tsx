import React, { useState } from 'react';
import { prepareInvoice, units } from '../lib/export/einvoice/invoice';
import { cii } from '../lib/export/einvoice/cii';

import { encode } from './finance/common';
interface SavedInvoice {
  id: string;
  invoiceNumber: string;
  date: Date;
  dueDate: Date;
  hasDueDate: boolean;
  netAmount: number;
  grossAmount: number;
  taxRate: number;
  lineRates?: number[];
  taxAmount: number;
  currency: string;
  status: string;
  customer: {
    name: string;
    email?: string;
    address?: string;
    zipCode?: string;
    city?: string;
    country?: string;
  };
  items: { description: string; unitPrice: number; quantity: number; total: number }[];
}

const fields = {
  sellerName: 'Firmenname',
  sellerStreet: 'Straße und Hausnummer',
  sellerZip: 'Postleitzahl',
  sellerCity: 'Ort',
  sellerEmail: 'E-Mail',
  vat: 'USt-IdNr. (DE)',
  contact: 'Kontaktperson',
  phone: 'Telefon',
  iban: 'IBAN (DE)',
  buyerName: 'Firmenname',
  buyerStreet: 'Straße und Hausnummer',
  buyerZip: 'Postleitzahl',
  buyerCity: 'Ort',
  buyerEmail: 'E-Mail',
  reference: 'Käuferreferenz / Leitweg-ID',
  issue: 'Rechnungsdatum',
  delivery: 'Leistungsdatum',
  due: 'Fälligkeitsdatum',
};
type Field = keyof typeof fields;
const inputClass = 'w-full rounded-lg border border-border bg-background px-3 py-2 text-base';
const day = (date: Date): string =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(date);
async function asset(file: string): Promise<Uint8Array> {
  const result = await fetch('/einvoice/' + file, { redirect: 'error' });
  if (!result.ok) throw new Error('Lokale PDF-Ressourcen fehlen.');
  return new Uint8Array(await result.arrayBuffer());
}

/**
 * Collect missing data explicitly for a local file, without altering the stored draft.
 * @param props - Persisted invoice from the desktop detail page.
 * @param props.invoice - Source rows and approved totals.
 * @returns Export form for supported German invoices.
 */
export function EInvoiceExport({ invoice }: { invoice: SavedInvoice }): React.ReactElement {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const customer = invoice.customer;
  const issued = invoice.status === 'PENDING';
  const defaults: Partial<Record<Field, string | undefined>> = {
    buyerName: customer.name,
    buyerEmail: customer.email,
    buyerStreet: customer.address,
    buyerZip: customer.zipCode,
    buyerCity: customer.city,
    issue: day(invoice.date),
    due: invoice.hasDueDate ? day(invoice.dueDate) : '',
  };
  function group(title: string, keys: Field[]): React.ReactElement {
    return (
      <fieldset className="grid gap-3 md:grid-cols-3">
        <legend className="mb-3 text-lg font-bold">{title}</legend>
        {keys.map((key) => (
          <label key={key} className="text-sm space-y-1">
            {fields[key]}
            <input
              required
              className={inputClass}
              name={key}
              defaultValue={defaults[key] ?? ''}
              type={
                ['issue', 'delivery', 'due'].includes(key)
                  ? 'date'
                  : key.endsWith('Email')
                    ? 'email'
                    : 'text'
              }
              maxLength={200}
              readOnly={key === 'buyerName' || (issued && ['issue', 'due'].includes(key))}
            />
          </label>
        ))}
      </fieldset>
    );
  }
  async function submit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError('');
    const form = new FormData(event.currentTarget);
    const party = (prefix: string): Record<string, FormDataEntryValue | null> => ({
      name: form.get(prefix + 'Name'),
      street: form.get(prefix + 'Street'),
      zip: form.get(prefix + 'Zip'),
      city: form.get(prefix + 'City'),
      email: form.get(prefix + 'Email'),
    });
    try {
      const data = prepareInvoice({
        number: invoice.invoiceNumber,
        currency: invoice.currency,
        issue: form.get('issue'),
        delivery: form.get('delivery'),
        due: form.get('due'),
        reference: form.get('reference'),
        seller: {
          ...party('seller'),
          vat: form.get('vat'),
          contact: form.get('contact'),
          phone: form.get('phone'),
          iban: form.get('iban'),
        },
        buyer: party('buyer'),
        items: invoice.items.map((row, i) => ({ ...row, unit: form.get('unit' + i) })),
        subtotal: invoice.netAmount,
        total: invoice.grossAmount,
        taxAmount: invoice.taxAmount,
        taxRate: invoice.taxRate,
        lineRates: invoice.lineRates,
      });
      const pdf = form.get('format') === 'zugferd';
      let blob: Blob;
      if (pdf) {
        const [{ zugferd }, font, icc] = await Promise.all([
          import('../lib/export/einvoice/zugferd'),
          asset('NotoSans-Latin.ttf'),
          asset('srgb.icc'),
        ]);
        blob = new Blob([new Uint8Array(await zugferd(data, font, icc))], {
          type: 'application/pdf',
        });
      } else {
        blob = new Blob([cii(data, 'xrechnung')], { type: 'application/xml' });
      }
      if (issued) {
        const result = await fetch('/api/finance', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          redirect: 'error',
          body: JSON.stringify({
            type: 'archiveExport',
            id: invoice.id,
            file: await encode(blob),
            format: pdf ? 'pdf' : 'xml',
          }),
        });
        if (!result.ok)
          throw new Error('Das Original konnte nicht archiviert werden. Bitte Freigabe prüfen.');
      }
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download =
        data.number.replace(/[^a-zA-Z0-9_-]/g, '_') + (pdf ? '-ZUGFeRD.pdf' : '-XRechnung.xml');
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Export fehlgeschlagen.');
    } finally {
      setBusy(false);
    }
  }
  const supported =
    ['DRAFT', 'ENTWURF', 'SENT', 'PENDING', 'OVERDUE'].includes(invoice.status) &&
    ([7, 19].includes(invoice.taxRate) ||
      (invoice.taxRate === -1 &&
        invoice.lineRates?.length === invoice.items.length &&
        invoice.lineRates.every((r) => r === 7 || r === 19))) &&
    invoice.currency === 'EUR' &&
    (!customer.country || customer.country === 'DE') &&
    invoice.items.length > 0;
  return (
    <details className="bg-card rounded-2xl p-5 border border-border">
      <summary className="cursor-pointer font-bold">
        E-Rechnung exportieren · XRechnung und ZUGFeRD
      </summary>
      <p className="my-4 text-muted-foreground">
        Für offene deutsche EUR-Rechnungen mit 7 oder 19 % Umsatzsteuer je Position und
        SEPA-Überweisung.{' '}
        {issued
          ? 'Der Export wird im lokalen Archiv abgelegt.'
          : 'Export ohne Archivierung. Entwürfe vor dem Versand im Finanzbüro freigeben.'}{' '}
        Kein Versand und keine Statusänderung.
      </p>
      {!supported ? (
        <p role="alert">Diese Rechnung wird für den strukturierten Export nicht unterstützt.</p>
      ) : (
        <form onSubmit={submit} autoComplete="off" className="space-y-6">
          {group('Aussteller in Deutschland', [
            'sellerName',
            'sellerStreet',
            'sellerZip',
            'sellerCity',
            'sellerEmail',
            'vat',
            'contact',
            'phone',
            'iban',
          ])}
          {group('Empfänger in Deutschland', [
            'buyerName',
            'buyerStreet',
            'buyerZip',
            'buyerCity',
            'buyerEmail',
            'reference',
          ])}
          {group('Termine', ['issue', 'delivery', 'due'])}
          <fieldset className="space-y-2">
            <legend className="font-bold">Einheiten bestätigen</legend>
            {invoice.items.map((item, i) => (
              <label key={i} className="grid gap-2 sm:grid-cols-2 items-center">
                <span>
                  {i + 1}. {item.description} · {item.quantity} ·{' '}
                  {invoice.lineRates?.[i] ?? invoice.taxRate} %
                </span>
                <select name={'unit' + i} className={inputClass} required defaultValue="">
                  <option value="">Einheit wählen</option>
                  {Object.entries(units).map(([code, name]) => (
                    <option key={code} value={code}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </fieldset>
          <label className="flex gap-2">
            <input type="checkbox" required />
            Ich habe die Angaben, die endgültige Rechnungsnummer und die Zahlungsbedingungen
            geprüft. Die Datei enthält eine reguläre Rechnung.
          </label>
          <div className="flex flex-wrap gap-3">
            <select
              className="rounded-lg border bg-background p-2"
              aria-label="Exportformat"
              name="format"
            >
              <option value="xrechnung">XRechnung 3.0 · XML</option>
              <option value="zugferd">ZUGFeRD · PDF/A-3 mit XML</option>
            </select>
            <button
              disabled={busy}
              className="bg-primary text-primary-foreground rounded-lg px-5 py-3 font-bold"
            >
              {busy ? 'Wird erstellt …' : 'E-Rechnung herunterladen'}
            </button>
          </div>
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
        </form>
      )}
    </details>
  );
}
