import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadEdge, mockDatabase, withMint } from './edge-harness.mjs';

const KEY = 'ctq_' + 'b'.repeat(40);
function db({ perms = ['analytics:read', 'records:read'], rate = true, fail = false } = {}) {
  const ops = [];
  const { client } = mockDatabase(withMint((op) => {
    ops.push(op);
    if (op.rpc === 'validate_api_key') return { data: [{ api_key_id: 'k1', company_id: null, site_id: 's1', permissions: perms, rate_limit: 1000, expires_at: null }], error: null };
    if (op.rpc === 'consume_rate_limit') return { data: rate, error: null };
    if (op.rpc === 'check_rate_limit') throw new Error('old rate limit must not be used');
    return fail ? { data: null, error: { message: 'column "secret_col" does not exist' } } : { data: [], error: null };
  }));
  return { ops, client };
}
const get = (path) => new Request(`https://x.test/functions/v1/public-api/${path}`, { headers: { authorization: `Bearer ${KEY}` } });

test('uses consume_rate_limit, not check_rate_limit', async () => {
  const d = db(); const h = await loadEdge('public-api', d.client, {});
  await h(get('sites/s1/pages'));
  assert.ok(d.ops.some((o) => o.rpc === 'consume_rate_limit'));
});

test('rate limited → 429', async () => {
  const d = db({ rate: false }); const h = await loadEdge('public-api', d.client, {});
  assert.equal((await h(get('sites/s1/pages'))).status, 429);
});

test('key without analytics:read → 403', async () => {
  const d = db({ perms: ['ga4:read'] }); const h = await loadEdge('public-api', d.client, {});
  assert.equal((await h(get('sites/s1/pages'))).status, 403);
});

test('record endpoints need records:read; a dashboard key ({read}) gets 403 and no table read', async () => {
  for (const resource of ['visits', 'pages', 'agents', 'conversions', 'heatmaps']) {
    const d = db({ perms: ['read'] }); const h = await loadEdge('public-api', d.client, {});
    const res = await h(get(`sites/s1/${resource}`));
    assert.equal(res.status, 403, resource);
    assert.equal((await res.json()).reason, 'records_read_required');
    assert.ok(!d.ops.some((o) => o.table), `${resource} read a table`);
  }
  for (const path of ['sites', 'sites/s1/referrers']) {
    const d = db({ perms: ['read'] }); const h = await loadEdge('public-api', d.client, {});
    assert.equal((await h(get(path))).status, 200, path);
  }
});

test('unknown resource and DB errors are generic', async () => {
  const d = db({ fail: true }); const h = await loadEdge('public-api', d.client, {});
  // A plain marker instead of '<script>x': the resource name is percent-encoded into the URL before the
  // function ever sees it, so asserting the raw '<script>' substring is absent proves nothing either way.
  const unknown = await (await h(get('sites/s1/UNKNOWN-RESOURCE-MARKER'))).text();
  assert.ok(unknown.includes('Unknown resource') && !unknown.includes('UNKNOWN-RESOURCE-MARKER'));
  const failed = await (await h(get('sites/s1/pages'))).text();
  assert.ok(!failed.includes('secret_col'));
  assert.ok(failed.includes('Internal server error'));
});

test('a different site in the path → 403, no echo of the path id', async () => {
  const d = db(); const h = await loadEdge('public-api', d.client, {});
  const res = await h(get('sites/OTHER-SITE/pages'));
  assert.equal(res.status, 403);
  const body = await res.text();
  assert.ok(!body.includes('OTHER-SITE'));
});

test('a different ?site_id= query param → 403', async () => {
  const d = db(); const h = await loadEdge('public-api', d.client, {});
  const res = await h(get('sites/s1/pages?site_id=other'));
  assert.equal(res.status, 403);
});

test('GET sites → 200, reads sites scoped to the key\'s site', async () => {
  const d = db(); const h = await loadEdge('public-api', d.client, {});
  const res = await h(get('sites'));
  assert.equal(res.status, 200);
  const sitesOp = d.ops.find((o) => o.table === 'sites');
  assert.ok(sitesOp, 'expected a query against the sites table');
  assert.ok(sitesOp.filters.some(([col, val]) => col === 'id' && val === 's1'));
});

test('legacy api/v1 prefix behaves the same as the nested route', async () => {
  const d = db(); const h = await loadEdge('public-api', d.client, {});
  const req = new Request('https://x.test/functions/v1/public-api/api/v1/sites/s1/pages', { headers: { authorization: `Bearer ${KEY}` } });
  const res = await h(req);
  assert.equal(res.status, 200);
  const pagesOp = d.ops.find((o) => o.table === 'page_views');
  assert.ok(pagesOp, 'expected a query against the page_views table');
  assert.ok(pagesOp.filters.some(([col, val]) => col === 'site_id' && val === 's1'));
});

test('validate_api_key returns an error → 503', async () => {
  const { client } = mockDatabase(withMint((op) => {
    if (op.rpc === 'validate_api_key') return { data: null, error: { message: 'db down' } };
    return { data: [], error: null };
  }));
  const h = await loadEdge('public-api', client, {});
  const res = await h(get('sites/s1/pages'));
  assert.equal(res.status, 503);
});

test('consume_rate_limit returns an error, or data null → 503', async () => {
  for (const rateResult of [{ data: null, error: { message: 'db down' } }, { data: null, error: null }]) {
    const { client } = mockDatabase(withMint((op) => {
      if (op.rpc === 'validate_api_key') return { data: [{ api_key_id: 'k1', company_id: null, site_id: 's1', permissions: ['analytics:read'], rate_limit: 1000, expires_at: null }], error: null };
      if (op.rpc === 'consume_rate_limit') return rateResult;
      return { data: [], error: null };
    }));
    const h = await loadEdge('public-api', client, {});
    const res = await h(get('sites/s1/pages'));
    assert.equal(res.status, 503);
  }
});

test('a missing or non-Bearer Authorization header → 401', async () => {
  const d = db(); const h = await loadEdge('public-api', d.client, {});
  const noHeader = new Request('https://x.test/functions/v1/public-api/sites/s1/pages');
  assert.equal((await h(noHeader)).status, 401);
  const basicAuth = new Request('https://x.test/functions/v1/public-api/sites/s1/pages', { headers: { authorization: `Basic ${KEY}` } });
  assert.equal((await h(basicAuth)).status, 401);
});

test("an unknown path such as 'foo' → 404 Unknown resource", async () => {
  const d = db(); const h = await loadEdge('public-api', d.client, {});
  const res = await h(get('foo'));
  assert.equal(res.status, 404);
  const body = await res.text();
  assert.ok(body.includes('Unknown resource'));
});
