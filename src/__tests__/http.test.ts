import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveHttpConfig, s2sSecretProblem, startHttpServer, StartupError } from '../http.js';
import { resetGatewayLock, TOOL_TIERS_HEADER } from '../config.js';
import { resetToolsets } from '../tools/index.js';
import {
  FAKE_ACCESS_KEY,
  FAKE_ADMIN_ID,
  FAKE_S2S_SECRET,
  FAKE_SESSION_ID,
  defaultAuthRoutes,
  mockYuki,
  routeSoap,
  s2sHeader,
  soapOk,
} from './helpers.js';

afterEach(async () => {
  vi.unstubAllGlobals();
  resetGatewayLock();
  resetToolsets();
  for (const k of [
    'YUKI_ACCESS_KEY',
    'YUKI_ADMINISTRATION_ID',
    'YUKI_REGION',
    'AUTH_MODE',
    'CONDUIT_S2S_SECRET',
    'MCP_ALLOW_INSECURE_DEV',
    'MCP_HTTP_HOST',
    'MCP_HTTP_PORT',
    'YUKI_TOOL_TIERS',
    'YUKI_ALLOW_HOST_OVERRIDE',
    'NODE_ENV',
  ]) {
    delete process.env[k];
  }
});

async function listenGateway(opts: { tiers?: string } = {}) {
  if (opts.tiers) process.env.YUKI_TOOL_TIERS = opts.tiers;
  else process.env.YUKI_TOOL_TIERS = 'read,write';
  resetToolsets();
  const server = await startHttpServer({
    s2sSecret: FAKE_S2S_SECRET,
    host: '127.0.0.1',
    port: 0,
    authMode: 'gateway',
    allowedHosts: null,
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('expected TCP address');
  return { server, base: `http://127.0.0.1:${addr.port}` };
}

function mcpHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'x-gateway-s2s': s2sHeader(),
    'x-yuki-access-key': FAKE_ACCESS_KEY,
    'x-yuki-administration-id': FAKE_ADMIN_ID,
    'x-yuki-region': 'nl',
    ...extra,
  };
}

describe('resolveHttpConfig', () => {
  it('refuses empty or placeholder S2S secrets', () => {
    expect(() => resolveHttpConfig({ AUTH_MODE: 'gateway' })).toThrow(StartupError);
    expect(() => resolveHttpConfig({ AUTH_MODE: 'gateway', CONDUIT_S2S_SECRET: 'changeme' })).toThrow(/placeholder/);
    expect(s2sSecretProblem('aaaa'.repeat(10))).toMatch(/repeated|few distinct/);
  });

  it('AUTH_MODE=env refuses to start without Yuki credentials', () => {
    expect(() => resolveHttpConfig({ AUTH_MODE: 'env', CONDUIT_S2S_SECRET: FAKE_S2S_SECRET })).toThrow(/YUKI_ACCESS_KEY/);
  });

  it('accepts a strong secret and gateway mode', () => {
    const cfg = resolveHttpConfig({
      AUTH_MODE: 'gateway',
      CONDUIT_S2S_SECRET: FAKE_S2S_SECRET,
      MCP_HTTP_PORT: '18080',
    });
    expect(cfg.authMode).toBe('gateway');
    expect(cfg.port).toBe(18080);
    expect(cfg.host).toBe('127.0.0.1');
  });

  it('refuses YUKI_ALLOW_HOST_OVERRIDE in production', () => {
    expect(() =>
      resolveHttpConfig({
        AUTH_MODE: 'gateway',
        CONDUIT_S2S_SECRET: FAKE_S2S_SECRET,
        YUKI_ALLOW_HOST_OVERRIDE: '1',
        NODE_ENV: 'production',
        MCP_HTTP_HOST: '127.0.0.1',
      })
    ).toThrow(/YUKI_ALLOW_HOST_OVERRIDE.*production/);
  });

  it('refuses MCP_ALLOW_INSECURE_DEV in production', () => {
    expect(() =>
      resolveHttpConfig({
        AUTH_MODE: 'gateway',
        MCP_ALLOW_INSECURE_DEV: '1',
        NODE_ENV: 'production',
      })
    ).toThrow(/MCP_ALLOW_INSECURE_DEV.*production/);
  });
});

describe('HTTP gateway', () => {
  it('rejects missing S2S and missing Yuki headers', async () => {
    const { server, base } = await listenGateway();
    try {
      const noS2s = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-yuki-access-key': FAKE_ACCESS_KEY },
        body: '{}',
      });
      expect(noS2s.status).toBe(401);

      const noCreds = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-gateway-s2s': s2sHeader(),
        },
        body: '{}',
      });
      expect(noCreds.status).toBe(401);
    } finally {
      server.close();
    }
  });

  it('rejects client host override headers', async () => {
    const { server, base } = await listenGateway();
    try {
      const res = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: mcpHeaders({ 'x-yuki-base-url': 'https://evil.example' }),
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(res.status).toBe(400);
    } finally {
      server.close();
    }
  });

  it('narrows tiers via X-Conduit-Tool-Tiers and serves tools/list', async () => {
    mockYuki(
      defaultAuthRoutes([
        routeSoap('Accounting', 'Administrations', () => soapOk('Administrations', `<n>${FAKE_SESSION_ID}</n>`)),
      ])
    );
    const { server, base } = await listenGateway({ tiers: 'read,write,admin' });
    try {
      const list = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: mcpHeaders({ [TOOL_TIERS_HEADER]: 'read' }),
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(list.status).toBe(200);
      const json = (await list.json()) as { result?: { tools?: { name: string }[] } };
      const names = (json.result?.tools ?? []).map((t) => t.name);
      expect(names.length).toBe(33);
      expect(names).not.toContain('yuki_create_sales_invoice');
      expect(names).toContain('yuki_list_administrations');
    } finally {
      server.close();
    }
  });

  it('health is unauthenticated', async () => {
    const { server, base } = await listenGateway();
    try {
      const res = await fetch(`${base}/health`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { status: string };
      expect(body.status).toBe('ok');
    } finally {
      server.close();
    }
  });
});
