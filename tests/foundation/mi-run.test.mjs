import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../../supabase/functions/_shared/site-time.ts';
import { claimWindow, evaluateSiteDay, rebaselineDay, runOnce, StaleRunError, DETECTOR_SETTLE_HOURS }
  from '../../supabase/functions/_shared/measurement-intel/run.ts';
import { MemoryStore } from '../../supabase/functions/_shared/measurement-intel/memory-store.ts';
import { targetKey } from '../../supabase/functions/_shared/measurement-intel/collect.ts';

const DAY0 = '2026-06-01';
const dayN = (i) => addDays(DAY0, i);
const pts = (values) => values.map((v, i) => ({ day: dayN(i), value: v, denominator: null,
  coverage: v === null ? 'not_measured' : 'measured' }));
const flat = (n, v) => Array.from({ length: n }, () => v);
/** 04:00 UTC on day i: day i−1 has ended and settled (3 h), day i is today. */
const at = (i) => new Date(`${dayN(i)}T04:00:00Z`);
const snapshot = (s) => JSON.stringify([s.runs, s.anomalies, s.incidents, s.diagnoses, [...s.quality]]);
const FORM_KEYS = { starts: targetKey('form_starts', { form_id: 'f1' }), completions: targetKey('form_completions', { form_id: 'f1' }) };

// Form f1: 100 starts and 40 completions a day; completions are 0 on days 100–101, then recover.
function formStore(extra = {}) {
  return new MemoryStore({
    now: at(101),
    forms: ['f1'],
    series: {
      [FORM_KEYS.starts]: pts(flat(110, 100)),
      [FORM_KEYS.completions]: pts([...flat(100, 40), 0, 0, ...flat(8, 40)]),
    },
    ...extra,
  });
}
async function runTo(store, i) { store.now = at(i); return runOnce(store); }

test('claimWindow: three settled days, never today; settle hours apply', () => {
  assert.equal(DETECTOR_SETTLE_HOURS, 3);
  assert.deepEqual(claimWindow(at(110), 'UTC'), [dayN(107), dayN(108), dayN(109)]);
  assert.deepEqual(claimWindow(new Date(`${dayN(110)}T02:00:00Z`), 'UTC'), [dayN(106), dayN(107), dayN(108)],
    'day 109 ended 2 h ago: not settled');
  assert.deepEqual(claimWindow(new Date(`${dayN(110)}T02:00:00Z`), 'Asia/Tokyo'), [dayN(107), dayN(108), dayN(109)],
    'in Tokyo it is 11:00 on day 110');
});

test('rebaselineDay: the latest material change that maps to the series', () => {
  const ch = (i, setting) => ({ changed_at: `${dayN(i)}T09:00:00+00:00`, day: dayN(i), kind: 'setting', setting, source: 'site_change_log' });
  const changes = [ch(40, 'tracking_mode'), ch(50, 'consent_cmp'), ch(55, 'anonymize_ip'), ch(70, 'tracking_mode')];
  assert.equal(rebaselineDay(changes, 'sessions', dayN(60)), dayN(50));
  assert.equal(rebaselineDay(changes, 'server_hits', dayN(60)), null);
  assert.equal(rebaselineDay(changes, 'sessions', dayN(80)), dayN(70));
});

test('an unknown goal is skipped and every day still applies', async () => {
  const store = new MemoryStore({ now: at(50), site: { id: 'site-1', timezone: 'UTC', goal_ids: ['g-gone'] }, unknownGoals: ['g-gone'] });
  const s = await runOnce(store);
  assert.equal(s.days, 3);
  assert.equal(s.skipped, 3);
  assert.deepEqual(store.runs.map((r) => [r.day, r.status]), [[dayN(47), 'ok'], [dayN(48), 'ok'], [dayN(49), 'ok']]);
});

test('form completions at 0 while starts hold: measurement fault, suspected without direct evidence', async () => {
  const store = formStore();
  const s = await runOnce(store);                                       // days 98, 99, 100
  assert.equal(s.days, 3);
  assert.equal(s.opened, 1);
  assert.equal(s.incidentsOpened, 1);
  const [a] = store.anomalies;
  assert.equal(a.series, 'form_completions');
  assert.deepEqual(a.subject, { form_id: 'f1' });
  assert.equal(a.detector_version, 'mi-detector-2');
  assert.equal(a.tests_in_family, 10, '6 site series + goal_conversions + 3 form series');
  assert.ok(a.p > 0 && a.p < 0.001);
  assert.equal(a.visible_to_owner, false);
  const [inc] = store.incidents;
  assert.equal(inc.headline_cause, 'measurement_fault');
  assert.equal(inc.visible_to_owner, false);
  assert.equal(store.diagnoses.length, 1);
  assert.equal(inc.current_diagnosis_id, store.diagnoses[0].id);
  assert.ok(store.diagnoses[0].evidence.some((e) => e.kind === 'sibling_signal_steady'));
  assert.deepEqual(store.quality.get(inc.id), [{ series: 'form_completions', subject: { form_id: 'f1' },
    day_from: dayN(100), day_to: dayN(100), status: 'suspected_fault', basis: 'diagnosis', incident_id: inc.id }]);

  await runTo(store, 102);                                              // day 101: still 0
  assert.equal(store.anomalies[0].day_to, dayN(101));
  assert.equal(store.quality.get(inc.id)[0].status, 'suspected_fault', 'two measured zeros are still statistics');
});

test('an uptime down alert confirms the fault and makes the incident immediate; immediate stays', async () => {
  const store = formStore({ alerts: [{ table: 'uptime_alerts', id: 'u1', kind: 'down', subject: null,
    opened_day: dayN(100), resolved_day: null }] });
  await runOnce(store);
  const [inc] = store.incidents;
  assert.equal(inc.immediate, true);
  assert.equal(store.quality.get(inc.id)[0].status, 'confirmed_fault');
  store.alertsList = [];
  await runTo(store, 102);
  assert.equal(store.incidents[0].immediate, true);
});

test('an ok rerun is a no-op: nothing claimed, nothing written', async () => {
  const store = formStore();
  await runOnce(store);
  const before = snapshot(store);
  const calls = store.seriesCalls;
  const s = await runOnce(store);
  assert.equal(s.days, 0);
  assert.equal(store.seriesCalls, calls);
  assert.equal(snapshot(store), before);
});

test('two ok days resolve the anomaly and the incident; quality rows stay', async () => {
  const store = formStore();
  for (const i of [101, 102, 103]) await runTo(store, i);
  assert.equal(store.anomalies[0].status, 'open', 'one ok day (102) is not enough');
  const s = await runTo(store, 104);                                    // day 103: second ok day
  assert.equal(s.resolved, 1);
  assert.equal(s.incidentsResolved, 1);
  assert.equal(store.anomalies[0].status, 'resolved');
  assert.equal(store.incidents[0].status, 'resolved');
  assert.equal(store.quality.get(store.incidents[0].id).length, 1);
});

test('a diagnosis is appended only when it changes, and on a rules change only for open incidents', async () => {
  const build = async () => { const s = formStore(); await runTo(s, 101); await runTo(s, 102); return s; };
  const plain = await build();
  assert.deepEqual(plain.diagnoses.map((d) => d.seq), [1, 2], 'day 101 extended the period');
  await runTo(plain, 103);                                              // day 102: one ok day, nothing touched
  assert.deepEqual(plain.diagnoses.map((d) => d.seq), [1, 2]);

  const bumped = await build();
  bumped.diagnoses[1].rules_version = 'mi-diagnosis-1';
  bumped.incidents.push({ id: 'old', day_from: dayN(10), day_to: dayN(12), status: 'resolved', headline_cause: 'unknown',
    headline_support: 'none', immediate: false, current_diagnosis_id: 'd-old', visible_to_owner: false, run_id: 'r-old' });
  bumped.diagnoses.push({ id: 'd-old', incident_id: 'old', seq: 1, detector_version: 'mi-detector-1',
    rules_version: 'mi-diagnosis-1', evidence_schema_version: 2, headline_cause: 'unknown', hypotheses: [], evidence: [] });
  await runTo(bumped, 103);
  const mine = bumped.diagnoses.filter((d) => d.incident_id === bumped.incidents[0].id);
  assert.deepEqual(mine.map((d) => [d.seq, d.rules_version]),
    [[1, 'mi-diagnosis-2'], [2, 'mi-diagnosis-1'], [3, 'mi-diagnosis-2']]);
  assert.equal(bumped.incidents[0].current_diagnosis_id, mine[2].id);
  assert.equal(bumped.diagnoses.filter((d) => d.incident_id === 'old').length, 1, 'resolved incident untouched');
});

test('MemoryStore refuses an apply from an old attempt', async () => {
  const store = new MemoryStore({ now: at(50) });
  const [c1] = await store.claimSiteDays(5);
  assert.equal(c1.attempts, 1);
  assert.deepEqual(await store.claimSiteDays(5), [], 'one running run per site');
  store.now = new Date(at(50).getTime() + 16 * 60_000);
  const [c2] = await store.claimSiteDays(5);
  assert.equal(c2.run_id, c1.run_id);
  assert.equal(c2.attempts, 2);
  const payload = await evaluateSiteDay(store, c1);
  const before = snapshot(store);
  await assert.rejects(store.applySiteDay(c1, payload), StaleRunError);
  assert.equal(snapshot(store), before, 'nothing written');
  await store.applySiteDay(c2, payload);
  assert.equal(store.runs[0].status, 'ok');
  await assert.rejects(store.applySiteDay(c2, payload), StaleRunError, 'an ok run takes no second apply');
});

test('recoverStaleRuns fails a run that went stale on its last attempt', async () => {
  const store = new MemoryStore({ now: at(50) });
  await store.claimSiteDays(1);
  store.runs[0].attempts = 3;
  store.now = new Date(at(50).getTime() + 16 * 60_000);
  assert.equal(await store.recoverStaleRuns(), 1);
  assert.equal(store.runs[0].status, 'failed');
  const [next] = await store.claimSiteDays(1);
  assert.equal(next.day, dayN(48), 'a failed day does not block the next one');
});

test('catch-up stops at 3 days and at today', async () => {
  const store = new MemoryStore({ now: at(110) });
  const s = await runOnce(store);
  assert.equal(s.days, 3);
  assert.deepEqual(store.runs.map((r) => r.day), [dayN(107), dayN(108), dayN(109)]);
});

test('an evaluation error is retried, then the day fails and the next day follows', async () => {
  class Broken extends MemoryStore { async series() { throw new Error('boom'); } }
  const store = new Broken({ now: at(50) });
  const s = await runOnce(store);
  assert.equal(s.failed, 9, '3 days × 3 attempts');
  assert.equal(s.days, 0);
  assert.deepEqual(store.runs.map((r) => [r.day, r.status, r.attempts, r.error]),
    [47, 48, 49].map((i) => [dayN(i), 'failed', 3, 'boom']));
  assert.equal(store.anomalies.length, 0, 'a failed day writes nothing');
});

test('a tracking mode change: configuration change inside the window, silent after', async () => {
  const store = new MemoryStore({
    now: at(101),
    series: { [targetKey('sessions')]: pts([...flat(100, 200), ...flat(30, 100)]) },
    changes: [{ changed_at: `${dayN(100)}T09:00:00+00:00`, day: dayN(100), kind: 'setting', setting: 'tracking_mode',
      source: 'site_change_log' }],
  });
  for (let i = 101; i <= 124; i++) await runTo(store, i);
  assert.equal(store.anomalies.length, 1, 'no second anomaly after the transition window');
  const [a] = store.anomalies;
  assert.deepEqual([a.series, a.day_from, a.day_to], ['sessions', dayN(100), dayN(106)]);
  assert.equal(a.status, 'resolved', 'two ok days once 14 new-method days exist');
  assert.equal(store.incidents[0].headline_cause, 'configuration_change');
  assert.deepEqual(store.quality.get(store.incidents[0].id).map((q) => [q.series, q.status, q.day_from]),
    [['all', 'partial', dayN(100)]], 'no fault row');
});
