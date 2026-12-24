// Evidence for one incident (spec §6, §8): its anomalies, sibling series, coverage gaps, site changes, overlapping
// alerts and the aggregate bot counter. Pure: run.ts loads the rows and passes them in. Breakdown, health check,
// external source and Tracking Check evidence arrive in PR 3. Subject values are always strings
// (isDiagnosticEvidence). Only uptime down/snippet_missing are direct evidence (§10, DIRECT_EVIDENCE_RULES).
import type { SeriesKey, SeriesPoint } from './series.ts';
import { SERIES, seriesForChange } from './series.ts';
import type { AnomalyKind, Band, Method } from './baseline.ts';
import { median } from './baseline.ts';
import type { Collector, DiagnosticEvidence, EvidenceKind } from './evidence.ts';
import { DIAGNOSIS_RULES_VERSION, THRESHOLDS as T } from './thresholds.ts';
import { addDays } from '../site-time.ts';

export interface Subject { form_id?: string; goal_id?: string }
export interface AnomalyRow {
  id: string;
  series: SeriesKey;
  subject: Subject;
  kind: AnomalyKind;
  method: Method;
  day_from: string;
  day_to: string;
  observed: number;
  expected: Band;
  score: number;
  p: number | null;
  tests_in_family: number;
  status: 'open' | 'resolved';
  incident_id: string | null;
}
export interface ChangeRow { changed_at: string; day: string; kind: 'setting' | 'snippet_version' | 'import_run'; setting: string; source: string }
export type AlertTable = 'uptime_alerts' | 'pipeline_alerts' | 'conversion_alerts';
export interface AlertRow { table: AlertTable; id: string; kind: string; subject: string | null; opened_day: string; resolved_day: string | null }
export interface BotDay { day: string; hits: number }
export interface CollectInput {
  anomalies: AnomalyRow[];
  series: Map<string, SeriesPoint[]>;   // targetKey → points, siblings included
  changes: ChangeRow[];
  alerts: AlertRow[];
  botDays: BotDay[];
  /** targetKey → days of known anomalies or faults on that series: never part of what a sibling is compared with. */
  excluded?: Map<string, Set<string>>;
}

export const targetKey = (series: string, subject: Subject = {}): string =>
  `${series}|${subject.form_id ?? ''}|${subject.goal_id ?? ''}`;

export const SIBLINGS: Record<SeriesKey, SeriesKey[]> = {
  sessions: ['page_views', 'consent_choices'],
  page_views: ['sessions', 'consent_choices'],
  aggregate_visits: ['page_views', 'consent_choices'],
  consent_choices: ['page_views', 'aggregate_visits'],
  analytics_accept_rate: ['consent_choices'],
  form_starts: ['page_views'],
  form_completions: ['form_starts'],
  form_completion_rate: ['form_starts'],
  goal_conversions: ['sessions', 'page_views'],
  server_hits: [],
};

/** The anomaly's form/goal when the sibling is per form/goal of the same kind; otherwise the whole site. */
export function siblingSubject(sibling: SeriesKey, anomaly: AnomalyRow): Subject {
  const kind = SERIES[sibling].subject;
  return kind && kind === SERIES[anomaly.series].subject ? { ...anomaly.subject } : {};
}

export const changeRef = (c: ChangeRow): string => `${c.source}:${c.setting}:${c.changed_at}`;

const CHANGE_KIND: Record<ChangeRow['kind'], EvidenceKind> =
  { setting: 'setting_change', snippet_version: 'snippet_version_change', import_run: 'import_run' };

/** Uptime kinds that observe the collector itself (DIRECT_EVIDENCE_RULES: `uptime.<kind>`). */
const DIRECT_UPTIME = new Set(['down', 'snippet_missing']);

const evSubject = (metric: string, s: Subject) =>
  ({ metric, ...(s.form_id ? { formId: s.form_id } : {}), ...(s.goal_id ? { goalId: s.goal_id } : {}) });

const isMeasured = (p: SeriesPoint | undefined): p is SeriesPoint & { value: number } =>
  !!p && p.coverage === 'measured' && p.value !== null;

function siblingVerdict(points: SeriesPoint[], from: string, to: string, excluded: Set<string> = new Set()) {
  const byDay = new Map(points.map((p) => [p.day, p]));
  const cur: number[] = [];
  let complete = true;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const p = byDay.get(d);
    if (isMeasured(p)) cur.push(p.value); else complete = false;
  }
  if (!cur.length) return null;
  const ref: number[] = [];
  const older: number[] = [];
  // The last fallbackDays undisturbed days, and the days before them.
  for (let i = 1, n = 0; i <= T.historyDays; i++) {
    const d = addDays(from, -i);
    if (excluded.has(d)) continue;
    n++;
    const p = byDay.get(d);
    if (isMeasured(p)) (n <= T.fallbackDays ? ref : older).push(p.value);
  }
  if (ref.length < T.fallbackMin) return null;
  const r = median(ref);
  if (!(r > 0)) return null;
  const observed = cur.reduce((a, b) => a + b, 0) / cur.length;
  const rel = (observed - r) / r;
  let kind: EvidenceKind | null = Math.abs(rel) <= T.siblingSteadyChange ? 'sibling_signal_steady'
    : Math.abs(rel) >= T.siblingMovedChange ? 'sibling_signal_moved' : null;
  // A sibling that fell weeks ago and stayed down looks steady next to its own lower days, and a real traffic drop
  // would be headlined as a measurement fault. Steady therefore has to hold against the older days too.
  if (kind === 'sibling_signal_steady' && older.length >= T.fallbackMin) {
    const o = median(older);
    if (o > 0 && Math.abs(observed - o) / o > T.siblingSteadyChange) kind = null;
  }
  if (!kind) return null;
  return { kind, observed, complete,
    expected: { median: r, low: r * (1 - T.siblingSteadyChange), high: r * (1 + T.siblingSteadyChange) } };
}

export function collectEvidence(input: CollectInput): DiagnosticEvidence[] {
  const out: DiagnosticEvidence[] = [];
  const push = (e: Omit<DiagnosticEvidence, 'id' | 'rulesVersion'>) =>
    out.push({ id: `e${out.length + 1}`, ...e, rulesVersion: DIAGNOSIS_RULES_VERSION });
  const { anomalies } = input;
  if (!anomalies.length) return out;
  const minFrom = anomalies.reduce((m, a) => (a.day_from < m ? a.day_from : m), anomalies[0].day_from);
  const maxTo = anomalies.reduce((m, a) => (a.day_to > m ? a.day_to : m), anomalies[0].day_to);

  for (const a of anomalies) {
    push({ kind: 'series_anomaly', source: 'measurement_anomalies',
      subject: { ...evSubject(a.series, a.subject), collector: SERIES[a.series].collector },
      period: { from: a.day_from, to: a.day_to }, observed: a.observed,
      expected: { median: a.expected.median, low: a.expected.low, high: a.expected.high },
      level: 'observed', confidence: 'confirmed', ruleId: `mi.detector.${a.method}`,
      refs: [{ table: 'measurement_anomalies', id: a.id }] });
  }

  // Targets and their siblings, each once: siblings give steady/moved evidence, all of them give coverage gaps.
  const targets = new Map<string, SeriesKey>();
  for (const a of anomalies) targets.set(targetKey(a.series, a.subject), a.series);
  const seen = new Set<string>();
  for (const a of anomalies) {
    for (const sib of SIBLINGS[a.series]) {
      const subject = siblingSubject(sib, a);
      const key = targetKey(sib, subject);
      if (!targets.has(key)) targets.set(key, sib);
      if (seen.has(key)) continue;
      seen.add(key);
      const points = input.series.get(key);
      const v = points ? siblingVerdict(points, a.day_from, a.day_to, input.excluded?.get(key)) : null;
      if (!v) continue;
      push({ kind: v.kind, source: SERIES[sib].source, subject: evSubject(sib, subject),
        period: { from: a.day_from, to: a.day_to }, observed: v.observed, expected: v.expected, level: 'observed',
        confidence: v.complete ? 'confirmed' : 'suspected', ruleId: 'mi.sibling.window' });
    }
  }

  const gaps = new Map<Collector, { from: string; to: string }>();
  for (const [key, s] of targets) {
    for (const p of input.series.get(key) ?? []) {
      if (p.day < minFrom || p.day > maxTo || p.coverage === 'measured') continue;
      const c = SERIES[s].collector;
      const g = gaps.get(c);
      gaps.set(c, g ? { from: p.day < g.from ? p.day : g.from, to: p.day > g.to ? p.day : g.to } : { from: p.day, to: p.day });
    }
  }
  for (const [collector, period] of gaps) {
    push({ kind: 'coverage_gap', source: 'get_measurement_series', subject: { collector }, period, observed: null,
      level: 'observed', confidence: 'suspected', ruleId: 'mi.coverage.gap' });
  }

  const series = new Set<string>(anomalies.map((a) => a.series));
  for (const c of input.changes) {
    if (c.day < addDays(minFrom, -7) || c.day > maxTo) continue;
    if (!seriesForChange(c.setting).some((s) => series.has(s))) continue;
    push({ kind: CHANGE_KIND[c.kind], source: 'site_changes', subject: { value: c.setting },
      period: { from: c.day, to: c.day }, level: 'configuration', confidence: 'confirmed', ruleId: 'mi.change.window',
      refs: [{ table: 'site_changes', id: changeRef(c) }] });
  }

  for (const al of input.alerts) {
    const end = al.resolved_day ?? maxTo;
    if (al.opened_day > maxTo || end < minFrom) continue;
    if (al.table === 'conversion_alerts'
      && !anomalies.some((a) => al.subject !== null && (a.subject.form_id === al.subject || a.subject.goal_id === al.subject))) continue;
    const direct = al.table === 'uptime_alerts' && DIRECT_UPTIME.has(al.kind);
    push({ kind: 'existing_alert', source: al.table,
      subject: { value: al.kind, ...(direct && al.kind === 'snippet_missing' ? { collector: 'tracker' as const } : {}) },
      period: { from: al.opened_day, to: end }, level: 'observed',
      confidence: direct ? 'confirmed' : 'suspected', ruleId: direct ? `uptime.${al.kind}` : 'mi.alert.overlap',
      refs: [{ table: al.table, id: al.id }], ...(direct ? { direct: true } : {}) });
  }

  const hits = new Map(input.botDays.map((b) => [b.day, b.hits]));
  const ref = median(Array.from({ length: T.fallbackDays }, (_, i) => hits.get(addDays(minFrom, -(i + 1))) ?? 0));
  let peak = 0;
  for (let d = minFrom; d <= maxTo; d = addDays(d, 1)) peak = Math.max(peak, hits.get(d) ?? 0);
  if (peak >= T.botSignalMin && peak > T.botSignalFactor * ref) {
    push({ kind: 'bot_signal', source: 'aggregate_filtered_daily', subject: {}, period: { from: minFrom, to: maxTo },
      observed: peak, expected: { median: ref, low: 0, high: T.botSignalFactor * ref }, level: 'observed',
      confidence: 'suspected', ruleId: 'mi.bot.filtered' });
  }
  return out;
}

export function refKeys(evidence: { refs?: { table: string; id: string }[] }[]): Set<string> {
  const keys = new Set<string>();
  for (const e of evidence) for (const r of e.refs ?? []) keys.add(`${r.table}:${r.id}`);
  return keys;
}
