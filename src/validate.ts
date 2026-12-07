import { ArgumentError } from './types.js';

type Args = Record<string, unknown>;

export function optionalString(args: Args, key: string, opts: { max?: number; pattern?: RegExp } = {}): string | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new ArgumentError(`"${key}" must be a string.`);
  const trimmed = v.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.length > (opts.max ?? 1000)) throw new ArgumentError(`"${key}" is too long (max ${opts.max ?? 1000}).`);
  if (opts.pattern && !opts.pattern.test(trimmed)) throw new ArgumentError(`"${key}" has an invalid format.`);
  return trimmed;
}

export function requiredString(args: Args, key: string, opts: { max?: number; pattern?: RegExp } = {}): string {
  const v = optionalString(args, key, opts);
  if (v === undefined) throw new ArgumentError(`"${key}" is required.`);
  return v;
}

const GUIDish = /^[0-9a-fA-F-]{8,64}$/;

export function optionalGuid(args: Args, key: string): string | undefined {
  return optionalString(args, key, { max: 64, pattern: GUIDish });
}

export function requiredGuid(args: Args, key: string): string {
  const v = optionalGuid(args, key);
  if (!v) throw new ArgumentError(`"${key}" is required.`);
  return v;
}

export function optionalInt(args: Args, key: string, opts: { min: number; max: number }): number | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isInteger(n)) throw new ArgumentError(`"${key}" must be an integer.`);
  if (n < opts.min || n > opts.max) throw new ArgumentError(`"${key}" must be between ${opts.min} and ${opts.max}.`);
  return n;
}

export function requiredInt(args: Args, key: string, opts: { min: number; max: number }): number {
  const v = optionalInt(args, key, opts);
  if (v === undefined) throw new ArgumentError(`"${key}" is required.`);
  return v;
}

export function optionalNumber(args: Args, key: string, opts: { min?: number; max?: number } = {}): number | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new ArgumentError(`"${key}" must be a number.`);
  if (opts.min !== undefined && n < opts.min) throw new ArgumentError(`"${key}" must be >= ${opts.min}.`);
  if (opts.max !== undefined && n > opts.max) throw new ArgumentError(`"${key}" must be <= ${opts.max}.`);
  return n;
}

export function optionalBool(args: Args, key: string): boolean | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'boolean') throw new ArgumentError(`"${key}" must be a boolean.`);
  return v;
}

export function optionalObject(args: Args, key: string): Record<string, unknown> | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'object' || Array.isArray(v)) throw new ArgumentError(`"${key}" must be an object.`);
  return v as Record<string, unknown>;
}

/** ISO date (YYYY-MM-DD) or full ISO-8601 datetime. */
export function optionalDate(args: Args, key: string): string | undefined {
  const v = optionalString(args, key, { max: 40 });
  if (!v) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}(T[\d:.+\-Z]+)?$/.test(v)) {
    throw new ArgumentError(`"${key}" must be YYYY-MM-DD or an ISO-8601 datetime.`);
  }
  return v;
}

export function requiredDate(args: Args, key: string): string {
  const v = optionalDate(args, key);
  if (!v) throw new ArgumentError(`"${key}" is required.`);
  return v;
}

/** Requires the explicit `confirm: true` flag on admin-tier tools. */
export function requireConfirm(args: Args): void {
  if (args.confirm !== true) {
    throw new ArgumentError('This is an admin-tier action. Confirm with the user, then call again with "confirm": true.');
  }
}
