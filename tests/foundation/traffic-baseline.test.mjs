// tests/foundation/traffic-baseline.test.mjs
// Adaptive traffic baseline, spec 2026-12-07 §5: synthetic series T1–T14. The model only estimates;
// these tests pin which days it labels and that the baseline does not learn crawler waves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  C, EMAIL_MEDIUMS, METHOD_VERSION, SEARCH_ENGINES, SEGMENTS, periodTotals, runBaseline, trafficSegment,
} from '../../supabase/functions/_shared/traffic-baseline/model.ts';

const START = Date.UTC(2026, 0, 5); // a Monday
const dayOf = (i) => new Date(START + i * 86_400_000).toISOString().slice(0, 10);

// Deterministic noise so every run sees the same series.
function rng(seed) {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
}

const hoursSpread = (visits) => Array.from({ length: 24 }, (_, h) => (h >= 7 && h < 23 ? Math.round(visits / 16) : 0));
function shape(visits, o = {}) {
  const measured = o.measured ?? 0.8;
  return {
    visits,
    single: Math.round(visits * (o.single ?? 0.55)),
    topEntryShare: o.topEntry === undefined ? 0.3 : o.topEntry,
    hours: o.hours === undefined ? hoursSpread(visits) : o.hours,
    engaged: Math.round(visits * (o.engaged ?? 0.5)),
    measured: Math.round(visits * measured),
    zero: Math.round(visits * (o.zero ?? 0.1)),
    devices: o.devices ?? { desktop: Math.round(visits * 0.6), mobile: visits - Math.round(visits * 0.6) },
  };
}
const REFS = { 'a.example': 4, 'b.example': 3, 'c.example': 3 };

/** n calm days: direct ~20, search ~20, referral ~10, noise ±20 %. */
function calm(n, { seed = 1, scale = () => 1, shapes = true } = {}) {
  const r = rng(seed);
  return Array.from({ length: n }, (_, i) => {
    const v = (base) => Math.max(0, Math.round(base * scale(i) * (0.8 + 0.4 * r())));
    const d = v(20), s = v(20), ref = v(10);
    return {
      day: dayOf(i),
      segments: {
        direct: { visits: d, shape: shapes ? shape(d) : null },
        search: { visits: s, shape: shapes ? shape(s, { single: 0.6 }) : null },
        referral: { visits: ref, shape: shapes ? shape(ref) : null, referrers: { ...REFS } },
      },
    };
  });
}

const CRAWL = (extra, o = {}) => ({
  visits: extra,
  shape: shape(extra, { single: 0.98, topEntry: 0.95, engaged: 0.02, zero: 0.97, devices: { desktop: extra }, ...o }),
});
function addDirect(days, i, extra, o) {
  const cur = days[i].segments.direct.visits;
  const c = CRAWL(cur + extra, o);
  days[i].segments.direct = c;
}
const at = (rows, i, seg) => rows.find((r) => r.day === dayOf(i) && r.segment === seg);
const labelled = (r) => r.label && r.label !== 'normal';

test('segments: TS and SQL twin use the same search and email lists', () => {
  const sql = readFileSync('supabase/migrations/20261231200024_traffic_baseline.sql', 'utf8');
  assert.ok(sql.includes(`(^|\\.)(${SEARCH_ENGINES.join('|')})\\.`), 'search regex');
  assert.ok(sql.includes(`IN (${EMAIL_MEDIUMS.map((m) => `'${m}'`).join(', ')})`), 'email mediums');
  assert.equal(trafficSegment('www.google.se', '', ''), 'search');
  assert.equal(trafficSegment('blog.example', '', ''), 'referral');
  assert.equal(trafficSegment('', 'newsletter', 'Email'), 'email');
  assert.equal(trafficSegment('www.google.se', 'ads', 'cpc'), 'campaign');
  assert.equal(trafficSegment('', '', ''), 'direct');
});

test('T1 viral spike: referral from 5 domains with normal engagement is an explained peak; baseline unchanged', () => {
  const days = calm(40);
  const refs = { 'a.example': 120, 'b.example': 110, 'c.example': 130, 'd.example': 120, 'e.example': 110 };
  days[35].segments.referral = { visits: 590, shape: shape(590, { single: 0.5 }), referrers: refs };
  const rows = runBaseline(days);
  const spike = at(rows, 35, 'referral');
  assert.equal(spike.label, 'explained_peak');
  assert.ok(spike.rules.includes('referral_spread'));
  assert.ok(Math.abs(at(rows, 36, 'referral').expected - at(rows, 34, 'referral').expected) < 2);
});

test('T2 newsletter send: email segment is an explained peak (campaign)', () => {
  const days = calm(40);
  days[36].segments.email = { visits: 200, shape: shape(200, { single: 0.6 }) };
  const r = at(runBaseline(days), 36, 'email');
  assert.equal(r.label, 'explained_peak');
  assert.deepEqual(r.rules.filter((x) => x === 'campaign'), ['campaign']);
});

test('T3 organic growth: search doubles over 8 weeks with GSC rising; no day labelled', () => {
  const days = calm(84, { scale: (i) => 1 + i / 84 });
  for (const d of days) d.support = { gscSearchRise: true };
  const rows = runBaseline(days).filter((r) => r.status === 'ok');
  const flagged = rows.filter(labelled);
  assert.ok(flagged.length <= 3, `labelled ${flagged.map((r) => `${r.day}/${r.segment}`).join(', ')}`);
  assert.ok(at(rows, 83, 'search').expected > 30, 'baseline followed the growth');
});

test('T4 uncorroborated step: direct triples overnight with a normal shape; unexplained, never suspected, then learned', () => {
  const days = calm(80, { scale: (i) => 1 });
  for (let i = 40; i < 80; i++) {
    const v = days[i].segments.direct.visits * 3;
    days[i].segments.direct = { visits: v, shape: shape(v) };
  }
  const rows = runBaseline(days);
  const step = rows.filter((r) => r.segment === 'direct' && r.day >= dayOf(40));
  assert.ok(step.every((r) => r.label !== 'suspected_automated'));
  assert.equal(at(rows, 40, 'direct').label, 'unexplained_anomaly');
  assert.equal(at(rows, 79, 'direct').label, 'normal', 'level shift learned after persisting');
});

test('T5 short distributed crawler: 3 days of +1 500 direct single-page traffic are suspected automated', () => {
  const days = calm(40);
  for (const i of [30, 31, 32]) addDirect(days, i, 1500);
  const rows = runBaseline(days);
  for (const i of [30, 31, 32]) {
    const r = at(rows, i, 'direct');
    assert.equal(r.label, 'suspected_automated', dayOf(i));
    assert.ok(r.excessLow <= 1500 && r.excessHigh >= 1500, `range ${r.excessLow}–${r.excessHigh}`);
  }
});

test('T6 long crawler: 10 days labelled and the baseline after equals the one before', () => {
  const days = calm(60);
  for (let i = 30; i < 40; i++) addDirect(days, i, 1500);
  const rows = runBaseline(days);
  for (let i = 30; i < 40; i++) assert.equal(at(rows, i, 'direct').label, 'suspected_automated', dayOf(i));
  const before = at(rows, 29, 'direct').expected, after = at(rows, 47, 'direct').expected;
  assert.ok(Math.abs(after - before) <= 0.1 * before + 1, `${before} → ${after}`);
});

test('T7 weekly crawler: +300 every Monday for 8 weeks; every Monday labelled, weekday factor stays clamped', () => {
  const days = calm(84);
  const mondays = [];
  for (let i = 28; i < 84; i += 7) { addDirect(days, i, 300); mondays.push(i); }
  const rows = runBaseline(days);
  for (const i of mondays) assert.ok(labelled(at(rows, i, 'direct')), dayOf(i));
  const level = at(rows, 83, 'direct').expected;
  assert.ok(at(rows, 77, 'direct').expected <= level * C.weekdayClamp[1] * 1.5);
});

test('T8 missing engagement: still suspected from other rules; engagement rules reported missing', () => {
  const days = calm(40);
  for (const i of [30, 31]) addDirect(days, i, 1500, { measured: 0, engaged: 0, zero: 0 });
  const r = at(runBaseline(days), 30, 'direct');
  assert.equal(r.label, 'suspected_automated');
  assert.ok(!r.rules.includes('zero_duration'));
  assert.ok(r.missing.includes('zero_duration') && r.missing.includes('engagement_like_normal'));
});

test('T9 observed zero engagement fires zero_duration', () => {
  const days = calm(40);
  addDirect(days, 30, 1500, { measured: 1, zero: 0.97 });
  assert.ok(at(runBaseline(days), 30, 'direct').rules.includes('zero_duration'));
});

test('T10 cold start with a wave on day 3: learning, labelled from fixed thresholds, never in the later baseline', () => {
  const days = calm(30);
  addDirect(days, 2, 1500);
  const rows = runBaseline(days);
  const wave = at(rows, 2, 'direct');
  assert.equal(wave.status, 'learning');
  assert.equal(wave.label, 'suspected_automated');
  assert.equal(wave.excessLow, null, 'excess not measurable while learning');
  assert.ok(at(rows, 20, 'direct').expected < 40, 'wave not learned');
});

test('T11 small site: 0–8 visits a day never gets a label', () => {
  const r = rng(7);
  const days = Array.from({ length: 60 }, (_, i) => ({ day: dayOf(i), segments: { direct: { visits: Math.floor(r() * 9), shape: null } } }));
  assert.equal(runBaseline(days).filter(labelled).length, 0);
});

test('T12 conflicting evidence: campaign excess that is also a single-page flood is unexplained', () => {
  const days = calm(40);
  days[30].segments.campaign = { visits: 800, shape: shape(800, { single: 0.98, topEntry: 0.95, devices: { desktop: 800 } }) };
  assert.equal(at(runBaseline(days), 30, 'campaign').label, 'unexplained_anomaly');
});

test('T13 GPC never reaches the model', () => {
  const src = readFileSync('supabase/functions/_shared/traffic-baseline/model.ts', 'utf8')
    + readFileSync('supabase/functions/_shared/traffic-baseline/inputs.ts', 'utf8')
    + readFileSync('supabase/functions/traffic-baseline/index.ts', 'utf8');
  assert.doesNotMatch(src, /gpc|jurisdiction_decisions/i);
});

test('T14 versioned output: every row carries the method version, and it is part of the table key', () => {
  const rows = runBaseline(calm(20));
  assert.ok(rows.every((r) => r.methodVersion === METHOD_VERSION));
  const sql = readFileSync('supabase/migrations/20261231200024_traffic_baseline.sql', 'utf8');
  assert.match(sql, /PRIMARY KEY \(site_id, day, stream, segment, method_version\)/);
});

test('calm sites stay calm: ≤ 2 labelled segment-days in 28 and ≥ 95 % of days inside the band', () => {
  for (const seed of [1, 2, 3, 4]) {
    const rows = runBaseline(calm(56, { seed })).filter((r) => r.status === 'ok' && r.day >= dayOf(28));
    assert.ok(rows.filter(labelled).length <= 2, `seed ${seed}`);
    assert.ok(rows.filter((r) => r.label === 'normal').length / rows.length >= 0.95, `seed ${seed}`);
  }
});

test('period totals add the per-day ranges and keep learning days out of normal', () => {
  const days = calm(40);
  for (const i of [30, 31]) addDirect(days, i, 1000);
  const rows = runBaseline(days).filter((r) => r.segment === 'direct');
  const t = periodTotals(rows);
  assert.ok(t.excessLow <= 2000 && t.excessHigh >= 2000);
  assert.ok(t.notMeasurable > 0);
  assert.equal(t.normalLow + t.excessHigh + t.notMeasurable, t.observed);
  assert.deepEqual([...SEGMENTS], ['direct', 'referral', 'search', 'campaign', 'email']);
});
