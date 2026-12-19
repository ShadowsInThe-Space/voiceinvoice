import { createHash } from 'node:crypto';
import type { NextApiRequest, NextApiResponse } from 'next';
import { generateExtractionPrompt } from '@/lib/ai/invoice-keywords';
import { validCapture } from '@/lib/business/mobile';
import { buildVoiceInvoiceDraft, parseVoiceExtraction } from '@/lib/pipeline/voice-invoice-draft';
import { control, voiceAgent } from '@/lib/server/agents';
import { localOperator } from '@/lib/server/local';
import { completeOnNeobox, transcribeOnNeobox } from '@/lib/server/neobox';
import { redactContacts } from '@/lib/server/voice/inference';
import { readVoiceUpload, UploadError } from '@/lib/server/voice/upload';

export const config = { api: { bodyParser: false } };

/**
 * Process the recording only after desktop review. Mobile never falls back to Google.
 * @param req - Authenticated multipart request from the desktop.
 * @param res - Unsaved preview or a non-sensitive error.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!localOperator(req) || req.headers['sec-fetch-site'] === 'cross-site') {
    res.status(403).end();
    return;
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).end();
    return;
  }
  try {
    const { audio, mime } = await readVoiceUpload(req);
    if (!mime.startsWith('audio/') || !validCapture(audio, mime)) {
      res.status(400).end();
      return;
    }
    const raw = (
      await control.run(voiceAgent, 'audio', 'mobile_stt', () => transcribeOnNeobox(audio, mime))
    ).trim();
    if (!raw || raw.length > 12000) throw new Error('Transcript unavailable');
    const text = redactContacts(raw);
    const fields = parseVoiceExtraction(
      await control.run(voiceAgent, 'text', 'mobile_extract', () =>
        completeOnNeobox(generateExtractionPrompt(text), true)
      )
    );
    // A repeat import of the exact same recording must hit the existing unique invoice number.
    fields.invoiceNumber =
      'MOB-' + createHash('sha256').update(audio).digest('hex').slice(0, 20).toUpperCase();
    res.status(200).json({ text, invoice: buildVoiceInvoiceDraft(fields, []) });
  } catch (error) {
    res
      .status(error instanceof UploadError ? error.status : 422)
      .json({ message: 'Diktat nicht auswertbar. Neobox und Berechtigungen prüfen.' });
  }
}
