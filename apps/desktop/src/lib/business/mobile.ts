const formats = new Map([
  ['image/jpeg', { offset: 0, magic: [255, 216, 255] }],
  ['image/png', { offset: 0, magic: [137, 80, 78, 71, 13, 10, 26, 10] }],
  ['audio/webm', { offset: 0, magic: [26, 69, 223, 163] }],
  ['audio/mp4', { offset: 4, magic: [102, 116, 121, 112] }],
]);

/**
 * Validate the recorded container on both sides of the local desktop API.
 * @param bytes - Original media contents.
 * @param mime - Expected media type.
 * @returns Whether the capture matches the expected signature and size.
 */
export function validCapture(bytes: Uint8Array, mime: string): boolean {
  const format = formats.get(mime);
  return (
    !!format &&
    bytes.length <= 8388608 &&
    format.magic.every((value, index) => bytes[format.offset + index] === value)
  );
}

/**
 * Open a VIM1 handoff in memory. The encrypted format byte also authenticates the MIME type.
 * @param file - Encrypted file from the mobile app.
 * @param code - Transfer key shown separately on the phone.
 * @returns Verified original media for review by the local operator.
 */
export async function openCapture(file: Blob, code: string): Promise<Blob> {
  const hex = code.replace(/[\s-]/g, '');
  // Header, 96-bit nonce, one format byte and a 128-bit GCM tag.
  if (file.size <= 33 || file.size > 8388608 + 33 || !/^[a-f0-9]{32}$/i.test(hex))
    throw new Error('Datei oder Code ungültig.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const header = bytes.subarray(0, 4);
  if (String.fromCharCode(...header) !== 'VIM1') throw new Error('Unbekanntes Format.');
  const raw = Uint8Array.from(hex.match(/../g)!, (part) => parseInt(part, 16));
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
  raw.fill(0);
  const content = new Uint8Array(
    await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.subarray(4, 16), additionalData: header },
      key,
      bytes.subarray(16)
    )
  );
  const type = [...formats.keys()][content[0]];
  const media = content.subarray(1);
  if (!type || !validCapture(media, type)) throw new Error('Medientyp ungültig.');
  return new Blob([media], { type });
}
