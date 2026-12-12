import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { checkAvailability, transcribeAudio } from '../../src/services/speech-service';
import {
  extractInvoiceData,
  checkAvailability as textAvailable,
} from '../../src/services/gemini-service';
import { validateLicense } from '../../src/services/license-service';
import {
  createMockLicenseStore,
  createPrismaLicenseStore,
  getLicenseStore,
  setLicenseStore,
} from '../../src/services/license-store';
import {
  createCheckoutSession,
  processCompletedCheckout,
  STRIPE_ERRORS,
} from '../../src/services/stripe-service';

const mocks = vi.hoisted(() => ({
  generateContent: vi.fn(),
  findUnique: vi.fn(),
  update: vi.fn(),
  create: vi.fn(),
  retrieve: vi.fn(),
}));
vi.mock('../../src/services/prisma', () => ({ getPrismaClient: () => ({ license: mocks }) }));
vi.mock('@google/generative-ai', async (original) => ({
  ...(await original<typeof import('@google/generative-ai')>()),
  GoogleGenerativeAI: class {
    getGenerativeModel() {
      return mocks;
    }
  },
}));
vi.mock('stripe', () => ({
  default: class {
    checkout = { sessions: mocks };
  },
}));
const key = 'fixture';
const license = {
  licenseKey: key,
  id: '1',
  companyName: 'Fiktiv GmbH',
  status: 'ACTIVE',
  monthlyQuota: 1,
  currentUsage: 0,
  usageResetDate: new Date('2099-01-01'),
  expiresAt: new Date('2099-01-01'),
  createdAt: new Date(),
  updatedAt: new Date(),
};
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('GOOGLE_API_KEY', 'fixture');
  vi.stubEnv('STRIPE_SECRET_KEY', 'fixture');
});
afterEach(() => {
  setLicenseStore(null);
  vi.unstubAllEnvs();
});

it('checks activation and expiration before returning license details', async () => {
  for (const [record, error] of [
    [null, 'INVALID_KEY'],
    [{ ...license, status: 'SUSPENDED' }, 'INACTIVE'],
    [{ ...license, expiresAt: new Date(0) }, 'EXPIRED'],
  ] as const) {
    mocks.findUnique.mockResolvedValueOnce(record);
    expect(await validateLicense(key)).toEqual({ isValid: false, error });
  }
  mocks.findUnique.mockResolvedValueOnce(license);
  expect(await validateLicense(key)).toMatchObject({ isValid: true, details: { currentUsage: 0 } });
});

it.each(['memory', 'prisma'])('enforces quota and resets expired periods with %s', async (kind) => {
  const local = createMockLicenseStore();
  const store = kind === 'memory' ? local : createPrismaLicenseStore({ license: mocks });
  setLicenseStore(store);
  expect(getLicenseStore()).toBe(store);
  mocks.findUnique.mockResolvedValue(null);
  expect(await store.getLicense(key)).toBeNull();
  expect((await store.incrementUsage(key)).success).toBe(false);
  mocks.update.mockRejectedValueOnce(new Error('missing'));
  expect(await store.updateStatus(key, 'SUSPENDED')).toBeNull();
  let record = { ...license, usageResetDate: new Date(0), currentUsage: 1 };
  local.addLicense(record);
  mocks.findUnique.mockImplementation(async () => record);
  mocks.update.mockImplementation(async ({ data }) => {
    record = { ...record, ...data };
    return record;
  });
  expect(await store.getLicense(key)).toMatchObject({ currentUsage: 0 });
  expect(await store.incrementUsage(key)).toEqual({ success: true, currentUsage: 1 });
  expect((await store.incrementUsage(key)).success).toBe(false);
  expect(await store.updateStatus(key, 'SUSPENDED')).toMatchObject({ status: 'SUSPENDED' });
  local.reset();
});

it('fails before sending audio or text if configuration is missing', async () => {
  vi.stubEnv('GOOGLE_API_KEY', '');
  expect(await checkAvailability()).toBe(false);
  expect(await textAvailable()).toBe(false);
  await expect(transcribeAudio(Buffer.from('test'))).rejects.toThrow('GOOGLE_API_KEY');
  await expect(extractInvoiceData('Demo')).rejects.toThrow('GOOGLE_API_KEY');
  expect(mocks.generateContent).not.toHaveBeenCalled();
});
it('handles short, missing and unclear speech and passes audio format to the service', async () => {
  for (const [text, confidence] of [
    ['', 0],
    ['[no speech detected]', 0],
    ['Hallo', 0.7],
    ['Test [unclear]', 0.8],
  ] as const) {
    mocks.generateContent.mockResolvedValueOnce({ response: { text: () => text } });
    expect(
      (await transcribeAudio(Buffer.from('test'), { language: 'de-AT', format: 'wav' })).confidence
    ).toBeCloseTo(confidence);
  }
  expect(mocks.generateContent).toHaveBeenCalledWith([
    expect.stringContaining('Austrian German'),
    { inlineData: { mimeType: 'audio/wav', data: 'dGVzdA==' } },
  ]);
  mocks.generateContent.mockRejectedValueOnce(new Error('unavailable'));
  await expect(
    transcribeAudio(Buffer.from('test'), { language: 'unknown', format: 'unknown' })
  ).rejects.toThrow('Transcription failed');
});
it('recomputes tax instead of trusting model totals', async () => {
  for (const rate of [0, 7, 19, 90]) {
    mocks.generateContent.mockResolvedValueOnce({
      response: {
        text: () =>
          JSON.stringify({
            netAmount: 100,
            taxRate: rate,
            grossAmount: 4,
            customerName: 'Demo',
            currency: 'EUR',
            items: [],
            confidence: 1.2,
          }),
      },
    });
    expect(await extractInvoiceData('Demo')).toMatchObject({
      invoice: { grossAmount: 100 + (rate === 90 ? 19 : rate) },
      confidence: 1,
    });
  }
  mocks.generateContent.mockResolvedValueOnce({ response: { text: () => '{}' } });
  expect(await extractInvoiceData('Demo')).toMatchObject({
    invoice: { grossAmount: 0, items: [] },
  });
  mocks.generateContent.mockResolvedValueOnce({ response: { text: () => 'invalid' } });
  await expect(extractInvoiceData('Demo')).rejects.toThrow('Invoice extraction failed');
});
it('accepts completed checkout only after payment and uses contact fallbacks', async () => {
  const checkout = () =>
    createCheckoutSession(
      'STARTER',
      'Demo',
      'test@example.invalid',
      'https://example.invalid/ok',
      'https://example.invalid/cancel'
    );
  mocks.create
    .mockResolvedValueOnce({ id: 'checkout' })
    .mockResolvedValueOnce({ id: 'checkout', url: 'https://example.invalid/pay' });
  await expect(checkout()).rejects.toThrow();
  await expect(checkout()).resolves.toBeDefined();
  mocks.retrieve.mockResolvedValueOnce(null).mockResolvedValueOnce({ payment_status: 'unpaid' });
  await expect(processCompletedCheckout('unknown')).rejects.toThrow(
    STRIPE_ERRORS.SESSION_NOT_FOUND
  );
  await expect(processCompletedCheckout('pending')).rejects.toThrow(
    STRIPE_ERRORS.PAYMENT_INCOMPLETE
  );
  for (const metadata of [
    {},
    {
      email: 'test@example.invalid',
      companyName: 'Test',
      planId: 'STARTER',
      idempotencyKey: 'demo',
    },
  ]) {
    mocks.retrieve.mockResolvedValueOnce({
      id: 'paid',
      metadata,
      payment_status: 'paid',
      customer_email: 'billing@example.invalid',
    });
    expect(await processCompletedCheckout('paid')).toMatchObject({
      sessionId: 'paid',
      email: metadata.email ?? 'billing@example.invalid',
    });
  }
});

it('recomputes model line prices, net and VAT from the same decimal inputs as desktop', async () => {
  mocks.generateContent.mockResolvedValueOnce({
    response: {
      text: () =>
        JSON.stringify({
          netAmount: 987,
          taxRate: 19,
          items: [{ description: 'Schnitt', quantity: 0.5, unitPrice: 2.01, total: 987 }],
        }),
    },
  });
  expect(await extractInvoiceData('Demo')).toMatchObject({
    invoice: {
      items: [{ total: 1.01 }],
      netAmount: 1.01,
      taxAmount: 0.19,
      grossAmount: 1.2,
    },
  });
});
