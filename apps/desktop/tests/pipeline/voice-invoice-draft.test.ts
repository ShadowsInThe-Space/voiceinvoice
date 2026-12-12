import { describe, expect, it } from 'vitest';
import { buildVoiceInvoiceDraft } from '../../src/lib/pipeline/voice-invoice-draft';

describe('buildVoiceInvoiceDraft', () => {
  const extraction = { customerName: 'Falter', items: [{ description: 'Probeabzug' }] };

  it('prefers the closest customer above the threshold and keeps the first equal match', () => {
    const customers = [
      { id: 'partial', name: 'Falterwerk KG' },
      { id: 'first', name: 'Falter GmbH' },
      { id: 'second', name: 'Falter AG' },
    ];
    const draft = buildVoiceInvoiceDraft(extraction, customers);
    expect(draft.customer).toEqual(customers[1]);
    expect(draft.customerId).toBe('first');
  });

  it('creates a provisional customer at the 50 percent boundary and defaults missing amounts', () => {
    const draft = buildVoiceInvoiceDraft(extraction, [{ id: 'half', name: 'Falterdrucke' }]);
    expect(draft.customer).toEqual({ id: 'c-new', name: 'Falter' });
    expect(draft.isExistingCustomer).toBe(false);
    expect(draft.number).toMatch(new RegExp('^RE-' + new Date().getFullYear() + '-[A-Z0-9]+$'));
    expect(draft.items[0]).toMatchObject({
      description: 'Probeabzug',
      quantity: 1,
      unitPrice: 0,
      total: 0,
    });
  });
});

it('rounds each half-cent line before adding VAT like the MCP calculator', () => {
  const draft = buildVoiceInvoiceDraft(
    {
      items: ['Schnitt', 'Ton'].map((description) => ({
        description,
        quantity: 0.5,
        unitPrice: 2.01,
      })),
    },
    []
  );
  expect(draft.items.map((item) => item.total)).toEqual([1.01, 1.01]);
  expect(draft).toMatchObject({ subtotal: 2.02, taxAmount: 0.38, total: 2.4 });
});
