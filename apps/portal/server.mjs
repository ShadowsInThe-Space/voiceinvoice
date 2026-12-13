/** Run behind a dedicated HTTPS reverse proxy. The desktop never listens for portal requests. */
import { createServer } from 'node:http';
import { timingSafeEqual, verify, createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const token = process.env.VOICEINVOICE_PORTAL_TOKEN;
if (!/^[\w-]{43,128}$/.test(token ?? '')) throw new Error('Configure a random portal token.');
const expected = Buffer.from('Bearer ' + token);
process.umask(0o077);
const db = new DatabaseSync(process.env.VOICEINVOICE_PORTAL_DB || 'portal.sqlite');
db.exec(`PRAGMA secure_delete=ON;
  CREATE TABLE IF NOT EXISTS shares (
    id TEXT PRIMARY KEY, expires INTEGER NOT NULL, envelope TEXT,
    publicKey TEXT NOT NULL, signature TEXT, received INTEGER
  )`);
const day = 86400000;
function cleanup() {
  db.prepare('UPDATE shares SET envelope=NULL WHERE expires <= ? AND envelope IS NOT NULL').run(
    Date.now()
  );
  db.prepare('DELETE FROM shares WHERE expires <= ?').run(Date.now() - 30 * day);
}
cleanup();
setInterval(cleanup, 60000).unref();

const files = new Map(
  [
    ['/', ['text/html', 'index.html']],
    ['/client.js', ['text/javascript', 'client.js']],
    ['/style.css', ['text/css', 'style.css']],
  ].map(([path, [mime, file]]) => [path, [mime, readFileSync(new URL(file, import.meta.url))]])
);

function send(res, status, data = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

async function parse(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('limit');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const server = createServer({ requestTimeout: 30000, headersTimeout: 10000 }, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
  );
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  const file = files.get(req.url);
  if (file && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': file[0] + '; charset=utf-8' });
    return res.end(file[1]);
  }
  if (
    req.method !== 'POST' ||
    !['/publish', '/open', '/accept', '/status', '/revoke'].includes(req.url) ||
    req.headers['content-type'] !== 'application/json'
  )
    return send(res, 404);
  if (!['/open', '/accept'].includes(req.url)) {
    const auth = Buffer.from(req.headers.authorization ?? '');
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) return send(res, 401);
  }
  try {
    const { id, expires, envelope, publicKey, signature } = await parse(
      req,
      req.url === '/publish' ? 16 * 1024 * 1024 : 1024
    );
    if (typeof id !== 'string' || !/^[\w-]{43}$/.test(id)) return send(res, 400);
    if (req.url === '/publish') {
      if (
        !Number.isSafeInteger(expires) ||
        expires <= Date.now() ||
        expires > Date.now() + 31 * day ||
        typeof envelope !== 'string' ||
        envelope.length < 40 ||
        !/^[A-Za-z0-9+/]+=*$/.test(envelope) ||
        typeof publicKey !== 'string' ||
        publicKey.length > 180
      )
        return send(res, 400);
      db.prepare('INSERT INTO shares(id,expires,envelope,publicKey) VALUES(?,?,?,?)').run(
        id,
        expires,
        envelope,
        publicKey
      );
      return send(res, 201, { ok: true });
    }
    const row = db.prepare('SELECT * FROM shares WHERE id=?').get(id);
    if (!row) return send(res, 404);
    if (req.url === '/status')
      return send(res, 200, { signature: row.signature, received: row.received });
    if (req.url === '/revoke') {
      db.prepare('UPDATE shares SET envelope=NULL WHERE id=?').run(id);
      return send(res, 200, { ok: true, accepted: !!row.signature });
    }
    if (!row.envelope || row.expires <= Date.now()) return send(res, 410);
    if (req.url === '/open')
      return send(res, 200, { envelope: row.envelope, accepted: !!row.signature });
    if (
      !row.publicKey ||
      row.signature ||
      typeof signature !== 'string' ||
      !/^[a-zA-Z0-9+/]{86}==$/.test(signature)
    )
      return send(res, 409);
    const key = createPublicKey({
      key: Buffer.from(row.publicKey, 'base64'),
      type: 'spki',
      format: 'der',
    });
    if (
      !verify(
        'sha256',
        Buffer.from('voiceinvoice/accept/' + id),
        { key, dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature, 'base64')
      )
    )
      return send(res, 403);
    db.prepare('UPDATE shares SET signature=?,received=? WHERE id=?').run(
      signature,
      Date.now(),
      id
    );
    return send(res, 200, { ok: true });
  } catch {
    return send(res, 400);
  }
});
server.listen(Number(process.env.PORT ?? 3909), '127.0.0.1', () =>
  console.log('Portal ' + server.address().port)
);
