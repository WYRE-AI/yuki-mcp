import { yukiAdminSoap } from '../client.js';
import { optionalDate, optionalInt, optionalString } from '../validate.js';
import { DATE_PROP, READ_ONLY } from './shared.js';
import type { ToolDef } from './types.js';

export const VAT_TOOLS: ToolDef[] = [
  {
    tier: 'read',
    tool: {
      name: 'yuki_list_vat_codes',
      description: 'List active VAT codes and rates (country specific; NL and BE differ).',
      annotations: READ_ONLY,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    handler: async (_args, creds) =>
      yukiAdminSoap(creds, { service: 'Vat', operation: 'ActiveVATCodesList', params: {} }),
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_list_vat_returns',
      description: 'List VAT returns and status for a year.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          year: { type: 'integer', minimum: 1990, maximum: 2100 },
          modified_after: DATE_PROP('Optional modifiedAfter filter.'),
        },
        required: ['year'],
        additionalProperties: false,
      },
    },
    handler: async (args, creds) =>
      yukiAdminSoap(creds, {
        service: 'Vat',
        operation: 'VATReturnList',
        params: {
          year: optionalInt(args, 'year', { min: 1990, max: 2100 })!,
          modifiedAfter: optionalDate(args, 'modified_after') ?? '',
        },
      }),
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_get_fiscal_table',
      description:
        'Get fiscal totals (gross amount, costs, social contributions, revenue) for a year. Note: FiscalTable.asmx is published on api.yukiworks.be; NL host returns 404 for this service.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          year: { type: 'integer', minimum: 1990, maximum: 2100 },
          company_id: {
            type: 'string',
            maxLength: 64,
            description: 'Optional company/administration GUID; defaults to credential administration ID.',
          },
        },
        required: ['year'],
        additionalProperties: false,
      },
    },
    handler: async (args, creds) =>
      yukiAdminSoap(creds, {
        service: 'FiscalTable',
        operation: 'GetFiscalTable',
        administrationParam: 'companyId',
        params: {
          sessionId: '',
          companyId: optionalString(args, 'company_id', { max: 64 }) ?? creds.administrationId,
          year: optionalInt(args, 'year', { min: 1990, max: 2100 })!,
        },
      }),
  },
];
