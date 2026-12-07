import { ensureDomain, yukiSoap } from '../client.js';
import { pinnedAdministrationId } from '../scope.js';
import { MAX_UPLOAD_BASE64_CHARS, MAX_UPLOAD_BYTES, validateUpload } from '../upload.js';
import { optionalDate, optionalInt, optionalNumber, optionalString, requiredInt, requiredString } from '../validate.js';
import { DATE_PROP, MAX_RECORDS, READ_ONLY, WRITE } from './shared.js';
import type { ToolDef } from './types.js';

export const ARCHIVE_TOOLS: ToolDef[] = [
  {
    tier: 'read',
    tool: {
      name: 'yuki_search_documents',
      description: 'Search archive documents by text, folder, type, date or amount.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          mode: {
            type: 'string',
            enum: ['search', 'list', 'find', 'by_type'],
            description: 'search (default), list (Documents), find (by document_id), or by_type.',
          },
          search_option: { type: 'string', maxLength: 64 },
          search_text: { type: 'string', maxLength: 500 },
          folder_id: { type: 'string', maxLength: 64 },
          tab_id: { type: 'string', maxLength: 64 },
          document_id: { type: 'string', maxLength: 64 },
          document_type: { type: 'string', maxLength: 64 },
          sort_order: { type: 'string', maxLength: 64 },
          start_date: DATE_PROP('Range start.'),
          end_date: DATE_PROP('Range end.'),
          number_of_records: { type: 'integer', minimum: 1, maximum: MAX_RECORDS },
          start_record: { type: 'integer', minimum: 0, maximum: 100_000 },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, creds) => {
      await ensureDomain(creds, 'Archive');
      const mode = optionalString(args, 'mode', { max: 20 }) ?? 'search';
      const page = {
        sortOrder: optionalString(args, 'sort_order', { max: 64 }) ?? '',
        startDate: optionalDate(args, 'start_date') ?? '',
        endDate: optionalDate(args, 'end_date') ?? '',
        numberOfRecords: optionalInt(args, 'number_of_records', { min: 1, max: MAX_RECORDS }) ?? 50,
        startRecord: optionalInt(args, 'start_record', { min: 0, max: 100_000 }) ?? 0,
      };
      if (mode === 'find') {
        return yukiSoap(creds, {
          service: 'Archive',
          operation: 'FindDocument',
          params: { documentID: requiredString(args, 'document_id', { max: 64 }) },
        });
      }
      if (mode === 'list') {
        return yukiSoap(creds, { service: 'Archive', operation: 'Documents', params: page });
      }
      if (mode === 'by_type') {
        return yukiSoap(creds, {
          service: 'Archive',
          operation: 'DocumentsByType',
          params: { documentType: requiredString(args, 'document_type', { max: 64 }), ...page },
        });
      }
      return yukiSoap(creds, {
        service: 'Archive',
        operation: 'SearchDocuments',
        params: {
          searchOption: optionalString(args, 'search_option', { max: 64 }) ?? '',
          searchText: optionalString(args, 'search_text', { max: 500 }) ?? '',
          folderID: optionalString(args, 'folder_id', { max: 64 }) ?? '-1',
          tabID: optionalString(args, 'tab_id', { max: 64 }) ?? '-1',
          ...page,
          startDate: page.startDate || '0001-01-01',
          endDate: page.endDate || '0001-01-01',
        },
      });
    },
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_list_document_folders',
      description: 'List archive folders, tabs and document counts.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          mode: {
            type: 'string',
            enum: ['folders', 'tabs', 'counts'],
            description: 'folders (default), tabs (needs folder_id), or counts (needs year).',
          },
          folder_id: { type: 'string', maxLength: 64 },
          year: { type: 'integer', minimum: 1990, maximum: 2100 },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, creds) => {
      await ensureDomain(creds, 'Archive');
      const mode = optionalString(args, 'mode', { max: 20 }) ?? 'folders';
      if (mode === 'tabs') {
        return yukiSoap(creds, {
          service: 'Archive',
          operation: 'DocumentFolderTabs',
          params: { folderID: requiredString(args, 'folder_id', { max: 64 }) },
        });
      }
      if (mode === 'counts') {
        // WSDL: DocumentFolderCounts (not DocumentFoldersCount)
        return yukiSoap(creds, {
          service: 'Archive',
          operation: 'DocumentFolderCounts',
          params: { year: optionalInt(args, 'year', { min: 1990, max: 2100 }) ?? new Date().getUTCFullYear() },
        });
      }
      return yukiSoap(creds, { service: 'Archive', operation: 'DocumentFolders', params: {} });
    },
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_list_documents_in_folder',
      description: 'List documents in a folder or tab, optionally only modified since a date.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          mode: {
            type: 'string',
            enum: ['folder', 'tab', 'modified'],
            description: 'folder (default), tab, or modified (modifiedSince).',
          },
          folder_id: { type: 'string', maxLength: 64 },
          tab_id: { type: 'string', maxLength: 64 },
          sort_order: { type: 'string', maxLength: 64 },
          start_date: DATE_PROP('Range start (folder/tab).'),
          end_date: DATE_PROP('Range end (folder/tab).'),
          modified_since: DATE_PROP('For mode=modified.'),
          number_of_records: { type: 'integer', minimum: 1, maximum: MAX_RECORDS },
          start_record: { type: 'integer', minimum: 0, maximum: 100_000 },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, creds) => {
      await ensureDomain(creds, 'Archive');
      const mode = optionalString(args, 'mode', { max: 20 }) ?? 'folder';
      const page = {
        sortOrder: optionalString(args, 'sort_order', { max: 64 }) ?? '',
        numberOfRecords: optionalInt(args, 'number_of_records', { min: 1, max: MAX_RECORDS }) ?? 50,
        startRecord: optionalInt(args, 'start_record', { min: 0, max: 100_000 }) ?? 0,
      };
      if (mode === 'tab') {
        return yukiSoap(creds, {
          service: 'Archive',
          operation: 'DocumentsInTab',
          params: {
            tabID: requiredString(args, 'tab_id', { max: 64 }),
            startDate: optionalDate(args, 'start_date') ?? '',
            endDate: optionalDate(args, 'end_date') ?? '',
            ...page,
          },
        });
      }
      if (mode === 'modified') {
        return yukiSoap(creds, {
          service: 'Archive',
          operation: 'ModifiedDocumentsInFolder',
          params: {
            folderID: requiredString(args, 'folder_id', { max: 64 }),
            modifiedSince: requiredString(args, 'modified_since', { max: 40 }),
            ...page,
          },
        });
      }
      return yukiSoap(creds, {
        service: 'Archive',
        operation: 'DocumentsInFolder',
        params: {
          folderID: requiredString(args, 'folder_id', { max: 64 }),
          startDate: optionalDate(args, 'start_date') ?? '',
          endDate: optionalDate(args, 'end_date') ?? '',
          ...page,
        },
      });
    },
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_get_document',
      description: 'Download a document\'s file or image (binary, size-capped ~10 MB).',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          document_id: { type: 'string', maxLength: 64 },
          mode: {
            type: 'string',
            enum: ['binary', 'image', 'file'],
            description: 'binary (default DocumentBinaryData), image, or file.',
          },
          max_width: { type: 'integer', minimum: 1, maximum: 4000 },
          max_height: { type: 'integer', minimum: 1, maximum: 4000 },
        },
        required: ['document_id'],
        additionalProperties: false,
      },
    },
    handler: async (args, creds) => {
      await ensureDomain(creds, 'Archive');
      const documentID = requiredString(args, 'document_id', { max: 64 });
      const mode = optionalString(args, 'mode', { max: 20 }) ?? 'binary';
      if (mode === 'image') {
        return yukiSoap(creds, {
          service: 'Archive',
          operation: 'DocumentImage',
          params: {
            documentID,
            maxWidth: optionalInt(args, 'max_width', { min: 1, max: 4000 }) ?? 1200,
            maxHeight: optionalInt(args, 'max_height', { min: 1, max: 4000 }) ?? 1200,
          },
        });
      }
      if (mode === 'file') {
        return yukiSoap(creds, { service: 'Archive', operation: 'DocumentFile', params: { documentID } });
      }
      return yukiSoap(creds, { service: 'Archive', operation: 'DocumentBinaryData', params: { documentID } });
    },
    noTruncate: true,
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_get_document_data',
      description: 'Get extracted XML data of a document (invoice fields).',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          document_id: { type: 'string', maxLength: 64 },
          mode: {
            type: 'string',
            enum: ['xml', 'string', 'binary'],
            description: 'xml (default DocumentXMLData), string, or binary.',
          },
        },
        required: ['document_id'],
        additionalProperties: false,
      },
    },
    handler: async (args, creds) => {
      await ensureDomain(creds, 'Archive');
      const documentID = requiredString(args, 'document_id', { max: 64 });
      const mode = optionalString(args, 'mode', { max: 20 }) ?? 'xml';
      const op =
        mode === 'string' ? 'DocumentXMLDataAsString' : mode === 'binary' ? 'DocumentXMLDataAsBinary' : 'DocumentXMLData';
      return yukiSoap(creds, { service: 'Archive', operation: op, params: { documentID } });
    },
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_list_archive_lookups',
      description: 'List currencies, cost categories and payment methods of the archive.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: ['currencies', 'cost_categories', 'payment_methods', 'all'],
            description: 'all (default) returns currencies + cost categories + payment methods.',
          },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, creds) => {
      await ensureDomain(creds, 'Archive');
      const kind = optionalString(args, 'kind', { max: 32 }) ?? 'all';
      // WSDL: PaymentMethods (not PaymentsMethods)
      if (kind === 'currencies') return yukiSoap(creds, { service: 'Archive', operation: 'Currencies', params: {} });
      if (kind === 'cost_categories')
        return yukiSoap(creds, { service: 'Archive', operation: 'CostCategories', params: {} });
      if (kind === 'payment_methods')
        return yukiSoap(creds, { service: 'Archive', operation: 'PaymentMethods', params: {} });
      const [currencies, costCategories, paymentMethods] = await Promise.all([
        yukiSoap(creds, { service: 'Archive', operation: 'Currencies', params: {} }),
        yukiSoap(creds, { service: 'Archive', operation: 'CostCategories', params: {} }),
        yukiSoap(creds, { service: 'Archive', operation: 'PaymentMethods', params: {} }),
      ]);
      return { currencies, costCategories, paymentMethods };
    },
  },
  {
    tier: 'write',
    tool: {
      name: 'yuki_upload_document',
      description:
        `Upload a document (PDF/PNG/JPEG/TIFF/XML/CSV/XLSX/DOCX) with metadata into the archive. ` +
        `Decoded size is capped at ${MAX_UPLOAD_BYTES} bytes (~750 KiB) because the MCP HTTP body cap is 1 MiB. ` +
        `Administration is pinned to the credential.`,
      annotations: WRITE,
      inputSchema: {
        type: 'object',
        properties: {
          file_name: {
            type: 'string',
            maxLength: 255,
            description: 'Filename with an allowlisted extension (pdf, png, jpg/jpeg, tif/tiff, xml, csv, xlsx, docx).',
          },
          data_base64: {
            type: 'string',
            maxLength: MAX_UPLOAD_BASE64_CHARS,
            description: `Strict base64 of the file (max ~${MAX_UPLOAD_BYTES} bytes decoded / ${MAX_UPLOAD_BASE64_CHARS} chars).`,
          },
          folder: { type: 'integer', minimum: 0, maximum: 100, description: 'Archive folder id (required).' },
          currency: { type: 'string', maxLength: 8 },
          amount: { type: 'number' },
          cost_category: { type: 'string', maxLength: 64 },
          payment_method: { type: 'string', maxLength: 64 },
          project: { type: 'string', maxLength: 64 },
          remarks: { type: 'string', maxLength: 2000 },
          administration_id: {
            type: 'string',
            maxLength: 64,
            description: 'Must match the credential administration ID when set; overrides are refused.',
          },
        },
        required: ['file_name', 'data_base64', 'folder'],
        additionalProperties: false,
      },
    },
    handler: async (args, creds) => {
      // Pin + validate before ensureDomain so refusals do not spend a Yuki call.
      const administrationID = pinnedAdministrationId(creds, args);
      const rawName = requiredString(args, 'file_name', { max: 255 });
      const dataBase64 = requiredString(args, 'data_base64', { max: MAX_UPLOAD_BASE64_CHARS });
      const { bytes, fileName } = validateUpload(rawName, dataBase64);
      const folder = requiredInt(args, 'folder', { min: 0, max: 100 });
      await ensureDomain(creds, 'Archive');
      return yukiSoap(creds, {
        service: 'Archive',
        operation: 'UploadDocumentWithData',
        params: {
          fileName,
          data: bytes.toString('base64'),
          folder,
          administrationID,
          currency: optionalString(args, 'currency', { max: 8 }) ?? '',
          amount: optionalNumber(args, 'amount') ?? 0,
          costCategory: optionalString(args, 'cost_category', { max: 64 }) ?? '',
          paymentMethod: optionalString(args, 'payment_method', { max: 64 }) ?? 0,
          project: optionalString(args, 'project', { max: 64 }) ?? '',
          remarks: optionalString(args, 'remarks', { max: 2000 }) ?? '',
        },
      });
    },
  },
];
