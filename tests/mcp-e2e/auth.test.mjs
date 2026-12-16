import { test } from 'node:test';
import assert from 'node:assert/strict';
import { skip, mcpCall, call } from './env.mjs';
import { KEYS } from './fixtures.mjs';

const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };

test('missing key → 401', { skip }, async () => {
  assert.equal((await mcpCall(null, ping)).status, 401);
});
test('unknown key → 401', { skip }, async () => {
  assert.equal((await mcpCall('ctq_test_UNKNOWN_00000000000000000', ping)).status, 401);
});
test('inactive key → 401', { skip }, async () => {
  assert.equal((await mcpCall(KEYS.A1_INACTIVE, ping)).status, 401);
});
test('expired key → 401', { skip }, async () => {
  assert.equal((await mcpCall(KEYS.A1_EXPIRED, ping)).status, 401);
});
test('key whose site moved to another owner → 401', { skip }, async () => {
  assert.equal((await mcpCall(KEYS.XFER, ping)).status, 401);
});
test('key without analytics:read cannot call tools', { skip }, async () => {
  const r = await call(KEYS.A1_NONE, 'cortiq_top_pages', {});
  assert.equal(r.json.error.code, -32004);
});
test('internal errors do not leak messages', { skip }, async () => {
  const r = await call(KEYS.A1_READ, 'cortiq_list_sites', {});
  assert.ok(!/column|relation|does not exist/i.test(r.text));
});
