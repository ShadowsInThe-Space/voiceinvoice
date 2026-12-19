import React, { useEffect, useRef, useState } from 'react';
import { Mic, Square } from 'lucide-react';
import { eur, priced, type Proposal } from '@/lib/finance/model';
import type { Order, Register, Reply } from '@/lib/business/offers-model';
import { transcribeSpeech } from '@/lib/speech/transcribe';
import { btn, encode, primary, small } from './common';

export type Send = (command?: Order) => Promise<Reply | undefined>;

/**
 * Refresh the local register after each successful command.
 * @returns Current documents, request state and guarded dispatcher.
 */
export function useRegister(): {
  data: Register;
  send: Send;
  busy: boolean;
  feedback: React.ReactNode;
} {
  const [data, set] = useState<Register>({ offers: [], entries: [], projects: [] });
  const [error, warn] = useState('');
  const [message, notify] = useState('');
  const [busy, lock] = useState(false);
  const guard = useRef(false);
  const send: Send = async (command) => {
    if (guard.current) return;
    guard.current = true;
    lock(true);
    warn('');
    notify('');
    try {
      const response = await fetch('/api/offers', {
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
      const result: Reply = await response.json();
      if (!response.ok) {
        warn(result.error || 'Bitte den Desktop erneut öffnen.');
        return;
      }
      if (result.register) set(result.register);
      if (command)
        notify(
          command.type === 'suggest'
            ? 'Vorschlag übernommen. Bitte Positionen und Preise prüfen.'
            : result.invoiceId
              ? 'Rechnungsentwurf erstellt.'
              : 'Lokal gespeichert.'
        );
      return result;
    } catch {
      warn('Lokales Profil nicht erreichbar. Bitte aktualisieren.');
      return;
    } finally {
      lock(false);
      guard.current = false;
    }
  };
  useEffect(() => {
    void send();
  }, []);
  const feedback = (
    <div className="flex items-center justify-between flex-wrap gap-2">
      {error ? (
        <span role="alert" className="text-red-600">
          {error}
        </span>
      ) : (
        <span role="status">{message}</span>
      )}
      <button className={btn} disabled={busy} onClick={() => void send()}>
        Liste aktualisieren
      </button>
    </div>
  );
  return { data, send, busy, feedback };
}

/**
 * Record a short note using the operator's configured speech provider.
 * @param root0 - Dictation properties.
 * @param root0.apply - Pass the transcript back to the editable form.
 * @returns Microphone controls and speech error feedback.
 */
export function Dictation({ apply }: { apply: (text: string) => void }): React.ReactElement {
  const recorder = useRef<MediaRecorder>();
  const alive = useRef(false);
  const [state, set] = useState<'ready' | 'waiting' | 'recording'>('ready');
  const [error, warn] = useState(false);
  useEffect(() => {
    alive.current = true;
    return (): void => {
      alive.current = false;
      const r = recorder.current;
      if (r) {
        r.onstop = null;
        r.stream.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);
  async function toggle(): Promise<void> {
    if (recorder.current?.state === 'recording') {
      recorder.current.stop();
      return;
    }
    set('waiting');
    warn(false);
    let stream: MediaStream | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!alive.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const r = new MediaRecorder(stream, { mimeType: 'audio/webm' });
      recorder.current = r;
      const parts: Blob[] = [];
      r.ondataavailable = (e): void => {
        parts.push(e.data);
      };
      r.onstop = async (): Promise<void> => {
        r.stream.getTracks().forEach((t) => t.stop());
        set('waiting');
        try {
          const reply = await transcribeSpeech(await encode(new Blob(parts)), 'audio/webm');
          if (!reply.success || !reply.text) throw new Error();
          if (alive.current) apply(reply.text);
        } catch {
          warn(true);
        } finally {
          set('ready');
        }
      };
      r.start();
      set('recording');
      window.setTimeout(() => {
        if (r.state === 'recording') r.stop();
      }, 120000);
    } catch {
      stream?.getTracks().forEach((t) => t.stop());
      warn(true);
      set('ready');
    }
  }
  return (
    <div className="flex gap-2 flex-wrap items-center">
      <button
        type="button"
        className={btn + ' flex items-center gap-2'}
        disabled={state === 'waiting'}
        onClick={() => void toggle()}
      >
        {state === 'recording' ? (
          <>
            <Square size={16} />
            Aufnahme beenden
          </>
        ) : (
          <>
            <Mic size={16} />
            {state === 'waiting' ? 'Bitte warten …' : 'Diktieren'}
          </>
        )}
      </button>
      <span className={small}>
        Bis 2 Min. an die eingestellte Spracherkennung. Nur mit Einwilligung aufnehmen.
      </span>
      {error && <p role="alert">Diktat nicht verfügbar. Bitte Text eingeben.</p>}
    </div>
  );
}
/**
 * Preview the amount using the same rounding as the draft creator.
 * @param root0 - Preview properties.
 * @param root0.quote - Uncommitted proposal.
 * @returns Current totals or feedback for incomplete fields.
 */
export function Price({ quote }: { quote: Proposal }): React.ReactElement {
  try {
    const p = priced(quote);
    return (
      <p className="rounded-xl bg-muted p-3">
        {eur(p.subtotal)} netto + {eur(p.taxAmount)} Steuer · <strong>{eur(p.total)} brutto</strong>
      </p>
    );
  } catch {
    return <p>Preise und Mengen prüfen.</p>;
  }
}

/**
 * Open an existing draft in the desktop review flow.
 * @param root0 - Draft properties.
 * @param root0.id - Internal invoice identifier.
 * @returns Link to the corresponding finance view.
 */
export function DraftLink({ id }: { id: string }): React.ReactElement {
  return (
    <a className={primary + ' inline-block'} href={'/finance?invoice=' + encodeURIComponent(id)}>
      Zum Rechnungsentwurf
    </a>
  );
}
