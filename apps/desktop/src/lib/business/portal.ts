import {
  createCipheriv,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  verify,
} from 'node:crypto';
import qrcode from 'qrcode-generator';
import { z } from 'zod';
import { hash, original, snapshot, option, type Tx } from '../finance/journal';
import { eur, outstanding, requireThat, type Doc } from '../finance/model';
import { readXml, attachment } from '../finance/receive';
import { transaction } from '../finance/service';
import { acceptOffer, listOffers } from './offers';
import type { Offer } from './offers-model';

const shareId = z.string().regex(/^[\w-]{43}$/);
export const portalAction = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('list') }),
  z.strictObject({
    type: z.literal('publish'),
    selection: z.string().regex(/^[a-f0-9]{64}$/),
    days: z.int().min(1).max(7),
    payment: z.boolean(),
  }),
  z.strictObject({ type: z.literal('revoke'), id: shareId }),
  z.strictObject({ type: z.literal('accept'), id: shareId }),
]);
type Action = z.infer<typeof portalAction>;
type Link = {
  id: string;
  label: string;
  expires: number;
  created: number;
  revoked?: boolean;
  pending?: boolean;
  received?: number;
  offer?: { selection: string; id: string; version: number; publicKey: string; signature?: string };
};
type Choice = { selection: string; label: string; remaining: number };
type Source = Choice &
  ({ offer: Offer } | { invoice: Doc; file: NonNullable<Doc['exports']>[number] });
export type PortalView = {
  configured: boolean;
  choices: Choice[];
  links: Link[];
  url?: string;
  message?: string;
};

function settings(): { endpoint: string; token: string } | undefined {
  const { VOICEINVOICE_PORTAL_URL: base, VOICEINVOICE_PORTAL_TOKEN: token } = process.env;
  if (!base || !token || !/^[\w-]{43,128}$/.test(token) || !URL.canParse(base)) return;
  const url = new URL(base);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/' ||
    !(url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1'))
  )
    return;
  return { endpoint: url.origin, token };
}
function scope(): string {
  return (
    'portal:' +
    hash(JSON.stringify([process.env.VOICEINVOICE_PROFILE_ID ?? 'default', settings()?.endpoint])) +
    ':'
  );
}

async function remote(path: 'status' | 'revoke' | 'publish', body: unknown): Promise<unknown> {
  const config = settings();
  requireThat(config, 'Portal nicht konfiguriert.');
  const response = await fetch(config.endpoint + '/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.token },
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
    body: JSON.stringify(body),
  });
  requireThat(response.ok, 'Portal nicht erreichbar oder Freigabe nicht mehr verfügbar.');
  return response.json();
}

async function sources(tx: Tx): Promise<Source[]> {
  const s = await snapshot(tx);
  const result: Source[] = [];
  for (const offer of await listOffers(tx)) {
    if (
      offer.status !== 'issued' ||
      offer.validUntil < s.today ||
      !s.customers.some((c) => c.id === offer.customerId)
    )
      continue;
    result.push({
      offer,
      selection: hash(JSON.stringify(offer)),
      label:
        'Angebot ' +
        offer.number +
        ' · V' +
        offer.version +
        ' · ' +
        offer.party +
        ' · ' +
        eur(offer.total),
      remaining: 0,
    });
  }
  for (const invoice of s.docs) {
    if (
      invoice.direction !== 'out' ||
      invoice.state !== 'approved' ||
      !s.invoices.some((i) => i.id === invoice.id && i.status !== 'CANCELLED')
    )
      continue;
    for (const [index, file] of (invoice.exports ?? []).entries()) {
      const f = invoice.fields;
      result.push({
        invoice,
        file,
        remaining: outstanding(invoice),
        selection: hash(JSON.stringify([invoice, file.digest])),
        label:
          'Rechnung ' +
          f.number +
          ' · ' +
          f.party +
          ' · ' +
          eur(f.gross) +
          ' · ' +
          file.format.toUpperCase() +
          ' ' +
          (index + 1),
      });
    }
  }
  return result;
}

function giroCode(payee: string, iban: string, number: string, amount: number): string {
  requireThat(
    amount > 0 &&
      amount <= 999999999.99 &&
      /^DE\d{20}$/.test(iban) &&
      BigInt(iban.slice(4) + '1314' + iban.slice(2, 4)) % 97n === 1n &&
      /^[^\p{Cc}\p{Cf}]{1,70}$/u.test(payee) &&
      /^[^\p{Cc}\p{Cf}]{1,140}$/u.test(number),
    'Überweisungsdaten prüfen oder ohne GiroCode freigeben.'
  );
  // EPC069-12, version 002, UTF-8. BIC, purpose code and structured reference are empty.
  const bytes = Buffer.from(
    ['BCD', '002', '1', 'SCT', '', payee, iban, 'EUR' + amount.toFixed(2), '', '', number].join(
      '\n'
    )
  );
  requireThat(bytes.length <= 331, 'Zahlungsdaten zu lang für einen GiroCode.');
  const code = qrcode(0, 'M');
  code.addData(bytes.toString('latin1'), 'Byte');
  code.make();
  return code.createDataURL(5, 20);
}

async function invoicePayload(
  tx: Tx,
  source: Extract<Source, { invoice: Doc }>,
  payment: boolean
): Promise<object> {
  const { invoice, file, remaining } = source;
  const bytes = Buffer.from(await original(tx, file.digest));
  const xml = file.format === 'pdf' ? await attachment(bytes) : bytes;
  requireThat(xml, 'Rechnungs-XML fehlt.');
  const { fields, buyer } = readXml(xml);
  const f = invoice.fields;
  requireThat(
    fields.number === f.number && fields.gross === f.gross && buyer === f.party.trim(),
    'Export passt nicht zur Rechnung.'
  );
  const payee = fields.party,
    iban = fields.iban.replace(/\s/g, '').toUpperCase();
  return {
    kind: 'invoice',
    number: f.number,
    party: f.party,
    issuer: payee,
    issue: f.issue,
    due: f.due,
    net: f.net,
    tax: f.tax,
    total: f.gross,
    items: invoice.items,
    format: file.format,
    attachment: bytes.toString('base64'),
    ...(payment
      ? {
          payment: {
            amount: remaining,
            payee,
            iban,
            qr: giroCode(payee, iban, f.number, remaining),
          },
        }
      : {}),
  };
}

function endOfDay(day: string): number {
  // Determine Berlin's UTC offset after the seasonal time change, if any.
  const noon = Date.parse(day + 'T12:00:00Z');
  const localHour = Number(
    new Intl.DateTimeFormat('de-DE', {
      timeZone: 'Europe/Berlin',
      hour: 'numeric',
      hourCycle: 'h23',
    })
      .formatToParts(noon)
      .find((p) => p.type === 'hour')!.value
  );
  return noon + (24 - localHour) * 3600000;
}

async function prepare(
  tx: Tx,
  cmd: Extract<Action, { type: 'publish' }>
): Promise<{ link: Link; payload: object }> {
  const source = (await sources(tx)).find((c) => c.selection === cmd.selection);
  requireThat(source, 'Dokument geändert oder nicht mehr freigabefähig. Bitte neu laden.');
  const created = Date.now();
  const link: Link = {
    id: randomBytes(32).toString('base64url'),
    label: source.label,
    created,
    expires: created + cmd.days * 86400000,
  };
  if ('invoice' in source) return { link, payload: await invoicePayload(tx, source, cmd.payment) };
  const o = source.offer;
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  link.expires = Math.min(link.expires, endOfDay(o.validUntil));
  link.offer = {
    selection: source.selection,
    id: o.id,
    version: o.version,
    publicKey: keys.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
  };
  return {
    link,
    payload: {
      kind: 'offer',
      number: o.number + ' · V' + o.version,
      party: o.party,
      issuer: o.issuer,
      issue: o.issued,
      due: o.validUntil,
      terms: o.terms,
      net: o.subtotal,
      tax: o.taxAmount,
      total: o.total,
      note: o.note,
      items: o.items.map(
        (i) => i.quantity + ' × ' + i.description + ' à ' + eur(i.unitPrice) + ' · ' + eur(i.total)
      ),
      privateKey: keys.privateKey.export({ format: 'jwk' }),
    },
  };
}

async function publish(cmd: Extract<Action, { type: 'publish' }>): Promise<string> {
  const { link, payload } = await transaction((tx) => prepare(tx, cmd));
  const key = randomBytes(32),
    iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(link.id));
  const plain = JSON.stringify({ ...payload, created: link.created, expires: link.expires });
  const envelope = Buffer.concat([
    iv,
    cipher.update(plain, 'utf8'),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString('base64');
  z.object({ ok: z.literal(true) }).parse(
    await remote('publish', {
      id: link.id,
      expires: link.expires,
      publicKey: link.offer?.publicKey ?? '',
      envelope,
    })
  );
  try {
    await transaction(async (tx) => {
      requireThat(
        (await sources(tx)).some((s) => s.selection === cmd.selection),
        'Dokument zwischenzeitlich geändert.'
      );
      await option(tx, scope() + link.id, JSON.stringify(link));
    });
  } catch (error) {
    await remote('revoke', { id: link.id }).catch(() => undefined);
    throw error;
  }
  // Only this response contains the secret. No database or remote copy.
  return settings()!.endpoint + '/#' + link.id + '.' + key.toString('base64url');
}

async function lookup(tx: Tx, id: string): Promise<Link> {
  const row = await tx.financeOption.findUnique({ where: { id: scope() + id } });
  requireThat(row, 'Freigabe nicht im aktiven Profil.');
  return JSON.parse(row.value) as Link;
}

async function applyLink(cmd: Extract<Action, { type: 'revoke' | 'accept' }>): Promise<string> {
  const link = await transaction((tx) => lookup(tx, cmd.id));
  if (cmd.type === 'revoke') {
    requireThat(!link.revoked, 'Freigabe bereits widerrufen.');
    const { accepted } = z
      .object({ ok: z.literal(true), accepted: z.boolean() })
      .parse(await remote('revoke', { id: link.id }));
    await transaction(async (tx) =>
      option(
        tx,
        scope() + link.id,
        JSON.stringify({ ...(await lookup(tx, link.id)), revoked: true, pending: accepted })
      )
    );
    return accepted && !link.received
      ? 'Freigabe widerrufen. Bereits vorliegende Annahme separat abrufen.'
      : 'Freigabe widerrufen.';
  }
  requireThat(
    link.offer && !link.received && (!link.revoked || link.pending),
    'Keine offene Angebotsfreigabe.'
  );
  const receipt = z
    .object({ signature: z.string().max(100).nullable(), received: z.number().int().nullable() })
    .parse(await remote('status', { id: link.id }));
  requireThat(receipt.signature && receipt.received, 'Noch keine Annahme eingegangen.');
  const publicKey = createPublicKey({
    type: 'spki',
    format: 'der',
    key: Buffer.from(link.offer.publicKey, 'base64'),
  });
  requireThat(
    receipt.received >= link.created &&
      receipt.received < link.expires &&
      verify(
        'sha256',
        Buffer.from('voiceinvoice/accept/' + link.id),
        { key: publicKey, dsaEncoding: 'ieee-p1363' },
        Buffer.from(receipt.signature, 'base64')
      ),
    'Annahme konnte nicht bestätigt werden.'
  );
  const proof = { ...link.offer, signature: receipt.signature };
  const received = receipt.received;
  await transaction(async (tx) => {
    const current = await lookup(tx, cmd.id);
    requireThat(!current.received && (!current.revoked || current.pending), 'Freigabe bearbeitet.');
    const originalOffer = (await listOffers(tx)).find((o) => o.id === proof.id);
    requireThat(
      originalOffer && hash(JSON.stringify(originalOffer)) === proof.selection,
      'Angebot zwischenzeitlich geändert.'
    );
    await acceptOffer(tx, proof.id, proof.version, 'portal', received);
    await option(
      tx,
      scope() + link.id,
      JSON.stringify({ ...current, offer: proof, received, pending: false })
    );
  });
  return 'Annahme geprüft und im Angebot vermerkt.';
}

/**
 * Dispatch a local portal operation. No remote request takes place on page load.
 * @param cmd - Validated operator command.
 * @returns Publishable documents, scoped history and one-time link where applicable.
 */
export async function portal(cmd: Action): Promise<PortalView> {
  const url = cmd.type === 'publish' ? await publish(cmd) : undefined;
  const message = cmd.type === 'accept' || cmd.type === 'revoke' ? await applyLink(cmd) : undefined;
  return transaction(async (tx) => {
    const choices = (await sources(tx)).map(({ selection, label, remaining }) => ({
      selection,
      label,
      remaining,
    }));
    const rows = await tx.financeOption.findMany({ where: { id: { startsWith: scope() } } });
    const links = rows
      .map((row) => JSON.parse(row.value) as Link)
      .sort((a, b) => b.created - a.created);
    return {
      choices,
      links,
      configured: !!settings(),
      ...(url ? { url } : {}),
      ...(message ? { message } : {}),
    };
  });
}
