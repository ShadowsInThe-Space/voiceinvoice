import type { NextApiRequest, NextApiResponse } from 'next';
import { ControlError } from '@voiceinvoice/agent-control';
import { businessReport } from '@voiceinvoice/financial-engine';
import { z } from 'zod';
import { localOperator } from '@/lib/server/local';
import { control } from '@/lib/server/agents';
import { completeOnNeobox } from '@/lib/server/neobox';
import { load } from '@/lib/finance/service';
import { actions, briefingInput, priorities, type Action } from '@/lib/business/briefing';

const agent = { actor: 'business-briefing', scopes: ['finance:summary', 'text'] } as const;

async function rank(order: Action[]): Promise<Action[]> {
  if (order.length < 2) return order;
  const raw = await completeOnNeobox(
    'Priorisiere die vorliegenden betrieblichen Aufgaben nach Dringlichkeit. Antworte nur als JSON mit dem Feld order, einer Liste aller Schlüssel, jeweils genau einmal. ' +
      JSON.stringify(order.map((key) => ({ key, task: actions[key].title }))),
    true
  );
  const ranked = z
    .strictObject({ order: z.array(z.enum(order)).length(order.length) })
    .parse(JSON.parse(raw));
  if (new Set(ranked.order).size !== order.length) throw new Error('Invalid ranking');
  return ranked.order;
}

/**
 * Compute a report in the selected profile. Only known task labels may reach the optional model.
 * @param req - Authenticated desktop request with planning assumptions.
 * @param res - Uncached aggregates or a generic failure.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!localOperator(req)) {
    res.status(403).end();
    return;
  }
  if (req.method !== 'POST') {
    res.status(405).end();
    return;
  }
  const parsed = briefingInput.safeParse(req.body);
  if (!parsed.success || !req.headers['content-type']?.startsWith('application/json')) {
    res.status(400).end();
    return;
  }
  const { prioritize, ...options } = parsed.data;
  try {
    const report = await control.run(agent, 'finance:summary', 'business_briefing', async () =>
      businessReport(await load(), options)
    );
    const order = priorities(report);
    const ranked = prioritize
      ? await control.run(agent, 'text', 'business_priorities', () => rank(order))
      : order;
    res.status(200).json({ report, order: ranked });
  } catch (error) {
    res.status(error instanceof ControlError ? 403 : 422).end();
  }
}
