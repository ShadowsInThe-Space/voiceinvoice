import React, { useCallback, useEffect, useState } from 'react';
import { Link2, LockKeyhole } from 'lucide-react';
import type { PortalView } from '@/lib/business/portal';
import { eur } from '@/lib/finance/model';
import { btn, field, panel, primary, small, type Props } from './common';

/**
 * Issue a single expiring customer link with an explicit document and optional payment request.
 * @param props - Desktop finance view.
 * @param props.s - Current profile snapshot.
 * @returns Operator controls and the local publication register.
 */
export function Portal({ s }: Props): React.ReactElement {
  const [state, set] = useState<PortalView>();
  const [selection, choose] = useState('');
  const [days, period] = useState(3);
  const [payment, requestPayment] = useState(false);
  const [busy, lock] = useState(false);
  const [error, warn] = useState('');
  const [notice, notify] = useState('');
  const call = useCallback(async (command: object): Promise<void> => {
    lock(true);
    warn('');
    notify('');
    try {
      const response = await fetch('/api/portal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        redirect: 'error',
        body: JSON.stringify(command),
      });
      const view: PortalView = await response.json();
      if (!response.ok) {
        warn(view.message ?? 'Vorgang fehlgeschlagen.');
        return;
      }
      set(view);
      choose('');
      requestPayment(false);
    } catch {
      warn('Lokaler Dienst nicht erreichbar.');
    } finally {
      lock(false);
    }
  }, []);
  useEffect(() => {
    void call({ type: 'list' });
  }, [call]);
  const selected = state?.choices.find((c) => c.selection === selection);
  const remaining = selected?.remaining ?? 0;
  const docs = s.docs.filter(
    (d) => d.direction === 'out' && d.state === 'approved' && !d.exports?.length
  );
  return (
    <div className="space-y-5">
      <section className={panel}>
        <h2 className="flex items-center gap-2 text-xl font-bold">
          <LockKeyhole aria-hidden size={21} />
          Kundenportal
        </h2>
        <p className={small}>
          Pro Link wird genau ein Dokument verschlüsselt bereitgestellt. Wer den Link hat, kann es
          lesen und ein Angebot annehmen. Den Empfänger vor der Weitergabe unabhängig prüfen.
        </p>
        {state && !state.configured && (
          <p role="status">
            Portal noch nicht eingerichtet. Auf dem Desktop-Server VOICEINVOICE_PORTAL_URL und
            VOICEINVOICE_PORTAL_TOKEN konfigurieren.
          </p>
        )}
        {docs.length > 0 && (
          <p className={small}>
            Für {docs.length} freigegebene Rechnungen fehlt der Export. In den Rechnungsdetails
            zuerst die XRechnung oder das ZUGFeRD-PDF archivieren.
          </p>
        )}
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (
              selected &&
              window.confirm(
                selected.label + ' für die Weitergabe verschlüsseln und im Portal bereitstellen?'
              )
            )
              void call({ type: 'publish', selection, payment, days });
          }}
        >
          <label className="block">
            Dokument
            <select
              required
              disabled={busy}
              className={field}
              value={selection}
              onChange={(e) => {
                choose(e.target.value);
                requestPayment(false);
              }}
            >
              <option value="">Angebot oder Rechnungsdatei wählen</option>
              {state?.choices.map((c) => (
                <option key={c.selection} value={c.selection}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            Gültigkeit
            <select className={field} value={days} onChange={(e) => period(Number(e.target.value))}>
              <option value={1}>24 Stunden</option>
              <option value={3}>3 Tage</option>
              <option value={7}>7 Tage</option>
            </select>
          </label>
          <p className={small}>
            Ein Angebotslink endet spätestens mit der Angebotsfrist. Nach einem Storno, einer
            Zahlung oder einer neuen Angebotsversion den alten Link hier widerrufen.
          </p>
          {remaining > 0 && (
            <label className="block">
              <input
                type="checkbox"
                checked={payment}
                onChange={(e) => requestPayment(e.target.checked)}
              />{' '}
              GiroCode für {eur(remaining)} ergänzen. Zahlungsempfänger und IBAN der exportierten
              Rechnung wurden geprüft.
            </label>
          )}
          <button
            className={primary + ' inline-flex items-center gap-2'}
            disabled={busy || !state?.configured || !selected}
          >
            <Link2 size={17} aria-hidden />
            Link erstellen
          </button>
        </form>
        {state?.url && (
          <div className="rounded-xl bg-muted p-4 space-y-3">
            <label className="block">
              Persönlicher Link
              <textarea
                readOnly
                value={state.url}
                className={field}
                onFocus={(e) => e.target.select()}
              />
            </label>
            <p className={small}>
              Nur jetzt sichtbar. Vertraulich übermitteln und die Zwischenablage anschließend
              leeren.
            </p>
            <button
              className={btn}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(state.url!);
                  notify('Link kopiert.');
                } catch {
                  warn('Bitte den vollständigen Link im Feld kopieren.');
                }
              }}
            >
              Link kopieren
            </button>
          </div>
        )}
      </section>
      {error && (
        <p role="alert" className="text-red-600">
          {error}
        </p>
      )}
      {(state?.message || notice) && <p role="status">{notice || state?.message}</p>}
      <section className={panel}>
        <div className="flex gap-2 items-center justify-between flex-wrap">
          <h3 className="font-bold">Freigaben dieses Mandanten</h3>
          <button className={btn} disabled={busy} onClick={() => void call({ type: 'list' })}>
            Neu laden
          </button>
        </div>
        {state?.links.length === 0 && <p className={small}>Noch keine Freigaben.</p>}
        {state?.links.map((link) => {
          const active = !link.revoked && Date.now() < link.expires;
          return (
            <article className="border-t py-3 space-y-2" key={link.id}>
              <strong className="break-words">{link.label}</strong>
              <p className={small}>
                {link.revoked
                  ? 'Widerrufen'
                  : active
                    ? 'Gültig bis ' + new Date(link.expires).toLocaleString('de-DE')
                    : 'Abgelaufen'}
                {link.received
                  ? ' · Angenommen am ' + new Date(link.received).toLocaleString('de-DE')
                  : ''}
              </p>
              <div className="flex gap-2 flex-wrap">
                {link.offer && (!link.revoked || link.pending) && !link.received && (
                  <button
                    className={btn}
                    disabled={busy}
                    onClick={() => {
                      if (
                        window.confirm(
                          'Vorliegende Annahme prüfen und für diese Angebotsversion übernehmen? Eine Rechnung entsteht erst nach gesonderter Bestätigung.'
                        )
                      )
                        void call({ type: 'accept', id: link.id });
                    }}
                  >
                    Annahme abrufen und übernehmen
                  </button>
                )}
                {active && (
                  <button
                    className={btn}
                    disabled={busy}
                    onClick={() => {
                      if (
                        window.confirm(
                          'Link sofort widerrufen? Bereits heruntergeladene Dokumente bleiben beim Empfänger.'
                        )
                      )
                        void call({ type: 'revoke', id: link.id });
                    }}
                  >
                    Widerrufen
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </section>
    </div>
  );
}
