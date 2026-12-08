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

test('ApiKeyManager never reads key_hash: explicit columns, no select(*)', () => {
  const s = file('ApiKeyManager.tsx');
  assert.ok(!/\.select\(\s*['"`]\*['"`]\s*\)/.test(s), 'no select(\'*\')');
  const cols = s.match(/const API_KEY_COLUMNS\s*=\s*\n?\s*'([^']+)'/);
  assert.ok(cols, 'API_KEY_COLUMNS constant');
  assert.ok(!/key_hash/.test(cols[1]), 'API_KEY_COLUMNS has no key_hash');
  assert.match(s, /\.from\(\s*'api_keys'\s*\)\s*\.select\(\s*API_KEY_COLUMNS\s*\)/);
  for (const m of s.matchAll(/\.select\(([^)]*)\)/g)) assert.ok(!/key_hash/.test(m[1]), `select without key_hash: ${m[0]}`);
});

test('ApiKeyManager: local expiry date, no toggle on expired keys, generic label for unknown permissions', () => {
  const s = file('ApiKeyManager.tsx');
  assert.match(s, /new Date\(key\.expires_at\)\.toLocaleDateString\(\)/);
  assert.ok(!/expires_at\.slice\(/.test(s));
  assert.match(s, /!isExpired\(key\.expires_at\)\s*&&\s*\(\s*<Button/);
  assert.match(s, /PERMISSION_LABEL\s*:\s*'Other'/);
});

test('MCPServerConfig recent calls clear loading on a rejected request', () => {
  const s = file('MCPServerConfig.tsx');
  assert.match(s, /\.catch\(\(\)\s*=>\s*\{\s*if \(cancelled\) return;\s*setRecentError\(true\);[\s\S]*?setRecentLoading\(false\);/);
});

// M6 (final-fixes.md): the "Test connection" button sent key_prefix as a bearer token, which can never
// authenticate, and Plan 1 has no key-entry UI. Removed rather than fixed.
test('MCPServerConfig has no Test connection button or handler', () => {
  const s = file('MCPServerConfig.tsx');
  assert.ok(!/Test connection|testConnection|setTesting|testResult/.test(s));
  assert.ok(!/Bearer \$\{selectedKey\.key_prefix\}`/.test(s), 'no request authenticated with the key prefix');
  assert.ok(!/fetch\(\s*MCP_ENDPOINT/.test(s), 'the dashboard never calls the MCP endpoint itself');
});
