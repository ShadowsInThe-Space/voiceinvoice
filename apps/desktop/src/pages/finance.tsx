import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/router';
import { Inbox } from '@/components/finance/Inbox';
import { Approvals, Bank, Archive, Closing } from '@/components/finance/Books';
import { Memory, Contracts } from '@/components/finance/Contracts';
import { Assistant, Agents } from '@/components/finance/Assistant';
import { btn, small, type Run } from '@/components/finance/common';
import { draftStatus, type Advice, type State } from '@/lib/finance/model';
import type { ResponseData } from '@/lib/finance/service';
const tabs = [
  'Eingang',
  'Freigabe',
  'Bankabgleich',
  'Archiv',
  'DATEV',
  'Finanzdialog',
  'Kundenwissen',
  'Verträge',
  'Agenten',
] as const;
type Tab = (typeof tabs)[number];
/**
 * Coordinate dashboard views and refresh state after successful operator actions.
 * @returns The local finance workspace.
 */
export default function Finance(): React.ReactElement {
  const router = useRouter();
  const focus = typeof router.query.invoice === 'string' ? router.query.invoice : '';
  const [s, set] = useState<State>();
  const [advice, advise] = useState<Advice[]>([]);
  const [selected, select] = useState('');
  const [tab, go] = useState<Tab>('Eingang');
  const [busy, lock] = useState(false);
  const [message, notify] = useState('');
  const [error, warn] = useState('');
  const guard = useRef(false);
  const run = useCallback<Run>(async (command) => {
    if (guard.current) return;
    guard.current = true;
    lock(true);
    warn('');
    notify('');
    try {
      const res = await fetch('/api/finance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(command),
        redirect: 'error',
      });
      if (res.ok && command.type === 'datev') {
        const url = URL.createObjectURL(await res.blob()),
          link = document.createElement('a');
        link.href = url;
        link.download = 'EXTF_Buchungsstapel_' + command.settings.month + '.csv';
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 2000);
        return {};
      }
      const reply: ResponseData = await res.json();
      if (!res.ok) {
        warn(reply.message || 'Aktion nicht verfügbar.');
        return;
      }
      if (reply.state) set(reply.state);
      if (reply.message) notify(reply.message);
      if (reply.advice) advise(reply.advice);
      if (['bill', 'draft'].includes(command.type)) go('Freigabe');
      return reply;
    } catch {
      warn('Lokaler Dienst nicht erreichbar. Bitte neu laden.');
      return;
    } finally {
      guard.current = false;
      lock(false);
    }
  }, []);
  useEffect(() => {
    let current = true;
    void fetch('/api/finance', { cache: 'no-store' })
      .then(async (r) => {
        if (!r.ok) throw new Error();
        const state: State = (await r.json()).state;
        if (current) {
          set(state);
          if (focus)
            go(
              state.invoices.some((i) => i.id === focus && draftStatus(i.status))
                ? 'Freigabe'
                : 'Archiv'
            );
        }
      })
      .catch(() => {
        if (current)
          warn('Finanzprofil nicht verfügbar. Desktop und Integrität des Journals prüfen.');
      });
    return (): void => {
      current = false;
    };
  }, [focus]);
  useEffect(() => {
    if (tab !== 'Agenten') return;
    const refresh = (): void => {
      if (!document.hidden) void run({ type: 'agents' });
    };
    refresh();
    const timer = window.setInterval(refresh, 300000);
    return (): void => window.clearInterval(timer);
  }, [tab, run]);
  const count = (name: Tab): number =>
    name === 'Eingang'
      ? (s?.docs.filter((d) => d.state === 'pending').length ?? 0)
      : name === 'Freigabe'
        ? (s?.invoices.filter((i) => draftStatus(i.status)).length ?? 0)
        : 0;
  return (
    <main className="max-w-6xl mx-auto p-4 md:p-7 space-y-5">
      <header className="flex justify-between items-center flex-wrap gap-3">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Finanzbüro</h1>
          <p className={small}>Lokales Profil · EUR · Freigabe durch Sie</p>
        </div>
        <button className={btn} onClick={() => window.location.reload()}>
          Aktualisieren
        </button>
      </header>
      <nav aria-label="Finanzbüro" className="flex gap-2 flex-wrap">
        {tabs.map((t) => (
          <button
            className={btn + ' aria-pressed:bg-primary aria-pressed:text-primary-foreground'}
            key={t}
            aria-pressed={tab === t}
            disabled={busy}
            onClick={() => {
              go(t);
              warn('');
              notify('');
            }}
          >
            {t}
            {count(t) ? ' · ' + count(t) : ''}
          </button>
        ))}
      </nav>
      {(error || message || busy) && (
        <p
          role={error ? 'alert' : 'status'}
          className={
            'rounded-xl p-3 whitespace-pre-line ' + (error ? 'bg-red-100 text-red-950' : 'bg-muted')
          }
        >
          {error || (busy ? 'Verarbeitung läuft …' : message)}
        </p>
      )}
      {s && (
        <fieldset disabled={busy} className="min-w-0">
          {tab === 'Eingang' && <Inbox s={s} run={run} selected={selected} select={select} />}
          {tab === 'Freigabe' && <Approvals s={s} run={run} focus={focus} />}
          {tab === 'Bankabgleich' && <Bank s={s} run={run} />}
          {tab === 'Archiv' && <Archive s={s} run={run} focus={focus} />}
          {tab === 'DATEV' && <Closing s={s} run={run} />}
          {tab === 'Finanzdialog' && <Assistant s={s} run={run} />}
          {tab === 'Kundenwissen' && <Memory s={s} run={run} />}
          {tab === 'Verträge' && <Contracts s={s} run={run} />}
          {tab === 'Agenten' && (
            <Agents advice={advice} refresh={() => void run({ type: 'agents' })} />
          )}
        </fieldset>
      )}
    </main>
  );
}
