import { defaultProfile } from './local';
/**
 * Only forward data to an explicit TLS endpoint without embedded access credentials.
 * @param value - Configured webhook URL.
 * @returns An allowed URL for this profile, if configured.
 */
export function configuredWebhook(value?: string): string | undefined {
  if (!value || !defaultProfile()) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch {
    return undefined;
  }
  return undefined;
}
