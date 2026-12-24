// Wording for the detector's incidents (spec 2026-12-16 §15, §16). Pure, no '@/' imports.
import type { Headline, Support } from '../../supabase/functions/_shared/measurement-intel/diagnosis.ts';
import { SERIES, type SeriesKey } from '../../supabase/functions/_shared/measurement-intel/series.ts';

export const INCIDENT_LABEL: Record<Headline, string> = {
  measurement_fault: 'Suspected measurement fault',
  configuration_change: 'Configuration change',
  real_change: 'Likely real change',
  bot_traffic: 'Bot traffic',
  external_event: 'External event',
  mixed: 'Mixed causes',
  unknown: 'Unknown cause',
};
export const SUPPORT_LABEL: Record<Support, string> = {
  none: 'No evidence points to a cause',
  weak: 'Weak support for this cause',
  moderate: 'Moderate support for this cause',
  strong: 'Strong support for this cause',
};

/** Counts below 5 are never shown exactly, and give no percentage. A rate is a share of 0–1. */
export function anomalySentence(a: { series: string; observed: number; expected: { median: number } }): string {
  const def = SERIES[a.series as SeriesKey];
  const label = def?.label ?? a.series;
  const observed = Number(a.observed), usual = Number(a.expected.median);
  if (def?.rate) return `${label}: ${Math.round(observed * 100)}%, usually about ${Math.round(usual * 100)}%`;
  const count = (n: number) => (n > 0 && n < 5 ? 'fewer than 5' : Math.round(n).toLocaleString('en-US'));
  const text = `${label}: ${count(observed)}, usually ${usual > 0 && usual < 5 ? '' : 'about '}${count(usual)}`;
  if ((observed > 0 && observed < 5) || usual < 5) return text;
  const pct = Math.round(((observed - usual) / usual) * 100);
  return `${text} (${pct > 0 ? '+' : ''}${pct}%)`;
}
