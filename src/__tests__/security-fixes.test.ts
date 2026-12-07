import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  acquireCallSlot,
  budgetMapSize,
  budgetSnapshot,
  releaseCallSlot,
  resetBudgets,
  setBudgetLruMaxForTests,
} from '../budget.js';
import { runWithCredentials, yukiSoap } from '../client.js';
import { maxUpstreamBytes } from '../config.js';
import { resolveHttpConfig, startHttpServer } from '../http.js';
import { DEFAULT_LRU_MAX, lruTouch, lruTouchHardCap } from '../lru-map.js';
import { buildSoapEnvelope, EXPECTED_ROOT_XMLNS, RawXml, sanitizeCallerXml } from '../xml.js';
import { resetSessionCache, sessionCacheSize, setCachedSession, getCachedSession } from '../session.js';
import { resetToolsets, buildToolset } from '../tools/index.js';
import { parseToolTiers } from '../config.js';
import { ArgumentError } from '../types.js';
import { MAX_UPLOAD_BYTES, sanitizeUploadFileName, validateUpload } from '../upload.js';
import {
  CREDS,
  FAKE_ACCESS_KEY,
  FAKE_ADMIN_ID,
  FAKE_S2S_SECRET,
  FAKE_SESSION_ID,
  defaultAuthRoutes,
  mockYuki,
  routeSoap,
  s2sHeader,
  soapOk,
  textOf,
  useEnvCreds,
} from './helpers.js';
import type { YukiCredentials } from '../types.js';

afterEach(() => {
  vi.unstubAllGlobals();
  resetSessionCache();
  resetBudgets();
  setBudgetLruMaxForTests(undefined);
  resetToolsets();
  delete process.env.YUKI_MAX_UPSTREAM_BYTES;
});

describe('C1 sanitizeCallerXml breakout', () => {
  const breakout = '<Contact/></xmlDoc><domainID>EVIL</domainID><xmlDoc>';

  it('rejects SOAP/xmlDoc breakout payloads', () => {
    expect(() => sanitizeCallerXml(breakout, 'Contact')).toThrow(ArgumentError);
    expect(() => sanitizeCallerXml(breakout, 'Contact')).toThrow(/xmlDoc|SOAP|well-formed|root/i);
  });

  it('accepts a single Contact root and re-serializes escaped text', () => {
    const safe = sanitizeCallerXml(
      `<Contact xmlns="${EXPECTED_ROOT_XMLNS.Contact}"><FullName>A &amp; B&lt;C&gt;</FullName></Contact>`,
      'Contact'
    );
    expect(safe).toContain('<Contact');
    expect(safe).toMatch(/A &amp; B&lt;C&gt;/);
    expect(safe).not.toContain('</xmlDoc>');
    const env = buildSoapEnvelope('UpdateContact', {
      sessionID: FAKE_SESSION_ID,
      domainID: FAKE_ADMIN_ID,
      xmlDoc: new RawXml(safe),
    });
    expect(env.match(/<domainID>/g)).toHaveLength(1);
    expect(env).not.toContain('EVIL');
  });

  it('rejects wrong root / DOCTYPE / comments / PI', () => {
    expect(() => sanitizeCallerXml('<Journal/>', 'Contact')).toThrow(/root/);
    expect(() => sanitizeCallerXml('<!DOCTYPE foo [<!ENTITY x "y">]><Contact/>', 'Contact')).toThrow(/DOCTYPE|ENTITY/);
    expect(() => sanitizeCallerXml('<Contact><!--hi--></Contact>', 'Contact')).toThrow(/comment/i);
    expect(() => sanitizeCallerXml('<?php echo 1?><Contact/>', 'Contact')).toThrow(/processing instruction/i);
  });

  it('C1a: refuses duplicate same-name roots for Contact / SalesInvoices / Journal', () => {
    expect(() => sanitizeCallerXml('<Contact/><Contact><Evil/></Contact>', 'Contact')).toThrow(/duplicate|exactly one/i);
    expect(() =>
      sanitizeCallerXml('<SalesInvoices/><SalesInvoices><Evil/></SalesInvoices>', 'SalesInvoices')
    ).toThrow(/duplicate|exactly one/i);
    expect(() => sanitizeCallerXml('<Journal/><Journal><Evil/></Journal>', 'Journal')).toThrow(/duplicate|exactly one/i);
  });

  it('C1a: refuses prefixed / foreign-namespace roots for Contact / SalesInvoices / Journal', () => {
    expect(() => sanitizeCallerXml('<x:Contact xmlns:x="urn:evil"/>', 'Contact')).toThrow(/unprefixed|prefixed|foreign/i);
    expect(() => sanitizeCallerXml('<ns:SalesInvoices xmlns:ns="urn:evil"/>', 'SalesInvoices')).toThrow(
      /unprefixed|prefixed|foreign/i
    );
    expect(() => sanitizeCallerXml('<j:Journal xmlns:j="urn:evil"/>', 'Journal')).toThrow(/unprefixed|prefixed|foreign/i);
  });

  it('R2: refuses foreign default xmlns on Contact / SalesInvoices / Journal', () => {
    expect(() => sanitizeCallerXml('<Contact xmlns="urn:evil"><FullName>x</FullName></Contact>', 'Contact')).toThrow(
      /xmlns/i
    );
    expect(() =>
      sanitizeCallerXml('<SalesInvoices xmlns="urn:evil"><Invoice/></SalesInvoices>', 'SalesInvoices')
    ).toThrow(/xmlns/i);
    expect(() => sanitizeCallerXml('<Journal xmlns="urn:evil"><Entry/></Journal>', 'Journal')).toThrow(/xmlns/i);

    // Expected Yuki xmlns (or absent) is accepted.
    expect(() =>
      sanitizeCallerXml(`<Contact xmlns="${EXPECTED_ROOT_XMLNS.Contact}"/>`, 'Contact')
    ).not.toThrow();
    expect(() =>
      sanitizeCallerXml(`<SalesInvoices xmlns="${EXPECTED_ROOT_XMLNS.SalesInvoices}"/>`, 'SalesInvoices')
    ).not.toThrow();
    expect(() => sanitizeCallerXml(`<Journal xmlns="${EXPECTED_ROOT_XMLNS.Journal}"/>`, 'Journal')).not.toThrow();
    expect(() => sanitizeCallerXml('<Contact/>', 'Contact')).not.toThrow();
  });

  it('decodes numeric refs once; does not double-decode &amp;#60;; rejects illegal chars', () => {
    const safe = sanitizeCallerXml('<Contact><FullName>A &#60; B &#x3e; C</FullName></Contact>', 'Contact');
    expect(safe).toMatch(/A &lt; B &gt; C/);

    // `&amp;#60;` is the text characters &#60; — must not become `<`.
    const literal = sanitizeCallerXml('<Contact><FullName>&amp;#60;</FullName></Contact>', 'Contact');
    expect(literal).toContain('&amp;#60;');
    expect(literal).not.toMatch(/<FullName></);
    expect(literal).not.toMatch(/<FullName>&lt;/);

    expect(() => sanitizeCallerXml('<Contact><FullName>&#xFFFE;</FullName></Contact>', 'Contact')).toThrow(
      /illegal character/i
    );
  });

  it('tool handlers refuse breakout for contact / invoice / journal', async () => {
    useEnvCreds();
    mockYuki(defaultAuthRoutes());
    const ts = buildToolset(parseToolTiers('read,write,admin'));

    const contact = await runWithCredentials(CREDS, () =>
      ts.dispatch('yuki_update_contact', { contact_xml: breakout })
    );
    expect(contact.isError).toBe(true);
    expect(textOf(contact)).toMatch(/Error:/);
    expect(textOf(contact)).not.toContain('EVIL');

    const invoiceBreak = '<SalesInvoices/></xmlDoc><administrationId>EVIL</administrationId><xmlDoc>';
    const invoice = await runWithCredentials(CREDS, () =>
      ts.dispatch('yuki_create_sales_invoice', { invoice_xml: invoiceBreak, confirm: true })
    );
    expect(invoice.isError).toBe(true);
    expect(textOf(invoice)).not.toContain('EVIL');

    const journalBreak = '<Journal/></xmlDoc><administrationID>EVIL</administrationID><xmlDoc>';
    const journal = await runWithCredentials(CREDS, () =>
      ts.dispatch('yuki_post_journal_entry', { journal_xml: journalBreak, confirm: true })
    );
    expect(journal.isError).toBe(true);
    expect(textOf(journal)).not.toContain('EVIL');
  });
});

describe('C2 upload validation', () => {
  it('requires strict base64, allowlisted extension+magic, and enforces ~750 KiB cap', () => {
    const pdf = Buffer.from('%PDF-1.4 minimal');
    expect(validateUpload('doc.pdf', pdf.toString('base64')).kind).toBe('pdf');
    expect(validateUpload('../../a.pdf', pdf.toString('base64')).fileName).toBe('a.pdf');
    expect(sanitizeUploadFileName('dir\\\\sub/doc.pdf')).toBe('doc.pdf');
    expect(validateUpload('ü.pdf', pdf.toString('base64')).fileName).toBe('ü.pdf');
    expect(sanitizeUploadFileName('factuur-één.pdf')).toBe('factuur-één.pdf');

    expect(() => validateUpload('doc.pdf', '%%%not-base64%%%')).toThrow(/base64/i);
    expect(() => validateUpload('doc.exe', pdf.toString('base64'))).toThrow(/extension|not allowed/i);
    expect(() => validateUpload('doc.pdf', Buffer.from([0xff, 0xd8, 0xff, 0x00]).toString('base64'))).toThrow(
      /magic|match/i
    );

    const huge = Buffer.alloc(MAX_UPLOAD_BYTES + 1, 0x25); // '%' so it looks pdf-ish but size fails first after decode
    // Make it valid PDF magic then oversize
    huge[0] = 0x25;
    huge[1] = 0x50;
    huge[2] = 0x44;
    huge[3] = 0x46;
    expect(() => validateUpload('big.pdf', huge.toString('base64'))).toThrow(/750|cap|max/i);
  });

  it('requires folder and pins administration on yuki_upload_document before any Yuki call', async () => {
    useEnvCreds();
    const { calls } = mockYuki(defaultAuthRoutes());
    const ts = buildToolset(parseToolTiers('read,write'));
    const pdfB64 = Buffer.from('%PDF-1.4 x').toString('base64');
    const missingFolder = await runWithCredentials(CREDS, () =>
      ts.dispatch('yuki_upload_document', { file_name: 'a.pdf', data_base64: pdfB64 })
    );
    expect(missingFolder.isError).toBe(true);
    expect(textOf(missingFolder)).toMatch(/folder/i);

    const wrongAdmin = await runWithCredentials(CREDS, () =>
      ts.dispatch('yuki_upload_document', {
        file_name: 'a.pdf',
        data_base64: pdfB64,
        folder: 1,
        administration_id: 'other-admin-id-ffffffffffffffffffffffff',
      })
    );
    expect(wrongAdmin.isError).toBe(true);
    expect(textOf(wrongAdmin)).toMatch(/administration/i);
    // Pin/validation failures must not hit Yuki (no Authenticate / SetCurrentDomain).
    expect(calls).toHaveLength(0);
  });
});

describe('C3 credential pinning', () => {
  it('refuses cross-administration overrides on admin/write tools before Yuki calls', async () => {
    useEnvCreds();
    const { calls } = mockYuki(defaultAuthRoutes());
    const ts = buildToolset(parseToolTiers('read,write,admin'));
    const res = await runWithCredentials(CREDS, () =>
      ts.dispatch('yuki_post_journal_entry', {
        journal_xml: '<Journal><DocumentSubject>x</DocumentSubject></Journal>',
        administration_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
        confirm: true,
      })
    );
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/administration/i);

    const domain = await runWithCredentials({ ...CREDS, domainId: FAKE_ADMIN_ID }, () =>
      ts.dispatch('yuki_update_domain_functions', {
        domain: '11111111-2222-3333-4444-555555555555',
        domain_function: 'BOAccountManager',
        login: 'a@b.c',
        confirm: true,
      })
    );
    expect(domain.isError).toBe(true);
    expect(textOf(domain)).toMatch(/domain/i);

    const contactPin = await runWithCredentials(CREDS, () =>
      ts.dispatch('yuki_update_contact', {
        contact_xml: '<Contact><FullName>x</FullName></Contact>',
        domain_id: '11111111-2222-3333-4444-555555555555',
      })
    );
    expect(contactPin.isError).toBe(true);
    expect(textOf(contactPin)).toMatch(/domain/i);
    expect(calls).toHaveLength(0);
  });
});

describe('C4 LRU caps', () => {
  it('evicts oldest entries when over the LRU max (webfleet-style 50k cap)', () => {
    expect(DEFAULT_LRU_MAX).toBe(50_000);
    const m = new Map<string, number>();
    for (let i = 0; i < 5; i++) lruTouch(m, `k${i}`, i, 3);
    expect(m.size).toBe(3);
    expect([...m.keys()]).toEqual(['k2', 'k3', 'k4']);
  });

  it('hard-cap LRU prefers previous-day/idle then evicts oldest non-in-flight', () => {
    type B = { dayKey: string; used: number; inFlight: number };
    const today = '2026-11-23';
    const m = new Map<string, B>();
    const opts = {
      max: 2,
      isPreferredVictim: (v: B) => v.inFlight === 0 && (v.dayKey !== today || v.used === 0),
      canHardEvict: (v: B) => v.inFlight === 0,
    };
    lruTouchHardCap(m, 'spent', { dayKey: today, used: 5, inFlight: 0 }, opts);
    lruTouchHardCap(m, 'stale', { dayKey: '2026-11-22', used: 9, inFlight: 0 }, opts);
    lruTouchHardCap(m, 'idle', { dayKey: today, used: 0, inFlight: 0 }, opts);
    // Cap 2: preferred victims (stale) go first; size hard-capped.
    expect(m.size).toBe(2);
    expect(m.has('stale')).toBe(false);

    // All spent today: hard-evict oldest non-in-flight (no unbounded growth).
    const spent = new Map<string, B>();
    for (let i = 0; i < 5; i++) {
      lruTouchHardCap(spent, `s${i}`, { dayKey: today, used: 1, inFlight: 0 }, { ...opts, max: 3 });
    }
    expect(spent.size).toBe(3);
  });

  it('R1: many spent identities keep budget map size <= cap', () => {
    setBudgetLruMaxForTests(100);
    for (let i = 0; i < 1000; i++) {
      const c: YukiCredentials = {
        accessKey: `${FAKE_ACCESS_KEY}-spend-${i}`,
        administrationId: FAKE_ADMIN_ID,
        region: 'nl',
      };
      // Mimic a completed SOAP call (including failed Authenticate): spend then release.
      acquireCallSlot(c);
      releaseCallSlot(c);
    }
    expect(budgetMapSize()).toBeLessThanOrEqual(100);
  });

  it('previous-day buckets are preferred victims under the hard cap', () => {
    setBudgetLruMaxForTests(2);
    const yesterday = new Date();
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    const oldCred: YukiCredentials = {
      accessKey: `${FAKE_ACCESS_KEY}-old-day`,
      administrationId: FAKE_ADMIN_ID,
      region: 'nl',
    };
    acquireCallSlot(oldCred, yesterday);
    releaseCallSlot(oldCred, yesterday);
    expect(budgetSnapshot(oldCred, yesterday).used).toBe(1);

    // New day's identities fill the cap; previous-day spend must be evictable.
    for (let i = 0; i < 5; i++) {
      const c: YukiCredentials = {
        accessKey: `${FAKE_ACCESS_KEY}-today-${i}`,
        administrationId: FAKE_ADMIN_ID,
        region: 'nl',
      };
      acquireCallSlot(c);
      releaseCallSlot(c);
    }
    expect(budgetMapSize()).toBeLessThanOrEqual(2);
  });
});

describe('C5 S2S / isolation / redirects / byte cap', () => {
  it('rejects wrong secret at a fresh timestamp, stale (−301s) and future-dated (+301s) S2S', async () => {
    process.env.YUKI_TOOL_TIERS = 'read';
    resetToolsets();
    const server = await startHttpServer({
      s2sSecret: FAKE_S2S_SECRET,
      host: '127.0.0.1',
      port: 0,
      authMode: 'gateway',
      allowedHosts: null,
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('no addr');
    const base = `http://127.0.0.1:${addr.port}`;
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'x-yuki-access-key': FAKE_ACCESS_KEY,
      'x-yuki-administration-id': FAKE_ADMIN_ID,
      'x-yuki-region': 'nl',
    };
    // Freeze Date so the verifier's clock cannot tick past `now` mid-test.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date());
    try {
      const now = Math.floor(Date.now() / 1000);
      // C5a: wrong secret with a fresh timestamp (isolates HMAC, not skew).
      const wrongSecret = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          ...headers,
          'x-gateway-s2s': s2sHeader('wrong-s2s-secret-not-real-7Hq2Lw9Zr4Kx8Mv3Nb6Pc', now),
        },
        body,
      });
      expect(wrongSecret.status).toBe(401);

      const stale = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { ...headers, 'x-gateway-s2s': s2sHeader(FAKE_S2S_SECRET, now - 301) },
        body,
      });
      expect(stale.status).toBe(401);

      const future = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { ...headers, 'x-gateway-s2s': s2sHeader(FAKE_S2S_SECRET, now + 301) },
        body,
      });
      expect(future.status).toBe(401);
    } finally {
      vi.useRealTimers();
      server.close();
    }
  });

  it('isolates sessions across access keys and administrations', async () => {
    useEnvCreds();
    mockYuki([
      routeSoap('Accounting', 'Authenticate', (call) => {
        if (call.body?.includes(`${FAKE_ACCESS_KEY}-B`)) return soapOk('Authenticate', 'session-B-not-real-xxxxxx');
        return soapOk('Authenticate', FAKE_SESSION_ID);
      }),
      routeSoap('Accounting', 'Administrations', () => soapOk('Administrations', '<ok/>')),
    ]);

    const a: YukiCredentials = { ...CREDS };
    const b: YukiCredentials = { ...CREDS, accessKey: `${FAKE_ACCESS_KEY}-B` };
    const aAltAdmin: YukiCredentials = { ...CREDS, administrationId: 'alt-admin-id-aaaaaaaaaaaaaaaaaaaaaaaa' };

    await yukiSoap(a, { service: 'Accounting', operation: 'Administrations', params: {} });
    await yukiSoap(b, { service: 'Accounting', operation: 'Administrations', params: {} });
    expect(getCachedSession(a)).toBe(FAKE_SESSION_ID);
    expect(getCachedSession(b)).toBe('session-B-not-real-xxxxxx');
    expect(getCachedSession(a)).not.toBe(getCachedSession(b));

    expect(getCachedSession(aAltAdmin)).toBeUndefined();
    setCachedSession(a, FAKE_SESSION_ID);
    expect(getCachedSession(aAltAdmin)).toBeUndefined();
    expect(sessionCacheSize()).toBeGreaterThanOrEqual(2);
  });

  it('does not follow redirects', async () => {
    useEnvCreds();
    mockYuki([
      routeSoap('Accounting', 'Authenticate', () => soapOk('Authenticate', FAKE_SESSION_ID)),
      routeSoap('Accounting', 'Administrations', () => new Response(null, { status: 302, headers: { Location: 'http://169.254.169.254/' } })),
    ]);
    await expect(yukiSoap(CREDS, { service: 'Accounting', operation: 'Administrations', params: {} })).rejects.toThrow(
      /redirect/i
    );
  });

  it('enforces upstream response byte cap', async () => {
    process.env.YUKI_MAX_UPSTREAM_BYTES = '1024';
    useEnvCreds();
    expect(maxUpstreamBytes()).toBe(1024);
    mockYuki([
      routeSoap('Accounting', 'Authenticate', () => soapOk('Authenticate', FAKE_SESSION_ID)),
      routeSoap('Accounting', 'Administrations', () => {
        const big =
          `<?xml version="1.0"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>` +
          `<AdministrationsResponse xmlns="http://www.theyukicompany.com/"><AdministrationsResult>` +
          'x'.repeat(2048) +
          `</AdministrationsResult></AdministrationsResponse></soap:Body></soap:Envelope>`;
        return new Response(big, { status: 200, headers: { 'Content-Type': 'text/xml' } });
      }),
    ]);
    await expect(yukiSoap(CREDS, { service: 'Accounting', operation: 'Administrations', params: {} })).rejects.toThrow(
      /exceeded|bytes/i
    );
  });
});

describe('resolveHttpConfig still refuses placeholders', () => {
  it('keeps fail-closed S2S startup', () => {
    expect(() => resolveHttpConfig({ AUTH_MODE: 'gateway', CONDUIT_S2S_SECRET: 'changeme' })).toThrow(/placeholder/);
  });
});
