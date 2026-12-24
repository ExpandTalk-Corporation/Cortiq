// SupabaseStore (spec §7.4): RPC arguments, error mapping, site-day bounds and row mapping, against the edge harness's
// recording mock client.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockDatabase } from './edge-harness.mjs';
import { SupabaseStore } from '../../supabase/functions/_shared/measurement-intel/supabase-store.ts';
import { DETECTOR_SETTLE_HOURS, SeriesError, StaleRunError } from '../../supabase/functions/_shared/measurement-intel/run.ts';
import { DETECTOR_VERSION, DIAGNOSIS_RULES_VERSION, MI_RUN_CONTRACT, THRESHOLDS as T }
  from '../../supabase/functions/_shared/measurement-intel/thresholds.ts';

const SITE = 'site-1';
const claim = { run_id: 'r1', attempts: 2, site_id: SITE, day: '2026-06-10', timezone: 'UTC', goal_ids: [] };

test('run contract: versions and thresholds as arguments, rows mapped, 55000 → StaleRunError', async () => {
  const { client, calls } = mockDatabase((op) => {
    if (op.rpc === 'mi_recover_stale_runs') return { data: 2, error: null };
    if (op.rpc === 'mi_claim_site_days') return { data: [{ run_id: 'r1', attempts: '1', site_id: SITE, day: '2026-06-10',
      timezone: 'Europe/Stockholm', goal_ids: null }], error: null };
    if (op.rpc === 'mi_apply_site_day') return op.args.p_attempt === 1
      ? { data: null, error: { code: '55000', message: 'stale run r1' } }
      : { data: null, error: { code: 'XX000', message: 'boom' } };
    if (op.rpc === 'mi_fail_run') return { data: null, error: null };
    return { data: null, error: null };
  });
  const store = new SupabaseStore(client);
  assert.equal(await store.recoverStaleRuns(), 2);
  assert.deepEqual(calls[0].args, { p_detector_version: DETECTOR_VERSION, p_rules_version: DIAGNOSIS_RULES_VERSION,
    p_stale_minutes: T.staleRunMinutes, p_max_attempts: T.maxAttempts });
  assert.deepEqual(await store.claimSiteDays(5), [{ run_id: 'r1', attempts: 1, site_id: SITE, day: '2026-06-10',
    timezone: 'Europe/Stockholm', goal_ids: [] }]);
  assert.deepEqual(calls[1].args, { p_limit: 5, p_detector_version: DETECTOR_VERSION, p_rules_version: DIAGNOSIS_RULES_VERSION,
    p_contract_version: MI_RUN_CONTRACT, p_catch_up_days: T.catchUpDays, p_settle_hours: DETECTOR_SETTLE_HOURS,
    p_stale_minutes: T.staleRunMinutes, p_max_attempts: T.maxAttempts });
  const payload = { anomalies: [], incidents: [], diagnoses: [], quality: { incident_ids: [], rows: [] }, counts: {} };
  await assert.rejects(store.applySiteDay({ ...claim, attempts: 1 }, payload), StaleRunError);
  await assert.rejects(store.applySiteDay(claim, payload), (e) => !(e instanceof StaleRunError) && /mi_apply_site_day: boom/.test(e.message));
  assert.deepEqual(calls.find((c) => c.rpc === 'mi_apply_site_day').args, { p_run_id: 'r1', p_attempt: 1, p_payload: payload });
  await store.failRun(claim, 'bad');
  assert.deepEqual(calls.at(-1).args, { p_run_id: 'r1', p_attempt: 2, p_error: 'bad', p_stale_minutes: T.staleRunMinutes,
    p_max_attempts: T.maxAttempts });
});

test('series: arguments, numeric strings to numbers, 22023 → SeriesError, other errors name the series', async () => {
  const { client, calls } = mockDatabase((op) => {
    if (op.args.p_series === 'sessions') return { data: [
      { day: '2026-06-01', value: '12', denominator: null, coverage: 'measured' },
      { day: '2026-06-02', value: null, denominator: null, coverage: 'not_measured' }], error: null };
    if (op.args.p_series === 'goal_conversions') return { data: null, error: { code: '22023', message: 'unknown goal g9' } };
    return { data: null, error: { code: '57014', message: 'timeout' } };
  });
  const store = new SupabaseStore(client);
  assert.deepEqual(await store.series(SITE, 'sessions', '2026-06-01', '2026-06-02', null), [
    { day: '2026-06-01', value: 12, denominator: null, coverage: 'measured' },
    { day: '2026-06-02', value: null, denominator: null, coverage: 'not_measured' }]);
  assert.deepEqual(calls[0].args, { p_site_id: SITE, p_series: 'sessions', p_from: '2026-06-01', p_to: '2026-06-02', p_subject: null });
  await assert.rejects(store.series(SITE, 'goal_conversions', '2026-06-01', '2026-06-02', { goal_id: 'g9' }),
    (e) => e instanceof SeriesError && e.code === '22023');
  await assert.rejects(store.series(SITE, 'page_views', '2026-06-01', '2026-06-02', null),
    (e) => !(e instanceof SeriesError) && /page_views: timeout/.test(e.message));
});

test('changes and alerts use site-day bounds and site days (Stockholm)', async () => {
  const { client, calls } = mockDatabase((op) => {
    if (op.table === 'site_changes') return { data: [
      { changed_at: '2026-06-10T22:30:00Z', kind: 'setting', setting: 'tracking_mode', source: 'site_change_log' }], error: null };
    if (op.table === 'uptime_alerts') return { data: [
      { id: 'u1', kind: 'down', opened_at: '2026-06-10T21:59:00Z', resolved_at: null }], error: null };
    if (op.table === 'pipeline_alerts') return { data: [
      { id: 'p1', pipeline: 'tracking', opened_at: '2026-06-09T08:00:00Z', resolved_at: '2026-06-11T23:00:00Z' }], error: null };
    if (op.table === 'conversion_alerts') return { data: [
      { id: 'c1', kind: 'goal_silent', subject: 'g1', opened_at: '2026-06-05T08:00:00Z', resolved_at: null }], error: null };
    return { data: [], error: null };
  });
  const store = new SupabaseStore(client);
  assert.deepEqual(await store.changes(SITE, '2026-06-01', '2026-06-11', 'Europe/Stockholm'), [
    { changed_at: '2026-06-10T22:30:00Z', day: '2026-06-11', kind: 'setting', setting: 'tracking_mode', source: 'site_change_log' }]);
  const ch = calls[0];
  assert.deepEqual(ch.conditions.filter((c) => c.column === 'changed_at').map((c) => [c.op, c.value]),
    [['gte', '2026-05-31T22:00:00.000Z'], ['lt', '2026-06-11T22:00:00.000Z']]);
  const alerts = await store.alerts(SITE, '2026-06-01', '2026-06-11', 'Europe/Stockholm');
  assert.deepEqual(alerts, [
    { table: 'uptime_alerts', id: 'u1', kind: 'down', subject: null, opened_day: '2026-06-10', resolved_day: null },
    { table: 'pipeline_alerts', id: 'p1', kind: 'tracking', subject: null, opened_day: '2026-06-09', resolved_day: '2026-06-12' },
    { table: 'conversion_alerts', id: 'c1', kind: 'goal_silent', subject: 'g1', opened_day: '2026-06-05', resolved_day: null }]);
  for (const op of calls.slice(1)) {
    assert.deepEqual(op.conditions.find((c) => c.column === 'opened_at'), { op: 'lt', column: 'opened_at', value: '2026-06-11T22:00:00.000Z' });
    assert.deepEqual(op.filters, [['site_id', SITE]]);
  }
  assert.match(calls.find((c) => c.table === 'pipeline_alerts').columns, /pipeline/);
  assert.match(calls.find((c) => c.table === 'conversion_alerts').columns, /subject/);
});

test('excludedDays: non-partial quality rows of the same target or site-wide, plus the target\'s anomalies, clipped', async () => {
  const { client } = mockDatabase((op) => {
    if (op.table === 'measurement_quality_periods') return { data: [
      { series: 'all', subject: null, day_from: '2026-05-30', day_to: '2026-06-01', status: 'missing' },
      { series: 'form_starts', subject: { form_id: 'a' }, day_from: '2026-06-03', day_to: '2026-06-03', status: 'suspected_fault' },
      { series: 'form_starts', subject: { form_id: 'b' }, day_from: '2026-06-04', day_to: '2026-06-04', status: 'suspected_fault' },
      { series: 'sessions', subject: null, day_from: '2026-06-05', day_to: '2026-06-05', status: 'confirmed_fault' }], error: null };
    if (op.table === 'measurement_anomalies') return { data: [
      { subject: { form_id: 'a' }, day_from: '2026-06-07', day_to: '2026-06-12' },
      { subject: { form_id: 'b' }, day_from: '2026-06-08', day_to: '2026-06-08' }], error: null };
    return { data: [], error: null };
  });
  const store = new SupabaseStore(client);
  const days = await store.excludedDays(SITE, 'form_starts', { form_id: 'a' }, '2026-06-01', '2026-06-10');
  assert.deepEqual([...days].sort(), ['2026-06-01', '2026-06-03', '2026-06-07', '2026-06-08', '2026-06-09', '2026-06-10']);
});

test('open incidents carry their current diagnosis, oldest first; anomalies map p and tests_in_family', async () => {
  const anomaly = { id: 'a1', series: 'sessions', subject: {}, kind: 'drop', method: 'daily', day_from: '2026-06-01',
    day_to: '2026-06-02', observed: '3', expected: { median: '100', low: 80, high: 120 }, score: '-9.5', p: '1e-12',
    tests_in_family: '4', status: 'open', incident_id: 'i1' };
  const { client, calls } = mockDatabase((op) => {
    if (op.table === 'measurement_incidents') return { data: [
      { id: 'i1', day_from: '2026-06-01', day_to: '2026-06-02', status: 'open', headline_cause: 'measurement_fault',
        headline_support: 'moderate', immediate: false, current_diagnosis_id: 'd1' },
      { id: 'i2', day_from: '2026-06-02', day_to: '2026-06-02', status: 'open', headline_cause: 'unknown',
        headline_support: 'none', immediate: false, current_diagnosis_id: null }], error: null };
    if (op.table === 'measurement_incident_diagnoses') return { data: [
      { id: 'd1', seq: 1, rules_version: DIAGNOSIS_RULES_VERSION, headline_cause: 'measurement_fault', hypotheses: [], evidence: [] }], error: null };
    if (op.table === 'measurement_anomalies') return { data: [anomaly], error: null };
    return { data: [], error: null };
  });
  const store = new SupabaseStore(client);
  const inc = await store.openIncidents(SITE);
  assert.deepEqual(inc.map((i) => [i.id, i.current?.id ?? null, i.current?.headline ?? null]),
    [['i1', 'd1', 'measurement_fault'], ['i2', null, null]]);
  assert.deepEqual(calls.find((c) => c.table === 'measurement_incident_diagnoses').conditions, [{ op: 'in', column: 'id', value: ['d1'] }]);
  const [a] = await store.openAnomalies(SITE);
  assert.deepEqual([a.observed, a.expected.median, a.score, a.p, a.tests_in_family], [3, 100, -9.5, 1e-12, 4]);
  const before = calls.length;
  assert.deepEqual(await store.incidentAnomalies([]), []);
  assert.equal(calls.length, before);   // no query for an empty list
  await store.incidentAnomalies(['i1']);
  assert.deepEqual(calls.at(-1).conditions, [{ op: 'in', column: 'incident_id', value: ['i1'] }]);
});

test('topForms and botDays', async () => {
  const { client, calls } = mockDatabase((op) => {
    if (op.rpc === 'mi_top_forms') return { data: [{ form_id: 'a' }, { form_id: 'b' }], error: null };
    if (op.table === 'aggregate_filtered_daily') return { data: [
      { day: '2026-06-02', hits: 5 }, { day: '2026-06-01', hits: 3 }, { day: '2026-06-02', hits: '7' }], error: null };
    return { data: [], error: null };
  });
  const store = new SupabaseStore(client);
  assert.deepEqual(await store.topForms(SITE, '2026-05-14', '2026-06-10', 10), ['a', 'b']);
  assert.deepEqual(calls[0].args, { p_site_id: SITE, p_from: '2026-05-14', p_to: '2026-06-10', p_limit: 10 });
  assert.deepEqual(await store.botDays(SITE, '2026-06-01', '2026-06-02'), [{ day: '2026-06-01', hits: 3 }, { day: '2026-06-02', hits: 12 }]);
});
