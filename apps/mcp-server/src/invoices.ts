import { AgentControl } from '@voiceinvoice/agent-control';
import { createHash } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import {
  businessReport,
  type BusinessReport,
  type forecastInput,
  calculateInvoice,
  invoiceInput,
} from '@voiceinvoice/financial-engine';
import { z } from 'zod';
import { PrismaClient } from '../../desktop/src/generated/prisma/index.js';

/** The caller may choose neither the invoice number nor its payment status. */
export const draftInput = invoiceInput.extend({
  customerId: z.string().min(1).max(128),
  requestId: z.uuid(),
});

type Draft = z.infer<typeof draftInput>;

/**
 * Compute a stable internal identifier without storing raw agent or request identifiers.
 * @param parts - Ordered components with explicit JSON boundaries.
 * @returns SHA-256 digest.
 */
export function fingerprint(...parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/** One operator-selected desktop profile per process. No tool accepts database paths. */
export class DesktopInvoices {
  readonly control: AgentControl;
  private readonly db: PrismaClient;

  /**
   * Open only an existing local SQLite file.
   * @param file - Absolute database filename from the host.
   */
  constructor(file: string) {
    if (!isAbsolute(file)) throw new Error('Absolute database path required');
    const path = realpathSync(file);
    if (/[?#]/.test(path) || !statSync(path).isFile()) throw new Error('Invalid database path');
    this.db = new PrismaClient({ datasourceUrl: 'file:' + path, log: [] });
    this.control = new AgentControl(this.db);
  }

  /** Release the connection pool on shutdown. */
  async close(): Promise<void> {
    await this.db.$disconnect();
  }

  /**
   * Resolve a known name to references without disclosing contact or banking details.
   * @param name - Exact customer name.
   * @returns Up to two matches so callers can detect ambiguity.
   */
  async customers(name: string): Promise<{ matches: { id: string }[] }> {
    return {
      matches: await this.db.customer.findMany({
        where: { name, deletedAt: null },
        select: { id: true },
        take: 2,
      }),
    };
  }

  /**
   * Look up a single active invoice by number without exposing free text.
   * @param number - Exact invoice number.
   * @returns Minimal payment and status information.
   */
  async lookup(number: string): Promise<Record<string, unknown>> {
    const invoice = await this.db.invoice.findFirst({
      where: { number, deletedAt: null, customer: { deletedAt: null } },
      select: { id: true, status: true, currency: true, total: true },
    });
    return { invoice: invoice ? { ...invoice, total: invoice.total.toFixed(2) } : null };
  }

  /**
   * Read only the pinned profile. Fail closed if its finance journal is missing or damaged.
   * @param options - Reporting period and assumed reserve, never account or file identifiers.
   * @returns Aggregate counts and amounts, without customer or invoice data.
   */
  async report(options: z.input<typeof forecastInput>): Promise<BusinessReport> {
    return this.db.$transaction(async (tx) => {
      const events = await tx.financeLog.findMany({
        orderBy: { seq: 'asc' },
        select: { payload: true, digest: true },
      });
      const head = await tx.financeOption.findUnique({ where: { id: 'head' } });
      const latest = new Map<string, unknown>();
      let previous = '';
      for (const row of events) {
        previous = createHash('sha256')
          .update(previous + row.payload)
          .digest('hex');
        if (previous !== row.digest) throw new Error('Journal integrity');
        const { doc } = JSON.parse(row.payload);
        latest.set(doc.id, doc);
      }
      if (previous !== (head?.value ?? '')) throw new Error('Journal head');
      const rows = await tx.invoice.findMany({
        where: { deletedAt: null, customer: { deletedAt: null }, currency: 'EUR' },
        select: { id: true, status: true, total: true, dueAt: true },
      });
      const contracts = await tx.financeOption.findMany({
        where: { id: { startsWith: 'contract:' } },
        select: { value: true },
      });
      return businessReport(
        {
          today: new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(new Date()),
          docs: [...latest.values()],
          invoices: rows.map((i) => ({ ...i, due: i.dueAt?.toISOString().slice(0, 10) ?? '' })),
          contracts: contracts.map((c) => JSON.parse(c.value)),
        },
        options
      );
    });
  }

  /**
   * Save only an unissued draft. A nested Prisma create writes all rows atomically.
   * @param actor - Stable pseudonym derived from the verified tenant and principal.
   * @param draft - Validated input with an existing customer reference.
   * @returns Draft reference or a safe retry/conflict result.
   */
  async create(actor: string, draft: Draft): Promise<Record<string, unknown>> {
    const { customerId, requestId, ...input } = draft;
    const calculation = calculateInvoice(input);
    const id = 'mcp-' + fingerprint(actor, requestId);
    const number = 'MCP-' + fingerprint(id, customerId, input).slice(0, 24).toUpperCase();
    const customer = await this.db.customer.findFirst({
      where: { id: customerId, deletedAt: null },
      select: { id: true },
    });
    if (!customer) throw new DraftError('CUSTOMER_UNAVAILABLE');
    const items = input.items.flatMap((item, index) => {
      const { base, discount } = calculation.items[index];
      const lines = [
        {
          description: item.description,
          quantity: Number(item.quantity),
          unitPrice: Number(item.unitPrice),
          total: Number(base),
        },
      ];
      // The desktop schema has no discount field. Keep the quoted price visible.
      if (discount !== '0.00')
        lines.push({
          description: 'Rabatt ' + item.discountPercent + ' %',
          quantity: 1,
          unitPrice: -Number(discount),
          total: -Number(discount),
        });
      return lines;
    });
    const data = {
      id,
      number,
      customer: { connect: { id: customerId, deletedAt: null } },
      currency: 'EUR',
      status: 'DRAFT',
      taxRate: Number(calculation.taxRate),
      subtotal: Number(calculation.subtotal),
      taxAmount: Number(calculation.taxAmount),
      total: Number(calculation.total),
    };
    try {
      await this.db.invoice.create({
        data: { ...data, items: { create: items } },
        select: { id: true },
      });
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'P2002')) throw error;
      const previous = await this.db.invoice.findUnique({
        where: { id },
        select: { number: true, status: true, deletedAt: true },
      });
      if (previous?.number !== number || previous.deletedAt || previous.status !== 'DRAFT')
        throw new DraftError('REQUEST_CONFLICT');
      return { id, number, replayed: true, requiresReview: true };
    }
    return { id, number, replayed: false, requiresReview: true };
  }
}

/** Fixed error codes which can cross the MCP boundary. */
export class DraftError extends Error {}
