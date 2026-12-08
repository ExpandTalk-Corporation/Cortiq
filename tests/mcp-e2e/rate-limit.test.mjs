import { test } from 'node:test';
import assert from 'node:assert/strict';
import { E2E, skip, sql } from './env.mjs';
import { KEY_IDS } from './fixtures.mjs';

// De-flake (review finding 5): a fixed 1-hour window means 50 calls split across an hour boundary could
// each independently reach the limit in their own window, pushing the true-count above 5. The burst itself
// finishes in well under a second, so waiting out any boundary that is within the next few seconds leaves
// ample margin for the rest of the test to run inside one window.
async function waitPastHourBoundary() {
  const msToNextHour = 3600000 - (Date.now() % 3600000);
  if (msToNextHour < 5000) await new Promise((resolve) => setTimeout(resolve, msToNextHour + 1000));
}

test('50 concurrent consumes against limit 5 allow exactly 5', { skip }, async () => {
  await waitPastHourBoundary();
  // De-flake (review finding 5): clear this key's bucket (any window) so a previous run's charges in the
  // same hour can never change the result below.
  sql(`DELETE FROM public.mcp_rate_buckets WHERE api_key_id = '${KEY_IDS.A1_LIMIT5}'`);
  const one = () => fetch(`${E2E.apiUrl}/rest/v1/rpc/consume_rate_limit`, {
    method: 'POST',
    headers: { apikey: E2E.serviceKey, Authorization: `Bearer ${E2E.serviceKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_api_key_id: KEY_IDS.A1_LIMIT5, p_cost: 1, p_limit: 5 }),
  }).then((r) => r.json());
  const results = await Promise.all(Array.from({ length: 50 }, one));
  // Review finding 4: also assert the rest are exactly `false`, so a pool error or serialization error
  // (anything that isn't the boolean `false`) cannot hide among the denies.
  const trues = results.filter((x) => x === true).length;
  const falses = results.filter((x) => x === false).length;
  assert.equal(trues, 5);
  assert.equal(falses, 45, 'every other result is a real deny, not an error miscounted as one');
  assert.equal(trues + falses, results.length, 'no result was anything other than true/false');
  assert.equal(sql(`SELECT used FROM public.mcp_rate_buckets WHERE api_key_id = '${KEY_IDS.A1_LIMIT5}'`), '5');
});
