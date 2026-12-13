import React, { useEffect, useState } from 'react';

const key = 'voiceinvoice.finance.monitor';
const changed = 'voiceinvoice-monitor-change';

/**
 * Keep invoice data out of persistent browser state and notifications.
 * @returns A count of open tasks, hidden when there are none.
 */
export function MonitorBadge(): React.ReactElement | null {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let current = true;
    let timer: number | undefined;
    let version = 0;
    function schedule(): void {
      window.clearInterval(timer);
      const generation = ++version;
      setCount(0);
      if (localStorage.getItem(key) !== 'enabled') return;
      async function poll(): Promise<void> {
        try {
          const response = await fetch('/api/finance', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: 'monitor' }),
            redirect: 'error',
          });
          const data = response.ok ? await response.json() : {};
          if (current && generation === version)
            setCount(Number.isSafeInteger(data.count) ? data.count : 0);
        } catch {
          if (current && generation === version) setCount(0);
        }
      }
      void poll();
      timer = window.setInterval(() => void poll(), 15 * 60 * 1000);
    }
    schedule();
    window.addEventListener(changed, schedule);
    return (): void => {
      current = false;
      window.clearInterval(timer);
      window.removeEventListener(changed, schedule);
    };
  }, []);
  return count ? (
    <span
      className="ml-auto bg-primary text-primary-foreground rounded-full px-2 text-xs"
      title="Offene Aufgaben der Finanzagenten"
    >
      {count}
    </span>
  ) : null;
}
/**
 * Opt in to periodic checks only for the open application.
 * @returns The local monitoring preference.
 */
export function MonitorSwitch(): React.ReactElement {
  const [enabled, set] = useState(false);
  useEffect(() => set(localStorage.getItem(key) === 'enabled'), []);
  return (
    <label className="block">
      <input
        type="checkbox"
        checked={enabled}
        onChange={(event) => {
          const checked = event.target.checked;
          localStorage.setItem(key, checked ? 'enabled' : 'disabled');
          set(checked);
          window.dispatchEvent(new Event(changed));
        }}
      />{' '}
      Alle 15 Minuten lokal prüfen, solange die App geöffnet ist. Offene Aufgaben in der
      Seitenleiste anzeigen.
    </label>
  );
}
