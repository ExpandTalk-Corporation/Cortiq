// Backtest smoke test on the synthetic fixture (spec §14.1, §17): splits, a clean history, every scenario class with
// its expected headline, the §14.3 gate metrics, natural variation, no look-ahead, and the export's refusals.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { syntheticSite } from '../measurement-intel/fixtures/synthetic.mjs';
import { SCENARIOS, gateMetrics, injectFault, replay, resampleWeeks, runBacktest, splitDays }
  from '../../scripts/measurement-intel/backtest.mjs';
import { addDays } from '../../supabase/functions/_shared/site-time.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const EXPORT = path.join(REPO, 'scripts/measurement-intel/export-series.mjs');
const SITE = '11111111-1111-4111-8111-111111111111';
const STABLE = '2026-02-16';   // fixture start + 6 weeks: the same-weekday baseline applies from here
const DEV = await runBacktest(syntheticSite(), { split: 'dev' });
const overlapping = (run) => run.result.incidents.filter((i) => i.day_from <= run.label.to && i.day_to >= run.label.from);
const ofClass = (cls) => DEV.runs.filter((r) => r.cls === cls);

test('the fixture is deterministic', () => {
  assert.deepEqual(syntheticSite(), syntheticSite());
  assert.equal(syntheticSite().series['sessions||'].length, 200);
});

test('splitDays: 60/20/20 of the measured days by time, one seed per split', () => {
  assert.deepEqual(splitDays(syntheticSite()), {
    dev: { from: '2026-01-05', to: '2026-05-04', seed: 1 },
    validation: { from: '2026-05-05', to: '2026-06-13', seed: 2 },
    test: { from: '2026-06-14', to: '2026-07-23', seed: 3 },
  });
  assert.equal(splitDays(syntheticSite(), 10).test.seed, 13);
});

test('a clean synthetic history opens nothing once the same-weekday baseline exists', async () => {
  const data = syntheticSite();
  const result = await replay(data, { from: STABLE });
  assert.equal(result.to, data.to);
  assert.equal(result.evaluated, 158, 'every day from STABLE to the last day, once');
  assert.equal(result.incidents.length, 0);
  assert.equal(result.anomalies, 0);
});

test('known limitation: the 28-day fallback may flag weekend days before six same-weekday weeks exist', async () => {
  // Pinned so a baseline change is a visible decision; the PR 4 gate reads it from real data (spec §7.3).
  const result = await replay(syntheticSite());
  assert.equal(result.from, '2026-02-02', 'the default starts after fallbackDays of history');
  assert.equal(result.evaluated, 172);
  for (const i of result.incidents) {
    assert.ok(i.day_to < STABLE, `${i.day_from} is inside the fallback period`);
    assert.ok([0, 6].includes(new Date(`${i.day_from}T00:00:00Z`).getUTCDay()), `${i.day_from} is a weekend day`);
  }
});

test('every scenario ran on the dev split', () => {
  assert.deepEqual(DEV.skipped, []);
  assert.deepEqual(DEV.runs.map((r) => r.scenario), Object.keys(SCENARIOS));
  for (const r of DEV.runs) {
    assert.ok(r.day >= '2026-02-23' && r.day <= DEV.range.to, `${r.scenario} on ${r.day} inside dev after the baseline`);
  }
  assert.deepEqual(DEV.versions, { detector: 'mi-detector-2', rules: 'mi-diagnosis-2' });
});

test('technical faults are detected; form_zero and consent_halved are headlined measurement_fault or mixed', () => {
  assert.deepEqual(ofClass('technical').map((r) => r.scenario), ['form_zero', 'consent_halved', 'goal_double']);
  for (const r of ofClass('technical')) {
    const hits = overlapping(r);
    assert.ok(hits.length > 0, `${r.scenario} on ${r.day} detected`);
    const expect = SCENARIOS[r.scenario].expect;
    if (expect) assert.ok(hits.some((i) => expect.includes(i.headline)), `${r.scenario}: ${hits.map((i) => i.headline)}`);
  }
});

test('real changes are never headlined a fault, a bot or mixed, and never confirm a fault', () => {
  assert.equal(ofClass('real').length, 4);
  for (const r of ofClass('real')) {
    for (const i of r.result.incidents) {
      assert.ok(!['measurement_fault', 'bot_traffic', 'mixed'].includes(i.headline), `${r.scenario}: ${i.headline} ${i.day_from}`);
      assert.equal(i.confirmedFault, false, `${r.scenario}: ${i.id}`);
    }
  }
});

test('a bot burst is headlined bot_traffic or opens nothing', () => {
  const [r] = ofClass('bot');
  for (const i of overlapping(r)) assert.equal(i.headline, 'bot_traffic', `${i.day_from}`);
});

test('a configuration change: configuration_change inside the window, no false alarm after it', () => {
  assert.deepEqual(ofClass('config').map((r) => r.scenario), ['tracking_mode', 'goal_edited', 'timezone']);
  for (const r of ofClass('config')) {
    const c = r.day;
    assert.ok(overlapping(r).some((i) => ['configuration_change', 'mixed'].includes(i.headline)),
      `${r.scenario}: ${overlapping(r).map((i) => i.headline)}`);
    for (const i of r.result.incidents) {
      assert.ok(!(i.day_from >= addDays(c, 7) && i.day_from <= addDays(c, 13)), `${r.scenario}: opened ${i.day_from}`);
      assert.ok(!(i.headline === 'measurement_fault' && i.day_from >= addDays(c, 7)), `${r.scenario}: fault ${i.day_from}`);
    }
  }
});

test('gate metrics on the dev split', () => {
  const m = gateMetrics(DEV);
  assert.equal(m.pass.recall, true, `recall ${m.recallTechnical}`);
  assert.equal(m.pass.noFalseConfirmed, true, `false confirmed ${m.falseConfirmedFault}`);
  assert.equal(m.pass.realChange, true, `real change as fault ${m.realChangeAsFault}`);
  for (const k of ['recallTechnical', 'realChangeAsFault', 'falseConfirmedFault', 'immediatePer30Days', 'digestDaysPerWeek', 'falseAlarms']) {
    assert.equal(typeof m[k], 'number', k);
  }
  assert.ok(m.precision === null || (m.precision >= 0 && m.precision <= 1));
  assert.deepEqual(Object.keys(m.ttd).sort(), Object.keys(SCENARIOS).sort());
  assert.deepEqual(Object.keys(m.pass).sort(), ['emailBudget', 'noFalseConfirmed', 'precision', 'realChange', 'recall']);
});

test('injections touch measured points only, never mutate the input, and skip what the site lacks', () => {
  const data = syntheticSite();
  const s = data.series['sessions||'];
  s[100] = { day: s[100].day, value: null, denominator: null, coverage: 'not_measured' };
  const day = s[100].day;
  const before = structuredClone(data);
  const { data: out, label } = injectFault(data, { kind: 'traffic_down_40', day });
  assert.equal(out.series['sessions||'][100].coverage, 'not_measured');
  assert.equal(out.series['sessions||'][100].value, null);
  assert.equal(out.series['sessions||'][101].value, Math.round(s[101].value * 0.6));
  assert.equal(out.series['sessions||'][150].value, Math.round(s[150].value * 0.6), 'sustained to the end');
  assert.equal(out.series['server_hits||'][101].value, data.series['server_hits||'][101].value, 'server hits are not traffic');
  assert.equal(out.series['analytics_accept_rate||'][101].denominator,
    Math.round(data.series['analytics_accept_rate||'][101].denominator * 0.6), 'a rate scales both parts');
  assert.deepEqual(label, { name: 'inject:traffic_down_40', from: day, to: addDays(day, 13) });
  assert.deepEqual(data, before, 'the input is not mutated');
  const cfg = injectFault(syntheticSite(), { kind: 'tracking_mode', day });
  assert.deepEqual(cfg.data.changes.map((c) => [c.day, c.setting, c.kind, c.source]), [[day, 'tracking_mode', 'setting', 'site_change_log']]);
  assert.equal(injectFault({ ...syntheticSite(), forms: [] }, { kind: 'form_zero', day }).skipped, 'no form');
  assert.throws(() => injectFault(syntheticSite(), { kind: 'nope', day }), /unknown scenario/);
});

test('resampleWeeks keeps whole weeks on their weekdays, is deterministic and drops changes and alerts', () => {
  const data = { ...syntheticSite(),
    changes: [{ changed_at: '2026-03-02T09:00:00.000Z', day: '2026-03-02', kind: 'setting', setting: 'timezone', source: 'site_change_log' }],
    alerts: [{ table: 'uptime_alerts', id: 'u1', kind: 'down', subject: null, opened_day: '2026-03-02', resolved_day: null }] };
  const a = resampleWeeks(data, 5);
  assert.deepEqual(a, resampleWeeks(data, 5));
  assert.equal(a.series['sessions||'].length, 196);
  assert.equal(a.series['sessions||'][0].day, data.from);
  assert.equal(a.to, addDays(data.from, 195));
  const week = (pts, w) => pts.slice(w * 7, w * 7 + 7).map((p) => p.value).join(',');
  const input = new Set(Array.from({ length: 28 }, (_, w) => week(data.series['sessions||'], w)));
  for (let w = 0; w < 28; w++) assert.ok(input.has(week(a.series['sessions||'], w)), `week ${w}`);
  assert.notDeepEqual(a.series['sessions||'], data.series['sessions||'].slice(0, 196));
  assert.deepEqual([a.changes, a.alerts], [[], []]);
});

test('an alert resolved later is still open on the evaluated day (no look-ahead)', async () => {
  const data = syntheticSite({ days: 60 });
  data.alerts = [{ table: 'uptime_alerts', id: 'u1', kind: 'down', subject: null, opened_day: '2026-02-20', resolved_day: '2026-02-25' }];
  const seen = [];
  await replay(data, { from: '2026-02-21', to: '2026-02-22', onDay: (day, store) => seen.push([day, store.alertsList[0]?.resolved_day ?? null]) });
  assert.deepEqual(seen, [['2026-02-21', null], ['2026-02-22', null]]);
});

test('export-series refuses an output directory inside the repo, a bad site id, a bad range and no directory', () => {
  const run = (...args) => spawnSync(process.execPath, [EXPORT, ...args], { encoding: 'utf8', env: { ...process.env, MI_DATA_DIR: '' } });
  let r = run(SITE, '2026-01-01', '2026-06-30', path.join(REPO, 'tmp-mi'));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /outside the repo/);
  r = run('not-a-uuid', '2026-01-01', '2026-06-30', os.tmpdir());
  assert.equal(r.status, 2);
  assert.match(r.stderr, /site id/);
  r = run(SITE, '2026-06-30', '2026-01-01', os.tmpdir());
  assert.equal(r.status, 2);
  assert.match(r.stderr, /from.*to/);
  r = run(SITE, '2026-01-01', '2026-06-30');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /MI_DATA_DIR/);
});
