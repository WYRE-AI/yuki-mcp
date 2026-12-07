/**
 * Per-credential Yuki session cache. Authenticate(accessKey) returns a
 * session ID valid for ~24h. We store only the session ID keyed by a hash of
 * the credential identity — never the access key. Cap/LRU at 50k entries
 * (webfleet-mcp parity), including identities that only failed auth when
 * paired with the budget map.
 */
import { credentialIdentity } from './auth.js';
import { DEFAULT_LRU_MAX, lruTouch } from './lru-map.js';
import type { YukiCredentials } from './types.js';

/** Refresh a bit early so we don't race the 24h expiry. */
const SESSION_TTL_MS = 23 * 60 * 60 * 1000;

interface CachedSession {
  sessionId: string;
  expiresAt: number;
}

const cache = new Map<string, CachedSession>();

export function getCachedSession(creds: YukiCredentials, now = Date.now()): string | undefined {
  const id = credentialIdentity(creds);
  const entry = cache.get(id);
  if (!entry) return undefined;
  if (entry.expiresAt <= now) {
    cache.delete(id);
    return undefined;
  }
  // LRU touch on hit
  lruTouch(cache, id, entry, DEFAULT_LRU_MAX);
  return entry.sessionId;
}

export function setCachedSession(creds: YukiCredentials, sessionId: string, now = Date.now()): void {
  lruTouch(cache, credentialIdentity(creds), { sessionId, expiresAt: now + SESSION_TTL_MS }, DEFAULT_LRU_MAX);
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
