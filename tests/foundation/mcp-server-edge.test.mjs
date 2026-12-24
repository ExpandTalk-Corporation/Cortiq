import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadEdge, mockDatabase, withMint } from './edge-harness.mjs';

const KEY = 'ctq_' + 'a'.repeat(40);
function db({ valid = true, rate = true } = {}) {
  const ops = [];
  const { client } = mockDatabase(withMint((op) => {
    ops.push(op);
    if (op.rpc === 'validate_api_key') return valid
      ? { data: [{ api_key_id: 'k1', company_id: null, site_id: 's1', permissions: ['analytics:read'], rate_limit: 1000, expires_at: null }], error: null }
      : { data: [], error: null };
    if (op.rpc === 'consume_rate_limit') return { data: rate, error: null };
    return { data: [], error: null, count: 0 };
  }));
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
  const body = await res.json();
  assert.equal(body.error.code, -32001);
  assert.ok(body.error.message.includes('Settings → Agent API (MCP)'), 'tells the caller where to create a key');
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

// F2 (task-10-fixes-r1.md): plan-mandated headers were missing from every response shape.
test('every response carries Cache-Control: no-store and X-Content-Type-Options: nosniff', async () => {
  const d = db(); const h = await serve(d);

  const ok = await h(req(rpc('tools/list')));
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');

  const errRes = await h(req('{'));
  assert.equal(errRes.status, 400);
  assert.equal(errRes.headers.get('cache-control'), 'no-store');
  assert.equal(errRes.headers.get('x-content-type-options'), 'nosniff');

  const optionsRes = await h(new Request('https://x.test/', { method: 'OPTIONS' }));
  assert.equal(optionsRes.headers.get('cache-control'), 'no-store');
  assert.equal(optionsRes.headers.get('x-content-type-options'), 'nosniff');

  const notif = await h(req(rpc('notifications/initialized')));
  assert.equal(notif.status, 202);
  assert.equal(notif.headers.get('cache-control'), 'no-store');
  assert.equal(notif.headers.get('x-content-type-options'), 'nosniff');
});

// F3 (task-10-fixes-r1.md): privacy.ts documents error.data.code but the transport never emitted it.
// -32003 is shared by auth_unavailable/rate_limit_unavailable — only data.code tells them apart.
function dbWithRpcError(which) {
  return mockDatabase(withMint((op) => {
    if (op.rpc === 'validate_api_key') {
      if (which === 'validate_api_key') return { data: null, error: { message: 'boom' } };
      return { data: [{ api_key_id: 'k1', company_id: null, site_id: 's1', permissions: ['analytics:read'], rate_limit: 1000, expires_at: null }], error: null };
    }
    if (op.rpc === 'consume_rate_limit') {
      if (which === 'consume_rate_limit') return { data: null, error: { message: 'boom' } };
      return { data: true, error: null };
    }
    return { data: [], error: null, count: 0 };
  })).client;
}

test('error.data.code disambiguates the shared -32003 rpc code', async () => {
  const h1 = await serve({ client: dbWithRpcError('validate_api_key') });
  const body1 = await (await h1(req(rpc('tools/list')))).json();
  assert.equal(body1.error.code, -32003);
  assert.equal(body1.error.data.code, 'auth_unavailable');

  const h2 = await serve({ client: dbWithRpcError('consume_rate_limit') });
  const body2 = await (await h2(req(rpc('tools/list')))).json();
  assert.equal(body2.error.code, -32003);
  assert.equal(body2.error.data.code, 'rate_limit_unavailable');
});

test('error.data.code disambiguates the shared -32602 rpc code', async () => {
  const d = db(); const h = await serve(d);
  const body1 = await (await h(req(rpc('tools/call', { name: 'cortiq_execute_query', arguments: {} })))).json();
  assert.equal(body1.error.code, -32602);
  assert.equal(body1.error.data.code, 'unknown_tool');

  const body2 = await (await h(req(rpc('tools/call', { name: 'cortiq_top_pages', arguments: { limit: 'DROP TABLE' } })))).json();
  assert.equal(body2.error.code, -32602);
  assert.equal(body2.error.data.code, 'invalid_input');
});

// F4 (task-10-fixes-r1.md): p_endpoint must come from a fixed whitelist, never the raw method string.
test('log_api_usage p_endpoint is whitelisted for a known method', async () => {
  const d = db(); const h = await serve(d);
  await h(req(rpc('tools/list')));
  const usage = d.ops.find((o) => o.rpc === 'log_api_usage');
  assert.equal(usage.args.p_endpoint, '/mcp-server/tools/list');
});

test('log_api_usage p_endpoint is "other" for an unhandled method, never the raw string', async () => {
  const d = db(); const h = await serve(d);
  await h(req(rpc('resources/list')));
  const usage = d.ops.find((o) => o.rpc === 'log_api_usage');
  assert.equal(usage.args.p_endpoint, '/mcp-server/other');
  assert.ok(!JSON.stringify(usage.args).includes('resources/list'));
});

// F5 (task-10-fixes-r1.md): a request body over 64 KB must be rejected before it is parsed.
test('a Content-Length over 64 KB is rejected without reading the body', async () => {
  const d = db(); const h = await serve(d);
  const big = new Request('https://x.test/functions/v1/mcp-server', {
    method: 'POST', headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json', 'content-length': '70000' }, body: 'small',
  });
  const res = await h(big);
  assert.equal(res.status, 413);
  assert.equal((await res.json()).error.data.code, 'payload_too_large');
});

test('an actual body over 64 KB is rejected even without a Content-Length header', async () => {
  const d = db(); const h = await serve(d);
  const res = await h(req(rpc('tools/list', { huge: 'x'.repeat(70_000) })));
  assert.equal(res.status, 413);
  assert.equal((await res.json()).error.data.code, 'payload_too_large');
});

// M3 (final-fixes.md): the backstop counts UTF-8 bytes, not UTF-16 code units.
test('a multibyte body over 64 KB of UTF-8 is rejected even when under 64 K code units', async () => {
  const d = db(); const h = await serve(d);
  const body = rpc('tools/list', { huge: 'é'.repeat(40_000) });   // ~40 K code units, ~80 KB UTF-8
  assert.ok(body.length < 64 * 1024);
  const res = await h(req(body));
  assert.equal(res.status, 413);
  assert.equal((await res.json()).error.data.code, 'payload_too_large');
});

// F7 (task-10-fixes-r1.md): MCP_SITE_ALLOWLIST unset must fail closed (deny), '' must deny.
// I3 (final-fixes.md): '*' is not a wildcard — only explicit site ids allow.
test('MCP_SITE_ALLOWLIST unset denies every site', async () => {
  const d = db(); const h = await serve(d, {});
  const res = await h(req(rpc('tools/list')));
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error.data.code, 'not_enabled');
});

test('MCP_SITE_ALLOWLIST of "" denies every site', async () => {
  const d = db(); const h = await serve(d, { MCP_SITE_ALLOWLIST: '' });
  const res = await h(req(rpc('tools/list')));
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error.data.code, 'not_enabled');
});

test('MCP_SITE_ALLOWLIST of "*" denies every site (no wildcard)', async () => {
  for (const raw of ['*', ' * ', 'other,*']) {
    const d = db(); const h = await serve(d, { MCP_SITE_ALLOWLIST: raw });
    const res = await h(req(rpc('tools/list')));
    assert.equal(res.status, 403, raw);
    assert.equal((await res.json()).error.data.code, 'not_enabled');
  }
});

test('MCP_SITE_ALLOWLIST with the explicit site id allows it', async () => {
  const d = db(); const h = await serve(d, { MCP_SITE_ALLOWLIST: 'other, s1' });
  assert.equal((await h(req(rpc('tools/list')))).status, 200);
});

// F7 (task-10-fixes-r1.md): a batch (array) JSON-RPC body and a non-POST method must both be invalid_request.
test('a batch array JSON-RPC body is invalid_request', async () => {
  const d = db(); const h = await serve(d);
  const res = await h(req(JSON.stringify([rpc('tools/list'), rpc('ping')].map((s) => JSON.parse(s)))));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.data.code, 'invalid_request');
});

test('a non-POST method is invalid_request', async () => {
  const d = db(); const h = await serve(d);
  const res = await h(new Request('https://x.test/functions/v1/mcp-server', { method: 'GET', headers: { authorization: `Bearer ${KEY}` } }));
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error.data.code, 'invalid_request');
  assert.ok(body.error.message.includes('POST') && body.error.message.includes('Settings → Agent API (MCP)'), 'a browser visit explains the endpoint and the key');
});

// M2 (runbook step 10): no call is free, and over the limit nothing but the one audit row per hour is written.
test('an unknown method is charged one unit and still answers method_not_found', async () => {
  const d = db(); const h = await serve(d);
  const body = await (await h(req(rpc('resources/list')))).json();
  assert.equal(body.error.data.code, 'method_not_found');
  assert.deepEqual(d.ops.filter((o) => o.rpc === 'consume_rate_limit').map((o) => o.args.p_cost), [1]);
});

test('over the limit: no usage log for tools/call, unknown tools or unknown methods', async () => {
  for (const body of [rpc('tools/call', { name: 'cortiq_top_pages', arguments: {} }),
    rpc('tools/call', { name: 'cortiq_nope', arguments: {} }), rpc('resources/list'), rpc('tools/list')]) {
    const d = db({ rate: false }); const h = await serve(d);
    const res = await h(req(body));
    assert.equal(res.status, 429);
    assert.equal((await res.json()).error.data.code, 'rate_limited');
    assert.ok(!d.ops.some((o) => o.rpc === 'log_api_usage'), body);
    assert.ok(d.ops.filter((o) => o.table === 'mcp_tool_calls').length <= 1, body);
  }
});

// M8 (runbook step 10): the raw x-forwarded-for is never logged.
test('log_api_usage stores no IP', async () => {
  const d = db(); const h = await serve(d);
  const r = new Request('https://x.test/functions/v1/mcp-server', { method: 'POST', body: rpc('tools/list'),
    headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.7, 10.0.0.1' } });
  await h(r);
  const usage = d.ops.find((o) => o.rpc === 'log_api_usage');
  assert.equal(usage.args.p_request_ip, null);
  assert.ok(!JSON.stringify(d.ops).includes('203.0.113.7'));
});
