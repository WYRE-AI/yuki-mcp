import { afterEach } from 'vitest';
import { resetBudgets } from '../budget.js';
import { resetGatewayLock } from '../config.js';
import { resetSessionCache } from '../session.js';
import { resetToolsets } from '../tools/index.js';

afterEach(() => {
  resetGatewayLock();
  resetToolsets();
  resetSessionCache();
  resetBudgets();
  for (const key of [
    'YUKI_ACCESS_KEY',
    'YUKI_ADMINISTRATION_ID',
    'YUKI_REGION',
    'YUKI_DOMAIN_ID',
    'YUKI_TOOL_TIERS',
    'YUKI_ALLOW_HOST_OVERRIDE',
    'YUKI_HOST_OVERRIDE',
    'YUKI_DAILY_CALL_BUDGET',
    'YUKI_MAX_CONCURRENCY',
    'AUTH_MODE',
    'CONDUIT_S2S_SECRET',
    'MCP_ALLOW_INSECURE_DEV',
    'MCP_HTTP_HOST',
    'MCP_HTTP_PORT',
    'MCP_ALLOWED_HOSTS',
  ]) {
    delete process.env[key];
  }
});
