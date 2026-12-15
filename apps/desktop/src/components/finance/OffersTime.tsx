import React, { useEffect, useState } from 'react';
import { Timer as Clock } from 'lucide-react';
import { eur } from '@/lib/finance/model';
import {
  spokenTime,
  timeProposal,
  type Project,
  type Register,
  type Timer,
} from '@/lib/business/offers-model';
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

function Running({
  timer,
  project,
  send,
}: {
  timer: Timer;
  project: string;
  send: Send;
}): React.ReactElement {
  const [now, set] = useState(Date.now);
  useEffect(() => {
    const interval = window.setInterval(() => set(Date.now()), 1000);
    return (): void => window.clearInterval(interval);
  }, []);
  const seconds = Math.max(0, Math.floor((now - timer.startedAt) / 1000));
  return (
    <section className={panel}>
      <h3 className="font-semibold">
        {project} · {timer.description}
      </h3>
      <p className="flex items-center gap-2 text-xl font-bold tabular-nums">
        <Clock size={20} />
        {Math.floor(seconds / 60)} Min. {seconds % 60} Sek.
      </p>
      <p className={small}>
        Beim Stoppen auf volle Minuten gerundet, mindestens eine Minute. Starttag zählt als
        Leistungsdatum.
      </p>
      <div className="flex gap-2 flex-wrap">
        <button className={primary} onClick={() => void send({ type: 'stop', id: timer.id })}>
          Stoppen und eintragen
        </button>
        <button
          className={btn}
          onClick={() => {
            if (window.confirm('Laufende Zeit verwerfen?'))
              void send({ type: 'discardTimer', id: timer.id });
          }}
        >
          Stoppuhr verwerfen
        </button>
      </div>
    </section>
  );
}

function Entries({
  project: p,
  data,
  send,
  today,
}: {
  project: Project;
  data: Register;
  send: Send;
  today: string;
}): React.ReactElement {
  const [description, describe] = useState('');
  const [date, setDate] = useState(today);
  const [minutes, setMinutes] = useState(0);
  const [ids, select] = useState<string[]>([]);
  const [prompt, explain] = useState('');
  const rows = data.entries.filter((e) => e.projectId === p.id);
  const selected = rows.filter((e) => !e.invoiceId && ids.includes(e.id));
  const open = rows.filter((e) => !e.invoiceId);
  return (
    <>
      <form
        className={panel}
        onSubmit={async (e) => {
          e.preventDefault();
          if (
            await send({
              type: 'record',
              id: crypto.randomUUID(),
              projectId: p.id,
              description,
              date,
              minutes,
            })
          ) {
            describe('');
            setMinutes(0);
            explain('');
          }
        }}
      >
        <h3 className="font-semibold">Leistung erfassen · {eur(p.hourlyRate)}/h netto</h3>
        <Dictation
          apply={(text) => {
            const entry = spokenTime(text);
            describe(entry?.description ?? text);
            setMinutes(entry?.minutes ?? 0);
            explain(
              entry
                ? 'Vorschlag aus „' + text + '“ prüfen.'
                : 'Dauer nicht eindeutig. Bitte Minuten eintragen.'
            );
          }}
        />
        <p className={small}>{prompt || 'Beispieldiktat · „90 Minuten Webdesign“'}</p>
        <Input
          required
          label="Tätigkeit"
          maxLength={125}
          value={description}
          onChange={(e) => describe(e.target.value)}
        />
        <div className={grid}>
          <Input
            label="Leistungstag"
            type="date"
            value={date}
            required
            max={today}
            onChange={(e) => setDate(e.target.value)}
          />
          <Input
            label="Minuten"
            type="number"
            value={minutes || ''}
            required
            min={1}
            max={1440}
            onChange={(e) => setMinutes(Number(e.target.value))}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <button className={primary}>Zeit eintragen</button>
          {!data.timer && (
            <button
              type="button"
              className={btn}
              disabled={!description.trim()}
              onClick={async () => {
                if (
                  await send({
                    type: 'start',
                    id: crypto.randomUUID(),
                    projectId: p.id,
                    description,
                  })
                ) {
                  describe('');
                  setMinutes(0);
                  explain('');
                }
              }}
            >
              Stoppuhr starten
            </button>
          )}
        </div>
      </form>
      <section className={panel}>
        <h3 className="font-semibold">
          Zeitnachweis · {open.reduce((n, r) => n + r.minutes, 0)} Minuten offen
        </h3>
        {rows.map((e) => (
          <div
            key={e.id}
            className="flex flex-wrap justify-between gap-2 border-b pb-3 items-center"
          >
            <label className="flex gap-2 break-words items-center">
              {!e.invoiceId && (
                <input
                  type="checkbox"
                  checked={ids.includes(e.id)}
                  onChange={(event) =>
                    select(event.target.checked ? [...ids, e.id] : ids.filter((id) => id !== e.id))
                  }
                />
              )}
              {e.date} · {e.description} · {e.minutes} Min. ·{' '}
              {eur(timeProposal(p, [e]).items[0].unitPrice)}
            </label>
            {e.invoiceId ? (
              <DraftLink id={e.invoiceId} />
            ) : (
              <button
                className={btn}
                onClick={() => {
                  if (window.confirm('Offenen Zeiteintrag entfernen?'))
                    void send({ type: 'remove', id: e.id });
                }}
              >
                Eintrag entfernen
              </button>
            )}
          </div>
        ))}
        {!!selected.length && (
          <>
            <Price quote={timeProposal(p, selected)} />
            <button
              className={primary}
              disabled={selected.length > 100}
              onClick={async () => {
                if (
                  window.confirm(
                    'Auswahl in einen Rechnungsentwurf übernehmen und für weitere Abrechnung sperren?'
                  ) &&
                  (await send({ type: 'bill', projectId: p.id, ids: selected.map((e) => e.id) }))
                )
                  select([]);
              }}
            >
              Auswahl abrechnen ({selected.length} von max. 100)
            </button>
          </>
        )}
      </section>
    </>
  );
}

/**
 * Track work per project and send selected open time records to draft approval.
 * @param root0 - Finance workspace properties.
 * @param root0.s - Customer register and business date.
 * @returns Project editor, stopwatch and time register.
 */
export function Timesheets({ s }: Props): React.ReactElement {
  const { data, send, busy, feedback } = useRegister();
  const initial: Omit<Project, 'id'> = {
    name: '',
    customerId: '',
    hourlyRate: 0,
    terms: 14,
    rate: 19,
  };
  const [p, set] = useState(initial);
  const [id, select] = useState('');
  const project = data.projects.find((v) => v.id === id) ?? data.projects[0];
  return (
    <div className="space-y-4">
      {feedback}
      <fieldset className="space-y-4 min-w-0" disabled={busy}>
        {data.timer && (
          <Running
            timer={data.timer}
            project={data.projects.find((v) => v.id === data.timer?.projectId)?.name ?? ''}
            send={send}
          />
        )}
        <details className={panel} open={!data.projects.length}>
          <summary className="font-semibold cursor-pointer">Neues Projekt</summary>
          <form
            className="space-y-3"
            onSubmit={async (e) => {
              e.preventDefault();
              const project = { ...p, id: crypto.randomUUID() };
              if (await send({ type: 'project', project })) {
                set(initial);
                select(project.id);
              }
            }}
          >
            <div className={grid}>
              <Customer
                s={s}
                id={p.customerId}
                select={(customerId) => set({ ...p, customerId })}
              />
              <Input
                required
                label="Projektname"
                maxLength={65}
                value={p.name}
                onChange={(e) => set({ ...p, name: e.target.value })}
              />
              <Input
                required
                label="Stundensatz netto (€)"
                type="number"
                step={0.01}
                min={0.01}
                value={p.hourlyRate || ''}
                onChange={(e) => set({ ...p, hourlyRate: Number(e.target.value) })}
              />
              <Input
                required
                label="Zahlungsziel in Tagen"
                type="number"
                min={0}
                max={365}
                value={p.terms}
                onChange={(e) => set({ ...p, terms: Number(e.target.value) })}
              />
              <Rates rate={p.rate} set={(rate) => set({ ...p, rate })} />
            </div>
            <button className={primary}>Projekt anlegen</button>
          </form>
        </details>
        {project && (
          <>
            <label className="block">
              Aktives Projekt
              <select className={field} value={project.id} onChange={(e) => select(e.target.value)}>
                {data.projects.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name} · {s.customers.find((c) => c.id === v.customerId)?.name}
                  </option>
                ))}
              </select>
            </label>
            <Entries key={project.id} project={project} data={data} send={send} today={s.today} />
          </>
        )}
      </fieldset>
    </div>
  );
}
