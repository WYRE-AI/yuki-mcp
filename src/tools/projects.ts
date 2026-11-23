import { yukiAdminSoap } from '../client.js';
import { pinnedCompanyId } from '../scope.js';
import { optionalDate, optionalInt, optionalNumber, optionalString, requiredDate, requiredString } from '../validate.js';
import { buildXmlFragment, RawXml } from '../xml.js';
import { DATE_PROP, READ_ONLY, WRITE } from './shared.js';
import type { ToolDef } from './types.js';

export const PROJECT_TOOLS: ToolDef[] = [
  {
    tier: 'read',
    tool: {
      name: 'yuki_list_projects',
      description: 'List projects and project IDs, and project balances.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          mode: {
            type: 'string',
            enum: ['list', 'with_id', 'balance'],
            description: 'list (default GetProjects), with_id (GetProjectsAndID), or balance.',
          },
          search_option: { type: 'string', maxLength: 64 },
          search_value: { type: 'string', maxLength: 500 },
          gl_account_code: { type: 'string', maxLength: 32 },
          project_code: { type: 'string', maxLength: 64 },
          start_date: DATE_PROP('For balance mode.'),
          end_date: DATE_PROP('For balance mode.'),
        },
        additionalProperties: false,
      },
    },
    handler: async (args, creds) => {
      const mode = optionalString(args, 'mode', { max: 20 }) ?? 'list';
      if (mode === 'balance') {
        return yukiAdminSoap(creds, {
          service: 'AccountingInfo',
          operation: 'GetProjectBalance',
          params: {
            GLAccountCode: requiredString(args, 'gl_account_code', { max: 32 }),
            projectCode: requiredString(args, 'project_code', { max: 64 }),
            StartDate: requiredDate(args, 'start_date'),
            EndDate: requiredDate(args, 'end_date'),
          },
        });
      }
      // WSDL: GetProjectsAndID (capital ID)
      const op = mode === 'with_id' ? 'GetProjectsAndID' : 'GetProjects';
      return yukiAdminSoap(creds, {
        service: 'AccountingInfo',
        operation: op,
        params: {
          searchOption: optionalString(args, 'search_option', { max: 64 }) ?? '',
          searchValue: optionalString(args, 'search_value', { max: 500 }) ?? '',
        },
      });
    },
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_list_custom_payment_methods',
      description: 'List custom payment methods.',
      annotations: READ_ONLY,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    handler: async (_args, creds) =>
      yukiAdminSoap(creds, { service: 'AccountingInfo', operation: 'GetCustomPaymentMethods', params: {} }),
  },
  {
    tier: 'write',
    tool: {
      name: 'yuki_create_project',
      description: 'Create or update a project (Medium bundle or higher).',
      annotations: WRITE,
      inputSchema: {
        type: 'object',
        properties: {
          description: { type: 'string', maxLength: 500 },
          code: { type: 'string', maxLength: 64 },
          company: {
            type: 'string',
            maxLength: 64,
            description: 'Must match the credential administration ID when set; overrides are refused.',
          },
          manager: { type: 'string', maxLength: 320 },
          contact: { type: 'string', maxLength: 64 },
          notes: { type: 'string', maxLength: 2000 },
          security_level: { type: 'integer', minimum: 0, maximum: 10 },
          allow_ocr_matching: { type: 'integer', minimum: 0, maximum: 1 },
          start_date: DATE_PROP('Project start.'),
          end_date: DATE_PROP('Project end.'),
          budget_revenue: { type: 'number' },
          budget_costs: { type: 'number' },
        },
        required: ['description', 'code'],
        additionalProperties: false,
      },
    },
    handler: async (args, creds) => {
      const fields: Record<string, string | number | boolean | undefined | null> = {
        Description: requiredString(args, 'description', { max: 500 }),
        Code: requiredString(args, 'code', { max: 64 }),
        Company: pinnedCompanyId(creds, args, 'company'),
        Manager: optionalString(args, 'manager', { max: 320 }),
        Contact: optionalString(args, 'contact', { max: 64 }),
        Notes: optionalString(args, 'notes', { max: 2000 }),
        SecurityLevel: optionalInt(args, 'security_level', { min: 0, max: 10 }),
        AllowOCRMatching: optionalInt(args, 'allow_ocr_matching', { min: 0, max: 1 }),
        StartDate: optionalDate(args, 'start_date'),
        EndDate: optionalDate(args, 'end_date'),
        BudgetRevenue: optionalNumber(args, 'budget_revenue'),
        BudgetCosts: optionalNumber(args, 'budget_costs'),
      };
      return yukiAdminSoap(creds, {
        service: 'Projects',
        operation: 'UpdateProject',
        params: { project: new RawXml(buildXmlFragment('project', fields)) },
      });
    },
  },
];
