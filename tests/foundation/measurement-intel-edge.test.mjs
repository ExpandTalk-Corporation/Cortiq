// measurement-intel Edge Function (spec §7.4, §14.2): cron secret gate, one runOnce over SupabaseStore, no outbound
// fetch (loadEdge fails on any), verify_jwt off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadEdge, mockDatabase } from './edge-harness.mjs';

const SECRET = 's'.repeat(64);
const post = (secret, method = 'POST') => new Request('https://x.test/functions/v1/measurement-intel',
  { method, headers: secret ? { 'x-cron-secret': secret } : {} });

function db() {
  let claims = 0;
  return mockDatabase((op) => {
    if (op.rpc === 'measurement_intel_cron_secret_matches') return { data: op.args.p_secret === SECRET, error: null };
    if (op.rpc === 'mi_recover_stale_runs') return { data: 0, error: null };
    if (op.rpc === 'mi_claim_site_days') return claims++ === 0
      ? { data: [{ run_id: 'r1', attempts: 1, site_id: 'site-1', day: '2026-06-10', timezone: 'UTC', goal_ids: [] }], error: null }
      : { data: [], error: null };
    if (op.rpc === 'mi_top_forms') return { data: [], error: null };
    if (op.rpc === 'get_measurement_series') return { data: [], error: null };
    if (op.rpc === 'mi_apply_site_day') return { data: null, error: null };
    return { data: [], error: null };
  });
}

test('only POST with the cron secret runs; nothing else is called without it', async () => {
  for (const [secret, method, status] of [[SECRET, 'GET', 405], [null, 'POST', 401], ['x'.repeat(64), 'POST', 401]]) {
    const { client, calls } = db();
    const res = await loadEdge('measurement-intel', client)(post(secret, method));
    assert.equal(res.status, status);
    assert.ok(calls.every((c) => c.rpc === 'measurement_intel_cron_secret_matches'), JSON.stringify(calls.map((c) => c.rpc ?? c.table)));
  }
});

test('a claimed site day is evaluated and applied once; the summary is returned', async () => {
  const { client, calls } = db();
  const res = await loadEdge('measurement-intel', client)(post(SECRET));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.days, 1);
  assert.equal(body.failed, 0);
  const applies = calls.filter((c) => c.rpc === 'mi_apply_site_day');
  assert.equal(applies.length, 1);
  assert.equal(applies[0].args.p_run_id, 'r1');
  assert.equal(applies[0].args.p_attempt, 1);
  assert.deepEqual(applies[0].args.p_payload.anomalies, []);   // no history → no anomaly
  assert.equal(calls.filter((c) => c.rpc === 'mi_claim_site_days').length, 2);
  // Shadow mode: the function never touches a notify column or sends anything.
  assert.ok(calls.every((c) => c.type !== 'update'));
});

test('a failing run answers 500 without details', async () => {
  const { client } = mockDatabase((op) => {
    if (op.rpc === 'measurement_intel_cron_secret_matches') return { data: true, error: null };
    return { data: null, error: { code: 'XX000', message: 'database down' } };
  });
  const res = await loadEdge('measurement-intel', client)(post(SECRET));
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { error: 'run failed' });
});

test('config.toml turns verify_jwt off for the function', () => {
  const toml = readFileSync(new URL('../../supabase/config.toml', import.meta.url), 'utf8');
  assert.match(toml, /\[functions\.measurement-intel\]\s*\nverify_jwt = false/);
});
