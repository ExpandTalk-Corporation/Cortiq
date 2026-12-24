// Store over the service-role client (spec §7.4). The run contract goes through the mi_* RPCs (Task 6 migration);
// reads go through get_measurement_series, mi_top_forms, site_changes, the three alert tables and
// aggregate_filtered_daily. Instants are turned into site days with _shared/site-time.ts only.
import type { SeriesKey, SeriesPoint } from './series.ts';
import type { AlertRow, AlertTable, AnomalyRow, BotDay, ChangeRow, Subject } from './collect.ts';
import type { IncidentRow } from './incidents.ts';
import type { ApplyPayload, Claim, Store } from './run.ts';
import { DETECTOR_SETTLE_HOURS, SeriesError, StaleRunError } from './run.ts';
import { DETECTOR_VERSION, DIAGNOSIS_RULES_VERSION, MI_RUN_CONTRACT, THRESHOLDS as T } from './thresholds.ts';
import { addDays, dayInZone, rangeBoundsInZone } from '../site-time.ts';

interface DbError { code?: string; message: string }
// deno-lint-ignore no-explicit-any -- supabase-js rows are untyped here
// eslint-disable-next-line @typescript-eslint/no-explicit-any
interface Result { data: any; error: DbError | null }
/** The part of the supabase-js client the store uses. */
export interface Db {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<Result>;
  // deno-lint-ignore no-explicit-any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from(table: string): any;
}
// deno-lint-ignore no-explicit-any -- supabase-js rows are untyped here
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const ALERT_KIND: Record<AlertTable, string> = { uptime_alerts: 'kind', pipeline_alerts: 'pipeline', conversion_alerts: 'kind' };
const ANOMALY_COLS = 'id, series, subject, kind, method, day_from, day_to, observed, expected, score, p, tests_in_family, status, incident_id';
const VERSIONS = { p_detector_version: DETECTOR_VERSION, p_rules_version: DIAGNOSIS_RULES_VERSION };
const LIMITS = { p_stale_minutes: T.staleRunMinutes, p_max_attempts: T.maxAttempts };

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function rows(r: Result, what: string): Row[] {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return (r.data ?? []) as Row[];
}

function subjectOf(v: unknown): Subject {
  const s = (v && typeof v === 'object' ? v : {}) as Row;
  const out: Subject = {};
  if (typeof s.form_id === 'string') out.form_id = s.form_id;
  if (typeof s.goal_id === 'string') out.goal_id = s.goal_id;
  return out;
}

const sameSubject = (a: Subject, b: Subject) => (a.form_id ?? '') === (b.form_id ?? '') && (a.goal_id ?? '') === (b.goal_id ?? '');

function toAnomaly(r: Row): AnomalyRow {
  return {
    id: r.id, series: r.series, subject: subjectOf(r.subject), kind: r.kind, method: r.method,
    day_from: String(r.day_from), day_to: String(r.day_to), observed: Number(r.observed),
    expected: { median: Number(r.expected?.median), low: Number(r.expected?.low), high: Number(r.expected?.high) },
    score: Number(r.score), p: num(r.p), tests_in_family: Number(r.tests_in_family), status: r.status,
    incident_id: r.incident_id ?? null,
  };
}

export class SupabaseStore implements Store {
  db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  async recoverStaleRuns(): Promise<number> {
    const r = await this.db.rpc('mi_recover_stale_runs', { ...VERSIONS, ...LIMITS });
    if (r.error) throw new Error(`mi_recover_stale_runs: ${r.error.message}`);
    return Number(r.data ?? 0);
  }

  async claimSiteDays(limit: number): Promise<Claim[]> {
    const data = rows(await this.db.rpc('mi_claim_site_days', { p_limit: limit, ...VERSIONS,
      p_contract_version: MI_RUN_CONTRACT, p_catch_up_days: T.catchUpDays, p_settle_hours: DETECTOR_SETTLE_HOURS, ...LIMITS }),
    'mi_claim_site_days');
    return data.map((c) => ({ run_id: c.run_id, attempts: Number(c.attempts), site_id: c.site_id, day: String(c.day),
      timezone: c.timezone, goal_ids: c.goal_ids ?? [] }));
  }

  async applySiteDay(claim: Claim, payload: ApplyPayload): Promise<void> {
    const r = await this.db.rpc('mi_apply_site_day', { p_run_id: claim.run_id, p_attempt: claim.attempts, p_payload: payload });
    if (!r.error) return;
    if (r.error.code === '55000') throw new StaleRunError(claim.run_id);
    throw new Error(`mi_apply_site_day: ${r.error.message}`);
  }

  async failRun(claim: Claim, error: string): Promise<void> {
    const r = await this.db.rpc('mi_fail_run', { p_run_id: claim.run_id, p_attempt: claim.attempts, p_error: error, ...LIMITS });
    if (r.error) throw new Error(`mi_fail_run: ${r.error.message}`);
  }

  async series(siteId: string, key: SeriesKey, from: string, to: string, subject: Subject | null): Promise<SeriesPoint[]> {
    const r = await this.db.rpc('get_measurement_series',
      { p_site_id: siteId, p_series: key, p_from: from, p_to: to, p_subject: subject });
    if (r.error) {
      if (r.error.code === '22023') throw new SeriesError('22023', r.error.message);
      throw new Error(`series ${key}: ${r.error.message}`);
    }
    return ((r.data ?? []) as Row[]).map((p) => ({ day: String(p.day), value: num(p.value), denominator: num(p.denominator),
      coverage: p.coverage }));
  }

  async topForms(siteId: string, from: string, to: string, limit: number): Promise<string[]> {
    return rows(await this.db.rpc('mi_top_forms', { p_site_id: siteId, p_from: from, p_to: to, p_limit: limit }), 'mi_top_forms')
      .map((f) => f.form_id);
  }

  async excludedDays(siteId: string, key: SeriesKey, subject: Subject, from: string, to: string): Promise<Set<string>> {
    const out = new Set<string>();
    const add = (a: string, b: string) => {
      for (let d = a < from ? from : a; d <= (b > to ? to : b); d = addDays(d, 1)) out.add(d);
    };
    const quality = rows(await this.db.from('measurement_quality_periods').select('series, subject, day_from, day_to, status')
      .eq('site_id', siteId).neq('status', 'partial').lte('day_from', to).gte('day_to', from), 'measurement_quality_periods');
    for (const q of quality) {
      if (q.series === 'all' || (q.series === key && sameSubject(subjectOf(q.subject), subject))) add(String(q.day_from), String(q.day_to));
    }
    const anomalies = rows(await this.db.from('measurement_anomalies').select('subject, day_from, day_to')
      .eq('site_id', siteId).eq('series', key).lte('day_from', to).gte('day_to', from), 'measurement_anomalies');
    for (const a of anomalies) if (sameSubject(subjectOf(a.subject), subject)) add(String(a.day_from), String(a.day_to));
    return out;
  }

  async openAnomalies(siteId: string): Promise<AnomalyRow[]> {
    return rows(await this.db.from('measurement_anomalies').select(ANOMALY_COLS).eq('site_id', siteId).eq('status', 'open'),
      'measurement_anomalies').map(toAnomaly);
  }

  async openIncidents(siteId: string): Promise<IncidentRow[]> {
    const incidents = rows(await this.db.from('measurement_incidents')
      .select('id, day_from, day_to, status, headline_cause, headline_support, immediate, current_diagnosis_id')
      .eq('site_id', siteId).eq('status', 'open').order('opened_at', { ascending: true }).order('id', { ascending: true }),
    'measurement_incidents');
    const ids = incidents.map((i) => i.current_diagnosis_id).filter((id): id is string => typeof id === 'string');
    const diagnoses = ids.length
      ? rows(await this.db.from('measurement_incident_diagnoses').select('id, seq, rules_version, headline_cause, hypotheses, evidence')
        .in('id', ids), 'measurement_incident_diagnoses')
      : [];
    const byId = new Map(diagnoses.map((d) => [d.id, d]));
    return incidents.map((i) => {
      const d = byId.get(i.current_diagnosis_id);
      return { id: i.id, day_from: String(i.day_from), day_to: String(i.day_to), status: i.status,
        headline_cause: i.headline_cause, headline_support: i.headline_support, immediate: !!i.immediate,
        current: d ? { id: d.id, seq: Number(d.seq), rules_version: d.rules_version, headline: d.headline_cause,
          hypotheses: d.hypotheses ?? [], evidence: d.evidence ?? [] } : null };
    });
  }

  async incidentAnomalies(incidentIds: string[]): Promise<AnomalyRow[]> {
    if (!incidentIds.length) return [];
    return rows(await this.db.from('measurement_anomalies').select(ANOMALY_COLS).in('incident_id', incidentIds),
      'measurement_anomalies').map(toAnomaly);
  }

  async changes(siteId: string, from: string, to: string, timezone: string): Promise<ChangeRow[]> {
    const { start, end } = rangeBoundsInZone(from, to, timezone);
    return rows(await this.db.from('site_changes').select('changed_at, kind, setting, source')
      .eq('site_id', siteId).gte('changed_at', start).lt('changed_at', end), 'site_changes')
      .map((c) => ({ changed_at: c.changed_at, day: dayInZone(c.changed_at, timezone), kind: c.kind, setting: c.setting,
        source: c.source }));
  }

  async alerts(siteId: string, from: string, to: string, timezone: string): Promise<AlertRow[]> {
    const { start, end } = rangeBoundsInZone(from, to, timezone);
    const out: AlertRow[] = [];
    for (const table of Object.keys(ALERT_KIND) as AlertTable[]) {
      const col = ALERT_KIND[table];
      const cols = `id, ${col}, ${table === 'conversion_alerts' ? 'subject, ' : ''}opened_at, resolved_at`;
      const data = rows(await this.db.from(table).select(cols).eq('site_id', siteId).lt('opened_at', end)
        .or(`resolved_at.is.null,resolved_at.gte.${start}`), table);
      for (const a of data) {
        out.push({ table, id: a.id, kind: a[col], subject: a.subject ?? null, opened_day: dayInZone(a.opened_at, timezone),
          resolved_day: a.resolved_at ? dayInZone(a.resolved_at, timezone) : null });
      }
    }
    return out;
  }

  async botDays(siteId: string, from: string, to: string): Promise<BotDay[]> {
    const data = rows(await this.db.from('aggregate_filtered_daily').select('day, hits')
      .eq('site_id', siteId).gte('day', from).lte('day', to), 'aggregate_filtered_daily');
    const sum = new Map<string, number>();
    for (const r of data) sum.set(String(r.day), (sum.get(String(r.day)) ?? 0) + Number(r.hits ?? 0));
    return [...sum.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, hits]) => ({ day, hits }));
  }
}
