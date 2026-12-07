import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadEdge, mockDatabase } from './edge-harness.mjs';

const KEY = 'ctq_' + 'b'.repeat(40);
function db({ perms = ['analytics:read'], rate = true, fail = false } = {}) {
  const ops = [];
  const { client } = mockDatabase((op) => {
    ops.push(op);
    if (op.rpc === 'validate_api_key') return { data: [{ api_key_id: 'k1', company_id: null, site_id: 's1', permissions: perms, rate_limit: 1000, expires_at: null }], error: null };
    if (op.rpc === 'consume_rate_limit') return { data: rate, error: null };
    if (op.rpc === 'check_rate_limit') throw new Error('old rate limit must not be used');
    return fail ? { data: null, error: { message: 'column "secret_col" does not exist' } } : { data: [], error: null };
  });
  return { ops, client };
}
const get = (path) => new Request(`https://x.test/functions/v1/public-api/${path}`, { headers: { authorization: `Bearer ${KEY}` } });

test('uses consume_rate_limit, not check_rate_limit', async () => {
  const d = db(); const h = await loadEdge('public-api', d.client, {});
  await h(get('pages'));
  assert.ok(d.ops.some((o) => o.rpc === 'consume_rate_limit'));
});

test('rate limited → 429', async () => {
  const d = db({ rate: false }); const h = await loadEdge('public-api', d.client, {});
  assert.equal((await h(get('pages'))).status, 429);
});

test('key without analytics:read → 403', async () => {
  const d = db({ perms: ['ga4:read'] }); const h = await loadEdge('public-api', d.client, {});
  assert.equal((await h(get('pages'))).status, 403);
});

test('unknown resource and DB errors are generic', async () => {
  const d = db({ fail: true }); const h = await loadEdge('public-api', d.client, {});
  // A plain marker instead of '<script>x': the resource name is percent-encoded into the URL before the
  // function ever sees it, so asserting the raw '<script>' substring is absent proves nothing either way.
  const unknown = await (await h(get('UNKNOWN-RESOURCE-MARKER'))).text();
  assert.ok(unknown.includes('Unknown resource') && !unknown.includes('UNKNOWN-RESOURCE-MARKER'));
  const failed = await (await h(get('pages'))).text();
  assert.ok(!failed.includes('secret_col'));
  assert.ok(failed.includes('Internal server error'));
});
