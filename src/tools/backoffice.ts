import { yukiAdminSoap, yukiSoap } from '../client.js';
import { pinnedDomainId } from '../scope.js';
import { optionalString, requireConfirm, requiredString } from '../validate.js';
import { ADMIN, CONFIRM_PROP, READ_ONLY } from './shared.js';
import type { ToolDef } from './types.js';

export const BACKOFFICE_TOOLS: ToolDef[] = [
  {
    tier: 'read',
    tool: {
      name: 'yuki_get_backoffice_workflow',
      description: 'List documents waiting for accountant processing.',
      annotations: READ_ONLY,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    handler: async (_args, creds) =>
      yukiAdminSoap(creds, { service: 'Backoffice', operation: 'GetWorkflow', params: {} }),
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_get_outstanding_questions',
      description: 'List open questions from the accountant to the entrepreneur.',
      annotations: READ_ONLY,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    handler: async (_args, creds) =>
      yukiAdminSoap(creds, { service: 'Backoffice', operation: 'GetOutstandingQuestions', params: {} }),
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_get_domain_functions',
      description: 'Get backoffice roles/functions of a domain.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          domain: {
            type: 'string',
            maxLength: 64,
            description: 'Domain GUID; defaults to credential domain ID or administration ID.',
          },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, creds) =>
      yukiSoap(creds, {
        service: 'Domains',
        operation: 'GetDomainFunctions',
        params: {
          domain: optionalString(args, 'domain', { max: 64 }) ?? creds.domainId ?? creds.administrationId,
        },
      }),
  },
  {
    tier: 'admin',
    tool: {
      name: 'yuki_update_domain_functions',
      description:
        '⚠ HIGH-IMPACT: Change backoffice roles/functions (user permissions) of a domain. Domain is pinned to the credential. Requires confirm:true and YUKI_TOOL_TIERS including admin.',
      annotations: ADMIN,
      inputSchema: {
        type: 'object',
        properties: {
          domain: {
            type: 'string',
            maxLength: 64,
            description: 'Must match the credential domain ID when set; overrides are refused.',
          },
          domain_function: {
            type: 'string',
            maxLength: 64,
            description: 'e.g. BOAccountManager.',
          },
          login: { type: 'string', maxLength: 320, description: 'User login email.' },
          ...CONFIRM_PROP,
        },
        required: ['domain_function', 'login', 'confirm'],
        additionalProperties: false,
      },
    },
    handler: async (args, creds) => {
      requireConfirm(args);
      return yukiSoap(creds, {
        service: 'Domains',
        operation: 'UpdateDomainFunctions',
        params: {
          domain: pinnedDomainId(creds, args, 'domain'),
          domainFunction: requiredString(args, 'domain_function', { max: 64 }),
          login: requiredString(args, 'login', { max: 320 }),
        },
      });
    },
  },
];
