import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { Mobile } from '@/components/finance/Mobile';
import type { State } from '@/lib/finance/model';

const open = vi.hoisted(() => vi.fn());
vi.mock('@/lib/business/mobile', () => ({ openCapture: open }));
const remote = vi.fn();
const run = vi.fn();
const click = (name: string): void => {
  fireEvent.click(screen.getByRole('button', { name }));
};

beforeEach(() => {
  remote.mockReset();
  run.mockReset();
  open.mockReset();
  vi.stubGlobal('fetch', remote);
  vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:test'), revokeObjectURL: vi.fn() });
  render(<Mobile s={{} as State} run={run} />);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function unlock(): void {
  fireEvent.change(screen.getByLabelText(/Datei vom/), {
    target: { files: [new File(['test'], 'test.vimobile')] },
  });
  fireEvent.change(screen.getByLabelText('Übertragungscode'), { target: { value: 'synthetic' } });
  fireEvent.submit(screen.getByLabelText('Übertragungscode').closest('form')!);
}
it('keeps damaged handoffs local and discards a valid preview without a network request', async () => {
  open
    .mockRejectedValueOnce(new Error('private-example'))
    .mockResolvedValueOnce(new Blob(['test'], { type: 'image/jpeg' }));
  unlock();
  expect(await screen.findByRole('alert')).toHaveTextContent('Datei oder Code ungültig');
  fireEvent.submit(screen.getByLabelText('Übertragungscode').closest('form')!);
  expect(await screen.findByAltText('Belegvorschau')).toBeVisible();
  click('Vorschau verwerfen');
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test');
  expect(remote).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Übertragungscode')).toHaveValue('');
});
it.each([
  ['image/png', false, 'png'],
  ['image/jpeg', true, 'jpg'],
] as const)(
  'imports %s only on request, preserving vision choice',
  async (type, vision, format) => {
    open.mockResolvedValueOnce(new Blob(['test'], { type }));
    run.mockResolvedValueOnce(undefined).mockResolvedValueOnce({ selected: 'receipt' });
    unlock();
    const consent = await screen.findByRole('checkbox');
    expect(consent).not.toBeChecked();
    if (vision) fireEvent.click(consent);
    expect(run).not.toHaveBeenCalled();
    click('Als ungeprüften Beleg übernehmen');
    expect(await screen.findByRole('alert')).toHaveTextContent('Import fehlgeschlagen');
    click('Als ungeprüften Beleg übernehmen');
    expect(await screen.findByRole('link')).toHaveAttribute('href', '/finance?tab=Eingang');
    expect(run).toHaveBeenCalledWith({ type: 'import', file: 'dGVzdA==', vision, format });
    click('Weitere Datei öffnen');
    expect(screen.getByLabelText('Übertragungscode')).toHaveValue('');
    expect(remote).not.toHaveBeenCalled();
  }
);
it('requires distinct actions for Neobox and saving a corrected local draft', async () => {
  const text = 'Zwei Stunden Beratung';
  const invoice = {
    customer: { name: 'Unbekannter Kunde' },
    items: [{ id: 'one', description: 'Beratung', quantity: 2, unitPrice: 80 }],
    taxRate: 19,
    total: 190.4,
  };
  open.mockResolvedValueOnce(new Blob(['audio'], { type: 'audio/mp4' }));
  remote
    .mockResolvedValueOnce({ ok: false })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ text, invoice }) })
    .mockResolvedValueOnce({ ok: false })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ success: false }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ success: true, invoiceId: 'test' }) });
  unlock();
  const transcribe = await screen.findByText('Diktat auf der Neobox auswerten');
  expect(remote).not.toHaveBeenCalled();
  fireEvent.click(transcribe);
  expect(await screen.findByRole('alert')).toHaveTextContent('Auswertung fehlgeschlagen');
  fireEvent.click(transcribe);
  expect(await screen.findByText(text)).toBeVisible();
  expect(remote).toHaveBeenCalledTimes(2);
  expect(remote.mock.calls[0][0]).toBe('/api/mobile');
  expect(remote.mock.calls[0][1].body.get('audio').type).toBe('audio/mp4');
  const save = 'Als lokalen Entwurf speichern';
  expect(screen.getByText(save)).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Rechnung an'), { target: { value: 'Musterfalter' } });
  for (let i = 0; i < 2; i++) {
    click(save);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Entwurf konnte nicht gespeichert werden'
    );
  }
  click(save);
  expect(await screen.findByRole('link')).toHaveAttribute('href', '/invoices/new?edit=test');
  expect(remote.mock.calls[4][0]).toBe('/api/invoices/save');
  expect(JSON.parse(remote.mock.calls[4][1].body)).toEqual({
    invoice: { ...invoice, customer: { name: 'Musterfalter' }, status: 'DRAFT' },
  });
});
