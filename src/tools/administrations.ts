import { yukiAdminSoap, yukiSoap } from '../client.js';
import { READ_ONLY } from './shared.js';
import type { ToolDef } from './types.js';

export const ADMINISTRATION_TOOLS: ToolDef[] = [
  {
    tier: 'read',
    tool: {
      name: 'yuki_list_administrations',
      description: 'List administrations accessible with the session (name + ID).',
      annotations: READ_ONLY,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    handler: async (_args, creds) =>
      yukiSoap(creds, { service: 'Accounting', operation: 'Administrations', params: {} }),
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_list_domains',
      description: 'List Yuki domains accessible to the access key (portal/domain level keys).',
      annotations: READ_ONLY,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    handler: async (_args, creds) => yukiSoap(creds, { service: 'Accounting', operation: 'Domains', params: {} }),
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_get_administration_info',
      description: 'Get company details for an administration: address, VAT/CoC numbers, contact email, bank account.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          administration_id: {
            type: 'string',
            maxLength: 64,
            description: 'Optional administration GUID; defaults to the credential administration ID.',
          },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, creds) => {
      const administrationId =
        typeof args.administration_id === 'string' && args.administration_id.trim()
          ? args.administration_id.trim()
          : creds.administrationId;
      return yukiAdminSoap(creds, {
        service: 'Integration',
        operation: 'GetAdministrationData',
        administrationParam: 'administrationId',
        params: { sessionId: '', administrationId },
      });
    },
  },
];
