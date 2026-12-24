import { expect, it } from 'vitest';
import { anomalySentence, evidenceList, incidentPoints, nextStep } from './incidentCopy';
import type { DiagnosticEvidence } from '../../supabase/functions/_shared/measurement-intel/evidence.ts';

it('shows no exact count and no percentage below 5', () => {
  expect(anomalySentence({ series: 'form_completions', observed: 3, expected: { median: 20 } })).toBe('Form completions: fewer than 5, usually about 20');
  expect(anomalySentence({ series: 'form_completions', observed: 40, expected: { median: 2 } })).toBe('Form completions: 40, usually fewer than 5');
});
it('a real zero is shown as zero, larger counts get a percentage', () => {
  expect(anomalySentence({ series: 'form_completions', observed: 0, expected: { median: 20 } })).toBe('Form completions: 0, usually about 20 (-100%)');
  expect(anomalySentence({ series: 'page_views', observed: 1500, expected: { median: 1000 } })).toBe('Page views: 1,500, usually about 1,000 (+50%)');
});
it('a weekly total says it is a week', () => {
  expect(anomalySentence({ series: 'page_views', method: 'weekly_poisson', observed: 15, expected: { median: 57 } })).toBe('Page views: 15 in 7 days, usually about 57 (-74%)');
});

const ev = (id: string, kind: DiagnosticEvidence['kind'], x: Partial<DiagnosticEvidence> = {}): DiagnosticEvidence => ({
  id, kind, source: 'x', subject: {}, period: { from: '2026-12-01', to: '2026-12-02' }, level: 'observed', confidence: 'confirmed', ruleId: 'r', rulesVersion: 'v', ...x });

it('evidence is split into for, against and context of the headline cause', () => {
  const evidence = [ev('e1', 'series_anomaly'), ev('e2', 'sibling_signal_moved', { subject: { metric: 'sessions' } }),
    ev('e3', 'existing_alert', { source: 'uptime_alerts', subject: { value: 'snippet_missing' } }), ev('e4', 'bot_signal', { observed: 3 })];
  const hypotheses = [{ cause: 'measurement_fault' as const, support: 'moderate' as const, for: ['e3'], against: ['e2'] }];
  const list = evidenceList('measurement_fault', hypotheses, evidence);
  expect(list.map((e) => [e.id, e.role])).toEqual([['e3', 'for'], ['e2', 'against'], ['e4', 'context']]);
  expect(list[1].text).toBe('Sessions changed in the same period');
  expect(list[2].text).toContain('fewer than 5 hits');
  expect(evidenceList('unknown', hypotheses, evidence).every((e) => e.role === 'context')).toBe(true);
  expect(nextStep('measurement_fault', evidence)).toContain('snippet');
});
it('chart: unmeasured days are gaps, a weekly baseline becomes a daily level without a range', () => {
  const p = (day: string, value: number | null, coverage: 'measured' | 'unknown', denominator: number | null = null) => ({ day, value, coverage, denominator });
  const expected = { median: 70, low: 35, high: 105 };
  expect(incidentPoints([p('2026-12-02', null, 'unknown'), p('2026-12-01', 0, 'measured')], { series: 'page_views', method: 'weekly_poisson', expected }))
    .toEqual([{ day: '2026-12-01', value: 0, usual: 10, band: null }, { day: '2026-12-02', value: null, usual: 10, band: null }]);
  expect(incidentPoints([p('2026-12-01', 80, 'measured')], { series: 'page_views', method: 'daily', expected })[0].band).toEqual([35, 105]);
  const rate = { series: 'form_completion_rate', method: 'rate', expected: { median: 0.5, low: 0.4, high: 0.6 } };
  expect(incidentPoints([p('2026-12-01', 1, 'measured', 4), p('2026-12-02', 0, 'measured', 0)], rate).map((r) => r.value)).toEqual([0.25, null]);
});
