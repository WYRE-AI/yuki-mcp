import { ensureDomain, yukiSoap } from '../client.js';
import { pinnedDomainId } from '../scope.js';
import { ArgumentError } from '../types.js';
import { optionalDate, optionalInt, optionalString } from '../validate.js';
import { buildXmlFragment, RawXml, sanitizeCallerXml } from '../xml.js';
import { DATE_PROP, MAX_PAGE_NUMBER, READ_ONLY, WRITE } from './shared.js';
import type { ToolDef } from './types.js';

/** Read tools may still select a domain within the key's reach; write tools are pinned. */
function readDomainId(creds: { domainId?: string; administrationId: string }, args: Record<string, unknown>): string {
  const fromArgs = optionalString(args, 'domain_id', { max: 64 });
  return fromArgs || creds.domainId || creds.administrationId;
}

export const CONTACT_TOOLS: ToolDef[] = [
  {
    tier: 'read',
    tool: {
      name: 'yuki_search_contacts',
      description: 'Search contacts in a domain by name, city, VAT, email, code, type; paged (100 per page).',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          search_option: {
            type: 'string',
            maxLength: 64,
            description: 'Yuki searchOption (e.g. Name, City, VATNumber, Email, Code, ID, Type).',
          },
          search_value: { type: 'string', maxLength: 500, description: 'Search value for search_option.' },
          sort_order: { type: 'string', maxLength: 64, description: 'e.g. CreatedDesc, CreatedAsc, NameAsc.' },
          modified_after: DATE_PROP('Only contacts modified after this date.'),
          active: { type: 'string', maxLength: 32, description: 'Active, Inactive, or Both.' },
          page_number: {
            type: 'integer',
            minimum: 1,
            maximum: MAX_PAGE_NUMBER,
            description: '1-based page (100 contacts per page). Default 1.',
          },
          domain_id: { type: 'string', maxLength: 64, description: 'Domain GUID; defaults to credential domain/admin ID.' },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, creds) => {
      await ensureDomain(creds);
      return yukiSoap(creds, {
        service: 'Contact',
        operation: 'SearchContacts',
        params: {
          domainID: readDomainId(creds, args),
          searchOption: optionalString(args, 'search_option', { max: 64 }) ?? '',
          searchValue: optionalString(args, 'search_value', { max: 500 }) ?? '',
          sortOrder: optionalString(args, 'sort_order', { max: 64 }) ?? '',
          modifiedAfter: optionalDate(args, 'modified_after') ?? '',
          active: optionalString(args, 'active', { max: 32 }) ?? '',
          pageNumber: optionalInt(args, 'page_number', { min: 1, max: MAX_PAGE_NUMBER }) ?? 1,
        },
      });
    },
  },
  {
    tier: 'read',
    tool: {
      name: 'yuki_list_suppliers_and_customers',
      description: 'List suppliers and customers of an administration, paged, filterable by modified date.',
      annotations: READ_ONLY,
      inputSchema: {
        type: 'object',
        properties: {
          search_option: { type: 'string', maxLength: 64 },
          search_value: { type: 'string', maxLength: 500 },
          sort_order: { type: 'string', maxLength: 64 },
          modified_after: DATE_PROP('Only contacts modified after this date.'),
          active: { type: 'string', maxLength: 32, description: 'Active, Inactive, or Both.' },
          page_number: {
            type: 'integer',
            minimum: 1,
            maximum: MAX_PAGE_NUMBER,
            description: '1-based page (100 per page). Default 1.',
          },
          contact_type: { type: 'string', maxLength: 32, description: 'Supplier, Customer, or Both.' },
          domain_id: { type: 'string', maxLength: 64 },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, creds) => {
      await ensureDomain(creds);
      return yukiSoap(creds, {
        service: 'Contact',
        operation: 'GetSuppliersAndCustomers',
        params: {
          domainID: readDomainId(creds, args),
          searchOption: optionalString(args, 'search_option', { max: 64 }) ?? '',
          searchValue: optionalString(args, 'search_value', { max: 500 }) ?? '',
          sortOrder: optionalString(args, 'sort_order', { max: 64 }) ?? '',
          modifiedAfter: optionalDate(args, 'modified_after') ?? '',
          active: optionalString(args, 'active', { max: 32 }) ?? '',
          pageNumber: optionalInt(args, 'page_number', { min: 1, max: MAX_PAGE_NUMBER }) ?? 1,
          contactType: optionalString(args, 'contact_type', { max: 32 }) ?? 'Both',
        },
      });
    },
  },
  {
    tier: 'write',
    tool: {
      name: 'yuki_update_contact',
      description:
        'Create or update a contact (name, address, VAT, bank account, type). Domain is pinned to the credential.',
      annotations: WRITE,
      inputSchema: {
        type: 'object',
        properties: {
          domain_id: {
            type: 'string',
            maxLength: 64,
            description: 'Must match the credential domain ID when set; overrides are refused.',
          },
          contact_xml: {
            type: 'string',
            maxLength: 100_000,
            description:
              'Full Contact XML payload (single <Contact> root). Parsed, validated, and re-serialized before send. Prefer contact fields below for simple updates; contact_xml wins when set.',
          },
          id: { type: 'string', maxLength: 64, description: 'Existing contact GUID (empty to create).' },
          type: { type: 'integer', description: 'Contact type code (0=person, etc.).' },
          code: { type: 'string', maxLength: 64 },
          first_name: { type: 'string', maxLength: 200 },
          middle_name: { type: 'string', maxLength: 200 },
          last_name: { type: 'string', maxLength: 200 },
          full_name: { type: 'string', maxLength: 400 },
          email: { type: 'string', maxLength: 320 },
          vat_number: { type: 'string', maxLength: 64 },
          bank_account: { type: 'string', maxLength: 64 },
          address_line_1: { type: 'string', maxLength: 200 },
          postcode: { type: 'string', maxLength: 32 },
          city: { type: 'string', maxLength: 100 },
          country: { type: 'string', maxLength: 64 },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, creds) => {
      // Pin before ensureDomain so a refused override does not spend a Yuki call.
      const domainID = pinnedDomainId(creds, args, 'domain_id');
      let xml = optionalString(args, 'contact_xml', { max: 100_000 });
      if (!xml) {
        const fullName =
          optionalString(args, 'full_name', { max: 400 }) ||
          [optionalString(args, 'first_name', { max: 200 }), optionalString(args, 'last_name', { max: 200 })]
            .filter(Boolean)
            .join(' ');
        if (!fullName && !optionalString(args, 'code', { max: 64 })) {
          throw new ArgumentError('Provide contact_xml or at least full_name / name fields or code.');
        }
        const contactType = optionalInt(args, 'type', { min: 0, max: 99 }) ?? 0;
        // Yuki: EmailHome for persons (Type=0), EmailWork for companies.
        const emailField = contactType === 0 ? 'EmailHome' : 'EmailWork';
        xml = buildXmlFragment(
          'Contact',
          {
            ID: optionalString(args, 'id', { max: 64 }) ?? '',
            Type: contactType,
            Code: optionalString(args, 'code', { max: 64 }),
            FirstName: optionalString(args, 'first_name', { max: 200 }),
            MiddleName: optionalString(args, 'middle_name', { max: 200 }),
            LastName: optionalString(args, 'last_name', { max: 200 }),
            FullName: fullName || undefined,
            [emailField]: optionalString(args, 'email', { max: 320 }),
            VATNumber: optionalString(args, 'vat_number', { max: 64 }),
            BankAccount: optionalString(args, 'bank_account', { max: 64 }),
            AddressLine_1: optionalString(args, 'address_line_1', { max: 200 }),
            PostCode: optionalString(args, 'postcode', { max: 32 }),
            City: optionalString(args, 'city', { max: 100 }),
            Country: optionalString(args, 'country', { max: 64 }),
          },
          { xmlns: 'urn:xmlns:http://www.theyukicompany.com:contact' }
        );
      }
      const safeXml = sanitizeCallerXml(xml, 'Contact');
      await ensureDomain(creds);
      return yukiSoap(creds, {
        service: 'Contact',
        operation: 'UpdateContact',
        params: {
          domainID,
          xmlDoc: new RawXml(safeXml),
        },
      });
    },
  },
];
