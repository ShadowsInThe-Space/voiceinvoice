import { randomUUID } from 'node:crypto';
import { credit } from './credits';
import { priceInvoice } from '@voiceinvoice/financial-engine';
import { hasConsistentAmounts } from '../pipeline/invoice-amounts';
import { parseGermanDate, parseGermanAmount, parseCSVLine } from '../bank/csv-parser';
import { append, archiveBase, hash, option, original, snapshot, type Tx } from './journal';
import {
  cents,
  outstanding,
  vatGroups,
  revenueAccount,
  type Rate,
  requireThat,
  FinanceError,
  inspect,
  plusDays,
  priced,
  draftStatus,
  openStatus,
  normalize,
  proposal,
  type InvoiceRow,
  type Proposal,
  type Command,
  type State,
  type Doc,
} from './model';
import { recurring, nextPeriod } from './advisors';
import type { Extraction } from './receive';

/**
 * Archive a unique incoming file for review without booking it.
 * @param tx - Active local database transaction.
 * @param state - Consistent local snapshot.
 * @param data - Source data for the operation.
 * @param bytes - Original PDF bytes.
 * @param format - Declared invoice or image format.
 * @returns The pending document ID.
 */
export async function receive(
  tx: Tx,
  state: State,
  data: Extraction,
  bytes: Buffer,
  format: Doc['format']
): Promise<string> {
  const digest = hash(bytes);
  requireThat(
    !state.docs.some((d) => d.digest === digest),
    'Dieses Original ist bereits im Archiv.'
  );
  const doc: Doc = {
    ...archiveBase(randomUUID(), digest, data.fields.issue),
    direction: 'in',
    format,
    ...data,
    state: 'pending',
  };
  await append(tx, doc, 'Eingelesen', '', bytes);
  return doc.id;
}
/**
 * Persist the checked proposal and its line items in the caller's transaction.
 * @param tx - Active local transaction.
 * @param s - Customers of the selected profile.
 * @param p - Validated proposal.
 * @param id - Stable key for the source request.
 * @returns The stored draft ID.
 */
export async function createDraft(tx: Tx, s: State, p: Proposal, id: string): Promise<string> {
  requireThat(
    s.customers.some((c) => c.id === p.customerId),
    'Kunde nicht verfügbar.'
  );
  const { items, ...totals } = priced(p);
  const result = await tx.invoice.create({
    data: {
      ...totals,
      id,
      customerId: p.customerId,
      number: 'RE-' + s.today.slice(0, 4) + '-' + randomUUID().slice(0, 12).toUpperCase(),
      status: 'DRAFT',
      paymentTerms: String(p.terms),
      taxRate: p.rate,
      items: { create: items },
    },
    select: { id: true },
  });
  return result.id;
}
type Issue = Extract<Command, { type: 'issue' }>;
function draftForRelease(s: State, c: Issue | Extract<Command, { type: 'advance' }>): InvoiceRow {
  const i = s.invoices.find((row) => row.id === c.id);
  requireThat(
    i && draftStatus(i.status) && i.version === c.version && !s.docs.some((d) => d.id === i.id),
    'Entwurf wurde geändert oder bereits freigegeben.'
  );
  const net = i.items.reduce((v, r) => v + Math.round(r.total * 100), 0) / 100;
  requireThat(
    i.items.length &&
      i.items.every((r) => r.description.trim() && r.quantity > 0) &&
      i.total > 0 &&
      [19, 7, 0].includes(i.taxRate) &&
      i.subtotal === net &&
      hasConsistentAmounts(i),
    'Positionen und Steuersatz prüfen.'
  );
  requireThat(
    i.party.trim() && i.party !== 'Unbekannter Kunde' && i.number.trim(),
    'Empfänger und Nummer sind erforderlich.'
  );
  return i;
}
async function issue(tx: Tx, s: State, c: Issue, advanceFor?: string): Promise<void> {
  const i = draftForRelease(s, c);
  const net = i.subtotal;
  const rates = c.rates ?? i.items.map(() => i.taxRate as Rate);
  const groups = vatGroups(i.items, rates);
  const tax = groups.reduce((n, g) => n + cents(g.tax), 0);
  const total = (cents(net) + tax) / 100;
  const mixed = groups.length > 1;
  const rate = groups[0].rate;
  const taxRate = mixed ? -1 : rate;
  const previous = s.docs.find(
    (d) => d.kind === 'advance' && d.relatedId === i.id && d.state === 'approved'
  );
  if (previous) {
    requireThat(previous.paid, 'Abschlag zuerst vollständig zuordnen.');
    const advance = s.invoices.find((r) => r.id === previous.id);
    requireThat(
      advance &&
        advance.customerId === i.customerId &&
        !mixed &&
        rate === previous.fields.rate &&
        i.items.some(
          (row) =>
            row.description === 'Abzüglich Abschlag ' + previous.fields.number &&
            row.quantity === 1 &&
            row.total === -previous.fields.net
        ),
      'Kunde, Steuersatz oder Abschlagsposition geändert.'
    );
  }
  const link = advanceFor
    ? { kind: 'advance' as const, relatedId: advanceFor }
    : previous
      ? { kind: 'final' as const, relatedId: previous.id }
      : {};
  const due = plusDays(s.today, c.terms);
  const source = Buffer.from(
    JSON.stringify(
      {
        ...i,
        outstanding: total,
        ...link,
        taxRate,
        taxAmount: tax / 100,
        total,
        lineRates: rates,
        terms: c.terms,
        date: s.today,
        due,
        status: 'PENDING',
      },
      null,
      2
    )
  );
  const doc: Doc = {
    ...archiveBase(i.id, hash(source), s.today),
    ...link,
    lineRates: rates,
    direction: 'out',
    format: 'json',
    fields: {
      party: i.party,
      number: i.number,
      description: i.items[0].description,
      net,
      tax: tax / 100,
      gross: total,
      rate,
      ...(mixed ? { breakdown: groups } : {}),
      issue: s.today,
      due,
      iban: '',
      account: revenueAccount(rate),
    },
    items: i.items.map((r) => r.description.trim() + ' · ' + r.total.toFixed(2) + ' EUR'),
    notes: [],
    state: 'approved',
  };
  await tx.invoice.update({
    where: { id: i.id, status: i.status, updatedAt: new Date(c.version) },
    data: {
      taxRate,
      taxAmount: tax / 100,
      total,
      paymentTerms: String(c.terms),
      issuedAt: new Date(s.today),
      dueAt: new Date(due),
      status: 'PENDING',
    },
  });
  await append(
    tx,
    doc,
    advanceFor
      ? 'Abschlag freigegeben'
      : previous
        ? 'Schlussrechnung freigegeben'
        : 'Ausgang freigegeben',
    previous?.fields.number ?? '',
    source
  );
}
async function advance(tx: Tx, s: State, c: Extract<Command, { type: 'advance' }>): Promise<void> {
  const row = draftForRelease(s, c);
  requireThat(
    c.net < row.subtotal &&
      !s.docs.some((d) => d.kind === 'advance' && d.relatedId === row.id && d.state === 'approved'),
    'Abschlag bereits erstellt oder Betrag zu hoch.'
  );
  const id = await createDraft(
    tx,
    s,
    proposal.parse({
      customerId: row.customerId,
      rate: row.taxRate,
      terms: c.terms,
      items: [
        {
          description: ('Abschlag zu ' + row.number + ' · ' + row.items[0].description).slice(
            0,
            250
          ),
          quantity: 1,
          unitPrice: c.net,
        },
      ],
    }),
    'advance-' + hash(row.id + c.version)
  );
  const next = await snapshot(tx);
  const part = next.invoices.find((i) => i.id === id)!;
  const deduction = {
    description: 'Abzüglich Abschlag ' + part.number,
    quantity: 1,
    unitPrice: -c.net,
    total: -c.net,
  };
  const { total, subtotal, taxAmount } = priceInvoice([...row.items, deduction], row.taxRate);
  requireThat(
    cents(total) + cents(part.total) === cents(row.total),
    'Rundungsdifferenz. Bitte Abschlag um einen Cent ändern.'
  );
  await tx.invoice.update({
    where: { id: row.id, status: row.status, updatedAt: new Date(c.version) },
    data: { total, subtotal, taxAmount, items: { create: deduction } },
  });
  await issue(tx, next, { type: 'issue', id, terms: c.terms, version: part.version }, row.id);
}
async function reconcile(tx: Tx, s: State, id: string, transaction: string): Promise<void> {
  const bank = s.bank.find((b) => b.id === transaction);
  requireThat(bank && bank.matches.includes(id), 'Zahlung nicht mehr offen oder Betrag unpassend.');
  const doc = s.docs.find((d) => d.id === id);
  const amount = Math.abs(bank.amount);
  const invoice = s.invoices.find((i) => i.id === id);
  const remainder = cents(doc ? outstanding(doc) : (invoice?.total ?? 0)) - cents(amount);
  requireThat(remainder >= 0 && (doc || !remainder), 'Zahlungsbetrag unzulässig.');
  if (doc) {
    requireThat(
      bank.amount > 0 === ((doc.direction === 'out') !== (doc.kind === 'credit')),
      'Falsche Zahlungsrichtung.'
    );
  }
  if (!doc || (doc.direction === 'out' && doc.kind !== 'credit')) {
    requireThat(invoice && openStatus(invoice.status), 'Rechnung nicht offen.');
    if (remainder === 0)
      await tx.invoice.update({
        where: { id, status: invoice.status, total: invoice.total, deletedAt: null },
        data: { status: 'PAID', paidAt: new Date(bank.date) },
      });
  }
  await tx.bankTransaction.update({
    where: { id: transaction, reconciled: false, deletedAt: null },
    data: { matchedInvoiceId: id, reconciled: true },
  });
  if (doc)
    await append(
      tx,
      {
        ...doc,
        paid: remainder ? '' : bank.date,
        payments: [...(doc.payments ?? []), { date: bank.date, amount, transaction }],
      },
      remainder ? 'Teilzahlung zugeordnet' : 'Zahlung zugeordnet',
      bank.date + ' · ' + transaction
    );
}
async function importBank(tx: Tx, csv: string): Promise<string> {
  const [header, ...lines] = csv
    .trim()
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim());
  requireThat(
    header && lines.length > 0 && lines.length <= 1000,
    'CSV muss 1 bis 1.000 Umsätze enthalten.'
  );
  const labels = parseCSVLine(header).map(normalize);
  const column = (...values: string[]): number => labels.findIndex((l) => values.includes(l));
  const date = column('datum', 'buchungstag', 'buchungsdatum'),
    amount = column('betrag', 'umsatz'),
    name = column(
      'name',
      'beguenstigterzahlungspflichtiger',
      'begünstigterzahlungspflichtiger',
      'namezahlungsbeteiligter',
      'auftraggeber',
      'zahlungsempfängerin',
      'begünstigterauftraggeber'
    ),
    ref = column('zweck', 'verwendungszweck'),
    currency = column('währung', 'waehrung', 'wkn', 'currency');
  requireThat(
    date >= 0 && amount >= 0 && name >= 0 && ref >= 0,
    'Erwartet werden Datum, Betrag, Name und Verwendungszweck mit Semikolon.'
  );
  let imported = 0;
  for (const line of lines) {
    const row = parseCSVLine(line);
    requireThat(
      row.length === labels.length &&
        row[name] &&
        /^-?(?:\d{1,8}|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(row[amount]) &&
        (currency < 0 || row[currency] === 'EUR'),
      'Ungültige CSV-Zeile oder Fremdwährung. Import abgebrochen.'
    );
    const data = {
      transactionDate: parseGermanDate(row[date]),
      amount: parseGermanAmount(row[amount]),
      counterparty: row[name],
      purpose: row[ref],
      currency: 'EUR',
    };
    if (await tx.bankTransaction.findFirst({ where: { ...data, deletedAt: null } })) continue;
    await tx.bankTransaction.create({ data });
    imported++;
  }
  return (
    imported +
    ' Umsätze übernommen, ' +
    (lines.length - imported) +
    ' identische Zeilen übersprungen.'
  );
}
/**
 * All money-changing actions are explicit, local human commands inside a single transaction.
 * @param tx - Active local database transaction.
 * @param s - Current desktop snapshot.
 * @param c - Validated desktop command.
 * @returns Confirmation of the committed operation.
 */
export async function apply(tx: Tx, s: State, c: Command): Promise<string> {
  switch (c.type) {
    case 'advance':
      await advance(tx, s, c);
      return 'Abschlag freigegeben. Schlussentwurf um den Abschlag gekürzt.';
    case 'credit':
      await credit(tx, s, c);
      return 'Rechnungskorrektur archiviert.';
    case 'issue':
      await issue(tx, s, c);
      return 'Verbindlich freigegeben und archiviert.';
    case 'correct': {
      const doc = s.docs.find((d) => d.id === c.id);
      requireThat(
        doc &&
          doc.kind !== 'advance' &&
          doc.direction === 'out' &&
          doc.state === 'reversed' &&
          !doc.replacement,
        'Storno ohne Korrekturentwurf erforderlich.'
      );
      const bytes = await original(tx, doc.digest);
      const old = JSON.parse(Buffer.from(bytes).toString('utf8')) as InvoiceRow;
      const p = proposal.parse({
        customerId: old.customerId,
        rate: old.lineRates?.[0] ?? old.taxRate,
        terms: old.terms,
        items: old.items.map(({ description, quantity, unitPrice }) => ({
          description,
          quantity,
          unitPrice,
        })),
      });
      const replacement = await createDraft(tx, s, p, 'correct-' + hash(doc.id));
      const row = await tx.invoice.findUniqueOrThrow({
        where: { id: replacement },
        select: { number: true },
      });
      await append(tx, { ...doc, replacement }, 'Korrekturentwurf', row.number);
      return 'Korrekturentwurf angelegt. Änderungen vor der Freigabe prüfen.';
    }
    case 'match':
      await reconcile(tx, s, c.id, c.transaction);
      return 'Zahlung zugeordnet.';
    case 'bank':
      return importBank(tx, c.csv);
    case 'approve':
    case 'reject':
    case 'reverse': {
      const doc = s.docs.find((d) => d.id === c.id);
      requireThat(doc, 'Beleg nicht gefunden.');
      await original(tx, doc.digest);
      if (c.type === 'reverse') {
        requireThat(
          doc.state === 'approved' &&
            !doc.paid &&
            !doc.payments?.length &&
            !doc.credited &&
            doc.kind !== 'credit',
          'Nur offene Buchungen können storniert werden.'
        );
        if (doc.direction === 'out') {
          const row = s.invoices.find((i) => i.id === doc.id);
          requireThat(row && openStatus(row.status), 'Rechnung nicht mehr offen.');
          if (doc.kind === 'advance') {
            const final = s.invoices.find((i) => i.id === doc.relatedId);
            const ref = 'Abzüglich Abschlag ' + doc.fields.number;
            requireThat(
              final && draftStatus(final.status) && final.items.some((r) => r.description === ref),
              'Schlussentwurf fehlt.'
            );
            const { total, taxAmount, subtotal } = priceInvoice(
              final.items.filter((r) => r.description !== ref),
              final.taxRate
            );
            await tx.invoice.update({
              where: { id: final.id, status: final.status },
              data: { total, subtotal, taxAmount, items: { deleteMany: { description: ref } } },
            });
          }
          await tx.invoice.update({
            where: { id: doc.id, status: row.status },
            data: { status: 'CANCELLED' },
          });
        }
        await append(tx, { ...doc, state: 'reversed', reversed: s.today }, 'Storno', c.reason);
        return 'Storniert. Das Original bleibt erhalten.';
      }
      requireThat(doc.state === 'pending', 'Beleg bereits bearbeitet.');
      if (c.type === 'reject') {
        await append(tx, { ...doc, state: 'rejected' }, 'Verworfen', c.reason);
        return 'Beleg verworfen und archiviert.';
      }
      requireThat(
        !doc.fields.breakdown ||
          JSON.stringify(doc.fields.breakdown) === JSON.stringify(c.fields.breakdown),
        'Steuergruppen des Originals prüfen.'
      );
      const { errors, warnings } = inspect(c.fields, s.docs, c.id);
      requireThat(!errors.length, errors.join(' '));
      requireThat(
        c.acceptWarnings || !(warnings.length + doc.notes.length),
        'Bitte alle Hinweise prüfen und bestätigen.'
      );
      const keep = archiveBase(c.id, doc.digest, c.fields.issue).keep;
      await append(
        tx,
        { ...doc, keep: keep > doc.keep ? keep : doc.keep, state: 'approved', fields: c.fields },
        'Eingang freigegeben',
        JSON.stringify(doc.fields) === JSON.stringify(c.fields) ? '' : 'Angaben manuell berichtigt'
      );
      return 'Beleg freigegeben.';
    }
    case 'saveProfile':
      requireThat(
        s.customers.some((row) => row.id === c.profile.customerId),
        'Kunde fehlt.'
      );
      await option(tx, 'profile:' + c.profile.customerId, JSON.stringify(c.profile));
      return 'Kundenwissen lokal freigegeben.';
    case 'forget': {
      const id = 'profile:' + c.customerId;
      await tx.$executeRaw`DELETE FROM FinanceOption WHERE id=${id}`;
      return 'Kundenprofil entfernt.';
    }
    case 'contract': {
      const p = c.agreement;
      requireThat(
        s.customers.some((row) => row.id === p.customerId),
        'Kunde fehlt.'
      );
      if (p.id) {
        const old = s.contracts.find((row) => row.id === p.id);
        requireThat(
          old && old.customerId === p.customerId && old.start === p.start && old.cycle === p.cycle,
          'Laufzeit und Kunde sind fest. Bei Wechsel neuen Vertrag anlegen.'
        );
      }
      const id = p.id ?? randomUUID();
      await option(tx, 'contract:' + id, JSON.stringify({ ...p, id }));
      return 'Vertrag gespeichert.';
    }
    case 'bill': {
      const plan = s.contracts.find((p) => p.id === c.id);
      requireThat(
        plan &&
          hash(JSON.stringify(plan)) === c.version &&
          nextPeriod(plan, s.periods) === c.period &&
          c.period <= s.today,
        'Vertrag geändert oder Zeitraum nicht fällig.'
      );
      const key = c.id + ':' + c.period;
      const id = await createDraft(
        tx,
        s,
        recurring(plan, c.period, c.quantity),
        'rec-' + hash(key)
      );
      await option(tx, 'bill:' + key, id);
      return 'Vertragsentwurf gespeichert.';
    }
    case 'draft':
      await createDraft(tx, s, c.proposal, 'assistant-' + c.request);
      return 'Vorschlag als Entwurf gespeichert.';
    case 'verify':
      for (const doc of s.docs) {
        await original(tx, doc.digest);
        for (const file of doc.exports ?? []) await original(tx, file.digest);
      }
      return 'Journal und ' + s.docs.length + ' Originale stimmen mit ihren Prüfsummen überein.';
    default:
      throw new FinanceError('Unbekannter Vorgang.');
  }
}
