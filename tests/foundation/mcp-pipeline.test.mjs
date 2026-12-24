import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockDatabase } from './edge-harness.mjs';
import { callTool } from '../../supabase/functions/_shared/mcp/pipeline.ts';
import { ToolError } from '../../supabase/functions/_shared/mcp/errors.ts';

function setup({ rate = true, rateError = null, rows = [{ id: 'r', url: '/a', viewed_at: '2026-01-02' }] } = {}) {
  const calls = [];
  const { client } = mockDatabase((op) => {
    calls.push(op);
    if (op.rpc === 'consume_rate_limit') return rateError ? { data: null, error: rateError } : { data: rate, error: null };
    if (op.table === 'mcp_tool_calls') return { data: null, error: null };
    return { data: op.range && op.range[0] > 0 ? [] : rows, error: null, count: rows.length };
  });
  const principal = Object.freeze({ keyId: 'k1', primarySiteId: 's1', siteIds: ['s1'], permissions: new Set(['analytics:read']), rateLimit: 1000, expiresAt: null });
  return { calls, service: client, mint: async () => ({ client }), principal };
}
// Fake tools have no small-count rule; the real rules are tested in mcp-small-counts.test.mjs.
const keep = (_name, result) => result;
const audits = (calls) => calls.filter((c) => c.table === 'mcp_tool_calls').map((c) => c.payload);
const order = (calls) => calls.map((c) => c.rpc ?? c.table);

test('happy path: rate limit before data, one ok audit row on the own site', async () => {
  const s = setup();
  const r = await callTool(s, 'cortiq_top_pages', { limit: 5 });
  assert.equal(r.ok, true);
  const seq = order(s.calls);
  assert.ok(seq.indexOf('consume_rate_limit') < seq.indexOf('page_views'));
  const [a] = audits(s.calls);
  assert.equal(a.outcome, 'ok'); assert.equal(a.site_id, 's1'); assert.equal(a.api_key_id, 'k1');
  assert.equal(audits(s.calls).length, 1);
});

// M2 (runbook step 10): every call is charged one unit before lookup and authorize.
const charges = (calls) => calls.filter((c) => c.rpc === 'consume_rate_limit').map((c) => c.args.p_cost);

test('unknown tool: generic error, charged one unit, no audit row', async () => {
  const s = setup();
  const r = await callTool(s, 'cortiq_execute_query', { sql: 'select 1' });
  assert.deepEqual([r.ok, r.code], [false, 'unknown_tool']);
  assert.deepEqual(charges(s.calls), [1]);
  assert.equal(audits(s.calls).length, 0);
});

test('unknown tool over the limit: rate_limited, no audit row', async () => {
  const s = setup({ rate: false });
  const r = await callTool(s, 'cortiq_execute_query', {});
  assert.equal(r.code, 'rate_limited');
  assert.equal(audits(s.calls).length, 0);
});

test('denied call over the limit is rate_limited, not denied (charge comes first)', async () => {
  const s = setup({ rate: false });
  const r = await callTool(s, 'cortiq_top_pages', { site_id: 's2' });
  assert.equal(r.code, 'rate_limited');
  assert.deepEqual(audits(s.calls).map((a) => [a.outcome, a.site_id]), [['rate_limited', 's1']]);
});

test('a tool costing 3 units is charged 1 before authorize and 2 after', async () => {
  const s = setup();
  const lookup = () => ({ meta: { name: 'cortiq_fake', permission: 'analytics:read', costUnits: 3, tables: [],
    inputSchema: { type: 'object', properties: {}, additionalProperties: false } }, handler: async () => ({ rows: [] }) });
  const r = await callTool({ ...s, suppress: keep, lookup }, 'cortiq_fake', {});
  assert.equal(r.ok, true);
  assert.deepEqual(charges(s.calls), [1, 2]);
  const denied = setup();
  await callTool({ ...denied, suppress: keep, lookup }, 'cortiq_fake', { site_id: 's2' });
  assert.deepEqual(charges(denied.calls), [1]);                  // denied: the rest is never charged
});

test('site_id of another site is charged one unit, then denied before data', async () => {
  const s = setup();
  const r = await callTool(s, 'cortiq_top_pages', { site_id: 's2' });
  assert.deepEqual([r.ok, r.code], [false, 'denied_site']);
  assert.deepEqual(order(s.calls), ['consume_rate_limit', 'mcp_tool_calls']);
  assert.equal(audits(s.calls)[0].site_id, 's1');
  assert.ok(!JSON.stringify(r).includes('s2'));
});

test('missing permission is denied', async () => {
  const s = setup();
  const p = { ...s.principal, permissions: new Set() };
  const r = await callTool({ ...s, principal: p }, 'cortiq_top_pages', {});
  assert.equal(r.code, 'denied_permission');
});

test('rate limited and rate limit unavailable both stop before data', async () => {
  for (const [opts, code] of [[{ rate: false }, 'rate_limited'], [{ rateError: { message: 'boom' } }, 'rate_limit_unavailable']]) {
    const s = setup(opts);
    const r = await callTool(s, 'cortiq_top_pages', {});
    assert.equal(r.code, code);
    assert.ok(!order(s.calls).includes('page_views'));
    assert.equal(audits(s.calls)[0].outcome, code);
  }
});

test('invalid input is charged and audited, message has no value', async () => {
  const s = setup();
  const r = await callTool(s, 'cortiq_top_pages', { limit: 'DROP TABLE' });
  assert.equal(r.code, 'invalid_input');
  assert.ok(!r.message.includes('DROP'));
  assert.equal(audits(s.calls)[0].outcome, 'invalid_input');
});

test('handler error returns a generic message and audits error', async () => {
  const s = setup();
  const calls = [];
  const { client } = mockDatabase((op) => {
    calls.push(op);
    if (op.rpc) return { data: true, error: null };
    if (op.table === 'mcp_tool_calls') return { data: null, error: null };
    return { data: null, error: { message: 'relation "secret_internal" does not exist' } };
  });
  const r = await callTool({ ...s, service: client, mint: async () => ({ client }) }, 'cortiq_top_pages', {});
  assert.equal(r.code, 'tool_failed');
  assert.ok(!r.message.includes('secret_internal'));
  assert.equal(audits(calls)[0].outcome, 'error');
});

// Extension contract that Plans 2 and 3 rely on.
const fakeTool = (handler) => () => ({ meta: { name: 'cortiq_fake', permission: 'analytics:read', costUnits: 1,
  tables: [], inputSchema: { type: 'object', properties: {}, additionalProperties: false } }, handler });

test('ToolError keeps its code and fixed message and is audited with that outcome', async () => {
  const s = setup();
  const r = await callTool({ ...s, suppress: keep, lookup: fakeTool(async () => { throw new ToolError('invalid_input', 'Bad range.'); }) }, 'cortiq_fake', {});
  assert.deepEqual(r, { ok: false, code: 'invalid_input', message: 'Bad range.' });
  assert.equal(audits(s.calls)[0].outcome, 'invalid_input');
});

test('ctx carries services for the authorized site, a frozen principal view and annotate', async () => {
  const s = setup();
  let seen;
  const services = (siteId) => ({ probe: siteId });
  const r = await callTool({ ...s, services, suppress: keep, lookup: fakeTool(async (ctx) => {
    seen = ctx;
    ctx.annotate({ sql_hash: 'h1' });
    return { rows: [] };
  }) }, 'cortiq_fake', {});
  assert.equal(r.ok, true);
  assert.equal(seen.services.probe, 's1');
  assert.ok(Object.isFrozen(seen.principal));
  assert.ok(!('siteIds' in seen.principal) && !('client' in seen) && !('svc' in seen));
  assert.equal(audits(s.calls)[0].sql_hash, 'h1');
});

test('one bad limit (out of bounds) is rejected by validateInput before the handler runs', async () => {
  const s = setup();
  const r = await callTool(s, 'cortiq_top_pages', { limit: 0 });
  assert.equal(r.code, 'invalid_input');
  assert.ok(!order(s.calls).includes('page_views'));
  assert.equal(audits(s.calls)[0].outcome, 'invalid_input');
});

// F7 (task-10-fixes-r1.md): a non-string site_id (array/number/object) must be denied_site, same as a
// wrong-but-string one — authorize()'s `typeof args.site_id !== 'string'` already covers this; this locks
// it in. The audit row must carry the key's own primary site (s1), never the bad input.
for (const [label, badSiteId] of [['array', ['s2']], ['number', 42], ['object', { id: 's2' }]]) {
  test(`site_id as ${label} is denied_site, audited under the key's own primary site`, async () => {
    const s = setup();
    const r = await callTool(s, 'cortiq_top_pages', { site_id: badSiteId });
    assert.deepEqual([r.ok, r.code], [false, 'denied_site']);
    assert.ok(!order(s.calls).includes('page_views'));
    const [a] = audits(s.calls);
    assert.equal(a.outcome, 'denied_site');
    assert.equal(a.site_id, 's1');
  });
}

// F7 (task-10-fixes-r1.md): limit out of bounds in each direction, handler never runs.
for (const [label, limit] of [['negative', -1], ['fractional', 1.5], ['over max', 501]]) {
  test(`limit ${label} is invalid_input, handler never called`, async () => {
    const s = setup();
    const r = await callTool(s, 'cortiq_top_pages', { limit });
    assert.equal(r.code, 'invalid_input');
    assert.ok(!order(s.calls).includes('page_views'));
    assert.equal(audits(s.calls)[0].outcome, 'invalid_input');
  });
}

// M3 (final-fixes.md): bytes_returned is the UTF-8 byte length of the JSON result, not UTF-16 code units.
test('bytes_returned counts UTF-8 bytes of the result', async () => {
  const s = setup();
  const result = { rows: ['éé', '\u{1F600}'] };              // 2-byte chars and a 4-byte (surrogate pair) char
  const r = await callTool({ ...s, suppress: keep, lookup: fakeTool(async () => result) }, 'cortiq_fake', {});
  assert.equal(r.ok, true);
  const text = JSON.stringify(result);
  const utf8 = Buffer.byteLength(text, 'utf8');
  assert.notEqual(utf8, text.length);
  assert.equal(audits(s.calls)[0].bytes_returned, utf8);
});

test('window tools get the site time zone in ctx; tools without a window skip the lookup', async () => {
  const { clearSiteTimeZoneCache } = await import('../../supabase/functions/_shared/site-time.ts');
  clearSiteTimeZoneCache();
  const s = setup();
  const { client } = mockDatabase((op) => {
    s.calls.push(op);
    if (op.rpc === 'consume_rate_limit') return { data: true, error: null };
    if (op.table === 'sites') return { data: { timezone: 'Europe/Stockholm' }, error: null };
    return { data: [], error: null };
  });
  let seen;
  const windowed = () => ({ meta: { name: 'cortiq_fake', permission: 'analytics:read', costUnits: 1, tables: [],
    inputSchema: { type: 'object', properties: { since: { type: 'string', format: 'date' } }, additionalProperties: false } },
    handler: async (ctx) => { seen = ctx.timeZone; return {}; } });
  assert.equal((await callTool({ ...s, service: client, mint: async () => ({ client }), suppress: keep, lookup: windowed }, 'cortiq_fake', {})).ok, true);
  assert.equal(seen, 'Europe/Stockholm');
  clearSiteTimeZoneCache();
  s.calls.length = 0;
  const plain = () => ({ meta: { ...windowed().meta, inputSchema: { type: 'object', properties: {}, additionalProperties: false } },
    handler: async (ctx) => { seen = ctx.timeZone; return {}; } });
  await callTool({ ...s, service: client, mint: async () => ({ client }), suppress: keep, lookup: plain }, 'cortiq_fake', {});
  assert.equal(seen, 'UTC');
  assert.ok(!order(s.calls).includes('sites'), 'no sites read for a tool without since/until');
});

// Plan 1b: tools read through the per-request site client; the service role never reaches them.
function split(mint) {
  const service = [], minted = [];
  const answer = (into) => mockDatabase((op) => {
    into.push(op);
    if (op.rpc === 'consume_rate_limit') return { data: true, error: null };
    return { data: op.table === 'mcp_tool_calls' ? null : [], error: null, count: 0 };
  }).client;
  const mintedClient = answer(minted);
  const asked = [];
  const principal = { keyId: 'k1', primarySiteId: 's1', siteIds: ['s1'], permissions: new Set(['analytics:read']), rateLimit: 1000, expiresAt: null };
  return { service, minted, asked, deps: { service: answer(service), principal, mint: async (id) => { asked.push(id); return mint ?? { client: mintedClient }; } } };
}

test('tool reads use the minted client; the service role only charges and audits', async () => {
  const s = split();
  const r = await callTool(s.deps, 'cortiq_top_pages', {});
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(s.asked, ['s1']);
  assert.ok(order(s.minted).includes('page_views'));
  assert.deepEqual([...new Set(order(s.service))].sort(), ['consume_rate_limit', 'mcp_tool_calls']);
});

test('no token → no read: refused looks like another site, an outage says unavailable', async () => {
  for (const [error, code, outcome] of [['mint_refused', 'denied_site', 'denied_mint'], ['mint_unavailable', 'auth_unavailable', 'error']]) {
    const s = split({ error });
    const r = await callTool(s.deps, 'cortiq_top_pages', {});
    assert.deepEqual([r.ok, r.code], [false, code]);
    assert.equal(s.minted.length, 0);
    assert.equal(audits(s.service)[0].outcome, outcome);
  }
});

test('a denied call or bad input never asks for a token', async () => {
  const s = split();
  await callTool(s.deps, 'cortiq_top_pages', { site_id: 's2' });
  await callTool(s.deps, 'cortiq_top_pages', { limit: 'x' });
  assert.deepEqual(s.asked, []);
});
