// Measurement Intelligence pure types (spec 2026-12-16 §6, §7.1, §8.1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EVIDENCE_KINDS, isDiagnosticEvidence } from '../../supabase/functions/_shared/measurement-intel/evidence.ts';
import { SERIES, SERIES_KEYS, CHANGE_SERIES, MATERIAL_SETTINGS, seriesForChange } from '../../supabase/functions/_shared/measurement-intel/series.ts';

const ok = {
  id: 'e1', kind: 'series_anomaly', source: 'form_sessions', subject: { metric: 'form_completions', formId: 'contact' },
  period: { from: '2026-12-01', to: '2026-12-07' }, observed: 0, expected: { median: 12, low: 5, high: 19 },
  level: 'observed', confidence: 'confirmed', ruleId: 'series.zero_while_active', rulesVersion: '1',
  refs: [{ table: 'measurement_anomalies', id: 'x' }],
};

test('the evidence kinds are the 15 in spec §6', () => {
  assert.deepEqual([...EVIDENCE_KINDS].sort(), [
    'bot_signal', 'breakdown_concentration', 'breakdown_spread', 'coverage_gap', 'existing_alert',
    'external_source_moved', 'external_source_steady', 'health_check', 'import_run', 'series_anomaly',
    'setting_change', 'sibling_signal_moved', 'sibling_signal_steady', 'snippet_version_change',
    'tracking_check_finding',
  ]);
});

test('isDiagnosticEvidence accepts a full item and a minimal one', () => {
  assert.equal(isDiagnosticEvidence(ok), true);
  const { observed, expected, refs, ...minimal } = ok;
  assert.equal(isDiagnosticEvidence(minimal), true);
  assert.equal(isDiagnosticEvidence({ ...ok, observed: null, expected: null }), true, 'null = not measured');
});

test('isDiagnosticEvidence rejects malformed items', () => {
  const bad = [
    null, 'e1', { ...ok, id: 'x1' }, { ...ok, id: 'e' }, { ...ok, kind: 'campaign' }, { ...ok, source: '' },
    { ...ok, subject: { metric: 3 } }, { ...ok, subject: { email: 'a' } }, { ...ok, subject: [] },
    { ...ok, period: { from: '2026-12-08', to: '2026-12-07' } }, { ...ok, period: { from: '2026-02-30', to: '2026-03-01' } },
    { ...ok, period: { from: '2026-12-01T00:00:00Z', to: '2026-12-07' } }, { ...ok, observed: '0' },
    { ...ok, observed: Number.NaN }, { ...ok, expected: { median: 1, low: 3, high: 2 } }, { ...ok, level: 'guess' },
    { ...ok, confidence: 'certain' }, { ...ok, ruleId: '' }, { ...ok, rulesVersion: 1 },
    { ...ok, refs: [{ table: 't' }] },
  ];
  for (const b of bad) assert.equal(isDiagnosticEvidence(b), false, JSON.stringify(b));
});

test('inferred evidence is never confirmed', () => {
  assert.equal(isDiagnosticEvidence({ ...ok, level: 'inferred', confidence: 'confirmed' }), false);
  assert.equal(isDiagnosticEvidence({ ...ok, level: 'inferred', confidence: 'suspected' }), true);
});

test('the series catalogue matches spec §7.1', () => {
  assert.deepEqual([...SERIES_KEYS].sort(), [
    'aggregate_visits', 'analytics_accept_rate', 'consent_choices', 'form_completion_rate', 'form_completions',
    'form_starts', 'goal_conversions', 'page_views', 'server_hits', 'sessions',
  ]);
  assert.deepEqual(SERIES_KEYS.filter((k) => SERIES[k].rate).sort(), ['analytics_accept_rate', 'form_completion_rate']);
  assert.equal(SERIES.goal_conversions.subject, 'goal_id');
  for (const k of ['form_starts', 'form_completions', 'form_completion_rate']) assert.equal(SERIES[k].subject, 'form_id');
  for (const k of ['form_starts', 'form_completions', 'form_completion_rate', 'goal_conversions']) {
    assert.deepEqual(SERIES[k].modes, ['full'], `${k} is full mode only`);
  }
});

test('every change maps to known series; unknown settings map to none', () => {
  for (const [setting, v] of Object.entries(CHANGE_SERIES)) {
    if (v === 'all') continue;
    for (const s of v) assert.ok(SERIES_KEYS.includes(s), `${setting} → ${s}`);
  }
  assert.deepEqual(seriesForChange('timezone'), SERIES_KEYS);
  assert.deepEqual(seriesForChange('conversion_goals'), ['goal_conversions']);
  assert.ok(seriesForChange('support_gpc').includes('analytics_accept_rate'));
  assert.deepEqual(seriesForChange('anonymize_ip'), []);
  assert.deepEqual(seriesForChange('no_such_setting'), []);
});

test('every series names its collector', () => {
  const want = {
    sessions: 'tracker', page_views: 'tracker', form_starts: 'tracker', form_completions: 'tracker',
    form_completion_rate: 'tracker', goal_conversions: 'tracker', aggregate_visits: 'aggregate_beacon',
    consent_choices: 'banner', analytics_accept_rate: 'banner', server_hits: 'server_adapter',
  };
  assert.deepEqual(Object.fromEntries(Object.entries(SERIES).map(([k, d]) => [k, d.collector])), want);
});

test('material settings are known changes that move at least one series', () => {
  assert.deepEqual([...MATERIAL_SETTINGS].sort(), ['aggregate_measurement', 'consent_cmp', 'consent_setup',
    'conversion_goals', 'cookie_consent_enabled', 'cookiefree_method', 'cookiefree_mode', 'session_timeout_minutes',
    'timezone', 'tracking_mode']);
  for (const s of MATERIAL_SETTINGS) {
    assert.ok(Object.hasOwn(CHANGE_SERIES, s), `${s} is in CHANGE_SERIES`);
    const v = CHANGE_SERIES[s];
    assert.ok(v === 'all' || v.length > 0, `${s} moves a series`);
  }
});
