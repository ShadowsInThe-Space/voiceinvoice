import { control, voiceAgent } from '../agents';
import { GoogleAuth } from 'google-auth-library';
import {
  GoogleChirpClient,
  anonymizeCustomers,
  deanonymize,
  detectPII,
} from '@voiceinvoice/privacy-engine';
import { z } from 'zod';
import { generateExtractionPrompt } from '../../ai/invoice-keywords';
import { parseVoiceExtraction, type VoiceExtraction } from '../../pipeline/voice-invoice-draft';
import { completeOnNeobox, transcribeOnNeobox } from '../neobox';

const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
const vertexReply = z.object({
  candidates: z
    .array(
      z.object({ content: z.object({ parts: z.array(z.object({ text: z.string() })).min(1) }) })
    )
    .min(1),
});

/**
 * Mask contact and banking identifiers before invoice text extraction.
 * @param text - German speech transcription.
 * @returns Redacted transcript with quantities and prices preserved.
 */
export function redactContacts(text: string): string {
  let end = 0;
  let result = '';
  for (const match of detectPII(text, ['EMAIL', 'PHONE', 'IBAN', 'TAX_ID'])) {
    if (match.start >= end) result += text.slice(end, match.start) + '[' + match.type + ']';
    end = Math.max(end, match.end);
  }
  return result + text.slice(end);
}

/**
 * Uses exactly one speech provider per recording. A failed local request stays local.
 * @param audio - Uploaded audio bytes.
 * @param mime - Original audio media type.
 * @returns Transcript with detected contact and banking identifiers redacted.
 */
export async function transcribeRecording(audio: Buffer, mime: string): Promise<string> {
  const provider = process.env.VOICE_STT_PROVIDER || 'neobox';
  if (provider === 'neobox')
    return redactContacts(
      await control.run(voiceAgent, 'audio', 'neobox_stt', () => transcribeOnNeobox(audio, mime))
    );
  if (provider !== 'chirp') throw new Error('Invalid voice transcription provider');
  const projectId = process.env.GOOGLE_CLOUD_PROJECT;
  if (!projectId) throw new Error('Missing GOOGLE_CLOUD_PROJECT environment variable');
  const chirp = new GoogleChirpClient({
    projectId,
    location: 'europe-west3',
    recognizerId: process.env.CHIRP3_RECOGNIZER || 'invoice-chirp3-de',
  });
  const { text } = await control.run(voiceAgent, 'audio', 'google_chirp', () =>
    chirp.transcribeWithRedaction(audio, 'de-DE', {
      redactEmails: true,
      redactPhoneNumbers: true,
    })
  );
  return redactContacts(text);
}

async function extractWithVertex(prompt: string, model: string, project: string): Promise<string> {
  if (!/^gemini-[a-z0-9.-]+$/.test(model) || !/^[a-zA-Z0-9-]+$/.test(project))
    throw new Error('Invalid Vertex configuration');
  const url = `https://europe-west3-aiplatform.googleapis.com/v1/projects/${project}/locations/europe-west3/publishers/google/models/${model}:generateContent`;
  const token = await auth.getAccessToken();
  if (!token) throw new Error('Vertex credentials unavailable');
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0,
        responseMimeType: 'application/json',
        maxOutputTokens: 4096,
      },
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error('Regional invoice extraction failed');
  return vertexReply
    .parse(await response.json())
    .candidates[0].content.parts.map((part) => part.text)
    .join('');
}

/**
 * Extracts locally first. An explicitly configured Frankfurt fallback sees a masked transcript.
 * @param text - Redacted invoice transcript.
 * @param customerNames - Local names for masking, or undefined if the lookup failed.
 * @returns Validated model fields or an editable transcript-only draft.
 */
export async function extractVoiceInvoice(
  text: string,
  customerNames: string[] | undefined
): Promise<VoiceExtraction> {
  try {
    return parseVoiceExtraction(
      await control.run(voiceAgent, 'text', 'neobox_extract', () =>
        completeOnNeobox(generateExtractionPrompt(text), true)
      )
    );
  } catch {
    console.warn('[Voice API] Self-hosted extraction unavailable');
  }
  const project = process.env.GOOGLE_CLOUD_PROJECT;
  const model = process.env.VOICE_VERTEX_GEMINI_MODEL;
  if (model && project && customerNames) {
    try {
      const { anonymizedText, tokenMap } = anonymizeCustomers(text, customerNames);
      const reply = await control.run(voiceAgent, 'text', 'google_vertex', () =>
        extractWithVertex(generateExtractionPrompt(anonymizedText), model, project)
      );
      const fields = parseVoiceExtraction(reply);
      if (fields.customerName) fields.customerName = deanonymize(fields.customerName, tokenMap);
      for (const item of fields.items) {
        if (item.description) item.description = deanonymize(item.description, tokenMap);
        if (item.category) item.category = deanonymize(item.category, tokenMap);
      }
      return fields;
    } catch {
      console.warn('[Voice API] Frankfurt extraction unavailable');
    }
  }
  return {
    customerName: 'Unbekannt',
    items: [{ description: text, quantity: 1, unitPrice: 0 }],
    confidence: 0,
  };
}
