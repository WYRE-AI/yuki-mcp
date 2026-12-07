import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_TIERS, parseToolTiers } from '../config.js';
import { ALL_TOOL_DEFS, buildToolset } from '../tools/index.js';
import {
  CREDS,
  defaultAuthRoutes,
  mockYuki,
  routeSoap,
  soapOk,
  textOf,
  useEnvCreds,
} from './helpers.js';
import { runWithCredentials } from '../client.js';

const count = (tier: string) => ALL_TOOL_DEFS.filter((d) => d.tier === tier).length;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('tool tiers', () => {
  it('pins the tier counts from the declared map (33 read / 3 write / 4 admin)', () => {
    expect({ read: count('read'), write: count('write'), admin: count('admin') }).toEqual({
      read: 33,
      write: 3,
      admin: 4,
    });
    expect(ALL_TOOL_DEFS).toHaveLength(40);
  });

  it('defaults to read+write and never enables admin implicitly', () => {
    expect([...parseToolTiers(undefined)].sort()).toEqual([...DEFAULT_TIERS].sort());
    const names = buildToolset(parseToolTiers(undefined)).tools.map((t) => t.name);
    expect(names).toHaveLength(36);
    expect(names).not.toContain('yuki_create_sales_invoice');
    expect(names).not.toContain('yuki_post_journal_entry');
    expect(names).not.toContain('yuki_import_petty_cash');
    expect(names).not.toContain('yuki_update_domain_functions');
  });

  it('read-only deployments expose only read tools', () => {
    const ts = buildToolset(parseToolTiers('read'));
    expect(ts.tools).toHaveLength(33);
    expect(ts.tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
  });

  it('admin appears only when named', () => {
    expect(buildToolset(parseToolTiers('read,write,admin')).tools).toHaveLength(40);
  });

  it('rejects unknown tier names', () => {
    expect(() => parseToolTiers('read,admn')).toThrow(/Invalid YUKI_TOOL_TIERS/);
  });

  it('a disabled tool is indistinguishable from an unknown one', async () => {
    const ts = buildToolset(parseToolTiers(undefined));
    const res = await ts.dispatch('yuki_create_sales_invoice', { invoice_xml: '<x/>', confirm: true });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toBe('Error: Unknown tool: yuki_create_sales_invoice');
  });

  it('every tool is yuki_-prefixed, unique, and annotated consistently with its tier', () => {
    const names = ALL_TOOL_DEFS.map((d) => d.tool.name);
    expect(new Set(names).size).toBe(names.length);
    for (const d of ALL_TOOL_DEFS) {
      expect(d.tool.name).toMatch(/^yuki_[a-z0-9_]+$/);
      if (d.tier === 'read') expect(d.tool.annotations?.readOnlyHint).toBe(true);
      else expect(d.tool.annotations?.readOnlyHint).toBe(false);
      if (d.tier === 'admin') {
        expect(d.tool.annotations?.destructiveHint).toBe(true);
        expect(d.tool.description).toMatch(/^⚠ (DESTRUCTIVE|HIGH-IMPACT)/);
        expect(d.tool.inputSchema.required).toContain('confirm');
      }
    }
  });

  it('admin tools refuse to run without confirm:true and never reach Yuki', async () => {
    useEnvCreds();
    const yuki = mockYuki(defaultAuthRoutes());
    const ts = buildToolset(parseToolTiers('read,write,admin'));
    const res = await runWithCredentials(CREDS, () =>
      ts.dispatch('yuki_post_journal_entry', { journal_xml: '<Journal/>' })
    );
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/"confirm": true/);
    expect(yuki.calls).toHaveLength(0);
  });

  it('redacts secrets from tool output', async () => {
    useEnvCreds();
    mockYuki(
      defaultAuthRoutes([
        routeSoap('Accounting', 'Administrations', () =>
          soapOk('Administrations', `<leak>${CREDS.accessKey}</leak>`)
        ),
      ])
    );
    const ts = buildToolset(parseToolTiers('read'));
    const res = await runWithCredentials(CREDS, () => ts.dispatch('yuki_list_administrations', {}));
    expect(res.isError).toBeFalsy();
    expect(textOf(res)).not.toContain(CREDS.accessKey);
    expect(textOf(res)).toMatch(/REDACTED/);
  });
});
