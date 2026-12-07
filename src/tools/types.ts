import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { ToolTier } from '../config.js';
import type { YukiCredentials } from '../types.js';

export type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

export type ToolArgs = Record<string, unknown>;

export interface ToolDef {
  tier: ToolTier;
  tool: Tool;
  /** Receives only the arguments declared in `tool.inputSchema.properties`. Returns a JSON-serializable value; output is redacted and truncated by the dispatcher. */
  handler: (args: ToolArgs, creds: YukiCredentials) => Promise<unknown>;
  /** Output must be returned whole (e.g. base64 file content): over the cap is an error, never truncated. */
  noTruncate?: boolean;
}
