// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, beforeEach, afterEach, expect, it, vi } from 'vitest';
import { sample } from '../export/fixture';
import { prepareInvoice } from '../../src/lib/export/einvoice/invoice';
import { cii } from '../../src/lib/export/einvoice/cii';
import { zugferd } from '../../src/lib/export/einvoice/zugferd';
import { inspect, today, command, type Command } from '../../src/lib/finance/model';
import { readXml, attachment } from '../../src/lib/finance/receive';
import { nextPeriod, analyze, parseQuestion, answer } from '../../src/lib/finance/advisors';
import { datev } from '../../src/lib/finance/datev';
const temp = mkdtempSync(join(tmpdir(), 'finance-profile-'));
const url = 'file:' + join(temp, 'local.db');
let api: typeof import('../../src/lib/finance/service');
let db: typeof import('../../src/lib/server/prisma').prisma;
const run = (input: Command): ReturnType<typeof api.execute> => api.execute(command.parse(input));
const xml = Buffer.from(cii(prepareInvoice(sample), 'xrechnung'));
const settings = {
  month: '2027-01',
  client: '123',
  advisor: '1234',
  debtor: '10000',
  creditor: '70000',
};
beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', url);
  writeFileSync(join(temp, 'local.db'), '');
  execFileSync(
    process.execPath,
    [createRequire(import.meta.url).resolve('prisma'), 'db', 'push', '--skip-generate'],
    { env: { ...process.env, DATABASE_URL: url } }
  );
  api = await import('../../src/lib/finance/service');
  db = (await import('../../src/lib/server/prisma')).prisma;
}, 30000);
beforeEach(async () => {
  const [file] = await db.$queryRaw<{ file: string }[]>`PRAGMA database_list`;
  if (file.file !== join(temp, 'local.db'))
    throw new Error('Tests require the dedicated temporary database');
  await db.$transaction([
    db.bankTransaction.deleteMany(),
    db.invoiceItem.deleteMany(),
    db.invoice.deleteMany(),
    db.customer.deleteMany(),
    db.agentControl.deleteMany(),
    db.financeOption.deleteMany(),
    db.financeSource.deleteMany(),
    db.financeLog.deleteMany(),
  ]);
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  await db?.$disconnect();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(temp, { recursive: true, force: true });
});
it('reads both actual export formats without a provider and rejects malformed document structures', async () => {
  const original = readXml(xml);
  expect(original.fields).toMatchObject({
    gross: 119,
    net: 100,
    tax: 19,
    rate: 19,
    issue: sample.issue,
  });
  expect(original.items).toHaveLength(3);
  const pdf = await zugferd(
    prepareInvoice(sample),
    readFileSync('public/einvoice/NotoSans-Latin.ttf'),
    readFileSync('public/einvoice/srgb.icc')
  );
  const embedded = await attachment(Buffer.from(pdf));
  expect(readXml(embedded!)).toEqual(original);
  for (const broken of [
    '<!DOCTYPE Invoice><Invoice/>',
    '<Invoice/>',
    xml.toString().replace('>EUR<', '>USD<'),
    xml.toString().replace('>380<', '>381<'),
    xml
      .toString()
      .replace('119.00', '55.12')
      .replace('DuePayableAmount>119.00', 'DuePayableAmount>70.00'),
  ])
    expect(() => readXml(Buffer.from(broken))).toThrow();
});
it('reads UBL and detects totals and account changes before acceptance', () => {
  const data = readXml(
    Buffer.from(
      '<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"><ID>IN-9</ID><IssueDate>2026-12-01</IssueDate><InvoiceTypeCode>380</InvoiceTypeCode><DocumentCurrencyCode>EUR</DocumentCurrencyCode><AccountingSupplierParty><Party><PartyLegalEntity><RegistrationName>Testfall KG</RegistrationName></PartyLegalEntity></Party></AccountingSupplierParty><TaxTotal><TaxAmount>7</TaxAmount><TaxSubtotal><TaxCategory><Percent>7</Percent></TaxCategory></TaxSubtotal></TaxTotal><LegalMonetaryTotal><TaxExclusiveAmount>100</TaxExclusiveAmount><TaxInclusiveAmount>107</TaxInclusiveAmount></LegalMonetaryTotal><InvoiceLine><LineExtensionAmount>100</LineExtensionAmount><Item><Name>Papier</Name></Item></InvoiceLine></Invoice>'
    )
  );
  expect(data.fields.account).toBe('4930');
  expect(inspect({ ...data.fields, gross: 108, iban: 'bad' }, []).errors).toHaveLength(2);
  expect(data.notes).toContain('Fälligkeit fehlt. Datum prüfen.');
  expect(data.notes).toContain('Name des Rechnungsempfängers fehlt.');
});
it('archives the original, enforces approval, checks duplicate identity and posts only approved values', async () => {
  const input = {
    type: 'import',
    file: xml.toString('base64'),
    format: 'xml',
    vision: false,
  } as const;
  const { selected: id } = await run(input);
  const d = (await api.load()).docs[0];
  expect(id).toBe(d.id);
  expect(Buffer.from((await api.download(d.id)).bytes)).toEqual(xml);
  await expect(run(input)).rejects.toThrow('bereits');
  expect(() => datev([d], settings)).toThrow('Keine');
  const f = { ...d.fields, party: '=Beispiel GmbH' };
  const approve = { type: 'approve', id: d.id, fields: f, acceptWarnings: true } as const;
  await expect(run({ ...approve, fields: { ...f, net: 999 } })).rejects.toThrow('Netto');
  await run(approve);
  await expect(run(approve)).rejects.toThrow();
  const s = await api.load();
  expect(inspect(f, s.docs).errors[0]).toContain('Doppelte');
  expect(
    inspect({ ...f, number: 'TEST-2', iban: 'DE89370400440532013000' }, s.docs).warnings.join()
  ).toContain('Bankverbindung');
  expect(s.history.map((h) => h.action)).toEqual(['Eingang freigegeben', 'Eingelesen']);
  const content = datev(s.docs, settings).toString('latin1');
  const [head, titles, row] = content.split('\r\n');
  expect(head).toContain('"EXTF";700;21;"Buchungsstapel";13');
  expect(row).toContain('119,00;"H";"EUR";;;;70000;');
  expect(row.split(';')).toHaveLength(titles.split(';').length);
  expect(titles.split(';')).toHaveLength(125);
  expect(row).not.toContain('=Beispiel');
  expect(content).not.toContain('DE36');
  expect(await run({ type: 'verify' })).toHaveProperty('message');
});
it('keeps preferences local, computes discounted offers and only creates one draft per request', async () => {
  const customer = await db.customer.create({ data: { name: 'Müller Testwerk' } });
  const customerId = customer.id;
  const profile = {
    customerId,
    approved: true,
    discount: 10,
    quantity: 2,
    price: 80,
    terms: 14,
    service: 'Beratung',
    phrase: 'laut Angebot',
    offer: 'ANG-0001',
    rate: 19,
  } as const;
  await run({ type: 'saveProfile', profile });
  const { answer: response } = await run({
    type: 'ask',
    question: 'Mach die übliche Rechnung für Müller',
    model: false,
  });
  expect(response?.message).toContain('171,36');
  const draft = {
    type: 'draft',
    proposal: response!.proposal!,
    request: response!.request!,
  } as const;
  await run(draft);
  await expect(run(draft)).rejects.toThrow();
  const s = await api.load();
  const invoice = s.invoices[0];
  expect(() =>
    answer(s, 'Rechnung für Testwerkstatt', { action: 'usual', customer: customer.name })
  ).toThrow('Kundennamen');
  expect(() => answer(s, 'Rechnung für Müllerhausen', { action: 'usual' })).toThrow('Kundennamen');
  expect(invoice.total).toBe(171.36);
  expect(invoice.status).toBe('DRAFT');
  const issue = { type: 'issue', id: invoice.id, version: invoice.version, terms: 14 } as const;
  await expect(run({ ...issue, version: 'changed' })).rejects.toThrow();
  await run(issue);
  await expect(run(issue)).rejects.toThrow();
  expect((await api.load()).invoices[0].status).toBe('PENDING');
  expect(
    (await run({ type: 'ask', model: false, question: 'Wer hat noch nicht bezahlt?' })).answer
      ?.message
  ).toContain(customer.name);
  const cancelled = { type: 'reverse', id: invoice.id, reason: 'Falsche Position' } as const;
  await run(cancelled);
  await expect(run(cancelled)).rejects.toThrow();
  const reversed = await api.load();
  expect(reversed.invoices[0].status).toBe('CANCELLED');
  expect(
    datev(reversed.docs, { ...settings, month: today().slice(0, 7) }).toString('latin1')
  ).toContain('Storno');
  const correct = { type: 'correct', id: invoice.id } as const;
  await run(correct);
  await expect(run(correct)).rejects.toThrow();
  const after = await api.load();
  expect(after.invoices.find((row) => row.id === after.docs[0].replacement)).toMatchObject({
    status: 'DRAFT',
    total: invoice.total,
    customerId,
  });
  await run({ type: 'forget', customerId });
  expect((await api.load()).profiles).toEqual([]);
});
it('calculates usage and effective price once for each period, including end-of-month boundaries', async () => {
  const { id: customerId } = await db.customer.create({ data: { name: 'Müller Testwerk' } });
  const { selected } = await run({
    type: 'import',
    file: xml.toString('base64'),
    format: 'xml',
    vision: false,
  });
  await run({ type: 'approve', id: selected!, fields: readXml(xml).fields, acceptWarnings: true });
  const agreement = {
    customerId,
    service: 'Wartung',
    price: 50,
    newPrice: 80,
    start: '2024-01-31',
    end: '2024-04-30',
    priceFrom: '2024-02-01',
    cycle: 1,
    usage: true,
    quantity: 1,
    terms: 10,
    notice: 30,
    rate: 19,
    active: true,
  } as const;
  await run({ type: 'contract', agreement });
  const current = await api.load(),
    plan = current.contracts[0];
  const bill = {
    type: 'bill',
    id: plan.id,
    quantity: 2,
    period: plan.start,
    version: current.versions[plan.id],
  } as const;
  await run(bill);
  await expect(run(bill)).rejects.toThrow();
  expect(nextPeriod(plan, (await api.load()).periods)).toBe('2024-02-29');
  await run({ ...bill, period: '2024-02-29' });
  const latest = await api.load();
  expect(nextPeriod(plan, latest.periods)).toBe('2024-03-31');
  const i = latest.invoices.find((row) => row.total === 190.4)!;
  expect(i.total).toBe(190.4);
  await run({ type: 'issue', id: i.id, version: i.version, terms: 14 });
  const q = 'Erstelle die gleiche Rechnung für Müller wie letzten Monat, zwölf statt acht Stunden.';
  const req = parseQuestion(q);
  const reply = answer(
    { ...latest, today: '2026-12-15', invoices: [{ ...i, date: '2026-11-18', status: 'PENDING' }] },
    q,
    req
  );
  expect(reply.proposal?.items[0].quantity).toBe(12);
  const csv =
    'Datum;Betrag;Name;Verwendungszweck\n02.02.2026;190,40;Testfirma;' +
    i.number +
    '\n03.02.2026;-119,00;Lieferant;Einkauf';
  await run({ type: 'bank', csv });
  await run({ type: 'bank', csv });
  const state = await api.load();
  expect(state.bank.length).toBe(2);
  const out = state.bank.find((b) => b.amount > 0)!,
    incoming = state.bank.find((b) => b.amount < 0)!;
  await expect(run({ type: 'match', id: i.id, transaction: incoming.id })).rejects.toThrow();
  expect(out.date).toBe('2026-02-02');
  expect(out.matches).toContain(i.id);
  expect(analyze('liquidity', state).lines.length).toBe(3);
  expect(analyze('reminders', { ...state, today: '2030-01-01' }).lines[0]).toContain(i.number);
  await run({ type: 'match', id: i.id, transaction: out.id });
  await run({ type: 'match', id: incoming.matches[0], transaction: incoming.id });
  expect((await api.load()).bank).toEqual([]);
  await expect(run({ type: 'match', id: i.id, transaction: out.id })).rejects.toThrow();
});
it('blocks stopped agents, never invokes cloud fallback and detects changed original content', async () => {
  const { control } = await import('../../src/lib/server/agents');
  const data = 'data:image/png;base64,';
  const fetchMock = vi.fn().mockResolvedValue(
    Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              party: 'Muster',
              description: 'Software',
              number: 'S-1',
              currency: 'EUR',
              issue: '2026-01-01',
              due: '2026-01-31',
              net: 100,
              tax: 19,
              gross: 119,
              rate: 19,
              iban: '',
            }),
          },
        },
      ],
    })
  );
  vi.stubEnv('NEOBOX_BASE_URL', 'https://fixture.invalid/v1');
  vi.stubEnv('NEOBOX_VISION_MODEL', 'vision');
  vi.stubGlobal('fetch', fetchMock);
  const file = Buffer.from('89504e470d0a1a0a000000', 'hex').toString('base64');
  const request = { type: 'import', file, format: 'png', vision: true } as const;
  await control.update({ type: 'stop', enabled: true });
  await expect(run(request)).rejects.toThrow('BLOCKED');
  expect(await run({ type: 'monitor' })).toMatchObject({ count: 0 });
  expect(fetchMock).not.toHaveBeenCalled();
  await control.update({ type: 'stop', enabled: false });
  const result = await run(request);
  expect(result.state?.docs[0].fields.account).toBe('4964');
  expect(fetchMock.mock.calls[0][1].body).toContain(data);
  expect((await run({ type: 'agents' })).advice).toHaveLength(6);
  expect((await run({ type: 'monitor' })).count).toBeGreaterThan(0);
  await run({ type: 'reject', id: result.selected!, reason: 'Testbeleg' });
  await db.$executeRaw`UPDATE FinanceSource SET content=x'00'`;
  await expect(run({ type: 'verify' })).rejects.toThrow('Integritätsfehler');
  await db.$executeRaw`UPDATE FinanceLog SET payload='{}' WHERE seq=(SELECT MIN(seq) FROM FinanceLog)`;
  await expect(api.load()).rejects.toThrow('Integritätsfehler');
  expect(command.safeParse({ type: 'draft', request: randomUUID(), proposal: {} }).success).toBe(
    false
  );
});
it('preserves issued electronic exports and rejects mismatched totals', async () => {
  const { id: customerId } = await db.customer.create({ data: { name: sample.buyer.name } });
  const doc = await db.invoice.create({
    data: {
      customerId,
      number: sample.number,
      subtotal: 100,
      taxRate: 19,
      taxAmount: 19,
      total: 119,
      status: 'DRAFT',
      items: { create: { description: 'Test', quantity: 1, unitPrice: 100, total: 100 } },
    },
  });
  await run({ type: 'issue', id: doc.id, version: doc.updatedAt.toISOString(), terms: 0 });
  const good = Buffer.from(
    cii(
      prepareInvoice({
        ...sample,
        items: [{ description: 'Test', quantity: 1, unitPrice: 100, total: 100, unit: 'C62' }],
        issue: today(),
        due: today(),
        delivery: today(),
      }),
      'xrechnung'
    )
  );
  const input = {
    type: 'archiveExport',
    id: doc.id,
    format: 'xml',
    file: good.toString('base64'),
  } as const;
  await expect(
    run({
      ...input,
      file: Buffer.from(
        good
          .toString()
          .replace('>100.00</ram:TaxBasisTotalAmount>', '>110.00</ram:TaxBasisTotalAmount>')
      ).toString('base64'),
    })
  ).rejects.toThrow();
  for (const [from, to] of [
    [sample.buyer.name, 'Andere GmbH'],
    ['>Test<', '>Andere Leistung<'],
  ]) {
    const changed = Buffer.from(good.toString().replace(from!, to!));
    expect(changed.equals(good)).toBe(false);
    await expect(run({ ...input, file: changed.toString('base64') })).rejects.toThrow('Freigabe');
  }
  await run(input);
  await run(input);
  const d = (await api.load()).docs[0];
  expect(d.exports).toHaveLength(1);
  expect(Buffer.from((await api.download(d.id, d.exports![0].digest)).bytes)).toEqual(good);
});

it('isolates roles and only sends selected receipt values to the private review service', async () => {
  const { control } = await import('../../src/lib/server/agents');
  const { selected } = await run({
    type: 'import',
    file: xml.toString('base64'),
    format: 'xml',
    vision: false,
  });
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        choices: [{ message: { content: JSON.stringify({ warnings: ['Steuer prüfen'] }) } }],
      })
    )
    .mockRejectedValueOnce(new Error('offline'));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('NEOBOX_BASE_URL', 'https://fixture.invalid/v1');
  vi.stubEnv('NEOBOX_TEXT_MODEL', 'private-chat');
  await control.update({
    type: 'block',
    actor: 'finance-check',
    scope: 'invoices:lookup',
    enabled: true,
  });
  const review = { type: 'review', id: selected! } as const;
  await expect(run(review)).rejects.toThrow('BLOCKED');
  expect(fetchMock).not.toHaveBeenCalled();
  const results = (await run({ type: 'agents' })).advice!;
  expect(results.filter((a) => a.lines.join().includes('gesperrt')).map((a) => a.name)).toEqual([
    'Prüfagent',
  ]);
  await control.update({
    type: 'block',
    actor: 'finance-check',
    scope: 'invoices:lookup',
    enabled: false,
  });
  expect((await run(review)).message).toContain('Steuer prüfen');
  const [url, request] = fetchMock.mock.calls[0];
  expect(String(url)).toBe('https://fixture.invalid/v1/chat/completions');
  for (const secret of [
    sample.buyer.name,
    sample.number,
    sample.seller.name,
    sample.seller.iban.replaceAll(' ', ''),
    sample.items[0].description,
  ])
    expect(request.body).not.toContain(secret);
  await expect(run(review)).rejects.toThrow('offline');
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect((await api.load()).docs[0].state).toBe('pending');
});
