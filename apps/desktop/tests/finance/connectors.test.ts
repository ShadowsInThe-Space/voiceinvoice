// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { NextApiRequest, NextApiResponse } from 'next';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { sample } from '../export/fixture';
import { prepareInvoice } from '../../src/lib/export/einvoice/invoice';
import { cii } from '../../src/lib/export/einvoice/cii';

const dir = mkdtempSync(join(tmpdir(), 'connector-fixture-'));
const file = join(dir, 'test.db');
let api: typeof import('../../src/pages/api/connectors').default;
let db: typeof import('../../src/lib/server/prisma').prisma;
let service: typeof import('../../src/lib/finance/service');
const uuid = '00000000-0000-4000-8000-000000000022';
const mail = {
  tenantId: uuid,
  clientId: uuid,
  clientSecret: 'fixture-mail-secret',
  mailboxId: uuid,
  folderId: 'inbox',
};
const bank = { accountId: uuid, secretId: 'bank-fixture-id', secretKey: 'bank-fixture-secret' };
const graph = 'https://graph.microsoft.com/v1.0/users/' + uuid;
const delta = graph + '/mailFolders/inbox/messages/delta';
const entries = 'https://bankaccountdata.gocardless.com/api/v2/accounts/' + uuid + '/transactions/';
const xml = Buffer.from(cii(prepareInvoice(sample), 'xrechnung'));
const source = vi.fn();

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'file:' + file);
  writeFileSync(file, '');
  execFileSync(
    process.execPath,
    [createRequire(import.meta.url).resolve('prisma'), 'db', 'push', '--skip-generate'],
    { env: { ...process.env, DATABASE_URL: 'file:' + file } }
  );
  api = (await import('../../src/pages/api/connectors')).default;
  db = (await import('../../src/lib/server/prisma')).prisma;
  service = await import('../../src/lib/finance/service');
}, 30000);
beforeEach(async () => {
  const [profile] = await db.$queryRaw<{ file: string }[]>`PRAGMA database_list`;
  expect(resolve(profile.file)).toBe(resolve(file));
  await db.$transaction([
    db.bankTransaction.deleteMany(),
    db.agentControl.deleteMany(),
    db.financeLog.deleteMany(),
    db.financeSource.deleteMany(),
    db.financeOption.deleteMany(),
  ]);
  vi.stubEnv('VOICEINVOICE_DESKTOP_TOKEN', 'desktop-token');
  vi.stubEnv('VOICEINVOICE_PROFILE_ID', 'default');
  vi.stubEnv('VOICEINVOICE_CONNECTIONS', JSON.stringify({ default: { mail, bank } }));
  vi.stubGlobal('fetch', source.mockReset());
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  await db?.$disconnect();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

async function request(
  body?: unknown,
  expected = 200,
  token = 'desktop-token'
): Promise<Record<string, import('../../src/lib/business/connectors').Status>> {
  const res = { status: vi.fn().mockReturnThis(), end: vi.fn(), json: vi.fn(), setHeader: vi.fn() };
  await api(
    {
      socket: { remoteAddress: '127.0.0.1' },
      headers: {
        host: '127.0.0.1:3000',
        'content-type': 'application/json',
        'x-voiceinvoice-desktop': token,
      },
      method: body ? 'POST' : 'GET',
      body,
    } as unknown as NextApiRequest,
    res as unknown as NextApiResponse
  );
  expect(res.status.mock.calls[0]?.[0] ?? 200).toBe(expected);
  expect(JSON.stringify(res.json.mock.calls)).not.toMatch(
    /secret|token|graph\.microsoft|GmbH|00000000-/
  );
  return res.json.mock.calls[0]?.[0];
}
function reply(...values: unknown[]): void {
  for (const data of values)
    source.mockResolvedValueOnce(data instanceof Response ? data : Response.json(data));
}
const syncMail = { action: 'sync', source: 'mail' };
const syncBank = { action: 'sync', source: 'bank' };
const tick = { action: 'poll' };
const auth = { access_token: 'graph-token' };
const message = { id: 'id-42', hasAttachments: true };
const attachment = {
  id: 'file-1',
  name: 'Beleg.xml',
  size: xml.length,
  '@odata.type': '#microsoft.graph.fileAttachment',
  isInline: false,
};
const page = { value: [message], '@odata.deltaLink': delta + '?$deltatoken=my-token' };
it('requires a valid desktop session and refuses source URLs, tenant overrides and missing bindings', async () => {
  await request(syncBank, 403, '');
  await request({ ...syncMail, url: 'https://example.invalid/' }, 400);
  await request({ ...syncMail, profile: 'other' }, 400);
  expect((await request()).mail).toMatchObject({ configured: true, enabled: false });
  await request(tick);
  vi.stubEnv('VOICEINVOICE_PROFILE_ID', uuid);
  expect((await request()).mail.configured).toBe(false);
  await request(syncBank, 409);
  vi.stubEnv('VOICEINVOICE_CONNECTIONS', '{');
  expect((await request()).bank.configured).toBe(false);
  expect(source).not.toHaveBeenCalled();
});
it('imports non-inline invoice attachments only to review, resumes a bounded delta and skips identical originals', async () => {
  reply(
    auth,
    { value: [{ id: 'expired', '@removed': {} }], '@odata.nextLink': delta + '?$skiptoken=next' },
    page,
    {
      value: [
        attachment,
        { ...attachment, isInline: true },
        { ...attachment, name: 'unchecked.zip' },
      ],
    },
    new Response(xml)
  );
  expect((await request(syncMail)).mail).toMatchObject({ imported: 1, skipped: 1, failed: false });
  const state = await service.load();
  expect(state.docs).toHaveLength(1);
  expect(state.docs[0]).toMatchObject({
    state: 'pending',
    fields: { party: sample.seller.name, gross: 119 },
  });
  expect(Buffer.from((await service.download(state.docs[0].id)).bytes)).toEqual(xml);
  expect(source.mock.calls[0][0]).toContain('https://login.microsoftonline.com/');
  expect(String(source.mock.calls[1][0])).toContain(delta);
  expect(source.mock.calls[2][0]).toBe(delta + '?$skiptoken=next');
  expect(source.mock.calls[4][0]).toBe(graph + '/messages/id-42/attachments/file-1/$value');
  reply(auth, page, { value: [attachment] }, new Response(xml));
  expect((await request(syncMail)).mail).toMatchObject({ imported: 0, skipped: 1, failed: false });
  expect(source.mock.calls[6][0]).toBe(page['@odata.deltaLink']);
  expect((await service.load()).docs).toHaveLength(1);
  for (const [, init] of source.mock.calls) expect(init.redirect).toBe('error');
});
it('refuses remote destinations in provider links, never saves a failed cursor and isolates attachment errors', async () => {
  reply(auth, { value: [], '@odata.nextLink': 'https://example.invalid/private-token' });
  expect((await request(syncMail)).mail.failed).toBe(true);
  expect(source).toHaveBeenCalledTimes(2);
  reply(
    auth,
    page,
    { value: [attachment, { ...attachment, size: 9000000 }] },
    new Response('not xml')
  );
  expect((await request(syncMail)).mail).toMatchObject({ skipped: 2, imported: 0 });
  expect(source.mock.calls[3][0]).toContain('$filter');
  expect((await service.load()).docs).toHaveLength(0);
});
const transfer = {
  bookingDate: '2026-10-25',
  internalTransactionId: 't1',
  transactionAmount: { currency: 'EUR', amount: '119.00' },
  remittanceInformationUnstructured: 'Demo-1',
  debtorName: 'Beispiel GmbH',
};
const bankData = {
  transactions: {
    booked: [
      transfer,
      { ...transfer, internalTransactionId: 't2' },
      {
        ...transfer,
        transactionId: 't3',
        internalTransactionId: null,
        transactionAmount: { amount: '-22.50', currency: 'EUR' },
        creditorName: 'Partner',
      },
      { ...transfer, transactionAmount: { amount: '2.00', currency: 'USD' } },
    ],
    pending: [transfer],
  },
};
it('persists booked EUR transfers exactly once per provider ID without matching or erasing equal amounts', async () => {
  for (const expected of [3, 0]) {
    reply({ access: 'bank-token' }, bankData);
    expect((await request(syncBank)).bank).toMatchObject({
      imported: expected,
      skipped: 4 - expected,
      failed: false,
    });
  }
  expect(source.mock.calls[1][0]).toContain(entries);
  expect(source.mock.calls[1][1].headers.Authorization).toBe('Bearer bank-token');
  expect(source.mock.calls[1][1].method).toBe('GET');
  const state = await service.load();
  expect(state.bank).toHaveLength(3);
  expect(state.bank.every((row) => row.date === '2026-10-25')).toBe(true);
  expect(state.bank.find((row) => row.amount < 0)).toMatchObject({
    amount: -22.5,
    party: 'Partner',
  });
  expect(await db.bankTransaction.count({ where: { reconciled: true } })).toBe(0);
});
it('requires explicit scheduling, respects cadence, independent revocation and changed account bindings', async () => {
  const schedule = { action: 'schedule', source: 'bank', enabled: true };
  expect((await request(schedule)).bank.enabled).toBe(true);
  expect(source).not.toHaveBeenCalled();
  reply({ access: 'bank-token' }, bankData);
  expect((await request(tick)).bank.imported).toBe(3);
  await request(tick);
  expect(source).toHaveBeenCalledTimes(2);
  vi.stubEnv(
    'VOICEINVOICE_CONNECTIONS',
    JSON.stringify({
      default: { bank: { ...bank, accountId: '00000000-0000-4000-8000-000000000044' } },
    })
  );
  expect((await request(tick)).bank.enabled).toBe(false);
  expect(source).toHaveBeenCalledTimes(2);
  await request({ ...schedule, enabled: false });
  const { control } = await import('../../src/lib/server/agents');
  await control.update({ type: 'stop', enabled: true });
  expect((await request(syncBank)).bank.failed).toBe(true);
  expect(source).toHaveBeenCalledTimes(2);
});
it('never returns error bodies or accepts oversize payloads', async () => {
  reply(
    new Response('bank-private-secret', { status: 403 }),
    auth,
    new Response('[]', { headers: { 'content-length': '999999999' } })
  );
  expect((await request(syncBank)).bank.failed).toBe(true);
  expect((await request(syncMail)).mail.failed).toBe(true);
  expect((await service.load()).bank).toEqual([]);
});
it('continues past malformed attachments without losing later documents and can reset an expired cursor', async () => {
  const files = graph + '/messages/id-42/attachments';
  const more = files + '?$skiptoken=next';
  reply(
    auth,
    page,
    { value: [{ ...attachment, name: 'incomplete.pdf' }], '@odata.nextLink': more },
    new Response('%PDF-missing'),
    { value: [attachment] },
    new Response(xml)
  );
  expect((await request(syncMail)).mail).toMatchObject({ imported: 1, skipped: 1, failed: false });
  expect(source.mock.calls[4][0]).toBe(more);
  await request({ action: 'schedule', source: 'mail', enabled: true });
  expect((await request({ action: 'reset', source: 'mail' })).mail).toMatchObject({
    enabled: false,
    last: 0,
    imported: 0,
  });
  expect((await service.load()).docs).toHaveLength(1);
});
it('does not lose an attachment checkpoint on local journal corruption', async () => {
  await service.execute({
    type: 'import',
    file: xml.toString('base64'),
    format: 'xml',
    vision: false,
  });
  await db.$executeRaw`UPDATE FinanceLog SET payload='{}'`;
  const second = Buffer.from(xml.toString().replace(sample.number, 'OTHER-2027'));
  reply(auth, page, { value: [attachment] }, new Response(second));
  expect((await request(syncMail)).mail.failed).toBe(true);
  reply(auth, { value: [], '@odata.deltaLink': delta + '?$deltatoken=second' });
  await request(syncMail);
  expect(source.mock.calls[5][0]).toContain('$filter');
});
it('refuses overlapping sync attempts and releases the lock on failure', async () => {
  let release: (value: Response) => void = () => {};
  source.mockReturnValueOnce(
    new Promise<Response>((resolve) => {
      release = resolve;
    })
  );
  const first = request(syncBank);
  await vi.waitFor(() => expect(source).toHaveBeenCalledOnce());
  await request(syncBank, 409);
  release(new Response('failed', { status: 403 }));
  expect((await first).bank.failed).toBe(true);
  reply(
    { access: 'test-token' },
    {
      transactions: {
        booked: [transfer, transfer, {}, { ...transfer, internalTransactionId: null }],
      },
    }
  );
  expect((await request(syncBank)).bank).toMatchObject({ imported: 1, skipped: 3 });
});
it('bounds streamed provider responses even if the body size is omitted', async () => {
  reply(new Response('a'.repeat(65000)));
  expect((await request(syncBank)).bank.failed).toBe(true);
});
it('pins OData-style page links to the configured mailbox and accepts bounded image receipts', async () => {
  const alternate = graph + "/mailFolders('inbox')/messages/delta?$skiptoken=next";
  const image = Buffer.from('89504e470d0a1a0a000000', 'hex');
  reply(
    auth,
    { value: [], '@odata.nextLink': alternate },
    page,
    { value: [{ ...attachment, name: 'scan.png' }] },
    new Response(image)
  );
  expect((await request(syncMail)).mail).toMatchObject({ failed: false, imported: 1 });
  expect(source.mock.calls[2][0]).toBe(delta + '?$skiptoken=next');
  expect((await service.load()).docs[0]).toMatchObject({ state: 'pending', format: 'png' });
});
