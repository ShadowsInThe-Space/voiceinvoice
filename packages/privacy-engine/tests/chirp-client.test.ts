import { beforeEach, expect, it, vi } from 'vitest';
import { GoogleChirpClient } from '../src/chirp-client';
import { anonymizeCustomers } from '../src/anonymize-customers';
import { detectPII } from '../src';

const api = vi.hoisted(() => ({ recognize: vi.fn(), createRecognizer: vi.fn(), connect: vi.fn() }));
vi.mock('@google-cloud/speech', () => ({
  v2: {
    SpeechClient: class {
      constructor(config: unknown) {
        api.connect(config);
      }
      recognize = api.recognize;
      createRecognizer = api.createRecognizer;
    },
  },
}));
const audio = Buffer.from('synthetic');
const config = { projectId: 'demo', location: 'europe-west3', recognizerId: 'demo-de' };
const recognize = (client = new GoogleChirpClient(config)) =>
  client.transcribeWithRedaction(audio, 'de-DE', { redactEmails: true, redactPhoneNumbers: true });
const segments = [
  {
    results: [
      { alternatives: [{ transcript: 'Kontakt' }] },
      { alternatives: [{ transcript: 'test@example.invalid' }] },
      {},
    ],
  },
];
beforeEach(() => vi.resetAllMocks());

it('selects the regional recognizer and redacts contact data across segments', async () => {
  api.recognize.mockResolvedValue(segments);
  const result = await recognize();
  expect(api.connect).toHaveBeenCalledWith({ apiEndpoint: 'europe-west3-speech.googleapis.com' });
  expect(api.recognize).toHaveBeenCalledWith(
    expect.objectContaining({
      content: audio,
      recognizer: 'projects/demo/locations/europe-west3/recognizers/demo-de',
    })
  );
  expect(result.text).not.toContain('test@example.invalid');
  expect(result.redactions).toContainEqual({
    type: 'EMAIL',
    original: 'test@example.invalid',
    start: 8,
    end: 28,
  });
});

it.each([{}, { results: [] }])(
  'returns empty speech without creating another recognizer',
  async (response) => {
    api.recognize.mockResolvedValue([response]);
    expect(await new GoogleChirpClient().transcribeWithRedaction(audio, 'de-DE', {})).toEqual({
      text: '',
      redactions: [],
    });
    expect(api.createRecognizer).not.toHaveBeenCalled();
  }
);

it.each([3, 7, 13])('stops on provider error %i', async (code) => {
  api.recognize.mockRejectedValue(Object.assign(new Error('unavailable'), { code }));
  await expect(recognize()).rejects.toThrow('Transcription failed');
  expect(api.recognize).toHaveBeenCalledTimes(1);
});

it.each(['created', 'already exists', 'empty'])(
  'retries missing recognizer once (%s)',
  async (mode) => {
    const promise = vi.fn().mockResolvedValue(undefined);
    api.recognize
      .mockRejectedValueOnce({ code: 5 })
      .mockResolvedValueOnce(mode === 'empty' ? [{}] : segments);
    if (mode === 'already exists') api.createRecognizer.mockRejectedValue({ code: 6 });
    else api.createRecognizer.mockResolvedValue([{ promise }]);
    const result = await recognize();
    expect(api.createRecognizer).toHaveBeenCalledWith(
      expect.objectContaining({
        parent: 'projects/demo/locations/europe-west3',
        recognizerId: 'demo-de',
      })
    );
    expect(api.recognize).toHaveBeenCalledTimes(2);
    expect(result.text.includes('Kontakt')).toBe(mode !== 'empty');
    expect(result.text).not.toContain('@');
  }
);
it('propagates failed provisioning without retrying speech', async () => {
  api.recognize.mockRejectedValue({ code: 5 });
  api.createRecognizer.mockRejectedValue({ code: 7 });
  await expect(recognize()).rejects.toThrow('Failed to create recognizer');
  expect(api.recognize).toHaveBeenCalledTimes(1);
});

it('masks matching customer names and preserves text without usable entities', () => {
  const text = 'Rechnung an Testfalter';
  for (const names of [null, [], ['XY']])
    expect(anonymizeCustomers(text, names).anonymizedText).toBe(text);
  expect(anonymizeCustomers('', ['Testfalter']).entityCount).toBe(0);
  const result = anonymizeCustomers(text, ['Testfalter']);
  expect(result.anonymizedText).not.toContain('Testfalter');
  expect(Object.values(result.tokenMap)).toContain('Testfalter');
  expect(detectPII('a@example.invalid b@example.invalid').map((m) => m.start)).toEqual([0, 18]);
});
