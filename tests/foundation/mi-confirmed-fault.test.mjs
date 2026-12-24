// Spec §10: confirmed_fault needs direct evidence (DIRECT_EVIDENCE_RULES). No statistical combination confirms.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../../supabase/functions/_shared/site-time.ts';
import { isDiagnosticEvidence } from '../../supabase/functions/_shared/measurement-intel/evidence.ts';
import { diagnose } from '../../supabase/functions/_shared/measurement-intel/diagnosis.ts';
import { collectEvidence } from '../../supabase/functions/_shared/measurement-intel/collect.ts';
import { qualityRows } from '../../supabase/functions/_shared/measurement-intel/incidents.ts';

const dayN = (i) => addDays('2026-06-01', i);
const PERIOD = { from: dayN(60), to: dayN(62) };
const BAND = { median: 14, low: 0, high: 29 };
const ROW = { id: 'a1', series: 'form_completions', subject: { form_id: 'f1' }, kind: 'zero_while_active', method: 'daily',
  day_from: dayN(60), day_to: dayN(62), observed: 0, expected: BAND, score: -6, p: 1e-9, tests_in_family: 10,
  status: 'open', incident_id: null };
const item = (e) => ({ period: PERIOD, level: 'observed', rulesVersion: 'mi-diagnosis-2', ...e });
const ANOMALY = item({ kind: 'series_anomaly', source: 'measurement_anomalies',
  subject: { metric: 'form_completions', formId: 'f1', collector: 'tracker' }, observed: 0, expected: BAND,
  confidence: 'confirmed', ruleId: 'mi.detector.daily', refs: [{ table: 'measurement_anomalies', id: 'a1' }] });
const STATISTICAL = [
  item({ kind: 'sibling_signal_steady', source: 'form_sessions', subject: { metric: 'form_starts', formId: 'f1' },
    observed: 50, expected: { median: 50, low: 37.5, high: 62.5 }, confidence: 'confirmed', ruleId: 'mi.sibling.window' }),
  item({ kind: 'existing_alert', source: 'pipeline_alerts', subject: { value: 'page_views' }, confidence: 'suspected',
    ruleId: 'mi.alert.overlap', refs: [{ table: 'pipeline_alerts', id: 'p1' }] }),
  item({ kind: 'existing_alert', source: 'conversion_alerts', subject: { value: 'goal_silent' }, confidence: 'suspected',
    ruleId: 'mi.alert.overlap', refs: [{ table: 'conversion_alerts', id: 'c1' }] }),
  item({ kind: 'existing_alert', source: 'conversion_alerts', subject: { value: 'form_zero_completions' },
    confidence: 'suspected', ruleId: 'mi.alert.overlap', refs: [{ table: 'conversion_alerts', id: 'c2' }] }),
  item({ kind: 'external_source_steady', source: 'ga4', subject: { metric: 'form_completions' }, observed: 14,
    expected: BAND, confidence: 'suspected', ruleId: 'mi.external.steady' }),
  item({ kind: 'breakdown_concentration', source: 'form_sessions', subject: { dimension: 'device', value: 'mobile' },
    confidence: 'suspected', ruleId: 'mi.breakdown.concentration' }),
];
const UPTIME = item({ kind: 'existing_alert', source: 'uptime_alerts', subject: { value: 'down' }, confidence: 'confirmed',
  ruleId: 'uptime.down', refs: [{ table: 'uptime_alerts', id: 'u1' }], direct: true });
const numbered = (list) => list.map((e, i) => ({ ...e, id: `e${i + 1}` }));
const statuses = (ev) => qualityRows(diagnose(ev), ev, [ROW]).map((r) => r.status);

test('no combination of statistical evidence confirms a fault', () => {
  let suspected = 0;
  for (let mask = 0; mask < 1 << STATISTICAL.length; mask++) {
    const ev = numbered([ANOMALY, ...STATISTICAL.filter((_, i) => mask & (1 << i))]);
    ev.forEach((e) => assert.ok(isDiagnosticEvidence(e), JSON.stringify(e)));
    const s = statuses(ev);
    assert.ok(!s.includes('confirmed_fault'), `mask ${mask}: ${s}`);
    if (s.includes('suspected_fault')) suspected++;
  }
  assert.ok(suspected > 0, 'the strong statistical cases still give suspected_fault');
});

test('a direct uptime alert confirms; a forged direct flag does not', () => {
  assert.deepEqual(statuses(numbered([ANOMALY, STATISTICAL[0], UPTIME])), ['confirmed_fault']);
  const forgedPipeline = { ...STATISTICAL[1], direct: true };
  const forgedUptime = { ...UPTIME, confidence: 'suspected' };
  for (const forged of [forgedPipeline, forgedUptime]) {
    const ev = numbered([ANOMALY, STATISTICAL[0], forged]);
    assert.equal(isDiagnosticEvidence(ev[2]), false);
    assert.ok(!statuses(ev).includes('confirmed_fault'), JSON.stringify(forged));
  }
});

test('isDiagnosticEvidence rejects direct outside DIRECT_EVIDENCE_RULES, levels and confidence', () => {
  const ok = { ...UPTIME, id: 'e1' };
  assert.equal(isDiagnosticEvidence(ok), true);
  assert.equal(isDiagnosticEvidence({ ...ok, ruleId: 'mi.alert.overlap' }), false);
  assert.equal(isDiagnosticEvidence({ ...ok, ruleId: 'mi.sibling.window' }), false);
  assert.equal(isDiagnosticEvidence({ ...ok, level: 'configuration' }), false);
  assert.equal(isDiagnosticEvidence({ ...ok, level: 'inferred' }), false);
  assert.equal(isDiagnosticEvidence({ ...ok, confidence: 'possible' }), false);
});

test('collectEvidence sets direct only on uptime down and snippet_missing', () => {
  const alerts = [
    { table: 'uptime_alerts', id: 'u1', kind: 'down', subject: null, opened_day: dayN(60), resolved_day: null },
    { table: 'uptime_alerts', id: 'u2', kind: 'snippet_missing', subject: null, opened_day: dayN(60), resolved_day: null },
    { table: 'pipeline_alerts', id: 'p1', kind: 'page_views', subject: null, opened_day: dayN(60), resolved_day: null },
    { table: 'conversion_alerts', id: 'c1', kind: 'form_zero_completions', subject: 'f1', opened_day: dayN(60), resolved_day: null },
  ];
  const ev = collectEvidence({ anomalies: [ROW], series: new Map(), changes: [], alerts, botDays: [] })
    .filter((e) => e.kind === 'existing_alert');
  assert.deepEqual(ev.map((e) => [e.refs[0].id, e.direct]), [['u1', true], ['u2', true], ['p1', undefined], ['c1', undefined]]);
});
