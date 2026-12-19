import type { NextApiRequest, NextApiResponse } from 'next';
import { ControlError } from '@voiceinvoice/agent-control';
import { localOperator } from '@/lib/server/local';
import { command, FinanceError } from '@/lib/finance/model';
import { execute, load, download } from '@/lib/finance/service';

export const config = { api: { bodyParser: { sizeLimit: '24mb' }, responseLimit: '16mb' } };
/**
 * Handle authenticated desktop finance requests without caching invoice details.
 * @param req - Incoming desktop request.
 * @param res - Response without cached financial data.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!localOperator(req)) {
    res.status(403).end();
    return;
  }
  try {
    if (req.method === 'GET') {
      if (typeof req.query.id === 'string') {
        const { format, bytes } = await download(
          req.query.id,
          typeof req.query.file === 'string' ? req.query.file : undefined
        );
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', 'attachment; filename="Original.' + format + '"');
        res.send(Buffer.from(bytes));
        return;
      }
      res.json({ state: await load() });
      return;
    }
    if (req.method !== 'POST') {
      res.status(405).end();
      return;
    }
    const input = command.safeParse(req.body);
    if (!input.success || !req.headers['content-type']?.startsWith('application/json')) {
      res
        .status(400)
        .json({ message: 'Eingaben prüfen. Pflichtfelder, Beträge oder Datumswerte ungültig.' });
      return;
    }
    const result = await execute(input.data);
    if (result.csv) {
      res.setHeader('Content-Type', 'text/csv; charset=windows-1252');
      res.setHeader('Content-Disposition', 'attachment; filename="EXTF_Buchungsstapel.csv"');
      res.send(result.csv);
      return;
    }
    res.json(result);
  } catch (error) {
    if (error instanceof ControlError)
      res.status(403).json({ message: 'Agent im Kontrollzentrum gesperrt.' });
    else if (error instanceof FinanceError) res.status(409).json({ message: error.message });
    else
      res.status(422).json({
        message: 'Vorgang fehlgeschlagen. Daten, lokale Dienste und aktuellen Stand prüfen.',
      });
  }
}
