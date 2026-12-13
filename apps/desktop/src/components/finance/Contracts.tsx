import React, { useState } from 'react';
import { eur, plusDays, priced, type Preference, type Contract } from '@/lib/finance/model';
import { nextPeriod, recurring } from '@/lib/finance/advisors';
import {
  btn,
  Customer,
  grid,
  Input,
  panel,
  primary,
  Rates,
  small,
  field,
  type Props,
} from './common';
function initial(customerId = ''): Preference {
  return {
    customerId,
    service: '',
    price: 0,
    quantity: 1,
    terms: 14,
    discount: 0,
    rate: 19,
    offer: '',
    phrase: '',
    approved: true,
  };
}
/**
 * Manage explicitly approved defaults for one customer at a time.
 * @param root0 - View properties.
 * @param root0.s - Current desktop snapshot.
 * @param root0.run - Submit an explicit desktop action.
 * @returns The editable customer preferences.
 */
export function Memory({ s, run }: Props): React.ReactElement {
  const [p, set] = useState<Preference>(initial());
  const invoices = s.invoices.filter((i) => i.customerId === p.customerId);
  const saved = s.profiles.some((v) => v.customerId === p.customerId);
  return (
    <form
      className={panel}
      onSubmit={(e) => {
        e.preventDefault();
        void run({ type: 'saveProfile', profile: p });
      }}
    >
      <h2 className="font-bold text-xl">Kundenwissen</h2>
      <p className={small}>
        Nur ausdrücklich freigegebene Standards werden für „die übliche Rechnung“ verwendet.
        Angebote und Formulierungen bleiben in diesem Profil.
      </p>
      <Customer
        s={s}
        id={p.customerId}
        select={(id) => set(s.profiles.find((v) => v.customerId === id) ?? initial(id))}
      />
      {invoices.length > 0 && (
        <details>
          <summary className="cursor-pointer">Frühere Rechnungen und Entwürfe</summary>
          {invoices.map((i) => (
            <p key={i.id} className="py-2">
              <a className="underline" href={'/invoices/' + i.id}>
                {i.number} · {i.date} · {eur(i.total)}
              </a>
              {i.items.map((row, index) => (
                <button
                  type="button"
                  className={btn + ' m-1'}
                  key={index}
                  onClick={() =>
                    set({
                      ...p,
                      service: row.description,
                      quantity: row.quantity,
                      price: row.unitPrice,
                    })
                  }
                >
                  Übernehmen · {row.description}
                </button>
              ))}
            </p>
          ))}
        </details>
      )}
      <div className={grid}>
        <Input
          label="Wiederkehrende Leistung"
          value={p.service}
          required
          onChange={(e) => set({ ...p, service: e.target.value })}
        />
        {(
          [
            ['price', 'Stunden- oder Stückpreis (€)'],
            ['quantity', 'Übliche Menge'],
            ['terms', 'Zahlungsziel in Tagen'],
            ['discount', 'Rabatt (%)'],
          ] as const
        ).map(([k, label]) => (
          <Input
            key={k}
            label={label}
            type="number"
            step={k === 'terms' ? 1 : 'any'}
            min={0}
            required
            value={p[k]}
            onChange={(e) => set({ ...p, [k]: Number(e.target.value) })}
          />
        ))}
        <Rates rate={p.rate} set={(rate) => set({ ...p, rate })} />
        <Input
          label="Bevorzugte Formulierung"
          value={p.phrase}
          onChange={(e) => set({ ...p, phrase: e.target.value })}
        />
        <Input
          label="Angebot / Vereinbarung"
          value={p.offer}
          onChange={(e) => set({ ...p, offer: e.target.value })}
        />
      </div>
      <div className="flex flex-wrap gap-3">
        <button className={primary}>Profil lokal freigeben</button>
        {saved && (
          <button
            type="button"
            className={btn}
            onClick={async () => {
              if (
                window.confirm('Freigegebene Standards entfernen?') &&
                (await run({ type: 'forget', customerId: p.customerId }))
              )
                set(initial(p.customerId));
            }}
          >
            Profil vergessen
          </button>
        )}
      </div>
    </form>
  );
}
function Due({ p, s, run, edit }: { p: Contract; edit: () => void } & Props): React.ReactElement {
  const period = nextPeriod(p, s.periods);
  const [qty, set] = useState(0);
  const quantity = p.usage ? qty : p.quantity;
  const name = s.customers.find((c) => c.id === p.customerId)?.name;
  let price = '';
  if (period && quantity > 0) {
    try {
      price = eur(priced(recurring(p, period, quantity)).total);
    } catch {
      price = '';
    }
  }
  return (
    <section className={panel}>
      <div className="flex justify-between gap-3 flex-wrap">
        <b>
          {name} · {p.service}
        </b>
        <button className={btn} onClick={edit}>
          Vertrag bearbeiten
        </button>
      </div>
      <p>
        {!p.active ? 'Pausiert' : period ? 'Nächster Termin ' + period : 'Laufzeit beendet'}
        {p.end ? ' · Ende ' + p.end + ' · Kündigen bis ' + plusDays(p.end, -p.notice) : ''}
      </p>
      <p className={small}>
        Alle {p.cycle} Monat(e) · {eur(p.price)} netto je Einheit{' '}
        {p.priceFrom && ' · ab ' + p.priceFrom + ' ' + eur(p.newPrice)}
      </p>
      {period && period <= s.today && (
        <div className="flex flex-wrap gap-3 items-end">
          {p.usage && (
            <Input
              label="Verbrauch im Zeitraum"
              type="number"
              min={0}
              step="any"
              value={qty}
              onChange={(e) => set(Number(e.target.value))}
            />
          )}
          <button
            className={primary}
            disabled={!price}
            onClick={() =>
              void run({ type: 'bill', id: p.id, period, version: s.versions[p.id], quantity })
            }
          >
            Entwurf erstellen · {price || 'Menge prüfen'}
          </button>
        </div>
      )}
    </section>
  );
}
/**
 * Show outstanding periods and edit the terms of recurring services.
 * @param root0 - View properties.
 * @param root0.s - Current desktop snapshot.
 * @param root0.run - Submit an explicit desktop action.
 * @returns The contract editor and outstanding periods.
 */
export function Contracts({ s, run }: Props): React.ReactElement {
  const blank = {
    ...initial(),
    start: s.today,
    end: '',
    notice: 30,
    cycle: 1 as const,
    priceFrom: '',
    newPrice: 0,
    active: true,
    usage: false,
  };
  const [p, set] = useState<Omit<Contract, 'id'> & { id?: string }>(blank);
  async function save(): Promise<void> {
    const {
      customerId,
      service,
      start,
      end,
      notice,
      cycle,
      price,
      quantity,
      rate,
      terms,
      priceFrom,
      newPrice,
      active,
      usage,
      id,
    } = p;
    if (
      await run({
        type: 'contract',
        agreement: {
          customerId,
          service,
          start,
          end,
          notice,
          cycle,
          price,
          quantity,
          rate,
          terms,
          priceFrom,
          newPrice,
          active,
          usage,
          ...(id ? { id } : {}),
        },
      })
    )
      set(blank);
  }
  return (
    <div className="space-y-4">
      <form
        id="plan"
        className={panel}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <h2 className="text-xl font-bold">
          {p.id ? 'Vertrag bearbeiten' : 'Abo oder Wartungsvertrag anlegen'}
        </h2>
        <div className={grid}>
          {p.id ? (
            <b>{s.customers.find((c) => c.id === p.customerId)?.name}</b>
          ) : (
            <Customer s={s} id={p.customerId} select={(customerId) => set({ ...p, customerId })} />
          )}
          <Input
            label="Leistung"
            required
            maxLength={230}
            value={p.service}
            onChange={(e) => set({ ...p, service: e.target.value })}
          />
          <label className="text-sm space-y-1">
            <span>Rhythmus</span>
            <select
              className={field}
              disabled={!!p.id}
              value={p.cycle}
              onChange={(e) => set({ ...p, cycle: Number(e.target.value) as 1 | 3 | 12 })}
            >
              <option value={1}>Monatlich</option>
              <option value={3}>Quartalsweise</option>
              <option value={12}>Jährlich</option>
            </select>
          </label>
          {(
            [
              ['start', 'Erster Abrechnungstag'],
              ['end', 'Vertragsende (optional)'],
              ['priceFrom', 'Preisänderung ab'],
            ] as const
          ).map(([k, label]) => (
            <Input
              key={k}
              label={label}
              required={k === 'start'}
              readOnly={k === 'start' && !!p.id}
              type="date"
              value={p[k]}
              onChange={(e) => set({ ...p, [k]: e.target.value })}
            />
          ))}
          {(
            [
              ['price', 'Einzelpreis netto (€)'],
              ['newPrice', 'Neuer Einzelpreis (€)'],
              ['quantity', 'Menge'],
              ['notice', 'Kündigungsfrist in Tagen'],
              ['terms', 'Zahlungsziel in Tagen'],
            ] as const
          ).map(([k, label]) => (
            <Input
              key={k}
              type="number"
              required
              step="any"
              min={
                k === 'price' || k === 'quantity' || (k === 'newPrice' && p.priceFrom) ? 0.01 : 0
              }
              label={label}
              value={p[k]}
              onChange={(e) => set({ ...p, [k]: Number(e.target.value) })}
            />
          ))}
          <Rates rate={p.rate} set={(rate) => set({ ...p, rate })} />
        </div>
        <div className="flex gap-4 flex-wrap">
          <label>
            <input
              type="checkbox"
              checked={p.usage}
              onChange={(e) => set({ ...p, usage: e.target.checked })}
            />{' '}
            Verbrauch je Zeitraum erfassen
          </label>
          <label>
            <input
              type="checkbox"
              checked={p.active}
              onChange={(e) => set({ ...p, active: e.target.checked })}
            />{' '}
            Aktiv
          </label>
        </div>
        <button className={primary}>Vertrag speichern</button>{' '}
        {p.id && (
          <button className={btn} type="button" onClick={() => set(blank)}>
            Abbrechen
          </button>
        )}
      </form>
      {s.contracts.map((plan) => (
        <Due
          key={plan.id + nextPeriod(plan, s.periods)}
          p={plan}
          s={s}
          run={run}
          edit={() => {
            set(plan);
            document.getElementById('plan')?.scrollIntoView();
          }}
        />
      ))}
    </div>
  );
}
