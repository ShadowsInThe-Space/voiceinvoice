import React, { useState } from 'react';
import Link from 'next/link';
import { Credit, Release, TaxLines } from './Adjustments';
import { draftStatus, eur, outstanding, type TaxConfig } from '@/lib/finance/model';
import { summary } from '@/lib/finance/advisors';
import { btn, field, grid, Input, panel, primary, small, type Props } from './common';

/**
 * Offer explicit release of versioned drafts.
 * @param root0 - View properties.
 * @param root0.s - Current desktop snapshot.
 * @param root0.run - Submit an explicit desktop action.
 * @param root0.focus - Initially selected record.
 * @returns Drafts ordered with the requested invoice first.
 */
export function Approvals({ s, run, focus }: Props & { focus: string }): React.ReactElement {
  const draft = s.invoices
    .filter((i) => draftStatus(i.status))
    .sort((a, b) => Number(b.id === focus) - Number(a.id === focus));
  return (
    <div className="space-y-4">
      <p className={small}>
        Freigabe setzt das Rechnungsdatum auf heute und archiviert den Stand. Kein automatischer
        Versand.
      </p>
      {draft.map((row) => (
        <Release key={row.id + row.version} row={row} s={s} run={run} />
      ))}
      {!draft.length && (
        <p>
          Keine Entwürfe.{' '}
          <Link className="underline" href="/invoices/new">
            Neue Rechnung erstellen
          </Link>
        </p>
      )}
    </div>
  );
}
/**
 * Review history, recover original documents and record corrections.
 * @param root0 - View properties.
 * @param root0.s - Current desktop snapshot.
 * @param root0.run - Submit an explicit desktop action.
 * @param root0.focus - Initially selected record.
 * @returns Searchable records and links to the original files.
 */
export function Archive({ s, run, focus }: Props & { focus: string }): React.ReactElement {
  const [search, setSearch] = useState('');
  const names = {
    approved: 'Freigegeben',
    pending: 'In Prüfung',
    rejected: 'Verworfen',
    reversed: 'Storniert',
  };
  const rows = s.docs
    .filter((d) =>
      (d.fields.party + ' ' + d.fields.number).toLowerCase().includes(search.toLowerCase())
    )
    .sort((a, b) => Number(b.id === focus) - Number(a.id === focus));
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <Input
          label="Lieferant, Kunde oder Nummer"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <button className={btn} onClick={() => void run({ type: 'verify' })}>
          Integrität prüfen
        </button>
      </div>
      <p className={small}>
        Originalbelege und freigegebene Ausgangsdaten bleiben lokal gespeichert. Frühestes Prüfdatum
        nach acht vollen Kalenderjahren. Es gibt keine automatische Löschung.
      </p>
      {rows.map((d) => (
        <details key={d.id} className={panel} open={d.id === focus || undefined}>
          <summary className="cursor-pointer font-semibold">
            {d.direction === 'in' ? 'Eingang' : 'Ausgang'} · {d.fields.party} · {d.fields.number} ·{' '}
            {d.kind === 'credit'
              ? 'Gutschrift −'
              : d.kind === 'advance'
                ? 'Abschlag '
                : d.kind === 'final'
                  ? 'Schlussrechnung '
                  : ''}
            {eur(d.fields.gross)} · {d.paid ? 'Ausgeglichen' : names[d.state]}
            {!d.paid && d.state === 'approved' && ' · Offen ' + eur(outstanding(d))}
          </summary>
          <p>
            {d.fields.issue} · {d.fields.description} ·{' '}
            {d.fields.breakdown && d.direction === 'out'
              ? 'Getrennte Erlöskonten'
              : 'Konto ' + d.fields.account}{' '}
            · USt. {eur(d.fields.tax)}
          </p>
          {d.fields.breakdown && <TaxLines groups={d.fields.breakdown} />}
          {d.payments?.map((p) => (
            <p key={p.transaction}>
              {p.date} · Zahlung {eur(p.amount)}
            </p>
          ))}
          {!!d.credited && <p>Verrechnete Gutschriften {eur(d.credited)}</p>}
          {d.kind !== 'credit' && d.kind !== 'advance' && d.state === 'approved' && (
            <Credit s={s} run={run} doc={d} />
          )}
          <p className={small + ' break-all'}>
            Mindestens bis {d.keep} · SHA-256 {d.digest}
          </p>
          <ol>
            {s.history
              .filter((h) => h.id === d.id)
              .map((h, i) => (
                <li key={i}>
                  {new Date(h.time).toLocaleString('de-DE')} · {h.action} {h.reason}
                </li>
              ))}
          </ol>
          <div className="flex flex-wrap gap-2">
            <a className={btn} download href={'/api/finance?id=' + d.id}>
              Original ({d.format.toUpperCase()})
            </a>
            {d.exports?.map((e, index) => (
              <a
                key={e.digest}
                className={btn}
                download
                href={'/api/finance?id=' + d.id + '&file=' + e.digest}
              >
                Export {index + 1} ({e.format.toUpperCase()})
              </a>
            ))}
            {d.direction === 'out' && d.kind !== 'credit' && (
              <Link className={btn} href={'/invoices/' + d.id}>
                Zur Rechnung
              </Link>
            )}
            {d.replacement && (
              <Link className={btn} href={'/invoices/' + d.replacement}>
                Zur Korrektur
              </Link>
            )}
            {d.direction === 'out' &&
              d.kind !== 'advance' &&
              d.state === 'reversed' &&
              !d.replacement && (
                <button className={btn} onClick={() => void run({ type: 'correct', id: d.id })}>
                  Korrekturentwurf anlegen
                </button>
              )}
            {d.state === 'approved' &&
              !d.paid &&
              !d.payments?.length &&
              !d.credited &&
              d.kind !== 'credit' && (
                <button
                  className={btn}
                  onClick={() => {
                    const reason = window.prompt(
                      'Stornogrund angeben. Mit OK wird die Gegenbuchung erfasst.'
                    );
                    if (reason) void run({ type: 'reverse', id: d.id, reason });
                  }}
                >
                  Stornieren
                </button>
              )}
          </div>
        </details>
      ))}
      {!rows.length && <p>Keine passenden Belege.</p>}
    </div>
  );
}
/**
 * Present ranked payment candidates for manual confirmation.
 * @param root0 - View properties.
 * @param root0.s - Current desktop snapshot.
 * @param root0.run - Submit an explicit desktop action.
 * @returns CSV importer and payment candidates.
 */
export function Bank({ s, run }: Props): React.ReactElement {
  const balances = new Map(s.invoices.map((i) => [i.id, i.outstanding ?? i.total]));
  for (const d of s.docs) balances.set(d.id, outstanding(d));
  const [choices, setChoices] = useState<Record<string, string>>({});
  return (
    <section className={panel}>
      <h2 className="text-xl font-semibold">Kontoumsätze zuordnen</h2>
      <p className={small}>
        CSV mit Semikolon und den Spalten Datum, Betrag, Name, Verwendungszweck. Betrag in EUR mit
        Dezimalkomma. Ausgaben mit Minuszeichen. Treffer werden nach Referenz und Name sortiert.
      </p>
      <input
        aria-label="Kontoauszug importieren"
        className={field}
        type="file"
        accept=".csv"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          if (f.size > 1000000) {
            window.alert('Maximal 1 MB.');
            return;
          }
          await run({ type: 'bank', csv: await f.text() });
        }}
      />
      {s.bank.map((b) => {
        const exact = b.matches.filter((m) => balances.get(m) === Math.abs(b.amount));
        const id = choices[b.id] ?? (exact.length === 1 ? exact[0] : '');
        const partial = id && balances.get(id)! > Math.abs(b.amount);
        return (
          <div key={b.id} className="border-t border-border pt-4 space-y-3">
            <strong>
              {b.party} · {eur(b.amount)} · {b.date}
            </strong>
            <p>{b.purpose}</p>
            {b.matches.length ? (
              <div className="flex flex-wrap gap-3">
                <select
                  className={field + ' max-w-md'}
                  aria-label="Passende Rechnung"
                  value={id}
                  onChange={(e) => setChoices({ ...choices, [b.id]: e.target.value })}
                >
                  <option value="">Rechnung auswählen</option>
                  {b.matches.map((m) => {
                    const doc =
                      s.docs.find((d) => d.id === m)?.fields ?? s.invoices.find((i) => i.id === m);
                    return (
                      <option key={m} value={m}>
                        {doc?.party} · {doc?.number} · {eur(balances.get(m)!)} offen
                      </option>
                    );
                  })}
                </select>
                <button
                  disabled={!id}
                  className={primary}
                  onClick={() => void run({ type: 'match', id, transaction: b.id })}
                >
                  {partial ? 'Teilzahlung bestätigen' : 'Zahlung bestätigen'}
                </button>
              </div>
            ) : (
              <p className={small}>Keine offene Rechnung mit passendem Betrag.</p>
            )}
          </div>
        );
      })}
      {!s.bank.length && <p>Keine offenen Zuordnungen.</p>}
    </section>
  );
}
/**
 * Prepare the monthly export for the selected advisor and accounts.
 * @param root0 - View properties.
 * @param root0.s - Current desktop snapshot.
 * @param root0.run - Submit an explicit desktop action.
 * @returns Monthly figures and export controls.
 */
export function Closing({ s, run }: Props): React.ReactElement {
  const [config, set] = useState<TaxConfig>({
    month: s.today.slice(0, 7),
    advisor: '',
    client: '',
    debtor: '10000',
    creditor: '70000',
  });
  const totals = summary(s, config.month);
  return (
    <form
      className={panel}
      onSubmit={(e) => {
        e.preventDefault();
        void run({ type: 'datev', settings: config });
      }}
    >
      <h2 className="font-bold text-xl">Monatsabschluss · DATEV</h2>
      <p className={small}>
        Buchungsstapel für freigegebene EUR-Belege und Stornos. SKR03 und Sammelkonten vor dem
        Import mit der Kanzlei abstimmen. Kein automatischer Versand.
      </p>
      <div className={grid}>
        {(
          [
            ['month', 'Monat'],
            ['advisor', 'Beraternummer'],
            ['client', 'Mandantennummer'],
            ['debtor', 'Debitor'],
            ['creditor', 'Kreditor'],
          ] as const
        ).map(([k, label]) => (
          <Input
            key={k}
            label={label}
            type={k === 'month' ? 'month' : 'text'}
            required
            value={config[k]}
            onChange={(e) => set({ ...config, [k]: e.target.value })}
          />
        ))}
      </div>
      <div className="p-4 rounded-lg bg-muted">
        Ausgang {eur(totals.outgoing)} · Eingang {eur(totals.incoming)} · geschätzte Umsatzsteuer{' '}
        {eur(totals.vat)}
      </div>
      <p>
        {
          s.docs.filter((d) => d.state === 'pending' && d.fields.issue.startsWith(config.month))
            .length
        }{' '}
        ungeprüfte Belege · {s.bank.length} offene Bankumsätze
      </p>
      <button className={primary}>DATEV-Stapel herunterladen</button>
    </form>
  );
}
