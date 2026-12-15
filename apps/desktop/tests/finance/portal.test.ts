// @vitest-environment node
import type { NextApiRequest, NextApiResponse } from 'next';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createDecipheriv, createPrivateKey, randomBytes, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { sample } from '../export/fixture';
import { zugferd } from '../../src/lib/export/einvoice/zugferd';
import { cii } from '../../src/lib/export/einvoice/cii';
import { prepareInvoice } from '../../src/lib/export/einvoice/invoice';
import { today, plusDays } from '../../src/lib/finance/model';

const temp = mkdtempSync(join(tmpdir(), 'portal-'));
const dbfile = join(temp, 'local.db');
const token = randomBytes(32).toString('base64url');
const require = createRequire(import.meta.url);
let child: ChildProcess;
let origin: string;
let api: typeof import('../../src/lib/finance/service');
let db: typeof import('../../src/lib/server/prisma').prisma;
let service: typeof import('../../src/lib/business/portal');
const quoteId = randomUUID();
const fixture = {
  id: quoteId,
  version: 1,
  number: 'TEST-ANG-1',
  customerId: 'synthetic',
  party: sample.buyer.name,
  issuer: sample.seller.name,
  issued: today(),
  validUntil: plusDays(today(), 2),
  status: 'issued',
  total: 119,
  taxAmount: 19,
  subtotal: 100,
  rate: 19,
  terms: 14,
  note: 'Synthetische <img src=x> Position',
  items: [{ description: 'Beratung', quantity: 1, unitPrice: 100, total: 100 }],
};

beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'file:' + dbfile);
  vi.stubEnv('VOICEINVOICE_PORTAL_TOKEN', token);
  vi.stubEnv('VOICEINVOICE_PROFILE_ID', 'default');
  writeFileSync(dbfile, '');
  execFileSync(process.execPath, [require.resolve('prisma'), 'db', 'push', '--skip-generate'], {
    env: { ...process.env },
  });
  api = await import('../../src/lib/finance/service');
  service = await import('../../src/lib/business/portal');
  db = (await import('../../src/lib/server/prisma')).prisma;
  const [check] = await db.$queryRaw<{ file: string }[]>`PRAGMA database_list`;
  expect(check.file).toBe(dbfile);
  await db.customer.create({ data: { id: fixture.customerId, name: fixture.party } });
  child = spawn(process.execPath, ['../portal/server.mjs'], {
    env: {
      PORT: '0',
      VOICEINVOICE_PORTAL_TOKEN: token,
      VOICEINVOICE_PORTAL_DB: join(temp, 'relay.db'),
    },
  });
  const [ready] = await once(child.stdout!, 'data');
  origin = 'http://127.0.0.1:' + String(ready).trim().split(' ')[1];
  vi.stubEnv('VOICEINVOICE_PORTAL_URL', origin);
}, 30000);
afterAll(async () => {
  await db?.$disconnect();
  child?.kill();
  vi.unstubAllEnvs();
  rmSync(temp, { recursive: true, force: true });
});

function post(route: string, body: object, authorized = false): Promise<Response> {
  return fetch(origin + '/' + route, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(authorized ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: JSON.stringify(body),
  });
}
async function open(url: string): Promise<{
  number: string;
  privateKey: import('node:crypto').JsonWebKey;
  attachment: string;
  payment: { qr: string };
}> {
  const [id, key] = new URL(url).hash.slice(1).split('.');
  const res = await post('open', { id });
  expect(res.status).toBe(200);
  const payload = await res.text();
  expect(payload).not.toContain(key);
  expect(payload).not.toContain(fixture.party);
  const bytes = Buffer.from(JSON.parse(payload).envelope, 'base64');
  const cipher = createDecipheriv(
    'aes-256-gcm',
    Buffer.from(key, 'base64url'),
    bytes.subarray(0, 12)
  );
  cipher.setAAD(Buffer.from(id));
  cipher.setAuthTag(bytes.subarray(-16));
  return JSON.parse(
    Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString()
  );
}

it('keeps links behind HTTPS or loopback, restricts server administration and expires payloads', async () => {
  expect((await fetch(origin)).headers.get('Content-Security-Policy')).toContain(
    "frame-ancestors 'none'"
  );
  expect((await fetch(origin + '/not-found')).status).toBe(404);
  for (const path of ['status', 'publish', 'revoke'])
    expect((await post(path, {})).status).toBe(401);
  expect((await post('open', { id: 'short' })).status).toBe(400);
  const id = randomBytes(32).toString('base64url');
  expect((await post('open', { id })).status).toBe(404);
  const fake = { id, envelope: randomBytes(72).toString('base64'), publicKey: '' };
  expect((await post('publish', { ...fake, expires: Date.now() - 1 }, true)).status).toBe(400);
  expect((await post('publish', { ...fake, expires: Date.now() + 500 }, true)).status).toBe(201);
  await new Promise((resolve) => setTimeout(resolve, 550));
  expect((await post('open', { id })).status).toBe(410);
  for (const url of [
    'http://example.invalid',
    'https://user@example.invalid',
    'https://example.invalid/path',
  ]) {
    vi.stubEnv('VOICEINVOICE_PORTAL_URL', url);
    expect((await service.portal({ type: 'list' })).configured).toBe(false);
  }
  vi.stubEnv('VOICEINVOICE_PORTAL_URL', origin);
  expect(
    service.portalAction.safeParse({
      type: 'publish',
      selection: 'unknown',
      days: 30,
      payment: false,
    }).success
  ).toBe(false);
});

it('limits customer access to one immutable offer, rejects invalid proof, binds tenant and prevents replay', async () => {
  await db.financeOption.create({
    data: { id: 'offer:' + fixture.id, value: JSON.stringify(fixture) },
  });
  const initial = await service.portal({ type: 'list' });
  const cmd = {
    type: 'publish',
    days: 7,
    selection: initial.choices[0].selection,
    payment: false,
  } as const;
  await expect(service.portal({ ...cmd, selection: 'x' })).rejects.toThrow('Dokument');
  const result = await service.portal(cmd);
  const { id, expires } = result.links[0];
  expect(expires).toBeLessThan(Date.now() + 4 * 86400000);
  expect(JSON.stringify(await service.portal({ type: 'list' }))).not.toContain(
    result.url!.split('.').at(-1)!
  );
  const payload = await open(result.url!);
  expect(payload.number).toContain(fixture.number);
  expect(payload).not.toHaveProperty('customerId');
  vi.stubEnv('VOICEINVOICE_PROFILE_ID', randomUUID());
  expect((await service.portal({ type: 'list' })).links).toHaveLength(0);
  await expect(service.portal({ type: 'revoke', id })).rejects.toThrow('Profil');
  vi.stubEnv('VOICEINVOICE_PROFILE_ID', 'default');
  await expect(service.portal({ type: 'accept', id })).rejects.toThrow('Noch keine');
  expect((await post('accept', { id, signature: randomBytes(64).toString('base64') })).status).toBe(
    403
  );
  const key = createPrivateKey({ key: payload.privateKey, format: 'jwk' });
  const signature = sign('sha256', Buffer.from('voiceinvoice/accept/' + id), {
    key,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64');
  if (process.env.PORTAL_BROWSER === '1') {
    const browser = await require('playwright').chromium.launch();
    try {
      const page = await browser.newPage();
      page.on('dialog', (dialog: { accept: () => Promise<void> }) => dialog.accept());
      await page.goto(result.url);
      await page.getByText('Angebot verbindlich annehmen').click({ timeout: 5000 });
      await page.getByText('Annahme übermittelt').waitFor({ timeout: 5000 });
      expect(page.url()).toBe(origin + '/');
      expect(await page.locator('img').count()).toBe(0);
    } finally {
      await browser.close();
    }
  } else expect((await post('accept', { id, signature })).status).toBe(200);
  expect((await post('accept', { id, signature })).status).toBe(409);
  const revoked = await service.portal({ type: 'revoke', id });
  expect(revoked.message).toContain('separat abrufen');
  await db.financeOption.update({
    where: { id: 'offer:' + fixture.id },
    data: { value: JSON.stringify({ ...fixture, note: 'Abweichender Text' }) },
  });
  await expect(service.portal({ type: 'accept', id })).rejects.toThrow('zwischenzeitlich geändert');
  await db.financeOption.update({
    where: { id: 'offer:' + fixture.id },
    data: { value: JSON.stringify(fixture) },
  });
  const accepted = await service.portal({ type: 'accept', id });
  expect(accepted.message).toContain('Annahme geprüft');
  expect(accepted.choices).toHaveLength(0);
  expect(await db.invoice.count()).toBe(0);
  await expect(service.portal({ type: 'accept', id })).rejects.toThrow('Keine offene');
  await expect(service.portal(cmd)).rejects.toThrow('Dokument');
  expect((await post('open', { id })).status).toBe(410);
  await expect(service.portal({ type: 'revoke', id })).rejects.toThrow('widerrufen');
}, 20000);

it('only shares archived invoices, preserves bytes, and offers a bank-confirmed GiroCode on request', async () => {
  const invoice = await db.invoice.create({
    data: {
      number: sample.number,
      customerId: fixture.customerId,
      status: 'DRAFT',
      subtotal: 100,
      total: 119,
      taxRate: 19,
      taxAmount: 19,
      items: { create: fixture.items },
    },
  });
  await api.execute({
    type: 'issue',
    id: invoice.id,
    version: invoice.updatedAt.toISOString(),
    terms: 14,
  });
  expect((await service.portal({ type: 'list' })).choices).toHaveLength(0);
  const prepared = prepareInvoice({
    ...sample,
    items: [{ ...fixture.items[0], unit: 'C62' }],
    issue: today(),
    delivery: today(),
    due: plusDays(today(), 14),
  });
  const bytes = Buffer.from(cii(prepared, 'xrechnung'));
  await api.execute({
    type: 'archiveExport',
    id: invoice.id,
    format: 'xml',
    file: bytes.toString('base64'),
  });
  const { choices } = await service.portal({ type: 'list' });
  expect(choices[0].remaining).toBe(119);
  const cmd = { type: 'publish', selection: choices[0].selection, payment: true, days: 1 } as const;
  const result = await service.portal(cmd);
  const payload = await open(result.url!);
  expect(Buffer.from(payload.attachment, 'base64')).toEqual(bytes);
  expect(payload.payment.qr).toMatch(/^data:image\/gif/);
  expect(payload.payment).toMatchObject({
    amount: 119,
    iban: sample.seller.iban.replaceAll(' ', ''),
    payee: sample.seller.name,
  });
  if (process.env.PORTAL_VERIFY_GIROCODE === '1') {
    const decoded = execFileSync(
      'python3',
      [
        '-c',
        'from PIL import Image; import zxingcpp,sys; sys.stdout.buffer.write(zxingcpp.read_barcode(Image.open(sys.stdin.buffer).convert("L")).bytes)',
      ],
      { input: Buffer.from(payload.payment.qr.split(',')[1], 'base64') }
    );
    expect(decoded.toString('utf8')).toEqual(
      [
        'BCD',
        '002',
        '1',
        'SCT',
        '',
        sample.seller.name,
        sample.seller.iban.replaceAll(' ', ''),
        'EUR119.00',
        '',
        '',
        sample.number,
      ].join('\n')
    );
  }
  if (process.env.PORTAL_BROWSER === '1') {
    const browser = await require('playwright').chromium.launch();
    try {
      const page = await browser.newPage({ acceptDownloads: true });
      await page.goto(result.url);
      await page.locator('img').waitFor({ timeout: 5000 });
      const download = page.waitForEvent('download', { timeout: 5000 });
      await page.getByRole('link').click();
      const file = await download;
      expect(file.suggestedFilename()).toBe('Rechnung.xml');
      expect(readFileSync(await file.path())).toEqual(bytes);
    } finally {
      await browser.close();
    }
  }
  const without = await service.portal({ ...cmd, payment: false });
  expect(await open(without.url!)).not.toHaveProperty('payment');
  const pdf = Buffer.from(
    await zugferd(
      prepared,
      readFileSync('public/einvoice/NotoSans-Latin.ttf'),
      readFileSync('public/einvoice/srgb.icc')
    )
  );
  await api.execute({
    type: 'archiveExport',
    id: invoice.id,
    format: 'pdf',
    file: pdf.toString('base64'),
  });
  const pdfChoice = (await service.portal({ type: 'list' })).choices.find((c) =>
    c.label.includes('PDF')
  )!;
  const published = await service.portal({ ...cmd, selection: pdfChoice.selection });
  const opened = await open(published.url!);
  expect(Buffer.from(opened.attachment, 'base64').equals(pdf)).toBe(true);
  await api.execute({ type: 'reverse', id: invoice.id, reason: 'Teststorno' });
  await expect(service.portal(cmd)).rejects.toThrow('Dokument');
}, 20000);

it('requires desktop authentication, a typed command and a JSON POST', async () => {
  const handler = (await import('../../src/pages/api/portal')).default;
  vi.stubEnv('VOICEINVOICE_DESKTOP_TOKEN', 'synthetic-session');
  const headers = {
    host: '127.0.0.1:3000',
    'content-type': 'application/json',
    'x-voiceinvoice-desktop': 'synthetic-session',
  };
  const req = {
    method: 'POST',
    headers,
    body: { type: 'list' },
    socket: { remoteAddress: '127.0.0.1' },
  };
  const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), end: vi.fn(), json: vi.fn() };
  async function invoke(overrides: object): Promise<void> {
    await handler(
      { ...req, ...overrides } as unknown as NextApiRequest,
      res as unknown as NextApiResponse
    );
  }
  await invoke({ headers: { host: headers.host } });
  expect(res.status).toHaveBeenLastCalledWith(403);
  await invoke({ method: 'GET' });
  expect(res.status).toHaveBeenLastCalledWith(405);
  await invoke({ body: { type: 'publish', url: 'https://test.invalid' } });
  expect(res.status).toHaveBeenLastCalledWith(400);
  await invoke({ body: { type: 'accept', id: randomBytes(32).toString('base64url') } });
  expect(res.status).toHaveBeenLastCalledWith(409);
  await invoke({});
  expect(res.json).toHaveBeenLastCalledWith(expect.objectContaining({ configured: true }));
  expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
  expect(JSON.stringify(res.json.mock.calls)).not.toContain(token);
});
