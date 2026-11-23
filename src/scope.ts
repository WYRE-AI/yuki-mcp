/**
 * Pins administration / domain to the credential. Write and admin tools must
 * not act on a different tenant than the gateway (or env) credential.
 */
import { ArgumentError } from './types.js';
import type { YukiCredentials } from './types.js';
import { optionalString } from './validate.js';

type Args = Record<string, unknown>;

/** Domain used for Contact/Archive/Domains calls: credential domain, else administration. */
export function credentialDomainId(creds: YukiCredentials): string {
  return creds.domainId || creds.administrationId;
}

/**
 * Returns the credential administration ID. If the caller supplied an override
 * that does not exactly match, refuses.
 */
export function pinnedAdministrationId(creds: YukiCredentials, args: Args, key = 'administration_id'): string {
  const provided = optionalString(args, key, { max: 64 });
  if (provided !== undefined && provided !== creds.administrationId) {
    throw new ArgumentError(
      `"${key}" must match the credential administration ID; cross-administration overrides are not allowed.`
    );
  }
  return creds.administrationId;
}

/**
 * Returns the credential domain (or administration when domain is unset).
 * Refuses a caller override that does not match.
 */
export function pinnedDomainId(creds: YukiCredentials, args: Args, key = 'domain_id'): string {
  const expected = credentialDomainId(creds);
  const provided = optionalString(args, key, { max: 64 });
  if (provided !== undefined && provided !== expected) {
    throw new ArgumentError(
      `"${key}" must match the credential domain ID; cross-domain overrides are not allowed.`
    );
  }
  return expected;
}

/** Alias for tools that name the field `company` / `company_id`. */
export function pinnedCompanyId(creds: YukiCredentials, args: Args, key = 'company'): string {
  return pinnedAdministrationId(creds, args, key);
}
