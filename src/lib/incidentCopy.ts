// Wording for the detector's incidents (spec 2026-12-16 §15, §16). Pure, no '@/' imports.
import type { Headline, Hypothesis, Support } from '../../supabase/functions/_shared/measurement-intel/diagnosis.ts';
import type { DiagnosticEvidence } from '../../supabase/functions/_shared/measurement-intel/evidence.ts';
import { SERIES, type SeriesKey, type SeriesPoint } from '../../supabase/functions/_shared/measurement-intel/series.ts';
import { pipelineLabel } from '../../supabase/functions/_shared/pipeline-alerts.ts';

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

/** Counts below 5 are never shown exactly. */
export const smallCount = (n: number): string => (n > 0 && n < 5 ? 'fewer than 5' : Math.round(n).toLocaleString('en-US'));

/**
 * Counts below 5 give no percentage. A rate is a share of 0–1. The weekly method compares 7-day totals, so it says so:
 * without that, a week's total reads as one day's.
 */
export function anomalySentence(a: { series: string; observed: number; expected: { median: number }; method?: string }): string {
  const def = SERIES[a.series as SeriesKey];
  const label = def?.label ?? a.series;
  const observed = Number(a.observed), usual = Number(a.expected.median);
  if (def?.rate) return `${label}: ${Math.round(observed * 100)}%, usually about ${Math.round(usual * 100)}%`;
  const count = smallCount;
  const text = `${label}: ${count(observed)}${a.method === 'weekly_poisson' ? ' in 7 days' : ''}, usually ${usual > 0 && usual < 5 ? '' : 'about '}${count(usual)}`;
  if ((observed > 0 && observed < 5) || usual < 5) return text;
  const pct = Math.round(((observed - usual) / usual) * 100);
  return `${text} (${pct > 0 ? '+' : ''}${pct}%)`;
}

const SETTING_LABEL: Record<string, string> = {
  timezone: 'report time zone', snippet_version: 'tracker version', tracking_mode: 'tracking mode',
  aggregate_measurement: 'aggregate measurement', conversion_goals: 'conversion goals', is_active: 'site on or off',
  consent_setup: 'consent setup', consent_cmp: 'consent tool', server_logs: 'server log import', ga4: 'Google Analytics import',
};
const UPTIME_LABEL: Record<string, string> = {
  down: 'The site did not answer', snippet_missing: 'The CortIQ snippet was missing from the home page',
};
const CONVERSION_LABEL: Record<string, string> = {
  goal_silent: 'A goal stopped recording conversions', form_zero_completions: 'A form had starts but no completions',
  form_abandon_spike: 'More visitors than usual left a form',
};

const metric = (e: DiagnosticEvidence): string => SERIES[e.subject.metric as SeriesKey]?.label ?? 'Another signal';
const period = (e: DiagnosticEvidence): string => (e.period.from === e.period.to ? `on ${e.period.from}` : `${e.period.from} to ${e.period.to}`);

/** One sentence per piece of evidence; the anomalies themselves are shown by anomalySentence. */
export function evidenceSentence(e: DiagnosticEvidence): string {
  const value = e.subject.value ?? '';
  switch (e.kind) {
    case 'sibling_signal_steady': return `${metric(e)} stayed at its usual level`;
    case 'sibling_signal_moved': return `${metric(e)} changed in the same period`;
    case 'existing_alert':
      if (e.source === 'uptime_alerts') return `${UPTIME_LABEL[value] ?? 'Uptime alert'}, ${period(e)}`;
      if (e.source === 'conversion_alerts') return `${CONVERSION_LABEL[value] ?? 'Conversion alert'}, ${period(e)}`;
      return `No data arrived for a while: ${pipelineLabel(value)}, ${period(e)}`;
    case 'setting_change': return `Setting changed: ${SETTING_LABEL[value] ?? value.replace(/_/g, ' ')}, ${period(e)}`;
    case 'snippet_version_change': return `The tracker version changed, ${period(e)}`;
    case 'import_run': return `Data was imported: ${SETTING_LABEL[value] ?? value.replace(/_/g, ' ')}, ${period(e)}`;
    case 'bot_signal': return `More filtered bot traffic than usual: up to ${smallCount(e.observed ?? 0)} hits in a day`;
    case 'coverage_gap': return `Some days had no signal, so zero and missing data look the same, ${period(e)}`;
    case 'breakdown_concentration': return 'Most of the change is in one part of the traffic';
    case 'breakdown_spread': return 'The change is spread over all parts of the traffic';
    case 'external_source_moved': return 'An external source changed in the same period';
    case 'external_source_steady': return 'An external source stayed at its usual level';
    default: return `${e.kind.replace(/_/g, ' ')}, ${period(e)}`;
  }
}

export type EvidenceRole = 'for' | 'against' | 'context';
/** How each piece of evidence relates to the headline cause. Without one single cause, everything is context. */
export function evidenceList(headline: Headline, hypotheses: Hypothesis[], evidence: DiagnosticEvidence[]): { id: string; role: EvidenceRole; text: string }[] {
  const h = hypotheses.find((x) => x.cause === headline);
  const role = (id: string): EvidenceRole => (h?.against.includes(id) ? 'against' : h?.for.includes(id) ? 'for' : 'context');
  const order: EvidenceRole[] = ['for', 'against', 'context'];
  return evidence.filter((e) => e.kind !== 'series_anomaly')
    .map((e) => ({ id: e.id, role: role(e.id), text: evidenceSentence(e) }))
    .sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role));
}

/** What to do next: one fixed sentence per cause, sharper when an alert says what is broken. */
export function nextStep(headline: Headline, evidence: DiagnosticEvidence[]): string {
  const alert = evidence.find((e) => e.kind === 'existing_alert' && e.source === 'uptime_alerts')?.subject.value;
  switch (headline) {
    case 'measurement_fault':
      if (alert === 'snippet_missing') return 'Check that the CortIQ snippet is in the HTML of the home page.';
      if (alert === 'down') return 'Check with the web host why the site did not answer.';
      return 'Run Tracking Check on a page of the site to see whether the tracker loads and sends.';
    case 'configuration_change': return 'Check that the change listed here was meant, and that the numbers settle on the new level.';
    case 'real_change': return 'Compare sources and pages for these days with the days before.';
    case 'bot_traffic': return 'Look at the filtered traffic for these days before you use the numbers.';
    default: return 'Check the site and its settings for these days. The data does not point to one cause.';
  }
}

export interface IncidentPoint { day: string; value: number | null; band: [number, number] | null; usual: number }
/**
 * Daily values with the usual level. A day without measurement is null, never 0. The expected range is per day only for
 * the daily method: the other methods judge 7 days together, so they get the usual level and no range.
 */
export function incidentPoints(points: SeriesPoint[], a: { series: string; method: string; expected: { median: number; low: number; high: number } }): IncidentPoint[] {
  const rate = SERIES[a.series as SeriesKey]?.rate ?? false;
  const usual = a.method === 'weekly_poisson' ? a.expected.median / 7 : a.expected.median;
  return [...points].sort((x, y) => x.day.localeCompare(y.day)).map((p) => {
    const measured = p.coverage === 'measured' && p.value !== null;
    const value = !measured ? null : rate ? (p.denominator ? Number(p.value) / Number(p.denominator) : null) : Number(p.value);
    return { day: p.day, value, usual, band: a.method === 'daily' ? [a.expected.low, a.expected.high] : null };
  });
}
