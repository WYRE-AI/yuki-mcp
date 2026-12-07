import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { credentialSecrets } from '../auth.js';
import { MissingCredentialsError, resolveCredentials } from '../client.js';
import { ALL_TIERS, maxResponseChars, parseToolTiers, type ToolTier } from '../config.js';
import { getCachedSession } from '../session.js';
import { renderSafe } from '../redact.js';
import {
  ArgumentError,
  UnsafeHostError,
  YukiApiError,
  YukiAuthError,
  YukiRateLimitError,
} from '../types.js';
import type { YukiCredentials } from '../types.js';
import { logger } from '../utils/logger.js';
import { ADMIN_TOOLS } from './admin.js';
import { ADMINISTRATION_TOOLS } from './administrations.js';
import { ARCHIVE_TOOLS } from './archive.js';
import { BACKOFFICE_TOOLS } from './backoffice.js';
import { CONTACT_TOOLS } from './contacts.js';
import { LEDGER_TOOLS } from './ledger.js';
import { PROJECT_TOOLS } from './projects.js';
import type { CallToolResult, ToolArgs, ToolDef } from './types.js';
import { VAT_TOOLS } from './vat.js';

/** Every tool this server knows, in tools/list order. Tier filtering happens in buildToolset. */
export const ALL_TOOL_DEFS: readonly ToolDef[] = [
  ...ADMINISTRATION_TOOLS,
  ...CONTACT_TOOLS,
  ...LEDGER_TOOLS,
  ...PROJECT_TOOLS,
  ...ARCHIVE_TOOLS,
  ...VAT_TOOLS,
  ...BACKOFFICE_TOOLS,
  ...ADMIN_TOOLS,
];

export interface Toolset {
  tiers: ReadonlySet<ToolTier>;
  tools: Tool[];
  dispatch: (name: string, args: unknown, signal?: AbortSignal) => Promise<CallToolResult>;
}

function errorResult(message: string): CallToolResult {
  return { content: [{ type: 'text', text: `Error: ${message}` }], isError: true };
}

/** Keeps only arguments declared in the tool's input schema; anything else never reaches a handler or Yuki. */
export function pickDeclaredArgs(tool: Tool, args: unknown): ToolArgs {
  const declared = Object.keys(tool.inputSchema.properties ?? {});
  const source = args && typeof args === 'object' && !Array.isArray(args) ? (args as ToolArgs) : {};
  const out: ToolArgs = {};
  for (const key of declared) {
    if (Object.prototype.hasOwnProperty.call(source, key)) out[key] = source[key];
  }
  return out;
}

function describeError(err: unknown): string {
  if (err instanceof YukiRateLimitError) {
    return `${err.message}${err.retryAfterSeconds !== undefined ? ` Retry after ${err.retryAfterSeconds}s.` : ''}`;
  }
  if (
    err instanceof ArgumentError ||
    err instanceof MissingCredentialsError ||
    err instanceof UnsafeHostError ||
    err instanceof YukiAuthError ||
    err instanceof YukiApiError
  ) {
    return err.message;
  }
  return 'Unexpected internal error while calling Yuki.';
}

export function buildToolset(tiers: ReadonlySet<ToolTier>): Toolset {
  const enabled = ALL_TOOL_DEFS.filter((d) => tiers.has(d.tier));
  const byName = new Map(enabled.map((d) => [d.tool.name, d]));
  const tools = enabled.map((d) => d.tool);

  async function dispatch(name: string, rawArgs: unknown, _signal?: AbortSignal): Promise<CallToolResult> {
    const def = byName.get(name);
    if (!def || !tiers.has(def.tier)) return errorResult(`Unknown tool: ${name}`);

    const started = Date.now();
    let creds: YukiCredentials | undefined;
    try {
      creds = resolveCredentials();
      const value = await def.handler(pickDeclaredArgs(def.tool, rawArgs), creds);
      logger.info('Tool call succeeded', { tool: name, tier: def.tier, ms: Date.now() - started });
      const secrets = credentialSecrets(creds, getCachedSession(creds));
      const maxChars = maxResponseChars();
      if (def.noTruncate) {
        const text = renderSafe(value, Number.POSITIVE_INFINITY, secrets);
        if (text.length > maxChars) {
          return errorResult(
            `Result is ${text.length} characters, over the ${maxChars}-character response cap (YUKI_MAX_RESPONSE_CHARS); it cannot be returned in full.`
          );
        }
        return { content: [{ type: 'text', text }] };
      }
      return { content: [{ type: 'text', text: renderSafe(value, maxChars, secrets) }] };
    } catch (err) {
      const secrets = creds ? credentialSecrets(creds, getCachedSession(creds)) : [];
      const message = renderSafe(describeError(err), 4000, secrets);
      logger.warn('Tool call failed', {
        tool: name,
        tier: def.tier,
        ms: Date.now() - started,
        errorType: err instanceof Error ? err.constructor.name : typeof err,
      });
      if (!(err instanceof Error) || err.constructor === Error || err instanceof TypeError) {
        logger.error('Unexpected tool error', {
          tool: name,
          error: renderSafe(String(err), 500, secrets),
        });
      }
      return errorResult(message);
    }
  }

  return { tiers, tools, dispatch };
}

let defaultToolset: Toolset | undefined;
const toolsetCache = new Map<string, Toolset>();

/** Toolset for this process, from YUKI_TOOL_TIERS. Built once so tools/list is stable. */
export function getDefaultToolset(): Toolset {
  defaultToolset ??= buildToolset(parseToolTiers(process.env.YUKI_TOOL_TIERS));
  return defaultToolset;
}

/**
 * Toolset for a per-request tier set (already narrowed against the default
 * toolset's tiers by the caller). Tiers outside the process configuration are
 * dropped here as well, so this can never widen the surface.
 */
export function toolsetForTiers(requested: ReadonlySet<ToolTier>): Toolset {
  const base = getDefaultToolset();
  const tiers = ALL_TIERS.filter((t) => base.tiers.has(t) && requested.has(t));
  if (tiers.length === base.tiers.size) return base;
  const key = tiers.join(',');
  let toolset = toolsetCache.get(key);
  if (!toolset) {
    toolset = buildToolset(new Set(tiers));
    toolsetCache.set(key, toolset);
  }
  return toolset;
}

/** Test-only. */
export function resetToolsets(): void {
  defaultToolset = undefined;
  toolsetCache.clear();
}
