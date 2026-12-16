// tests/foundation/traffic-baseline-edge.test.mjs
// The nightly traffic-baseline function: cron secret, pilot sites only, sessions before aggregate, rows upserted on
// the versioned key; and the pure input assembly (contiguous days, GSC and server-log support, calm days).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadEdge, mockDatabase } from './edge-harness.mjs';
import { buildDays, calmDays, serverLogRiseDays } from '../../supabase/functions/_shared/traffic-baseline/inputs.ts';

const SITE = '11111111-1111-4111-8111-111111111111';
const DAY_MS = 86_400_000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const back = (n) => iso(Date.parse(`${iso(Date.now())}T00:00:00Z`) - n * DAY_MS);

test('buildDays: contiguous from the first day with data, gaps are observed zeros, support mapped per day', () => {
  const rows = [
    { day: '2026-03-01', segment: 'direct', visits: 0 },
    { day: '2026-03-02', segment: 'direct', visits: 5 },
    { day: '2026-03-04', segment: 'referral', visits: 3, referrers: { 'a.example': 3 } },
  ];
  const support = [{ day: '2026-03-04', gsc_rise: true, server_log_hits: null }];
  const days = buildDays(rows, '2026-03-05', support, new Set(['2026-03-03']));
  assert.deepEqual(days.map((d) => d.day), ['2026-03-02', '2026-03-03', '2026-03-04', '2026-03-05']);
  assert.deepEqual(days[1].segments, {});
  assert.deepEqual(days[2].segments.referral.referrers, { 'a.example': 3 });
  assert.equal(days[2].support.gscSearchRise, true);
  assert.equal(days[0].support.gscSearchRise, false);
  assert.equal(days[1].support.otherStreamCalm, true);
  assert.deepEqual(buildDays([], '2026-03-05', []), []);
});

test('server-log rise needs history and a real jump; never-sent logs give no rise', () => {
  const support = Array.from({ length: 20 }, (_, i) => ({ day: `2026-03-${String(i + 1).padStart(2, '0')}`, gsc_rise: null, server_log_hits: 10 }));
  support[15].server_log_hits = 25; // ≥ max(20, 2 × 10)
  support[3].server_log_hits = 100; // too little history before it
  assert.deepEqual([...serverLogRiseDays(support)], ['2026-03-16']);
  assert.equal(serverLogRiseDays(support.map((s) => ({ ...s, server_log_hits: null }))).size, 0);
});

test('calmDays: only days where every segment is ok and normal', () => {
  const r = (day, segment, label, status = 'ok') => ({ day, segment, label, status });
  const calm = calmDays([r('d1', 'direct', 'normal'), r('d1', 'search', 'normal'), r('d2', 'direct', 'normal'),
    r('d2', 'search', 'suspected_automated'), r('d3', 'direct', null, 'learning')]);
  assert.deepEqual([...calm], ['d1']);
});

function setup({ secretOk = true, pilots = [{ site_id: SITE }], failInputs = false } = {}) {
  const rpcCalls = [];
  const rpc = async (fn, args) => {
    rpcCalls.push([fn, args]);
    if (fn === 'site_uptime_cron_secret_matches') return { data: secretOk, error: null };
    if (fn === 'traffic_baseline_support') return { data: [], error: null };
    if (fn === 'traffic_baseline_inputs') {
      if (failInputs) return { data: null, error: { message: 'boom' } };
      return { data: Array.from({ length: 10 }, (_, i) => ({ day: back(10 - i), segment: 'direct', visits: 20, shape: null })), error: null };
    }
    return { data: 1, error: null };
  };
  const { client, calls } = mockDatabase((op) => {
    if (op.table === 'traffic_baseline_pilot_sites') return { data: pilots, error: null };
    return { data: null, error: null };
  }, rpc);
  return { handler: loadEdge('traffic-baseline', client), rpcCalls, calls };
}
const post = (secret = 's') => new Request('https://x/functions/v1/traffic-baseline', { method: 'POST', headers: { 'x-cron-secret': secret } });

test('rejects GET and a wrong cron secret without reading anything', async () => {
  const a = setup();
  assert.equal((await a.handler(new Request('https://x', { method: 'GET' }))).status, 405);
  const b = setup({ secretOk: false });
  assert.equal((await b.handler(post('nope'))).status, 401);
  assert.equal(b.calls.length, 0);
  assert.deepEqual(b.rpcCalls.map(([fn]) => fn), ['site_uptime_cron_secret_matches']);
});

test('pilot site: rollup, support, sessions then aggregate, rows upserted on the versioned key', async () => {
  const { handler, rpcCalls, calls } = setup();
  const res = await handler(post());
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual([body.sites, body.failed], [1, 0]);
  // No time zone on the site → UTC: the window ends with yesterday.
  assert.equal(rpcCalls[1][1].p_to, back(1));
  assert.deepEqual(rpcCalls.slice(1).map(([fn, a]) => a.p_stream ? `${fn}:${a.p_stream}` : fn),
    ['rollup_sessions_shape_range', 'traffic_baseline_support', 'traffic_baseline_inputs:sessions', 'traffic_baseline_inputs:aggregate']);
  const upserts = calls.filter((c) => c.type === 'upsert');
  assert.equal(upserts.length, 2);
  assert.ok(upserts.every((u) => u.table === 'traffic_baseline_daily' && u.payload.length === 50));
  const row = upserts[0].payload[0];
  assert.equal(row.site_id, SITE);
  assert.equal(row.stream, 'sessions');
  assert.equal(row.method_version, 'atb-1');
  assert.equal(row.status, 'learning');
});

test('a failing site is counted and does not stop the run; no site id in the response', async () => {
  const { handler } = setup({ failInputs: true, pilots: [{ site_id: SITE }, { site_id: '22222222-2222-4222-8222-222222222222' }] });
  const res = await handler(post());
  const text = await res.text();
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(text).failed, 2);
  assert.doesNotMatch(text, /1111|2222/);
});

test('cron entry and config: verify_jwt off, nightly job in the migration', () => {
  assert.match(readFileSync('supabase/config.toml', 'utf8'), /\[functions\.traffic-baseline\]\r?\nverify_jwt = false/);
  const sql = readFileSync('supabase/migrations/20261231200024_traffic_baseline.sql', 'utf8');
  assert.match(sql, /'traffic-baseline',\s*'30 2 \* \* \*'/);
});
