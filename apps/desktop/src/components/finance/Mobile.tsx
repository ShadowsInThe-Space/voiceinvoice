import React, { useEffect, useState } from 'react';
import { openCapture } from '@/lib/business/mobile';
import { eur } from '@/lib/finance/model';
import type { VoiceInvoiceDraft } from '@/lib/pipeline/voice-invoice-draft';
import { Input, btn, encode, panel, primary, small, type Props } from './common';

type Preview = { text: string; invoice: VoiceInvoiceDraft };

function Media({ blob }: { blob: Blob }): React.ReactElement {
  const [url, set] = useState('');
  useEffect(() => {
    const source = URL.createObjectURL(blob);
    set(source);
    return (): void => URL.revokeObjectURL(source);
  }, [blob]);
  return blob.type.startsWith('audio/') ? (
    <audio className="w-full" src={url} controls preload="metadata" />
  ) : (
    <img className="max-h-80 max-w-full object-contain" src={url} alt="Belegvorschau" />
  );
}

/**
 * Open one offline recording for this profile. Both Neobox submission and storage are explicit.
 * @param root0 - Finance dashboard actions.
 * @param root0.run - Authenticated pending-receipt import.
 * @returns Operator review for an encrypted handoff.
 */
export function Mobile({ run }: Props): React.ReactElement {
  const [file, setFile] = useState<File>();
  const [code, setCode] = useState('');
  const [media, setMedia] = useState<Blob>();
  const [vision, setVision] = useState(false);
  const [preview, setPreview] = useState<Preview>();
  const [customer, setCustomer] = useState('');
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function reset(): void {
    setFile(undefined);
    setCode('');
    setMedia(undefined);
    setPreview(undefined);
    setVision(false);
    setCustomer('');
    setSaved('');
    setError('');
  }
  async function perform(task: () => Promise<void>, failure: string): Promise<void> {
    setBusy(true);
    setError('');
    try {
      await task();
    } catch {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }
  async function unlock(): Promise<void> {
    if (!file) return;
    const original = await openCapture(file, code);
    setMedia(original);
    setFile(undefined);
    setCode('');
  }
  async function receipt(blob: Blob): Promise<void> {
    const result = await run({
      type: 'import',
      format: blob.type === 'image/png' ? 'png' : 'jpg',
      file: await encode(blob),
      vision,
    });
    if (!result?.selected) throw new Error();
    reset();
    setSaved('/finance?tab=Eingang');
  }
  async function transcribe(blob: Blob): Promise<void> {
    const form = new FormData();
    form.set('audio', blob, 'diktat.' + blob.type.split('/')[1]);
    const response = await fetch('/api/mobile', { method: 'POST', body: form, redirect: 'error' });
    if (!response.ok) throw new Error();
    const draft: Preview = await response.json();
    setCustomer(draft.invoice.customer.name);
    setPreview(draft);
  }
  async function save(invoice: VoiceInvoiceDraft): Promise<void> {
    const response = await fetch('/api/invoices/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'error',
      body: JSON.stringify({
        invoice: { ...invoice, customer: { name: customer.trim() }, status: 'DRAFT' },
      }),
    });
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (!data.success || !data.invoiceId) throw new Error();
    reset();
    setSaved('/invoices/new?edit=' + encodeURIComponent(data.invoiceId));
  }
  return (
    <section className={panel}>
      <h2 className="text-xl font-semibold">Mobil erfasste Belege und Diktate</h2>
      <p className={small}>
        Aktiven Mandanten prüfen. Die Datei wird auf diesem Gerät entschlüsselt. Den Code getrennt
        von der Datei aufbewahren.
      </p>
      {saved && (
        <div role="status" className="space-y-3">
          <p>Übernommen. Bitte die Angaben vor der Freigabe prüfen.</p>
          <a className="underline" href={saved}>
            {saved.startsWith('/finance') ? 'Zum Eingang' : 'Entwurf bearbeiten'}
          </a>
        </div>
      )}
      {!media && !saved && (
        <form
          className="space-y-4"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            void perform(
              unlock,
              'Datei oder Code ungültig. Bitte die unveränderte Datei und den vollständigen Code verwenden.'
            );
          }}
        >
          <Input
            label="Datei vom Smartphone (.vimobile)"
            required
            type="file"
            accept=".vimobile"
            disabled={busy}
            onChange={(event) => {
              reset();
              setFile(event.target.files?.[0]);
            }}
          />
          <Input
            label="Übertragungscode"
            type="password"
            autoComplete="off"
            value={code}
            disabled={busy}
            required
            maxLength={64}
            onChange={(event) => setCode(event.target.value)}
          />
          <button className={primary} disabled={!file || !code || busy}>
            Lokal entschlüsseln
          </button>
        </form>
      )}
      {media && (
        <>
          <Media blob={media} />
          {media.type.startsWith('image/') ? (
            <div className="space-y-4">
              <label className="block">
                <input
                  type="checkbox"
                  checked={vision}
                  disabled={busy}
                  onChange={(event) => setVision(event.target.checked)}
                />{' '}
                Originalfoto einschließlich Metadaten zur Erkennung an die eigene Neobox senden
              </label>
              <button
                className={primary}
                disabled={busy}
                onClick={() =>
                  void perform(
                    () => receipt(media),
                    'Import fehlgeschlagen. Dublette und bei Bilderkennung die Neobox prüfen.'
                  )
                }
              >
                Als ungeprüften Beleg übernehmen
              </button>
            </div>
          ) : !preview ? (
            <div className="space-y-4">
              <p>
                Nur die eigene Neobox verarbeitet Audio und Text. Es erfolgt kein Wechsel zu Google.
              </p>
              <button
                className={primary}
                disabled={busy}
                onClick={() =>
                  void perform(
                    () => transcribe(media),
                    'Auswertung fehlgeschlagen. Diktat, Neobox und Agentenrechte prüfen.'
                  )
                }
              >
                Diktat auf der Neobox auswerten
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <p className="rounded-lg bg-muted p-3 break-words">{preview.text}</p>
              <Input
                label="Rechnung an"
                value={customer}
                disabled={busy}
                onChange={(event) => setCustomer(event.target.value)}
              />
              {preview.invoice.items.map((line) => (
                <p key={line.id} className="break-words">
                  {line.quantity} × {line.description} · {eur(line.unitPrice)} netto
                </p>
              ))}
              <p>
                <strong>{eur(preview.invoice.total)} brutto</strong> · {preview.invoice.taxRate} %
                USt.
              </p>
              <button
                className={primary}
                disabled={busy || !customer.trim() || customer.trim() === 'Unbekannter Kunde'}
                onClick={() =>
                  void perform(
                    () => save(preview.invoice),
                    'Entwurf konnte nicht gespeichert werden. Prüfen Sie, ob diese Aufnahme bereits übernommen wurde.'
                  )
                }
              >
                Als lokalen Entwurf speichern
              </button>
            </div>
          )}
        </>
      )}
      {busy && <p role="status">Bitte warten …</p>}
      {error && (
        <p className="text-red-700" role="alert">
          {error}
        </p>
      )}
      {(media || saved) && (
        <button className={btn} disabled={busy} onClick={reset}>
          {saved ? 'Weitere Datei öffnen' : 'Vorschau verwerfen'}
        </button>
      )}
    </section>
  );
}
