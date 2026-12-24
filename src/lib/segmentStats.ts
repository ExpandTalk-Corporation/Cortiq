// Segment comparison shared by the Segments tab and its two hooks. Pure; no '@/' imports.
// A segment's variance is its value against the overall value, in percent of the overall value.
import { percent } from './metrics.ts';

export type VarianceLevel = 'high' | 'medium' | 'low';

export const varianceLevel = (variance: number): VarianceLevel =>
  Math.abs(variance) > 30 ? 'high' : Math.abs(variance) > 15 ? 'medium' : 'low';

export const relativeToOverall = (value: number, overall: number): number =>
  (overall > 0 ? ((value - overall) / overall) * 100 : 0);

/** How many of the shown segments fall in each variance level. */
export function countVarianceLevels(metrics: { segments: { variance: number }[] }[]): Record<VarianceLevel, number> {
  const out: Record<VarianceLevel, number> = { high: 0, medium: 0, low: 0 };
  for (const m of metrics) for (const s of m.segments) out[varianceLevel(s.variance)]++;
  return out;
}

/** Spread of the segment values around their volume-weighted mean, in percent of that mean. */
export function spread(segments: { value: number; volumeImpact: number }[]): number {
  const weight = segments.reduce((s, x) => s + x.volumeImpact, 0);
  if (segments.length < 2 || weight <= 0) return 0;
  const mean = segments.reduce((s, x) => s + x.value * x.volumeImpact, 0) / weight;
  if (mean <= 0) return 0;
  return (Math.sqrt(segments.reduce((s, x) => s + (x.value - mean) ** 2 * x.volumeImpact, 0) / weight) / mean) * 100;
}

export interface RateSegment { id: string; name: string; sessions: number; conversions: number; percentage: number }

/** Conversion rate per segment against the overall rate. A rate of 0 stays 0. */
export function conversionRateMetric(name: string, source: RateSegment[]) {
  const sessions = source.reduce((s, x) => s + x.sessions, 0);
  const overall = percent(source.reduce((s, x) => s + x.conversions, 0), sessions) ?? 0;
  const segments = source.map((s) => {
    const value = percent(s.conversions, s.sessions) ?? 0;
    return {
      id: s.id, name: s.name, value, variance: relativeToOverall(value, overall),
      impact: s.percentage > 50 ? 'high' as const : s.percentage > 20 ? 'medium' as const : 'low' as const,
      trend: 'stable' as const, volumeImpact: s.percentage,
    };
  });
  return {
    name, overallValue: overall, unit: '%', varianceScore: spread(segments), segments,
    maxVariance: segments.reduce((m, s) => Math.max(m, Math.abs(s.variance)), 0),
  };
}

/** Mobile's conversion rate against desktop's (not against the site average), or null when it differs by 30 % or less. */
export function mobileVsDesktop(mobileRate: number, desktopRate: number): { pct: number; worse: boolean } | null {
  if (!(desktopRate > 0)) return null;
  const diff = ((mobileRate - desktopRate) / desktopRate) * 100;
  return Math.abs(diff) > 30 ? { pct: Math.round(Math.abs(diff)), worse: diff < 0 } : null;
}
