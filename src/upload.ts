/**
 * Strict base64 decode + extension/magic-byte allowlist for Archive uploads.
 */
import { ArgumentError } from './types.js';

/** Decoded upload cap aligned with the 1 MiB MCP HTTP body (~750 KiB payload + JSON overhead). */
export const MAX_UPLOAD_BYTES = 750 * 1024;

/** Base64 character budget for MAX_UPLOAD_BYTES (with padding slack). */
export const MAX_UPLOAD_BASE64_CHARS = Math.ceil(MAX_UPLOAD_BYTES / 3) * 4 + 8;

const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export type AllowedUploadKind = 'pdf' | 'png' | 'jpeg' | 'tiff' | 'xml' | 'csv' | 'xlsx' | 'docx';

const EXT_TO_KIND: Record<string, AllowedUploadKind> = {
  pdf: 'pdf',
  png: 'png',
  jpg: 'jpeg',
  jpeg: 'jpeg',
  tif: 'tiff',
  tiff: 'tiff',
  xml: 'xml',
  csv: 'csv',
  xlsx: 'xlsx',
  docx: 'docx',
};

function startsWith(buf: Buffer, bytes: number[]): boolean {
  if (buf.length < bytes.length) return false;
  return bytes.every((b, i) => buf[i] === b);
}

function looksLikeXml(buf: Buffer): boolean {
  let i = 0;
  // UTF-8 BOM
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) i = 3;
  while (i < buf.length && (buf[i] === 0x20 || buf[i] === 0x09 || buf[i] === 0x0d || buf[i] === 0x0a)) i++;
  return buf[i] === 0x3c; // '<'
}

function looksLikeCsv(buf: Buffer): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  // Reject NUL / high binary density
  let weird = 0;
  for (const b of sample) {
    if (b === 0) return false;
    if (b < 0x09 || (b > 0x0d && b < 0x20)) weird++;
  }
  return weird / sample.length < 0.05;
}

function detectKind(buf: Buffer): AllowedUploadKind | undefined {
  if (startsWith(buf, [0x25, 0x50, 0x44, 0x46])) return 'pdf'; // %PDF
  if (startsWith(buf, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (startsWith(buf, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (startsWith(buf, [0x49, 0x49, 0x2a, 0x00]) || startsWith(buf, [0x4d, 0x4d, 0x00, 0x2a])) return 'tiff';
  if (startsWith(buf, [0x50, 0x4b, 0x03, 0x04]) || startsWith(buf, [0x50, 0x4b, 0x05, 0x06])) {
    // ZIP container — kind decided by extension (xlsx/docx)
    return undefined;
  }
  if (looksLikeXml(buf)) return 'xml';
  if (looksLikeCsv(buf)) return 'csv';
  return undefined;
}

export function extensionOf(fileName: string): string {
  const base = fileName.split(/[/\\]/).pop() ?? fileName;
  const dot = base.lastIndexOf('.');
  if (dot < 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

/**
 * Collapse path traversal to a single basename and reject unsafe characters.
 * `../../a.pdf` → `a.pdf`. Unicode letters (e.g. `ü.pdf`, `é.pdf`) are allowed
 * for NL/BE filenames; path separators and control chars are not.
 */
export function sanitizeUploadFileName(fileName: string): string {
  const trimmed = fileName.trim();
  if (!trimmed || trimmed.length > 255) {
    throw new ArgumentError('file_name must be 1–255 characters.');
  }
  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) {
      throw new ArgumentError('file_name must not contain control characters.');
    }
  }
  const base = trimmed.split(/[/\\]/).pop() ?? '';
  if (!base || base === '.' || base === '..') {
    throw new ArgumentError('file_name must be a basename with an allowlisted extension.');
  }
  for (let i = 0; i < base.length; i++) {
    const ch = base[i]!;
    const c = base.charCodeAt(i);
    if (c < 0x20 || c === 0x7f || '<>:"|?*'.includes(ch)) {
      throw new ArgumentError('file_name contains forbidden characters.');
    }
  }
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) {
    throw new ArgumentError('file_name must include a stem and an extension.');
  }
  const stem = base.slice(0, dot);
  const ext = base.slice(dot + 1);
  if (!/^[A-Za-z0-9]+$/.test(ext)) {
    throw new ArgumentError('file_name extension must be alphanumeric.');
  }
  // Stem: Unicode letters/digits plus . _ - space (no leading/trailing space).
  if (!/^[\p{L}\p{N}](?:[\p{L}\p{N}._ -]*[\p{L}\p{N}])?$/u.test(stem) && !/^[\p{L}\p{N}]$/u.test(stem)) {
    throw new ArgumentError(
      'file_name stem must be letters/digits (Unicode allowed) with optional . _ - /space.'
    );
  }
  return base;
}

/**
 * Strictly validates base64, decodes, checks size, and requires extension +
 * magic bytes to agree on an allowlisted type. Returns a sanitized basename.
 */
export function validateUpload(
  fileName: string,
  dataBase64: string
): { bytes: Buffer; kind: AllowedUploadKind; fileName: string } {
  const safeName = sanitizeUploadFileName(fileName);
  const trimmed = dataBase64.replace(/\s+/g, '');
  if (!trimmed || trimmed.length > MAX_UPLOAD_BASE64_CHARS) {
    throw new ArgumentError(
      `data_base64 exceeds the upload cap (~${MAX_UPLOAD_BYTES} bytes decoded / ${MAX_UPLOAD_BASE64_CHARS} base64 chars; limited by the 1 MiB MCP HTTP body).`
    );
  }
  if (!BASE64_RE.test(trimmed)) {
    throw new ArgumentError('data_base64 must be strict base64 (alphabet A–Z a–z 0–9 + / with valid padding).');
  }
  let bytes: Buffer;
  try {
    bytes = Buffer.from(trimmed, 'base64');
  } catch {
    throw new ArgumentError('data_base64 could not be decoded.');
  }
  // Reject input that is not a faithful base64 encoding of the decoded bytes.
  const reencoded = bytes.toString('base64');
  if (reencoded !== trimmed) {
    throw new ArgumentError('data_base64 is not canonical base64 for its decoded payload.');
  }
  if (bytes.length === 0) throw new ArgumentError('Decoded upload is empty.');
  if (bytes.length > MAX_UPLOAD_BYTES) {
    throw new ArgumentError(
      `Decoded upload is ${bytes.length} bytes; max is ${MAX_UPLOAD_BYTES} bytes (~750 KiB, limited by the 1 MiB MCP HTTP body).`
    );
  }

  const ext = extensionOf(safeName);
  const kindFromExt = EXT_TO_KIND[ext];
  if (!kindFromExt) {
    throw new ArgumentError(
      `file_name extension ".${ext || '(none)'}" is not allowed. Allowed: ${Object.keys(EXT_TO_KIND).join(', ')}.`
    );
  }

  const kindFromMagic = detectKind(bytes);
  if (kindFromExt === 'xlsx' || kindFromExt === 'docx') {
    if (!startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) && !startsWith(bytes, [0x50, 0x4b, 0x05, 0x06])) {
      throw new ArgumentError(`file_name suggests ${kindFromExt} but magic bytes are not a ZIP/OOXML container.`);
    }
    return { bytes, kind: kindFromExt, fileName: safeName };
  }
  if (kindFromMagic !== kindFromExt) {
    throw new ArgumentError(
      `file_name extension ".${ext}" does not match file magic bytes (detected ${kindFromMagic ?? 'unknown'}).`
    );
  }
  return { bytes, kind: kindFromExt, fileName: safeName };
}
