import React, { useEffect, useRef, useState } from 'react';
import { Inbox, Landmark } from 'lucide-react';
import type { Statuses } from '@/lib/business/connectors';
import { btn, grid, panel, primary, small, type Props } from './common';

const refreshed = 'voiceinvoice:connectors';
const sources = {
  mail: {
    label: 'Postfach',
    Icon: Inbox,
    provider: 'Microsoft 365 · Graph',
    interval: 'alle 15 Minuten',
    details:
      'Liest XML, PDF, JPEG und PNG aus dem eingerichteten Ordner. Anhänge bleiben ungeprüft im Eingang. Es erfolgt keine Weitergabe an KI-Dienste.',
    missing:
      'Ein Microsoft 365-Postfach mit Leserechten und einem eigenen Rechnungsordner einrichten.',
  },
  bank: {
    label: 'Bankkonto',
    Icon: Landmark,
    provider: 'GoCardless · PSD2',
    interval: 'alle 12 Stunden',
    details:
      'Liest gebuchte EUR-Umsätze eines autorisierten Kontos. Bitte die Zuordnung im Bankabgleich selbst bestätigen. Dieser Abruf löst keine Zahlung aus.',
    missing: 'Ein verbundenes Bankkonto mit gültiger PSD2-Einwilligung einrichten.',
  },
} as const;

async function request(command?: object): Promise<Statuses> {
  const response = await fetch('/api/connectors', {
    cache: 'no-store',
    redirect: 'error',
    ...(command
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(command),
        }
      : {}),
  });
  if (!response.ok) throw new Error('Verbindungen nicht verfügbar. Bitte später erneut versuchen.');
  return response.json();
}

/**
 * Check the local schedule while the desktop is open. The server alone decides
 * which providers are enabled and due for a refresh.
 * @returns No visual output.
 */
export function ConnectorMonitor(): null {
  useEffect(() => {
    let active = true;
    async function poll(): Promise<void> {
      try {
        const result = await request({ action: 'poll' });
        if (active) window.dispatchEvent(new CustomEvent(refreshed, { detail: result }));
      } catch {
        // A manual pull can hold the per-profile lock. Try again on the next tick.
      }
    }
    void poll();
    const timer = window.setInterval(() => void poll(), 5 * 60_000);
    return (): void => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);
  return null;
}

/**
 * Present per-profile sources with explicit opt-in and separate manual pulls.
 * @param props - Local finance state and a callback to load imports after a pull.
 * @returns Data source controls and their last sanitized status.
 */
export function Connectors(props: Props & { refresh?: () => void }): React.ReactElement {
  const { s, refresh } = props;
  const [status, setStatus] = useState<Statuses>();
  const last = useRef<Statuses>();
  const remember = (next: Statuses): void => {
    last.current = next;
    setStatus(next);
  };
  const [busy, setBusy] = useState('');
  const [error, setError] = useState(false);
  const [pendingRefresh, setPendingRefresh] = useState(false);
  useEffect(() => {
    let active = true;
    const updated = (event: Event): void => {
      const next = (event as CustomEvent<Statuses>).detail;
      const previous = last.current;
      if (
        previous &&
        (['mail', 'bank'] as const).some(
          (k) => next[k].last > previous[k].last && next[k].imported > 0
        )
      )
        setPendingRefresh(true);
      remember(next);
    };
    void request()
      .then((data) => {
        if (active && !last.current) remember(data);
      })
      .catch(() => {
        if (active) setError(true);
      });
    window.addEventListener(refreshed, updated);
    return (): void => {
      active = false;
      window.removeEventListener(refreshed, updated);
    };
  }, []);
  async function run(source: keyof Statuses, action: 'sync' | 'schedule' | 'reset'): Promise<void> {
    if (!status || busy) return;
    if (
      action === 'reset' &&
      !window.confirm(
        'Abrufstand zurücksetzen und Automatik ausschalten? Bereits importierte Daten bleiben erhalten.'
      )
    )
      return;
    setBusy(source);
    setError(false);
    try {
      const result = await request(
        action === 'schedule'
          ? { source, action, enabled: !status[source].enabled }
          : { source, action }
      );
      remember(result);
      if (action === 'sync' && result[source].imported) refresh?.();
    } catch {
      setError(true);
    } finally {
      setBusy('');
    }
  }
  return (
    <div className="space-y-5">
      <h2 className="text-xl font-bold">Verbindungen dieses Mandanten</h2>
      <p className={small}>
        Der erste Abruf umfasst bis zu 30 Tage. Der automatische Abruf läuft nur bei geöffneter App.
        Im Kontrollzentrum können Sie weitere Abrufe sperren.
      </p>
      {error && <p role="alert">Verbindungen nicht verfügbar. Bitte später erneut versuchen.</p>}
      {pendingRefresh && (
        <button
          className={btn}
          onClick={() => {
            refresh?.();
            setPendingRefresh(false);
          }}
        >
          Neue Importdaten laden
        </button>
      )}
      <div className={grid}>
        {(['mail', 'bank'] as const).map((key) => {
          const { label, provider, Icon, details, interval, missing } = sources[key];
          const row = status?.[key];
          return (
            <section key={key} className={panel} aria-label={label}>
              <div className="flex items-center gap-3">
                <Icon className="text-primary" aria-hidden />
                <div>
                  <h3 className="font-semibold">{label}</h3>
                  <span className={small}>{provider}</span>
                </div>
              </div>
              <p>{details}</p>
              {!row ? (
                <p>{error ? 'Status unbekannt' : 'Status wird geladen …'}</p>
              ) : !row.configured ? (
                <p className="rounded-lg p-3 bg-muted">Nicht eingerichtet. {missing}</p>
              ) : (
                <>
                  <div className="bg-muted p-3 rounded-lg space-y-1">
                    <p>
                      {row.last
                        ? 'Letzter Abruf am ' + new Date(row.last).toLocaleString('de-DE')
                        : 'Noch kein Abruf'}
                    </p>
                    {row.last > 0 && (
                      <p>
                        {row.imported} neu · {row.skipped} übersprungen
                      </p>
                    )}
                    {row.skipped > 0 && (
                      <p className={small}>
                        Dubletten oder nicht unterstützte Daten. Bitte Originale bei der Quelle
                        prüfen.
                      </p>
                    )}
                    {row.failed && (
                      <p role="alert">
                        Abruf unvollständig. Rechte, Notstopp und Verbindung prüfen. Bei
                        abgelaufenem Abrufstand zurücksetzen.
                      </p>
                    )}
                  </div>
                  <label className="block">
                    <input
                      type="checkbox"
                      checked={row.enabled}
                      disabled={!!busy}
                      onChange={() => void run(key, 'schedule')}
                    />{' '}
                    Automatisch {interval} abrufen
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <button
                      className={primary}
                      disabled={!!busy}
                      onClick={() => void run(key, 'sync')}
                    >
                      {busy === key ? 'Bitte warten …' : label + ' abrufen'}
                    </button>
                    {row.last > 0 && (
                      <button
                        className={btn}
                        disabled={!!busy}
                        onClick={() => void run(key, 'reset')}
                      >
                        Abrufstand zurücksetzen
                      </button>
                    )}
                  </div>
                </>
              )}
            </section>
          );
        })}
      </div>
      <p className={small}>
        {s.docs.filter((d) => d.state === 'pending').length} Belege im Eingang · {s.bank.length}{' '}
        offene Umsätze im Bankabgleich
      </p>
    </div>
  );
}
