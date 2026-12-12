import type { TranscriptionResult } from '../ai/gemini-client';

/**
 * Send voice to the same-origin STT endpoint, retrying only explicit throttling.
 * @param audio
 * @param mimeType
 * @param language
 * @param attempts
 * @param onAttempt
 */
export async function transcribeSpeech(
  audio: string,
  mimeType: string,
  language = 'de-DE',
  attempts = 1,
  onAttempt?: () => void
): Promise<TranscriptionResult> {
  const body = JSON.stringify({ audio, mimeType: mimeType.split(';')[0], language });
  for (let attempt = 1; attempt <= attempts; attempt++) {
    onAttempt?.();
    try {
      const response = await fetch('/api/speech/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        redirect: 'error',
        body,
      });
      if (response.status === 429 && attempt < attempts) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
        continue;
      }
      if (!response.ok) break;
      const result = await response.json();
      if (result.success && typeof result.text === 'string' && result.text.trim()) {
        return { success: true, text: result.text, confidence: result.confidence };
      }
      break;
    } catch {
      return { success: false, error: 'Network error during transcription' };
    }
  }
  return { success: false, error: 'Transcription unavailable' };
}
