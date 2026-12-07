import { yukiAdminSoap, yukiSoap } from '../client.js';
import { optionalBool, optionalInt, optionalString, requiredDate, requiredString } from '../validate.js';
import { DATE_PROP, READ_ONLY } from './shared.js';
import type { ToolDef } from './types.js';

export const LEDGER_TOOLS: ToolDef[] = [
  {
    tier: 'read',
    tool: {
      name: 'yuki_list_outstanding_debtor_items',
      description: 'List open sales invoices (debtor items), optionally by date or with payment reference.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          mode: {
            type: 'string',
            enum: ['all', 'by_date', 'with_payment_reference'],
            description: 'all (default), by_date, or with_payment_reference.',
          },
          include_bank_transactions: { type: 'boolean' },
          sort_order: { type: 'string', maxLength: 64 },
          start_date: DATE_PROP('Required for by_date / with_payment_reference.'),
          end_date: DATE_PROP('Required for by_date / with_payment_reference.'),
        },
        additionalProperties: false,
      },
    },
    handler: async (args, creds) => {
      const mode = optionalString(args, 'mode', { max: 40 }) ?? 'all';
      const base = {
        includeBankTransactions: optionalBool(args, 'include_bank_transactions') ?? false,
        sortOrder: optionalString(args, 'sort_order', { max: 64 }) ?? '',
      };
      if (mode === 'by_date') {
        return yukiAdminSoap(creds, {
          service: 'Accounting',
          operation: 'OutstandingDebtorItemsByDate',
          params: { ...base, startDate: requiredDate(args, 'start_date'), endDate: requiredDate(args, 'end_date') },
        });
      }
      if (mode === 'with_payment_reference') {
        return yukiAdminSoap(creds, {
          service: 'Accounting',
          operation: 'OutstandingDebtorWithPaymentReference',
          params: { ...base, startDate: requiredDate(args, 'start_date'), endDate: requiredDate(args, 'end_date') },
        });
      }
      return yukiAdminSoap(creds, { service: 'Accounting', operation: 'OutstandingDebtorItems', params: base });
    },
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_list_outstanding_creditor_items',
      description: 'List open purchase invoices (creditor items), optionally by date or with payment reference.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          mode: {
            type: 'string',
            enum: ['all', 'by_date', 'with_payment_reference'],
            description: 'all (default), by_date, or with_payment_reference.',
          },
          include_bank_transactions: { type: 'boolean' },
          sort_order: { type: 'string', maxLength: 64 },
          start_date: DATE_PROP('Required for by_date / with_payment_reference.'),
          end_date: DATE_PROP('Required for by_date / with_payment_reference.'),
        },
        additionalProperties: false,
      },
    },
    handler: async (args, creds) => {
      const mode = optionalString(args, 'mode', { max: 40 }) ?? 'all';
      const base = {
        includeBankTransactions: optionalBool(args, 'include_bank_transactions') ?? false,
        sortOrder: optionalString(args, 'sort_order', { max: 64 }) ?? '',
      };
      if (mode === 'by_date') {
        return yukiAdminSoap(creds, {
          service: 'Accounting',
          operation: 'OutstandingCreditorItemsByDate',
          params: { ...base, startDate: requiredDate(args, 'start_date'), endDate: requiredDate(args, 'end_date') },
        });
      }
      if (mode === 'with_payment_reference') {
        return yukiAdminSoap(creds, {
          service: 'Accounting',
          operation: 'OutstandingCreditorWithPaymentReference',
          params: { ...base, startDate: requiredDate(args, 'start_date'), endDate: requiredDate(args, 'end_date') },
        });
      }
      return yukiAdminSoap(creds, { service: 'Accounting', operation: 'OutstandingCreditorItems', params: base });
    },
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_check_outstanding_item',
      description: 'Return the open amount for an invoice by invoice number or GUID.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          reference: { type: 'string', maxLength: 200, description: 'Invoice number or GUID.' },
          use_administration: {
            type: 'boolean',
            description: 'When true, call CheckOutstandingItemAdmin with the credential administration ID.',
          },
        },
        required: ['reference'],
        additionalProperties: false,
      },
    },
    handler: async (args, creds) => {
      const reference = requiredString(args, 'reference', { max: 200 });
      if (optionalBool(args, 'use_administration')) {
        return yukiAdminSoap(creds, {
          service: 'Accounting',
          operation: 'CheckOutstandingItemAdmin',
          params: { Reference: reference },
        });
      }
      return yukiSoap(creds, {
        service: 'Accounting',
        operation: 'CheckOutstandingItem',
        params: { Reference: reference },
      });
    },
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_get_gl_account_balances',
      description: 'Get balances of all GL accounts on a date, commercial, fiscal or year-end variants.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          transaction_date: DATE_PROP('Balance date.'),
          mode: {
            type: 'string',
            enum: ['commercial', 'fiscal', 'year_end'],
            description: 'commercial (default), fiscal, or year_end.',
          },
        },
        required: ['transaction_date'],
        additionalProperties: false,
      },
    },
    handler: async (args, creds) => {
      const mode = optionalString(args, 'mode', { max: 20 }) ?? 'commercial';
      const op =
        mode === 'fiscal' ? 'GLAccountBalanceFiscal' : mode === 'year_end' ? 'GLAccountBalanceYearEnd' : 'GLAccountBalance';
      return yukiAdminSoap(creds, {
        service: 'Accounting',
        operation: op,
        params: { transactionDate: requiredDate(args, 'transaction_date') },
      });
    },
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_get_gl_account_transactions',
      description: 'Get transactions of a GL account in a date range, optionally with contact and fiscal mode.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          gl_account_code: { type: 'string', maxLength: 32 },
          start_date: DATE_PROP('Range start.'),
          end_date: DATE_PROP('Range end.'),
          mode: {
            type: 'string',
            enum: ['standard', 'and_contact', 'fiscal'],
            description: 'standard (default), and_contact, or fiscal.',
          },
        },
        required: ['gl_account_code', 'start_date', 'end_date'],
        additionalProperties: false,
      },
    },
    handler: async (args, creds) => {
      const mode = optionalString(args, 'mode', { max: 20 }) ?? 'standard';
      const op =
        mode === 'and_contact'
          ? 'GLAccountTransactionsAndContact'
          : mode === 'fiscal'
            ? 'GLAccountTransactionsFiscal'
            : 'GLAccountTransactions';
      return yukiAdminSoap(creds, {
        service: 'Accounting',
        operation: op,
        params: {
          GLAccountCode: requiredString(args, 'gl_account_code', { max: 32 }),
          StartDate: requiredDate(args, 'start_date'),
          EndDate: requiredDate(args, 'end_date'),
        },
      });
    },
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_get_net_revenue',
      description: 'Get net revenue for a period (commercial or fiscal).',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          start_date: DATE_PROP('Period start.'),
          end_date: DATE_PROP('Period end.'),
          fiscal: { type: 'boolean', description: 'When true, call NetRevenueFiscal.' },
        },
        required: ['start_date', 'end_date'],
        additionalProperties: false,
      },
    },
    handler: async (args, creds) =>
      yukiAdminSoap(creds, {
        service: 'Accounting',
        operation: optionalBool(args, 'fiscal') ? 'NetRevenueFiscal' : 'NetRevenue',
        params: {
          StartDate: requiredDate(args, 'start_date'),
          EndDate: requiredDate(args, 'end_date'),
        },
      }),
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_get_gl_account_scheme',
      description: 'Get the chart of accounts (GL account scheme) of an administration.',
      annotations: READ_ONLY,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    handler: async (_args, creds) =>
      yukiAdminSoap(creds, { service: 'AccountingInfo', operation: 'GetGLAccountScheme', params: {} }),
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_get_rgs_scheme',
      description: 'Get the RGS (Dutch reference chart) scheme of an administration (NL only).',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          rgs_version: { type: 'string', maxLength: 32, description: 'RGS version (e.g. 3.0).' },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, creds) =>
      yukiAdminSoap(creds, {
        service: 'AccountingInfo',
        operation: 'GetRGSScheme',
        params: { rgsVersion: optionalString(args, 'rgs_version', { max: 32 }) ?? '' },
      }),
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_get_start_balance',
      description: 'Get opening balance by GL account for a year.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          bookyear: { type: 'integer', minimum: 1990, maximum: 2100 },
          financial_mode: { type: 'integer', minimum: 0, maximum: 10, description: 'Yuki financialMode (e.g. 1).' },
        },
        required: ['bookyear'],
        additionalProperties: false,
      },
    },
    handler: async (args, creds) =>
      // WSDL: GetStartBalanceByGlAccount (Gl not GL)
      yukiAdminSoap(creds, {
        service: 'AccountingInfo',
        operation: 'GetStartBalanceByGlAccount',
        params: {
          bookyear: optionalInt(args, 'bookyear', { min: 1990, max: 2100 })!,
          financialMode: optionalInt(args, 'financial_mode', { min: 0, max: 10 }) ?? 1,
        },
      }),
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_get_period_date_table',
      description: 'Get fiscal period start/end dates.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          year_id: { type: 'integer', minimum: 1990, maximum: 2100, description: 'Fiscal year.' },
        },
        required: ['year_id'],
        additionalProperties: false,
      },
    },
    handler: async (args, creds) =>
      yukiAdminSoap(creds, {
        service: 'AccountingInfo',
        operation: 'GetPeriodDateTable',
        params: { yearID: optionalInt(args, 'year_id', { min: 1990, max: 2100 })! },
      }),
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_get_transactions',
      description: 'Get transaction details for a GL account and date range with optional data groups (document, matching).',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          gl_account_code: { type: 'string', maxLength: 32 },
          start_date: DATE_PROP('Range start.'),
          end_date: DATE_PROP('Range end.'),
          financial_mode: { type: 'integer', minimum: 0, maximum: 10 },
          data_groups: { type: 'string', maxLength: 200, description: 'Comma-separated data groups.' },
          number_of_records: { type: 'integer', minimum: 1, maximum: 500 },
          start_record: { type: 'integer', minimum: 0, maximum: 100_000 },
          search_values: { type: 'string', maxLength: 500 },
        },
        required: ['gl_account_code', 'start_date', 'end_date'],
        additionalProperties: false,
      },
    },
    handler: async (args, creds) =>
      yukiAdminSoap(creds, {
        service: 'AccountingInfo',
        operation: 'GetTransactions',
        params: {
          GLAccountCode: requiredString(args, 'gl_account_code', { max: 32 }),
          StartDate: requiredDate(args, 'start_date'),
          EndDate: requiredDate(args, 'end_date'),
          financialMode: optionalInt(args, 'financial_mode', { min: 0, max: 10 }) ?? 0,
          dataGroups: optionalString(args, 'data_groups', { max: 200 }) ?? '',
          numberOfRecords: optionalInt(args, 'number_of_records', { min: 1, max: 500 }) ?? 100,
          startRecord: optionalInt(args, 'start_record', { min: 0, max: 100_000 }) ?? 0,
          searchValues: optionalString(args, 'search_values', { max: 500 }) ?? '',
        },
      }),
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_get_transaction_details',
      description: 'Get full details of one transaction by ID (ChangeDigest.GetTransactionDetail).',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          transaction_id: { type: 'string', maxLength: 64, description: 'Transaction GUID.' },
        },
        required: ['transaction_id'],
        additionalProperties: false,
      },
    },
    handler: async (args, creds) =>
      // WSDL: ChangeDigest.GetTransactionDetail (singular) takes transactionID.
      // AccountingInfo.GetTransactionDetails is a date-range query — not used here.
      yukiAdminSoap(creds, {
        service: 'ChangeDigest',
        operation: 'GetTransactionDetail',
        params: { transactionID: requiredString(args, 'transaction_id', { max: 64 }) },
      }),
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_get_transaction_document',
      description: 'Get the document attached to a transaction.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          transaction_id: { type: 'string', maxLength: 64 },
        },
        required: ['transaction_id'],
        additionalProperties: false,
      },
    },
    handler: async (args, creds) =>
      yukiAdminSoap(creds, {
        service: 'AccountingInfo',
        operation: 'GetTransactionDocument',
        params: { transactionID: requiredString(args, 'transaction_id', { max: 64 }) },
      }),
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_get_changed_transactions',
      description: 'List transactions updated or deleted since a date (change digest).',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          start_date: DATE_PROP('Range start.'),
          end_date: DATE_PROP('Range end.'),
          number_of_records: { type: 'integer', minimum: 1, maximum: 500 },
          start_record: { type: 'integer', minimum: 0, maximum: 100_000 },
        },
        required: ['start_date', 'end_date'],
        additionalProperties: false,
      },
    },
    handler: async (args, creds) =>
      yukiAdminSoap(creds, {
        service: 'ChangeDigest',
        operation: 'GetUpdatedAndDeletedTransactions',
        params: {
          startDate: requiredDate(args, 'start_date'),
          endDate: requiredDate(args, 'end_date'),
          numberOfRecords: optionalInt(args, 'number_of_records', { min: 1, max: 500 }) ?? 100,
          startRecord: optionalInt(args, 'start_record', { min: 0, max: 100_000 }) ?? 0,
        },
      }),
  },
];
