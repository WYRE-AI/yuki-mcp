import { yukiAdminSoap, yukiSoap } from '../client.js';
import { pinnedAdministrationId } from '../scope.js';
import { optionalNumber, optionalString, requireConfirm, requiredString } from '../validate.js';
import { RawXml, sanitizeCallerXml } from '../xml.js';
import { ADMIN, CONFIRM_PROP } from './shared.js';
import type { ToolDef } from './types.js';

export const ADMIN_TOOLS: ToolDef[] = [
  {
    tier: 'admin',
    tool: {
      name: 'yuki_create_sales_invoice',
      description:
        '⚠ HIGH-IMPACT: Create sales invoices in an administration from an XML payload; posts to the books. Administration is pinned to the credential. Requires confirm:true and YUKI_TOOL_TIERS including admin.',
      annotations: ADMIN,
      inputSchema: {
        type: 'object',
        properties: {
          invoice_xml: {
            type: 'string',
            maxLength: 500_000,
            description:
              'SalesInvoices XML document (single <SalesInvoices> root). Parsed, validated, and re-serialized before send.',
          },
          administration_id: {
            type: 'string',
            maxLength: 64,
            description: 'Must match the credential administration ID when set; overrides are refused.',
          },
          ...CONFIRM_PROP,
        },
        required: ['invoice_xml', 'confirm'],
        additionalProperties: false,
      },
    },
    handler: async (args, creds) => {
      requireConfirm(args);
      const administrationId = pinnedAdministrationId(creds, args);
      const safeXml = sanitizeCallerXml(requiredString(args, 'invoice_xml', { max: 500_000 }), 'SalesInvoices');
      return yukiAdminSoap(creds, {
        service: 'Sales',
        operation: 'ProcessSalesInvoices',
        administrationParam: 'administrationId',
        params: {
          sessionId: '',
          administrationId,
          xmlDoc: new RawXml(safeXml),
        },
      });
    },
  },
  {
    tier: 'admin',
    tool: {
      name: 'yuki_post_journal_entry',
      description:
        '⚠ HIGH-IMPACT: Create a general journal entry (memoriaal) that posts to the ledger. Administration is pinned to the credential. Requires confirm:true and YUKI_TOOL_TIERS including admin.',
      annotations: ADMIN,
      inputSchema: {
        type: 'object',
        properties: {
          journal_xml: {
            type: 'string',
            maxLength: 500_000,
            description:
              'Journal XML document (single <Journal> root with JournalEntry lines). Parsed, validated, and re-serialized before send.',
          },
          administration_id: {
            type: 'string',
            maxLength: 64,
            description: 'Must match the credential administration ID when set; overrides are refused.',
          },
          ...CONFIRM_PROP,
        },
        required: ['journal_xml', 'confirm'],
        additionalProperties: false,
      },
    },
    handler: async (args, creds) => {
      requireConfirm(args);
      const administrationID = pinnedAdministrationId(creds, args);
      const safeXml = sanitizeCallerXml(requiredString(args, 'journal_xml', { max: 500_000 }), 'Journal');
      return yukiAdminSoap(creds, {
        service: 'Accounting',
        operation: 'ProcessJournal',
        params: {
          administrationID,
          xmlDoc: new RawXml(safeXml),
        },
      });
    },
  },
  {
    tier: 'admin',
    tool: {
      name: 'yuki_import_petty_cash',
      description:
        '⚠ HIGH-IMPACT: Import petty cash statement lines or a full cash statement, posting to the cash ledger. Administration is pinned to the credential. Requires confirm:true and YUKI_TOOL_TIERS including admin.',
      annotations: ADMIN,
      inputSchema: {
        type: 'object',
        properties: {
          mode: {
            type: 'string',
            enum: ['statement', 'line', 'project_line'],
            description: 'statement (default ImportStatement), line, or project_line.',
          },
          statement_text: {
            type: 'string',
            maxLength: 200_000,
            description: 'Full statement CSV/text for mode=statement.',
          },
          account_gl_code: { type: 'string', maxLength: 32 },
          transaction_code: { type: 'string', maxLength: 32 },
          offset_account: { type: 'string', maxLength: 32 },
          offset_name: { type: 'string', maxLength: 200 },
          transaction_date: {
            type: 'string',
            maxLength: 40,
            description: 'Line transaction date (Yuki often expects DD/MM/YYYY).',
          },
          transaction_description: { type: 'string', maxLength: 500 },
          amount: { type: 'number' },
          project_code: { type: 'string', maxLength: 64 },
          project_name: { type: 'string', maxLength: 200 },
          administration_id: {
            type: 'string',
            maxLength: 64,
            description: 'Must match the credential administration ID when set; overrides are refused.',
          },
          ...CONFIRM_PROP,
        },
        required: ['confirm'],
        additionalProperties: false,
      },
    },
    handler: async (args, creds) => {
      requireConfirm(args);
      const administrationID = pinnedAdministrationId(creds, args);
      const mode = optionalString(args, 'mode', { max: 20 }) ?? 'statement';
      if (mode === 'line') {
        return yukiSoap(creds, {
          service: 'Pettycash',
          operation: 'ImportSingleStatementLine',
          params: {
            sessionId: '',
            accountGlCode: requiredString(args, 'account_gl_code', { max: 32 }),
            transactionCode: requiredString(args, 'transaction_code', { max: 32 }),
            offsetAccount: requiredString(args, 'offset_account', { max: 32 }),
            offsetName: optionalString(args, 'offset_name', { max: 200 }) ?? '',
            transactionDate: requiredString(args, 'transaction_date', { max: 40 }),
            transactionDescription: optionalString(args, 'transaction_description', { max: 500 }) ?? '',
            amount: optionalNumber(args, 'amount') ?? 0,
          },
        });
      }
      if (mode === 'project_line') {
        return yukiSoap(creds, {
          service: 'Pettycash',
          operation: 'ImportSingleStatementProjectLine',
          params: {
            sessionId: '',
            accountGlCode: requiredString(args, 'account_gl_code', { max: 32 }),
            transactionCode: requiredString(args, 'transaction_code', { max: 32 }),
            offsetAccount: requiredString(args, 'offset_account', { max: 32 }),
            offsetName: optionalString(args, 'offset_name', { max: 200 }) ?? '',
            transactionDate: requiredString(args, 'transaction_date', { max: 40 }),
            transactionDescription: optionalString(args, 'transaction_description', { max: 500 }) ?? '',
            amount: optionalNumber(args, 'amount') ?? 0,
            projectCode: optionalString(args, 'project_code', { max: 64 }) ?? '',
            projectName: optionalString(args, 'project_name', { max: 200 }) ?? '',
          },
        });
      }
      return yukiAdminSoap(creds, {
        service: 'Pettycash',
        operation: 'ImportStatement',
        params: {
          administrationID,
          statementText: requiredString(args, 'statement_text', { max: 200_000 }),
        },
      });
    },
  },
];
