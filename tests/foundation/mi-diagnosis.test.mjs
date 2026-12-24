import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../../supabase/functions/_shared/site-time.ts';
import { diagnose, isImmediate, headlineSupport, diagnosisKey, CAUSES } from '../../supabase/functions/_shared/measurement-intel/diagnosis.ts';

const D = '2026-06-10';
let n = 0;
const ev = (kind, extra = {}) => ({ id: `e${++n}`, kind, source: 'test', subject: {}, period: { from: D, to: D },
  level: 'observed', confidence: 'confirmed', ruleId: 'test', rulesVersion: 'test', ...extra });
const drop = () => ev('series_anomaly', { subject: { metric: 'form_completions' }, observed: 0,
  expected: { median: 20, low: 8, high: 32 } });
const spike = () => ev('series_anomaly', { subject: { metric: 'page_views' }, observed: 900,
  expected: { median: 300, low: 230, high: 370 } });
const steady = (extra = {}) => ev('sibling_signal_steady', { subject: { metric: 'form_starts' }, observed: 50,
  expected: { median: 52, low: 39, high: 65 }, ...extra });
const change = (kind, setting, day) => ev(kind, { subject: { value: setting }, period: { from: day, to: day },
  level: 'configuration' });
const alert = (source, kind) => ev('existing_alert', { source, subject: { value: kind }, refs: [{ table: source, id: 'a1' }] });
const sup = (d, cause) => d.hypotheses.find((h) => h.cause === cause);

test('always five hypotheses; with no support they keep CAUSES order and the headline is unknown', () => {
  const d = diagnose([drop()]);
  assert.deepEqual(d.hypotheses.map((h) => h.cause), [...CAUSES]);
  assert.ok(d.hypotheses.every((h) => h.support === 'none'));
  assert.equal(d.headline, 'unknown');
  assert.equal(d.rulesVersion, 'mi-diagnosis-2');
  assert.equal(headlineSupport(d), 'none');
});

test('a confirmed sibling steady during a drop: measurement fault moderate, real change opposed', () => {
  const s = steady();
  const d = diagnose([drop(), s]);
  assert.equal(sup(d, 'measurement_fault').support, 'moderate');
  assert.deepEqual(sup(d, 'measurement_fault').for, [s.id]);
  assert.deepEqual(sup(d, 'real_change').against, [s.id]);
  assert.equal(d.headline, 'measurement_fault');
  assert.equal(headlineSupport(d), 'moderate');
  assert.equal(d.hypotheses[0].cause, 'measurement_fault');
  assert.equal(sup(diagnose([drop(), steady({ confidence: 'suspected' })]), 'measurement_fault').support, 'weak');
});

test('a sibling that moved the same way: real change moderate, fault opposed', () => {
  const m = ev('sibling_signal_moved', { subject: { metric: 'form_starts' }, observed: 10,
    expected: { median: 20, low: 15, high: 25 } });
  const d = diagnose([drop(), m]);
  assert.equal(sup(d, 'real_change').support, 'moderate');
  assert.deepEqual(sup(d, 'measurement_fault').against, [m.id]);
  assert.equal(d.headline, 'real_change');
});

test('a moved sibling plus a drop spread over every source: real change strong', () => {
  const m = ev('sibling_signal_moved', { observed: 10, expected: { median: 20, low: 15, high: 25 } });
  const d = diagnose([drop(), m, ev('breakdown_spread', { subject: { dimension: 'source' } })]);
  assert.equal(sup(d, 'real_change').support, 'strong');
  assert.equal(d.headline, 'real_change');
});

test('a coverage gap is never a cause by itself', () => {
  const d = diagnose([drop(), ev('coverage_gap', { subject: { collector: 'tracker' }, observed: null })]);
  assert.ok(d.hypotheses.every((h) => h.support === 'none'));
});

test('guard: a tracker version change alone is weak at most', () => {
  const d = diagnose([drop(), change('snippet_version_change', 'snippet_version', D)]);
  assert.equal(sup(d, 'configuration_change').support, 'weak');
  assert.equal(d.headline, 'unknown');
  assert.equal(headlineSupport(d), 'weak');
});

test('a tracker version change with a setting change the same day: configuration change strong', () => {
  const d = diagnose([drop(), change('snippet_version_change', 'snippet_version', D),
    change('setting_change', 'tracking_mode', D)]);
  assert.equal(sup(d, 'configuration_change').support, 'strong');
  assert.equal(d.headline, 'configuration_change');
});

test('guard: a time zone change in the week before is configuration change strong', () => {
  const d = diagnose([drop(), change('setting_change', 'timezone', addDays(D, -5))]);
  assert.equal(sup(d, 'configuration_change').support, 'strong');
  assert.equal(d.headline, 'configuration_change');
});

test('guard: two strong causes give mixed', () => {
  const d = diagnose([drop(), steady(), alert('uptime_alerts', 'down'), change('setting_change', 'tracking_mode', D)]);
  assert.equal(sup(d, 'measurement_fault').support, 'strong');
  assert.equal(sup(d, 'configuration_change').support, 'strong');
  assert.equal(d.headline, 'mixed');
  assert.equal(headlineSupport(d), 'strong');
});

test('guard: external_event comes only from external evidence', () => {
  const moved = ev('external_source_moved', { source: 'ga4', subject: { metric: 'form_completions' }, observed: 2,
    expected: { median: 20, low: 8, high: 32 } });
  let d = diagnose([drop(), moved]);
  assert.equal(sup(d, 'external_event').support, 'moderate');
  assert.deepEqual(sup(d, 'measurement_fault').against, [moved.id]);
  d = diagnose([drop(), ev('external_source_steady', { source: 'ga4', observed: 19, expected: { median: 20, low: 8, high: 32 } })]);
  assert.equal(sup(d, 'external_event').support, 'none');
  assert.equal(sup(d, 'measurement_fault').support, 'weak');
  assert.equal(sup(diagnose([spike()]), 'external_event').support, 'none');
});

test('guard: inferred evidence alone never makes a cause strong', () => {
  const inferred = { level: 'inferred', confidence: 'suspected' };
  const bot = (extra) => ev('bot_signal', { observed: 600, expected: { median: 40, low: 0, high: 80 }, ...extra });
  const conc = (extra) => ev('breakdown_concentration', { subject: { dimension: 'page' }, ...extra });
  let d = diagnose([spike(), bot(inferred), conc(inferred)]);
  assert.equal(sup(d, 'bot_traffic').support, 'moderate');
  d = diagnose([spike(), bot({}), conc({})]);
  assert.equal(sup(d, 'bot_traffic').support, 'strong');
  assert.equal(d.headline, 'bot_traffic');
});

test('guard: one page alone is weak at most', () => {
  let d = diagnose([spike(), ev('breakdown_concentration', { subject: { dimension: 'page' } })]);
  assert.equal(sup(d, 'bot_traffic').support, 'weak');
  d = diagnose([spike(), ev('bot_signal', { observed: 600, expected: { median: 40, low: 0, high: 80 } })]);
  assert.equal(sup(d, 'bot_traffic').support, 'moderate');
});

test('a setting change counts the day before (strong) and in the week before (moderate), not earlier', () => {
  const at = (day) => sup(diagnose([drop(), change('setting_change', 'tracking_mode', day)]), 'configuration_change').support;
  assert.equal(at(addDays(D, -1)), 'strong');
  assert.equal(at(addDays(D, -5)), 'moderate');
  assert.equal(at(addDays(D, -10)), 'none');
});

test('isImmediate: a strong fault, or an uptime down/snippet_missing, pipeline stopped, goal_silent or form_zero_completions alert', () => {
  let e = [drop(), steady(), ev('breakdown_concentration', { subject: { dimension: 'page' } }),
    ev('external_source_steady', { source: 'ga4', observed: 19, expected: { median: 20, low: 8, high: 32 } })];
  let d = diagnose(e);
  assert.equal(sup(d, 'measurement_fault').support, 'strong');
  assert.equal(isImmediate(d, e), true, 'strong fault without any alert');
  for (const [table, kind, want] of [
    ['uptime_alerts', 'down', true], ['uptime_alerts', 'snippet_missing', true],
    ['pipeline_alerts', 'page_views', true], ['pipeline_alerts', 'aggregate_never', false],
    ['conversion_alerts', 'goal_silent', true], ['conversion_alerts', 'form_zero_completions', true],
    ['conversion_alerts', 'form_abandon_spike', false],
  ]) {
    e = [spike(), alert(table, kind)];
    assert.equal(isImmediate(diagnose(e), e), want, `${table}/${kind}`);
  }
  e = [drop(), alert('conversion_alerts', 'form_abandon_spike')];
  d = diagnose(e);
  assert.equal(sup(d, 'measurement_fault').support, 'weak');
  assert.equal(isImmediate(d, e), false);
});

test('diagnosisKey: equal after a jsonb round trip, different when support or evidence changes', () => {
  const e = [drop(), steady()];
  const d = diagnose(e);
  const k = diagnosisKey({ ...d, evidence: e });
  // jsonb sorts object keys; build a copy with reversed key order.
  const reorder = (v) => Array.isArray(v) ? v.map(reorder)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).reverse().map(([a, b]) => [a, reorder(b)])) : v;
  assert.equal(diagnosisKey(reorder({ ...d, evidence: e })), k);
  const weaker = diagnose([drop(), steady({ confidence: 'suspected' })]);
  assert.notEqual(diagnosisKey({ ...weaker, evidence: e }), k);
  assert.notEqual(diagnosisKey({ ...d, evidence: [...e, alert('uptime_alerts', 'down')] }), k);
  assert.notEqual(diagnosisKey({ ...d, rulesVersion: 'mi-diagnosis-3', evidence: e }), k);
});
