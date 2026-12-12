import type { NextApiRequest, NextApiResponse } from 'next';
import { command, ControlError } from '@voiceinvoice/agent-control';
import { control, providers } from '@/lib/server/agents';

/**
 * Expose administration only to the authenticated desktop or a local development window.
 * @param req - Same-origin request checked by desktop middleware.
 * @param res - Uncached profile snapshot.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  const token = process.env.VOICEINVOICE_DESKTOP_TOKEN;
  const local =
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '') &&
    /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.host ?? '');
  if (
    !local ||
    (token
      ? req.headers['x-voiceinvoice-desktop'] !== token
      : process.env.NODE_ENV !== 'development')
  ) {
    res.status(403).end();
    return;
  }
  try {
    if (req.method === 'POST') {
      const parsed = command.safeParse(req.body);
      if (!req.headers['content-type']?.startsWith('application/json') || !parsed.success) {
        res.status(400).end();
        return;
      }
      await control.update(parsed.data);
    } else if (req.method !== 'GET') {
      res.status(405).end();
      return;
    }
    res.status(200).json({ ...(await control.snapshot()), providers: providers() });
  } catch (error) {
    res.status(error instanceof ControlError ? 409 : 503).end();
  }
}
