import { createHmac } from 'node:crypto';
import { vi } from 'vitest';
import type { CallToolResult } from '../tools/types.js';
import type { YukiCredentials } from '../types.js';

/**
 * Every fake credential used by the test suite lives here. .gitleaks.toml
 * allowlists these exact strings and nothing broader.
 */
export const FAKE_ACCESS_KEY = 'test-yuki-access-key-not-real-9f8e7d';
export const FAKE_SESSION_ID = 'test-yuki-session-id-not-real-abc123';
export const FAKE_ADMIN_ID = 'test-admin-id-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
export const FAKE_DOMAIN_ID = 'test-domain-id-11111111-2222-3333-4444-555555555555';
export const FAKE_S2S_SECRET = 'test-s2s-7Hq2Lw9Zr4Kx8Mv3Nb6Pc1Td5Fg0Yj';
export const FAKE_HOST = 'http://127.0.0.1:9';

export const CREDS: YukiCredentials = {
  accessKey: FAKE_ACCESS_KEY,
  administrationId: FAKE_ADMIN_ID,
  region: 'nl',
};

export function textOf(result: CallToolResult): string {
  const block = result.content?.[0];
  if (!block || block.type !== 'text') throw new Error(`Expected text content, got ${JSON.stringify(block)}`);
  return block.text;
}

export function soapOk(operation: string, resultXml: string): Response {
  const body =
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">` +
    `<soap:Body><${operation}Response xmlns="http://www.theyukicompany.com/">` +
    `<${operation}Result>${resultXml}</${operation}Result>` +
    `</${operation}Response></soap:Body></soap:Envelope>`;
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/xml; charset=utf-8' } });
}

export function soapFault(faultstring: string, detail = ''): Response {
  const body =
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">` +
    `<soap:Body><soap:Fault><faultcode>soap:Server</faultcode>` +
    `<faultstring>${faultstring}</faultstring>` +
    (detail ? `<detail>${detail}</detail>` : '') +
    `</soap:Fault></soap:Body></soap:Envelope>`;
  return new Response(body, { status: 500, headers: { 'Content-Type': 'text/xml; charset=utf-8' } });
}

export interface RecordedCall {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: string | undefined;
}

type Route = (call: RecordedCall) => Response | undefined | Promise<Response | undefined>;

/**
 * Installs a fetch stub that routes Yuki SOAP calls. Unmatched requests fail
 * the test loudly with a 599.
 */
export function mockYuki(routes: Route[] = []) {
  const calls: RecordedCall[] = [];
  const realFetch = globalThis.fetch.bind(globalThis);
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url);
    const isYuki =
      url.pathname.includes('/ws/') &&
      (url.hostname === 'api.yukiworks.nl' ||
        url.hostname === 'api.yukiworks.be' ||
        url.hostname === '127.0.0.1' ||
        url.hostname === 'localhost');
    if (!isYuki) {
      return realFetch(input, init);
    }
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const body = init?.body === undefined || init.body === null ? undefined : String(init.body);
    const call: RecordedCall = { method: init?.method ?? 'GET', url, headers, body };
    calls.push(call);
    for (const route of routes) {
      const res = await route(call);
      if (res) return res;
    }
    return new Response(`unmatched ${call.method} ${url.pathname}`, { status: 599 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

export function routeSoap(service: string, operation: string, respond: (call: RecordedCall) => Response): Route {
  return (call) => {
    if (call.method !== 'POST') return undefined;
    if (!call.url.pathname.endsWith(`/ws/${service}.asmx`)) return undefined;
    if (!call.body?.includes(`<${operation}`) && !call.body?.includes(`:${operation}`)) return undefined;
    return respond(call);
  };
}

export function s2sHeader(secret: string = FAKE_S2S_SECRET, t = Math.floor(Date.now() / 1000)): string {
  const v1 = createHmac('sha256', secret).update(`t=${t}`).digest('hex');
  return `t=${t},v1=${v1}`;
}

export function useEnvCreds(): void {
  process.env.YUKI_ACCESS_KEY = FAKE_ACCESS_KEY;
  process.env.YUKI_ADMINISTRATION_ID = FAKE_ADMIN_ID;
  process.env.YUKI_REGION = 'nl';
  process.env.YUKI_ALLOW_HOST_OVERRIDE = '1';
  process.env.YUKI_HOST_OVERRIDE = FAKE_HOST;
}

/** Default routes: Authenticate + passthrough Administrations. */
export function defaultAuthRoutes(extra: Route[] = []): Route[] {
  return [
    routeSoap('Accounting', 'Authenticate', (call) => {
      if (call.body?.includes(FAKE_ACCESS_KEY)) return soapOk('Authenticate', FAKE_SESSION_ID);
      return soapFault('Invalid access key');
    }),
    ...extra,
  ];
}
