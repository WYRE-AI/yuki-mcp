export type ToolTier = 'read' | 'write' | 'admin';

export const ALL_TIERS: readonly ToolTier[] = ['read', 'write', 'admin'];

/** Admin is never on unless named explicitly. */
export const DEFAULT_TIERS: readonly ToolTier[] = ['read', 'write'];

/**
 * Parses YUKI_TOOL_TIERS (comma-separated subset of read,write,admin).
 * Unset or blank means DEFAULT_TIERS. An unknown value throws so a typo such
 * as `admn` fails loudly at startup instead of silently changing the surface.
 */
export function parseToolTiers(raw: string | undefined): ReadonlySet<ToolTier> {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return new Set(DEFAULT_TIERS);
  const tiers = new Set<ToolTier>();
  for (const part of trimmed.split(',')) {
    const value = part.trim().toLowerCase();
    if (!value) continue;
    if (!(ALL_TIERS as readonly string[]).includes(value)) {
      throw new Error(`Invalid YUKI_TOOL_TIERS entry "${value}". Allowed: ${ALL_TIERS.join(', ')}.`);
    }
    tiers.add(value as ToolTier);
  }
  if (tiers.size === 0) return new Set(DEFAULT_TIERS);
  return tiers;
}

function positiveInt(raw: string | undefined, fallback: number, max: number): number {
  const n = Number.parseInt((raw ?? '').trim(), 10);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(n, max);
}

export const MAX_BODY_BYTES = 1024 * 1024;

/** Default ~10 MB document / upstream SOAP response cap. */
export const DEFAULT_MAX_UPSTREAM_BYTES = 10 * 1024 * 1024;

export function requestTimeoutMs(): number {
  return positiveInt(process.env.YUKI_REQUEST_TIMEOUT_MS, 60_000, 180_000);
}

export function maxResponseChars(): number {
  return positiveInt(process.env.YUKI_MAX_RESPONSE_CHARS, 60_000, 1_000_000);
}

export function maxUpstreamBytes(): number {
  return positiveInt(process.env.YUKI_MAX_UPSTREAM_BYTES, DEFAULT_MAX_UPSTREAM_BYTES, 64 * 1024 * 1024);
}

/** Yuki documents a 1,000 calls/day per-domain quota (add-ons raise it). */
export function dailyCallBudget(): number {
  return positiveInt(process.env.YUKI_DAILY_CALL_BUDGET, 1000, 50_000);
}

export function maxConcurrency(): number {
  return positiveInt(process.env.YUKI_MAX_CONCURRENCY, 4, 32);
}

export type AuthMode = 'gateway' | 'env';

/**
 * The single AUTH_MODE parser (trimmed, case-insensitive). Unset or blank is
 * `env`; anything else unknown throws. Every caller must go through this so
 * the startup check and the per-request credential path can never disagree.
 */
export function parseAuthMode(raw: string | undefined): AuthMode {
  const value = (raw ?? '').trim().toLowerCase() || 'env';
  if (value !== 'gateway' && value !== 'env') {
    throw new Error(`AUTH_MODE must be "gateway" or "env" (got "${(raw ?? '').trim()}").`);
  }
  return value;
}

let gatewayLocked = false;

/** Called once the HTTP server starts in gateway mode. Irreversible for the process lifetime. */
export function lockGatewayMode(): void {
  gatewayLocked = true;
}

/** Test-only. */
export function resetGatewayLock(): void {
  gatewayLocked = false;
}

/** Fails closed: an unparseable AUTH_MODE counts as gateway, so env credentials are never used by mistake. */
export function isGatewayMode(): boolean {
  if (gatewayLocked) return true;
  try {
    return parseAuthMode(process.env.AUTH_MODE) === 'gateway';
  } catch {
    return true;
  }
}

/** Header Conduit may send to narrow (never widen) the tiers enabled by YUKI_TOOL_TIERS for one request. */
export const TOOL_TIERS_HEADER = 'x-conduit-tool-tiers';

/**
 * Intersects the configured tiers with a per-request tier header. Unknown or
 * not-configured entries are dropped, so the header can only remove tiers.
 * A present header that names no configured tier yields an empty set (no
 * tools), not the configured default.
 */
export function narrowTiers(configured: ReadonlySet<ToolTier>, header: string | undefined): ReadonlySet<ToolTier> {
  if (header === undefined) return configured;
  const requested = new Set(
    header
      .split(',')
      .map((p) => p.trim().toLowerCase())
      .filter(Boolean)
  );
  return new Set(ALL_TIERS.filter((t) => configured.has(t) && requested.has(t)));
}

/**
 * Local escape hatch to point SOAP calls at a mock host. Ignored in gateway
 * mode unless YUKI_ALLOW_HOST_OVERRIDE=1 is also set (tests only).
 */
export function allowHostOverride(): boolean {
  return process.env.YUKI_ALLOW_HOST_OVERRIDE === '1';
}
