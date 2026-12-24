// Incident rules (spec §9.1, §9.2, §10): which open incident an anomaly joins (time window AND a relation, never time
// alone), which quality periods a diagnosis writes (confirmed_fault only with direct evidence), and when an incident is
// over (its anomalies and its attached alerts). Pure.
import type { Collector, DiagnosticEvidence } from './evidence.ts';
import { isDiagnosticEvidence } from './evidence.ts';
import type { Diagnosis, Headline, Hypothesis, Support } from './diagnosis.ts';
import { SUPPORT } from './diagnosis.ts';
import type { SeriesKey } from './series.ts';
import { SERIES } from './series.ts';
import type { AlertRow, AnomalyRow, Subject } from './collect.ts';
import { SIBLINGS, refKeys, siblingSubject, targetKey } from './collect.ts';
import { addDays } from '../site-time.ts';

export interface CurrentDiagnosis {
  id: string;
  seq: number;
  rules_version: string;
  headline: Headline;
  hypotheses: Hypothesis[];
  evidence: DiagnosticEvidence[];
}
export interface IncidentRow {
  id: string;
  day_from: string;
  day_to: string;
  status: 'open' | 'resolved';
  headline_cause: Headline;
  headline_support: Support;
  immediate: boolean;
  current: CurrentDiagnosis | null;
}
export interface QualityPeriodInput {
  series: SeriesKey | 'all';
  subject: Subject;
  day_from: string;
  day_to: string;
  status: 'partial' | 'suspected_fault' | 'confirmed_fault';
  basis: 'diagnosis' | 'coverage';
}
export interface GroupContext { anomalies: Map<string, AnomalyRow[]>; evidence: Map<string, DiagnosticEvidence[]> }

// Site-wide alerts attach to every overlapping incident, so sharing one says nothing about a common cause.
const GROUP_REF_SKIP = new Set(['measurement_anomalies', 'uptime_alerts', 'pipeline_alerts']);
// A switch of these is a method change for every series that day (§10 basis 'coverage').
const PARTIAL_SETTINGS = new Set(['timezone', 'tracking_mode', 'aggregate_measurement']);

const gapCollectors = (ev: DiagnosticEvidence[]): Set<Collector> =>
  new Set(ev.filter((e) => e.kind === 'coverage_gap' && e.subject.collector).map((e) => e.subject.collector as Collector));

function direction(ev: DiagnosticEvidence[]): number {
  const a = ev.find((e) => e.kind === 'series_anomaly' && typeof e.observed === 'number' && e.expected);
  return a ? Math.sign((a.observed as number) - a.expected!.median) : 0;
}

function concentrations(ev: DiagnosticEvidence[]): Set<string> {
  const dir = direction(ev);
  if (dir === 0) return new Set();
  return new Set(ev.filter((e) => e.kind === 'breakdown_concentration')
    .map((e) => `${e.subject.dimension ?? ''}|${e.subject.value ?? ''}|${dir}`));
}

/** b is one of a's siblings (same form/goal where the sibling is per form/goal). */
const isSibling = (a: AnomalyRow, b: AnomalyRow) =>
  SIBLINGS[a.series].includes(b.series) && targetKey(b.series, siblingSubject(b.series, a)) === targetKey(b.series, b.subject);

/** §9.1: within ±1 day of the incident AND at least one relation. `evidence` = the anomaly's own evidence. */
export function related(inc: IncidentRow, anomaly: AnomalyRow, evidence: DiagnosticEvidence[], ctx: GroupContext): boolean {
  if (anomaly.day_from > addDays(inc.day_to, 1) || anomaly.day_to < addDays(inc.day_from, -1)) return false;
  const members = ctx.anomalies.get(inc.id) ?? [];
  const incEvidence = ctx.evidence.get(inc.id) ?? inc.current?.evidence ?? [];

  const key = targetKey(anomaly.series, anomaly.subject);
  if (members.some((m) => targetKey(m.series, m.subject) === key)) return true;
  if (members.some((m) => isSibling(anomaly, m) || isSibling(m, anomaly))) return true;

  const collector = SERIES[anomaly.series].collector;
  const gaps = new Set([...gapCollectors(evidence), ...gapCollectors(incEvidence)]);
  if (gaps.has(collector) && members.some((m) => SERIES[m.series].collector === collector)) return true;

  const theirs = refKeys(incEvidence);
  for (const k of refKeys(evidence)) {
    if (!GROUP_REF_SKIP.has(k.slice(0, k.indexOf(':'))) && theirs.has(k)) return true;
  }

  const mine = concentrations(evidence);
  const other = concentrations(incEvidence);
  return [...mine].some((k) => other.has(k));
}

/** The oldest open incident the anomaly relates to; `open` is ordered oldest first. */
export function chooseIncident(open: IncidentRow[], anomaly: AnomalyRow, evidence: DiagnosticEvidence[],
  ctx: GroupContext): IncidentRow | null {
  return open.find((i) => i.status === 'open' && related(i, anomaly, evidence, ctx)) ?? null;
}

/**
 * Quality periods for an incident (§10). A measurement fault of at least moderate support marks every anomaly
 * suspected_fault, or confirmed_fault when a valid direct evidence item exists (DIRECT_EVIDENCE_RULES). A time zone,
 * tracking mode or aggregate measurement switch marks its own day partial for every series.
 */
export function qualityRows(d: Diagnosis, evidence: DiagnosticEvidence[], anomalies: AnomalyRow[]): QualityPeriodInput[] {
  const rows: QualityPeriodInput[] = [];
  const fault = d.hypotheses.find((h) => h.cause === 'measurement_fault');
  if (fault && SUPPORT.indexOf(fault.support) >= 2) {
    const confirmed = evidence.some((e) => e.direct === true && isDiagnosticEvidence(e));
    for (const a of anomalies) {
      rows.push({ series: a.series, subject: { ...a.subject }, day_from: a.day_from, day_to: a.day_to,
        status: confirmed ? 'confirmed_fault' : 'suspected_fault', basis: 'diagnosis' });
    }
  }
  const days = new Set<string>();
  for (const e of evidence) {
    if (e.kind !== 'setting_change' || !PARTIAL_SETTINGS.has(e.subject.value ?? '') || days.has(e.period.from)) continue;
    days.add(e.period.from);
    rows.push({ series: 'all', subject: {}, day_from: e.period.from, day_to: e.period.from, status: 'partial', basis: 'coverage' });
  }
  return rows;
}

/** §9.2: over when every anomaly is resolved and every attached alert was resolved by `asOf` (the evaluated day). */
export const incidentResolved = (anomalies: AnomalyRow[], attachedAlerts: AlertRow[], asOf: string): boolean =>
  anomalies.length > 0 && anomalies.every((a) => a.status === 'resolved')
  && attachedAlerts.every((al) => al.resolved_day !== null && al.resolved_day <= asOf);
