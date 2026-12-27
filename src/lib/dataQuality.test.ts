import { expect, it } from 'vitest';
import { comparable, gapDays, gapSentence, missingDays, neverMeasured, previousPeriod, valueOrGap, type QualityPeriod } from './dataQuality';

const gap = (day_from: string, day_to: string, coverage = 'not_measured', series = 'sessions'): QualityPeriod =>
  ({ series, day_from, day_to, days: 1, status: 'missing', basis: 'coverage', coverage });

it('a day without measurement is a gap, a measured zero stays zero', () => {
  const gaps = gapDays([gap('2026-03-28', '2026-03-30'), gap('2026-04-02', '2026-04-02', 'unknown', 'page_views')], 'sessions');
  expect([...gaps]).toEqual(['2026-03-28', '2026-03-29', '2026-03-30']);
  expect(valueOrGap(0, '2026-03-29', gaps)).toBeNull();
  expect(valueOrGap(4, '2026-03-29', gaps)).toBe(4);
  expect(valueOrGap(0, '2026-04-02', gaps)).toBe(0);
});
it('the previous period has the same length, across the DST change', () => {
  expect(previousPeriod('2026-04-01', '2026-04-30')).toEqual({ from: '2026-03-02', to: '2026-03-31' });
  expect(previousPeriod('2026-04-01', '2026-04-01')).toEqual({ from: '2026-03-31', to: '2026-03-31' });
});
it('no comparison when over a tenth of either period was not measured', () => {
  const c = (...p: QualityPeriod[]) => comparable(p, 'sessions', '2026-04-01', '2026-04-30');
  expect(c()).toBe(true);
  expect(c(gap('2026-04-01', '2026-04-03'))).toBe(true);
  expect(c(gap('2026-04-01', '2026-04-04'))).toBe(false);
  expect(c(gap('2026-01-01', '2026-03-10'))).toBe(false);
  expect(c(gap('2026-01-01', '2026-03-01'))).toBe(true);
  expect(c(gap('2026-04-01', '2026-04-20', 'unknown'))).toBe(true);
  expect(c(gap('2026-04-01', '2026-04-20', 'not_measured', 'page_views'))).toBe(true);
});
it('counts missing days inside the period only, and never today', () => {
  const p = [gap('2026-03-20', '2026-04-03'), gap('2026-04-08', '2026-04-10', 'unknown'), gap('2026-04-05', '2026-04-05', 'not_measured', 'page_views')];
  expect(missingDays(p, 'sessions', '2026-04-01', '2026-04-10', '2026-04-10')).toEqual({ notMeasured: 3, unknown: 2, total: 9 });
  expect(missingDays(p, 'sessions', '2026-04-01', '2026-04-10', '2026-05-01')).toEqual({ notMeasured: 3, unknown: 3, total: 10 });
  expect(missingDays(p, 'sessions', '2026-04-10', '2026-04-10', '2026-04-10')).toEqual({ notMeasured: 0, unknown: 0, total: 0 });
});
it('a zero is "not measured" only when no whole day was measured', () => {
  expect(neverMeasured(0, { notMeasured: 6, unknown: 3, total: 9 })).toBe(true);
  expect(neverMeasured(0, { notMeasured: 6, unknown: 2, total: 9 })).toBe(false);
  expect(neverMeasured(2, { notMeasured: 9, unknown: 0, total: 9 })).toBe(false);
  expect(neverMeasured(0, { notMeasured: 0, unknown: 0, total: 0 })).toBe(false);
});
it('says what a total leaves out', () => {
  expect(gapSentence({ notMeasured: 0, unknown: 0, total: 9 })).toBeNull();
  expect(gapSentence({ notMeasured: 3, unknown: 0, total: 9 })).toBe('Not measured on 3 of 9 days. The totals cover the other days.');
  expect(gapSentence({ notMeasured: 3, unknown: 2, total: 9 })).toBe('Not measured on 3 of 9 days, no signal on 2 days (zero or missing, CortIQ cannot tell). The totals cover the other days.');
  expect(gapSentence({ notMeasured: 0, unknown: 2, total: 9 })).toBe('No signal on 2 of 9 days (zero or missing, CortIQ cannot tell). The totals cover the other days.');
});
