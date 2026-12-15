import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { eur, plusDays } from '@/lib/finance/model';
import type { Offer, Terms } from '@/lib/business/offers-model';
import {
  btn,
  Customer,
  field,
  grid,
  Input,
  panel,
  primary,
  Rates,
  small,
  type Props,
} from './common';
import { Dictation, DraftLink, Price, useRegister, type Send } from './OffersCommon';

export { Timesheets } from './OffersTime';

function Sheet({ offer: o }: { offer: Offer }): React.ReactElement {
  return (
    <article className="space-y-4 break-words">
      <p className="whitespace-pre-line text-right">{o.issuer}</p>
      <p className="whitespace-pre-line">
        {o.party}
        {'\n'}
        {o.address}
      </p>
      <h3 className="font-bold text-lg">
        Angebot {o.number} · Version {o.version}
      </h3>
      <p>
        Ausgestellt am {o.issued} · gültig bis {o.validUntil}
      </p>
      <table className="w-full text-right text-sm">
        <thead>
          <tr>
            <th className="text-left">Leistung</th>
            <th>Menge</th>
            <th>Einzelpreis</th>
            <th>Netto</th>
          </tr>
        </thead>
        <tbody>
          {o.items.map((row, i) => (
            <tr className="border-b" key={i}>
              <td className="text-left py-2">{row.description}</td>
              <td>{row.quantity}</td>
              <td>{eur(row.unitPrice)}</td>
              <td>{eur(row.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-right">
        {eur(o.subtotal)} netto + {eur(o.taxAmount)} USt. ({o.rate} %) ·{' '}
        <strong>{eur(o.total)} brutto</strong>
      </p>
      <p>Zahlungsziel ab Rechnungsdatum · {o.terms} Tage</p>
      <p className="whitespace-pre-line">{o.note}</p>
    </article>
  );
}
function Print({ offer }: { offer: Offer }): React.ReactElement {
  const [active, set] = useState(false);
  useEffect(() => {
    if (active) {
      window.print();
      set(false);
    }
  }, [active]);
  return (
    <>
      <button className={btn} type="button" onClick={() => set(true)}>
        Drucken / PDF
      </button>
      {active &&
        createPortal(
          <div id="offer-sheet">
            <style>
              {
                '#offer-sheet { display:none } @media print {body > :not(#offer-sheet){ display:none!important } body,html{height:auto!important;overflow:visible!important} #offer-sheet {display:block;background:white;color:black} #offer-sheet tr{break-inside:avoid} }'
              }
            </style>
            <Sheet offer={offer} />
          </div>,
          document.body
        )}
    </>
  );
}

const status = {
  issued: 'Offen',
  replaced: 'Ersetzt',
  accepted: 'Angenommen',
  invoiced: 'Entwurf angelegt',
};
function History({
  offers,
  send,
  edit,
  today,
}: {
  offers: Offer[];
  send: Send;
  edit: (o: Offer) => void;
  today: string;
}): React.ReactElement {
  return (
    <section className="space-y-3">
      <h2 className="text-xl font-bold">Angebotsverlauf</h2>
      {!offers.length && <p>Noch keine Angebote ausgestellt.</p>}
      {offers.map((o) => {
        const expired = o.status === 'issued' && o.validUntil < today;
        return (
          <details key={o.id} className={panel}>
            <summary className="font-semibold cursor-pointer">
              {o.party} · {o.number} / {o.version} · {eur(o.total)} ·{' '}
              {expired ? 'Abgelaufen' : status[o.status]}
            </summary>
            <div className="overflow-auto">
              <Sheet offer={o} />
            </div>
            {o.acceptedAt && (
              <p>
                Angenommen am {new Date(o.acceptedAt).toLocaleString('de-DE')} ·{' '}
                {o.acceptedVia === 'portal' ? 'Kundenportal' : 'manuell erfasst'}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Print offer={o} />
              {o.status === 'issued' && (
                <button className={btn} onClick={() => edit(o)}>
                  Neue Version vorbereiten
                </button>
              )}
              {o.status === 'issued' && !expired && (
                <button
                  className={btn}
                  onClick={() => {
                    if (window.confirm('Hat der Kunde genau diese Version angenommen?'))
                      void send({ type: 'accept', id: o.id, version: o.version });
                  }}
                >
                  Annahme erfassen
                </button>
              )}
              {o.status === 'accepted' && (
                <button
                  className={primary}
                  onClick={() => void send({ type: 'convert', id: o.id })}
                >
                  Rechnungsentwurf erstellen
                </button>
              )}
              {o.invoiceId && <DraftLink id={o.invoiceId} />}
            </div>
          </details>
        );
      })}
    </section>
  );
}

const blank = { description: '', quantity: 1, unitPrice: 0 };

/**
 * Create a versioned quote and convert an accepted version into one local draft.
 * @param root0 - Finance workspace properties.
 * @param root0.s - Customer register and business date.
 * @returns Operator editor, preview and version history.
 */
export function Offers({ s }: Props): React.ReactElement {
  const { data, send, busy, feedback } = useRegister();
  const [notes, setNotes] = useState('');
  const [previous, revise] = useState<Offer>();
  const initial: Terms = {
    customerId: '',
    issuer: '',
    note: '',
    validUntil: plusDays(s.today, 30),
    terms: 14,
    items: [blank],
    rate: 19,
  };
  const [p, set] = useState(initial);
  const form = useRef<HTMLFormElement>(null);
  const update = (patch: Partial<Terms>): void => set((v) => ({ ...v, ...patch }));
  function edit(o: Offer): void {
    revise(o);
    const { issuer, customerId, note, terms, rate } = o;
    set({
      ...initial,
      issuer,
      customerId,
      note,
      terms,
      rate,
      items: o.items.map(({ description, quantity, unitPrice }) => ({
        description,
        quantity,
        unitPrice,
      })),
    });
    setNotes('');
    form.current?.scrollIntoView?.({ behavior: 'smooth' });
  }
  return (
    <div className="space-y-4">
      {feedback}
      <form
        className={panel}
        ref={form}
        onSubmit={async (e) => {
          e.preventDefault();
          if (
            !window.confirm(
              'Angebot verbindlich ausstellen? Die Version wird lokal festgehalten. Kein automatischer Versand.'
            )
          )
            return;
          if (
            await send({
              type: 'issue',
              id: crypto.randomUUID(),
              offer: p,
              ...(previous ? { previous: previous.id } : {}),
            })
          ) {
            set({ ...initial, issuer: p.issuer });
            revise(undefined);
            setNotes('');
          }
        }}
      >
        <fieldset disabled={busy} className="space-y-4 min-w-0">
          <h2 className="text-xl font-bold">
            {previous ? 'Neue Version für ' + previous.party : 'Angebot vorbereiten'}
          </h2>
          <div className={grid}>
            {!previous && (
              <Customer s={s} id={p.customerId} select={(customerId) => update({ customerId })} />
            )}
            <Input
              label="Anbieter und Anschrift"
              required
              value={p.issuer}
              maxLength={500}
              onChange={(e) => update({ issuer: e.target.value })}
            />
            <Input
              label="Gültig bis"
              type="date"
              min={s.today}
              value={p.validUntil}
              required
              onChange={(e) => update({ validUntil: e.target.value })}
            />
            <Input
              label="Zahlungsziel in Tagen"
              type="number"
              min={0}
              max={365}
              value={p.terms}
              required
              onChange={(e) => update({ terms: Number(e.target.value) })}
            />
            <Rates rate={p.rate} set={(rate) => update({ rate })} />
          </div>
          <div className="space-y-2 bg-muted/50 rounded-xl p-3">
            <label>
              Gesprächsnotizen für die Neobox
              <textarea
                className={field}
                maxLength={6000}
                placeholder="Zwei Stunden Beratung zu je 80 Euro netto"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </label>
            <Dictation apply={(text) => setNotes((v) => (v + ' ' + text).trim())} />
            <button
              type="button"
              className={btn}
              disabled={!notes.trim()}
              onClick={async () => {
                if (
                  p.items.some((i) => i.description || i.unitPrice) &&
                  !window.confirm('Positionen durch den Neobox-Vorschlag ersetzen?')
                )
                  return;
                const result = await send({ type: 'suggest', text: notes });
                if (result?.items) update({ items: result.items });
              }}
            >
              Positionen mit Neobox vorschlagen
            </button>
            <p className={small}>
              Nur geprüfte Notizen übermitteln. Personenbezug im Freitext kann erhalten bleiben.
            </p>
          </div>
          {p.items.map((row, i) => {
            const change = (patch: Partial<typeof row>): void =>
              update({ items: p.items.map((v, k) => (k === i ? { ...v, ...patch } : v)) });
            return (
              <div className="grid gap-2 sm:grid-cols-[2fr_1fr_1fr_auto] items-end" key={i}>
                <Input
                  required
                  label={'Leistung ' + (i + 1)}
                  value={row.description}
                  maxLength={250}
                  onChange={(e) => change({ description: e.target.value })}
                />
                <Input
                  required
                  label="Menge"
                  type="number"
                  min={0.0001}
                  step={0.0001}
                  value={row.quantity}
                  onChange={(e) => change({ quantity: Number(e.target.value) })}
                />
                <Input
                  required
                  label="Einzelpreis netto (€)"
                  type="number"
                  step={0.01}
                  value={row.unitPrice}
                  onChange={(e) => change({ unitPrice: Number(e.target.value) })}
                />
                <button
                  type="button"
                  className={btn}
                  disabled={p.items.length === 1}
                  onClick={() => update({ items: p.items.filter((_, k) => k !== i) })}
                >
                  Entfernen
                </button>
              </div>
            );
          })}
          <button
            type="button"
            className={btn}
            disabled={p.items.length >= 100}
            onClick={() => update({ items: [...p.items, blank] })}
          >
            Position ergänzen
          </button>
          <label className="block">
            Bedingungen und Hinweise für den Kunden
            <textarea
              className={field}
              maxLength={1200}
              value={p.note}
              onChange={(e) => update({ note: e.target.value })}
            />
          </label>
          <Price quote={p} />
          <button className={primary}>
            {previous ? 'Neue Version ausstellen' : 'Angebot ausstellen'}
          </button>
          {previous && (
            <button
              type="button"
              className={btn}
              onClick={() => {
                revise(undefined);
                set(initial);
                setNotes('');
              }}
            >
              Revision abbrechen
            </button>
          )}
        </fieldset>
      </form>
      <History offers={data.offers} send={send} edit={edit} today={s.today} />
    </div>
  );
}
