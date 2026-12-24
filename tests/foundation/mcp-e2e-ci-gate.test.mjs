// I1 (final-fixes.md): the E2E isolation suite is the gate for external customers. In CI it must fail, never skip,
// when the local-stack env is missing; locally (no CI) it keeps the SKIP_REASON skip so `npm run test:mcp-e2e`
// without a stack stays usable. The workflow must check the vars and fail when functions never come up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const ENV_URL = new URL('../mcp-e2e/env.mjs', import.meta.url).href;
const VARS = ['MCP_E2E_API_URL', 'MCP_E2E_SERVICE_KEY', 'MCP_E2E_DB_URL', 'MCP_E2E_ANON_KEY', 'MCP_E2E_JWT_SECRET'];
const FULL = { MCP_E2E_API_URL: 'http://127.0.0.1:1', MCP_E2E_SERVICE_KEY: 'k', MCP_E2E_DB_URL: 'postgresql://127.0.0.1:2/x', MCP_E2E_ANON_KEY: 'a', MCP_E2E_JWT_SECRET: 's' };

function load(extra) {
  const env = { ...process.env };
  for (const k of [...VARS, 'CI']) delete env[k];
  Object.assign(env, extra);
  return spawnSync(process.execPath, ['--input-type=module', '-e',
    `const m = await import(${JSON.stringify(ENV_URL)}); console.log(JSON.stringify({ skip: m.skip }));`],
  { env, encoding: 'utf8' });
}

test('locally without the stack env, env.mjs skips with SKIP_REASON', () => {
  const r = load({});
  assert.equal(r.status, 0, r.stderr);
  assert.match(JSON.parse(r.stdout).skip, /local stack not running/);
});

for (const missing of VARS) {
  test(`in CI, a missing ${missing} fails instead of skipping`, () => {
    const env = { CI: 'true', ...FULL };
    delete env[missing];
    const r = load(env);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, new RegExp(`${missing} missing in CI`));
  });
}

test('in CI with all vars set, nothing is skipped', () => {
  const r = load({ CI: 'true', ...FULL });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).skip, false);
});

test('mcp-local-stack workflow checks the vars and fails when functions never answer', () => {
  const wf = readFileSync(new URL('../../.github/workflows/mcp-local-stack.yml', import.meta.url), 'utf8');
  assert.match(wf, /test -n "\$API_URL" && test -n "\$SERVICE_ROLE_KEY" && test -n "\$DB_URL"/);
  // The serve loop must only accept a real answer (curl -sf on the 401 path counts via its status) and exit 1 on timeout.
  const serve = wf.slice(wf.indexOf('Serve functions'), wf.indexOf('test:mcp-e2e'));
  assert.match(serve, /exit 1/);
  assert.match(serve, /401/);
});
