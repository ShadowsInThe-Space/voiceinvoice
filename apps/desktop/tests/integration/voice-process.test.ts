// @vitest-environment node
import { Readable } from 'node:stream';
import type { NextApiRequest, NextApiResponse } from 'next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import transcribe from '../../src/pages/api/speech/transcribe';
import processVoice from '../../src/pages/api/voice/process';

const { chirp, token, customers } = vi.hoisted(() => ({
  chirp: vi.fn(),
  token: vi.fn(),
  customers: vi.fn(),
}));
vi.mock('@voiceinvoice/privacy-engine', async (original) => ({
  ...(await original<typeof import('@voiceinvoice/privacy-engine')>()),
  GoogleChirpClient: class {
    transcribeWithRedaction = chirp;
  },
}));
vi.mock('google-auth-library', () => ({
  GoogleAuth: class {
    getAccessToken = token;
  },
}));
vi.mock('@/generated/prisma', () => ({
  PrismaClient: class {
    customer = { findMany: customers };
  },
}));

const base = 'https://neobox.example.invalid/v1';
const transcript =
  'Rechnung an Musterfalter GmbH, Kontakt demo@example.invalid. Zwei Stunden Beratung zu je achtzig Euro und drei Testdrucke zu fünf Euro.';
const customer = { id: 'demo-1', name: 'Musterfalter GmbH' };
const extraction = {
  customerName: customer.name,
  invoiceNumber: 'TEST-17',
  confidence: 0.88,
  items: [
    { description: 'Beratung', quantity: 2, unitPrice: 80, category: 'Service' },
    { description: 'Testdruck', quantity: 3, unitPrice: 5 },
  ],
};
const remote = vi.fn<typeof fetch>();
const reply = (data: unknown): Response => Response.json(data);
const completion = (data: unknown): Response =>
  reply({ choices: [{ message: { content: JSON.stringify(data) } }] });

function recording(): FormData {
  const form = new FormData();
  form.set('audio', new Blob(['synthetic audio fixture'], { type: 'audio/webm' }), 'demo.webm');
  return form;
}

// Serialize the browser FormData and feed the real multipart parser a Node request stream.
async function submit(form = recording(), headers: Record<string, string> = {}) {
  const payload = new Response(form);
  const bytes = Buffer.from(await payload.arrayBuffer());
  const req = Object.assign(Readable.from([bytes]), {
    method: 'POST',
    headers: {
      host: 'localhost:3002',
      'content-type': payload.headers.get('content-type'),
      'content-length': String(bytes.length),
      ...headers,
    },
  });
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn(), setHeader: vi.fn() };
  await processVoice(req as unknown as NextApiRequest, res as unknown as NextApiResponse);
  return { status: res.status.mock.lastCall?.[0], body: res.json.mock.lastCall?.[0] };
}

describe('multipart voice invoice', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    remote.mockReset();
    vi.stubGlobal('fetch', remote);
    vi.stubEnv('VOICE_STT_PROVIDER', 'neobox');
    vi.stubEnv('NEOBOX_BASE_URL', base);
    vi.stubEnv('NEOBOX_STT_BASE_URL', '');
    vi.stubEnv('NEOBOX_STT_MODEL', 'fixture-whisper');
    vi.stubEnv('NEOBOX_TEXT_MODEL', 'fixture-llama');
    vi.stubEnv('GOOGLE_CLOUD_PROJECT', 'fixture-project');
    vi.stubEnv('VOICE_VERTEX_GEMINI_MODEL', 'gemini-test');
    customers.mockResolvedValue([customer, { id: 'demo-2', name: 'Kartonplanet KG' }]);
    token.mockResolvedValue('fixture-token');
    chirp.mockResolvedValue({ text: transcript });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  async function submitSpeech(mimeType?: string) {
    const req = {
      method: 'POST',
      body: { audio: Buffer.from('synthetic audio').toString('base64'), mimeType },
    };
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    await transcribe(req as unknown as NextApiRequest, res as unknown as NextApiResponse);
    return { status: res.status.mock.lastCall?.[0], body: res.json.mock.lastCall?.[0] };
  }

  it('routes legacy chat recordings through the same redaction and local provider', async () => {
    remote.mockResolvedValueOnce(reply({ text: transcript }));
    const result = await submitSpeech('audio/webm;codecs=opus');
    expect(result.status).toBe(200);
    expect(result.body.method).toBe('neobox');
    expect(result.body.text).toContain('[EMAIL]');
    expect(result.body.text).not.toContain('demo@example.invalid');
    expect(String(remote.mock.calls[0][0])).toBe(base + '/audio/transcriptions');
  });

  it('never retries a failed local chat recording on Google', async () => {
    remote.mockRejectedValueOnce(new Error('local provider unavailable'));
    expect((await submitSpeech('audio/webm')).status).toBe(503);
    expect(remote).toHaveBeenCalledTimes(1);
    expect(chirp).not.toHaveBeenCalled();
    expect(token).not.toHaveBeenCalled();
  });

  it.each([undefined, 'text/html'])(
    'rejects invalid chat media type %s before upload',
    async (mime) => {
      expect((await submitSpeech(mime)).status).toBe(400);
      expect(remote).not.toHaveBeenCalled();
    }
  );

  it('sends one audio file to the selected STT, redacts the local prompt and returns a priced draft', async () => {
    remote
      .mockResolvedValueOnce(reply({ text: transcript }))
      .mockResolvedValueOnce(completion(extraction));
    const result = await submit();
    expect(result.status).toBe(200);
    expect(result.body.invoice).toMatchObject({
      customer,
      customerId: customer.id,
      isExistingCustomer: true,
      status: 'DRAFT',
      number: 'TEST-17',
      items: [
        { total: 160, category: 'Service' },
        { total: 15, category: null },
      ],
      subtotal: 175,
      taxRate: 19,
      taxAmount: 33.25,
      total: 208.25,
    });
    const [[speech, speechInit], [chat, chatInit]] = remote.mock.calls;
    expect(String(speech)).toBe(base + '/audio/transcriptions');
    const form = speechInit?.body as FormData;
    expect(await (form.get('file') as Blob).text()).toBe('synthetic audio fixture');
    expect(form.get('model')).toBe('fixture-whisper');
    expect(form.get('language')).toBe('de');
    expect(String(chat)).toBe(base + '/chat/completions');
    expect(chatInit?.redirect).toBe('error');
    expect(String(chatInit?.body)).not.toContain('demo@example.invalid');
    expect(String(chatInit?.body)).not.toContain('Kartonplanet');
    expect(result.body.transcription).not.toContain('demo@example.invalid');
    expect(chirp).not.toHaveBeenCalled();
    expect(token).not.toHaveBeenCalled();
  });

  it('uses Chirp only when selected and keeps zero tax and confidence', async () => {
    vi.stubEnv('VOICE_STT_PROVIDER', 'chirp');
    remote.mockResolvedValueOnce(completion({ ...extraction, taxRate: 0, confidence: 0 }));
    const { body } = await submit();
    expect(chirp).toHaveBeenCalledWith(Buffer.from('synthetic audio fixture'), 'de-DE', {
      redactEmails: true,
      redactPhoneNumbers: true,
    });
    expect(remote).toHaveBeenCalledTimes(1);
    expect(body).toMatchObject({
      confidence: 0,
      invoice: { taxRate: 0, taxAmount: 0, total: 175 },
    });
  });

  it.each(['empty', 'unavailable'])(
    'stops on %s local STT without sending audio to Google',
    async (failure) => {
      remote.mockResolvedValueOnce(
        failure === 'empty' ? reply({ text: ' ' }) : new Response(null, { status: 503 })
      );
      const result = await submit();
      expect(result.status).toBe(failure === 'empty' ? 400 : 500);
      expect(remote).toHaveBeenCalledTimes(1);
      expect(chirp).not.toHaveBeenCalled();
      expect(token).not.toHaveBeenCalled();
      expect(customers).not.toHaveBeenCalled();
    }
  );

  it('retries unusable local extraction with masked text only at the Frankfurt Vertex endpoint', async () => {
    remote
      .mockResolvedValueOnce(reply({ text: transcript }))
      .mockResolvedValueOnce(completion(null))
      .mockResolvedValueOnce(
        reply({
          candidates: [
            {
              content: {
                parts: [{ text: JSON.stringify({ ...extraction, customerName: '[CUSTOMER_1]' }) }],
              },
            },
          ],
        })
      );
    const result = await submit();
    expect(result.body.invoice.customer).toEqual(customer);
    const [url, init] = remote.mock.calls[2];
    expect(String(url)).toBe(
      'https://europe-west3-aiplatform.googleapis.com/v1/projects/fixture-project/locations/europe-west3/publishers/google/models/gemini-test:generateContent'
    );
    const prompt = JSON.parse(String(init?.body)).contents[0].parts[0].text;
    expect(prompt).toContain('[CUSTOMER_1]');
    for (const value of [
      'demo@example.invalid',
      customer.name,
      'Kartonplanet',
      'synthetic audio fixture',
    ])
      expect(prompt).not.toContain(value);
    expect(init?.redirect).toBe('error');
  });

  it.each([
    'not JSON',
    'null',
    '{"items":[]}',
    '{"items":[{}]}',
    '{"items":"Beratung"}',
    '{"items":[{"unitPrice":"achtzig"}]}',
  ])(
    'returns the transcript-only draft when both extraction attempts are unusable (%s)',
    async (text) => {
      remote
        .mockResolvedValueOnce(reply({ text: transcript }))
        .mockResolvedValueOnce(reply({ choices: [{ message: { content: text } }] }))
        .mockResolvedValueOnce(reply({ candidates: [] }));
      const result = await submit();
      expect(result.status).toBe(200);
      expect(result.body).toMatchObject({
        confidence: 0,
        invoice: {
          customer: { name: 'Unbekannt' },
          total: 0,
          items: [{ description: result.body.transcription }],
        },
      });
    }
  );

  it.each(['fallback disabled', 'customer lookup unavailable'])(
    'keeps the manual draft local when %s',
    async (reason) => {
      if (reason === 'fallback disabled') vi.stubEnv('VOICE_VERTEX_GEMINI_MODEL', '');
      else customers.mockRejectedValueOnce(new Error('fixture failure'));
      remote
        .mockResolvedValueOnce(reply({ text: transcript }))
        .mockResolvedValueOnce(new Response(null, { status: 503 }));
      const result = await submit();
      expect(result.body.invoice.total).toBe(0);
      expect(token).not.toHaveBeenCalled();
    }
  );

  it('rejects unsupported file types and foreign origins before inference', async () => {
    const form = new FormData();
    form.set('audio', new Blob(['fixture'], { type: 'text/plain' }), 'test.txt');
    expect((await submit(form)).status).toBe(415);
    expect((await submit(recording(), { origin: 'https://other.example.invalid' })).status).toBe(
      403
    );
    expect(remote).not.toHaveBeenCalled();
  });

  it('rejects an empty upload or a second file', async () => {
    expect((await submit(new FormData())).status).toBe(400);
    const form = recording();
    form.append('extra', new Blob(['fixture']), 'extra.bin');
    expect((await submit(form)).status).toBe(413);
    expect(remote).not.toHaveBeenCalled();
  });

  it('rejects more than 10 MiB before contacting a provider', async () => {
    const form = new FormData();
    const audio = new Blob([new Uint8Array(10 * 1024 * 1024 + 1)], { type: 'audio/webm' });
    form.set('audio', audio, 'large.webm');
    expect((await submit(form)).status).toBe(413);
    expect(remote).not.toHaveBeenCalled();
  });

  it('omits provider error details, transcript and customer data from route logs and errors', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      remote.mockRejectedValueOnce(new Error(transcript));
      const result = await submit();
      expect(result.body).toEqual({
        success: false,
        error: 'Voice processing temporarily unavailable',
      });
      expect(JSON.stringify(error.mock.calls)).not.toContain(transcript);
    } finally {
      error.mockRestore();
    }
  });
});

vi.mock('@/lib/server/agents', () => ({
  voiceAgent: {},
  chatAgent: {},
  control: {
    available: async () => ['chat'],
    run: (_agent: unknown, _scope: string, _name: string, run: () => Promise<unknown>) => run(),
  },
}));
