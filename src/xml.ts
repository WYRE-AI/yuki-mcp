/**
 * Minimal SOAP 1.1 envelope builder (all scalar values escaped) and a
 * hardened XML parser (entity expansion + DTDs disabled — no XXE).
 */
import { XMLBuilder, XMLParser, XMLValidator } from 'fast-xml-parser';
import { ArgumentError } from './types.js';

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
  return `<${rootName}${attrStr}>${buildXmlChildren(fields)}</${rootName}>`;
}

/** Builds sibling elements (no root) from a plain object; every text value is escaped. */
export function buildXmlChildren(fields: Record<string, string | number | boolean | undefined | null>): string {
  return Object.entries(fields)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => {
      if (!/^[A-Za-z_][\w.-]*$/.test(k)) throw new Error(`Invalid XML element "${k}".`);
      if (typeof v === 'boolean') return `<${k}>${v ? 'true' : 'false'}</${k}>`;
      if (typeof v === 'number') return `<${k}>${v}</${k}>`;
      return `<${k}>${escapeXml(String(v))}</${k}>`;
    })
    .join('');
}

const CDATA_KEY = '#cdata';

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
  // Keep CDATA apart so its literal text is not entity-decoded.
  cdataPropName: CDATA_KEY,
});

export function parseXml(text: string): unknown {
  // Reject DOCTYPE / ENTITY declarations before parsing.
  if (/<!DOCTYPE/i.test(text) || /<!ENTITY/i.test(text)) {
    throw new Error('XML with DOCTYPE or ENTITY declarations is not allowed.');
  }
  // processEntities is off (no expansion); decode the predefined/numeric
  // references once so values round-trip without double-escaping.
  return decodeEntitiesInTree(parser.parse(text));
}

const builder = new XMLBuilder({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  format: false,
  suppressEmptyNode: false,
  suppressBooleanAttributes: false,
});

/**
 * Parse path for sanitizeCallerXml only. DOCTYPE/ENTITY declarations are
 * rejected before this runs. processEntities is off so `&amp;#60;` stays as
 * the five characters after a single decode pass (not `<`).
 */
const sanitizeParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  processEntities: false,
  htmlEntities: false,
  allowBooleanAttributes: false,
  trimValues: true,
  parseTagValue: false,
  parseAttributeValue: false,
  // Keep CDATA apart so its literal text is not entity-decoded.
  cdataPropName: CDATA_KEY,
});

/** Expected default xmlns per xmlDoc root (absent xmlns is also allowed). */
export const EXPECTED_ROOT_XMLNS: Readonly<Record<string, string>> = {
  Contact: 'urn:xmlns:http://www.theyukicompany.com:contact',
  SalesInvoices: 'urn:xmlns:http://www.theyukicompany.com:salesinvoices',
  Journal: 'urn:xmlns:http://www.theyukicompany.com:journal',
};

/** XML 1.0 Char production (minus surrogates). */
function isXml10Char(cp: number): boolean {
  return (
    cp === 0x9 ||
    cp === 0xa ||
    cp === 0xd ||
    (cp >= 0x20 && cp <= 0xd7ff) ||
    (cp >= 0xe000 && cp <= 0xfffd) ||
    (cp >= 0x10000 && cp <= 0x10ffff)
  );
}

/**
 * Single-pass decode of XML named + numeric character references.
 * Does not re-scan replacements, so `&amp;#60;` becomes the text `&#60;`.
 * Throws on XML-illegal code points (e.g. &#xFFFE;).
 */
export function decodeXmlEntitiesOnce(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch !== '&') {
      out += ch;
      continue;
    }
    const semi = text.indexOf(';', i + 1);
    if (semi < 0 || semi - i > 12) {
      out += ch;
      continue;
    }
    const body = text.slice(i + 1, semi);
    let replacement: string | undefined;
    if (body === 'amp') replacement = '&';
    else if (body === 'lt') replacement = '<';
    else if (body === 'gt') replacement = '>';
    else if (body === 'quot') replacement = '"';
    else if (body === 'apos') replacement = "'";
    else if (/^#x[0-9a-fA-F]{1,6}$/.test(body)) {
      const cp = Number.parseInt(body.slice(2), 16);
      if (!isXml10Char(cp)) {
        throw new ArgumentError(`XML contains an illegal character reference (&${body};).`);
      }
      replacement = String.fromCodePoint(cp);
    } else if (/^#[0-9]{1,7}$/.test(body)) {
      const cp = Number.parseInt(body.slice(1), 10);
      if (!isXml10Char(cp)) {
        throw new ArgumentError(`XML contains an illegal character reference (&${body};).`);
      }
      replacement = String.fromCodePoint(cp);
    }
    if (replacement === undefined) {
      out += ch;
      continue;
    }
    out += replacement;
    i = semi;
  }
  return out;
}

/**
 * Walk a parsed tree and decode entities once in every string leaf / attr.
 * CDATA sections are kept literal and folded back into the element's text.
 */
function decodeEntitiesInTree(node: unknown): unknown {
  if (typeof node === 'string') return decodeXmlEntitiesOnce(node);
  if (Array.isArray(node)) return node.map(decodeEntitiesInTree);
  if (!node || typeof node !== 'object') return node;
  const out: Record<string, unknown> = {};
  let cdata: string | undefined;
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === CDATA_KEY) cdata = Array.isArray(v) ? v.join('') : String(v ?? '');
    else out[k] = decodeEntitiesInTree(v);
  }
  if (cdata === undefined) return out;
  const text = typeof out['#text'] === 'string' ? (out['#text'] as string) + cdata : cdata;
  delete out['#text'];
  return Object.keys(out).length === 0 ? text : { ...out, '#text': text };
}

/**
 * Validates caller-supplied XML meant for a SOAP xmlDoc parameter.
 * Accepts only a single well-formed document whose root local name is
 * `expectedRoot`, rejects DOCTYPE/ENTITY/PI/comments and SOAP breakout
 * markers, then re-serializes so every text/attr value is escaped.
 */
export function sanitizeCallerXml(raw: string, expectedRoot: string): string {
  if (!/^[A-Za-z_][\w.-]*$/.test(expectedRoot)) {
    throw new ArgumentError(`Invalid expected XML root "${expectedRoot}".`);
  }
  const trimmed = raw.trim();
  if (!trimmed) throw new ArgumentError('XML payload is empty.');
  if (trimmed.length > 500_000) throw new ArgumentError('XML payload is too large.');

  if (/<!DOCTYPE/i.test(trimmed) || /<!ENTITY/i.test(trimmed)) {
    throw new ArgumentError('XML must not contain DOCTYPE or ENTITY declarations.');
  }
  if (/<!--/.test(trimmed)) {
    throw new ArgumentError('XML must not contain comments.');
  }
  // Reject processing instructions other than an optional XML declaration.
  if (/<\?(?!xml(\s|>))/i.test(trimmed)) {
    throw new ArgumentError('XML must not contain processing instructions.');
  }
  // Breakout / envelope smuggling markers (case-insensitive).
  if (
    /<\/\s*xmlDoc\b/i.test(trimmed) ||
    /<\s*xmlDoc\b/i.test(trimmed) ||
    /<\s*(\w+:)?Envelope\b/i.test(trimmed) ||
    /<\s*(\w+:)?Body\b/i.test(trimmed) ||
    /<\s*(\w+:)?Header\b/i.test(trimmed) ||
    /<\s*(\w+:)?Fault\b/i.test(trimmed)
  ) {
    throw new ArgumentError('XML payload must not contain SOAP envelope elements or xmlDoc markers.');
  }

  const valid = XMLValidator.validate(trimmed, { allowBooleanAttributes: false });
  if (valid !== true) {
    const msg = typeof valid === 'object' && valid && 'err' in valid ? String((valid as { err: { msg?: string } }).err?.msg) : 'invalid';
    throw new ArgumentError(`XML payload is not well-formed (${msg}).`);
  }

  let parsed: unknown;
  try {
    parsed = sanitizeParser.parse(trimmed);
  } catch (err) {
    throw new ArgumentError(`XML payload could not be parsed: ${(err as Error).message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ArgumentError('XML payload must be a single element document.');
  }

  const elementKeys = Object.keys(parsed as object).filter(
    (k) => !k.startsWith('@_') && !k.startsWith('?') && k !== '#text'
  );
  if (elementKeys.length !== 1) {
    throw new ArgumentError(
      `XML payload must have exactly one root element named ${expectedRoot} (found ${elementKeys.length}).`
    );
  }
  const rootKey = elementKeys[0];
  // Refuse prefixed / foreign-namespace roots (do not strip the prefix and rewrite).
  if (rootKey.includes(':')) {
    throw new ArgumentError(
      `XML root must be an unprefixed <${expectedRoot}>, got <${rootKey}> (prefixed / foreign-namespace roots are not allowed).`
    );
  }
  if (rootKey !== expectedRoot) {
    throw new ArgumentError(`XML root must be <${expectedRoot}>, got <${rootKey}>.`);
  }

  const rootValue = (parsed as Record<string, unknown>)[rootKey];
  // Same-name duplicate roots (e.g. <Contact/><Contact>…</Contact>) are merged
  // into an array by the parser — refuse that as more than one root.
  if (Array.isArray(rootValue)) {
    throw new ArgumentError(
      `XML payload must have exactly one <${expectedRoot}> root (duplicate roots are not allowed).`
    );
  }

  // Foreign default xmlns on the root is refused (absent or expected Yuki URN only).
  const expectedXmlns = EXPECTED_ROOT_XMLNS[expectedRoot];
  if (rootValue && typeof rootValue === 'object' && !Array.isArray(rootValue)) {
    const attrs = rootValue as Record<string, unknown>;
    const xmlns = attrs['@_xmlns'];
    if (typeof xmlns === 'string' && xmlns.length > 0) {
      if (!expectedXmlns || xmlns !== expectedXmlns) {
        throw new ArgumentError(
          `XML root <${expectedRoot}> xmlns must be absent or "${expectedXmlns ?? '(none)'}" (got "${xmlns}").`
        );
      }
    }
    // Refuse xmlns:* prefix declarations on the root (foreign-namespace smuggling).
    for (const k of Object.keys(attrs)) {
      if (k.startsWith('@_xmlns:')) {
        throw new ArgumentError(`XML root <${expectedRoot}> must not declare prefixed namespaces.`);
      }
    }
  }

  let decodedRoot: unknown;
  try {
    decodedRoot = decodeEntitiesInTree(rootValue);
  } catch (err) {
    if (err instanceof ArgumentError) throw err;
    throw new ArgumentError(`XML payload entity decode failed: ${(err as Error).message}`);
  }

  // Re-serialize only the accepted root so every value is escaped by the builder.
  const safe = builder.build({ [rootKey]: decodedRoot });
  if (typeof safe !== 'string' || !safe.includes(`<${rootKey}`)) {
    throw new ArgumentError('XML payload could not be re-serialized safely.');
  }
  // Exactly one opening root tag in the re-serialized document.
  const openRoot = new RegExp(`<${rootKey}(?:\\s|>|/)`, 'g');
  const opens = safe.match(openRoot);
  if (!opens || opens.length !== 1) {
    throw new ArgumentError(`Re-serialized XML must contain exactly one <${expectedRoot}> root.`);
  }
  // Defense in depth: re-serialized form must still not smuggle envelope tags.
  if (/<\/\s*xmlDoc\b/i.test(safe) || /<\s*(\w+:)?Envelope\b/i.test(safe) || /<\s*(\w+:)?Body\b/i.test(safe)) {
    throw new ArgumentError('Re-serialized XML failed the SOAP breakout check.');
  }
  return safe;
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
