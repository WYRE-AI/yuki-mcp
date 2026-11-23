/**
 * Minimal SOAP 1.1 envelope builder (all scalar values escaped) and a
 * hardened XML parser (entity expansion + DTDs disabled — no XXE).
 */
import { XMLParser } from 'fast-xml-parser';

export const YUKI_NS = 'http://www.theyukicompany.com/';
export const SOAP_NS = 'http://schemas.xmlsoap.org/soap/envelope/';

/** Escapes text for XML element / attribute content. */
export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Marks a string as already-safe XML to embed without escaping (e.g. an
 * xmlDoc payload the caller built from escaped scalars). Never pass
 * untrusted user input as RawXml without escaping its text nodes first.
 */
export class RawXml {
  constructor(readonly xml: string) {}
}

export type SoapParamValue = string | number | boolean | RawXml | undefined | null;

function renderParam(name: string, value: SoapParamValue): string {
  if (value === undefined || value === null) return `<${name}/>`;
  if (value instanceof RawXml) return `<${name}>${value.xml}</${name}>`;
  if (typeof value === 'boolean') return `<${name}>${value ? 'true' : 'false'}</${name}>`;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`SOAP param "${name}" is not a finite number.`);
    return `<${name}>${value}</${name}>`;
  }
  return `<${name}>${escapeXml(String(value))}</${name}>`;
}

/**
 * Builds a SOAP 1.1 envelope for a Yuki ASMX operation. Parameter order
 * follows the WSDL sequence. Values are escaped unless wrapped in RawXml.
 */
export function buildSoapEnvelope(operation: string, params: Record<string, SoapParamValue>): string {
  if (!/^[A-Za-z_][\w.-]*$/.test(operation)) {
    throw new Error(`Invalid SOAP operation name "${operation}".`);
  }
  const body = Object.entries(params)
    .map(([name, value]) => {
      if (!/^[A-Za-z_][\w.-]*$/.test(name)) throw new Error(`Invalid SOAP param name "${name}".`);
      return renderParam(name, value);
    })
    .join('');
  return (
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ` +
    `xmlns:xsd="http://www.w3.org/2001/XMLSchema" ` +
    `xmlns:soap="${SOAP_NS}">` +
    `<soap:Body>` +
    `<${operation} xmlns="${YUKI_NS}">${body}</${operation}>` +
    `</soap:Body></soap:Envelope>`
  );
}

/** Builds nested XML from a plain object; every text value is escaped. */
export function buildXmlFragment(
  rootName: string,
  fields: Record<string, string | number | boolean | undefined | null>,
  attrs: Record<string, string> = {}
): string {
  if (!/^[A-Za-z_][\w.-]*$/.test(rootName)) throw new Error(`Invalid XML root "${rootName}".`);
  const attrStr = Object.entries(attrs)
    .map(([k, v]) => {
      if (!/^[A-Za-z_][\w.-]*$/.test(k)) throw new Error(`Invalid XML attribute "${k}".`);
      return ` ${k}="${escapeXml(v)}"`;
    })
    .join('');
  const children = Object.entries(fields)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => {
      if (!/^[A-Za-z_][\w.-]*$/.test(k)) throw new Error(`Invalid XML element "${k}".`);
      if (typeof v === 'boolean') return `<${k}>${v ? 'true' : 'false'}</${k}>`;
      if (typeof v === 'number') return `<${k}>${v}</${k}>`;
      return `<${k}>${escapeXml(String(v))}</${k}>`;
    })
    .join('');
  return `<${rootName}${attrStr}>${children}</${rootName}>`;
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  // XXE / billion-laughs hardening
  processEntities: false,
  htmlEntities: false,
  allowBooleanAttributes: false,
  trimValues: true,
  parseTagValue: false,
  parseAttributeValue: false,
});

export function parseXml(text: string): unknown {
  // Reject DOCTYPE / ENTITY declarations before parsing.
  if (/<!DOCTYPE/i.test(text) || /<!ENTITY/i.test(text)) {
    throw new Error('XML with DOCTYPE or ENTITY declarations is not allowed.');
  }
  return parser.parse(text);
}

/** Walks a parsed SOAP response looking for a Fault or the *Result node. */
export function extractSoapResult(parsed: unknown, operation: string): unknown {
  const envelope = findChild(parsed, 'Envelope') ?? parsed;
  const body = findChild(envelope, 'Body');
  if (!body || typeof body !== 'object') {
    throw new Error('SOAP response missing Body.');
  }
  const fault = findChild(body, 'Fault');
  if (fault) {
    const faultstring = findText(fault, 'faultstring') ?? findText(fault, 'Reason') ?? 'SOAP Fault';
    const detail = findText(fault, 'detail') ?? findText(fault, 'Detail');
    const err = new Error(detail ? `${faultstring}: ${detail}` : String(faultstring));
    (err as Error & { soapFault: true }).soapFault = true;
    throw err;
  }
  const response = findChild(body, `${operation}Response`) ?? findChild(body, 'Response');
  if (!response) {
    // Some ops return the result element directly under Body.
    const keys = Object.keys(body as object).filter((k) => !k.startsWith('@_'));
    if (keys.length === 1) return (body as Record<string, unknown>)[keys[0]];
    return body;
  }
  const resultKey = `${operation}Result`;
  if (Object.prototype.hasOwnProperty.call(response, resultKey)) {
    return (response as Record<string, unknown>)[resultKey];
  }
  // Case-insensitive Result lookup
  for (const [k, v] of Object.entries(response as Record<string, unknown>)) {
    if (k.toLowerCase() === resultKey.toLowerCase()) return v;
  }
  return response;
}

function findChild(node: unknown, localName: string): unknown {
  if (!node || typeof node !== 'object') return undefined;
  const obj = node as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(obj, localName)) return obj[localName];
  const lower = localName.toLowerCase();
  for (const [k, v] of Object.entries(obj)) {
    const bare = k.includes(':') ? k.slice(k.indexOf(':') + 1) : k;
    if (bare.toLowerCase() === lower) return v;
  }
  // soap:Envelope style single-child wrapper
  const keys = Object.keys(obj).filter((k) => !k.startsWith('@_'));
  if (keys.length === 1) {
    const only = obj[keys[0]];
    if (keys[0].toLowerCase().endsWith(lower) || keys[0].toLowerCase() === lower) return only;
  }
  return undefined;
}

function findText(node: unknown, localName: string): string | undefined {
  const child = findChild(node, localName);
  if (child === undefined || child === null) return undefined;
  if (typeof child === 'string' || typeof child === 'number' || typeof child === 'boolean') return String(child);
  if (typeof child === 'object' && child && '#text' in (child as object)) {
    return String((child as Record<string, unknown>)['#text']);
  }
  return undefined;
}
