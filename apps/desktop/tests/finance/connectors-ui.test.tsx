import React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ConnectorMonitor, Connectors } from '../../src/components/finance/Connectors';
import type { State } from '../../src/lib/finance/model';

const fetcher = vi.fn();
const refresh = vi.fn();
const props = {
  s: { bank: [], docs: [{ state: 'pending' }] } as unknown as State,
  run: vi.fn(),
  refresh,
};
const mail = { enabled: false, last: 0, skipped: 0, imported: 0, failed: false, configured: true };
const state = { mail, bank: { ...mail, configured: false } };
const data = {
  ...state,
  mail: { ...mail, enabled: true, last: 12345, imported: 1, skipped: 2, failed: true },
};

beforeEach(() => {
  fetcher.mockReset();
  refresh.mockReset();
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('shows which connections are missing and never syncs on opening the settings panel', async () => {
  fetcher.mockResolvedValueOnce(Response.json(state));
  render(<Connectors {...props} />);
  expect(await screen.findByText(/Nicht eingerichtet/)).toHaveTextContent('PSD2');
  expect(screen.getByText('Noch kein Abruf')).toBeInTheDocument();
  expect(screen.getByText(/1 Belege im Eingang/)).toBeInTheDocument();
  expect(screen.queryByText('Bankkonto abrufen')).toBeNull();
  expect(fetcher.mock.calls).toHaveLength(1);
  expect(fetcher.mock.calls[0][1].body).toBeUndefined();
});

it('schedules, imports, reports unsupported items, requests a refresh and confirms reset', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  for (const result of [state, { ...state, mail: { ...mail, enabled: true } }, data, state])
    fetcher.mockResolvedValueOnce(Response.json(result));
  render(<Connectors {...props} />);
  const toggle = await screen.findByRole('checkbox');
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).toBeChecked());
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({
    source: 'mail',
    action: 'schedule',
    enabled: true,
  });
  fireEvent.click(screen.getByText('Postfach abrufen'));
  expect(await screen.findByText(/1 neu · 2 übersprungen/)).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('unvollständig');
  expect(refresh).toHaveBeenCalledOnce();
  const reset = screen.getByText('Abrufstand zurücksetzen');
  fireEvent.click(reset);
  expect(fetcher).toHaveBeenCalledTimes(3);
  fireEvent.click(reset);
  await waitFor(() => expect(toggle).not.toBeChecked());
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(JSON.parse(fetcher.mock.calls[3][1].body)).toEqual({ source: 'mail', action: 'reset' });
});

it('handles failed settings and failed pulls without leaking provider messages', async () => {
  fetcher
    .mockResolvedValueOnce(new Response('secret', { status: 403 }))
    .mockResolvedValueOnce(Response.json(state))
    .mockRejectedValueOnce(new Error('secret'));
  const first = render(<Connectors {...props} />);
  expect(await screen.findByRole('alert')).not.toHaveTextContent('secret');
  first.unmount();
  render(<Connectors {...props} />);
  fireEvent.click(await screen.findByText('Postfach abrufen'));
  expect(await screen.findByRole('alert')).not.toHaveTextContent('secret');
});

it('polls the local schedule, signals new imports and cancels the timer on unmount', async () => {
  fetcher.mockResolvedValueOnce(Response.json(state));
  render(<Connectors {...props} />);
  await screen.findByRole('checkbox');
  vi.useFakeTimers();
  fetcher.mockResolvedValueOnce(Response.json(data)).mockRejectedValueOnce(new Error('busy'));
  const app = render(<ConnectorMonitor />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300000);
  });
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ action: 'poll' });
  expect(fetcher).toHaveBeenCalledTimes(3);
  fireEvent.click(screen.getByText('Neue Importdaten laden'));
  expect(refresh).toHaveBeenCalledOnce();
  app.unmount();
  await vi.advanceTimersByTimeAsync(300000);
  expect(fetcher).toHaveBeenCalledTimes(3);
});
