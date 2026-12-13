import { randomUUID } from 'node:crypto';
import { z } from 'zod';

const id = z.string().min(1).max(128);
const permission = z.enum([
  'finance:calculate',
  'finance:summary',
  'customers:lookup',
  'invoices:lookup',
  'invoices:draft',
  'audio',
  'tts',
  'text',
  'chat',
  'search',
]);
const permissions = z.array(permission);
const block = z.object({ actor: id, scope: permission });
const request = z.object({
  id: id,
  actor: id,
  total: z.string(),
  count: z.number(),
  expires: z.number(),
  decision: z.enum(['pending', 'approved', 'denied']),
});
const event = z.object({
  id: id,
  actor: id,
  time: z.number(),
  action: id,
  status: z.enum([
    'running',
    'ok',
    'failed',
    'blocked',
    'pending',
    'approved',
    'denied',
    'expired',
  ]),
});
const schema = z.object({
  stopped: z.boolean(),
  review: z.boolean(),
  blocked: z.array(block),
  agents: z.array(z.object({ actor: id, scopes: permissions, lastSeen: z.number() })),
  requests: z.array(request),
  events: z.array(event),
});

/** Only restrictive changes are allowed. The token and host still determine maximum rights. */
export const command = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('stop'), enabled: z.boolean() }),
  z.strictObject({ type: z.literal('review'), enabled: z.boolean() }),
  block.extend({ type: z.literal('block'), enabled: z.boolean() }).strict(),
  z.strictObject({ type: z.literal('decide'), id, approve: z.boolean() }),
]);

/** Snapshot without prompts, customer references, raw tokens or invoice rows. */
export type Snapshot = z.infer<typeof schema>;
/** A trusted identity and the permissions already granted by the host. */
export interface Agent {
  actor: string;
  scopes: readonly z.infer<typeof permission>[];
}
type Scope = Agent['scopes'][number];
type Event = Snapshot['events'][number];
type Summary = Pick<Snapshot['requests'][number], 'id' | 'total' | 'count'>;

/** Prisma's tagged SQL interface. All data is bound separately from SQL. */
interface Connection {
  $executeRaw(sql: TemplateStringsArray, ...values: unknown[]): Promise<number>;
  $queryRaw<T>(sql: TemplateStringsArray): Promise<T>;
}
interface Profile {
  $transaction<T>(run: (tx: Connection) => Promise<T>): Promise<T>;
}

function initial(): Snapshot {
  return { stopped: false, review: false, blocked: [], agents: [], requests: [], events: [] };
}

function allowed(state: Snapshot, agent: Agent, scope: Scope): boolean {
  return (
    !state.stopped &&
    agent.scopes.includes(scope) &&
    !state.blocked.some((b) => b.actor === agent.actor && b.scope === scope)
  );
}

function remember(state: Snapshot, agent: Agent): void {
  state.agents = [
    { actor: agent.actor, scopes: [...agent.scopes], lastSeen: Date.now() },
    ...state.agents.filter((a) => a.actor !== agent.actor),
  ].slice(0, 100);
}

function record(state: Snapshot, actor: string, action: string, status: Event['status']): string {
  const key = randomUUID();
  state.events.unshift({ id: key, actor, time: Date.now(), action, status });
  state.events.length = Math.min(100, state.events.length);
  return key;
}

/** Safe reason codes for MCP clients. */
export class ControlError extends Error {}

/** SQLite coordinates the desktop and already connected MCP workers on the same profile. */
export class AgentControl {
  /**
   * Bind to the shared profile.
   * @param db - Local desktop profile.
   */
  constructor(private readonly db: Profile) {}

  private async change<T>(fn: (state: Snapshot) => T): Promise<T> {
    return this.db.$transaction(async (tx) => {
      // Also bootstrap older installations. Take SQLite's writer lock before reading a decision.
      await tx.$executeRaw`CREATE TABLE IF NOT EXISTS AgentControl (id INTEGER NOT NULL PRIMARY KEY, state TEXT NOT NULL)`;
      await tx.$executeRaw`INSERT OR IGNORE INTO AgentControl(id,state) VALUES (1,${JSON.stringify(initial())})`;
      const [row] = await tx.$queryRaw<
        { state: string }[]
      >`SELECT state FROM AgentControl WHERE id=1`;
      const state = schema.parse(JSON.parse(row.state));
      const now = Date.now();
      state.requests = state.requests.filter((r) => r.expires > now);
      for (const e of state.events)
        if (e.status === 'running' && now - e.time > 120000) e.status = 'expired';
      const result = fn(state);
      const json = JSON.stringify(schema.parse(state));
      if (json !== row.state)
        await tx.$executeRaw`UPDATE AgentControl SET state=${json} WHERE id=1`;
      return result;
    });
  }

  /**
   * Refresh time-limited decisions.
   * @returns Current policy, requests and bounded recent activity.
   */
  snapshot(): Promise<Snapshot> {
    return this.change((s) => s);
  }

  /**
   * Apply a local operator decision. A policy change invalidates outstanding grants.
   * @param input - Strictly validated desktop action.
   */
  async update(input: unknown): Promise<void> {
    const cmd = command.parse(input);
    await this.change((s) => {
      if (cmd.type === 'decide') {
        const r = s.requests.find((x) => x.id === cmd.id && x.decision === 'pending');
        if (!r || s.stopped) throw new ControlError('STALE_REQUEST');
        r.decision = cmd.approve ? 'approved' : 'denied';
        record(s, r.actor, 'invoice_create_draft', r.decision);
        return;
      }
      if (cmd.type === 'block') {
        s.blocked = s.blocked.filter((b) => b.actor !== cmd.actor || b.scope !== cmd.scope);
        if (cmd.enabled) s.blocked.push({ actor: cmd.actor, scope: cmd.scope });
      } else if (cmd.type === 'stop') s.stopped = cmd.enabled;
      else s.review = cmd.enabled;
      s.requests = [];
      record(
        s,
        cmd.type === 'block' ? cmd.actor : 'desktop',
        cmd.type === 'block' ? cmd.scope : cmd.type,
        cmd.enabled ? 'blocked' : 'ok'
      );
    });
  }

  /**
   * Narrow tool discovery for the current client.
   * @param agent - Authenticated principal.
   * @returns Effective permissions.
   */
  available(agent: Agent): Promise<Scope[]> {
    return this.change((s) => {
      remember(s, agent);
      return agent.scopes.filter((scope) => allowed(s, agent, scope));
    });
  }

  /**
   * Gate each operation independently of cached tool discovery. Never hold a DB lock during inference.
   * @param agent - Authenticated principal.
   * @param scope - Required permission.
   * @param action - Fixed server-side operation name.
   * @param run - Actual provider or database invocation.
   * @param draft - Fingerprint and safe totals for one exact draft.
   * @returns Result of the authorized operation.
   */
  async run<T>(
    agent: Agent,
    scope: Scope,
    action: string,
    run: () => Promise<T>,
    draft?: Summary
  ): Promise<T> {
    const result = await this.change((s) => {
      remember(s, agent);
      if (!allowed(s, agent, scope)) {
        record(s, agent.actor, action, 'blocked');
        return { error: 'AGENT_BLOCKED' };
      }
      if (scope === 'invoices:draft' && s.review) {
        if (!draft) throw new ControlError('MISSING_SUMMARY');
        const r = s.requests.find((x) => x.actor === agent.actor && x.id === draft.id);
        if (!r) {
          if (s.requests.length >= 50) throw new ControlError('QUEUE_FULL');
          s.requests.push({
            ...draft,
            actor: agent.actor,
            expires: Date.now() + 600000,
            decision: 'pending',
          });
          record(s, agent.actor, action, 'pending');
        }
        if (r?.decision !== 'approved')
          return { error: r?.decision === 'denied' ? 'APPROVAL_DENIED' : 'APPROVAL_REQUIRED' };
        s.requests = s.requests.filter((x) => x !== r);
      }
      return { key: record(s, agent.actor, action, 'running') };
    });
    if (result.error) throw new ControlError(result.error);
    let status: Event['status'] = 'failed';
    try {
      const value = await run();
      status = 'ok';
      return value;
    } finally {
      await this.change((s) => {
        const e = s.events.find((x) => x.id === result.key);
        if (e) e.status = status;
      });
    }
  }
}
