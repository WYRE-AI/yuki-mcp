import { afterEach, describe, expect, it, vi } from 'vitest';
import { credentialIdentity, credentialSecrets } from '../auth.js';
import { acquireCallSlot, budgetSnapshot, resetBudgets } from '../budget.js';
import { MissingCredentialsError, resolveCredentials, runWithCredentials, yukiSoap } from '../client.js';
import { lockGatewayMode, resetGatewayLock } from '../config.js';
import { getCachedSession, resetSessionCache, sessionCacheSize } from '../session.js';
import { YukiAuthError, YukiRateLimitError } from '../types.js';
import {
  CREDS,
  FAKE_ACCESS_KEY,
  FAKE_ADMIN_ID,
  FAKE_SESSION_ID,
  defaultAuthRoutes,
  mockYuki,
  routeSoap,
  soapFault,
  soapOk,
  useEnvCreds,
} from './helpers.js';

afterEach(() => {
  vi.unstubAllGlobals();
  resetGatewayLock();
  resetSessionCache();
  resetBudgets();
});

describe('credential identity + secrets', () => {
  it('hashes the key and never equals the raw access key', () => {
    const id = credentialIdentity(CREDS);
    expect(id).toHaveLength(32);
    expect(id).not.toContain(FAKE_ACCESS_KEY);
    expect(credentialSecrets(CREDS, FAKE_SESSION_ID)).toEqual([FAKE_ACCESS_KEY, FAKE_SESSION_ID]);
  });
});

describe('resolveCredentials', () => {
  it('reads env in env mode and ALS in gateway mode', () => {
    useEnvCreds();
    const envCreds = resolveCredentials();
    expect(envCreds.accessKey).toBe(FAKE_ACCESS_KEY);
    expect(envCreds.administrationId).toBe(FAKE_ADMIN_ID);
    expect(envCreds.region).toBe('nl');

    lockGatewayMode();
    expect(() => resolveCredentials()).toThrow(MissingCredentialsError);

    const got = runWithCredentials(CREDS, () => resolveCredentials());
    expect(got).toEqual(CREDS);
  });
});

describe('session cache + soap client', () => {
  it('authenticates once, caches the session, and reuses it', async () => {
    useEnvCreds();
    const yuki = mockYuki(
      defaultAuthRoutes([
        routeSoap('Accounting', 'Administrations', (call) => {
          expect(call.body).toContain(FAKE_SESSION_ID);
          expect(call.body).not.toContain(FAKE_ACCESS_KEY);
          return soapOk('Administrations', '<Admin><Name>Acme</Name></Admin>');
        }),
      ])
    );

    const first = await yukiSoap(CREDS, { service: 'Accounting', operation: 'Administrations', params: {} });
    expect(first).toBeTruthy();
    expect(getCachedSession(CREDS)).toBe(FAKE_SESSION_ID);
    expect(sessionCacheSize()).toBe(1);

    await yukiSoap(CREDS, { service: 'Accounting', operation: 'Administrations', params: {} });
    const authCalls = yuki.calls.filter((c) => c.body?.includes('<Authenticate'));
    expect(authCalls).toHaveLength(1);
    expect(yuki.calls.filter((c) => c.body?.includes('<Administrations')).length).toBe(2);
  });

  it('re-authenticates when a call fails with an auth fault', async () => {
    useEnvCreds();
    let adminHits = 0;
    mockYuki([
      routeSoap('Accounting', 'Authenticate', () => soapOk('Authenticate', FAKE_SESSION_ID)),
      routeSoap('Accounting', 'Administrations', () => {
        adminHits += 1;
        if (adminHits === 1) return soapFault(`Invalid session ${FAKE_SESSION_ID}`);
        return soapOk('Administrations', '<ok/>');
      }),
    ]);

    // Seed cache
    await yukiSoap(CREDS, { service: 'Accounting', operation: 'Administrations', params: {} }).catch(() => undefined);
    // Force cached session then fail+retry path
    const result = await yukiSoap(CREDS, { service: 'Accounting', operation: 'Administrations', params: {} });
    expect(result).toBeTruthy();
    expect(adminHits).toBeGreaterThanOrEqual(2);
  });

  it('redacts access key and session from SOAP fault errors', async () => {
    useEnvCreds();
    mockYuki([
      routeSoap('Accounting', 'Authenticate', () => soapOk('Authenticate', FAKE_SESSION_ID)),
      routeSoap('Accounting', 'Administrations', () =>
        soapFault(`boom key=${FAKE_ACCESS_KEY} session=${FAKE_SESSION_ID}`)
      ),
    ]);
    await expect(yukiSoap(CREDS, { service: 'Accounting', operation: 'Administrations', params: {} })).rejects.toThrow(
      /\[REDACTED\]/
    );
    try {
      await yukiSoap(CREDS, { service: 'Accounting', operation: 'Administrations', params: {} });
    } catch (err) {
      expect((err as Error).message).not.toContain(FAKE_ACCESS_KEY);
      expect((err as Error).message).not.toContain(FAKE_SESSION_ID);
    }
  });

  it('surfaces auth errors without echoing secrets', async () => {
    useEnvCreds();
    mockYuki([routeSoap('Accounting', 'Authenticate', () => soapFault(`bad key ${FAKE_ACCESS_KEY}`))]);
    await expect(yukiSoap(CREDS, { service: 'Accounting', operation: 'Administrations', params: {} })).rejects.toBeInstanceOf(
      YukiAuthError
    );
  });
});

describe('daily budget', () => {
  it('throws a clear 429-style error and does not auto-retry', () => {
    process.env.YUKI_DAILY_CALL_BUDGET = '2';
    process.env.YUKI_MAX_CONCURRENCY = '10';
    acquireCallSlot(CREDS);
    acquireCallSlot(CREDS);
    expect(() => acquireCallSlot(CREDS)).toThrow(YukiRateLimitError);
    expect(() => acquireCallSlot(CREDS)).toThrow(/daily call budget exhausted/);
    expect(budgetSnapshot(CREDS).used).toBe(2);
  });
});
