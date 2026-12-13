import React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, cleanup, waitFor } from '@testing-library/react';
import { Approvals, Archive, Bank, Closing } from '../../src/components/finance/Books';
import { Inbox } from '../../src/components/finance/Inbox';
import { type Doc, type InvoiceRow, type State } from '../../src/lib/finance/model';

const row: InvoiceRow = {
  id: 'i',
  number: 'RP-100',
  party: 'Buchladen Probe',
  customerId: 'p',
  date: '2027-01-03',
  due: '2027-01-17',
  terms: 14,
  version: 'v',
  status: 'DRAFT',
  subtotal: 110,
  taxRate: 19,
  taxAmount: 20.9,
  total: 130.9,
  items: [
    { description: 'Druck', unitPrice: 100, quantity: 1, total: 100 },
    { description: 'Buch', unitPrice: 10, quantity: 1, total: 10 },
  ],
};
const doc: Doc = {
  id: 'i',
  direction: 'out',
  digest: 'abc',
  items: ['Druck', 'Buch'],
  notes: [],
  format: 'json',
  state: 'approved',
  paid: '',
  created: row.date,
  reversed: '',
  keep: '2035-12-31',
  fields: {
    number: row.number,
    party: row.party,
    description: 'Druck',
    issue: row.date,
    due: row.due,
    net: 110,
    tax: 19.7,
    gross: 129.7,
    rate: 19,
    account: '8400',
    iban: '',
    breakdown: [
      { rate: 19, net: 100, tax: 19, gross: 119 },
      { rate: 7, net: 10, tax: 0.7, gross: 10.7 },
    ],
  },
};
const s: State = {
  docs: [],
  invoices: [row],
  history: [],
  customers: [],
  profiles: [],
  contracts: [],
  periods: [],
  versions: {},
  today: row.date,
  bank: [],
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
function change(label: RegExp, value: string): void {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
it('requires approval of the total after assigning a different VAT group', () => {
  const run = vi.fn();
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
  render(<Approvals s={s} focus={row.id} run={run} />);
  change(/Umsatzsteuer Position 2/, '7');
  change(/Zahlungsziel/, '20');
  expect(screen.getByText(/Gemischte Sätze/)).toBeInTheDocument();
  fireEvent.click(screen.getByText('Verbindlich freigeben'));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('129,70'));
  expect(run).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Verbindlich freigeben'));
  expect(run).toHaveBeenCalledWith({
    type: 'issue',
    terms: 20,
    rates: [19, 7],
    version: row.version,
    id: row.id,
  });
});
it('previews the remaining amount and blocks premature final billing', () => {
  const run = vi.fn();
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  const { rerender } = render(<Approvals s={s} focus={row.id} run={run} />);
  fireEvent.click(screen.getByText('Abschlagsrechnung erstellen'));
  change(/Abschlag netto/, '50');
  expect(screen.getByText(/Rest 71,40/)).toBeInTheDocument();
  fireEvent.click(screen.getByText('Abschlag freigeben'));
  expect(run).toHaveBeenCalledWith({ type: 'advance', id: 'i', terms: 14, version: 'v', net: 50 });
  rerender(
    <Approvals
      s={{ ...s, docs: [{ ...doc, id: 'a', kind: 'advance', relatedId: 'i' }] }}
      focus={row.id}
      run={run}
    />
  );
  expect(screen.getByText('Verbindlich freigeben')).toBeDisabled();
});
it('previews a rate-specific correction and records only confirmed credits', async () => {
  const run = vi.fn().mockResolvedValue({});
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(<Archive s={{ ...s, docs: [doc] }} run={run} focus="i" />);
  fireEvent.click(screen.getByText('Kaufmännische Gutschrift'));
  change(/Korrekturgrund/, 'Fehler');
  change(/Steuergruppe/, '7');
  change(/Gutschrift netto/, '11');
  expect(screen.getByText('Gutschrift buchen')).toBeDisabled();
  change(/Gutschrift netto/, '10');
  expect(screen.getByText(/Gutschrift · Rest 119,00/)).toBeInTheDocument();
  fireEvent.click(screen.getByText('Gutschrift buchen'));
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'credit', rate: 7, net: 10, reason: 'Fehler' })
  );
  await waitFor(() => expect(screen.getByLabelText(/Gutschrift netto/)).toHaveValue(null));
  change(/Lieferant, Kunde/, 'nicht vorhanden');
  expect(screen.getByText(/Keine passenden Belege/)).toBeInTheDocument();
  fireEvent.click(screen.getByText('Integrität prüfen'));
  expect(run).toHaveBeenCalledWith({ type: 'verify' });
});
it('requires selecting a partial payment candidate and exposes the outstanding balance', () => {
  const run = vi.fn();
  render(
    <Bank
      run={run}
      s={{
        ...s,
        docs: [{ ...doc, credited: 10.7 }],
        bank: [
          {
            id: 'bank',
            amount: 30,
            party: row.party,
            purpose: row.number,
            matches: ['i'],
            date: row.date,
          },
        ],
      }}
    />
  );
  expect(screen.getByText('Zahlung bestätigen')).toBeDisabled();
  expect(screen.getByRole('option', { name: /119,00/ })).toBeInTheDocument();
  change(/Passende Rechnung/, 'i');
  fireEvent.click(screen.getByText('Teilzahlung bestätigen'));
  expect(run).toHaveBeenCalledWith({ type: 'match', id: 'i', transaction: 'bank' });
});
it('shows tax groups from the original in review and submits them unchanged', () => {
  const run = vi.fn();
  render(
    <Inbox
      s={{ ...s, docs: [{ ...doc, direction: 'in', state: 'pending', format: 'xml' }] }}
      run={run}
      selected="i"
      select={vi.fn()}
    />
  );
  expect(screen.getByLabelText(/Netto in/)).toHaveAttribute('readonly');
  expect(screen.getByText(/7 % · 10,00/)).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText(/Hinweise geprüft/));
  fireEvent.click(screen.getByText('Eingang freigeben'));
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'approve', fields: doc.fields })
  );
});
it('passes the reviewed period and account settings to the exporter', () => {
  const run = vi.fn();
  render(<Closing run={run} s={{ ...s, docs: [doc] }} />);
  change(/Beraternummer/, '1234');
  change(/Mandantennummer/, '34');
  fireEvent.click(screen.getByText('DATEV-Stapel herunterladen'));
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'datev',
      settings: expect.objectContaining({ month: '2027-01', advisor: '1234', client: '34' }),
    })
  );
});
it('builds tax groups for a scanned receipt without trusting OCR totals', () => {
  const run = vi.fn();
  const fields = { ...doc.fields, breakdown: undefined };
  render(
    <Inbox
      s={{ ...s, docs: [{ ...doc, direction: 'in', state: 'pending', format: 'jpg', fields }] }}
      run={run}
      selected="i"
      select={vi.fn()}
    />
  );
  fireEvent.click(screen.getByLabelText('Mehrere Steuersätze erfassen'));
  change(/Nettoanteil 19/, '100');
  expect(screen.getByText('Eingang freigeben')).toBeDisabled();
  change(/Nettoanteil 7/, '10');
  expect(screen.getByLabelText(/Brutto in/)).toHaveValue(129.7);
  fireEvent.click(screen.getByLabelText(/Hinweise geprüft/));
  fireEvent.click(screen.getByText('Eingang freigeben'));
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'approve', fields: doc.fields })
  );
});
