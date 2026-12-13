// TrackingCheckStore backed by supabase-js with the service role.
import type { TaskRow, TrackingCheckStore } from '../_shared/tracking-check/worker-core.ts';
import { matchSite } from '../_shared/tracking-check/site-match.ts';
import { ART9_CATEGORIES } from '../_shared/privacy-intel/sensitivity-terms.ts';
import type { Art9Category } from '../_shared/privacy-intel/sensitivity-terms.ts';
import type { DecisionStatus } from '../_shared/privacy-intel/sensitive-paths.ts';

// deno-lint-ignore no-explicit-any
type Db = any;
const check = <T>(res: { data: T; error: unknown }): T => { if (res.error) throw res.error; return res.data; };
const TASK_COLUMNS = 'id, run_id, site_role, path, kind, legacy, attempts, status, error';

export function createStore(db: Db): TrackingCheckStore {
  return {
    async recoverStale(seconds) { check(await db.rpc('tracking_check_recover_stale', { p_seconds: seconds })); },
    async claimTasks(kind, limit) { return (check(await db.rpc('tracking_check_claim_tasks', { p_kind: kind, p_limit: limit })) ?? []) as TaskRow[]; },
    async getRun(runId) {
      const run = check(await db.from('tracking_check_runs').select('id, mode, baseline_url, target_url, policy, auth_ciphertext, auth_expires_at, schedule_id, trigger, user_id').eq('id', runId).single());
      const expired = run.auth_expires_at && Date.parse(run.auth_expires_at) < Date.now();
      return {
        id: run.id, mode: run.mode, baseline_url: run.baseline_url, target_url: run.target_url, policy: run.policy, auth_ciphertext: expired ? null : run.auth_ciphertext,
        schedule_id: run.schedule_id ?? null, trigger: run.trigger === 'scheduled' ? 'scheduled' : 'manual',
        user_id: run.user_id ?? null,
      };
    },
    async ownerRiskContext(run) {
      if (!run.user_id) return null;
      const sites: { id: string; domain: string; sensitive_industry: string | null }[] =
        check(await db.from('sites').select('id, domain, sensitive_industry').eq('user_id', run.user_id)) ?? [];
      const site = matchSite(sites, run.target_url);
      if (!site) return null;
      const flagged = check(await db.from('privacy_risk_test_sites').select('site_id').eq('site_id', site.id).maybeSingle());
      if (!flagged) return null;
      const rows: { path_pattern: string; category: string; status: string }[] =
        check(await db.from('site_sensitive_paths').select('path_pattern, category, status').eq('site_id', site.id).limit(1000)) ?? [];
      const isCat = (c: string | null): c is Art9Category => !!c && (ART9_CATEGORIES as readonly string[]).includes(c);
      return {
        siteId: site.id,
        preset: isCat(site.sensitive_industry) ? site.sensitive_industry : null,
        decisions: rows.filter((r) => isCat(r.category)).map((r) => ({ pattern: r.path_pattern, category: r.category as Art9Category, status: r.status as DecisionStatus })),
      };
    },
    async saveOwnerRisk(runId, siteId, data) {
      check(await db.from('tracking_check_owner_risk').upsert({ run_id: runId, site_id: siteId, version: data.version, data }, { onConflict: 'run_id' }));
    },
    async saveSensitiveSuggestions(siteId, rows) {
      check(await db.from('site_sensitive_paths').upsert(
        rows.map((r) => ({ site_id: siteId, path_pattern: r.path_pattern, category: r.category, status: 'suggested', source: 'term', matched_term: r.matched_term })),
        { onConflict: 'site_id,path_pattern,category', ignoreDuplicates: true }));
    },
    async saveObservation(task, data) {
      check(await db.from('tracking_check_observations').upsert({ run_id: task.run_id, task_id: task.id, data }, { onConflict: 'task_id' }));
    },
    async completeTask(id) { check(await db.from('tracking_check_tasks').update({ status: 'done', error: null }).eq('id', id)); },
    async failTask(id, error, retry) {
      check(await db.from('tracking_check_tasks').update({ status: retry ? 'pending' : 'failed', error: error.slice(0, 500) }).eq('id', id));
    },
    async runsToFinalize() {
      const rows: unknown[] = check(await db.rpc('tracking_check_runs_to_finalize')) ?? [];
      return rows.map((r) => (typeof r === 'string' ? r : (r as Record<string, string>).tracking_check_runs_to_finalize));
    },
    async beginAssessing(runId) {
      const rows = check(await db.from('tracking_check_runs').update({ status: 'assessing', assessing_at: new Date().toISOString() }).eq('id', runId).eq('status', 'running').select('id'));
      return (rows ?? []).length === 1;
    },
    async loadResults(runId) {
      const tasks: TaskRow[] = check(await db.from('tracking_check_tasks').select(TASK_COLUMNS).eq('run_id', runId)) ?? [];
      const obs: { task_id: string; data: unknown }[] = check(await db.from('tracking_check_observations').select('task_id, data').eq('run_id', runId)) ?? [];
      const byTask = new Map(obs.map((o) => [o.task_id, o.data]));
      // deno-lint-ignore no-explicit-any
      return tasks.map((task) => ({ task, data: task.status === 'done' ? (byTask.get(task.id) as any) ?? null : null }));
    },
    async saveResults(runId, findings, summary) {
      // A retried finalisation (run recovered from 'assessing') must not duplicate findings.
      check(await db.from('tracking_check_findings').delete().eq('run_id', runId));
      if (findings.length) {
        check(await db.from('tracking_check_findings').insert(findings.map((f, i) => ({
          run_id: runId, sort_order: i, scope: f.scope, check_key: f.checkKey, title: f.title, status: f.status, priority: f.priority,
          explanation: f.explanation, fix: f.fix, typical_owner: f.typicalOwner, evidence: f.evidence,
        }))));
      }
      check(await db.from('tracking_check_runs').update({ status: 'done', summary, finished_at: new Date().toISOString(), auth_ciphertext: null, auth_expires_at: null }).eq('id', runId));
    },
    async failRun(runId, error) {
      check(await db.from('tracking_check_runs').update({ status: 'failed', error: error.slice(0, 500), finished_at: new Date().toISOString(), auth_ciphertext: null, auth_expires_at: null }).eq('id', runId));
    },
    async previousRun(run) {
      if (!run.schedule_id) return null;
      const rows = check<{ id: string; finished_at: string | null; summary: { vendors?: unknown } | null }[] | null>(await db.from('tracking_check_runs').select('id, finished_at, summary')
        .eq('schedule_id', run.schedule_id).eq('status', 'done').neq('id', run.id)
        .order('finished_at', { ascending: false }).limit(1)) ?? [];
      const prev = rows[0];
      if (!prev) return null;
      const findings: { check_key: string; title: string; status: string; priority: string | null; scope: string }[] =
        check(await db.from('tracking_check_findings').select('check_key, title, status, priority, scope').eq('run_id', prev.id)) ?? [];
      return {
        id: prev.id, finishedAt: prev.finished_at ?? null,
        // deno-lint-ignore no-explicit-any
        findings: findings.map((f) => ({ checkKey: f.check_key, title: f.title, status: f.status as any, priority: f.priority as any, scope: f.scope })),
        // deno-lint-ignore no-explicit-any
        vendors: Array.isArray(prev.summary?.vendors) ? prev.summary.vendors as any : null,
      };
    },
    async recordScheduleAlert(scheduleId, runId) {
      check(await db.from('tracking_check_schedules').update({ alert_run_id: runId, updated_at: new Date().toISOString() }).eq('id', scheduleId));
    },
    async hasPendingWork() {
      const { count, error } = await db.from('tracking_check_tasks').select('id', { count: 'exact', head: true }).in('status', ['pending', 'running']);
      if (error) throw error;
      return (count ?? 0) > 0;
    },
  };
}
