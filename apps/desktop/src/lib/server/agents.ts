import { defaultProfile } from './local';
import { AgentControl } from '@voiceinvoice/agent-control';
import { prisma } from './prisma';

export const control = new AgentControl(prisma);
export const voiceAgent = { actor: 'voice', scopes: ['audio', 'text'] } as const;
export const speechAgent = { actor: 'tts', scopes: ['tts'] } as const;
export const chatAgent = { actor: 'chat', scopes: ['chat', 'search'] } as const;

/**
 * Describe configured services without disclosing endpoints or credentials.
 * @returns Provider names shown in the control center.
 */
export function providers(): {
  tts: boolean;
  audio: string;
  text: string;
  fallback: string | null;
  search: string | null;
} {
  const env = process.env;
  const model = (name?: string): string =>
    name && /^[\w./:-]{1,100}$/.test(name) ? name : 'nicht angegeben';
  return {
    tts: Boolean(env.GEMINI_API_KEY || env.NEXT_PUBLIC_GOOGLE_API_KEY),
    audio:
      env.VOICE_STT_PROVIDER === 'chirp'
        ? 'Google Chirp 3 · Frankfurt'
        : 'Neobox · ' + model(env.NEOBOX_STT_MODEL),
    text: 'Neobox · ' + model(env.NEOBOX_TEXT_MODEL),
    fallback:
      env.VOICE_VERTEX_GEMINI_MODEL && env.GOOGLE_CLOUD_PROJECT
        ? 'Google Frankfurt · ' + model(env.VOICE_VERTEX_GEMINI_MODEL)
        : null,
    search:
      defaultProfile() &&
      env.NEOBOX_EMBEDDING_MODEL &&
      (env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL) &&
      (env.SUPABASE_ANON_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
        ? 'Neobox · ' + model(env.NEOBOX_EMBEDDING_MODEL) + ' → Supabase'
        : null,
  };
}
