// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NextApiRequest, NextApiResponse } from 'next';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { order, spokenTime, timeProposal, type Reply } from '../../src/lib/business/offers-model';
import { today } from '../../src/lib/finance/model';

const temp = mkdtempSync(join(tmpdir(), 'offers-'));
const profile = join(temp, 'local.db');
let api: typeof import('../../src/lib/business/offers');
let db: typeof import('../../src/lib/server/prisma').prisma;
let transaction: typeof import('../../src/lib/finance/service').transaction;
let customerId: string;
const run = (input: unknown): Promise<Reply> => api.business(order.parse(input));
const items = [{ description: 'Satzarbeiten', quantity: 1.5, unitPrice: 50.01 }];
beforeAll(async () => {
  const url = 'file:' + profile;
  vi.stubEnv('DATABASE_URL', url);
  vi.stubEnv('NEOBOX_BASE_URL', 'https://fixture.invalid/v1');
  vi.stubEnv('NEOBOX_TEXT_MODEL', 'private-chat');
  vi.stubEnv('NEOBOX_API_KEY', '');
  vi.stubEnv('VOICEINVOICE_DESKTOP_TOKEN', 'synthetic');
  writeFileSync(profile, '');
  execFileSync(
    process.execPath,
    [createRequire(import.meta.url).resolve('prisma'), 'db', 'push', '--skip-generate'],
    { env: { ...process.env, DATABASE_URL: url } }
  );
  db = (await import('../../src/lib/server/prisma')).prisma;
  expect((await db.$queryRaw<{ file: string }[]>`PRAGMA database_list`)[0].file).toBe(profile);
  api = await import('../../src/lib/business/offers');
  transaction = (await import('../../src/lib/finance/service')).transaction;
  customerId = (
    await db.customer.create({
      data: { name: 'Beispielstudio GmbH', address: 'Testweg 7', city: 'Musterstadt' },
    })
  ).id;
}, 30000);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
afterAll(async () => {
  await db?.$disconnect();
  vi.unstubAllEnvs();
  rmSync(temp, { recursive: true, force: true });
});

it('prices versions on the server, rejects stale portal responses and creates just one draft', async () => {
  const offer = {
    issuer: 'Teststudio KG',
    validUntil: today(),
    terms: 14,
    note: '',
    rate: 19,
    items,
    customerId,
  };
  const first = { type: 'issue', id: randomUUID(), offer };
  expect(order.safeParse({ ...first, offer: { ...offer, total: 0 } }).success).toBe(false);
  await expect(run({ ...first, offer: { ...offer, validUntil: '2000-01-01' } })).rejects.toThrow(
    'Vergangenheit'
  );
  await expect(run({ ...first, offer: { ...offer, customerId: 'unknown' } })).rejects.toThrow(
    'Kunde'
  );
  const o = (await run(first)).register!.offers[0];
  expect(o).toMatchObject({
    status: 'issued',
    version: 1,
    total: 89.27,
    subtotal: 75.02,
    address: 'Testweg 7\nMusterstadt',
  });
  await expect(run({ type: 'convert', id: o.id })).rejects.toThrow('angenommene');
  const second = {
    ...first,
    id: randomUUID(),
    previous: o.id,
    offer: { ...offer, note: 'Überarbeitet' },
  };
  const updated = (await run(second)).register!.offers;
  expect(updated[1]).toMatchObject({ id: o.id, status: 'replaced', note: '' });
  expect(updated[0]).toMatchObject({ version: 2, number: o.number, note: 'Überarbeitet' });
  await expect(run({ ...second, id: randomUUID() })).rejects.toThrow('Vorlage');
  for (const id of [first.id, second.id])
    await expect(transaction((tx) => api.acceptOffer(tx, id, 1, 'portal'))).rejects.toThrow(
      'offen'
    );
  const received = Date.now();
  await expect(transaction((tx) => api.acceptOffer(tx, second.id, 2, 'portal', 1))).rejects.toThrow(
    'vor dem'
  );
  await expect(
    transaction((tx) => api.acceptOffer(tx, second.id, 2, 'portal', received + 90000))
  ).rejects.toThrow('Annahmezeitpunkt');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2099-01-01'));
  await transaction((tx) => api.acceptOffer(tx, second.id, 2, 'portal', received));
  vi.useRealTimers();
  await expect(run({ type: 'accept', id: second.id, version: 2 })).rejects.toThrow('offen');
  expect((await api.business()).register!.offers[0]).toMatchObject({
    acceptedVia: 'portal',
    status: 'accepted',
  });
  const conversion = { type: 'convert', id: second.id };
  const result = await run(conversion);
  expect(result.register!.offers[0]).toMatchObject({
    status: 'invoiced',
    invoiceId: result.invoiceId,
  });
  await expect(run(conversion)).rejects.toThrow('abgerechnete');
  expect(await db.invoice.findUniqueOrThrow({ where: { id: result.invoiceId } })).toMatchObject({
    customerId,
    status: 'DRAFT',
    paymentTerms: '14',
    total: 89.27,
  });
  const manual = (await run({ ...first, id: randomUUID() })).register!.offers.find(
    (v) => v.status === 'issued'
  )!;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2099-01-01'));
  await expect(run({ type: 'accept', id: manual.id, version: 1 })).rejects.toThrow('abgelaufen');
  vi.useRealTimers();
  expect(
    (await run({ type: 'accept', id: manual.id, version: 1 })).register!.offers.find(
      (v) => v.id === manual.id
    )?.acceptedVia
  ).toBe('manual');
});

it('bounds German speech durations, refusing ambiguous units and fractional minutes', () => {
  expect(spokenTime('eine halbe Stunde Webdesign')).toEqual({
    description: 'Webdesign',
    minutes: 30,
  });
  expect(spokenTime('Zwei Stunden und 15 Minuten Beratung')).toEqual({
    description: 'Beratung',
    minutes: 135,
  });
  expect(spokenTime('Planung 1,5 h')).toEqual({ description: 'Planung', minutes: 90 });
  for (const s of [
    '0 Minuten',
    '2 Stunden oder 4 Stunden',
    '1,5 Minuten',
    '25h',
    '5 min 2 h',
    '1h 60min',
    '1h 5min 1h',
    'Coaching',
  ])
    expect(spokenTime(s)).toBeUndefined();
});

it('persists one project timer, blocks stale stops and invoices only unbilled same-project entries', async () => {
  const project = {
    id: randomUUID(),
    customerId,
    name: 'Logo',
    hourlyRate: 100,
    rate: 19 as const,
    terms: 7,
  };
  const save = { type: 'project', project };
  await run(save);
  await expect(
    run({ ...save, project: { ...project, id: randomUUID(), name: 'LOGO' } })
  ).rejects.toThrow('Projektnamen');
  await expect(
    run({ ...save, project: { ...project, id: randomUUID(), customerId: 'missing' } })
  ).rejects.toThrow('Kunde');
  const other = { ...project, id: randomUUID(), name: 'Anderes' };
  await run({ ...save, project: other });
  const start = { type: 'start', id: randomUUID(), projectId: project.id, description: 'Entwurf' };
  await expect(run({ ...start, projectId: randomUUID() })).rejects.toThrow('Projekt');
  const timer = (await run(start)).register!.timer!;
  await expect(run({ ...start, id: randomUUID() })).rejects.toThrow('bereits');
  expect((await api.business()).register!.timer).toEqual(timer);
  const stop = { type: 'stop', id: timer.id };
  const clock = vi.spyOn(Date, 'now').mockReturnValue(timer.startedAt + 90000000);
  await expect(run(stop)).rejects.toThrow('Zeitspanne');
  clock.mockReturnValue(timer.startedAt + 65000);
  const entry = (await run(stop)).register!.entries[0];
  clock.mockRestore();
  expect(entry.minutes).toBe(1);
  expect(timeProposal(project, [entry]).items[0].unitPrice).toBe(1.67);
  await expect(run(stop)).rejects.toThrow('nicht mehr');
  const second = { ...start, id: randomUUID() };
  await run(second);
  expect((await run({ type: 'discardTimer', id: second.id })).register!.timer).toBeUndefined();
  const record = { ...start, id: randomUUID(), type: 'record', date: today(), minutes: 90 };
  await expect(run({ ...record, date: '2099-01-01' })).rejects.toThrow('Zukunft');
  await run(record);
  const extra = { ...record, projectId: other.id, id: randomUUID() };
  await run(extra);
  const bill = { type: 'bill', projectId: project.id, ids: [entry.id, record.id] };
  for (const id of [entry.id, extra.id])
    await expect(run({ ...bill, ids: [entry.id, id] })).rejects.toThrow('Projekts');
  await run({ type: 'remove', id: extra.id });
  const result = await run(bill);
  expect(await db.invoice.findUniqueOrThrow({ where: { id: result.invoiceId } })).toMatchObject({
    customerId,
    status: 'DRAFT',
    subtotal: 151.67,
    total: 180.49,
  });
  expect(result.register!.entries).toHaveLength(2);
  expect(result.register!.entries.every((e) => e.invoiceId === result.invoiceId)).toBe(true);
  await expect(run(bill)).rejects.toThrow('Projekts');
  await expect(run({ type: 'remove', id: record.id })).rejects.toThrow('gesperrt');
});

it('allows only local requests, masks notes, keeps AI suggestions uncommitted and honors emergency stop', async () => {
  const handler = (await import('../../src/pages/api/offers')).default;
  const { control } = await import('../../src/lib/server/agents');
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ choices: [{ message: { content: JSON.stringify({ items }) } }] })
    )
    .mockResolvedValueOnce(
      Response.json({ choices: [{ message: { content: JSON.stringify({ items, total: 42 }) } }] })
    )
    .mockRejectedValueOnce(new Error('private-example@example.invalid'));
  vi.stubGlobal('fetch', fetchMock);
  const body = {
    type: 'suggest',
    text: 'Beispielstudio GmbH private-example@example.invalid 1,5 Stunden Satzarbeiten',
  };
  const call = async (
    method: string,
    input: unknown,
    token = 'synthetic'
  ): Promise<{ status: number; payload: Reply }> => {
    const req = {
      method,
      body: input,
      headers: {
        host: 'localhost',
        'x-voiceinvoice-desktop': token,
        'content-type': 'application/json',
      },
      socket: { remoteAddress: '127.0.0.1' },
    };
    const res = {
      setHeader: vi.fn(),
      status: vi.fn().mockReturnThis(),
      end: vi.fn(),
      json: vi.fn(),
    };
    await handler(req as unknown as NextApiRequest, res as unknown as NextApiResponse);
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
    return { status: res.status.mock.calls[0]?.[0] ?? 200, payload: res.json.mock.calls[0]?.[0] };
  };
  expect((await call('POST', body, 'other')).status).toBe(403);
  expect((await call('PATCH', {})).status).toBe(405);
  expect((await call('POST', { type: 'accept' })).status).toBe(400);
  expect((await call('POST', { type: 'accept', id: randomUUID(), version: 1 })).status).toBe(409);
  const count = (await call('GET', {})).payload.register!.offers.length;
  await control.update({ type: 'stop', enabled: true });
  expect((await call('POST', body)).status).toBe(403);
  expect(fetchMock).not.toHaveBeenCalled();
  await control.update({ type: 'stop', enabled: false });
  expect((await call('POST', body)).payload.items).toEqual(items);
  const [url, request] = fetchMock.mock.calls[0];
  expect(String(url)).toBe('https://fixture.invalid/v1/chat/completions');
  expect(request.body).not.toMatch(/Beispielstudio|private-example/);
  expect((await call('POST', body)).status).toBe(422);
  const result = await call('POST', body);
  expect(result.status).toBe(422);
  expect(JSON.stringify(result.payload)).not.toContain('private-example');
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect((await api.business()).register!.offers).toHaveLength(count);
});

it('refuses a second base offer with the same displayed number and a changed recipient on conversion', async () => {
  const id = randomUUID();
  const offer = {
    issuer: 'Teststudio',
    customerId,
    validUntil: today(),
    terms: 14,
    note: '',
    rate: 19,
    items,
  };
  await run({ type: 'issue', id, offer });
  await expect(
    run({ type: 'issue', id: id.slice(0, 12) + randomUUID().slice(12), offer })
  ).rejects.toThrow('Angebotsnummer');
  await run({ type: 'accept', id, version: 1 });
  await db.customer.update({ where: { id: customerId }, data: { name: 'Neue Firma' } });
  try {
    await expect(run({ type: 'convert', id })).rejects.toThrow('Empfänger');
  } finally {
    await db.customer.update({ where: { id: customerId }, data: { name: 'Beispielstudio GmbH' } });
  }
});
