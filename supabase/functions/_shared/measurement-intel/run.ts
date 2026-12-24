// One site day of the detector (spec §7.3, §7.4, §8.1, §9): per-target open/extend/resolve, grouping into incidents,
// an appended diagnosis when it changed, quality periods — returned as ONE payload that the store applies atomically
// under the run contract. All I/O goes through `Store`, so the Edge Function, the tests and the backtest run the same
// code. Shadow mode: nothing here sends, notifies or calls an AI.
import type { SeriesKey, SeriesPoint } from './series.ts';
import { MATERIAL_SETTINGS, SERIES, SERIES_KEYS, seriesForChange } from './series.ts';
import type { DiagnosticEvidence } from './evidence.ts';
import { EVIDENCE_SCHEMA_VERSION } from './evidence.ts';
import type { Verdict } from './baseline.ts';
import { stepSeries } from './detect.ts';
import type { Headline, Hypothesis, Support } from './diagnosis.ts';
import { diagnose, diagnosisKey, headlineSupport, isImmediate } from './diagnosis.ts';
import type { AlertRow, AnomalyRow, BotDay, ChangeRow, Subject } from './collect.ts';
import { collectEvidence, refKeys, targetKey } from './collect.ts';
import type { GroupContext, IncidentRow, QualityPeriodInput } from './incidents.ts';
import { chooseIncident, incidentResolved, qualityRows } from './incidents.ts';
import { DETECTOR_VERSION, DIAGNOSIS_RULES_VERSION, SETTLE_HOURS, THRESHOLDS as T } from './thresholds.ts';
import { addDays, todayInZone, zonedMidnightUtc } from '../site-time.ts';

export interface Claim { run_id: string; attempts: number; site_id: string; day: string; timezone: string; goal_ids: string[] }

export class SeriesError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'SeriesError';
    this.code = code;
  }
}

export class StaleRunError extends Error {
  constructor(runId: string) {
    super(`run ${runId} is no longer running with this attempt`);
    this.name = 'StaleRunError';
  }
}

export interface AnomalyWrite extends AnomalyRow { is_new: boolean; detector_version: string }
export interface IncidentWrite {
  id: string;
  is_new: boolean;
  day_from: string;
  day_to: string;
  status: 'open' | 'resolved';
  headline_cause: Headline;
  headline_support: Support;
  immediate: boolean;
  current_diagnosis_id: string | null;
}
export interface DiagnosisWrite {
  id: string;
  incident_id: string;
  seq: number;
  detector_version: string;
  rules_version: string;
  evidence_schema_version: number;
  headline_cause: Headline;
  hypotheses: Hypothesis[];
  evidence: DiagnosticEvidence[];
}
export interface QualityWrite extends QualityPeriodInput { incident_id: string }
export interface RunCounts {
  series: number;
  skipped: number;
  opened: number;
  extended: number;
  resolved: number;
  incidentsOpened: number;
  incidentsResolved: number;
  diagnoses: number;
}
export interface ApplyPayload {
  anomalies: AnomalyWrite[];
  incidents: IncidentWrite[];
  diagnoses: DiagnosisWrite[];
  quality: { incident_ids: string[]; rows: QualityWrite[] };
  counts: RunCounts;
}

export interface Store {
  recoverStaleRuns(): Promise<number>;
  claimSiteDays(limit: number): Promise<Claim[]>;
  applySiteDay(claim: Claim, payload: ApplyPayload): Promise<void>;
  failRun(claim: Claim, error: string): Promise<void>;
  series(siteId: string, key: SeriesKey, from: string, to: string, subject: Subject | null): Promise<SeriesPoint[]>;
  topForms(siteId: string, from: string, to: string, limit: number): Promise<string[]>;
  excludedDays(siteId: string, key: SeriesKey, subject: Subject, from: string, to: string): Promise<Set<string>>;
  openAnomalies(siteId: string): Promise<AnomalyRow[]>;
  openIncidents(siteId: string): Promise<IncidentRow[]>;
  incidentAnomalies(incidentIds: string[]): Promise<AnomalyRow[]>;
  changes(siteId: string, from: string, to: string, timezone: string): Promise<ChangeRow[]>;
  alerts(siteId: string, from: string, to: string, timezone: string): Promise<AlertRow[]>;
  botDays(siteId: string, from: string, to: string): Promise<BotDay[]>;
}

/** Hours after a local day ends before the detector may read it: the slowest collector it reads (§7.3 step 8). */
export const DETECTOR_SETTLE_HOURS = Math.max(...SERIES_KEYS.map((k) => SETTLE_HOURS[SERIES[k].collector]));

/** The latest catchUpDays settled site days, oldest first. Today is never settled. */
export function claimWindow(now: Date, timezone: string): string[] {
  const today = todayInZone(timezone, now);
  let last = addDays(today, -1);
  if (zonedMidnightUtc(today, timezone).getTime() + DETECTOR_SETTLE_HOURS * 3_600_000 > now.getTime()) last = addDays(today, -2);
  return Array.from({ length: T.catchUpDays }, (_, i) => addDays(last, i - T.catchUpDays + 1));
}

/** Day c of the latest MATERIAL_SETTINGS change on or before `day` that can move `series` (re-baseline, §7.3). */
export function rebaselineDay(changes: ChangeRow[], series: SeriesKey, day: string): string | null {
  let c: string | null = null;
  for (const ch of changes) {
    if (ch.day > day || !(MATERIAL_SETTINGS as readonly string[]).includes(ch.setting)) continue;
    if (!seriesForChange(ch.setting).includes(series)) continue;
    if (c === null || ch.day > c) c = ch.day;
  }
  return c;
}

const FORM_SERIES: SeriesKey[] = ['form_starts', 'form_completions', 'form_completion_rate'];
const SITE_SERIES: SeriesKey[] = SERIES_KEYS.filter((k) => SERIES[k].subject === null);
const hasSubject = (s: Subject) => !!(s.form_id || s.goal_id);
const zero = (): RunCounts =>
  ({ series: 0, skipped: 0, opened: 0, extended: 0, resolved: 0, incidentsOpened: 0, incidentsResolved: 0, diagnoses: 0 });

function band(v: Verdict) {
  const e = v.expected ?? { median: 0, low: 0, high: 0 };
  return { median: e.median, low: e.low, high: e.high };
}

function addDaysOf(from: string, to: string, into: Set<string>) {
  for (let d = from; d <= to; d = addDays(d, 1)) into.add(d);
}

export async function evaluateSiteDay(store: Store, claim: Claim,
  newId: () => string = () => crypto.randomUUID()): Promise<ApplyPayload> {
  const { site_id: site, day, timezone } = claim;
  const counts = zero();
  const from = addDays(day, -T.historyDays);

  const forms = await store.topForms(site, addDays(day, -(T.topFormsDays - 1)), day, T.maxSubjects);
  const targets: { series: SeriesKey; subject: Subject }[] = [
    ...SITE_SERIES.map((series) => ({ series, subject: {} })),
    { series: 'goal_conversions', subject: {} },
    ...forms.flatMap((form_id) => FORM_SERIES.map((series) => ({ series, subject: { form_id } }))),
    ...claim.goal_ids.slice(0, T.maxSubjects).map((goal_id) => ({ series: 'goal_conversions' as SeriesKey, subject: { goal_id } })),
  ];
  const series = new Map<string, SeriesPoint[]>();
  const loaded: typeof targets = [];
  for (const t of targets) {
    try {
      series.set(targetKey(t.series, t.subject), await store.series(site, t.series, from, day, hasSubject(t.subject) ? t.subject : null));
      loaded.push(t);
    } catch (e) {
      if (e instanceof SeriesError) { counts.skipped++; continue; }
      throw e;
    }
  }
  counts.series = loaded.length;
  const m = loaded.length;

  const [changes, alerts, botDays, openAnomalies, incidents] = await Promise.all([
    store.changes(site, from, day, timezone),
    store.alerts(site, from, day, timezone),
    store.botDays(site, from, day),
    store.openAnomalies(site),
    store.openIncidents(site),
  ]);

  // 1. Detector: one step per target.
  const writes = new Map<string, AnomalyWrite>();
  const excludedByKey = new Map<string, Set<string>>();
  const openByKey = new Map(openAnomalies.map((a) => [targetKey(a.series, a.subject), a]));
  for (const t of loaded) {
    const key = targetKey(t.series, t.subject);
    const cur = openByKey.get(key) ?? null;
    const excluded = await store.excludedDays(site, t.series, t.subject, from, day);
    if (cur) addDaysOf(cur.day_from, cur.day_to, excluded);
    excludedByKey.set(key, excluded);
    const { action, verdict } = stepSeries(series.get(key) ?? [], day, cur, excluded,
      { rate: SERIES[t.series].rate, testsInFamily: m, rebaselineFrom: rebaselineDay(changes, t.series, day) });
    if (action === 'open') {
      const row: AnomalyWrite = { id: newId(), is_new: true, series: t.series, subject: { ...t.subject },
        kind: verdict.kind ?? 'drop', method: verdict.method ?? 'daily',
        day_from: addDays(day, 1 - (verdict.windowDays ?? 1)), day_to: day, observed: verdict.observed ?? 0,
        expected: band(verdict), score: verdict.score ?? 0, p: verdict.p, tests_in_family: m,
        status: 'open', incident_id: null, detector_version: DETECTOR_VERSION };
      writes.set(row.id, row);
      counts.opened++;
    } else if (action === 'extend' && cur) {
      writes.set(cur.id, { ...cur, is_new: false, detector_version: DETECTOR_VERSION, day_to: day,
        observed: verdict.observed ?? 0, expected: band(verdict), score: verdict.score ?? 0, p: verdict.p,
        tests_in_family: m, kind: verdict.kind ?? cur.kind });
      counts.extended++;
    } else if (action === 'resolve' && cur) {
      writes.set(cur.id, { ...cur, is_new: false, detector_version: DETECTOR_VERSION, status: 'resolved' });
      counts.resolved++;
    }
  }

  // 2. Grouping (§9.1). Context = each open incident's anomalies and the evidence seen so far.
  const byId = new Map(incidents.map((i) => [i.id, i]));
  const ctx: GroupContext = { anomalies: new Map(), evidence: new Map() };
  for (const i of incidents) {
    ctx.anomalies.set(i.id, []);
    ctx.evidence.set(i.id, [...(i.current?.evidence ?? [])]);
  }
  for (const a of await store.incidentAnomalies(incidents.map((i) => i.id))) {
    if (a.incident_id) ctx.anomalies.get(a.incident_id)?.push(a);
  }
  const put = (a: AnomalyRow) => {
    const list = ctx.anomalies.get(a.incident_id!)!;
    const k = list.findIndex((x) => x.id === a.id);
    if (k >= 0) list[k] = a; else list.push(a);
  };
  const touched = new Set<string>();
  const created = new Set<string>();
  for (const i of incidents) if (i.current && i.current.rules_version !== DIAGNOSIS_RULES_VERSION) touched.add(i.id);
  for (const a of writes.values()) {
    if (a.incident_id) {
      if (byId.has(a.incident_id)) { put(a); touched.add(a.incident_id); }
      continue;
    }
    const own = collectEvidence({ anomalies: [a], series, changes, alerts, botDays, excluded: excludedByKey });
    let inc = chooseIncident(incidents, a, own, ctx);
    if (!inc) {
      inc = { id: newId(), day_from: a.day_from, day_to: a.day_to, status: 'open', headline_cause: 'unknown',
        headline_support: 'none', immediate: false, current: null };
      incidents.push(inc);
      byId.set(inc.id, inc);
      ctx.anomalies.set(inc.id, []);
      ctx.evidence.set(inc.id, []);
      created.add(inc.id);
      counts.incidentsOpened++;
    }
    if (a.day_from < inc.day_from) inc.day_from = a.day_from;
    if (a.day_to > inc.day_to) inc.day_to = a.day_to;
    a.incident_id = inc.id;
    put(a);
    ctx.evidence.get(inc.id)!.push(...own);
    touched.add(inc.id);
  }

  // 3. Diagnosis history, incident state and quality rows for every touched incident.
  const incidentWrites: IncidentWrite[] = [];
  const diagnoses: DiagnosisWrite[] = [];
  const quality: QualityWrite[] = [];
  for (const id of touched) {
    const inc = byId.get(id)!;
    const anomalies = ctx.anomalies.get(id)!;
    if (!anomalies.length) continue;
    const evidence = collectEvidence({ anomalies, series, changes, alerts, botDays, excluded: excludedByKey });
    const d = diagnose(evidence);
    const cur = inc.current;
    let currentId = cur?.id ?? null;
    const changed = !cur || diagnosisKey({ ...d, evidence }) !== diagnosisKey({ headline: cur.headline,
      hypotheses: cur.hypotheses, evidence: cur.evidence, rulesVersion: cur.rules_version });
    if (changed) {
      currentId = newId();
      diagnoses.push({ id: currentId, incident_id: id, seq: (cur?.seq ?? 0) + 1, detector_version: DETECTOR_VERSION,
        rules_version: d.rulesVersion, evidence_schema_version: EVIDENCE_SCHEMA_VERSION, headline_cause: d.headline,
        hypotheses: d.hypotheses, evidence });
      counts.diagnoses++;
    }
    const refs = refKeys(evidence);
    const attached = alerts.filter((al) => refs.has(`${al.table}:${al.id}`));
    const resolved = incidentResolved(anomalies, attached, day);
    incidentWrites.push({ id, is_new: created.has(id),
      day_from: anomalies.reduce((x, a) => (a.day_from < x ? a.day_from : x), anomalies[0].day_from),
      day_to: anomalies.reduce((x, a) => (a.day_to > x ? a.day_to : x), anomalies[0].day_to),
      status: resolved ? 'resolved' : 'open', headline_cause: d.headline, headline_support: headlineSupport(d),
      immediate: inc.immediate || isImmediate(d, evidence), current_diagnosis_id: currentId });
    for (const r of qualityRows(d, evidence, anomalies)) quality.push({ ...r, incident_id: id });
    if (resolved) counts.incidentsResolved++;
  }

  return { anomalies: [...writes.values()], incidents: incidentWrites, diagnoses,
    quality: { incident_ids: incidentWrites.map((i) => i.id), rows: quality }, counts };
}

export interface RunSummary extends RunCounts { days: number; failed: number; stale: number; recovered: number }

/** recover → (claim → evaluate → apply)* until nothing is claimable or the deadline passed. */
export async function runOnce(store: Store,
  { limit = 25, deadlineMs = Infinity, clock = () => Date.now() }: { limit?: number; deadlineMs?: number; clock?: () => number } = {},
): Promise<RunSummary> {
  const sum: RunSummary = { ...zero(), days: 0, failed: 0, stale: 0, recovered: 0 };
  sum.recovered = await store.recoverStaleRuns();
  while (clock() < deadlineMs) {
    const claims = await store.claimSiteDays(limit);
    if (!claims.length) break;
    for (const c of claims) {
      try {
        const payload = await evaluateSiteDay(store, c);
        await store.applySiteDay(c, payload);
        sum.days++;
        for (const k of Object.keys(payload.counts) as (keyof RunCounts)[]) sum[k] += payload.counts[k];
      } catch (e) {
        if (e instanceof StaleRunError) { sum.stale++; continue; }
        sum.failed++;
        await store.failRun(c, String((e as Error)?.message ?? e).slice(0, 200));
      }
    }
  }
  return sum;
}
