import type { NextApiRequest, NextApiResponse } from 'next';
import { localOperator } from '@/lib/server/local';
import { FinanceError } from '@/lib/finance/model';
import { portal, portalAction } from '@/lib/business/portal';

export const config = { api: { bodyParser: { sizeLimit: '4kb' } } };

/**
 * Keep the privileged publishing channel behind the local desktop session.
 * @param req - Incoming local request.
 * @param res - No-store response containing at most one one-time decryption link.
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
  const parsed = portalAction.safeParse(req.body);
  if (!parsed.success || req.headers['content-type'] !== 'application/json') {
    res.status(400).json({ message: 'Portalauftrag ungültig.' });
    return;
  }
  try {
    res.json(await portal(parsed.data));
  } catch (error) {
    res.status(409).json({
      message:
        error instanceof FinanceError
          ? error.message
          : 'Bitte Portalverbindung und lokalen Stand prüfen.',
    });
  }
}
