import { NextResponse, type NextRequest } from 'next/server';

export const config = { matcher: '/api/:path*' };

/**
 * Authenticate packaged Electron requests before any API handler parses the body.
 * @param request
 */
export function middleware(request: NextRequest): NextResponse {
  const token = process.env.VOICEINVOICE_DESKTOP_TOKEN;
  const headers = request.headers;
  if (token && headers.get('x-voiceinvoice-desktop') !== token) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const origin = headers.get('origin');
  const expected = request.nextUrl.protocol + '//' + headers.get('host');
  if (headers.get('sec-fetch-site') === 'cross-site' || (origin && origin !== expected)) {
    return NextResponse.json({ success: false, error: 'Invalid origin' }, { status: 403 });
  }
  return NextResponse.next();
}
