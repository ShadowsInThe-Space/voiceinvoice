import { ControlError } from '@voiceinvoice/agent-control';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ToolSchema,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  calculateInvoice,
  calculateVat,
  forecastInput,
  invoiceInput,
  vatInput,
} from '@voiceinvoice/financial-engine';
import { type DesktopInvoices, DraftError, draftInput, fingerprint } from './invoices.js';

/** Least-privilege capabilities. An HTTP token may narrow but never expand this list. */
export const scopes = [
  'finance:calculate',
  'finance:summary',
  'customers:lookup',
  'invoices:lookup',
  'invoices:draft',
] as const;
export type Scope = (typeof scopes)[number];

/** Immutable authorization context for a single stdio process or HTTP request. */
export interface Principal {
  actor: string;
  scopes: readonly Scope[];
}

const money = z.string().regex(/^(?:0|[1-9]\d{0,11})\.\d{2}$/);
const validation = invoiceInput.extend({
  expected: z.strictObject({ subtotal: money, taxAmount: money, total: money }),
});

interface Operation {
  scope: Scope;
  definition: Tool;
  invoke: (args: unknown) => Promise<Record<string, unknown>>;
}

/**
 * Bind tool discovery and execution to the same capability registry.
 * @param principal - Trusted process identity or validated token principal.
 * @param db - Optional desktop profile. Without it only calculation tools are available.
 * @returns A fresh protocol server for one connection.
 */
export function createServer(principal: Principal, db?: DesktopInvoices): Server {
  const server = new Server(
    { name: 'voiceinvoice', version: '0.1.0' },
    { capabilities: { tools: {} } }
  );
  const tools = new Map<string, Operation>();
  function register<S extends z.ZodObject>(
    name: string,
    scope: Scope,
    description: string,
    schema: S,
    run: (input: z.output<S>) => Record<string, unknown> | Promise<Record<string, unknown>>
  ): void {
    if (!principal.scopes.includes(scope)) return;
    const inputSchema = z.toJSONSchema(schema, { target: 'draft-7', io: 'input' });
    tools.set(name, {
      scope,
      definition: {
        name,
        description,
        inputSchema: ToolSchema.shape.inputSchema.parse(inputSchema),
        annotations: {
          readOnlyHint: scope !== 'invoices:draft',
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      invoke: async (args) => {
        const input = schema.parse(args);
        if (!db) return run(input);
        const execute = async (): Promise<Record<string, unknown>> => run(input);
        if (scope !== 'invoices:draft') return db.control.run(principal, scope, name, execute);
        const { customerId, requestId, ...invoice } = draftInput.parse(input);
        return db.control.run(principal, scope, name, execute, {
          id: fingerprint(principal.actor, customerId, requestId, invoice),
          count: invoice.items.length,
          total: calculateInvoice(invoice).total,
        });
      },
    });
  }

  register(
    'invoice_calculate',
    'finance:calculate',
    'Berechnet Netto, Rabatt, Umsatzsteuer und Brutto. Dezimalwerte als Zeichenketten mit Punkt übergeben.',
    invoiceInput,
    calculateInvoice
  );
  register(
    'finance_calculate_vat',
    'finance:calculate',
    'Berechnet Umsatzsteuer und Brutto aus einem EUR-Nettobetrag.',
    vatInput,
    calculateVat
  );
  register(
    'invoice_validate',
    'finance:calculate',
    'Vergleicht die angegebenen Summen mit den berechneten Beträgen. Keine rechtliche Prüfung.',
    validation,
    ({ expected, ...input }) => {
      const actual = calculateInvoice(input);
      const mismatches = (['subtotal', 'taxAmount', 'total'] as const).filter(
        (key) => actual[key] !== expected[key]
      );
      return { valid: mismatches.length === 0, mismatches, actual };
    }
  );

  if (db) {
    register(
      'finance_briefing',
      'finance:summary',
      'Tagesüberblick in EUR. Offene Posten, Überfälligkeiten, Entwürfe, Kündigungsfristen und Monatssummen. Keine personenbezogenen Einzeldaten.',
      z.strictObject({}),
      () => db.report({})
    );
    register(
      'finance_tax_forecast',
      'finance:summary',
      'Planung in EUR nach Belegdatum bis heute. Optionale Gewinnrücklage in Prozent. Vorsteuer vor Prüfung, keine Steuererklärung.',
      forecastInput,
      async (options) => (await db.report(options)).tax
    );
    register(
      'customer_search',
      'customers:lookup',
      'Exakter Name. Bei mehreren Treffern erst den Menschen fragen.',
      z.strictObject({ name: z.string().trim().min(1).max(200) }),
      ({ name }) => db.customers(name)
    );
    register(
      'invoice_search',
      'invoices:lookup',
      'Status und Gesamtbetrag zu einer exakten Rechnungsnummer.',
      z.strictObject({ number: z.string().trim().min(1).max(128) }),
      ({ number }) => db.lookup(number)
    );
    register(
      'invoice_create_draft',
      'invoices:draft',
      'Speichert einen Entwurf zur manuellen Prüfung. Für Wiederholungen dieselbe requestId (UUID) verwenden. Kein Versand.',
      draftInput,
      (input) => db.create(principal.actor, input)
    );
  }
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const allowed = db ? await db.control.available(principal) : principal.scopes;
    return {
      tools: [...tools.values()].filter((t) => allowed.includes(t.scope)).map((t) => t.definition),
    };
  });
  server.setRequestHandler(CallToolRequestSchema, async ({ params }): Promise<CallToolResult> => {
    const operation = tools.get(params.name);
    let outcome = 'OK';
    try {
      if (!operation) throw new DraftError('TOOL_UNAVAILABLE');
      const result = await operation.invoke(params.arguments);
      return {
        structuredContent: result,
        content: [{ type: 'text', text: JSON.stringify(result) }],
      };
    } catch (error) {
      if (error instanceof DraftError || error instanceof ControlError) outcome = error.message;
      else if (error instanceof z.ZodError || error instanceof RangeError)
        outcome = 'INVALID_INPUT';
      else outcome = 'OPERATION_FAILED';
      return { isError: true, content: [{ type: 'text', text: outcome }] };
    } finally {
      // Never include arguments, raw subject identifiers, DB errors or model output.
      console.error(
        JSON.stringify({
          time: new Date().toISOString(),
          actor: principal.actor,
          tool: operation?.definition.name ?? 'unknown',
          outcome,
        })
      );
    }
  });
  return server;
}
