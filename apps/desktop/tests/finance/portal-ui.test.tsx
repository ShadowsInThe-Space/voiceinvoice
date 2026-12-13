import React from 'react';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { render, waitFor, screen, fireEvent, cleanup } from '@testing-library/react';
import { Portal } from '../../src/components/finance/Portal';
import type { State } from '../../src/lib/finance/model';

const s = { docs: [{ direction: 'out', state: 'approved', id: 'local' }] } as State;
const view = {
  configured: true,
  choices: [{ selection: 'first', label: 'Beispielkunde GmbH · R1', remaining: 19 }],
  links: [],
};
const endpoint = vi.fn();
const link = {
  id: 'link',
  label: 'Angebot 1',
  offer: { id: 'version-1' },
  expires: Date.now() + 10000,
};
const confirmation = vi.fn();
function reply(data: unknown, ok = true): void {
  endpoint.mockResolvedValueOnce({ ok, json: () => Promise.resolve(data) });
}
beforeEach(() => {
  vi.stubGlobal('fetch', endpoint);
  vi.stubGlobal('confirm', confirmation);
  confirmation.mockReturnValue(true);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('does not publish without a configured server, selection and operator approval', async () => {
  reply({ ...view, configured: false });
  render(<Portal s={s} run={vi.fn()} />);
  await screen.findByText(/Portal noch nicht eingerichtet/);
  expect(screen.getByText(/fehlt der Export/)).toBeInTheDocument();
  expect(screen.getByText('Link erstellen')).toBeDisabled();
  expect(endpoint).toHaveBeenCalledTimes(1);
});

it('requires a separate decision for payment codes, shows a secret once and reloads without it', async () => {
  const url = 'https://test.invalid/#example';
  reply(view);
  reply({ ...view, url });
  reply(view);
  render(<Portal s={s} run={vi.fn()} />);
  await screen.findByText(/Beispielkunde/);
  fireEvent.change(screen.getByLabelText('Dokument'), { target: { value: 'first' } });
  fireEvent.change(screen.getByLabelText('Gültigkeit'), { target: { value: '7' } });
  const code = screen.getByRole('checkbox');
  expect(code).not.toBeChecked();
  fireEvent.click(code);
  confirmation.mockReturnValueOnce(false);
  fireEvent.click(screen.getByText('Link erstellen'));
  expect(endpoint).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('Link erstellen'));
  const secret = await screen.findByDisplayValue(url);
  expect(JSON.parse(endpoint.mock.calls[1][1].body)).toEqual({
    type: 'publish',
    payment: true,
    days: 7,
    selection: 'first',
  });
  fireEvent.focus(secret);
  fireEvent.click(screen.getByText('Link kopieren'));
  await screen.findByText(/vollständigen Link/);
  fireEvent.click(screen.getByText('Neu laden'));
  await waitFor(() => expect(screen.queryByDisplayValue(url)).not.toBeInTheDocument());
});

it('accepts a verified reply on explicit action and revokes an existing link', async () => {
  reply({ ...view, links: [link] });
  reply({ ...view, message: 'Übernommen', links: [{ ...link, received: Date.now() }] });
  reply({ ...view, links: [{ ...link, revoked: true }] });
  render(<Portal s={s} run={vi.fn()} />);
  fireEvent.click(await screen.findByText(/Annahme abrufen/));
  await screen.findByText(/Angenommen am/);
  expect(JSON.parse(endpoint.mock.calls[1][1].body)).toEqual({ type: 'accept', id: 'link' });
  fireEvent.click(screen.getByText('Widerrufen'));
  await screen.findByText('Widerrufen', { selector: 'p' });
  expect(JSON.parse(endpoint.mock.calls[2][1].body)).toEqual({ type: 'revoke', id: 'link' });
  expect(screen.queryByRole('button', { name: 'Widerrufen' })).toBeNull();
});

it('reports a server refusal or disconnected desktop without exposing raw errors', async () => {
  reply({ message: 'Sicherheitsprüfung fehlgeschlagen' }, false);
  endpoint.mockRejectedValueOnce(new Error('private-service'));
  render(<Portal s={s} run={vi.fn()} />);
  await screen.findByText('Sicherheitsprüfung fehlgeschlagen');
  fireEvent.click(screen.getByText('Neu laden'));
  await screen.findByText('Lokaler Dienst nicht erreichbar.');
  expect(screen.queryByText(/private-service/)).toBeNull();
});
