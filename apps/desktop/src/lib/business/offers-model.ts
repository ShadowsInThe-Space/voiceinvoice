import { z } from 'zod';
import { day, item, proposal, cents, type Proposal } from '../finance/model';

const label = z.string().trim().min(1).max(125);
const money = z.number().positive().max(999999).multipleOf(0.01);
const minutes = z.int().min(1).max(1440);
const id = z.uuid();
const offerTerms = proposal.extend({
  issuer: z.string().trim().min(1).max(500),
  validUntil: day,
  note: z.string().trim().max(1200),
});
export const suggestions = z.strictObject({
  items: z
    .array(item.extend({ unitPrice: money }))
    .min(1)
    .max(30),
});
const project = proposal.pick({ customerId: true, rate: true, terms: true }).extend({
  id,
  name: z.string().trim().min(1).max(65),
  hourlyRate: money,
});
export const order = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('suggest'), text: z.string().trim().min(1).max(6000) }),
  z.strictObject({ type: z.literal('issue'), id, offer: offerTerms, previous: id.optional() }),
  z.strictObject({ type: z.literal('accept'), id, version: z.int().positive() }),
  z.strictObject({ type: z.literal('convert'), id }),
  z.strictObject({ type: z.literal('project'), project }),
  z.strictObject({
    type: z.literal('record'),
    id,
    projectId: id,
    description: label,
    date: day,
    minutes,
  }),
  z.strictObject({ type: z.literal('start'), id, projectId: id, description: label }),
  z.strictObject({ type: z.literal('stop'), id }),
  z.strictObject({ type: z.literal('discardTimer'), id }),
  z.strictObject({ type: z.literal('remove'), id }),
  z.strictObject({ type: z.literal('bill'), projectId: id, ids: z.array(id).min(1).max(100) }),
]);

export type Order = z.infer<typeof order>;
export type Terms = z.infer<typeof offerTerms>;
export type Project = z.infer<typeof project>;
export type Offer = Omit<Terms, 'items'> & {
  items: (Proposal['items'][number] & { total: number })[];
  id: string;
  number: string;
  party: string;
  address?: string;
  issued: string;
  version: number;
  previous?: string;
  subtotal: number;
  taxAmount: number;
  total: number;
  status: 'issued' | 'accepted' | 'replaced' | 'invoiced';
  acceptedAt?: string;
  acceptedVia?: 'manual' | 'portal';
  invoiceId?: string;
};
export type Timer = {
  id: string;
  projectId: string;
  description: string;
  date: string;
  startedAt: number;
};
export type TimeEntry = Omit<Timer, 'startedAt'> & { minutes: number; invoiceId?: string };
export type Register = {
  offers: Offer[];
  projects: Project[];
  entries: TimeEntry[];
  timer?: Timer;
};
export type Reply = {
  error?: string;
  register?: Register;
  items?: Proposal['items'];
  invoiceId?: string;
};

/**
 * Price each entry once in integer cents. Preserve minutes in the description so one
 * minute at a high hourly rate never becomes a rounded fractional quantity.
 * @param p - Project with hourly price and tax terms.
 * @param entries - Selected time records for that project.
 * @returns Invoice lines with a fixed amount per record.
 */
export function timeProposal(p: Project, entries: TimeEntry[]): Proposal {
  return {
    customerId: p.customerId,
    rate: p.rate,
    terms: p.terms,
    items: entries.map((e) => ({
      description:
        p.name +
        ' · ' +
        e.date +
        ' · ' +
        e.description +
        ' · ' +
        e.minutes +
        ' Min. zu ' +
        p.hourlyRate.toFixed(2).replace('.', ',') +
        ' EUR/h',
      quantity: 1,
      unitPrice: Math.round((cents(p.hourlyRate) * e.minutes) / 60) / 100,
    })),
  };
}

const words: Record<string, number> = {
  eine: 1,
  ein: 1,
  einer: 1,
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
  anderthalb: 1.5,
  eineinhalb: 1.5,
  halbe: 0.5,
};
const duration = new RegExp(
  '(?:^|\\s)(?:eine\\s+(?=halbe))?(\\d+(?:[.,]\\d+)?|' +
    Object.keys(words).join('|') +
    ')\\s*(stunden?|std\\.?|h|minuten?|min\\.?)\\b',
  'giu'
);
/**
 * Locally extract one unambiguous date-free duration and leave the rest editable.
 * @param text - German notes or speech transcript.
 * @returns Suggested duration and description, or undefined for ambiguous input.
 */
export function spokenTime(text: string): { minutes: number; description: string } | undefined {
  const parts = [...text.matchAll(duration)];
  if (!parts.length || parts.length > 2) return;
  const isHours = (s: string): boolean => /^(st|h)/i.test(s);
  if (parts.length === 2 && (!isHours(parts[0][2]) || isHours(parts[1][2]))) return;
  let amount = 0;
  for (const [, value, unit] of parts) {
    const number = words[value.toLowerCase()] ?? Number(value.replace(',', '.'));
    if (!isHours(unit) && parts.length === 2 && number >= 60) return;
    amount += number * (isHours(unit) ? 60 : 1);
  }
  if (
    !minutes.safeParse(Math.round(amount)).success ||
    Math.abs(amount - Math.round(amount)) > 1e-8
  )
    return;
  const description = text
    .replace(duration, ' ')
    .replace(/^[\s,.:;-]*(?:und\s+|für\s+)?/iu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { minutes: Math.round(amount), description };
}
