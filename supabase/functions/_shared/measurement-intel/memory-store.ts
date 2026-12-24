// In-memory Store for the tests and the backtest: one site, rows in arrays, the same run contract as the SQL RPCs
// (spec §7.4): one running run per site, stale re-claim with attempts + 1, failed after maxAttempts, days oldest first,
// an apply from an old attempt raises and writes nothing. An unknown goal throws SeriesError 22023.
import type { SeriesKey, SeriesPoint } from './series.ts';
import type { AlertRow, AnomalyRow, BotDay, ChangeRow, Subject } from './collect.ts';
import { targetKey } from './collect.ts';
import type { IncidentRow } from './incidents.ts';
import type { ApplyPayload, Claim, DiagnosisWrite, IncidentWrite, QualityWrite, RunCounts, Store } from './run.ts';
import { SeriesError, StaleRunError, claimWindow } from './run.ts';
import { DETECTOR_VERSION, DIAGNOSIS_RULES_VERSION, THRESHOLDS as T } from './thresholds.ts';
import { addDays } from '../site-time.ts';

export interface RunRow {
  id: string;
  day: string;
  attempts: number;
  status: 'running' | 'ok' | 'failed' | 'superseded';
  claimed_at: number;
  detector_version: string;
  rules_version: string;
  error: string | null;
  counts: RunCounts | null;
}
export type StoredAnomaly = AnomalyRow & { detector_version: string; visible_to_owner: boolean; run_id: string };
export type StoredIncident = Omit<IncidentWrite, 'is_new'> & { visible_to_owner: boolean; run_id: string };
export interface MemoryStoreInit {
  site?: { id: string; timezone: string; goal_ids: string[] };
  now?: Date;
  series?: Record<string, SeriesPoint[]>;   // targetKey → points
  forms?: string[];
  changes?: ChangeRow[];
  alerts?: AlertRow[];
  botDays?: BotDay[];
  unknownGoals?: string[];
}

const sameSubject = (a: Subject, b: Subject) => (a.form_id ?? '') === (b.form_id ?? '') && (a.goal_id ?? '') === (b.goal_id ?? '');
const clone = <X>(x: X): X => structuredClone(x);
const STALE_MS = T.staleRunMinutes * 60_000;
const ANOMALY_MUTABLE = ['day_to', 'observed', 'expected', 'score', 'p', 'tests_in_family', 'kind', 'status', 'incident_id'] as const;

export class MemoryStore implements Store {
  site: { id: string; timezone: string; goal_ids: string[] };
  now: Date;
  seriesData: Map<string, SeriesPoint[]>;
  forms: string[];
  changesList: ChangeRow[];
  alertsList: AlertRow[];
  botList: BotDay[];
  unknownGoals: Set<string>;
  runs: RunRow[] = [];
  anomalies: StoredAnomaly[] = [];
  incidents: StoredIncident[] = [];
  diagnoses: DiagnosisWrite[] = [];
  quality = new Map<string, QualityWrite[]>();
  seriesCalls = 0;
  private seq = 0;

  constructor(init: MemoryStoreInit = {}) {
    this.site = init.site ?? { id: 'site-1', timezone: 'UTC', goal_ids: [] };
    this.now = init.now ?? new Date();
    this.seriesData = new Map(Object.entries(init.series ?? {}));
    this.forms = init.forms ?? [];
    this.changesList = init.changes ?? [];
    this.alertsList = init.alerts ?? [];
    this.botList = init.botDays ?? [];
    this.unknownGoals = new Set(init.unknownGoals ?? []);
  }

  private current(r: RunRow) { return r.detector_version === DETECTOR_VERSION && r.rules_version === DIAGNOSIS_RULES_VERSION; }
  private stale(r: RunRow) { return r.status === 'running' && r.claimed_at < this.now.getTime() - STALE_MS; }
  private claimOf(r: RunRow): Claim {
    return { run_id: r.id, attempts: r.attempts, site_id: this.site.id, day: r.day, timezone: this.site.timezone,
      goal_ids: [...this.site.goal_ids] };
  }

  async recoverStaleRuns() {
    let n = 0;
    for (const r of this.runs) {
      if (!this.stale(r)) continue;
      if (!this.current(r)) { r.status = 'superseded'; n++; }
      else if (r.attempts >= T.maxAttempts) { r.status = 'failed'; r.error = r.error ?? 'stale'; n++; }
    }
    return n;
  }

  async claimSiteDays(limit: number) {
    if (limit < 1) return [];
    const again = this.runs.find((r) => this.stale(r) && this.current(r) && r.attempts < T.maxAttempts);
    if (again) {
      again.attempts++;
      again.claimed_at = this.now.getTime();
      return [this.claimOf(again)];
    }
    if (this.runs.some((r) => r.status === 'running')) return [];
    for (const day of claimWindow(this.now, this.site.timezone)) {
      if (this.runs.some((r) => r.day === day && this.current(r) && (r.status === 'ok' || r.status === 'failed'))) continue;
      const r: RunRow = { id: `r-${++this.seq}`, day, attempts: 1, status: 'running', claimed_at: this.now.getTime(),
        detector_version: DETECTOR_VERSION, rules_version: DIAGNOSIS_RULES_VERSION, error: null, counts: null };
      this.runs.push(r);
      return [this.claimOf(r)];
    }
    return [];
  }

  async applySiteDay(claim: Claim, p: ApplyPayload) {
    const run = this.runs.find((r) => r.id === claim.run_id);
    if (!run || run.status !== 'running' || run.attempts !== claim.attempts) throw new StaleRunError(claim.run_id);
    const x = clone(p);
    for (const i of x.incidents) {
      const { is_new, ...row } = i;
      if (is_new) this.incidents.push({ ...row, current_diagnosis_id: null, visible_to_owner: false, run_id: run.id });
    }
    this.diagnoses.push(...x.diagnoses);
    for (const i of x.incidents) {
      const { is_new: _n, ...row } = i;
      Object.assign(this.incidents.find((s) => s.id === i.id)!, row);
    }
    for (const a of x.anomalies) {
      const { is_new, ...row } = a;
      if (is_new) { this.anomalies.push({ ...row, visible_to_owner: false, run_id: run.id }); continue; }
      const s = this.anomalies.find((y) => y.id === a.id)!;
      for (const k of ANOMALY_MUTABLE) (s as Record<string, unknown>)[k] = row[k];
    }
    for (const id of x.quality.incident_ids) this.quality.set(id, x.quality.rows.filter((q) => q.incident_id === id));
    run.status = 'ok';
    run.counts = x.counts;
  }

  async failRun(claim: Claim, error: string) {
    const run = this.runs.find((r) => r.id === claim.run_id);
    if (!run || run.status !== 'running' || run.attempts !== claim.attempts) return;
    run.error = error.slice(0, 200);
    if (run.attempts >= T.maxAttempts) run.status = 'failed';
    else run.claimed_at = this.now.getTime() - STALE_MS - 60_000;   // claimable again at once
  }

  async series(_siteId: string, key: SeriesKey, from: string, to: string, subject: Subject | null) {
    this.seriesCalls++;
    if (subject?.goal_id && this.unknownGoals.has(subject.goal_id)) throw new SeriesError('22023', `unknown goal ${subject.goal_id}`);
    return clone((this.seriesData.get(targetKey(key, subject ?? {})) ?? []).filter((p) => p.day >= from && p.day <= to));
  }

  async topForms(_siteId: string, _from: string, _to: string, limit: number) { return this.forms.slice(0, limit); }

  async excludedDays(_siteId: string, key: SeriesKey, subject: Subject, from: string, to: string) {
    const out = new Set<string>();
    const add = (a: string, b: string) => {
      for (let d = a < from ? from : a; d <= (b > to ? to : b); d = addDays(d, 1)) out.add(d);
    };
    for (const rows of this.quality.values()) {
      for (const q of rows) {
        if (q.status === 'partial') continue;
        if (q.series === 'all' || (q.series === key && sameSubject(q.subject, subject))) add(q.day_from, q.day_to);
      }
    }
    for (const a of this.anomalies) if (a.series === key && sameSubject(a.subject, subject)) add(a.day_from, a.day_to);
    return out;
  }

  private row(a: StoredAnomaly): AnomalyRow {
    const { detector_version: _d, visible_to_owner: _v, run_id: _r, ...rest } = clone(a);
    return rest;
  }

  async openAnomalies() { return this.anomalies.filter((a) => a.status === 'open').map((a) => this.row(a)); }

  async openIncidents(): Promise<IncidentRow[]> {
    return this.incidents.filter((i) => i.status === 'open').map((i) => {
      const d = this.diagnoses.find((x) => x.id === i.current_diagnosis_id);
      return { id: i.id, day_from: i.day_from, day_to: i.day_to, status: i.status, headline_cause: i.headline_cause,
        headline_support: i.headline_support, immediate: i.immediate,
        current: d ? clone({ id: d.id, seq: d.seq, rules_version: d.rules_version, headline: d.headline_cause,
          hypotheses: d.hypotheses, evidence: d.evidence }) : null };
    });
  }

  async incidentAnomalies(incidentIds: string[]) {
    const ids = new Set(incidentIds);
    return this.anomalies.filter((a) => a.incident_id !== null && ids.has(a.incident_id)).map((a) => this.row(a));
  }

  async changes(_siteId: string, from: string, to: string) { return clone(this.changesList.filter((c) => c.day >= from && c.day <= to)); }
  async alerts(_siteId: string, from: string, to: string) {
    return clone(this.alertsList.filter((a) => a.opened_day <= to && (a.resolved_day ?? to) >= from));
  }
  async botDays(_siteId: string, from: string, to: string) { return clone(this.botList.filter((b) => b.day >= from && b.day <= to)); }
}
