import React, { useEffect, useState } from 'react';
import { Database, LockKeyhole } from 'lucide-react';
import type { ProfileCommand, ProfileStatus } from '@electron/lib/profiles';
import { btn, grid, Input, panel, primary, small, type Props } from './common';

/**
 * Manage the active Electron tenant and its encrypted, recoverable snapshots.
 * @param _props - Shared finance view properties. Sensitive actions use native IPC only.
 * @returns Profile selection, scheduling and recovery controls.
 */
export function Profiles(_props: Props): React.ReactElement {
  const [status, setStatus] = useState<ProfileStatus>();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [mode, setMode] = useState<'backup' | 'schedule' | 'restore'>('backup');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');
  const [restoreName, setRestoreName] = useState('');

  async function send(command: ProfileCommand): Promise<void> {
    setBusy(true);
    setProblem('');
    setMessage('');
    setPassword('');
    setConfirm('');
    try {
      const result = await window.voiceinvoice.profiles(command);
      if (result.state) setStatus(result.state);
      if (result.error) setProblem(result.error);
      if (result.message) setMessage(result.message);
      if (result.state && !result.error) {
        if (command.type === 'create') setName('');
        if (command.type === 'restore') setRestoreName('');
      }
    } catch {
      setProblem('Die Mandantenverwaltung ist nur in der installierten Desktop-App verfügbar.');
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void send({ type: 'status' });
  }, []);
  const active = status?.tenants.find((t) => t.id === status.active);
  const next = status?.tenants.find((t) => t.id === status.next);
  return (
    <section className="space-y-4">
      <h2 className="text-xl font-bold">Mandanten & Datensicherung</h2>
      {problem && (
        <p role="alert" className="rounded-lg bg-red-100 text-red-900 p-3">
          {problem}
        </p>
      )}
      {message && (
        <p role="status" className="rounded-lg bg-muted p-3">
          {message}
        </p>
      )}
      {busy && <p aria-live="polite">Vorgang läuft. Die App bitte geöffnet lassen.</p>}
      {status && (
        <fieldset disabled={busy} className={grid}>
          <section className={panel}>
            <h3 className="font-bold flex items-center gap-2">
              <Database size={18} />
              Aktiv · {active?.label}
            </h3>
            <p className={small}>
              Jeder Mandant hat eigene Kunden, Belege und Einstellungen auf diesem Gerät. Nur für
              diesen Mandanten gelten die Sicherungen rechts.
            </p>
            <details>
              <summary className="cursor-pointer">Kennung für Integrationen</summary>
              <code className="break-all text-sm">{status.active}</code>
            </details>
            {next?.id !== active?.id && (
              <p className="font-medium">Nach Neustart · {next?.label}</p>
            )}
            {status.tenants.map((t) => (
              <div
                key={t.id}
                className="flex flex-wrap gap-2 items-center justify-between border-t pt-3"
              >
                <span className="break-all">{t.label}</span>
                {t.id === status.next ? (
                  <span className={small}>Ausgewählt</span>
                ) : (
                  <button
                    className={btn}
                    type="button"
                    onClick={() => void send({ type: 'choose', id: t.id })}
                  >
                    {t.id === status.active ? 'Wechsel zurücknehmen' : 'Ab Neustart verwenden'}
                  </button>
                )}
              </div>
            ))}
            <form
              className="space-y-3 border-t pt-3"
              onSubmit={(e) => {
                e.preventDefault();
                void send({ type: 'create', label: name.trim() });
              }}
            >
              <Input
                label="Neuer Mandant"
                required
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <button type="submit" className={btn} disabled={!name.trim()}>
                Leeren Mandanten anlegen
              </button>
            </form>
          </section>
          <section className={panel}>
            <h3 className="font-bold flex items-center gap-2">
              <LockKeyhole size={18} />
              Verschlüsselte Sicherungen
            </h3>
            <p>
              {status.last
                ? 'Zuletzt geprüft am ' + new Date(status.last).toLocaleString('de-DE')
                : 'Noch keine Sicherung erstellt.'}
            </p>
            <p>Tägliche Sicherung · {status.automatic ? 'aktiv' : 'aus'}</p>
            {status.failed && (
              <p role="alert">
                Letzte automatische Sicherung fehlgeschlagen. Zielordner und Schlüsselbund prüfen.
              </p>
            )}
            {status.automatic && (
              <button type="button" className={btn} onClick={() => void send({ type: 'disable' })}>
                Automatik deaktivieren
              </button>
            )}
            <p className={small}>
              Die Sicherung umfasst die lokale Datenbank mit Originalbelegen, Dokumenten und
              Aufnahmen. Browserdaten und Zugangsschlüssel bleiben auf dem Gerät. Passwort separat
              verwahren. Ohne Passwort ist die Sicherung verloren.
            </p>
            <form
              className="space-y-3"
              autoComplete="off"
              onSubmit={(e) => {
                e.preventDefault();
                if (mode !== 'restore' && password !== confirm) {
                  setProblem('Passwörter stimmen nicht überein.');
                  return;
                }
                if (mode === 'restore')
                  void send({ type: 'restore', label: restoreName.trim(), password });
                else void send({ type: mode, password });
              }}
            >
              <div className="flex gap-2 flex-wrap">
                {(['backup', 'schedule', 'restore'] as const).map((action) => (
                  <button
                    type="button"
                    key={action}
                    aria-pressed={mode === action}
                    disabled={action === 'schedule' && !status.secure}
                    className={mode === action ? primary : btn}
                    onClick={() => {
                      setMode(action);
                      setPassword('');
                      setConfirm('');
                      setProblem('');
                      setMessage('');
                    }}
                  >
                    {
                      { backup: 'Einmalig', schedule: 'Täglich', restore: 'Wiederherstellen' }[
                        action
                      ]
                    }
                  </button>
                ))}
              </div>
              {!status.secure && (
                <p className={small}>
                  Für die Automatik ist ein sicherer Systemschlüsselbund erforderlich.
                </p>
              )}
              {mode === 'schedule' && (
                <p className={small}>
                  Sichert sofort und danach täglich, solange dieser Mandant geöffnet ist. Das
                  Passwort wird mit dem Systemschlüsselbund geschützt. Ausgefallene Termine werden
                  beim Öffnen nachgeholt.
                </p>
              )}
              {mode === 'restore' && (
                <>
                  <p className={small}>
                    Eine geprüfte Kopie wird als neuer Mandant angelegt. Bestehende Daten bleiben
                    unverändert.
                  </p>
                  <Input
                    label="Name der Kopie"
                    required
                    maxLength={80}
                    value={restoreName}
                    onChange={(e) => setRestoreName(e.target.value)}
                  />
                </>
              )}
              <Input
                type="password"
                autoComplete="new-password"
                label="Sicherungspasswort (mindestens 14 Zeichen)"
                required
                minLength={14}
                maxLength={512}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              {mode !== 'restore' && (
                <Input
                  type="password"
                  autoComplete="new-password"
                  label="Passwort bestätigen"
                  required
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                />
              )}
              <button
                type="submit"
                className={primary}
                disabled={
                  password.trim().length < 14 || (mode === 'restore' && !restoreName.trim())
                }
              >
                {mode === 'restore'
                  ? 'Datei auswählen und wiederherstellen'
                  : mode === 'schedule'
                    ? 'Ordner wählen und Automatik aktivieren'
                    : 'Ordner wählen und sichern'}
              </button>
            </form>
          </section>
        </fieldset>
      )}
    </section>
  );
}
