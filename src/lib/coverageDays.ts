// Data coverage per day (spec 2026-12-16 §16): which days a signal was measured. Pure, no '@/' imports.
// The states come from get_measurement_series; a day that was not measured is never counted as zero.
import type { Coverage, SeriesPoint } from '../../supabase/functions/_shared/measurement-intel/series.ts';

export interface CoverageDay { day: string; state: Coverage; value: number | null }
export interface CoverageSummary {
  days: CoverageDay[];
  measured: number;
  notMeasured: number;
  unknown: number;
  total: number;
}

export function summarizeCoverage(points: Pick<SeriesPoint, 'day' | 'value' | 'coverage'>[]): CoverageSummary {
  const days = points
    .map((p) => ({ day: p.day, state: p.coverage, value: p.coverage === 'measured' && p.value !== null ? Number(p.value) : null }))
    .sort((a, b) => a.day.localeCompare(b.day));
  const count = (s: Coverage) => days.filter((d) => d.state === s).length;
  return { days, measured: count('measured'), notMeasured: count('not_measured'), unknown: count('unknown'), total: days.length };
}

/** A signal with no measured day in the period is not in use on the site, or has stopped; it gets a sentence, not a row of boxes. */
export const inUse = (s: CoverageSummary): boolean => s.measured > 0;

export function coverageSentence(s: CoverageSummary): string {
  const parts = [`Measured ${s.measured} of ${s.total} days`];
  if (s.notMeasured) parts.push(`not measured on ${s.notMeasured}`);
  if (s.unknown) parts.push(`no signal on ${s.unknown}`);
  return parts.join(', ');
}

export function dayLabel(d: CoverageDay): string {
  if (d.state === 'measured') return `${d.day}: ${d.value === null ? 'measured' : d.value.toLocaleString('en-US')}`;
  return d.state === 'not_measured' ? `${d.day}: not measured` : `${d.day}: no signal, so CortIQ cannot tell zero from missing`;
}
