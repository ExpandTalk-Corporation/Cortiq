import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../../supabase/functions/_shared/site-time.ts';
import { isDiagnosticEvidence } from '../../supabase/functions/_shared/measurement-intel/evidence.ts';
import { diagnose } from '../../supabase/functions/_shared/measurement-intel/diagnosis.ts';
import { collectEvidence, refKeys, targetKey, siblingSubject, changeRef, SIBLINGS }
  from '../../supabase/functions/_shared/measurement-intel/collect.ts';
import { related, chooseIncident, qualityRows, incidentResolved }
  from '../../supabase/functions/_shared/measurement-intel/incidents.ts';

const DAY0 = '2026-06-01';
const pts = (values) => values.map((v, i) => ({ day: addDays(DAY0, i), value: v, denominator: null,
  coverage: v === null ? 'not_measured' : 'measured' }));
const dayN = (i) => addDays(DAY0, i);
const flat = (n, v) => Array.from({ length: n }, () => v);
const A = (extra = {}) => ({ id: 'a1', series: 'form_completions', subject: { form_id: 'f1' }, kind: 'zero_while_active',
  method: 'weekly_poisson', day_from: dayN(60), day_to: dayN(62), observed: 0,
  expected: { median: 14, low: 0, high: 29 }, score: -3.7, p: 0.0001, tests_in_family: 10,
  status: 'open', incident_id: null, ...extra });
const STARTS = targetKey('form_starts', { form_id: 'f1' });
const input = (sib, extra = {}) => ({ anomalies: [A()], series: new Map(sib ? [[STARTS, pts(sib)]] : []),
  changes: [], alerts: [], botDays: [], ...extra });
const of = (ev, kind) => ev.filter((e) => e.kind === kind);
const change = (i, setting, kind = 'setting', source = 'site_change_log') =>
  ({ changed_at: `${dayN(i)}T10:00:00+00:00`, day: dayN(i), kind, setting, source });
const alert = (table, id, kind, opened, resolved = null, subject = null) =>
  ({ table, id, kind, subject, opened_day: dayN(opened), resolved_day: resolved === null ? null : dayN(resolved) });

/** An open incident holding `members`, with its current evidence, plus the grouping context for it. */
function incident(members, evidence = [], extra = {}) {
  const inc = { id: 'i1', day_from: dayN(60), day_to: dayN(62), status: 'open', headline_cause: 'unknown',
    headline_support: 'none', immediate: false, current: null, ...extra };
  const ctx = { anomalies: new Map([[inc.id, members]]), evidence: new Map([[inc.id, evidence]]) };
  return { inc, ctx };
}
const own = (a, extra = {}) => collectEvidence({ anomalies: [a], series: new Map(), changes: [], alerts: [], botDays: [], ...extra });

test('targetKey, sibling subjects and the sibling table', () => {
  assert.equal(targetKey('page_views'), 'page_views||');
  assert.equal(targetKey('goal_conversions', { goal_id: 'g1' }), 'goal_conversions||g1');
  assert.deepEqual(siblingSubject('form_starts', A()), { form_id: 'f1' });
  assert.deepEqual(siblingSubject('page_views', A({ series: 'goal_conversions', subject: { goal_id: 'g1' } })), {});
  assert.deepEqual(SIBLINGS.server_hits, []);
  assert.equal(changeRef(change(5, 'timezone')), `site_change_log:timezone:${dayN(5)}T10:00:00+00:00`);
});

test('the anomaly becomes series_anomaly evidence with its collector; p stays on the row', () => {
  const [e] = collectEvidence(input(null));
  assert.equal(e.id, 'e1');
  assert.equal(e.kind, 'series_anomaly');
  assert.deepEqual(e.subject, { metric: 'form_completions', formId: 'f1', collector: 'tracker' });
  assert.deepEqual(e.period, { from: dayN(60), to: dayN(62) });
  assert.deepEqual(e.expected, { median: 14, low: 0, high: 29 });
  assert.equal(e.ruleId, 'mi.detector.weekly_poisson');
  assert.deepEqual(e.refs, [{ table: 'measurement_anomalies', id: 'a1' }]);
  assert.equal(e.confidence, 'confirmed');
  assert.equal('p' in e || 'p' in e.expected, false);
  assert.equal(e.direct, undefined);
  assert.ok(isDiagnosticEvidence(e));
});

test('siblings: steady, moved, or nothing in between', () => {
  const [s] = of(collectEvidence(input(flat(70, 50))), 'sibling_signal_steady');
  assert.equal(s.confidence, 'confirmed');
  assert.equal(s.observed, 50);
  assert.deepEqual(s.expected, { median: 50, low: 37.5, high: 62.5 });
  assert.deepEqual(s.subject, { metric: 'form_starts', formId: 'f1' });
  const moved = [...flat(60, 50), ...flat(10, 10)];
  assert.equal(of(collectEvidence(input(moved)), 'sibling_signal_moved').length, 1);
  const between = [...flat(60, 50), ...flat(10, 35)];
  const ev = collectEvidence(input(between));
  assert.equal(of(ev, 'sibling_signal_steady').length + of(ev, 'sibling_signal_moved').length, 0);
});

test('siblings: one that fell weeks ago and stayed down is not steady', () => {
  const shifted = [...flat(45, 50), ...flat(25, 30)];          // fell on day 45, the anomaly starts on day 60
  const ev = collectEvidence(input(shifted));
  assert.equal(of(ev, 'sibling_signal_steady').length, 0);
  const excluded = new Map([[STARTS, new Set(Array.from({ length: 15 }, (_, i) => dayN(45 + i)))]]);
  assert.equal(of(collectEvidence(input(shifted, { excluded })), 'sibling_signal_moved').length, 1, 'known disturbed days are not the reference');
});

test('siblings: a gap in the period makes it suspected; thin history gives nothing', () => {
  const gap = flat(70, 50);
  gap[61] = null;
  assert.equal(of(collectEvidence(input(gap)), 'sibling_signal_steady')[0].confidence, 'suspected');
  const thin = [...flat(50, null), ...flat(20, 50)];   // 10 measured days before day 60
  assert.equal(collectEvidence(input(thin)).length, 1);
});

test('coverage gaps: one per collector over the targets and their siblings, unknown included', () => {
  const starts = pts(flat(70, 50));
  starts[61] = { ...starts[61], value: null, coverage: 'not_measured' };
  const own = pts([...flat(60, 14), 0, 0, 0]);
  own[60] = { ...own[60], value: null, coverage: 'unknown' };
  const series = new Map([[STARTS, starts], [targetKey('form_completions', { form_id: 'f1' }), own]]);
  const gaps = of(collectEvidence({ ...input(null), series }), 'coverage_gap');
  assert.equal(gaps.length, 1, 'both series are tracker: one item');
  assert.deepEqual(gaps[0].subject, { collector: 'tracker' });
  assert.deepEqual(gaps[0].period, { from: dayN(60), to: dayN(61) });
  assert.equal(gaps[0].observed, null);
  assert.equal(gaps[0].source, 'get_measurement_series');
  assert.equal(gaps[0].ruleId, 'mi.coverage.gap');
  assert.equal(gaps[0].confidence, 'suspected');
  assert.ok(isDiagnosticEvidence(gaps[0]));
  assert.equal(of(collectEvidence(input(flat(70, 50))), 'coverage_gap').length, 0, 'fully measured');
  assert.equal(of(collectEvidence(input(null)), 'coverage_gap').length, 0, 'not loaded says nothing');
});

test('changes: in the window and able to move the series', () => {
  const ev = collectEvidence(input(null, { changes: [
    change(55, 'tracking_mode'),                              // from−5, moves form series → in
    change(50, 'tracking_mode'),                              // from−10 → out
    change(61, 'ga4', 'import_run', 'external_import_runs'),  // GA4 import maps to no series → out
    change(61, 'anonymize_ip'),                               // recorded, never a cause → out
    change(61, 'snippet_version', 'snippet_version', 'site_uptime'),
  ] }));
  const s = of(ev, 'setting_change');
  assert.equal(s.length, 1);
  assert.deepEqual(s[0].subject, { value: 'tracking_mode' });
  assert.deepEqual(s[0].period, { from: dayN(55), to: dayN(55) });
  assert.equal(s[0].level, 'configuration');
  assert.deepEqual(s[0].refs, [{ table: 'site_changes', id: `site_change_log:tracking_mode:${dayN(55)}T10:00:00+00:00` }]);
  assert.equal(of(ev, 'snippet_version_change').length, 1);
  assert.equal(of(ev, 'import_run').length, 0);
});

test('alerts: overlapping only; uptime is direct, pipeline is site-wide, conversion must name the form', () => {
  const ev = collectEvidence(input(null, { alerts: [
    alert('uptime_alerts', 'u1', 'down', 61),
    alert('uptime_alerts', 'u2', 'snippet_missing', 60, 61),
    alert('pipeline_alerts', 'p1', 'page_views', 50, 58),       // over before day 60 → out
    alert('pipeline_alerts', 'p2', 'page_views', 59),
    alert('conversion_alerts', 'c1', 'form_zero_completions', 62, null, 'f1'),
    alert('conversion_alerts', 'c2', 'form_zero_completions', 62, null, 'f2'),
  ] }));
  const al = of(ev, 'existing_alert');
  assert.deepEqual(al.map((e) => e.refs[0].id), ['u1', 'u2', 'p2', 'c1']);
  const [u1, u2, p2, c1] = al;
  assert.deepEqual([u1.ruleId, u1.confidence, u1.direct], ['uptime.down', 'confirmed', true]);
  assert.deepEqual(u1.subject, { value: 'down' });
  assert.deepEqual(u1.period, { from: dayN(61), to: dayN(62) });
  assert.deepEqual(u2.subject, { value: 'snippet_missing', collector: 'tracker' });
  assert.equal(u2.direct, true);
  assert.deepEqual([p2.ruleId, p2.confidence, p2.direct], ['mi.alert.overlap', 'suspected', undefined]);
  assert.deepEqual(c1.subject, { value: 'form_zero_completions' });
  assert.equal(c1.direct, undefined);
  al.forEach((e) => assert.ok(isDiagnosticEvidence(e), JSON.stringify(e)));
});

test('bot signal: a filtered-hit peak above twice the usual and at least 20', () => {
  const days = (peak) => [...Array.from({ length: 60 }, (_, i) => ({ day: dayN(i), hits: 10 })), { day: dayN(61), hits: peak }];
  const [b] = of(collectEvidence(input(null, { botDays: days(100) })), 'bot_signal');
  assert.equal(b.observed, 100);
  assert.deepEqual(b.expected, { median: 10, low: 0, high: 20 });
  assert.equal(b.confidence, 'suspected');
  assert.equal(of(collectEvidence(input(null, { botDays: days(19) })), 'bot_signal').length, 0);
});

test('every collected item passes the evidence shape check, ids in order', () => {
  const ev = collectEvidence(input(flat(70, 50), {
    changes: [change(61, 'timezone')],
    alerts: [alert('uptime_alerts', 'u1', 'down', 61, 62)],
    botDays: [{ day: dayN(61), hits: 90 }],
  }));
  assert.ok(ev.length >= 5);
  ev.forEach((e, i) => { assert.equal(e.id, `e${i + 1}`); assert.ok(isDiagnosticEvidence(e), JSON.stringify(e)); });
  assert.ok(refKeys(ev).has('uptime_alerts:u1'));
  assert.ok(refKeys(ev).has('measurement_anomalies:a1'));
});

test('time overlap alone never groups; a site-wide alert attaches to both', () => {
  const alerts = [alert('uptime_alerts', 'u1', 'snippet_missing', 60)];
  const spike = A({ id: 'a1', series: 'page_views', subject: {}, kind: 'spike', method: 'daily', day_from: dayN(60),
    day_to: dayN(60), observed: 900, expected: { median: 300, low: 230, high: 370 } });
  const drop = A({ id: 'a2', day_from: dayN(60), day_to: dayN(60) });
  const evSpike = own(spike, { alerts });
  const evDrop = own(drop, { alerts });
  const { inc, ctx } = incident([spike], evSpike, { day_from: dayN(60), day_to: dayN(60) });
  assert.equal(related(inc, drop, evDrop, ctx), false);
  assert.equal(chooseIncident([inc], drop, evDrop, ctx), null, 'a second incident');
  for (const ev of [evSpike, evDrop]) assert.ok(refKeys(ev).has('uptime_alerts:u1'), 'the alert is evidence in both');
});

test('related: same target, a sibling of the same form, or a shared change', () => {
  const starts = A({ id: 'a0', series: 'form_starts' });
  const { inc, ctx } = incident([starts]);
  assert.equal(related(inc, A(), own(A()), ctx), true, 'starts and completions of one form');
  const other = A({ id: 'a2', subject: { form_id: 'f2' } });
  assert.equal(related(inc, other, own(other), ctx), false, 'another form is not a sibling');
  const same = A({ id: 'a3', series: 'form_starts', day_from: dayN(63), day_to: dayN(63) });
  assert.equal(related(inc, same, own(same), ctx), true, 'same target, touching day');
  const late = A({ id: 'a4', series: 'form_starts', day_from: dayN(64), day_to: dayN(64) });
  assert.equal(related(inc, late, own(late), ctx), false, 'two days after: outside ±1 day');

  const server = A({ id: 's1', series: 'server_hits', subject: {}, kind: 'drop', method: 'daily' });
  const tz = [change(60, 'timezone')];
  const two = incident([A()], own(A(), { changes: tz }));
  assert.equal(related(two.inc, server, own(server), two.ctx), false, 'different collector, no shared ref');
  assert.equal(related(two.inc, server, own(server, { changes: tz }), two.ctx), true, 'two series citing one change');
});

test('related: a coverage gap on a shared collector; the oldest related incident wins', () => {
  const sessions = A({ id: 'a0', series: 'sessions', subject: {}, kind: 'drop', method: 'daily' });
  const gap = [{ id: 'e9', kind: 'coverage_gap', source: 'get_measurement_series', subject: { collector: 'tracker' },
    period: { from: dayN(61), to: dayN(61) }, observed: null, level: 'observed', confidence: 'suspected',
    ruleId: 'mi.coverage.gap', rulesVersion: 'mi-diagnosis-2' }];
  const { inc, ctx } = incident([sessions], gap);
  assert.equal(related(inc, A(), own(A()), ctx), true, 'tracker gap, both tracker');
  const server = A({ id: 's1', series: 'server_hits', subject: {}, kind: 'drop', method: 'daily' });
  assert.equal(related(inc, server, own(server), ctx), false, 'server adapter does not share the tracker gap');

  const older = { ...inc, id: 'i0' };
  ctx.anomalies.set('i0', [sessions]);
  ctx.evidence.set('i0', gap);
  assert.equal(chooseIncident([older, inc], A(), own(A()), ctx).id, 'i0');
});

test('related: a breakdown concentration on the same value and direction', () => {
  const ev = (dir, id) => [
    { id: 'e1', kind: 'series_anomaly', source: 'measurement_anomalies', subject: { metric: 'page_views' },
      period: { from: dayN(60), to: dayN(60) }, observed: dir > 0 ? 900 : 10, expected: { median: 300, low: 230, high: 370 },
      level: 'observed', confidence: 'confirmed', ruleId: 'mi.detector.daily', rulesVersion: 'mi-diagnosis-2',
      refs: [{ table: 'measurement_anomalies', id }] },
    { id: 'e2', kind: 'breakdown_concentration', source: 'page_views', subject: { dimension: 'path', value: '/checkout' },
      period: { from: dayN(60), to: dayN(60) }, level: 'observed', confidence: 'suspected',
      ruleId: 'mi.breakdown.concentration', rulesVersion: 'mi-diagnosis-2' },
  ];
  const pv = A({ id: 'a0', series: 'page_views', subject: {}, kind: 'spike', method: 'daily' });
  const { inc, ctx } = incident([pv], ev(1, 'a0'));
  const server = A({ id: 's1', series: 'server_hits', subject: {}, kind: 'spike', method: 'daily' });
  assert.equal(related(inc, server, ev(1, 's1'), ctx), true);
  assert.equal(related(inc, server, ev(-1, 's1'), ctx), false, 'opposite direction');
});

test('qualityRows: suspected without direct evidence, confirmed with it; material switches are partial days', () => {
  const zeros = new Map([[STARTS, pts(flat(70, 50))]]);
  let ev = collectEvidence({ ...input(null), series: zeros });
  let d = diagnose(ev);
  assert.equal(d.headline, 'measurement_fault');
  assert.deepEqual(qualityRows(d, ev, [A()]), [{ series: 'form_completions', subject: { form_id: 'f1' },
    day_from: dayN(60), day_to: dayN(62), status: 'suspected_fault', basis: 'diagnosis' }]);
  ev = collectEvidence({ ...input(null), series: zeros, alerts: [alert('uptime_alerts', 'u1', 'down', 61)] });
  assert.equal(qualityRows(diagnose(ev), ev, [A()])[0].status, 'confirmed_fault');
  const gap = flat(70, 50); gap[61] = null;                  // suspected sibling → weak fault → no fault row
  ev = collectEvidence(input(gap));
  assert.deepEqual(qualityRows(diagnose(ev), ev, [A()]), []);
  for (const setting of ['timezone', 'tracking_mode', 'aggregate_measurement']) {
    const a = setting === 'aggregate_measurement' ? A({ series: 'aggregate_visits', subject: {} }) : A();
    ev = collectEvidence({ ...input(null), anomalies: [a], changes: [change(58, setting)] });
    assert.deepEqual(qualityRows(diagnose(ev), ev, [a]).filter((r) => r.basis === 'coverage'),
      [{ series: 'all', subject: {}, day_from: dayN(58), day_to: dayN(58), status: 'partial', basis: 'coverage' }], setting);
  }
});

test('incidentResolved: every anomaly resolved and every attached alert resolved by then', () => {
  const done = A({ status: 'resolved' });
  assert.equal(incidentResolved([], [], dayN(70)), false);
  assert.equal(incidentResolved([done, A({ id: 'a2' })], [], dayN(70)), false);
  assert.equal(incidentResolved([done], [], dayN(70)), true);
  assert.equal(incidentResolved([done], [alert('uptime_alerts', 'u1', 'snippet_missing', 60)], dayN(70)), false);
  assert.equal(incidentResolved([done], [alert('uptime_alerts', 'u1', 'snippet_missing', 60, 71)], dayN(70)), false,
    'resolved after the evaluated day');
  assert.equal(incidentResolved([done], [alert('uptime_alerts', 'u1', 'snippet_missing', 60, 65)], dayN(70)), true);
});
