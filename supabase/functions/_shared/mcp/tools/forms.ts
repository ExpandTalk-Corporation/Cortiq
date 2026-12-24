import { addDays } from '../../site-time.ts';
import type { ToolHandler } from '../types.ts';
import { avg, limitOf, pct, windowOf, readRows } from './common.ts';

export const cortiq_form_analytics: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input, ctx);
  const limit = limitOf(input);
  const { data, error } = await readRows(ctx, () => ctx.db.select('form_sessions', 'form_id, form_type, completed_at, completion_time').gte('started_at', since).lt('started_at', until));
  if (error) throw new Error('form_sessions read failed');
  const formMap = new Map<string, { type: string; starts: number; completions: number; times: number[] }>();
  for (const s of data ?? []) {
    const key = String(s.form_id || 'unknown');
    const e = formMap.get(key) ?? { type: String(s.form_type || key), starts: 0, completions: 0, times: [] };
    e.starts++;
    if (s.completed_at) { e.completions++; if (s.completion_time) e.times.push(Number(s.completion_time)); }
    formMap.set(key, e);
  }
  return {
    forms: [...formMap.entries()]
      .sort((a, b) => b[1].starts - a[1].starts)
      .slice(0, limit)
      .map(([form_id, v]) => ({
        form_id,
        form_type: v.type,
        starts: v.starts,
        completions: v.completions,
        abandonment_rate_pct: pct(v.starts - v.completions, v.starts),
        // form_sessions.completion_time is stored in seconds (record_form_session)
        avg_completion_time_seconds: v.times.length > 0 ? Math.round(avg(v.times)) : null,
      })),
    window: { since, until },
  };
};

// Saved funnels (funnel engine). The report comes from funnel_report_core through the pipeline's site-bound
// service (funnel_daily and session_events are never read row by row outside the report RPCs).
export const cortiq_funnel_completion: ToolHandler = async (ctx, input) => {
  const { since, until, sinceDay, untilDay } = windowOf(input, ctx);
  const funnelId = typeof input.funnel_id === 'string' ? input.funnel_id : null;
  if (!funnelId) {
    const { data, error } = await ctx.db.select('funnels', 'id, funnel_name, steps')
      .eq('is_active', true).order('created_at').limit(100);
    if (error) throw new Error('funnels read failed');
    return {
      funnels: (data ?? []).map((f: Record<string, unknown>) => ({
        funnel_id: f.id,
        name: f.funnel_name,
        steps: (Array.isArray(f.steps) ? f.steps : []).map((s: Record<string, unknown>) => s?.name ?? null),
      })),
      note: 'Pass funnel_id for visits per step, conversion and drop-off, counted from visits with consent within the same visit.',
    };
  }
  if (!ctx.services.funnelReport) throw new Error('funnel report service missing');
  // The window's until is exclusive; the report takes inclusive days.
  const to = addDays(untilDay, -1);
  if (to < sinceDay) return { error: 'until must be after since' };
  if (to > addDays(sinceDay, 365)) return { error: 'the window may cover at most 366 days' };
  const { data, error } = await ctx.services.funnelReport(funnelId, sinceDay, to);
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'P0002' || code === '22P02') return { error: 'funnel not found for this site' };
  if (error) throw new Error('funnel report failed');
  const r = (data ?? {}) as Record<string, unknown>;
  return {
    funnel_id: r.funnel_id,
    name: r.name,
    steps: Array.isArray(r.steps) ? r.steps : [],
    page_scope_visits: r.page_scope_visits ?? 0,
    coverage: r.coverage ?? null,
    backfill_pending: r.backfill_pending ?? false,
    note: 'Visits with consent only, counted within the same visit. page_scope_visits = visits measured per page view (id in memory only), not included.',
    window: { since, until },
  };
};
