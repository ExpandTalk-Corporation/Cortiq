// M8 (docs/runbooks/mcp-plan1-rollout.md step 10): public-api output follows the MCP privacy rules — paths only,
// referrer hostname only, no session id or element selector — and the raw x-forwarded-for is never logged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadEdge, mockDatabase, withMint } from './edge-harness.mjs';

const KEY = 'ctq_' + 'c'.repeat(40);
const SECRET = 'jane.doe@example.com';
const ROWS = {
  tracking_sessions: [{ id: 'v1', site_id: 's1', session_id: 'sess-raw', referrer: 'https://news.example.org/a?u=' + SECRET,
    referrer_url: 'https://news.example.org/story/123?ref=' + SECRET, page_views: 2 }],
  page_views: [{ id: 'p1', site_id: 's1', session_id: 'sess-raw', url: 'https://shop.test/checkout?email=' + SECRET,
    referrer: 'search.example.com', title: 'Checkout' }],
  ai_agent_sessions: [{ id: 'a1', site_id: 's1', session_id: 'sess-raw', bot_name: 'GPTBot',
    conversion_page: 'https://shop.test/thanks?email=' + SECRET, exit_page: null }],
  conversion_events: [{ id: 'c1', site_id: 's1', session_id: 'sess-raw', element_selector: '#email-' + SECRET, event_type: 'form' }],
  heatmap_data: [{ id: 'h1', site_id: 's1', url: 'https://shop.test/p/1?email=' + SECRET, element_selector: 'div#user-' + SECRET }],
};

function db() {
  const ops = [];
  const { client } = mockDatabase(withMint((op) => {
    ops.push(op);
    if (op.rpc === 'validate_api_key') return { data: [{ api_key_id: 'k1', company_id: null, site_id: 's1', permissions: ['analytics:read', 'records:read'], rate_limit: 1000, expires_at: null }], error: null };
    if (op.rpc === 'consume_rate_limit') return { data: true, error: null };
    if (op.rpc) return { data: null, error: null };
    // Like PostgREST: only the selected columns come back (`name:col` aliases are not used on these tables).
    const cols = String(op.columns ?? '').split(',').map((c) => c.trim());
    return { data: (ROWS[op.table] ?? []).map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => cols.includes(k)))), error: null };
  }));
  return { ops, client };
}
const get = (path) => new Request(`https://x.test/functions/v1/public-api/sites/s1/${path}`,
  { headers: { authorization: `Bearer ${KEY}`, 'x-forwarded-for': '203.0.113.9' } });

for (const resource of ['visits', 'pages', 'agents', 'conversions', 'heatmaps']) {
  test(`${resource}: no session id, selector, query string or raw referrer in the output`, async () => {
    const d = db(); const h = await loadEdge('public-api', d.client, {});
    for (const format of ['json', 'csv']) {
      const res = await h(get(`${resource}?format=${format}`));
      assert.equal(res.status, 200);
      const text = await res.text();
      for (const bad of [SECRET, 'sess-raw', 'session_id', 'element_selector', '?']) assert.ok(!text.includes(bad), `${resource} ${format}: ${bad}`);
    }
    const sel = d.ops.find((o) => o.table && o.columns)?.columns ?? '';
    assert.ok(!/session_id|element_selector/.test(sel), sel);   // never even read
  });
}

test('values become paths and hostnames', async () => {
  const d = db(); const h = await loadEdge('public-api', d.client, {});
  const [visit] = await (await h(get('visits'))).json();
  assert.deepEqual([visit.referrer, visit.referrer_url], ['news.example.org', 'news.example.org']);
  const [page] = await (await h(get('pages'))).json();
  assert.deepEqual([page.url, page.referrer], ['/checkout', 'search.example.com']);
  const [agent] = await (await h(get('agents'))).json();
  assert.deepEqual([agent.conversion_page, agent.exit_page], ['/thanks', null]);
  const [point] = await (await h(get('heatmaps'))).json();
  assert.equal(point.url, '/p/1');
});

test('referrers: a hostname with fewer than 5 sessions is left out', async () => {
  const sessions = [...Array(5)].map(() => ({ referrer_url: 'https://big.example.org/a' }))
    .concat([...Array(4)].map(() => ({ referrer_url: 'https://small.example.org/b' })));
  const { client } = mockDatabase(withMint((op) => {
    if (op.rpc === 'validate_api_key') return { data: [{ api_key_id: 'k1', company_id: null, site_id: 's1', permissions: ['read'], rate_limit: 1000, expires_at: null }], error: null };
    if (op.rpc === 'consume_rate_limit') return { data: true, error: null };
    if (op.rpc) return { data: null, error: null };
    return { data: op.table === 'tracking_sessions' ? sessions : [], error: null };
  }));
  const h = await loadEdge('public-api', client, {});
  assert.deepEqual(await (await h(get('referrers'))).json(), [{ domain: 'big.example.org', visits: 5 }]);
});

test('log_api_usage stores no IP', async () => {
  const d = db(); const h = await loadEdge('public-api', d.client, {});
  await h(get('pages'));
  const usage = d.ops.find((o) => o.rpc === 'log_api_usage');
  assert.equal(usage.args.p_request_ip, null);
  assert.ok(!JSON.stringify(d.ops).includes('203.0.113.9'));
});
