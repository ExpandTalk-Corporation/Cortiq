// Incomplete days in ordinary charts (spec 2026-12-16 §16). A day without measurement is a gap, never 0. Pure.
import { addDays } from '../../supabase/functions/_shared/site-time.ts';

/** One row of get_data_quality(). */
export interface QualityPeriod {
  series: string; day_from: string; day_to: string; days: number;
  status: string; basis: string; coverage: string | null;
}

/** Above this share of unmeasured days in either period, a percentage change says more about the gap than about the site. */
export const MAX_GAP_SHARE = 0.1;

const dayCount = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;

/** The period of equal length before from–to, as get_overview_metrics compares it. */
export function previousPeriod(from: string, to: string): { from: string; to: string } {
  return { from: addDays(from, -dayCount(from, to)), to: addDays(from, -1) };
}

/** Days of the series without a measured value. */
export function gapDays(periods: QualityPeriod[], series: string): Set<string> {
  const out = new Set<string>();
  for (const p of periods) {
    if (p.series !== series || p.basis !== 'coverage') continue;
    for (let d = p.day_from; d <= p.day_to; d = addDays(d, 1)) out.add(d);
  }
  return out;
}

/** The value of a day: null in a gap. A count above zero was measured, whatever the coverage of its series says. */
export const valueOrGap = (value: number, day: string, gaps: Set<string>): number | null => (value === 0 && gaps.has(day) ? null : value);

/** False when more than MAX_GAP_SHARE of either period could not be measured. Days without a signal may be real zeros and do not count. */
export function comparable(periods: QualityPeriod[], series: string, from: string, to: string): boolean {
  const missing = (lo: string, hi: string) => periods
    .filter((p) => p.series === series && p.coverage === 'not_measured')
    .reduce((n, p) => {
      const a = p.day_from > lo ? p.day_from : lo, b = p.day_to < hi ? p.day_to : hi;
      return a <= b ? n + dayCount(a, b) : n;
    }, 0);
  const limit = dayCount(from, to) * MAX_GAP_SHARE;
  const prev = previousPeriod(from, to);
  return missing(from, to) <= limit && missing(prev.from, prev.to) <= limit;
}

export interface MissingDays { notMeasured: number; unknown: number; total: number }

/** Days of from–to without a measured value. Today is left out: the day has not ended (as in get_data_quality). */
export function missingDays(periods: QualityPeriod[], series: string, from: string, to: string, today: string): MissingDays {
  const last = to < today ? to : addDays(today, -1);
  const count = (coverage: string) => periods
    .filter((p) => p.series === series && p.basis === 'coverage' && p.coverage === coverage)
    .reduce((n, p) => {
      const a = p.day_from > from ? p.day_from : from, b = p.day_to < last ? p.day_to : last;
      return a <= b ? n + dayCount(a, b) : n;
    }, 0);
  return { notMeasured: count('not_measured'), unknown: count('unknown'), total: from <= last ? dayCount(from, last) : 0 };
}

/** True when a total of zero says nothing about the site: no whole day of the period was measured. */
export const neverMeasured = (value: number, m: MissingDays): boolean =>
  value === 0 && m.total > 0 && m.notMeasured + m.unknown >= m.total;

/** What a total leaves out, or null when every day was measured. */
export function gapSentence(m: MissingDays): string | null {
  const parts: string[] = [];
  if (m.notMeasured) parts.push(`Not measured on ${m.notMeasured} of ${m.total} days`);
  if (m.unknown) parts.push(`${parts.length ? 'no' : 'No'} signal on ${m.unknown}${parts.length ? '' : ` of ${m.total}`} days (zero or missing, CortIQ cannot tell)`);
  return parts.length ? `${parts.join(', ')}. The totals cover the other days.` : null;
}
