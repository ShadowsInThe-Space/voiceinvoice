import type { NextApiRequest, NextApiResponse } from 'next';
import { localOperator } from '@/lib/server/local';
import { FinanceError } from '@/lib/finance/model';
import { connectors, connectorAction } from '@/lib/business/connectors';

export const config = { api: { bodyParser: { sizeLimit: '1kb' } } };
/**
 * Return sanitized source status and accept desktop-only import commands.
 * @param req - Authenticated desktop request without credentials or remote URLs.
 * @param res - No-store response containing only local status or fixed errors.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!localOperator(req) || req.headers['sec-fetch-site'] === 'cross-site') {
    res.status(403).end();
    return;
  }
  try {
    if (req.method === 'GET') {
      res.json(await connectors());
      return;
    }
    if (req.method !== 'POST') {
      res.status(405).end();
      return;
    }
    const input = connectorAction.safeParse(req.body);
    if (!input.success || req.headers['content-type']?.split(';')[0] !== 'application/json') {
      res.status(400).end();
      return;
    }
    res.json(await connectors(input.data));
  } catch (error) {
    if (error instanceof FinanceError) res.status(409).json({ message: error.message });
    else res.status(500).json({ message: 'Lokale Verbindungen sind zurzeit nicht verfügbar.' });
  }
}
