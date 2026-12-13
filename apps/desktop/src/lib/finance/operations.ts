import { randomUUID } from 'node:crypto';
import { hasConsistentAmounts } from '../pipeline/invoice-amounts';
import { parseGermanDate, parseGermanAmount, parseCSVLine } from '../bank/csv-parser';
import { append, archiveBase, hash, option, original, type Tx } from './journal';
import {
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
async function createDraft(tx: Tx, s: State, p: Proposal, id: string): Promise<string> {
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
async function issue(tx: Tx, s: State, c: Extract<Command, { type: 'issue' }>): Promise<void> {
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
  const due = plusDays(s.today, c.terms);
  const source = Buffer.from(
    JSON.stringify({ ...i, terms: c.terms, date: s.today, due, status: 'PENDING' }, null, 2)
  );
  const doc: Doc = {
    ...archiveBase(i.id, hash(source), s.today),
    direction: 'out',
    format: 'json',
    fields: {
      party: i.party,
      number: i.number,
      description: i.items[0].description,
      net,
      tax: i.taxAmount,
      gross: i.total,
      rate: i.taxRate as 0 | 7 | 19,
      issue: s.today,
      due,
      iban: '',
      account: i.taxRate === 19 ? '8400' : i.taxRate === 7 ? '8300' : '8200',
    },
    items: i.items.map((r) => r.description.trim() + ' · ' + r.total.toFixed(2) + ' EUR'),
    notes: [],
    state: 'approved',
  };
  await tx.invoice.update({
    where: { id: i.id, status: i.status, updatedAt: new Date(c.version) },
    data: {
      paymentTerms: String(c.terms),
      issuedAt: new Date(s.today),
      dueAt: new Date(due),
      status: 'PENDING',
    },
  });
  await append(tx, doc, 'Ausgang freigegeben', '', source);
}
async function reconcile(tx: Tx, s: State, id: string, transaction: string): Promise<void> {
  const bank = s.bank.find((b) => b.id === transaction);
  requireThat(bank && bank.matches.includes(id), 'Zahlung nicht mehr offen oder Betrag unpassend.');
  const doc = s.docs.find((d) => d.id === id);
  if (bank.amount > 0) {
    const invoice = s.invoices.find((i) => i.id === id);
    requireThat(invoice && openStatus(invoice.status), 'Rechnung nicht offen.');
    await tx.invoice.update({
      where: { id, status: invoice.status, total: bank.amount },
      data: { status: 'PAID', paidAt: new Date(bank.date) },
    });
  } else
    requireThat(
      doc && doc.direction === 'in' && !doc.paid && doc.state === 'approved',
      'Unbekannter Beleg.'
    );
  await tx.bankTransaction.update({
    where: { id: transaction, reconciled: false, deletedAt: null },
    data: { matchedInvoiceId: id, reconciled: true },
  });
  if (doc)
    await append(
      tx,
      { ...doc, paid: bank.date },
      'Zahlung zugeordnet',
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
    case 'issue':
      await issue(tx, s, c);
      return 'Verbindlich freigegeben und archiviert.';
    case 'correct': {
      const doc = s.docs.find((d) => d.id === c.id);
      requireThat(
        doc && doc.direction === 'out' && doc.state === 'reversed' && !doc.replacement,
        'Storno ohne Korrekturentwurf erforderlich.'
      );
      const bytes = await original(tx, doc.digest);
      const old = JSON.parse(Buffer.from(bytes).toString('utf8')) as InvoiceRow;
      const p = proposal.parse({
        customerId: old.customerId,
        rate: old.taxRate,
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
          doc.state === 'approved' && !doc.paid,
          'Nur offene Buchungen können storniert werden.'
        );
        if (doc.direction === 'out') {
          const row = s.invoices.find((i) => i.id === doc.id);
          requireThat(row && openStatus(row.status), 'Rechnung nicht mehr offen.');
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
