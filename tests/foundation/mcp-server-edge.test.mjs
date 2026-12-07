import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadEdge, mockDatabase } from './edge-harness.mjs';

const KEY = 'ctq_' + 'a'.repeat(40);
function db({ valid = true, rate = true } = {}) {
  const ops = [];
  const { client } = mockDatabase((op) => {
    ops.push(op);
    if (op.rpc === 'validate_api_key') return valid
      ? { data: [{ api_key_id: 'k1', company_id: null, site_id: 's1', permissions: ['analytics:read'], rate_limit: 1000, expires_at: null }], error: null }
      : { data: [], error: null };
    if (op.rpc === 'consume_rate_limit') return { data: rate, error: null };
    return { data: [], error: null, count: 0 };
  });
  return { ops, client };
}
const rpc = (method, params = {}) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
const req = (body, key = KEY) => new Request('https://x.test/functions/v1/mcp-server', {
  method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body });

async function serve(d, env = { MCP_SITE_ALLOWLIST: 's1' }) {
  return loadEdge('mcp-server', d.client, { env });
}

test('no key → 401, nothing else touched', async () => {
  const d = db(); const h = await serve(d);
  const res = await h(new Request('https://x.test/', { method: 'POST', body: rpc('tools/list') }));
  assert.equal(res.status, 401);
  assert.equal(d.ops.length, 0);
});

test('invalid key → 401 with the generic message', async () => {
  const d = db({ valid: false }); const h = await serve(d);
  const res = await h(req(rpc('tools/list')));
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, -32001);
});

test('site not in MCP_SITE_ALLOWLIST → 403 not_enabled', async () => {
  const d = db(); const h = await serve(d, { MCP_SITE_ALLOWLIST: 'other' });
  const res = await h(req(rpc('tools/list')));
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error.code, -32006);
});

test('tools/list lists 22 tools without execute_query and charges 1 unit', async () => {
  const d = db(); const h = await serve(d);
  const body = await (await h(req(rpc('tools/list')))).json();
  assert.equal(body.result.tools.length, 22);
  assert.ok(!body.result.tools.some((t) => t.name === 'cortiq_execute_query'));
  assert.ok(d.ops.some((o) => o.rpc === 'consume_rate_limit'));
});

test('bad JSON → -32700; unknown method → -32601', async () => {
  const d = db(); const h = await serve(d);
  assert.equal((await (await h(req('{'))).json()).error.code, -32700);
  assert.equal((await (await h(req(rpc('resources/list')))).json()).error.code, -32601);
});

test('rate limited → 429', async () => {
  const d = db({ rate: false }); const h = await serve(d);
  assert.equal((await h(req(rpc('tools/list')))).status, 429);
});

test('tools/call with another site_id → -32005 and no data read', async () => {
  const d = db(); const h = await serve(d);
  const body = await (await h(req(rpc('tools/call', { name: 'cortiq_top_pages', arguments: { site_id: 's2' } })))).json();
  assert.equal(body.error.code, -32005);
  assert.ok(!d.ops.some((o) => o.table === 'page_views'));
});
