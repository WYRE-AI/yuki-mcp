#!/usr/bin/env node
// Lint MCP tool definitions for missing destructive-action warnings.
// Usage: node scripts/lint-destructive-warnings.mjs [path ...]
// Exits 1 if any tool whose name matches a destructive verb lacks both
// (a) a "⚠ DESTRUCTIVE" or "⚠ HIGH-IMPACT" prefix in its description, AND
// (b) annotations.destructiveHint: true.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const DESTRUCTIVE_VERBS = [
  'delete',
  'remove',
  'destroy',
  'wipe',
  'purge',
  'drop',
  'disable',
  'deactivate',
  'suspend',
  'revoke',
  'reset_password',
  'reset_mfa',
  'offboard',
  'terminate',
  'archive',
  'unarchive',
];

const SKIP_PATTERNS = [/_dropdown\b/, /_list\b/, /_list_/, /_search\b/, /_get\b/, /_lookups\b/];

const SKIP_DIRS = new Set(['node_modules', 'dist', '__tests__', '.git', 'docs']);

function* walk(dir) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (SKIP_DIRS.has(entry)) continue;
      yield* walk(full);
    } else if (entry.endsWith('.ts') && !entry.endsWith('.d.ts') && !entry.endsWith('.test.ts')) {
      yield full;
    }
  }
}

/**
 * Scans TS source once, skipping strings and comments. Returns each `{`'s
 * matching `}`, for every offset the innermost enclosing `{`, and whether the
 * offset is code (1) or inside a string / comment (0).
 */
function scanBraces(src) {
  const close = new Map();
  const enclosing = new Int32Array(src.length).fill(-1);
  const code = new Uint8Array(src.length).fill(1);
  const stack = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    enclosing[i] = stack.length ? stack[stack.length - 1] : -1;
    if (ch === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i);
      const end = nl < 0 ? src.length : nl;
      for (let j = i; j < end; j++) {
        enclosing[j] = enclosing[i];
        code[j] = 0;
      }
      i = end;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const endC = src.indexOf('*/', i + 2);
      const end = endC < 0 ? src.length : endC + 2;
      for (let j = i; j < end; j++) {
        enclosing[j] = enclosing[i];
        code[j] = 0;
      }
      i = end;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < src.length && src[j] !== ch) j += src[j] === '\\' ? 2 : 1;
      for (let k = i; k <= j && k < src.length; k++) {
        enclosing[k] = enclosing[i];
        code[k] = 0;
      }
      i = j + 1;
      continue;
    }
    if (ch === '{') stack.push(i);
    else if (ch === '}') {
      const open = stack.pop();
      if (open !== undefined) close.set(open, i);
    }
    i++;
  }
  return { close, enclosing, code };
}

/** Top-level property value text (`key: <value>`) inside the object spanning [open, end]. */
function topLevelProp(src, scan, open, end, key) {
  const re = new RegExp(`\\b${key}\\s*:`, 'g');
  re.lastIndex = open + 1;
  let m;
  while ((m = re.exec(src)) !== null && m.index < end) {
    if (!scan.code[m.index] || scan.enclosing[m.index] !== open) continue;
    let j = m.index + m[0].length;
    while (j < end) {
      if ((src[j] === ',' || src[j] === '}') && scan.code[j] && scan.enclosing[j] === open) break;
      j++;
    }
    return src.slice(m.index + m[0].length, j);
  }
  return undefined;
}

const roots = process.argv.slice(2);
if (roots.length === 0) roots.push('.');

let violations = 0;

for (const root of roots) {
  for (const file of walk(resolve(root))) {
    const src = readFileSync(file, 'utf8');
    const scan = scanBraces(src);
    const nameRegex = /name:\s*['"]([a-zA-Z0-9_]+)['"]/g;
    let match;
    while ((match = nameRegex.exec(src)) !== null) {
      const toolName = match[1];
      const lower = toolName.toLowerCase();

      if (SKIP_PATTERNS.some((p) => p.test(lower))) continue;
      if (!DESTRUCTIVE_VERBS.some((v) => lower.includes(v))) continue;

      // Only the matched tool's own top-level description / annotations count.
      const open = scan.enclosing[match.index];
      const end = open >= 0 ? scan.close.get(open) ?? src.length : src.length;
      const description = open >= 0 ? topLevelProp(src, scan, open, end, 'description') ?? '' : '';
      const annotations = open >= 0 ? topLevelProp(src, scan, open, end, 'annotations') ?? '' : '';
      const hasWarningPrefix = /^\s*['"`]\s*⚠\s*(DESTRUCTIVE|HIGH-IMPACT)/.test(description);
      const hasDestructiveHint =
        /destructiveHint\s*:\s*true/.test(annotations) || /^\s*(ADMIN|WRITE_DESTRUCTIVE)\b/.test(annotations);

      if (!hasWarningPrefix || !hasDestructiveHint) {
        violations++;
        const lineNum = src.slice(0, match.index).split('\n').length;
        const missing = [
          !hasWarningPrefix && 'description prefix (⚠ DESTRUCTIVE/HIGH-IMPACT)',
          !hasDestructiveHint && 'annotations.destructiveHint: true',
        ]
          .filter(Boolean)
          .join(' + ');
        console.error(`${file}:${lineNum}  ${toolName}  missing: ${missing}`);
      }
    }
  }
}

if (violations > 0) {
  console.error(`\n${violations} destructive tool(s) missing warnings.`);
  process.exit(1);
}
console.log('All destructive tools carry the required warnings.');
