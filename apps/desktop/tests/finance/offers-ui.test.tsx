import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Offers, Timesheets } from '../../src/components/finance/Offers';
import type { State } from '../../src/lib/finance/model';
import type { Register, Offer } from '../../src/lib/business/offers-model';
const s = { today: '2026-03-01', customers: [{ id: 'one', name: 'Beispielstudio' }] } as State;
const props = { s, run: vi.fn() };
const network = vi.fn();
const record = {
  number: 'AN-1',
  party: 'Beispielstudio',
  id: 'version-1',
  version: 1,
  issued: s.today,
  validUntil: '2026-05-01',
  terms: 10,
  note: 'Beispiel',
  issuer: 'Demo',
  customerId: 'one',
  items: [{ quantity: 2, description: 'Satz', unitPrice: 80, total: 160 }],
  subtotal: 160,
  taxAmount: 30.4,
  total: 190.4,
  rate: 19,
  status: 'issued',
} satisfies Offer;
const empty: Register = { projects: [], entries: [], offers: [] };
function reply(data: Partial<Register>): void {
  network.mockResolvedValueOnce(Response.json({ register: { ...empty, ...data } }));
}
function text(label: string, value: string): void {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function click(label: string | RegExp): void {
  fireEvent.click(screen.getByText(label));
}
async function ready(): Promise<void> {
  await waitFor(() => expect(screen.getByText('Liste aktualisieren')).toBeEnabled());
}
function last(): unknown {
  return JSON.parse(network.mock.calls.at(-1)![1].body as string);
}
const transcript = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/speech/transcribe', () => ({ transcribeSpeech: transcript }));
const stopped = vi.fn();
const devices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
beforeEach(() => {
  vi.stubGlobal('fetch', network);
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  vi.stubGlobal(
    'MediaRecorder',
    class Mock {
      state = 'inactive';
      ondataavailable?: (e: { data: Blob }) => void;
      onstop?: () => void;
      constructor(public stream: MediaStream) {}
      start(): void {
        this.state = 'recording';
      }
      stop(): void {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['demo']) });
        this.onstop?.();
      }
    }
  );
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => ({
        getTracks: (): { stop: typeof stopped }[] => [{ stop: stopped }],
      })),
    },
  });
});
afterEach(() => {
  cleanup();
  network.mockReset();
  transcript.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (devices) Object.defineProperty(navigator, 'mediaDevices', devices);
  else Reflect.deleteProperty(navigator, 'mediaDevices');
});
async function dictate(text: string): Promise<void> {
  transcript.mockResolvedValueOnce({ success: true, text });
  click('Diktieren');
  fireEvent.click(await screen.findByText('Aufnahme beenden'));
  await screen.findByText('Diktieren');
  expect(stopped).toHaveBeenCalled();
}
it('reviews AI lines before issue, prints a fixed version and requires acceptance before conversion', async () => {
  reply({});
  render(<Offers {...props} />);
  await ready();
  text('Kunde', 'one');
  text('Anbieter und Anschrift', 'Demo');
  text('Gültig bis', '2026-05-01');
  text('Zahlungsziel in Tagen', '10');
  text('Umsatzsteuer', '7');
  text('Gesprächsnotizen für die Neobox', 'Satzarbeiten');
  await dictate('zwei Stunden');
  network.mockResolvedValueOnce(
    Response.json({ items: [{ quantity: 2, description: 'Satz', unitPrice: 80 }] })
  );
  click('Positionen mit Neobox vorschlagen');
  await ready();
  expect(last()).toEqual({ type: 'suggest', text: 'Satzarbeiten zwei Stunden' });
  expect(screen.getByDisplayValue('Satz')).toBeVisible();
  text('Leistung 1', 'Layout');
  text('Menge', '2.5');
  text('Einzelpreis netto (€)', '50');
  text('Bedingungen und Hinweise für den Kunden', 'Beispiel');
  click('Position ergänzen');
  expect(screen.getByLabelText('Leistung 2')).toBeVisible();
  fireEvent.click(screen.getAllByText('Entfernen')[1]);
  reply({ offers: [record] });
  click('Angebot ausstellen');
  await ready();
  expect(last()).toMatchObject({
    type: 'issue',
    offer: {
      issuer: 'Demo',
      rate: 7,
      terms: 10,
      customerId: 'one',
      items: [{ description: 'Layout', quantity: 2.5, unitPrice: 50 }],
    },
  });
  expect(screen.queryByText('Rechnungsentwurf erstellen')).toBeNull();
  const print = vi.spyOn(window, 'print').mockImplementation(() => {
    expect(document.getElementById('offer-sheet')).toHaveTextContent('Angebot AN-1');
  });
  click('Drucken / PDF');
  expect(print).toHaveBeenCalledOnce();
  click('Neue Version vorbereiten');
  expect(screen.getByDisplayValue('Satz')).toBeInTheDocument();
  click('Revision abbrechen');
  expect(screen.queryByText('Neue Version ausstellen')).toBeNull();
  click('Neue Version vorbereiten');
  reply({ offers: [record] });
  click('Neue Version ausstellen');
  await ready();
  expect(last()).toMatchObject({ previous: 'version-1' });
  reply({
    offers: [
      { ...record, status: 'accepted', acceptedVia: 'portal', acceptedAt: '2026-03-01T10:00:00Z' },
    ],
  });
  click('Annahme erfassen');
  await ready();
  expect(last()).toEqual({ type: 'accept', id: 'version-1', version: 1 });
  network.mockResolvedValueOnce(
    Response.json({
      invoiceId: 'test',
      register: { ...empty, offers: [{ ...record, status: 'invoiced', invoiceId: 'test' }] },
    })
  );
  click('Rechnungsentwurf erstellen');
  await ready();
  expect(last()).toEqual({ type: 'convert', id: 'version-1' });
  expect(screen.getByText('Zum Rechnungsentwurf')).toHaveAttribute('href', '/finance?invoice=test');
});

it('preserves manual entry after failed extraction and hides acceptance for expired versions', async () => {
  reply({ offers: [{ ...record, validUntil: '2026-01-01' }] });
  render(<Offers {...props} />);
  await ready();
  expect(screen.getByText(/Abgelaufen/)).toBeInTheDocument();
  expect(screen.queryByText('Annahme erfassen')).toBeNull();
  text('Leistung 1', 'Test');
  text('Gesprächsnotizen für die Neobox', 'Manuell');
  network.mockResolvedValueOnce(Response.json({ error: 'Gesperrt' }, { status: 403 }));
  click('Positionen mit Neobox vorschlagen');
  await ready();
  expect(screen.getByRole('alert')).toHaveTextContent('Gesperrt');
  expect(screen.getByLabelText('Leistung 1')).toHaveValue('Test');
  network.mockRejectedValueOnce(new Error('offline'));
  click('Liste aktualisieren');
  await ready();
  expect(screen.getByRole('alert')).toHaveTextContent('nicht erreichbar');
  vi.mocked(navigator.mediaDevices.getUserMedia).mockRejectedValueOnce(new Error('blocked'));
  click('Diktieren');
  await screen.findByText(/Diktat nicht verfügbar/);
});

it('records and bills selected project time only after review, including the persistent timer controls', async () => {
  reply({});
  render(<Timesheets {...props} />);
  await ready();
  text('Kunde', 'one');
  text('Projektname', 'Layout');
  text('Stundensatz netto (€)', '100');
  text('Zahlungsziel in Tagen', '14');
  text('Umsatzsteuer', '7');
  const project = {
    id: 'p',
    customerId: 'one',
    rate: 7 as const,
    terms: 14,
    name: 'Layout',
    hourlyRate: 100,
  };
  const projects = [project];
  reply({ projects });
  click('Projekt anlegen');
  await ready();
  expect(last()).toMatchObject({ type: 'project', project: { rate: 7, hourlyRate: 100 } });
  await dictate('90 Minuten Layout');
  expect(screen.getByLabelText('Minuten')).toHaveValue(90);
  expect(screen.getByLabelText('Tätigkeit')).toHaveValue('Layout');
  text('Leistungstag', '2026-02-28');
  text('Minuten', '45');
  const entry = { id: 'e', projectId: 'p', date: '2026-02-28', description: 'Layout', minutes: 45 };
  const entries = [entry];
  reply({ projects, entries });
  click('Zeit eintragen');
  await ready();
  expect(last()).toMatchObject({ type: 'record', projectId: 'p', minutes: 45, date: entry.date });
  text('Tätigkeit', 'Design');
  const timer = {
    id: 'timer',
    projectId: 'p',
    description: 'Design',
    startedAt: Date.now(),
    date: s.today,
  };
  reply({ projects, entries, timer });
  click('Stoppuhr starten');
  await ready();
  expect(last()).toMatchObject({ type: 'start', description: 'Design' });
  reply({ projects, entries });
  click('Stoppuhr verwerfen');
  await ready();
  expect(last()).toEqual({ type: 'discardTimer', id: 'timer' });
  reply({ projects, entries, timer });
  click('Liste aktualisieren');
  await ready();
  reply({ projects, entries: [entry, { ...entry, id: 'timer', description: 'Design' }] });
  click('Stoppen und eintragen');
  await ready();
  expect(last()).toEqual({ type: 'stop', id: 'timer' });
  reply({ projects, entries });
  fireEvent.click(screen.getAllByText('Eintrag entfernen')[1]);
  await ready();
  expect(last()).toEqual({ type: 'remove', id: 'timer' });
  const check = screen.getByRole('checkbox');
  fireEvent.click(check);
  fireEvent.click(check);
  fireEvent.click(check);
  expect(screen.getByText(/80,25/)).toBeVisible();
  reply({ projects, entries: [{ ...entry, invoiceId: 'billed' }] });
  click(/Auswahl abrechnen/);
  await ready();
  expect(last()).toEqual({ type: 'bill', projectId: 'p', ids: ['e'] });
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.getByText('Zum Rechnungsentwurf')).toHaveAttribute(
    'href',
    '/finance?invoice=billed'
  );
});
