import type { NextApiRequest, NextApiResponse } from 'next';
import { transcribeRecording } from '@/lib/server/voice/inference';
import { isAudioType } from '@/lib/server/voice/upload';

export const config = { api: { bodyParser: { sizeLimit: '10mb' } } };

/**
 * Accept the existing base64 speech request from chat and the legacy voice pipeline.
 * @param req
 * @param res
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Method not allowed' });
    return;
  }
  const { audio, mimeType } = req.body ?? {};
  const mime = typeof mimeType === 'string' ? mimeType.split(';')[0] : '';
  if (typeof audio !== 'string' || !audio || !isAudioType(mime)) {
    res.status(400).json({ success: false, error: 'Invalid audio data' });
    return;
  }
  try {
    const data = Buffer.from(audio, 'base64');
    if (!data.length) {
      res.status(400).json({ success: false, error: 'Empty recording' });
      return;
    }
    const text = await transcribeRecording(data, mime);
    if (!text.trim()) {
      res.status(400).json({ success: false, error: 'Keine Sprache im Audio erkannt' });
      return;
    }
    res
      .status(200)
      .json({
        success: true,
        text,
        method: process.env.VOICE_STT_PROVIDER === 'chirp' ? 'chirp3' : 'neobox',
      });
  } catch {
    res.status(503).json({ success: false, error: 'Transcription temporarily unavailable' });
  }
}
