import type { YukiRegion } from './types.js';
import { UnsafeHostError } from './types.js';
import { allowHostOverride, isGatewayMode } from './config.js';

/** Production Yuki SOAP hosts. Region is a credential field; clients cannot override. */
export const REGION_HOSTS: Readonly<Record<YukiRegion, string>> = {
  nl: 'https://api.yukiworks.nl',
  be: 'https://api.yukiworks.be',
};

export const ALLOWED_HOSTS = new Set(['api.yukiworks.nl', 'api.yukiworks.be']);

export function parseRegion(raw: string | undefined): YukiRegion {
  const value = (raw ?? '').trim().toLowerCase() || 'nl';
  if (value !== 'nl' && value !== 'be') {
    throw new UnsafeHostError(`Yuki region must be "nl" or "be" (got "${(raw ?? '').trim()}").`);
  }
  return value;
}

export function hostForRegion(region: YukiRegion): string {
  return REGION_HOSTS[region];
}

/**
 * Resolves the SOAP base host for a credential. Production always uses the
 * regional allowlisted host. Overrides are only for local mocks.
 */
export function resolveSoapHost(region: YukiRegion): string {
  if (allowHostOverride() && !isGatewayMode()) {
    const override = (process.env.YUKI_HOST_OVERRIDE ?? '').trim();
    if (override) return normalizeOverrideHost(override);
  }
  return hostForRegion(region);
}

function normalizeOverrideHost(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeHostError('YUKI_HOST_OVERRIDE is not a valid URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UnsafeHostError('YUKI_HOST_OVERRIDE must use http:// or https://.');
  }
  if (url.username || url.password) {
    throw new UnsafeHostError('YUKI_HOST_OVERRIDE must not include credentials.');
  }
  if (url.search || url.hash) {
    throw new UnsafeHostError('YUKI_HOST_OVERRIDE must not include a query string or fragment.');
  }
  return `${url.protocol}//${url.host}`;
}

/** Builds https://host/ws/<Service>.asmx — Service must be a known ASMX name. */
export function asmxUrl(host: string, service: string): string {
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(service)) {
    throw new UnsafeHostError(`Invalid Yuki service name "${service}".`);
  }
  const base = host.replace(/\/+$/, '');
  try {
    const u = new URL(`${base}/ws/${service}.asmx`);
    if (!allowHostOverride() || isGatewayMode()) {
      if (u.protocol !== 'https:' || !ALLOWED_HOSTS.has(u.hostname.toLowerCase())) {
        throw new UnsafeHostError(`Yuki host "${u.hostname}" is not on the allowlist.`);
      }
    }
    return u.toString();
  } catch (err) {
    if (err instanceof UnsafeHostError) throw err;
    throw new UnsafeHostError('Could not build Yuki ASMX URL.');
  }
}
