import React from 'react';
import type { State, Command } from '@/lib/finance/model';
import type { ResponseData } from '@/lib/finance/service';
export type Run = (command: Command) => Promise<ResponseData | undefined>;
export type Props = { s: State; run: Run };
export const panel = 'rounded-2xl border border-border bg-card p-5 space-y-4 min-w-0 shadow-sm';
export const field =
  'w-full min-w-0 bg-background text-foreground border border-border rounded-lg px-3 py-2 font-normal text-base';
export const btn =
  'rounded-lg border border-border bg-background px-4 py-2 text-sm font-semibold hover:bg-muted disabled:opacity-50';
export const primary =
  'rounded-lg bg-primary text-primary-foreground px-4 py-2 font-semibold hover:opacity-90 disabled:opacity-50';
export const grid = 'grid gap-3 md:grid-cols-2 xl:grid-cols-3';
export const small = 'text-sm text-muted-foreground leading-relaxed';
/**
 * Render a labelled editor with consistent local validation.
 * @param root0 - View properties.
 * @param root0.label - Visible field name.
 * @returns The input with its visible label.
 */
export function Input({
  label,
  ...props
}: React.InputHTMLAttributes<HTMLInputElement> & { label: string }): React.ReactElement {
  return (
    <label className="block text-sm font-medium space-y-1">
      <span>{label}</span>
      <input className={field} {...props} />
    </label>
  );
}
/**
 * Offer the tax rates supported by the invoice engine.
 * @param root0 - View properties.
 * @param root0.rate - Selected VAT percentage.
 * @param root0.set - Notify the parent about edits.
 * @returns A single-rate selector.
 */
export function Rates({
  rate,
  set,
}: {
  rate: number;
  set: (r: 0 | 7 | 19) => void;
}): React.ReactElement {
  return (
    <label className="block text-sm font-medium space-y-1">
      <span>Umsatzsteuer</span>
      <select
        className={field}
        value={rate}
        onChange={(e) => set(Number(e.target.value) as 0 | 7 | 19)}
      >
        {[19, 7, 0].map((v) => (
          <option key={v} value={v}>
            {v} %
          </option>
        ))}
      </select>
    </label>
  );
}
/**
 * Select a local customer by ID, including names with multiple matches.
 * @param root0 - View properties.
 * @param root0.s - Current desktop snapshot.
 * @param root0.id - Local record identifier.
 * @param root0.select - Apply the selected customer.
 * @returns Customer options for the current profile.
 */
export function Customer({
  s,
  id,
  select,
}: {
  s: State;
  id: string;
  select: (id: string) => void;
}): React.ReactElement {
  return (
    <label className="block text-sm font-medium space-y-1">
      <span>Kunde</span>
      <select className={field} value={id} onChange={(e) => select(e.target.value)} required>
        <option value="">Bitte wählen</option>
        {s.customers.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
    </label>
  );
}
/**
 * Encode a file for the bounded JSON submission.
 * @param file - File to encode or retrieve.
 * @returns Raw base64 content without a data URL prefix.
 */
export async function encode(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (): void => resolve(String(reader.result).split(',')[1]);
    reader.onerror = (): void => reject(new Error('Datei nicht lesbar.'));
    reader.readAsDataURL(file);
  });
}
