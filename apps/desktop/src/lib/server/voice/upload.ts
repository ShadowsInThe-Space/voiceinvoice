import type { IncomingMessage } from 'node:http';
import { Writable } from 'node:stream';
import formidable from 'formidable';

const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const allowedTypes = new Set([
  'audio/webm',
  'audio/wav',
  'audio/ogg',
  'audio/mp4',
  'audio/mpeg',
  'audio/x-wav',
]);

/**
 * Check the media type for both upload formats.
 * @param mime
 */
export function isAudioType(mime: string): boolean {
  return allowedTypes.has(mime);
}

/** A client-facing upload error with a fixed, non-sensitive message. */
export class UploadError extends Error {
  /**
   *
   * @param status
   * @param message
   */
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

/**
 * Reads one size-limited multipart recording directly into memory.
 * @param req - Incoming HTTP request carrying the audio field.
 * @returns Audio bytes and their media type.
 */
export async function readVoiceUpload(
  req: IncomingMessage
): Promise<{ audio: Buffer; mime: string }> {
  if (!/^multipart\/form-data(?:;|$)/i.test(req.headers['content-type'] || '')) {
    throw new UploadError(415, 'Expected multipart audio upload');
  }
  const chunks: Buffer[] = [];
  const form = formidable({
    maxFiles: 1,
    maxFileSize: MAX_AUDIO_BYTES,
    maxTotalFileSize: MAX_AUDIO_BYTES,
    maxFields: 0,
    maxFieldsSize: 1024,
    fileWriteStreamHandler: () =>
      new Writable({
        write(chunk: Buffer, _encoding, done) {
          chunks.push(chunk);
          done();
        },
      }),
  });
  try {
    const [, files] = await form.parse(req);
    const file = files.audio?.[0];
    if (!file) throw new UploadError(400, 'Missing audio file');
    const mime = file.mimetype?.split(';')[0]?.toLowerCase();
    if (!mime || !isAudioType(mime)) throw new UploadError(415, 'Unsupported audio format');
    return { audio: Buffer.concat(chunks, file.size), mime };
  } catch (error) {
    if (error instanceof Error && 'httpCode' in error) {
      if (error.httpCode === 413) throw new UploadError(413, 'Audio upload exceeds allowed limits');
      throw new UploadError(400, 'Invalid audio upload');
    }
    throw error;
  }
}
