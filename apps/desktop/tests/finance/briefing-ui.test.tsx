import React from 'react';
import { render, cleanup, screen, fireEvent, act } from '@testing-library/react';
import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { businessReport } from '@voiceinvoice/financial-engine';
import { Morning, Planning } from '@/components/finance/Briefing';
import { priorities } from '@/lib/business/briefing';

const report = businessReport({
  today: '2026-04-04',
  docs: [
    {
      id: '1',
      direction: 'in',
      state: 'approved',
      paid: '',
      reversed: '',
      fields: {
        issue: '2026-04-01',
        due: '2026-05-01',
        gross: 11.9,
        net: 10,
        tax: 1.9,
        account: '4930',
      },
    },
    {
      id: '2',
      direction: 'in',
      state: 'pending',
      paid: '',
      reversed: '',
      fields: { issue: '', due: '', gross: 0, net: 0, tax: 0, account: '4930' },
    },
  ],
  invoices: [{ id: 'fake', status: 'DRAFT', due: '', total: 5 }],
  contracts: [],
});
const request = vi.fn();
beforeEach(() => {
  localStorage.clear();
  request.mockResolvedValue({
    ok: true,
    json: async () => ({ report, order: priorities(report) }),
  });
  vi.stubGlobal('fetch', request);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.resetAllMocks();
  localStorage.clear();
});
it('renders the expense report and sends the selected scenario only on request', async () => {
  render(<Planning />);
  await screen.findByText(/Konto 4930/);
  expect(screen.getByText('Rechnungsentwürfe freigeben')).toHaveAttribute(
    'href',
    '/finance?tab=Freigabe'
  );
  fireEvent.change(screen.getByLabelText('Zeitraum'), { target: { value: 'quarter' } });
  fireEvent.change(screen.getByLabelText(/Zusätzliche/), { target: { value: '27.5' } });
  fireEvent.click(screen.getByLabelText(/Neobox sortieren/));
  expect(request).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce({ ok: false, status: 403 });
  fireEvent.click(screen.getByText('Auswertung aktualisieren'));
  expect(await screen.findByRole('alert')).toHaveTextContent('gesperrt');
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({
    period: 'quarter',
    reservePercent: 27.5,
    prioritize: true,
  });
});
it('requires opt-in and shows a local morning summary once a day', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-04-04T07:05:00Z'));
  render(
    <>
      <Morning />
      <Planning />
    </>
  );
  await act(async () => {});
  expect(screen.queryByLabelText('Morgenbriefing')).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByLabelText(/Täglich ab/));
  });
  expect(screen.getByLabelText('Morgenbriefing')).toHaveTextContent('Tagesüberblick');
  fireEvent.click(screen.getByText('Schließen'));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15 * 60000);
  });
  expect(request).toHaveBeenCalledTimes(2);
  expect(screen.queryByLabelText('Morgenbriefing')).toBeNull();
  fireEvent.click(screen.getByLabelText(/Täglich ab/));
  expect(JSON.stringify(localStorage)).not.toContain('4930');
});

it('calculates the scenario on explicit request and displays the applied assumptions', async () => {
  render(<Planning />);
  await screen.findByText(/Konto 4930/);
  fireEvent.click(screen.getByLabelText(/Erwartete Beträge/));
  fireEvent.change(screen.getByLabelText('Umsatz netto in EUR'), { target: { value: '100' } });
  fireEvent.change(screen.getByLabelText('Steuersatz für Umsatz'), { target: { value: '7' } });
  const expected = { sales: { net: 100, rate: 7 }, costs: { net: 0, rate: 19 } };
  const projection = { expected, profit: '90.00', vat: '5.10', reserve: '5.10' };
  request.mockResolvedValueOnce({
    ok: true,
    json: async () => ({ report: { ...report, tax: { ...report.tax, projection } }, order: [] }),
  });
  fireEvent.click(screen.getByText('Auswertung aktualisieren'));
  expect(await screen.findByText(/Voraussichtliche Rücklage/)).toHaveTextContent('5,10');
  expect(JSON.parse(request.mock.calls[1][1].body).expected).toEqual(expected);
});
