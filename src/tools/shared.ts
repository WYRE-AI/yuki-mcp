import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';

export const READ_ONLY: ToolAnnotations = { readOnlyHint: true, openWorldHint: true };

export const WRITE: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};

export const WRITE_DESTRUCTIVE: ToolAnnotations = { ...WRITE, destructiveHint: true };

export const ADMIN: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
};

export const CONFIRM_PROP = {
  confirm: {
    type: 'boolean',
    description: 'Must be true. Set only after the user has explicitly confirmed this exact action and target.',
  },
} as const;

/** Contacts page at 100 per page (Yuki). */
export const MAX_PAGE_NUMBER = 10_000;

export const MAX_RECORDS = 500;

export const DATE_PROP = (description: string) =>
  ({
    type: 'string',
    pattern: '^\\d{4}-\\d{2}-\\d{2}(T[\\d:.+-Z]+)?$',
    description,
  }) as const;
