/**
 * Per-credential Yuki session cache. Authenticate(accessKey) returns a
 * session ID valid for ~24h. We store only the session ID keyed by a hash of
 * the credential identity — never the access key.
 */
import { credentialIdentity } from './auth.js';
import type { YukiCredentials } from './types.js';

/** Refresh a bit early so we don't race the 24h expiry. */
const SESSION_TTL_MS = 23 * 60 * 60 * 1000;

interface CachedSession {
  sessionId: string;
  expiresAt: number;
}

const cache = new Map<string, CachedSession>();

export function getCachedSession(creds: YukiCredentials, now = Date.now()): string | undefined {
  const entry = cache.get(credentialIdentity(creds));
  if (!entry) return undefined;
  if (entry.expiresAt <= now) {
    cache.delete(credentialIdentity(creds));
    return undefined;
  }
  return entry.sessionId;
}

export function setCachedSession(creds: YukiCredentials, sessionId: string, now = Date.now()): void {
  cache.set(credentialIdentity(creds), { sessionId, expiresAt: now + SESSION_TTL_MS });
}

export function invalidateSession(creds: YukiCredentials): void {
  cache.delete(credentialIdentity(creds));
}

/** Test-only. */
export function resetSessionCache(): void {
  cache.clear();
}

/** Test-only introspection. */
export function sessionCacheSize(): number {
  return cache.size;
}
