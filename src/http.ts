import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { runWithCredentials } from './client.js';
import {
  lockGatewayMode,
  MAX_BODY_BYTES,
  narrowTiers,
  parseAuthMode,
  TOOL_TIERS_HEADER,
  type AuthMode,
} from './config.js';
import { parseRegion } from './region.js';
import { verifyS2sHeader, S2S_HEADER } from './s2s-verify.js';
import { createServer } from './server.js';
import { getDefaultToolset, toolsetForTiers } from './tools/index.js';
import type { YukiCredentials } from './types.js';
import { UnsafeHostError } from './types.js';
import { logger } from './utils/logger.js';

/**
 * HTTP transport. Fails closed:
 * - refuses to start without a real CONDUIT_S2S_SECRET (>= 32 chars, not a
 *   known placeholder) unless MCP_ALLOW_INSECURE_DEV=1 (binds 127.0.0.1 only);
 * - AUTH_MODE=gateway takes credentials only from per-request X-Yuki-* headers
 *   and never falls back to the process environment;
 * - AUTH_MODE=env refuses to start with missing YUKI_ACCESS_KEY /
 *   YUKI_ADMINISTRATION_ID;
 * - MCP_ALLOW_INSECURE_DEV=1 and YUKI_ALLOW_HOST_OVERRIDE=1 are refused when
 *   NODE_ENV=production; override also requires a loopback bind;
 * - gateway mode never accepts a base-URL / host override from clients;
 * - X-Conduit-Tool-Tiers can only narrow YUKI_TOOL_TIERS for one request.
 */

const LOOPBACK_HOST = '127.0.0.1';
export const MIN_S2S_SECRET_LENGTH = 32;

function isProductionEnv(env: NodeJS.ProcessEnv): boolean {
  return (env.NODE_ENV ?? '').trim().toLowerCase() === 'production';
}

const KNOWN_PLACEHOLDER_SECRETS = new Set([
  'replace-with-a-real-secret',
  'replace-with-openssl-rand-hex-32',
  'your-s2s-secret',
  'your-secret',
  'changeme',
  'change-me',
  'placeholder',
  'secret',
  'example',
  'replace-me',
  's2s-secret',
  'conduit-s2s-secret',
]);

export class StartupError extends Error {}

export type { AuthMode };

export interface HttpConfig {
  s2sSecret: string;
  host: string;
  port: number;
  authMode: AuthMode;
  allowedHosts: ReadonlySet<string> | null;
}

function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[(.+)\]$/, '$1');
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1';
}

/** Placeholder, too short, or a short pattern repeated. */
export function s2sSecretProblem(secret: string): string | null {
  if (KNOWN_PLACEHOLDER_SECRETS.has(secret.toLowerCase())) return 'is a known placeholder';
  if (/replace|changeme|change-me|placeholder|example|your-?secret/i.test(secret)) return 'looks like a placeholder';
  if (secret.length < MIN_S2S_SECRET_LENGTH) return `is shorter than ${MIN_S2S_SECRET_LENGTH} characters`;
  if (/^(.{1,8}?)\1+$/.test(secret)) return 'is a repeated character pattern';
  if (new Set(secret).size < 8) return 'has too few distinct characters';
  return null;
}

function parseAllowedHosts(raw: string | undefined): ReadonlySet<string> | null {
  const entries = (raw ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return entries.length ? new Set(entries) : null;
}

/** Validates the environment for the HTTP transport. Throws StartupError; never logs the secret. */
export function resolveHttpConfig(env: NodeJS.ProcessEnv = process.env): HttpConfig {
  let authMode: AuthMode;
  try {
    authMode = parseAuthMode(env.AUTH_MODE);
  } catch (err) {
    throw new StartupError((err as Error).message);
  }

  const port = Number.parseInt(env.MCP_HTTP_PORT || '8080', 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new StartupError('MCP_HTTP_PORT must be a valid TCP port.');

  const configuredHost = (env.MCP_HTTP_HOST ?? '').trim();
  const secret = (env.CONDUIT_S2S_SECRET ?? '').trim();
  let host = configuredHost || LOOPBACK_HOST;
  const production = isProductionEnv(env);

  if (env.MCP_ALLOW_INSECURE_DEV === '1' && production) {
    throw new StartupError(
      'Refusing to start HTTP server: MCP_ALLOW_INSECURE_DEV=1 is not allowed when NODE_ENV=production.'
    );
  }

  if (env.YUKI_ALLOW_HOST_OVERRIDE === '1') {
    if (production) {
      throw new StartupError(
        'Refusing to start HTTP server: YUKI_ALLOW_HOST_OVERRIDE=1 is not allowed when NODE_ENV=production.'
      );
    }
    const bindHost = !secret && env.MCP_ALLOW_INSECURE_DEV === '1' ? LOOPBACK_HOST : configuredHost || LOOPBACK_HOST;
    if (!isLoopbackHost(bindHost)) {
      throw new StartupError(
        'Refusing to start HTTP server: YUKI_ALLOW_HOST_OVERRIDE=1 requires a loopback bind (127.0.0.1 / localhost / ::1).'
      );
    }
  }

  if (!secret) {
    if (env.MCP_ALLOW_INSECURE_DEV !== '1') {
      throw new StartupError(
        'Refusing to start HTTP server: CONDUIT_S2S_SECRET is empty. Set it to the gateway-provisioned secret (openssl rand -hex 32), or set MCP_ALLOW_INSECURE_DEV=1 for local development only.'
      );
    }
    if (configuredHost && !isLoopbackHost(configuredHost)) {
      logger.error(
        `MCP_HTTP_HOST=${configuredHost} ignored: MCP_ALLOW_INSECURE_DEV=1 without CONDUIT_S2S_SECRET binds ${LOOPBACK_HOST} only.`
      );
    }
    logger.error(
      'SECURITY WARNING: starting HTTP WITHOUT service-to-service authentication (MCP_ALLOW_INSECURE_DEV=1). Local development only; bound to 127.0.0.1.'
    );
    host = LOOPBACK_HOST;
  } else {
    const problem = s2sSecretProblem(secret);
    if (problem) {
      throw new StartupError(
        `Refusing to start HTTP server: CONDUIT_S2S_SECRET ${problem}. Generate one with \`openssl rand -hex 32\`.`
      );
    }
  }

  if (authMode === 'env') {
    if (!(env.YUKI_ACCESS_KEY ?? '').trim() || !(env.YUKI_ADMINISTRATION_ID ?? '').trim()) {
      throw new StartupError('AUTH_MODE=env requires YUKI_ACCESS_KEY and YUKI_ADMINISTRATION_ID.');
    }
    try {
      parseRegion(env.YUKI_REGION);
    } catch (err) {
      throw new StartupError(`Refusing to start: YUKI_REGION is not usable. ${(err as Error).message}`);
    }
  }

  return { s2sSecret: secret, host, port, authMode, allowedHosts: parseAllowedHosts(env.MCP_ALLOWED_HOSTS) };
}

function headerValue(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return;
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function hostAllowed(req: IncomingMessage, allowed: ReadonlySet<string> | null): boolean {
  if (!allowed) return true;
  const host = (req.headers.host ?? '').trim().toLowerCase();
  if (!host) return false;
  if (allowed.has(host)) return true;
  // Bracketed IPv6 ([::1]:8080) keeps its colons; only strip a port from other forms.
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(host);
  const withoutPort = bracketed ? bracketed[1] : host.replace(/:\d+$/, '');
  return allowed.has(withoutPort);
}

const LOOPBACK_ORIGIN_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * DNS-rebinding guard: browsers always send Origin, gateway clients do not.
 * A present Origin must be loopback or listed in MCP_ALLOWED_HOSTS.
 */
function originAllowed(req: IncomingMessage, allowed: ReadonlySet<string> | null): boolean {
  const origin = headerValue(req.headers.origin);
  if (origin === undefined) return true;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const hostname = url.hostname.toLowerCase();
  if (LOOPBACK_ORIGIN_HOSTS.has(hostname)) return true;
  if (!allowed) return false;
  return allowed.has(url.host.toLowerCase()) || allowed.has(hostname.replace(/^\[(.*)\]$/, '$1'));
}

class BodyTooLargeError extends Error {}

/**
 * Reads the body without destroying the request on overflow, so the 413
 * response can still be written on the same socket.
 */
function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const declared = Number.parseInt(req.headers['content-length'] ?? '', 10);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return Promise.reject(new BodyTooLargeError());
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
    };
    const onData = (buf: Buffer) => {
      size += buf.length;
      if (size > MAX_BODY_BYTES) {
        cleanup();
        req.pause();
        reject(new BodyTooLargeError());
        return;
      }
      chunks.push(buf);
    };
    const onEnd = () => {
      cleanup();
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : undefined);
      } catch (err) {
        reject(err);
      }
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
  });
}

function gatewayCredentials(req: IncomingMessage): { creds?: YukiCredentials; status?: number; error?: string } {
  const accessKey = headerValue(req.headers['x-yuki-access-key']);
  const administrationId = headerValue(req.headers['x-yuki-administration-id']);
  if (!accessKey || !administrationId) {
    return {
      status: 401,
      error:
        'Unauthorized: missing required gateway credential headers X-Yuki-Access-Key and/or X-Yuki-Administration-Id.',
    };
  }
  // Gateway mode never accepts a host/base-URL override from clients.
  if (headerValue(req.headers['x-yuki-base-url']) !== undefined || headerValue(req.headers['x-yuki-host']) !== undefined) {
    return {
      status: 400,
      error: 'Bad request: gateway mode ignores host overrides; omit X-Yuki-Base-Url / X-Yuki-Host.',
    };
  }
  let region;
  try {
    region = parseRegion(headerValue(req.headers['x-yuki-region']));
  } catch (err) {
    if (err instanceof UnsafeHostError) {
      return { status: 400, error: `Bad X-Yuki-Region: ${err.message}` };
    }
    throw err;
  }
  const domainId = headerValue(req.headers['x-yuki-domain-id']);
  return { creds: { accessKey, administrationId, region, domainId } };
}

/** Raw tier header if present (even empty, which narrows to no tools); undefined if absent. */
function tierHeader(req: IncomingMessage): string | undefined {
  const raw = req.headers[TOOL_TIERS_HEADER];
  if (raw === undefined) return undefined;
  return Array.isArray(raw) ? raw.join(',') : raw;
}

export async function startHttpServer(config: HttpConfig = resolveHttpConfig()): Promise<Server> {
  if (config.authMode === 'gateway') lockGatewayMode();
  const toolset = getDefaultToolset();

  const httpServer = createHttpServer(async (req, res) => {
    let pathname: string;
    try {
      pathname = new URL(req.url || '/', 'http://localhost').pathname;
    } catch {
      sendJson(res, 400, { error: 'Bad request target.' });
      return;
    }

    if (pathname === '/health') {
      sendJson(res, 200, { status: 'ok', transport: 'http', mode: config.authMode, timestamp: new Date().toISOString() });
      return;
    }
    if (pathname !== '/mcp') {
      sendJson(res, 404, { error: 'Not found', endpoints: ['/mcp', '/health'] });
      return;
    }
    if (!originAllowed(req, config.allowedHosts)) {
      sendJson(res, 403, { error: 'Forbidden: Origin is not loopback or in MCP_ALLOWED_HOSTS.' });
      return;
    }
    if (!hostAllowed(req, config.allowedHosts)) {
      sendJson(res, 403, { error: 'Forbidden: Host header is not in MCP_ALLOWED_HOSTS.' });
      return;
    }
    if (config.s2sSecret && !verifyS2sHeader(headerValue(req.headers[S2S_HEADER]), config.s2sSecret)) {
      sendJson(res, 401, {
        error: 'Missing or invalid X-Gateway-S2S header: this endpoint only accepts requests signed by the gateway.',
      });
      return;
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, {
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Method not allowed: this server is stateless; use POST.' },
        id: null,
      });
      return;
    }

    let body: unknown;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        // Node closes the socket once this response has flushed.
        res.setHeader('Connection', 'close');
        sendJson(res, 413, { error: `Request body exceeds ${MAX_BODY_BYTES} bytes.` });
      } else {
        sendJson(res, 400, { jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null });
      }
      return;
    }

    const handle = async () => {
      const requested = tierHeader(req);
      const tiers = narrowTiers(toolset.tiers, requested);
      if (requested !== undefined && tiers.size < toolset.tiers.size) {
        logger.debug('Tool tiers narrowed by header', { configured: [...toolset.tiers], effective: [...tiers] });
      }
      const server = createServer(toolsetForTiers(tiers));
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    };

    try {
      if (config.authMode === 'gateway') {
        const { creds, status, error } = gatewayCredentials(req);
        if (!creds) {
          sendJson(res, status ?? 401, { error });
          return;
        }
        await runWithCredentials(creds, handle);
        return;
      }
      await handle();
    } catch (err) {
      logger.error('Unhandled MCP request error', { errorType: err instanceof Error ? err.constructor.name : typeof err });
      sendJson(res, 500, { jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
    }
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => reject(err);
    httpServer.once('error', onError);
    httpServer.listen(config.port, config.host, () => {
      httpServer.off('error', onError);
      logger.info(`HTTP streaming server listening on ${config.host}:${config.port}`, {
        mode: config.authMode,
        tiers: [...toolset.tiers],
        tools: toolset.tools.length,
        hostAllowlist: config.allowedHosts ? config.allowedHosts.size : 'off',
      });
      resolve();
    });
  });

  return httpServer;
}

// Vitest imports this module to call startHttpServer; skip the CLI entrypoint there.
if (process.env.VITEST !== 'true') {
  if (process.env.MCP_TRANSPORT === 'http') {
    try {
      const config = resolveHttpConfig();
      getDefaultToolset();
      startHttpServer(config).catch((error: unknown) => {
        logger.error('Fatal startup error', { error: error instanceof Error ? error.message : String(error) });
        process.exit(1);
      });
    } catch (error) {
      logger.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
  } else {
    await import('./index.js');
  }
}
