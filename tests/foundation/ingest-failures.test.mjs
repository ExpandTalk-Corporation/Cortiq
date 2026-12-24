// A page view the database refuses is retried once, then counted, and the tracker is told: never lost in silence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadEdge, mockDatabase } from './edge-harness.mjs';

const SITE = '11111111-1111-4111-8111-111111111111';
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const KEY = 'tk_' + 'a'.repeat(32);

async function pageView(failures) {
  const rpcs = [];
  let left = failures;
  const db = mockDatabase((op) => {
    if (op.table === 'sites') return { data: { id: SITE, user_id: OWNER, is_active: true, conversion_goals: [] }, error: null };
    if (op.table === 'companies') return { data: op.filters?.some?.((f) => JSON.stringify(f).includes('api_key')) ? null : { id: OWNER, is_active: true, consent_settings: null }, error: null };
    return { data: { id: 'row-1' }, error: null };
  }, async (name, args) => {
    rpcs.push({ name, args });
    if (name === 'resolve_site_by_domain') return { data: SITE, error: null };
    if (name === 'ingest_pageview') return left-- > 0 ? { data: null, error: { message: 'deadlock detected' } } : { data: 'view-1', error: null };
    return { data: null, error: null };
  });
  const handler = loadEdge('track-event', db.client, {});
  const res = await handler(new Request('https://fn.test/track-event', {
    method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ company_id: SITE, content_type: 'page', content_id: 'https://shop.test/', event_type: 'view', session_id: 'sess_1', metadata: { url: 'https://shop.test/' } }),
  }));
  return { body: await res.json(), count: (n) => rpcs.filter((r) => r.name === n).length };
}

test('one database error: the retry stores the page view', async () => {
  const { body, count } = await pageView(1);
  assert.deepEqual([count('ingest_pageview'), count('record_ingest_failure')], [2, 0], JSON.stringify(body));
  assert.notEqual(body.page_view_stored, false);
});

test('two database errors: the loss is counted and reported', async () => {
  const { body, count } = await pageView(2);
  assert.deepEqual([count('ingest_pageview'), count('record_ingest_failure')], [2, 1], JSON.stringify(body));
  assert.equal(body.page_view_stored, false);
});
