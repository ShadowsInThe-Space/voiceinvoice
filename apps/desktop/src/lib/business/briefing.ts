import { type BusinessReport, forecastInput } from '@voiceinvoice/financial-engine';
import { z } from 'zod';

export const briefingInput = forecastInput.extend({ prioritize: z.boolean().default(false) });
export type Options = z.output<typeof briefingInput>;
export const actions = {
  late: { title: 'Überfällige Forderungen prüfen', tab: 'Agenten' },
  notice: { title: 'Kündigungsfristen in den nächsten 30 Tagen prüfen', tab: 'Verträge' },
  receipts: { title: 'Belege für den Vorsteuerabzug prüfen', tab: 'Eingang' },
  drafts: { title: 'Rechnungsentwürfe freigeben', tab: 'Freigabe' },
  cash: { title: 'Offene Zahlungen mit Bankumsätzen abgleichen', tab: 'Bankabgleich' },
  expenses: { title: 'Größtes Aufwandskonto auf Einsparpotenzial prüfen', tab: 'DATEV' },
  reserve: { title: 'Voraussichtliche Zahllast für den Abschluss einplanen', tab: 'DATEV' },
} as const;
export type Action = keyof typeof actions;
export type Briefing = { report: BusinessReport; order: Action[] };
/**
 * Identify relevant actions without passing invoice details to the model.
 * @param r - Current business snapshot.
 * @returns Allowlisted task keys in local priority order.
 */
export function priorities(r: BusinessReport): Action[] {
  const signals: Record<Action, boolean> = {
    late: r.overdue > 0,
    notice: r.notices > 0,
    receipts: r.pending > 0,
    drafts: r.drafts > 0,
    cash: r.openCount + r.dueCount > 0,
    expenses: Number(r.tax.expenses[0]?.net) > 0,
    reserve: Number(r.tax.vat) > 0,
  };
  return (Object.keys(actions) as Action[]).filter((key) => signals[key]);
}
