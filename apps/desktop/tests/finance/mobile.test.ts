// @vitest-environment node
import { Readable } from 'node:stream';
import type { NextApiRequest, NextApiResponse } from 'next';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { seal } from '../../../mobile/transfer.mjs';
import { openCapture } from '../../src/lib/business/mobile';
import handler from '../../src/pages/api/mobile';

const permission = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/agents', () => ({
  control: { run: permission },
  voiceAgent: { actor: 'voice' },
}));
const audio = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5]);
const image = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3, 4, 5]);
const packet = (payload: Uint8Array, type: string): Promise<{ file: File; key: string }> =>
  seal(new Blob([payload], { type }));

describe('mobile handoff', () => {
  it.each([
    ['audio/webm', audio],
    ['audio/mp4', new Uint8Array([0, 0, 0, 32, 102, 116, 121, 112, 0])],
    ['image/jpeg', image],
    ['image/png', new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0])],
  ] as const)(
    'opens %s from the actual mobile exporter without losing bytes',
    async (type, bytes) => {
      const a = await packet(bytes, type),
        b = await packet(bytes, type);
      expect(a.key).not.toEqual(b.key);
      const plain = await openCapture(a.file, a.key.toUpperCase().replaceAll('-', ' '));
      expect(plain.type).toEqual(type);
      expect(new Uint8Array(await plain.arrayBuffer())).toEqual(bytes);
      await expect(openCapture(a.file, b.key)).rejects.toThrow();
      await expect(openCapture(a.file, 'bad')).rejects.toThrow();
      const altered = new Uint8Array(await a.file.arrayBuffer());
      altered[18] ^= 1;
      await expect(openCapture(new Blob([altered]), a.key)).rejects.toThrow();
      altered[0] ^= 1;
      await expect(openCapture(new Blob([altered]), a.key)).rejects.toThrow();
    }
  );
  it('rejects empty or oversized content, unknown types and false signatures', async () => {
    for (const payload of [new Uint8Array(), new Uint8Array(8388609)])
      await expect(packet(payload, 'audio/webm')).rejects.toThrow();
    await expect(packet(image, 'image/heic')).rejects.toThrow();
    const a = await packet(image, 'audio/webm');
    await expect(openCapture(a.file, a.key)).rejects.toThrow();
    await expect(openCapture(new Blob([]), a.key)).rejects.toThrow();
  });
});

async function submit(
  body = audio,
  token = 'desktop',
  method = 'POST',
  mime = 'audio/webm'
): Promise<{ status: number; data: unknown }> {
  const form = new FormData();
  form.set('audio', new Blob([body], { type: mime }), 'diktat.webm');
  const wire = new Response(form);
  const bytes = Buffer.from(await wire.arrayBuffer());
  const req = Object.assign(Readable.from([bytes]), {
    method,
    socket: { remoteAddress: '127.0.0.1' },
    headers: {
      host: 'localhost:3000',
      'content-length': String(bytes.length),
      'content-type': wire.headers.get('content-type'),
      'x-voiceinvoice-desktop': token,
    },
  });
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn(), setHeader: vi.fn(), end: vi.fn() };
  await handler(req as unknown as NextApiRequest, res as unknown as NextApiResponse);
  return { status: res.status.mock.lastCall?.[0], data: res.json.mock.lastCall?.[0] };
}
describe('Neobox-only mobile preview', () => {
  const send = vi.fn<typeof fetch>();
  beforeEach(() => {
    vi.stubEnv('VOICEINVOICE_DESKTOP_TOKEN', 'desktop');
    vi.stubEnv('NEOBOX_BASE_URL', 'https://fixture.invalid/v1');
    vi.stubEnv('NEOBOX_STT_BASE_URL', '');
    vi.stubEnv('NEOBOX_STT_MODEL', 'synthetic');
    vi.stubEnv('NEOBOX_TEXT_MODEL', 'synthetic');
    vi.stubEnv('VOICE_STT_PROVIDER', 'chirp');
    vi.stubEnv('VOICE_VERTEX_GEMINI_MODEL', 'gemini-test');
    vi.stubGlobal('fetch', send.mockReset());
    permission.mockReset().mockImplementation((_actor, _scope, _task, run) => run());
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  it('requires local access, valid media and control permissions before calling a model', async () => {
    expect((await submit(audio, 'wrong')).status).toBe(403);
    expect((await submit(audio, 'desktop', 'GET')).status).toBe(405);
    expect((await submit(image)).status).toBe(400);
    expect((await submit(image, 'desktop', 'POST', 'image/jpeg')).status).toBe(415);
    permission.mockRejectedValueOnce(new Error('blocked'));
    expect((await submit()).status).toBe(422);
    expect(send).not.toHaveBeenCalled();
  });
  it('protects contact details, ignores model status and prices the preview locally', async () => {
    send
      .mockResolvedValueOnce(
        Response.json({ text: 'Musterfalter · email@example.invalid · 2 Stunden à 80 Euro' })
      )
      .mockResolvedValueOnce(
        Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  customerName: 'Musterfalter',
                  status: 'PAID',
                  items: [{ description: 'Wartung', quantity: 2, unitPrice: 80, total: 1 }],
                }),
              },
            },
          ],
        })
      );
    const reply = await submit();
    expect(reply).toMatchObject({
      status: 200,
      data: { invoice: { total: 190.4, status: 'DRAFT' } },
    });
    expect(JSON.stringify(reply)).not.toContain('email@example.invalid');
    expect(send.mock.calls.map(([url]) => String(url))).toEqual([
      'https://fixture.invalid/v1/audio/transcriptions',
      'https://fixture.invalid/v1/chat/completions',
    ]);
    expect(String(send.mock.calls[1][1]?.body)).not.toContain('email@example.invalid');
    expect(permission.mock.calls.map((call) => call[1])).toEqual(['audio', 'text']);
  });
  it('fails closed on speech, empty input and unusable extraction without a cloud retry', async () => {
    send
      .mockRejectedValueOnce(new Error('private-example'))
      .mockResolvedValueOnce(Response.json({ text: ' ' }))
      .mockResolvedValueOnce(Response.json({ text: 'Wartung' }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: 'invalid' } }] }));
    for (let i = 0; i < 3; i++) {
      const reply = await submit();
      expect(reply.status).toBe(422);
      expect(JSON.stringify(reply)).not.toContain('private-example');
    }
    expect(send).toHaveBeenCalledTimes(4);
  });
});
