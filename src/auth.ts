import { createHash } from 'node:crypto';
import type { YukiCredentials } from './types.js';

/** Stable identity for session cache / rate-limit buckets. Never stores the raw key. */
export function credentialIdentity(creds: YukiCredentials): string {
  const h = createHash('sha256')
    .update(creds.accessKey)
    .update('\0')
    .update(creds.administrationId)
    .update('\0')
    .update(creds.region)
    .update('\0')
    .update(creds.domainId ?? '')
    .digest('hex');
  return h.slice(0, 32);
}

/** Secret material that must never appear in tool output or logs. */
export function credentialSecrets(creds: YukiCredentials, sessionId?: string): string[] {
  const secrets = [creds.accessKey];
  if (sessionId) secrets.push(sessionId);
  return secrets;
}
