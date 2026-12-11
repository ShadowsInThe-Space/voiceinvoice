import type { NextApiRequest, NextApiResponse } from 'next';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { GoogleChirpClient } from '@voiceinvoice/privacy-engine';
import formidable from 'formidable';
import { readFile, unlink } from 'node:fs/promises';
import { PrismaClient } from '@/generated/prisma';
import { generateExtractionPrompt } from '../../../lib/ai/invoice-keywords';
import {
  buildVoiceInvoiceDraft,
  parseVoiceExtraction,
  type VoiceExtraction,
  type VoiceInvoiceDraft,
} from '../../../lib/pipeline/voice-invoice-draft';

const prisma = new PrismaClient();

export const config = { api: { bodyParser: false } };

type VoiceProcessResponse =
  | { success: true; transcription: string; confidence: number; invoice: VoiceInvoiceDraft }
  | { success: false; error: string };

async function transcribe(audio: Buffer): Promise<string> {
  try {
    const projectId = process.env.GOOGLE_CLOUD_PROJECT;
    if (!projectId) throw new Error('Missing GOOGLE_CLOUD_PROJECT environment variable');
    const chirp = new GoogleChirpClient({
      projectId,
      location: process.env.GOOGLE_CLOUD_LOCATION || 'eu',
      recognizerId: process.env.CHIRP3_RECOGNIZER || 'invoice-chirp3-de',
    });
    const result = await chirp.transcribeWithRedaction(audio, 'de-DE', {
      redactEmails: true,
      redactPhoneNumbers: true,
    });
    return result.text;
  } catch (error) {
    throw new Error(
      `Transcription service failed: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

async function extractInvoice(transcription: string): Promise<VoiceExtraction> {
  const apiKey = process.env.GEMINI_API_KEY || process.env.NEXT_PUBLIC_GOOGLE_API_KEY;
  if (apiKey) {
    const client = new GoogleGenerativeAI(apiKey);
    const prompt = generateExtractionPrompt(transcription);
    for (const model of ['gemini-3-pro-preview', 'gemini-2.5-flash']) {
      try {
        const response = await client.getGenerativeModel({ model }).generateContent(prompt);
        return parseVoiceExtraction(response.response.text());
      } catch {
        console.warn('[Voice API] Invoice extraction failed with', model);
      }
    }
  }
  return {
    customerName: 'Unbekannt',
    items: [{ description: transcription, quantity: 1, unitPrice: 0 }],
  };
}

/**
 * Transcribes a multipart audio upload and returns an unsaved invoice preview.
 * @param req - POST request containing the recording in the audio field.
 * @param res - Receives the draft, or an HTTP error on upload or transcription failure.
 */
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<VoiceProcessResponse>
): Promise<void> {
  if (req.method !== 'POST') {
    res.status(405).json({ success: false, error: 'Method not allowed' });
    return;
  }

  try {
    const [, files] = await formidable({}).parse(req);
    const audioFile = files.audio?.[0];
    if (!audioFile) {
      res.status(400).json({ success: false, error: 'Missing audio file' });
      return;
    }
    const audio = await readFile(audioFile.filepath).finally(() =>
      unlink(audioFile.filepath).catch(() => console.warn('[Voice API] Upload cleanup failed'))
    );
    const transcription = await transcribe(audio);
    if (!transcription?.trim()) {
      res.status(400).json({ success: false, error: 'Keine Sprache im Audio erkannt' });
      return;
    }

    const extraction = await extractInvoice(transcription);
    const customers = await prisma.customer
      .findMany({
        where: { deletedAt: null },
        select: { id: true, name: true },
      })
      .catch(() => {
        console.warn('[Voice API] Customer lookup failed');
        return [];
      });

    res.status(200).json({
      success: true,
      transcription,
      confidence: extraction.confidence ?? 0.95,
      invoice: buildVoiceInvoiceDraft(extraction, customers),
    });
  } catch (error) {
    console.error('[Voice API] Voice processing failed');
    const message = error instanceof Error ? error.message : 'Voice processing failed';
    res.status(500).json({
      success: false,
      error:
        process.env.NODE_ENV === 'production'
          ? 'Voice processing temporarily unavailable'
          : message,
    });
  }
}
