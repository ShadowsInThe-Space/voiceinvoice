import type { NextApiRequest } from 'next';
/**
 * Require loopback access and the Electron session secret in production.
 * @param req - Incoming desktop request.
 * @returns Whether the request belongs to the local operator.
 */
export function localOperator(req: NextApiRequest): boolean {
  const token = process.env.VOICEINVOICE_DESKTOP_TOKEN;
  const local =
    ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '') &&
    /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.host ?? '');
  return !(
    !local ||
    (token
      ? req.headers['x-voiceinvoice-desktop'] !== token
      : process.env.NODE_ENV !== 'development')
  );
}
