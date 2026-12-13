import type { NextApiRequest, NextApiResponse } from 'next';
import { ControlError } from '@voiceinvoice/agent-control';
import { FinanceError } from '@/lib/finance/model';
import { localOperator } from '@/lib/server/local';
import { business } from '@/lib/business/offers';
import { order, type Reply } from '@/lib/business/offers-model';

export const config = { api: { bodyParser: { sizeLimit: '256kb' } } };

/**
 * Serve the local quote and time register to the authenticated desktop operator.
 * @param req - Local request.
 * @param res - Uncached response, without raw provider errors.
 * @returns Completes after writing status or JSON.
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<Reply>
): Promise<void> {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!localOperator(req)) return void res.status(403).end();
  try {
    if (req.method === 'GET') return res.json(await business());
    if (req.method !== 'POST') return void res.status(405).end();
    const input = order.safeParse(req.body);
    if (!input.success || req.headers['content-type']?.split(';')[0] !== 'application/json')
      return res.status(400).json({ error: 'Bitte Pflichtfelder, Preise und Mengen prüfen.' });
    res.json(await business(input.data));
  } catch (error) {
    if (error instanceof ControlError)
      return res.status(403).json({ error: 'Funktion im Kontrollzentrum gesperrt.' });
    if (error instanceof FinanceError) return res.status(409).json({ error: error.message });
    res
      .status(422)
      .json({ error: 'Vorgang fehlgeschlagen. Daten und Dienst prüfen oder manuell eingeben.' });
  }
}
