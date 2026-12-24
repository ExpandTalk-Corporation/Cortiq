import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../../supabase/functions/_shared/site-time.ts';
import { stepSeries } from '../../supabase/functions/_shared/measurement-intel/detect.ts';

const DAY0 = '2026-06-01';
const pts = (values) => values.map((v, i) => ({ day: addDays(DAY0, i), value: v, denominator: null,
  coverage: v === null ? 'not_measured' : 'measured' }));
const dayN = (i) => addDays(DAY0, i);
const flat = (n, v) => Array.from({ length: n }, () => v);
const none = new Set();

test('an anomalous day opens, the next one extends', () => {
  const v = [...flat(99, 100), 0, 0];
  assert.equal(stepSeries(pts(v), dayN(99), null, none).action, 'open');
  const r = stepSeries(pts(v), dayN(100), { day_to: dayN(99) }, new Set([dayN(99)]));
  assert.equal(r.action, 'extend');
  assert.equal(r.verdict.kind, 'zero_while_active');
});

test('one ok day keeps it open; two resolve it', () => {
  const v = [...flat(99, 100), 0, 100, 100];
  const open = { day_to: dayN(99) };
  const ex = new Set([dayN(99)]);
  assert.equal(stepSeries(pts(v), dayN(100), open, ex).action, 'none');
  assert.equal(stepSeries(pts(v), dayN(101), open, ex).action, 'resolve');
});

test('a not_measured day between two ok days does not block resolution', () => {
  const v = [...flat(99, 100), 0, 100, null, 100];
  const open = { day_to: dayN(99) };
  const ex = new Set([dayN(99)]);
  assert.equal(stepSeries(pts(v), dayN(101), open, ex).action, 'none', 'not_measured: nothing to decide');
  assert.equal(stepSeries(pts(v), dayN(102), open, ex).action, 'resolve');
});

test('an unknown day is skipped like not_measured', () => {
  const p = pts([...flat(99, 100), 0, 100, 100, 100]);
  p[101] = { ...p[101], value: null, coverage: 'unknown' };
  const open = { day_to: dayN(99) };
  const ex = new Set([dayN(99)]);
  const r = stepSeries(p, dayN(101), open, ex);
  assert.equal(r.action, 'none');
  assert.equal(r.verdict.status, 'not_measured');
  assert.equal(stepSeries(p, dayN(102), open, ex).action, 'resolve', 'days 100 and 102 are the two ok days');
});

test('a measured non-ok day breaks the ok run', () => {
  // Day 101 is a measured 0 again: only day 102 counts as ok since then, so nothing resolves.
  const v = [...flat(99, 100), 0, 100, 0, 100];
  const r = stepSeries(pts(v), dayN(102), { day_to: dayN(99) }, new Set([dayN(99)]));
  assert.equal(r.action, 'none');
});

test('the family size passes through to the verdict', () => {
  const v = [...flat(99, 100), 58];   // z = -4.2: an anomaly alone, not in a family of 400
  assert.equal(stepSeries(pts(v), dayN(99), null, none, { testsInFamily: 1 }).action, 'open');
  assert.equal(stepSeries(pts(v), dayN(99), null, none, { testsInFamily: 400 }).action, 'none');
});

test('no open anomaly and an ok day: nothing', () => {
  assert.equal(stepSeries(pts(flat(100, 100)), dayN(99), null, none).action, 'none');
});
