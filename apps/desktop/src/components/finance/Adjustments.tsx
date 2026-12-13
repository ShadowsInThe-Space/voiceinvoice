import React, { useState } from 'react';
import {
  cents,
  creditAmount,
  eur,
  outstanding,
  vatGroups,
  type Rate,
  type TaxGroup,
  type Doc,
  type InvoiceRow,
} from '@/lib/finance/model';
import { btn, field, grid, Input, panel, primary, small, type Props } from './common';

/**
 * Render individually rounded tax groups for review.
 * @param root0 - Reviewed values.
 * @param root0.groups - Header groups in EUR.
 * @returns Net, VAT and gross per group.
 */
export function TaxLines({ groups }: { groups: TaxGroup[] }): React.ReactElement {
  return (
    <ul className="space-y-1 text-sm">
      {groups.map((g) => (
        <li key={g.rate}>
          {g.rate} % · {eur(g.net)} netto + {eur(g.tax)} USt. = {eur(g.gross)}
        </li>
      ))}
    </ul>
  );
}

/**
 * Preview a price correction against the original rate and earlier adjustments.
 * @param root0 - Local ledger and action handler.
 * @param root0.doc - Posted invoice.
 * @param root0.s - Current state.
 * @param root0.run - Operator action.
 * @returns Credit editor.
 */
export function Credit({ doc, s, run }: Props & { doc: Doc }): React.ReactElement {
  const f = doc.fields;
  const [net, setNet] = useState(0);
  const [rate, setRate] = useState(f.rate);
  const [reason, setReason] = useState('');
  let preview = '';
  let error = '';
  try {
    const { gross } = creditAmount(doc, s.docs, rate, net);
    preview =
      eur(gross / 100) +
      (doc.paid
        ? ' Erstattung zur Bankzuordnung'
        : ' Gutschrift · Rest ' + eur((cents(outstanding(doc)) - gross) / 100));
  } catch (e) {
    error = e instanceof Error ? e.message : 'Betrag prüfen.';
  }
  return (
    <details>
      <summary className="cursor-pointer">Kaufmännische Gutschrift</summary>
      <form
        className="mt-4 space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          if (error || !window.confirm(f.number + ' · ' + preview + ' buchen?')) return;
          if (
            await run({
              type: 'credit',
              request: crypto.randomUUID(),
              id: doc.id,
              rate,
              reason,
              net,
            })
          ) {
            setNet(0);
            setReason('');
          }
        }}
      >
        <p className={small}>
          Preisminderung zur Rechnung. Bei bezahlten Belegen bleibt die Erstattung zur Zuordnung
          offen. Keine Auszahlung.
        </p>
        <div className={grid}>
          <Input
            label="Gutschrift netto (€)"
            type="number"
            step="0.01"
            min="0.01"
            max={f.net}
            required
            value={net || ''}
            onChange={(e) => setNet(Number(e.target.value))}
          />
          <label>
            Steuergruppe
            <select
              className={field}
              value={rate}
              onChange={(e) => setRate(Number(e.target.value) as Rate)}
            >
              {(f.breakdown ?? [f]).map((g) => (
                <option key={g.rate} value={g.rate}>
                  {g.rate} % · {eur(g.net)} netto
                </option>
              ))}
            </select>
          </label>
          <Input
            label="Korrekturgrund"
            required
            minLength={3}
            maxLength={250}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
        <p>{net > 0 ? error || preview : ''}</p>
        <button className={btn} disabled={!!error || reason.trim().length < 3}>
          Gutschrift buchen
        </button>
      </form>
    </details>
  );
}

/**
 * Confirm a draft with explicit per-line VAT or split it into an advance and a final draft.
 * @param root0 - Current draft and operator actions.
 * @param root0.row - Stored invoice.
 * @param root0.s - Local billing state.
 * @param root0.run - Operator action.
 * @returns Release panel with a recalculated tax preview.
 */
export function Release({ row, s, run }: Props & { row: InvoiceRow }): React.ReactElement {
  const [terms, set] = useState(row.terms);
  const [advance, setAdvance] = useState(0);
  const [rates, setRates] = useState<Rate[]>(
    row.lineRates ?? row.items.map(() => row.taxRate as Rate)
  );
  const previous = s.docs.find(
    (d) => d.kind === 'advance' && d.relatedId === row.id && d.state === 'approved'
  );
  let groups: TaxGroup[] = [];
  let error = '';
  try {
    groups = vatGroups(row.items, rates);
  } catch {
    error = 'Netto je Steuergruppe muss positiv sein.';
  }
  const gross = groups.reduce((sum, g) => sum + cents(g.gross), 0) / 100;
  const part = (cents(advance) + Math.round((cents(advance) * row.taxRate) / 100)) / 100;
  const remainder = (cents(gross) - cents(part)) / 100;
  const changed = rates.some((r) => r !== row.taxRate);
  return (
    <section className={panel}>
      <h3 className="font-bold">
        {row.number} · {row.party} · {eur(gross)}
      </h3>
      {previous && (
        <p>
          Schlussrechnung nach Abschlag {previous.fields.number} ·{' '}
          {previous.paid ? 'Zahlung bestätigt' : 'Zahlung noch offen'}
        </p>
      )}
      {row.items.map((v, i) => (
        <div key={i} className="flex items-center justify-between flex-wrap gap-3">
          <span>
            {v.quantity} × {v.description} · {eur(v.unitPrice)}
          </span>
          <div className="flex items-center gap-3">
            <select
              aria-label={'Umsatzsteuer Position ' + (i + 1)}
              className={field + ' max-w-28'}
              value={rates[i]}
              disabled={!!previous}
              onChange={(e) =>
                setRates(rates.map((r, j) => (i === j ? (Number(e.target.value) as Rate) : r)))
              }
            >
              {[19, 7, 0].map((rate) => (
                <option key={rate} value={rate}>
                  {rate} %
                </option>
              ))}
            </select>
            <strong>{eur(v.total)}</strong>
          </div>
        </div>
      ))}
      <TaxLines groups={groups} />
      {groups.length > 1 && (
        <p className={small}>
          Gemischte Sätze werden im Journal und in DATEV getrennt gebucht. XRechnung und ZUGFeRD
          unterstützen die Kombination von 7 und 19 %.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap gap-3 items-end">
        <Input
          label="Zahlungsziel in Tagen"
          type="number"
          min={0}
          max={365}
          value={terms}
          onChange={(e) => set(Number(e.target.value))}
        />
        <a className={btn} href={'/invoices/new?edit=' + row.id}>
          Bearbeiten
        </a>
        <button
          className={primary}
          disabled={!!error || !!(previous && !previous.paid)}
          onClick={() => {
            if (
              window.confirm(
                row.number +
                  ' über ' +
                  eur(gross) +
                  ' verbindlich freigeben? Änderungen sind danach nur per Korrektur möglich.'
              )
            )
              void run({
                type: 'issue',
                id: row.id,
                version: row.version,
                terms,
                ...(changed ? { rates } : {}),
              });
          }}
        >
          Verbindlich freigeben
        </button>
      </div>
      {!previous && !changed && row.subtotal > 0 && (
        <details>
          <summary className="cursor-pointer">Abschlagsrechnung erstellen</summary>
          <form
            className="space-y-3 mt-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (
                window.confirm(
                  'Abschlag über ' +
                    eur(part) +
                    ' freigeben und Schlussentwurf auf ' +
                    eur(remainder) +
                    ' kürzen?'
                )
              )
                void run({
                  type: 'advance',
                  id: row.id,
                  version: row.version,
                  terms,
                  net: advance,
                });
            }}
          >
            <Input
              label="Abschlag netto (€)"
              type="number"
              required
              min={0.01}
              max={(cents(row.subtotal) - 1) / 100}
              step="0.01"
              value={advance || ''}
              onChange={(e) => setAdvance(Number(e.target.value))}
            />
            <p>
              Jetzt {eur(part)} brutto · Rest {eur(remainder)}. Die Schlussrechnung bleibt bis zur
              Zahlung ein Entwurf.
            </p>
            <button className={btn} disabled={advance <= 0 || advance >= row.subtotal}>
              Abschlag freigeben
            </button>
          </form>
        </details>
      )}
    </section>
  );
}
