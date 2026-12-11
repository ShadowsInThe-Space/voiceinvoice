import type { NextApiRequest, NextApiResponse } from 'next';
import { prisma } from '@/lib/server/prisma';
import {
  buildVoiceInvoiceDraft,
  type VoiceInvoiceDraft,
} from '../../../lib/pipeline/voice-invoice-draft';
import { extractVoiceInvoice, transcribeRecording } from '../../../lib/server/voice/inference';
import { readVoiceUpload, UploadError } from '../../../lib/server/voice/upload';

export const config = { api: { bodyParser: false } };

type VoiceProcessResponse =
  | { success: true; transcription: string; confidence: number; invoice: VoiceInvoiceDraft }
  | { success: false; error: string };

/**
 * Transcribes a multipart audio upload and returns an unsaved invoice preview.
 * @param req - POST request containing the recording in the audio field.
 * @param res - Receives the draft or an error with no provider or customer details.
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<VoiceProcessResponse>
): Promise<void> {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    res.status(405).json({ success: false, error: 'Method not allowed' });
    return;
  }
  const origin = req.headers.origin;
  if (
    req.headers['sec-fetch-site'] === 'cross-site' ||
    (origin && origin !== 'https://' + req.headers.host && origin !== 'http://' + req.headers.host)
  ) {
    res.status(403).json({ success: false, error: 'Cross-origin voice upload denied' });
    return;
  }
  try {
    const { audio, mime } = await readVoiceUpload(req);
    const transcription = await transcribeRecording(audio, mime);
    if (!transcription.trim()) {
      res.status(400).json({ success: false, error: 'Keine Sprache im Audio erkannt' });
      return;
    }
    const customers = await prisma.customer
      .findMany({
        where: { deletedAt: null },
        select: { id: true, name: true },
      })
      .catch(() => {
        console.warn('[Voice API] Customer lookup failed');
        return undefined;
      });
    const extraction = await extractVoiceInvoice(
      transcription,
      customers?.map((customer) => customer.name)
    );
    res.status(200).json({
      success: true,
      transcription,
      confidence: extraction.confidence ?? 0.95,
      invoice: buildVoiceInvoiceDraft(extraction, customers ?? []),
    });
  } catch (error) {
    if (error instanceof UploadError) {
      res.status(error.status).json({ success: false, error: error.message });
      return;
    }
    console.error('[Voice API] Voice processing failed');
    res.status(500).json({ success: false, error: 'Voice processing temporarily unavailable' });
  }
}
