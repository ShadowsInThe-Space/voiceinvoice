// @vitest-environment node
import { mkdtemp, rm, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NextApiRequest, NextApiResponse } from 'next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import processVoice from '../../src/pages/api/voice/process';

const { parse, transcribe, getModel, generate, findCustomers } = vi.hoisted(() => ({
  parse: vi.fn(),
  transcribe: vi.fn(),
  getModel: vi.fn(),
  generate: vi.fn(),
  findCustomers: vi.fn(),
}));

vi.mock('formidable', () => ({ default: vi.fn(() => ({ parse })) }));
vi.mock('@voiceinvoice/privacy-engine', () => ({
  GoogleChirpClient: vi.fn(() => ({ transcribeWithRedaction: transcribe })),
}));
vi.mock('@google/generative-ai', () => ({
  GoogleGenerativeAI: vi.fn(() => ({ getGenerativeModel: getModel })),
}));
vi.mock('@/generated/prisma', () => ({
  PrismaClient: vi.fn(() => ({ customer: { findMany: findCustomers } })),
}));

const audio = Buffer.from('synthetic audio fixture');
const transcript =
  'Rechnung an Musterfalter, zwei Stunden Beratung zu je 80 Euro und drei Testdrucke zu je fünf Euro.';
const customer = { id: 'test-customer', name: 'Musterfalter GmbH' };
const extraction = {
  customerName: ' Musterfalter ',
  invoiceNumber: 'DEMO-17',
  items: [
    { description: 'Beratung', quantity: 2, unitPrice: 80, category: 'Service' },
    { description: 'Testdruck', quantity: 3, unitPrice: 5 },
  ],
  confidence: 0.88,
};

function modelReply(text: string): { response: { text: () => string } } {
  return { response: { text: (): string => text } };
}

async function submitRecording(): Promise<{ status: number; body: unknown }> {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  await processVoice({ method: 'POST' } as NextApiRequest, res as unknown as NextApiResponse);
  return { status: res.status.mock.lastCall?.[0], body: res.json.mock.lastCall?.[0] };
}

describe('POST /api/voice/process', () => {
  let directory: string;
  let audioPath: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubEnv('GOOGLE_CLOUD_PROJECT', 'synthetic-project');
    vi.stubEnv('GEMINI_API_KEY', 'synthetic-key');
    directory = await mkdtemp(join(tmpdir(), 'voice-process-'));
    audioPath = join(directory, 'audio.webm');
    await writeFile(audioPath, audio);
    parse.mockResolvedValue([
      {},
      { audio: [{ filepath: audioPath, mimetype: 'audio/webm', size: audio.length }] },
    ]);
    transcribe.mockResolvedValue({
      text: transcript,
      redactions: [{ original: 'fixture@example.invalid' }],
    });
    findCustomers.mockResolvedValue([customer, { id: 'other', name: 'Kartonplanet KG' }]);
    getModel.mockReturnValue({ generateContent: generate });
    generate.mockResolvedValue(modelReply(JSON.stringify(extraction)));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await rm(directory, { recursive: true, force: true });
  });

  it('uses the redacted transcript and local customer match to price the preview', async () => {
    const res = await submitRecording();
    expect(transcribe).toHaveBeenCalledWith(audio, 'de-DE', {
      redactEmails: true,
      redactPhoneNumbers: true,
    });
    expect(generate).toHaveBeenCalledTimes(1);
    const [prompt] = generate.mock.calls[0];
    expect(prompt).toContain(transcript);
    expect(prompt).not.toContain('fixture@example.invalid');
    expect(prompt).not.toContain('Kartonplanet');
    expect(findCustomers).toHaveBeenCalledWith({
      where: { deletedAt: null },
      select: { id: true, name: true },
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      transcription: transcript,
      confidence: 0.88,
      invoice: {
        id: expect.stringMatching(/^inv-\d+$/),
        createdAt: expect.any(String),
        number: 'DEMO-17',
        customerId: customer.id,
        customer,
        isExistingCustomer: true,
        status: 'DRAFT',
        items: [
          {
            id: 'item-1',
            description: 'Beratung',
            quantity: 2,
            unitPrice: 80,
            category: 'Service',
            total: 160,
          },
          {
            id: 'item-2',
            description: 'Testdruck',
            quantity: 3,
            unitPrice: 5,
            category: null,
            total: 15,
          },
        ],
        subtotal: 175,
        taxRate: 19,
        taxAmount: 33.25,
        total: 208.25,
      },
    });
    await expect(access(audioPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps an explicit zero tax rate and confidence', async () => {
    generate.mockResolvedValue(
      modelReply(JSON.stringify({ ...extraction, taxRate: 0, confidence: 0 }))
    );
    const res = await submitRecording();
    expect(res.body).toEqual(
      expect.objectContaining({
        confidence: 0,
        invoice: expect.objectContaining({ taxRate: 0, taxAmount: 0, total: 175 }),
      })
    );
  });

  it('retries invalid JSON with Flash and accepts a fenced reply when the customer lookup fails', async () => {
    generate
      .mockResolvedValueOnce(modelReply('Kein JSON'))
      .mockResolvedValueOnce(modelReply('```json\n' + JSON.stringify(extraction) + '\n```'));
    findCustomers.mockRejectedValue(new Error('synthetic lookup failure'));
    const res = await submitRecording();
    expect(getModel.mock.calls).toEqual([
      [{ model: 'gemini-3-pro-preview' }],
      [{ model: 'gemini-2.5-flash' }],
    ]);
    expect(generate.mock.calls[0]).toEqual(generate.mock.calls[1]);
    expect(res.body).toEqual(
      expect.objectContaining({
        invoice: expect.objectContaining({
          customer: { id: 'c-new', name: 'Musterfalter' },
          isExistingCustomer: false,
          total: 208.25,
        }),
      })
    );
  });

  it.each([
    'Kein JSON',
    'null',
    '{"items":[]}',
    '{"items":[{}]}',
    '{"items":"Beratung"}',
    '{"items":[{"unitPrice":"achtzig"}]}',
  ])('returns the editable transcript-only draft for unusable model output %s', async (reply) => {
    generate.mockResolvedValue(modelReply(reply));
    const res = await submitRecording();
    expect(res.status).toBe(200);
    expect(res.body).toEqual(
      expect.objectContaining({
        success: true,
        transcription: transcript,
        invoice: expect.objectContaining({
          customer: { id: 'c-new', name: 'Unbekannt' },
          status: 'DRAFT',
          total: 0,
          items: [
            {
              id: 'item-1',
              description: transcript,
              quantity: 1,
              unitPrice: 0,
              total: 0,
              category: null,
            },
          ],
        }),
      })
    );
  });

  it.each([400, 500])(
    'stops before extraction and deletes the upload on transcription failure (%i)',
    async (status) => {
      if (status === 400) transcribe.mockResolvedValue({ text: '   ' });
      else transcribe.mockRejectedValue(new Error('synthetic transcription failure'));
      const res = await submitRecording();
      expect(res.status).toBe(status);
      expect(res.body).toEqual({
        success: false,
        error:
          status === 400
            ? 'Keine Sprache im Audio erkannt'
            : 'Transcription service failed: synthetic transcription failure',
      });
      expect(getModel).not.toHaveBeenCalled();
      expect(findCustomers).not.toHaveBeenCalled();
      await expect(access(audioPath)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  );

  it('keeps transcript, customer and invoice details out of route logs', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    generate.mockRejectedValueOnce(new Error(transcript));
    await submitRecording();
    const messages = [...log.mock.calls, ...warn.mock.calls]
      .flat()
      .map((value) => (value instanceof Error ? value.message : JSON.stringify(value)))
      .join(' ');
    for (const detail of [transcript, customer.name, extraction.invoiceNumber, audioPath]) {
      expect(messages).not.toContain(detail);
    }
  });
});
