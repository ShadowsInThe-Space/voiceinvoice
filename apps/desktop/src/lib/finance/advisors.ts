import type { Agent } from '@voiceinvoice/agent-control';
import { calculateInvoice } from '@voiceinvoice/financial-engine';
import { z } from 'zod';
import {
  cents,
  outstanding,
  eur,
  plusDays,
  openStatus,
  draftStatus,
  inspect,
  requireThat,
  proposal,
  priced,
  type Advice,
  type State,
  type Answer,
  type Contract,
  type Proposal,
} from './model';

export const roles = {
  invoices: { name: 'Rechnungsagent', scope: 'finance:calculate' },
  reminders: { name: 'Mahnagent', scope: 'invoices:lookup' },
  liquidity: { name: 'Liquiditätsagent', scope: 'finance:calculate' },
  receipts: { name: 'Belegagent', scope: 'text' },
  check: { name: 'Prüfagent', scope: 'invoices:lookup' },
  closing: { name: 'Steuerberater-Agent', scope: 'finance:calculate' },
  conversation: { name: 'Finanzdialog', scope: 'chat' },
} as const;
export type Role = keyof typeof roles;
export const agent = (role: Role): Agent => ({
  actor: 'finance-' + role,
  scopes: [roles[role].scope],
});
export const roleKeys = Object.keys(roles) as Role[];

/**
 * Always calculate from the initial billing day to avoid drift after February.
 * @param plan - Customer agreement.
 * @param used - Previously billed period keys.
 * @returns The earliest unbilled date, or an empty string after the contract ends.
 */
export function nextPeriod(plan: Contract, used: string[]): string {
  if (!plan.active) return '';
  const anchor = Number(plan.start.slice(-2));
  const date = new Date(plan.start);
  date.setUTCDate(1);
  const paid = new Set(used);
  for (let i = 0; i < 2400; i++) {
    const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    const period = date.toISOString().slice(0, 8) + String(Math.min(last, anchor)).padStart(2, '0');
    if (plan.end && period > plan.end) return '';
    if (!paid.has(plan.id + ':' + period)) return period;
    date.setUTCMonth(date.getUTCMonth() + plan.cycle);
  }
  return '';
}
/**
 * Apply the price effective on the billing date and any measured usage.
 * @param plan - Customer agreement.
 * @param period - Billing date.
 * @param quantity - Measured usage for the period.
 * @returns An uncommitted proposal for one billing period.
 */
export function recurring(plan: Contract, period: string, quantity: number): Proposal {
  const unitPrice = plan.priceFrom && period >= plan.priceFrom ? plan.newPrice : plan.price;
  return proposal.parse({
    customerId: plan.customerId,
    terms: plan.terms,
    rate: plan.rate,
    items: [
      {
        description: plan.service + ' · ' + period,
        quantity: plan.usage ? quantity : plan.quantity,
        unitPrice,
      },
    ],
  });
}
/**
 * Compute balances in cents including reversals in their booking month.
 * @param s - Current desktop snapshot.
 * @param month - Booking month in YYYY-MM format.
 * @returns Open items and signed totals for the requested period.
 */
export function summary(
  s: State,
  month = s.today.slice(0, 7)
): {
  open: State['invoices'];
  unpaid: State['docs'];
  vat: number;
  count: number;
  incoming: number;
  outgoing: number;
} {
  const open = s.invoices.filter((inv) => openStatus(inv.status));
  const unpaid = s.docs.filter(
    (d) => d.direction === 'in' && d.kind !== 'credit' && d.state === 'approved' && !d.paid
  );
  let incoming = 0,
    outgoing = 0,
    vat = 0,
    count = 0;
  for (const d of s.docs) {
    if (!['approved', 'reversed'].includes(d.state)) continue;
    const sign =
      (d.kind === 'credit' ? -1 : 1) *
      (Number(d.fields.issue.startsWith(month)) - Number(d.reversed.startsWith(month)));
    if (!sign) continue;
    if (d.direction === 'out') outgoing += sign * cents(d.fields.gross);
    else incoming += sign * cents(d.fields.gross);
    vat += sign * cents(d.fields.tax) * (d.direction === 'out' ? 1 : -1);
    count++;
  }
  return {
    open,
    unpaid,
    vat: vat / 100,
    count,
    incoming: incoming / 100,
    outgoing: outgoing / 100,
  };
}
/**
 * Generate deterministic suggestions without performing financial actions.
 * @param role - Authorized finance task.
 * @param s - Current desktop snapshot.
 * @returns Human-readable suggestions for the selected role.
 */
export function analyze(role: Exclude<Role, 'conversation'>, s: State): Advice {
  const { open, unpaid, vat, incoming, outgoing } = summary(s);
  const lines: string[] = [];
  switch (role) {
    case 'invoices':
      for (const p of s.contracts) {
        const due = nextPeriod(p, s.periods);
        if (due && due <= s.today)
          lines.push(
            p.service +
              ' · Abrechnung fällig am ' +
              due +
              (p.usage
                ? ' · Verbrauch eingeben'
                : ' · ' + eur(priced(recurring(p, due, p.quantity)).total))
          );
        if (p.active && p.end && p.end >= s.today)
          lines.push(p.service + ' · Kündigungsfrist ' + plusDays(p.end, -p.notice));
      }
      lines.push(s.invoices.filter((i) => draftStatus(i.status)).length + ' Entwürfe zur Freigabe');
      break;
    case 'reminders':
      for (const i of open.filter((i) => i.due && i.due < s.today))
        lines.push(
          'Entwurf für ' +
            i.party +
            ' · Guten Tag, für Rechnung ' +
            i.number +
            ' vom ' +
            i.date +
            ' ist der Betrag von ' +
            eur(i.outstanding ?? i.total) +
            ' seit ' +
            i.due +
            ' offen. Bitte prüfen Sie den Zahlungseingang. Vielen Dank.'
        );
      break;
    case 'liquidity':
      for (const days of [30, 60, 90]) {
        const until = plusDays(s.today, days);
        const refunds = s.docs.filter(
          (d) => d.kind === 'credit' && d.state === 'approved' && !d.paid && d.fields.due <= until
        );
        const plus =
          open
            .filter((i) => i.due && i.due <= until)
            .reduce((a, r) => a + cents(r.outstanding ?? r.total), 0) +
          refunds
            .filter((r) => r.direction === 'in')
            .reduce((n, r) => n + cents(outstanding(r)), 0);
        const minus =
          unpaid
            .filter((i) => i.fields.due <= until)
            .reduce((a, r) => a + cents(outstanding(r)), 0) +
          refunds
            .filter((r) => r.direction === 'out')
            .reduce((n, r) => n + cents(outstanding(r)), 0);
        lines.push(
          days +
            ' Tage · erwarteter Saldo ' +
            eur((plus - minus) / 100) +
            ' aus ' +
            eur(plus / 100) +
            ' Einnahmen und ' +
            eur(minus / 100) +
            ' Ausgaben'
        );
      }
      if (open.some((i) => !i.due)) lines.push('Posten ohne Fälligkeit sind nicht eingerechnet.');
      break;
    case 'receipts':
      for (const d of s.docs.filter((d) => d.state === 'pending'))
        lines.push(
          (d.fields.party || 'Unbekannt') +
            ' · ' +
            d.fields.description +
            ' · Konto ' +
            d.fields.account +
            ' prüfen'
        );
      break;
    case 'check':
      for (const d of s.docs.filter((d) => d.state === 'pending')) {
        const { errors, warnings } = inspect(d.fields, s.docs, d.id);
        for (const note of [...errors, ...warnings, ...d.notes])
          lines.push(d.fields.number + ' · ' + note);
      }
      for (const i of s.invoices.filter(
        (i) =>
          draftStatus(i.status) && (!i.items.length || !i.total || i.party === 'Unbekannter Kunde')
      ))
        lines.push(i.number + ' · unvollständiger Entwurf');
      if (s.bank.some((b) => b.matches.length > 1))
        lines.push('Mehrdeutige Banktreffer manuell prüfen.');
      break;
    case 'closing':
      lines.push(
        s.today.slice(0, 7) +
          ' · gebuchter Bruttoumsatz ' +
          eur(outgoing) +
          ' · Eingangsbelege ' +
          eur(incoming),
        'USt.-Schätzung nach Belegdatum ' + eur(vat) + ' vor Prüfung des Vorsteuerabzugs',
        s.bank.length +
          ' Bankumsätze offen · ' +
          s.docs.filter((d) => d.state === 'pending').length +
          ' Belege ungeprüft'
      );
  }
  return { name: roles[role].name, lines };
}
export const intent = z.strictObject({
  action: z.enum(['open', 'vat', 'repeat', 'usual', 'cash', 'unknown']),
  customer: z.string().max(200).optional(),
  quantity: z.number().positive().max(99999).optional(),
});
type Intent = z.infer<typeof intent>;
const words: Record<string, number> = {
  eins: 1,
  zwei: 2,
  drei: 3,
  vier: 4,
  fünf: 5,
  sechs: 6,
  sieben: 7,
  acht: 8,
  neun: 9,
  zehn: 10,
  elf: 11,
  zwölf: 12,
};
/**
 * Recognize supported German queries without a model.
 * @param question - Original operator request.
 * @returns A recognized intent or an explicit unknown action.
 */
export function parseQuestion(question: string): Intent {
  const q = question.toLowerCase();
  if (/umsatzsteuer|mehrwertsteuer|ust\b|mwst/.test(q)) return { action: 'vat' };
  if (/offen|nicht bezahlt|unbezahlt|ausstehend/.test(q)) return { action: 'open' };
  if (/liquid|saldo|cashflow/.test(q)) return { action: 'cash' };
  if (/rechnung|entwurf/.test(q)) {
    const m = q.match(
      /(\d+(?:[,.]\d+)?|eins|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|elf|zwölf)\s*(?:stunden?|std\b|statt|stück)/
    );
    return intent.parse({
      action: /üblich|standard|wie immer/.test(q) ? 'usual' : 'repeat',
      ...(m ? { quantity: words[m[1]] ?? Number(m[1].replace(',', '.')) } : {}),
    });
  }
  return { action: 'unknown' };
}
/**
 * Resolve a request against local data and return a read-only answer or a proposal.
 * @param state - Consistent local snapshot.
 * @param question - Original operator request.
 * @param input - Validated intent without computed amounts.
 * @returns A message with an optional draft proposal.
 */
export function answer(state: State, question: string, input: Intent): Answer {
  const { open, vat } = summary(state);
  if (input.action === 'open')
    return {
      message:
        open
          .map((i) => i.party + ' · ' + i.number + ' · ' + eur(i.outstanding ?? i.total))
          .join('\n') || 'Keine offenen Ausgangsrechnungen.',
    };
  if (input.action === 'vat')
    return {
      message:
        'Schätzung ' +
        state.today.slice(0, 7) +
        ' nach gebuchten Belegen und vor Prüfung des Vorsteuerabzugs · ' +
        eur(vat),
    };
  if (input.action === 'cash') return { message: analyze('liquidity', state).lines.join('\n') };
  requireThat(
    input.action !== 'unknown',
    'Frage nach offenen Rechnungen, Umsatzsteuer, Liquidität oder einer Folgerechnung.'
  );
  // The model must never introduce a customer absent from the user's own words.
  const tokens = (value: string): string[] =>
    value.toLocaleLowerCase('de-DE').match(/[\p{L}\d]+/gu) ?? [];
  const query = tokens(question);
  const full = state.customers.filter((c) => {
    const name = tokens(c.name);
    return name.length && (' ' + query.join(' ') + ' ').includes(' ' + name.join(' ') + ' ');
  });
  const candidates = full.length
    ? full
    : state.customers.filter((c) =>
        tokens(c.name).some(
          (word) =>
            word.length >= 4 &&
            !['gmbh', 'eurl', 'gbr', 'ug'].includes(word) &&
            query.includes(word)
        )
      );
  requireThat(candidates.length === 1, 'Bitte einen eindeutigen Kundennamen nennen.');
  const customer = candidates[0];
  const pref = state.profiles.find((p) => p.customerId === customer.id);
  let data: Proposal;
  if (input.action === 'usual') {
    requireThat(pref, 'Zuerst ein Kundenprofil freigeben.');
    const quantity = input.quantity ?? pref.quantity;
    const description = [pref.service, pref.phrase].filter(Boolean).join(' · ');
    const result = calculateInvoice({
      currency: 'EUR',
      taxRate: String(pref.rate) as '19' | '7' | '0',
      items: [
        {
          description,
          quantity: String(quantity),
          unitPrice: String(pref.price),
          discountPercent: String(pref.discount),
        },
      ],
    });
    const items = [{ description, quantity, unitPrice: pref.price }];
    if (Number(result.items[0].discount))
      items.push({
        description: 'Rabatt ' + pref.discount + ' %',
        quantity: 1,
        unitPrice: -Number(result.items[0].discount),
      });
    data = { customerId: customer.id, items, rate: pref.rate, terms: pref.terms };
  } else {
    const prev = plusDays(state.today.slice(0, 8) + '01', -1).slice(0, 7);
    const last = state.invoices
      .filter(
        (i) =>
          i.customerId === customer.id &&
          (openStatus(i.status) || i.status === 'PAID') &&
          (!/(?:letzte[nrms]?|vorige[nrms]?)\s+monat|vormonat/i.test(question) ||
            i.date.startsWith(prev))
      )
      .sort((a, b) => b.date.localeCompare(a.date))[0];
    requireThat(
      last?.taxRate !== -1 && !state.docs.find((d) => d.id === last?.id)?.kind,
      'Gemischte Sätze und Abschläge bitte einzeln erfassen.'
    );
    requireThat(last, 'Keine passende freigegebene Rechnung gefunden.');
    requireThat(
      !input.quantity || last.items.length === 1,
      'Mehrere Positionen. Menge im Entwurf einzeln ändern.'
    );
    data = proposal.parse({
      customerId: customer.id,
      terms: pref?.terms ?? 30,
      rate: last.taxRate,
      items: last.items.map(({ description, quantity, unitPrice }) => ({
        description,
        quantity: input.quantity ?? quantity,
        unitPrice,
      })),
    });
  }
  return {
    message: customer.name + ' · Vorschlag über ' + eur(priced(data).total),
    proposal: data,
  };
}
