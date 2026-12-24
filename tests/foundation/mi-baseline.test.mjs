import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../../supabase/functions/_shared/site-time.ts';
import { THRESHOLDS, SETTLE_HOURS, DETECTOR_VERSION, DIAGNOSIS_RULES_VERSION, MI_RUN_CONTRACT } from '../../supabase/functions/_shared/measurement-intel/thresholds.ts';
import { COLLECTORS } from '../../supabase/functions/_shared/measurement-intel/evidence.ts';
import { CONVERSION_ALERT_THRESHOLDS } from '../../supabase/functions/_shared/conversion-alerts.ts';
import { evaluateDay, familyCut, lnGamma, poissonLower, poissonUpper, median, mad, erfc, normalTwoSided } from '../../supabase/functions/_shared/measurement-intel/baseline.ts';

const DAY0 = '2026-06-01';
const pts = (values, denominators = null) => values.map((v, i) => ({
  day: addDays(DAY0, i), value: v === null ? null : v,
  denominator: denominators ? denominators[i] : null, coverage: v === null ? 'not_measured' : 'measured',
}));
const dayN = (i) => addDays(DAY0, i);
const flat = (n, v) => Array.from({ length: n }, () => v);
const close = (a, b, eps = 1e-4) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

test('versions and thresholds; the rate floor equals the conversion alert floor', () => {
  assert.equal(DETECTOR_VERSION, 'mi-detector-2');
  assert.equal(DIAGNOSIS_RULES_VERSION, 'mi-diagnosis-2');
  assert.equal(MI_RUN_CONTRACT, 1);
  assert.equal(THRESHOLDS.rateMinDenominator, CONVERSION_ALERT_THRESHOLDS.spikeMinStarts);
  assert.equal(THRESHOLDS.zThreshold, 4);
  assert.equal(THRESHOLDS.pThreshold, 0.001);
  assert.equal(THRESHOLDS.familyAlpha, 0.01);
  assert.equal(THRESHOLDS.minRelativeChange, 0.4);
  assert.equal(THRESHOLDS.resolveDays, 2);
  assert.equal(THRESHOLDS.transitionDays, 7);
  assert.equal(THRESHOLDS.catchUpDays, 3);
  assert.equal(THRESHOLDS.staleRunMinutes, 15);
  assert.equal(THRESHOLDS.maxAttempts, 3);
  assert.deepEqual(Object.keys(SETTLE_HOURS).sort(), [...COLLECTORS].sort());
  assert.equal(SETTLE_HOURS.tracker, 3);
  assert.equal(SETTLE_HOURS.import, 72);
});

test('math helpers', () => {
  close(lnGamma(5), Math.log(24));
  close(lnGamma(0.5), Math.log(Math.sqrt(Math.PI)));
  close(poissonLower(0, 1), Math.exp(-1));
  close(poissonUpper(3, 1), 1 - Math.exp(-1) * 2.5);
  close(poissonLower(2, 10), Math.exp(-10) * 61, 1e-7);
  assert.equal(poissonUpper(0, 5), 1);
  close(poissonUpper(400, 5), 0, 1e-12); // far tail terminates
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(mad([1, 1, 2, 2, 4, 6, 9]), 1);
  close(erfc(0), 1, 1e-6);
  close(erfc(-1) + erfc(1), 2, 1e-6);
  close(normalTwoSided(0), 1, 1e-6);
  close(normalTwoSided(1.959964), 0.05, 1e-5);
  close(normalTwoSided(-4) / 6.334e-5, 1, 1e-3);
  assert.equal(familyCut(1), 0.001);
  assert.equal(familyCut(0), 0.001);
  close(familyCut(40), 0.00025, 1e-12);
});

test('daily: a flat 100 series flags a halving, a zero and a spike, not a +30 % day', () => {
  const at = (v) => evaluateDay(pts([...flat(99, 100), v]), dayN(99));
  const ok = at(100);
  assert.equal(ok.status, 'ok');
  assert.equal(ok.method, 'daily');
  assert.deepEqual(ok.expected, { median: 100, low: 60, high: 140 });
  const drop = at(50);
  assert.equal(drop.status, 'anomaly'); assert.equal(drop.kind, 'drop'); close(drop.score, -5); close(drop.relChange, -0.5);
  assert.ok(drop.p > 0 && drop.p < 1e-5, 'normal tail of z = -5');
  assert.equal(at(0).kind, 'zero_while_active');
  assert.equal(at(170).kind, 'spike');
  assert.equal(at(130).status, 'ok');   // z = 3
});

test('daily: noise widens the band', () => {
  // Alternating 80/120: the same weekday also alternates (7 is odd), median 100, MAD 20.
  const v = Array.from({ length: 99 }, (_, i) => (i % 2 ? 120 : 80));
  const r = evaluateDay(pts([...v, 40]), dayN(99));
  assert.equal(r.status, 'ok', 'z ≈ -2 although the value fell 60 %');
});

test('Bonferroni: the family size decides a borderline day', () => {
  // Flat 100: spread = √100 = 10, so 58 is z = -4.2 (p ≈ 2.67e-5) and -42 %.
  const v = [...flat(99, 100), 58];
  assert.equal(evaluateDay(pts(v), dayN(99), new Set(), { testsInFamily: 1 }).status, 'anomaly');
  assert.equal(evaluateDay(pts(v), dayN(99), new Set(), { testsInFamily: 10 }).status, 'anomaly', 'cut 0.001');
  const big = evaluateDay(pts(v), dayN(99), new Set(), { testsInFamily: 400 });
  assert.equal(big.status, 'ok', 'cut 2.5e-5 < p');
  close(big.score, -4.2);
});

test('daily: not_measured, unknown, insufficient history and the 28-day fallback', () => {
  assert.equal(evaluateDay(pts([...flat(99, 100), null]), dayN(99)).status, 'not_measured');
  const unknown = pts(flat(100, 100));
  unknown[99] = { ...unknown[99], value: null, coverage: 'unknown' };
  assert.equal(evaluateDay(unknown, dayN(99)).status, 'not_measured', 'unknown is never a zero');
  assert.equal(evaluateDay(pts(flat(10, 100)), dayN(9)).status, 'insufficient_history');
  // 20 days: only 2 same weekdays, but 19 days in the 28-day window.
  const r = evaluateDay(pts(flat(20, 100)), dayN(19));
  assert.equal(r.status, 'ok');
  assert.equal(r.expected.median, 100);
});

test('daily: excluded days leave the baseline', () => {
  const v = flat(100, 100);
  for (let w = 1; w <= 6; w++) v[99 - 7 * w] = 0;
  v[99] = 50;
  assert.equal(evaluateDay(pts(v), dayN(99)).status, 'ok', 'median of six 0s and six 100s is 50');
  const excluded = new Set([1, 2, 3, 4, 5, 6].map((w) => dayN(99 - 7 * w)));
  const r = evaluateDay(pts(v), dayN(99), excluded);
  assert.equal(r.status, 'anomaly');
  assert.equal(r.expected.median, 100);
});

test('transition window: old baseline inside, re-baseline after', () => {
  // A method change on day 80 halves the series for good.
  const v = flat(100, 100);
  for (let i = 80; i < 100; i++) v[i] = 50;
  const c = dayN(80);
  assert.equal(evaluateDay(pts(v), dayN(99)).status, 'anomaly', 'without the change, day 99 looks like a drop');
  const inside = evaluateDay(pts(v), dayN(82), new Set(), { rebaselineFrom: c });
  assert.equal(inside.status, 'anomaly', 'inside [c, c+6] the old baseline still applies');
  assert.equal(inside.expected.median, 100);
  assert.equal(evaluateDay(pts(v), dayN(87), new Set(), { rebaselineFrom: c }).status, 'insufficient_history',
    'c+7: only 7 days since the change');
  const after = evaluateDay(pts(v), dayN(94), new Set(), { rebaselineFrom: c });
  assert.equal(after.status, 'ok', '14 days since the change: the new level is the baseline');
  assert.equal(after.expected.median, 50);
});

test('weekly Poisson: a quiet week is not an anomaly', () => {
  const v = flat(100, 2);
  v[96] = 0;                                    // one quiet day: 12 against λ = 14
  const r = evaluateDay(pts(v), dayN(99));
  assert.equal(r.method, 'weekly_poisson');
  assert.equal(r.windowDays, 7);
  assert.equal(r.status, 'ok');
});

test('weekly Poisson: a whole week at zero is', () => {
  const v = flat(100, 2);
  for (let i = 93; i <= 99; i++) v[i] = 0;
  const r = evaluateDay(pts(v), dayN(99), new Set(), { testsInFamily: 40 });
  assert.equal(r.status, 'anomaly');
  assert.equal(r.kind, 'zero_while_active');
  assert.equal(r.observed, 0);
  assert.equal(r.expected.median, 14);
  assert.equal('p' in r.expected, false, 'p is its own field');
  assert.ok(r.p <= familyCut(40));
});

test('weekly Poisson: too little volume or a gap in the current week', () => {
  assert.equal(evaluateDay(pts(flat(100, 1)), dayN(99)).status, 'insufficient_data', 'λ = 7 < 10');
  const v = flat(100, 2);
  v[95] = null;
  assert.equal(evaluateDay(pts(v), dayN(99)).status, 'insufficient_data');
});

test('rate: a completion rate falling to 0 is a rate shift; small denominators are not judged', () => {
  const den = flat(100, 100);
  const num = flat(100, 40);
  const ok = evaluateDay(pts(num, den), dayN(99), new Set(), { rate: true });
  assert.equal(ok.status, 'ok'); assert.equal(ok.method, 'rate'); close(ok.expected.median, 0.4);
  for (let i = 93; i <= 99; i++) num[i] = 0;
  const r = evaluateDay(pts(num, den), dayN(99), new Set(), { rate: true });
  assert.equal(r.status, 'anomaly'); assert.equal(r.kind, 'rate_shift'); assert.equal(r.observed, 0);
  assert.ok(r.p < 1e-10);
  assert.equal(evaluateDay(pts(flat(100, 0), flat(100, 1)), dayN(99), new Set(), { rate: true }).status,
    'insufficient_data', 'n1 = 7 < 10');
  assert.equal(evaluateDay(pts(flat(15, 4), flat(15, 10)), dayN(14), new Set(), { rate: true }).status,
    'insufficient_history', '8 reference days < 14');
});
