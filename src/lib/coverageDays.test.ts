import { describe, expect, it } from 'vitest';
import { coverageSentence, dayLabel, inUse, summarizeCoverage } from './coverageDays';

const p = (day: string, coverage: 'measured' | 'not_measured' | 'unknown', value: number | null = null) => ({ day, coverage, value });

describe('coverageDays', () => {
  it('counts each state and sorts the days', () => {
    const s = summarizeCoverage([p('2026-12-03', 'unknown'), p('2026-12-01', 'measured', 5), p('2026-12-02', 'not_measured')]);
    expect(s.days.map((d) => d.day)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
    expect([s.measured, s.notMeasured, s.unknown, s.total]).toEqual([1, 1, 1, 3]);
    expect(coverageSentence(s)).toBe('Measured 1 of 3 days, not measured on 1, no signal on 1');
  });
  it('a day that was not measured never shows a number, and a measured zero does', () => {
    const s = summarizeCoverage([p('2026-12-01', 'not_measured', 0), p('2026-12-02', 'measured', 0)]);
    expect(dayLabel(s.days[0])).toBe('2026-12-01: not measured');
    expect(dayLabel(s.days[1])).toBe('2026-12-02: 0');
  });
  it('a signal without one measured day is not in use', () => {
    expect(inUse(summarizeCoverage([p('2026-12-01', 'unknown')]))).toBe(false);
    expect(inUse(summarizeCoverage([]))).toBe(false);
  });
});
