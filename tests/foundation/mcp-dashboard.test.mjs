// MCP plan 1 Task 13: the dashboard creates keys only through create_api_key (20261224000004), offers expiry and
// shows the generated tool list plus recent MCP calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const file = (name) => readFileSync(execSync(`git ls-files "*${name}"`).toString().trim().split('\n')[0], 'utf8');

test('ApiKeyManager creates analytics:read keys and offers expiry', () => {
  const s = file('ApiKeyManager.tsx');
  assert.match(s, /'analytics:read'/);
  assert.match(s, /expires_at/);
  assert.ok(!/sql:execute|'write'|'admin'/.test(s));
});

test('ApiKeyManager creates keys through the create_api_key RPC, never a direct insert', () => {
  const s = file('ApiKeyManager.tsx');
  assert.match(s, /rpc\(\s*'create_api_key'/);
  assert.ok(!/\.from\(\s*'api_keys'\s*\)\s*\.insert\(/.test(s), 'no .from(\'api_keys\').insert(');
  assert.ok(!/\.insert\(/.test(s), 'no .insert( at all');
  // R3: ga4:read never appears in the Plan 1 UI; the rate limit is fixed server-side.
  assert.ok(!/ga4:read/.test(s));
  assert.ok(!/setRateLimit|rate_limit:\s*rateLimit/.test(s));
});

test('MCPServerConfig reads the generated list and recent calls', () => {
  const s = file('MCPServerConfig.tsx');
  assert.match(s, /mcp-tools\.generated/);
  assert.match(s, /get_mcp_recent_calls/);
  assert.ok(!/TOOL_GROUPS\s*=\s*\[/.test(s));
  assert.ok(!/useState\(22\)/.test(s));
  assert.ok(!/execute_query/.test(s));
  assert.ok(!/ga4:read/.test(s));
  assert.match(s, /No MCP calls yet\./);
});
