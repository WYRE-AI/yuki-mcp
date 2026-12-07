#!/usr/bin/env node
// Spawns the built stdio server (dist/index.js) against a local mock Yuki SOAP
// endpoint and checks tools/list, tier defaults, and one real tool round-trip.
// Usage: npm run build && npm run smoke:stdio
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const MOCK_ACCESS_KEY = 'smoke-yuki-access-key-not-real-41c2';
const MOCK_ADMIN_ID = 'test-admin-id-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const MOCK_SESSION = 'smoke-session-not-real';

function soapResult(operation, inner) {
  return (
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">` +
    `<soap:Body><${operation}Response xmlns="http://www.theyukicompany.com/">` +
    `<${operation}Result>${inner}</${operation}Result>` +
    `</${operation}Response></soap:Body></soap:Envelope>`
  );
}

const yuki = createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8');
    res.setHeader('Content-Type', 'text/xml; charset=utf-8');
    if (body.includes('<Authenticate')) {
      if (!body.includes(MOCK_ACCESS_KEY)) {
        res.statusCode = 500;
        res.end(soapResult('Authenticate', ''));
        return;
      }
      res.end(soapResult('Authenticate', MOCK_SESSION));
      return;
    }
    if (body.includes('<Administrations')) {
      res.end(soapResult('Administrations', '<Administration><Name>SmokeCo</Name></Administration>'));
      return;
    }
    res.statusCode = 404;
    res.end('not found');
  });
});
await new Promise((resolve) => yuki.listen(0, '127.0.0.1', resolve));
const { port } = yuki.address();

function fail(message) {
  console.error(`smoke-stdio: FAIL - ${message}`);
  process.exitCode = 1;
}

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ['dist/index.js'],
  env: {
    PATH: process.env.PATH ?? '',
    LOG_LEVEL: 'error',
    YUKI_ACCESS_KEY: MOCK_ACCESS_KEY,
    YUKI_ADMINISTRATION_ID: MOCK_ADMIN_ID,
    YUKI_REGION: 'nl',
    YUKI_HOST_OVERRIDE: `http://127.0.0.1:${port}`,
    YUKI_ALLOW_HOST_OVERRIDE: '1',
    YUKI_TOOL_TIERS: 'read,write',
  },
});
const client = new Client({ name: 'smoke', version: '0.0.0' });

try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  if (tools.length !== 36) fail(`expected 36 default tools, got ${tools.length}`);
  if (names.some((n) => /create_sales_invoice|post_journal|import_petty|update_domain_functions/.test(n))) {
    fail('admin tools are exposed by default');
  }
  if (!names.includes('yuki_list_administrations')) fail('yuki_list_administrations missing');

  const result = await client.callTool({ name: 'yuki_list_administrations', arguments: {} });
  const text = result.content?.[0]?.text ?? '';
  if (result.isError || !text.includes('SmokeCo')) fail(`tool call did not round-trip: ${text.slice(0, 200)}`);
  if (text.includes(MOCK_ACCESS_KEY) || text.includes(MOCK_SESSION)) fail('secret leaked into output');

  const unknown = await client.callTool({
    name: 'yuki_create_sales_invoice',
    arguments: { invoice_xml: '<x/>', confirm: true },
  });
  if (!unknown.isError) fail('admin tool callable without YUKI_TOOL_TIERS=admin');

  if (!process.exitCode) console.log(`smoke-stdio: OK (${tools.length} tools, round-trip via mock Yuki on :${port})`);
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
} finally {
  await client.close().catch(() => {});
  yuki.close();
}
