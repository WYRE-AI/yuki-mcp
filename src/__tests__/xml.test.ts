import { describe, expect, it } from 'vitest';
import { buildSoapEnvelope, buildXmlFragment, escapeXml, extractSoapResult, parseXml, RawXml } from '../xml.js';
import { FAKE_ACCESS_KEY, FAKE_SESSION_ID } from './helpers.js';

describe('xml escape + builder', () => {
  it('escapes every scalar value', () => {
    expect(escapeXml(`a<b>&"'`)).toBe('a&lt;b&gt;&amp;&quot;&apos;');
    const env = buildSoapEnvelope('Authenticate', { accessKey: `key<&>` });
    expect(env).toContain('<accessKey>key&lt;&amp;&gt;</accessKey>');
    expect(env).not.toContain('key<&>');
  });

  it('embeds RawXml without double-escaping', () => {
    const frag = buildXmlFragment('Journal', { Amount: '1 & 2' });
    expect(frag).toContain('1 &amp; 2');
    const env = buildSoapEnvelope('ProcessJournal', {
      sessionID: FAKE_SESSION_ID,
      xmlDoc: new RawXml(frag),
    });
    expect(env).toContain('<xmlDoc><Journal>');
    expect(env).toContain('1 &amp; 2');
  });
});

describe('xml parser XXE hardening', () => {
  it('rejects DOCTYPE / ENTITY', () => {
    expect(() => parseXml('<!DOCTYPE foo [<!ENTITY x "y">]><root>&x;</root>')).toThrow(/DOCTYPE|ENTITY/);
  });

  it('parses a SOAP result and surfaces faults', () => {
    const ok = parseXml(
      `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>` +
        `<AdministrationsResponse xmlns="http://www.theyukicompany.com/">` +
        `<AdministrationsResult><Admin><Name>Acme</Name></Admin></AdministrationsResult>` +
        `</AdministrationsResponse></soap:Body></soap:Envelope>`
    );
    const result = extractSoapResult(ok, 'Administrations') as { Admin: { Name: string } };
    expect(result.Admin.Name).toBe('Acme');

    const fault = parseXml(
      `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>` +
        `<soap:Fault><faultstring>Invalid session ${FAKE_SESSION_ID}</faultstring></soap:Fault>` +
        `</soap:Body></soap:Envelope>`
    );
    expect(() => extractSoapResult(fault, 'Administrations')).toThrow(/Invalid session/);
  });

  it('never requires the access key to appear unescaped in envelopes beyond the param', () => {
    const env = buildSoapEnvelope('Authenticate', { accessKey: FAKE_ACCESS_KEY });
    expect(env).toContain(FAKE_ACCESS_KEY);
    expect(env.match(new RegExp(FAKE_ACCESS_KEY, 'g'))).toHaveLength(1);
  });
});
