import { roles, agent, roleKeys } from '@/lib/finance/advisors';
import React, { useEffect, useRef, useState } from 'react';
import type { Snapshot, Agent, command } from '@voiceinvoice/agent-control';
import type { z } from 'zod';
import type { providers, voiceAgent, chatAgent, speechAgent } from '@/lib/server/agents';

type State = Snapshot & { providers: ReturnType<typeof providers> };
const rights: Record<Agent['scopes'][number], string> = {
  'finance:summary': 'Zusammengefasste Geschäfts- und Steuerzahlen lesen',
  'finance:calculate': 'Beträge berechnen',
  'customers:lookup': 'Kunden-ID suchen',
  'invoices:lookup': 'Status und Betrag lesen',
  'invoices:draft': 'Entwürfe speichern',
  audio: 'Aufnahmen transkribieren',
  tts: 'Text an Google zur Sprachausgabe senden',
  text: 'Rechnungstext auswerten',
  chat: 'Rechnungen und Kunden für Chat lesen',
  search: 'Dokumente suchen',
};
const names: Record<string, string> = {
  ...Object.fromEntries(roleKeys.map((key) => [agent(key).actor, roles[key].name])),
  'business-briefing': 'Geschäftsassistent',
  'mail-import': 'Postfacheingang',
  'bank-import': 'Bankabruf',
  chat: 'Dokumentenchat',
  voice: 'Sprachrechnung',
  tts: 'Cloud-Sprachausgabe',
  desktop: 'Kontrollzentrum',
};
const statuses = {
  ok: 'Erfolgreich',
  blocked: 'Gesperrt',
  running: 'Läuft',
  failed: 'Fehler',
  expired: 'Zeitüberschreitung',
  approved: 'Freigegeben',
  pending: 'Offen',
  denied: 'Abgelehnt',
};
const panel = 'rounded-2xl border border-border bg-card p-5 space-y-3';
const button =
  'rounded-lg border border-border px-4 py-2 font-semibold hover:bg-muted disabled:opacity-50';
const label = (actor: string): string => names[actor] ?? 'MCP · ' + actor.slice(0, 12);

/**
 * Manage agent permissions for the active desktop profile.
 * @returns Local policy controls and recent activity.
 */
export default function Agents(): React.ReactElement {
  const [state, setState] = useState<State>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const version = useRef(0);
  async function refresh(cmd?: z.infer<typeof command>): Promise<void> {
    const id = ++version.current;
    if (cmd) setBusy(true);
    try {
      const res = await fetch(
        '/api/agents',
        cmd
          ? {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(cmd),
            }
          : { cache: 'no-store' }
      );
      if (!res.ok) throw new Error();
      const data: State = await res.json();
      if (id === version.current) {
        setState(data);
        setError(false);
      }
    } catch {
      if (id === version.current) setError(true);
    } finally {
      if (cmd) setBusy(false);
    }
  }
  useEffect(() => {
    if (busy) return;
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 5000);
    return (): void => clearInterval(timer);
  }, [busy]);
  const message = error ? (
    <p role="alert" className="text-destructive">
      Status nicht bestätigt. Bitte im lokalen Desktop erneut prüfen.
    </p>
  ) : null;
  if (!state) return <main className="p-8">{message ?? 'Kontrollzentrum wird geladen …'}</main>;
  const builtins: [typeof voiceAgent, typeof chatAgent, typeof speechAgent] = [
    { actor: 'voice', scopes: ['audio', 'text'] },
    { actor: 'chat', scopes: ['chat', 'search'] },
    { actor: 'tts', scopes: ['tts'] },
  ];
  const agents: Agent[] = [
    ...roleKeys.map(agent),
    ...builtins.filter((a) => a.actor !== 'tts' || state.providers.tts),
    ...state.agents.filter((a) => !names[a.actor]),
  ];
  const { audio, text, fallback, search } = state.providers;
  return (
    <main className="max-w-5xl mx-auto p-6 space-y-5">
      <div className="flex flex-wrap gap-4 justify-between items-center">
        <h1 className="text-3xl font-bold">Agenten-Kontrollzentrum</h1>
        <button
          className="rounded-xl bg-destructive text-destructive-foreground px-5 py-3 font-bold"
          disabled={busy}
          onClick={() => void refresh({ type: 'stop', enabled: !state.stopped })}
        >
          {state.stopped ? 'Agenten wieder zulassen' : 'Notstopp'}
        </button>
      </div>
      {message}
      <p className="text-muted-foreground">
        {state.stopped ? 'Gesperrt. ' : ''}Der Notstopp sperrt neue Sprach-, Chat- und MCP-Aufrufe
        in diesem Profil. Bereits gestartete Aufrufe können abschließen. Reine MCP-Rechner ohne
        Datenbank sind unabhängig.
      </p>
      <section className={panel}>
        <h2 className="text-xl font-bold">Freigaben</h2>
        <label className="flex gap-2">
          <input
            type="checkbox"
            checked={state.review}
            disabled={busy || state.stopped}
            onChange={() => void refresh({ type: 'review', enabled: !state.review })}
          />
          Jeden MCP-Entwurf vor dem Speichern freigeben
        </label>
        <p className="text-sm text-muted-foreground">
          Nach Freigabe muss der Agent dieselbe Anfrage wiederholen. Entscheidungen gelten zehn
          Minuten ab Anfrage. Änderungen der Rechte verwerfen offene Freigaben.
        </p>
        {!state.requests.length && <p>Keine offenen Anfragen</p>}
        {state.requests.map((r) => (
          <div key={r.id} className="flex gap-3 flex-wrap items-center border-t pt-3">
            <strong>{label(r.actor)}</strong>
            <span>
              {r.count} Positionen · {r.total.replace('.', ',')} € brutto · bis{' '}
              {new Date(r.expires).toLocaleTimeString('de-DE')}
            </span>
            {r.decision === 'pending'
              ? [true, false].map((approve) => (
                  <button
                    key={String(approve)}
                    className={button}
                    disabled={busy}
                    onClick={() => void refresh({ type: 'decide', id: r.id, approve })}
                  >
                    {approve ? 'Einmal freigeben' : 'Ablehnen'}
                  </button>
                ))
              : statuses[r.decision]}
          </div>
        ))}
      </section>
      <h2 className="text-xl font-bold">Zugriff und Datenübertragung</h2>
      <div className="grid gap-4 md:grid-cols-2">
        {agents.map((a) => {
          const seen = state.agents.find((x) => x.actor === a.actor);
          const active = state.events.some((e) => e.actor === a.actor && e.status === 'running');
          return (
            <section key={a.actor} className={panel}>
              <h3 className="font-bold">
                {label(a.actor)} {active ? '· Aktiv' : ''}
              </h3>
              <p className="text-sm text-muted-foreground">
                {seen
                  ? 'Zuletzt ' + new Date(seen.lastSeen).toLocaleString('de-DE')
                  : 'Noch kein Aufruf'}
              </p>
              {a.actor.startsWith('finance-') ? (
                <p>
                  Lokale Vorschläge ohne Versand oder Buchung. Nur auf Anforderung gehen
                  Belegbilder, Prüfdaten oder Fragen an die Neobox.
                </p>
              ) : a.actor === 'voice' ? (
                <p>
                  Audio an {audio}. Bereinigter Text an {text}.{' '}
                  {fallback
                    ? 'Bei Ausfall maskierter Text an ' + fallback + '. Restdaten möglich.'
                    : 'Kein Google-Textfallback.'}
                </p>
              ) : a.actor === 'tts' ? (
                <p>Text an Google Cloud Text-to-Speech. Die Rechnungsvorschau liest lokal vor.</p>
              ) : a.actor === 'chat' ? (
                <p>
                  Frage und Kontext mit Kunden- und Rechnungsdaten an {text}.{' '}
                  {search ? 'Suchvektor über ' + search + '.' : ''}
                </p>
              ) : (
                <p>
                  Ergebnisse gehen an den aufrufenden Client. Modell und weitere Verarbeitung sind
                  unbekannt. Angezeigt werden die zuletzt vorgelegten Rechte.
                </p>
              )}
              {a.scopes.map((scope) => {
                const blocked = state.blocked.some((b) => b.actor === a.actor && b.scope === scope);
                return (
                  <label key={scope} className="flex gap-2">
                    <input
                      type="checkbox"
                      checked={!blocked && !state.stopped}
                      disabled={busy || state.stopped}
                      onChange={() =>
                        void refresh({ type: 'block', actor: a.actor, scope, enabled: !blocked })
                      }
                    />
                    {rights[scope]}
                  </label>
                );
              })}
            </section>
          );
        })}
      </div>
      <section className={panel}>
        <h2 className="text-xl font-bold">Letzte Aktionen</h2>
        {!state.events.length && <p>Noch keine Aktionen in diesem Profil</p>}
        {state.events.map((e) => (
          <div key={e.id} className="grid grid-cols-2 sm:grid-cols-4 border-t pt-2 gap-2 text-sm">
            <time>{new Date(e.time).toLocaleString('de-DE')}</time>
            <span>{label(e.actor)}</span>
            <code>{e.action}</code>
            <span>{statuses[e.status]}</span>
          </div>
        ))}
      </section>
    </main>
  );
}
