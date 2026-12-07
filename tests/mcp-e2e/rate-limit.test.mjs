import { test } from 'node:test';
import assert from 'node:assert/strict';
import { E2E, skip, sql } from './env.mjs';
import { KEY_IDS } from './fixtures.mjs';

test('50 concurrent consumes against limit 5 allow exactly 5', { skip }, async () => {
  sql(`DELETE FROM public.mcp_rate_buckets WHERE api_key_id = '${KEY_IDS.A1_LIMIT5}'`);
  const one = () => fetch(`${E2E.apiUrl}/rest/v1/rpc/consume_rate_limit`, {
    method: 'POST',
    headers: { apikey: E2E.serviceKey, Authorization: `Bearer ${E2E.serviceKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_api_key_id: KEY_IDS.A1_LIMIT5, p_cost: 1, p_limit: 5 }),
  }).then((r) => r.json());
  const results = await Promise.all(Array.from({ length: 50 }, one));
  assert.equal(results.filter((x) => x === true).length, 5);
  assert.equal(sql(`SELECT used FROM public.mcp_rate_buckets WHERE api_key_id = '${KEY_IDS.A1_LIMIT5}'`), '5');
});
