/**
 * Per-credential daily SOAP call budget and concurrency cap.
 * Yuki documents 1,000 calls/day per domain; we never auto-retry on limit.
 * Buckets (including failed-auth identities) are LRU-capped at 50k with a
 * hard size bound: previous-day buckets are preferred victims; otherwise the
 * oldest non-in-flight bucket is evicted.
 */
import { credentialIdentity } from './auth.js';
import { dailyCallBudget, maxConcurrency } from './config.js';
import { DEFAULT_LRU_MAX, lruTouchHardCap } from './lru-map.js';
import { YukiRateLimitError } from './types.js';
import type { YukiCredentials } from './types.js';

interface DayBucket {
  dayKey: string;
  used: number;
  inFlight: number;
}

const buckets = new Map<string, DayBucket>();

/** Overridable in tests so we can exercise the real budget LRU without filling 50k slots. */
let budgetLruMax = DEFAULT_LRU_MAX;

/** Test-only. Pass `undefined` to restore the production 50k cap. */
export function setBudgetLruMaxForTests(max: number | undefined): void {
  budgetLruMax = max === undefined ? DEFAULT_LRU_MAX : max;
}

function utcDayKey(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function secondsUntilUtcMidnight(now: Date): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

function touchBudget(id: string, b: DayBucket, today: string): void {
  lruTouchHardCap(buckets, id, b, {
    max: budgetLruMax,
    // Prefer previous-day or zero-spend buckets (nothing in flight).
    isPreferredVictim: (v) => v.inFlight === 0 && (v.dayKey !== today || v.used === 0),
    // Hard cap: oldest with nothing in flight (may reset that tenant's local counter).
    canHardEvict: (v) => v.inFlight === 0,
  });
}

function bucketFor(creds: YukiCredentials, now: Date): DayBucket {
  const id = credentialIdentity(creds);
  const dayKey = utcDayKey(now);
  let b = buckets.get(id);
  if (!b || b.dayKey !== dayKey) {
    b = { dayKey, used: 0, inFlight: 0 };
  }
  touchBudget(id, b, dayKey);
  return b;
}

export interface BudgetSnapshot {
  used: number;
  budget: number;
  remaining: number;
  inFlight: number;
  maxConcurrency: number;
}

export function budgetSnapshot(creds: YukiCredentials, now = new Date()): BudgetSnapshot {
  const b = bucketFor(creds, now);
  const budget = dailyCallBudget();
  return {
    used: b.used,
    budget,
    remaining: Math.max(0, budget - b.used),
    inFlight: b.inFlight,
    maxConcurrency: maxConcurrency(),
  };
}

/**
 * Reserves one call slot (budget + concurrency). Throws YukiRateLimitError
 * without mutating state when the cap is hit.
 */
export function acquireCallSlot(creds: YukiCredentials, now = new Date()): void {
  const b = bucketFor(creds, now);
  const budget = dailyCallBudget();
  const concurrency = maxConcurrency();
  if (b.used >= budget) {
    throw new YukiRateLimitError(
      `Yuki daily call budget exhausted (${b.used}/${budget} SOAP calls used today for this credential). ` +
        `Yuki quotas 1,000 calls/day per domain; raise YUKI_DAILY_CALL_BUDGET only if the domain has an add-on. ` +
        `No automatic retries are performed.`,
      secondsUntilUtcMidnight(now)
    );
  }
  if (b.inFlight >= concurrency) {
    throw new YukiRateLimitError(
      `Yuki concurrency limit reached (${b.inFlight}/${concurrency} in-flight SOAP calls for this credential). ` +
        `Retry later; no automatic retries are performed.`,
      5
    );
  }
  b.used += 1;
  b.inFlight += 1;
  touchBudget(credentialIdentity(creds), b, utcDayKey(now));
}

export function releaseCallSlot(creds: YukiCredentials, now = new Date()): void {
  const b = bucketFor(creds, now);
  b.inFlight = Math.max(0, b.inFlight - 1);
  touchBudget(credentialIdentity(creds), b, utcDayKey(now));
}

/** Test-only. */
export function resetBudgets(): void {
  buckets.clear();
}

/** Test-only. */
export function budgetMapSize(): number {
  return buckets.size;
}
