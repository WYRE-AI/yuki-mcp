/** Yuki / Nmbrs Accounting credential for one tenant. */
export type YukiRegion = 'nl' | 'be';

export interface YukiCredentials {
  accessKey: string;
  administrationId: string;
  region: YukiRegion;
  /** Optional domain GUID for portal/domain-level keys (Contact/Archive). */
  domainId?: string;
}

export class ArgumentError extends Error {}

/** Thrown when Yuki rejects the credential / session (auth SOAP fault or empty session). */
export class YukiAuthError extends Error {}

/** Thrown when the local daily call budget or concurrency cap is exhausted (never auto-retried). */
export class YukiRateLimitError extends Error {
  constructor(
    message: string,
    readonly retryAfterSeconds?: number
  ) {
    super(message);
  }
}

/** Thrown when Yuki returns a SOAP fault or unexpected non-2xx. */
export class YukiApiError extends Error {
  constructor(
    message: string,
    readonly status?: number
  ) {
    super(message);
  }
}

/** Thrown when a region / host fails the allowlist checks. */
export class UnsafeHostError extends Error {}
