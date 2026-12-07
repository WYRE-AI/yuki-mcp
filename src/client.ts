import { AsyncLocalStorage } from 'node:async_hooks';
import { credentialIdentity, credentialSecrets } from './auth.js';
import { acquireCallSlot, budgetSnapshot, releaseCallSlot } from './budget.js';
import { allowHostOverride, isGatewayMode, maxUpstreamBytes, requestTimeoutMs } from './config.js';
import { asmxUrl, parseRegion, resolveSoapHost } from './region.js';
import { getCachedSession, invalidateSession, setCachedSession } from './session.js';
import { ArgumentError, UnsafeHostError, YukiApiError, YukiAuthError, YukiRateLimitError } from './types.js';
import type { YukiCredentials } from './types.js';
import { buildSoapEnvelope, extractSoapResult, parseXml, type SoapParamValue } from './xml.js';
import { redactText, truncate } from './redact.js';
import { logger } from './utils/logger.js';

/**
 * Request-scoped credentials. In gateway mode the HTTP layer opens a context
 * per request with runWithCredentials(); there is no fallback to the process
 * environment. In stdio/env mode, YUKI_* is read from the environment on each
 * call and never written back.
 */
const credStore = new AsyncLocalStorage<YukiCredentials>();

export function runWithCredentials<T>(creds: YukiCredentials, fn: () => T): T {
  return credStore.run(creds, fn);
}

export class MissingCredentialsError extends Error {}

export function resolveCredentials(): YukiCredentials {
  const scoped = credStore.getStore();
  if (scoped) return scoped;
  if (isGatewayMode()) {
    throw new MissingCredentialsError(
      'No Yuki credentials on this request. Gateway mode requires X-Yuki-Access-Key and X-Yuki-Administration-Id.'
    );
  }
  const accessKey = process.env.YUKI_ACCESS_KEY?.trim();
  const administrationId = process.env.YUKI_ADMINISTRATION_ID?.trim();
  if (!accessKey || !administrationId) {
    throw new MissingCredentialsError(
      'No Yuki credentials configured. Set YUKI_ACCESS_KEY and YUKI_ADMINISTRATION_ID (Yuki Settings > Web services).'
    );
  }
  const region = parseRegion(process.env.YUKI_REGION);
  const domainId = process.env.YUKI_DOMAIN_ID?.trim() || undefined;
  return { accessKey, administrationId, region, domainId };
}

export type YukiService =
  | 'Accounting'
  | 'AccountingInfo'
  | 'Sales'
  | 'Pettycash'
  | 'Archive'
  | 'Contact'
  | 'Projects'
  | 'Backoffice'
  | 'Integration'
  | 'Vat'
  | 'FiscalTable'
  | 'Domains'
  | 'ChangeDigest';

export interface SoapCallOptions {
  service: YukiService;
  operation: string;
  /** Params excluding sessionID — session is injected automatically unless skipSession. */
  params?: Record<string, SoapParamValue>;
  /** When true, do not authenticate / inject session (Authenticate itself). */
  skipSession?: boolean;
  /** Override administrationID injection (default: inject creds.administrationId when param key present as undefined sentinel — callers pass explicitly). */
  includeAdministrationId?: boolean;
}

async function readBoundedText(res: Response, maxBytes: number, where: string): Promise<string> {
  const tooLarge = () =>
    new YukiApiError(`Yuki response for ${where} exceeded ${maxBytes} bytes; narrow the query or download a smaller document.`);
  const declared = Number.parseInt(res.headers.get('content-length') ?? '', 10);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function soapAction(operation: string): string {
  return `http://www.theyukicompany.com/${operation}`;
}

async function postSoap(
  creds: YukiCredentials,
  service: YukiService,
  operation: string,
  envelope: string,
  sessionId?: string
): Promise<string> {
  const host = resolveSoapHost(creds.region);
  const url = asmxUrl(host, service);
  const where = `${service}.${operation}`;

  acquireCallSlot(creds);
  try {
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/xml; charset=utf-8',
          SOAPAction: `"${soapAction(operation)}"`,
          Accept: 'text/xml, application/soap+xml, */*',
        },
        body: envelope,
        redirect: 'manual',
        signal: AbortSignal.timeout(requestTimeoutMs()),
      });
    } catch (err) {
      if (err instanceof UnsafeHostError || err instanceof YukiApiError || err instanceof YukiRateLimitError) throw err;
      const name = (err as Error).name;
      if (name === 'TimeoutError') throw new YukiApiError(`Yuki did not respond in time (${where}).`);
      if (name === 'AbortError') throw new YukiApiError(`Request cancelled by the client (${where}).`);
      throw new YukiApiError(`Could not reach Yuki (${name}).`);
    }

    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => undefined);
      throw new YukiApiError(`Yuki redirected ${where} (HTTP ${res.status}); refusing to follow.`, res.status);
    }

    const text = await readBoundedText(res, maxUpstreamBytes(), where);
    if (!res.ok) {
      const secrets = credentialSecrets(creds, sessionId ?? getCachedSession(creds));
      const detail = text ? ` ${truncate(redactText(text, secrets), 800)}` : '';
      // A stale cached session surfaces as an auth failure; let yukiSoap
      // re-authenticate once. Never retry Authenticate itself (bad key).
      const authError = (message: string) => {
        const authErr = new YukiAuthError(message);
        (authErr as Error & { reauth?: boolean }).reauth = operation !== 'Authenticate';
        return authErr;
      };
      if (res.status === 401 || res.status === 403) {
        throw authError(`Yuki rejected ${where} (HTTP ${res.status}).${detail}`);
      }
      // SOAP faults often arrive as HTTP 500 with a Fault body — try to parse.
      try {
        const parsed = parseXml(text);
        extractSoapResult(parsed, operation);
      } catch (faultErr) {
        if (faultErr instanceof Error && (faultErr as Error & { soapFault?: boolean }).soapFault) {
          const msg = redactText(faultErr.message, secrets);
          if (isAuthFault(msg)) throw authError(`Yuki auth failed for ${where} (HTTP ${res.status}): ${msg}`);
          throw new YukiApiError(`Yuki ${where} SOAP fault (HTTP ${res.status}): ${msg}`, res.status);
        }
      }
      throw new YukiApiError(`Yuki ${where} failed (HTTP ${res.status}).${detail}`, res.status);
    }
    return text;
  } finally {
    releaseCallSlot(creds);
  }
}

function isAuthFault(message: string): boolean {
  return /session|access.?key|invalid\s+key|bad\s+key|authenticat|unauthorized|not.?logged|login/i.test(
    message
  );
}

async function authenticate(creds: YukiCredentials, publish = true): Promise<string> {
  const envelope = buildSoapEnvelope('Authenticate', { accessKey: creds.accessKey });
  // Authenticate counts against the daily budget (it is a SOAP call).
  const text = await postSoap(creds, 'Accounting', 'Authenticate', envelope);
  let parsed: unknown;
  try {
    parsed = parseXml(text);
  } catch (err) {
    throw new YukiApiError(`Yuki Authenticate returned unparseable XML: ${(err as Error).message}`);
  }
  let result: unknown;
  try {
    result = extractSoapResult(parsed, 'Authenticate');
  } catch (err) {
    const secrets = credentialSecrets(creds);
    const msg = redactText((err as Error).message, secrets);
    throw new YukiAuthError(`Yuki Authenticate failed: ${msg}`);
  }
  const sessionId = typeof result === 'string' ? result.trim() : String(result ?? '').trim();
  if (!sessionId || sessionId === 'null' || sessionId === 'undefined') {
    throw new YukiAuthError('Yuki Authenticate returned an empty session ID. Check the access key.');
  }
  if (publish) {
    setCachedSession(creds, sessionId);
    logger.debug('Yuki session cached', { identity: credentialIdentity(creds) });
  }
  return sessionId;
}

/** In-flight logins / re-authentications (keyed by credential identity), shared by concurrent callers. */
const pendingReauth = new Map<string, Promise<string>>();

function ensureSession(creds: YukiCredentials): Promise<string> {
  const id = credentialIdentity(creds);
  const pending = pendingReauth.get(id);
  if (pending) return pending;
  const cached = getCachedSession(creds);
  if (cached) return Promise.resolve(cached);
  const run = authenticate(creds).finally(() => pendingReauth.delete(id));
  pendingReauth.set(id, run);
  return run;
}

/**
 * Re-authenticates and, when creds.domainId is set, selects the domain on the
 * new session before publishing it, so concurrent callers never see a session
 * without its domain. Concurrent re-auths for the same identity share one run.
 */
function reauthenticate(creds: YukiCredentials, service: YukiService): Promise<string> {
  const id = credentialIdentity(creds);
  const pending = pendingReauth.get(id);
  if (pending) return pending;
  invalidateSession(creds);
  const run = (async () => {
    const sessionId = await authenticate(creds, false);
    if (creds.domainId) await selectDomainOnSession(creds, sessionId, service);
    setCachedSession(creds, sessionId);
    logger.debug('Yuki session cached', { identity: id });
    return sessionId;
  })().finally(() => pendingReauth.delete(id));
  pendingReauth.set(id, run);
  return run;
}

/**
 * Re-selects creds.domainId on a freshly authenticated session. Talks to
 * postSoap directly (not yukiSoap) so a fault here cannot trigger another
 * re-authentication loop.
 */
async function selectDomainOnSession(creds: YukiCredentials, sessionId: string, service: YukiService): Promise<void> {
  const envelope = buildSoapEnvelope('SetCurrentDomain', { sessionID: sessionId, domainID: creds.domainId });
  const text = await postSoap(creds, service, 'SetCurrentDomain', envelope, sessionId);
  try {
    extractSoapResult(parseXml(text), 'SetCurrentDomain');
  } catch (err) {
    const secrets = credentialSecrets(creds, sessionId);
    throw new YukiApiError(`Yuki ${service}.SetCurrentDomain failed: ${redactText((err as Error).message, secrets)}`);
  }
}

/**
 * Performs one Yuki SOAP operation. Injects sessionID (and re-authenticates
 * once on auth failure). Never logs access keys or session IDs.
 */
export async function yukiSoap(creds: YukiCredentials, opts: SoapCallOptions): Promise<unknown> {
  if (!opts.operation || !/^[A-Za-z_][\w.-]*$/.test(opts.operation)) {
    throw new ArgumentError('Invalid SOAP operation name.');
  }

  if (opts.skipSession) {
    const envelope = buildSoapEnvelope(opts.operation, opts.params ?? {});
    const text = await postSoap(creds, opts.service, opts.operation, envelope);
    const parsed = parseXml(text);
    try {
      return extractSoapResult(parsed, opts.operation);
    } catch (err) {
      const secrets = credentialSecrets(creds);
      throw new YukiApiError(redactText((err as Error).message, secrets));
    }
  }

  const runOnce = async (sessionId: string): Promise<unknown> => {
    const params: Record<string, SoapParamValue> = { ...(opts.params ?? {}) };
    // Inject session under the casing the WSDL uses for this service/op.
    // Most ops use sessionID; Sales.ProcessSalesInvoices / Integration /
    // Pettycash line imports / FiscalTable use sessionId.
    const needs = (v: SoapParamValue) => v === undefined || v === null || v === '';
    if (!('sessionID' in params) && !('sessionId' in params)) {
      params.sessionID = sessionId;
    } else if ('sessionID' in params && needs(params.sessionID)) {
      params.sessionID = sessionId;
    } else if ('sessionId' in params && needs(params.sessionId)) {
      params.sessionId = sessionId;
    }
    const envelope = buildSoapEnvelope(opts.operation, params);
    const text = await postSoap(creds, opts.service, opts.operation, envelope);
    const parsed = parseXml(text);
    try {
      return extractSoapResult(parsed, opts.operation);
    } catch (err) {
      const secrets = credentialSecrets(creds, sessionId);
      const msg = redactText((err as Error).message, secrets);
      if (isAuthFault(msg)) {
        const authErr = new YukiAuthError(msg);
        (authErr as Error & { reauth?: boolean }).reauth = true;
        throw authErr;
      }
      throw new YukiApiError(msg);
    }
  };

  let sessionId = await ensureSession(creds);
  try {
    const result = await runOnce(sessionId);
    const snap = budgetSnapshot(creds);
    if (snap.remaining <= 50) {
      logger.warn('Yuki daily call budget nearly exhausted', {
        remaining: snap.remaining,
        budget: snap.budget,
        identity: credentialIdentity(creds),
      });
    }
    return result;
  } catch (err) {
    if (err instanceof YukiAuthError && (err as Error & { reauth?: boolean }).reauth) {
      sessionId = await reauthenticate(creds, opts.service === 'Archive' ? 'Archive' : 'Contact');
      return runOnce(sessionId);
    }
    throw err;
  }
}

/** Convenience: SOAP call that injects administrationID from credentials when not supplied. */
export async function yukiAdminSoap(
  creds: YukiCredentials,
  opts: Omit<SoapCallOptions, 'params'> & {
    params?: Record<string, SoapParamValue>;
    administrationParam?: 'administrationID' | 'administrationId' | 'companyId' | false;
  }
): Promise<unknown> {
  const params = { ...(opts.params ?? {}) };
  const adminKey = opts.administrationParam === undefined ? 'administrationID' : opts.administrationParam;
  if (adminKey && (params[adminKey] === undefined || params[adminKey] === null || params[adminKey] === '')) {
    params[adminKey] = creds.administrationId;
  }
  return yukiSoap(creds, { ...opts, params });
}

/** Optional SetCurrentDomain for portal keys before Contact/Archive calls. */
export async function ensureDomain(creds: YukiCredentials, service: YukiService = 'Contact'): Promise<void> {
  if (!creds.domainId) return;
  await yukiSoap(creds, {
    service,
    operation: 'SetCurrentDomain',
    params: { sessionID: undefined, domainID: creds.domainId },
  });
}

/** Test helper — expose allowHostOverride gate without importing config in tools. */
export function hostOverrideEnabled(): boolean {
  return allowHostOverride();
}
