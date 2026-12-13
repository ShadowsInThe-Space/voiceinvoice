import React, { useEffect, useState, useRef } from 'react';
import { actions, type Options, type Briefing } from '@/lib/business/briefing';
import { today, eur } from '@/lib/finance/model';
import { btn, grid, field, primary, panel, small } from './common';

const key = 'voiceinvoice.business.morning';
const changed = 'voiceinvoice-business-schedule';
const last = 'voiceinvoice.business.last';
const defaults: Options = { period: 'month', reservePercent: 0, prioritize: false };
const currency = (amount: string): string => eur(Number(amount));

async function request(options: Options): Promise<Briefing> {
  const res = await fetch('/api/briefing', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
    redirect: 'error',
  });
  if (!res.ok)
    throw new Error(
      res.status === 403
        ? 'Im Kontrollzentrum gesperrt.'
        : 'Briefing nicht verfügbar. Eingaben und lokale Dienste prüfen.'
    );
  return res.json();
}

function headline({ report: r }: Briefing): string {
  return (
    r.openCount +
    (r.openCount === 1 ? ' offene Forderung über ' : ' offene Forderungen über ') +
    currency(r.receivables) +
    ', davon ' +
    r.overdue +
    ' überfällig. ' +
    r.drafts +
    (r.drafts === 1 ? ' Entwurf und ' : ' Entwürfe und ') +
    r.pending +
    (r.pending === 1
      ? ' Eingangsbeleg warten auf Prüfung. '
      : ' Eingangsbelege warten auf Prüfung. ') +
    r.notices +
    (r.notices === 1
      ? ' Kündigungsfrist in den nächsten 30 Tagen.'
      : ' Kündigungsfristen in den nächsten 30 Tagen.')
  );
}

/**
 * Offer one local summary per Berlin business day while the application is open.
 * @returns A dismissible summary, or nothing outside the schedule.
 */
export function Morning(): React.ReactElement | null {
  const [brief, set] = useState<Briefing>();
  useEffect(() => {
    let active = true,
      loading = false;
    async function check(): Promise<void> {
      if (localStorage.getItem(key) !== 'yes') {
        set(undefined);
        return;
      }
      const current = today();
      const hour = Number(
        new Intl.DateTimeFormat('de-DE', {
          hour: '2-digit',
          hourCycle: 'h23',
          timeZone: 'Europe/Berlin',
        })
          .formatToParts(new Date())
          .find((p) => p.type === 'hour')?.value
      );
      if (hour < 7 || loading || document.hidden || localStorage.getItem(last) === current) return;
      loading = true;
      try {
        const result = await request(defaults);
        if (active && localStorage.getItem(key) === 'yes') {
          localStorage.setItem(last, current);
          set(result);
        }
      } catch {
        /* Retry later if the local service is unavailable. */
      } finally {
        loading = false;
      }
    }
    const poll = (): void => void check();
    poll();
    const timer = window.setInterval(poll, 15 * 60_000);
    window.addEventListener(changed, poll);
    document.addEventListener('visibilitychange', poll);
    return (): void => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener(changed, poll);
      document.removeEventListener('visibilitychange', poll);
    };
  }, []);
  if (!brief) return null;
  return (
    <aside aria-label="Morgenbriefing" className={panel + ' mb-5'}>
      <div className="flex items-center justify-between">
        <strong>Ihr Tagesüberblick · {brief.report.today}</strong>
        <button className={btn} onClick={() => set(undefined)}>
          Schließen
        </button>
      </div>
      <p>{headline(brief)}</p>
      <a className="underline" href="/finance?tab=Briefing">
        Zur Auswertung
      </a>
    </aside>
  );
}

/**
 * Show deterministic planning figures and optional task priorities.
 * @returns The business report with editable assumptions.
 */
export function Planning(): React.ReactElement {
  const [options, change] = useState(defaults);
  const plan = options.expected;
  const empty = { net: 0, rate: 19 } as const;
  const [brief, set] = useState<Briefing>();
  const [automatic, enable] = useState(false);
  const [busy, lock] = useState(false);
  const [error, warn] = useState('');
  const version = useRef(0);
  async function refresh(settings: Options): Promise<void> {
    const id = ++version.current;
    lock(true);
    warn('');
    try {
      const next = await request(settings);
      if (id === version.current) set(next);
    } catch (e) {
      if (id === version.current) set(undefined);
      if (id === version.current)
        warn(e instanceof Error ? e.message : 'Auswertung fehlgeschlagen.');
    } finally {
      if (id === version.current) lock(false);
    }
  }
  useEffect(() => {
    enable(localStorage.getItem(key) === 'yes');
    void refresh(defaults);
    return (): void => {
      version.current++;
    };
  }, []);
  const r = brief?.report,
    t = r?.tax;
  return (
    <section className="space-y-5">
      <form
        className={panel}
        onSubmit={(e) => {
          e.preventDefault();
          void refresh(options);
        }}
      >
        <h2 className="text-xl font-semibold">Briefing und Steuerplanung</h2>
        <div className={grid}>
          <label>
            Zeitraum
            <select
              className={field}
              value={options.period}
              onChange={(e) => change({ ...options, period: e.target.value as Options['period'] })}
            >
              <option value="month">Laufender Monat</option>
              <option value="quarter">Laufendes Quartal</option>
              <option value="year">Laufendes Jahr</option>
            </select>
          </label>
          <label>
            Zusätzliche Gewinnrücklage in %
            <input
              className={field}
              type="number"
              step="0.01"
              min={0}
              max={100}
              required
              value={options.reservePercent}
              onChange={(e) => change({ ...options, reservePercent: Number(e.target.value) })}
            />
          </label>
        </div>
        <label className="block">
          <input
            type="checkbox"
            checked={!!plan}
            onChange={(e) =>
              change({
                ...options,
                expected: e.target.checked ? { sales: empty, costs: empty } : undefined,
              })
            }
          />{' '}
          Erwartete Beträge bis zum Periodenende ergänzen
        </label>
        {plan && (
          <div className={grid}>
            {(['sales', 'costs'] as const).map((key) => {
              const name = key === 'sales' ? 'Umsatz' : 'Ausgaben';
              const value = plan[key];
              const update = (patch: Partial<typeof value>): void =>
                change({ ...options, expected: { ...plan, [key]: { ...value, ...patch } } });
              return (
                <div key={key} className="space-y-2">
                  <label>
                    {name} netto in EUR
                    <input
                      type="number"
                      step="0.01"
                      min={0}
                      max={99999999.99}
                      required
                      className={field}
                      value={value.net}
                      onChange={(e) => update({ net: Number(e.target.value) })}
                    />
                  </label>
                  <label>
                    Steuersatz für {name}
                    <select
                      className={field}
                      value={value.rate}
                      onChange={(e) =>
                        update({ rate: Number(e.target.value) as typeof value.rate })
                      }
                    >
                      {[19, 7, 0].map((rate) => (
                        <option key={rate} value={rate}>
                          {rate} %
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              );
            })}
          </div>
        )}
        <label className="block">
          <input
            type="checkbox"
            checked={automatic}
            onChange={(e) => {
              const on = e.target.checked;
              enable(on);
              localStorage.setItem(key, on ? 'yes' : 'no');
              window.dispatchEvent(new Event(changed));
            }}
          />{' '}
          Täglich ab 7 Uhr (Berlin) bei geöffneter App lokal zusammenfassen
        </label>
        <label className="block">
          <input
            type="checkbox"
            checked={options.prioritize}
            onChange={(e) => change({ ...options, prioritize: e.target.checked })}
          />{' '}
          Aufgaben von der Neobox sortieren lassen
        </label>
        <p className={small}>
          Nur die Kategorien offener Aufgaben gehen bei dieser Auswahl an die Neobox. Beträge und
          Kundendaten bleiben lokal. Das Morgenbriefing arbeitet immer lokal.
        </p>
        <button className={primary} disabled={busy}>
          {busy ? 'Berechnung läuft …' : 'Auswertung aktualisieren'}
        </button>
        {error && <p role="alert">{error}</p>}
      </form>
      {brief && r && t && (
        <>
          <article className={panel}>
            <h3 className="font-bold">Stand vom {r.today}</h3>
            <p>{headline(brief)}</p>
            <div className={grid}>
              {[
                ['Überfällig', r.overdueTotal],
                ['Offene Verbindlichkeiten', r.payables],
              ].map(([label, value]) => (
                <div key={label} className="rounded-lg bg-muted p-4">
                  <p>{label}</p>
                  <strong className="text-xl">{currency(value)}</strong>
                </div>
              ))}
            </div>
            {brief.order.length > 0 && (
              <ol className="list-decimal pl-5">
                {brief.order.map((k) => (
                  <li key={k} className="mb-1">
                    <a
                      className="underline"
                      href={'/finance?tab=' + encodeURIComponent(actions[k].tab)}
                    >
                      {actions[k].title}
                    </a>
                  </li>
                ))}
              </ol>
            )}
          </article>
          <article className={panel}>
            <h3 className="font-bold">
              Gebuchte Belege · {t.from} bis {t.through}
            </h3>
            <dl>
              {[
                ['Nettoumsatz', t.sales],
                ['Betriebsausgaben netto', t.costs],
                ['Rechnerischer Überschuss', t.profit],
                ['Umsatzsteuer', t.outputVat],
                ['Mögliche Vorsteuer', t.inputVat],
                ['USt.-Saldo', t.vat],
                ['Gewinnrücklage bei ' + t.reservePercent + ' %', t.profitReserve],
                ['Geplante Rücklage gesamt', t.reserve],
              ].map(([label, value]) => (
                <div
                  key={label}
                  className="flex justify-between gap-4 py-2 border-b border-border last:font-bold"
                >
                  <dt>{label}</dt>
                  <dd className="tabular-nums">{currency(value)}</dd>
                </div>
              ))}
            </dl>
            {t.projection && (
              <section className="bg-muted p-4 space-y-2 rounded-lg">
                <h4 className="font-bold">Szenario bis zum Periodenende</h4>
                <p>
                  Zusätzlich {currency(String(t.projection.expected.sales.net))} Umsatz bei{' '}
                  {t.projection.expected.sales.rate} % und{' '}
                  {currency(String(t.projection.expected.costs.net))} Ausgaben bei{' '}
                  {t.projection.expected.costs.rate} %.
                </p>
                <p>
                  Überschuss {currency(t.projection.profit)} · USt.-Saldo{' '}
                  {currency(t.projection.vat)}
                </p>
                <strong>Voraussichtliche Rücklage {currency(t.projection.reserve)}</strong>
              </section>
            )}
            {t.expenses.length > 0 && (
              <div>
                <h4 className="font-semibold">Ausgaben nach Sachkonto</h4>
                {t.expenses.map((item) => (
                  <p key={item.account}>
                    Konto {item.account} · {currency(item.net)}
                  </p>
                ))}
                <p>
                  Prüfen Sie beim größten Posten wiederkehrende Kosten und doppelte Verträge. Den
                  Vorsteuerabzug mit der Kanzlei klären.
                </p>
              </div>
            )}
            <p className={small}>
              Planung nach Belegdatum, einschließlich Stornos und Gutschriften. Die Rücklage addiert
              eine positive USt.-Zahllast und Ihren Anteil am positiven Überschuss. Ein
              Vorsteuerüberhang senkt die Rücklage nicht. Steuerliche Abzugsfähigkeit,
              Ist-Versteuerung und Vorauszahlungen sind nicht berücksichtigt.
            </p>
          </article>
        </>
      )}
    </section>
  );
}
