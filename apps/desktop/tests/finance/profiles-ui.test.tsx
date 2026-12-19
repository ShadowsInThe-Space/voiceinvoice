import React from 'react';
import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import { it, expect, vi, afterEach } from 'vitest';
import { Profiles } from '../../src/components/finance/Profiles';
import type { Props } from '../../src/components/finance/common';
import type { ProfileCommand } from '../../electron/lib/profiles';

const title = 'Mandanten & Datensicherung';
const password = 'Synthetic-2027-passphrase';
const state = {
  active: 'default',
  next: 'default',
  tenants: [
    { id: 'default', label: 'Hauptmandant' },
    { id: 'a', label: 'Firma A' },
  ],
  automatic: true,
  failed: true,
  secure: true,
  last: new Date().toISOString(),
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
async function mount(): Promise<ReturnType<typeof vi.fn>> {
  const profiles = vi.fn(async (command: ProfileCommand) => ({
    state: { ...state, next: command.type === 'choose' ? command.id : state.next },
    message: 'Übernommen',
  }));
  vi.stubGlobal('voiceinvoice', { profiles });
  render(<Profiles {...({} as Props)} />);
  await screen.findByText('Firma A');
  return profiles;
}
function fill(label: RegExp, value: string): void {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
async function press(name: string): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name }));
  await waitFor(() => expect(screen.queryByText(/Vorgang läuft/)).toBeNull());
}
it('explains unavailable controls in web-only mode', async () => {
  vi.stubGlobal('voiceinvoice', undefined);
  render(<Profiles {...({} as Props)} />);
  expect(screen.getByText(title)).toBeInTheDocument();
  expect(await screen.findByRole('alert')).toHaveTextContent('Desktop-App');
});
it('creates and stages tenants without replacing the active company mid-session', async () => {
  const profiles = await mount();
  await press('Ab Neustart verwenden');
  expect(profiles).toHaveBeenLastCalledWith({ type: 'choose', id: 'a' });
  expect(screen.getByText(/Nach Neustart/)).toHaveTextContent('Firma A');
  expect(screen.getByText(/Aktiv ·/)).toHaveTextContent('Hauptmandant');
  await press('Wechsel zurücknehmen');
  fill(/Neuer Mandant/, 'Firma B');
  await press('Leeren Mandanten anlegen');
  expect(profiles).toHaveBeenLastCalledWith({ type: 'create', label: 'Firma B' });
});
it('checks password confirmation, clears secrets and supports schedule and restore', async () => {
  const profiles = await mount();
  fill(/Sicherungspasswort/, password);
  fill(/Passwort bestätigen/, 'bad');
  await press('Ordner wählen und sichern');
  expect(screen.getByText(/Passwörter stimmen/)).toBeInTheDocument();
  expect(profiles).toHaveBeenCalledTimes(1);
  fill(/Passwort bestätigen/, password);
  await press('Ordner wählen und sichern');
  expect(profiles).toHaveBeenLastCalledWith({ type: 'backup', password });
  expect(screen.getByLabelText(/Sicherungspasswort/)).toHaveValue('');
  await press('Täglich');
  fill(/Sicherungspasswort/, password);
  fill(/Passwort bestätigen/, password);
  await press('Ordner wählen und Automatik aktivieren');
  expect(profiles).toHaveBeenLastCalledWith({ type: 'schedule', password });
  await press('Automatik deaktivieren');
  expect(profiles).toHaveBeenLastCalledWith({ type: 'disable' });
  await press('Wiederherstellen');
  fill(/Name der Kopie/, 'Neuer Mandant');
  fill(/Sicherungspasswort/, password);
  await press('Datei auswählen und wiederherstellen');
  expect(profiles).toHaveBeenLastCalledWith({ type: 'restore', label: 'Neuer Mandant', password });
});
