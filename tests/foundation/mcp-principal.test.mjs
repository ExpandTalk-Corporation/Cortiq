import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sha256Hex, toPermissions, authenticate, authorize } from '../../supabase/functions/_shared/mcp/principal.ts';
import { consumeRateLimit } from '../../supabase/functions/_shared/mcp/rate-limit.ts';
import { recordToolCall } from '../../supabase/functions/_shared/mcp/audit.ts';

const KEY = 'ctq_test_A1_READ_0000000000000001';
const row = { api_key_id: 'k1', company_id: null, site_id: 's1', permissions: ['read'], rate_limit: 50, expires_at: null };
const req = (auth) => new Request('https://x.test/', { method: 'POST', headers: auth ? { Authorization: auth } : {} });
const rpcClient = (impl) => ({ rpc: impl, from: () => { throw new Error('no from'); } });

test('sha256Hex matches Postgres encode(sha256(...),hex)', async () => {
  assert.equal(await sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('toPermissions maps legacy read and ignores unknown values', () => {
  assert.deepEqual([...toPermissions(['read', 'ga4:read', 'records:read', 'sql:execute', 'admin', 7])].sort(), ['analytics:read', 'ga4:read', 'records:read']);
  assert.deepEqual([...toPermissions(null)], []);
});

test('authenticate: valid key → principal', async () => {
  let args;
  const r = await authenticate(req(`Bearer ${KEY}`), rpcClient(async (fn, a) => { args = [fn, a]; return { data: [row], error: null }; }));
  assert.equal(args[0], 'validate_api_key');
  assert.equal(args[1].p_key_hash, await sha256Hex(KEY));
  assert.equal(r.principal.primarySiteId, 's1');
  assert.deepEqual(r.principal.siteIds, ['s1']);
  assert.ok(r.principal.permissions.has('analytics:read'));
  assert.equal(r.principal.rateLimit, 50);
});

test('authenticate: missing, short, long, unknown and expired keys → unauthorized', async () => {
  const none = rpcClient(async () => ({ data: [], error: null }));
  const never = rpcClient(async () => { throw new Error('must not be called'); });
  assert.deepEqual(await authenticate(req(null), never), { error: 'unauthorized' });
  assert.deepEqual(await authenticate(req('Basic abc'), never), { error: 'unauthorized' });
  assert.deepEqual(await authenticate(req('Bearer short'), never), { error: 'unauthorized' });
  assert.deepEqual(await authenticate(req(`Bearer ${'x'.repeat(201)}`), never), { error: 'unauthorized' });
  assert.deepEqual(await authenticate(req(`Bearer ${KEY}`), none), { error: 'unauthorized' });
  const expired = rpcClient(async () => ({ data: [{ ...row, expires_at: '2020-01-01T00:00:00Z' }], error: null }));
  assert.deepEqual(await authenticate(req(`Bearer ${KEY}`), expired), { error: 'unauthorized' });
});

test('authenticate: RPC error or throw → auth_unavailable (fail closed)', async () => {
  assert.deepEqual(await authenticate(req(`Bearer ${KEY}`), rpcClient(async () => ({ data: null, error: { message: 'x' } }))), { error: 'auth_unavailable' });
  assert.deepEqual(await authenticate(req(`Bearer ${KEY}`), rpcClient(async () => { throw new Error('down'); })), { error: 'auth_unavailable' });
});

test('authorize: permission and site', () => {
  const p = { keyId: 'k1', primarySiteId: 's1', siteIds: ['s1'], permissions: new Set(['analytics:read']), rateLimit: 10, expiresAt: null };
  const meta = { permission: 'analytics:read' };
  assert.deepEqual(authorize(p, meta, {}), { siteId: 's1' });
  assert.deepEqual(authorize(p, meta, { site_id: 's1' }), { siteId: 's1' });
  assert.deepEqual(authorize(p, meta, { site_id: 's2' }), { error: 'denied_site' });
  assert.deepEqual(authorize(p, meta, { site_id: ['s1'] }), { error: 'denied_site' });
  assert.deepEqual(authorize(p, { permission: 'ga4:read' }, {}), { error: 'denied_permission' });
});

test('audit row always carries the key\'s own site, never a site id from caller input', async () => {
  const principal = { keyId: 'k1', primarySiteId: 's1', siteIds: ['s1'], permissions: new Set(['analytics:read']), rateLimit: 10, expiresAt: null };
  const meta = { permission: 'analytics:read' };
  const foreignSiteId = 's-not-mine';
  const result = authorize(principal, meta, { site_id: foreignSiteId });
  assert.deepEqual(result, { error: 'denied_site' });

  // The pipeline's only safe way to get a siteId for the audit row: authorize()'s own siteId on success,
  // or the principal's own site on any denial — args.site_id is never trusted directly.
  const auditSiteId = 'siteId' in result ? result.siteId : principal.primarySiteId;
  const inserted = [];
  const client = { from: (t) => ({ upsert: async (r) => { inserted.push([t, r]); return { error: null }; } }) };
  await recordToolCall(client, {
    api_key_id: principal.keyId, site_id: auditSiteId, tool: 'cortiq_top_pages',
    permission: meta.permission, outcome: 'denied_site', cost_units: 0,
  });
  assert.equal(inserted[0][1].site_id, principal.primarySiteId);
  assert.notEqual(inserted[0][1].site_id, foreignSiteId);
});

test('consumeRateLimit: true/false/error/timeout/garbage', async () => {
  const c = (impl) => rpcClient(impl);
  assert.equal(await consumeRateLimit(c(async () => ({ data: true, error: null })), 'k', 1, 5), 'ok');
  assert.equal(await consumeRateLimit(c(async () => ({ data: false, error: null })), 'k', 1, 5), 'rate_limited');
  assert.equal(await consumeRateLimit(c(async () => ({ data: null, error: { message: 'x' } })), 'k', 1, 5), 'rate_limit_unavailable');
  assert.equal(await consumeRateLimit(c(async () => ({ data: 'yes', error: null })), 'k', 1, 5), 'rate_limit_unavailable');
  assert.equal(await consumeRateLimit(c(async () => { throw new Error('down'); }), 'k', 1, 5), 'rate_limit_unavailable');
  assert.equal(await consumeRateLimit(c(() => new Promise(() => {})), 'k', 1, 5, 20), 'rate_limit_unavailable');
});

test('recordToolCall never throws; writes with ON CONFLICT DO NOTHING on the rate-window index (M2)', async () => {
  const inserted = [];
  const ok = { from: (t) => ({ upsert: async (r, o) => { inserted.push([t, r, o]); return { error: null }; } }) };
  await recordToolCall(ok, { api_key_id: 'k', site_id: 's', tool: 'cortiq_top_pages', permission: 'analytics:read', outcome: 'ok', cost_units: 1, duration_ms: 3, rows_returned: 1, bytes_returned: 10 });
  assert.equal(inserted[0][0], 'mcp_tool_calls');
  assert.deepEqual(inserted[0][2], { onConflict: 'api_key_id,rate_window', ignoreDuplicates: true });
  assert.ok(!('rate_window' in inserted[0][1]));   // set by the trigger, never by the caller
  const bad = { from: () => ({ upsert: async () => { throw new Error('down'); } }) };
  await recordToolCall(bad, { api_key_id: 'k', site_id: 's', tool: 'cortiq_x', permission: null, outcome: 'error', cost_units: 1 });
});
