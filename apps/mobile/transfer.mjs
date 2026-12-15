const types = ['image/jpeg', 'image/png', 'audio/webm', 'audio/mp4'];
const header = new TextEncoder().encode('VIM1');

/**
 * Seal one capture with a fresh 128-bit transfer key. Only the format version and nonce are public.
 * @param {Blob} media - Original JPEG, PNG or recorded audio.
 * @returns {Promise<{file: File, key: string}>} Ciphertext and a separate human-readable code.
 */
export async function seal(media) {
  const format = types.indexOf(media.type);
  if (format < 0 || !media.size || media.size > 8388608)
    throw new Error('Bitte JPEG, PNG oder eine Aufnahme bis 8 MiB verwenden.');
  const raw = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const secret = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
  const payload = new Uint8Array(media.size + 1);
  payload[0] = format;
  payload.set(new Uint8Array(await media.arrayBuffer()), 1);
  const bytes = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: header },
    secret,
    payload
  );
  const key = Array.from(raw, (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .match(/.{4}/g)
    .join('-');
  raw.fill(0);
  payload.fill(0);
  const file = new File(
    [header, iv, bytes],
    'Aufnahme-' + crypto.randomUUID().slice(0, 8) + '.vimobile',
    { type: 'application/octet-stream' }
  );
  return { file, key };
}
