import { expect, it } from 'vitest';
import { comparable, gapDays, previousPeriod, valueOrGap, type QualityPeriod } from './dataQuality';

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
