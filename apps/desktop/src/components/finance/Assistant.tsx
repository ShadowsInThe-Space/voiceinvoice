import { MonitorSwitch } from './Monitor';
import React, { useEffect, useRef, useState } from 'react';
import { Mic, Square } from 'lucide-react';
import { eur, type Answer, type Advice } from '@/lib/finance/model';
import { transcribeSpeech } from '@/lib/speech/transcribe';
import { btn, encode, field, grid, panel, primary, small, type Props } from './common';
/**
 * Review typed or dictated questions before submitting them to the finance assistant.
 * @param root0 - View properties.
 * @param root0.run - Submit an explicit desktop action.
 * @returns The question editor and any proposed draft.
 */
export function Assistant({ run }: Props): React.ReactElement {
  const [question, setQuestion] = useState('');
  const [model, setModel] = useState(false);
  const [result, setResult] = useState<Answer>();
  const [error, setError] = useState('');
  const [active, setActive] = useState(false);
  const recording = useRef<MediaRecorder>();
  useEffect(
    () => (): void => {
      const r = recording.current;
      if (r) {
        r.onstop = null;
        r.stream.getTracks().forEach((t) => t.stop());
      }
    },
    []
  );
  async function toggle(): Promise<void> {
    setError('');
    if (recording.current?.state === 'recording') {
      recording.current.stop();
      return;
    }
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const r = new MediaRecorder(stream, { mimeType: 'audio/webm' });
      recording.current = r;
      const parts: Blob[] = [];
      r.ondataavailable = (e): void => {
        parts.push(e.data);
      };
      r.onstop = async (): Promise<void> => {
        r.stream.getTracks().forEach((t) => t.stop());
        setActive(false);
        try {
          const reply = await transcribeSpeech(await encode(new Blob(parts)), 'audio/webm');
          if (!reply.success || !reply.text) throw new Error();
          setQuestion(reply.text);
          setResult(undefined);
        } catch {
          setError('Spracherkennung nicht verfügbar. Frage eintippen.');
        }
      };
      r.start();
      setActive(true);
      window.setTimeout(() => {
        if (r.state === 'recording') r.stop();
      }, 30000);
    } catch {
      stream?.getTracks().forEach((t) => t.stop());
      setError('Mikrofon nicht verfügbar.');
    }
  }
  return (
    <form
      className={panel}
      onSubmit={async (e) => {
        e.preventDefault();
        setResult(undefined);
        const r = await run({ type: 'ask', question, model });
        setResult(r?.answer);
      }}
    >
      <h2 className="text-xl font-bold">Fragen zu Ihren Finanzen</h2>
      <div className="flex flex-wrap gap-2">
        {[
          'Welche Rechnungen sind offen?',
          'Wie viel Umsatzsteuer muss ich zurücklegen?',
          'Wie ist meine Liquidität?',
        ].map((q) => (
          <button
            type="button"
            className={btn}
            key={q}
            onClick={() => {
              setQuestion(q);
              setResult(undefined);
            }}
          >
            {q}
          </button>
        ))}
      </div>
      <textarea
        aria-label="Finanzfrage"
        className={field}
        required
        maxLength={250}
        placeholder="Erstelle für Müller dieselbe Rechnung wie letzten Monat, aber mit zwölf statt acht Stunden."
        value={question}
        onChange={(e) => {
          setQuestion(e.target.value);
          setResult(undefined);
        }}
      />
      <div className="flex gap-2 flex-wrap items-center">
        <button type="button" onClick={() => void toggle()} className={btn + ' flex gap-2'}>
          {active ? (
            <>
              <Square size={18} />
              Aufnahme beenden
            </>
          ) : (
            <>
              <Mic size={18} />
              Frage diktieren
            </>
          )}
        </button>
        <button className={primary} disabled={active}>
          Frage auswerten
        </button>
      </div>
      <label className="block">
        <input type="checkbox" checked={model} onChange={(e) => setModel(e.target.checked)} />{' '}
        Formulierung durch die Neobox verstehen lassen
      </label>
      <p className={small}>
        Diktate gehen an die eingestellte Spracherkennung. Textfragen bleiben ohne Häkchen auf
        diesem Gerät. Für „die übliche Rechnung“ zuerst Kundenwissen freigeben.
      </p>
      {error && <p role="alert">{error}</p>}
      {result && (
        <div className="whitespace-pre-line rounded-xl p-4 bg-muted space-y-3">
          <strong>{result.message}</strong>
          {result.proposal && (
            <>
              {result.proposal.items.map((row, i) => (
                <p key={i}>
                  {row.quantity} × {row.description} · {eur(row.unitPrice)}
                </p>
              ))}
              <p>
                {result.proposal.rate} % USt. · {result.proposal.terms} Tage Zahlungsziel
              </p>
              <button
                className={btn}
                type="button"
                onClick={async () => {
                  if (
                    result.proposal &&
                    result.request &&
                    (await run({
                      type: 'draft',
                      proposal: result.proposal,
                      request: result.request,
                    }))
                  )
                    setResult(undefined);
                }}
              >
                Als Entwurf übernehmen
              </button>
            </>
          )}
        </div>
      )}
    </form>
  );
}
/**
 * Display read-only proposals and control automatic local checks.
 * @param root0 - View properties.
 * @param root0.advice - Latest results from enabled agents.
 * @param root0.refresh - Request a new analysis.
 * @returns Current agent suggestions and monitoring controls.
 */
export function Agents({
  advice,
  refresh,
}: {
  advice: Advice[];
  refresh: () => void;
}): React.ReactElement {
  return (
    <div className="space-y-4">
      <div className="flex justify-between gap-2 flex-wrap items-center">
        <h2 className="text-xl font-bold">Vorschläge der Finanzagenten</h2>
        <button className={btn} onClick={refresh}>
          Neu prüfen
        </button>
      </div>
      <MonitorSwitch />
      <p className={small}>
        Diese Ansicht aktualisiert sich alle fünf Minuten. Vorschläge lösen weder Versand noch
        Zahlungen aus. Der Liquiditätssaldo enthält fällige offene Posten einschließlich
        Rückständen, ohne Bankbestand.
      </p>
      <div className={grid}>
        {advice.map((a) => (
          <section className={panel} key={a.name}>
            <h3 className="font-bold">{a.name}</h3>
            {a.lines.length ? (
              a.lines.map((l, i) => (
                <p className="text-sm break-words" key={i}>
                  {l}
                </p>
              ))
            ) : (
              <p className={small}>Kein Handlungsbedarf.</p>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
