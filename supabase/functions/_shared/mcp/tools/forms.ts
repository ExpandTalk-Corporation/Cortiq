import { readAll } from '../../read-all.ts';
import type { ToolHandler } from '../types.ts';
import { avg, limitOf, pct, windowOf, MAX_ROWS } from './common.ts';

export const cortiq_form_analytics: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input, ctx);
  const limit = limitOf(input);
  const { data, error } = await readAll(() => ctx.db.select('form_sessions', 'form_id, form_type, completed_at, completion_time').gte('started_at', since).lt('started_at', until), MAX_ROWS);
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
        avg_completion_time_seconds: v.times.length > 0 ? Math.round(avg(v.times) / 1000) : null,
      })),
    window: { since, until },
  };
};

export const cortiq_funnel_completion: ToolHandler = async (ctx, input) => {
  const { since, until, sinceDay, untilDay } = windowOf(input, ctx);
  // funnel_analytics.date is a date key (the site's local day): filter by day labels.
  const { data, error } = await ctx.db.select('funnel_analytics', 'funnel_id, step_index, step_name, sessions_entered, sessions_completed, drop_off_rate')
    .gte('date', sinceDay)
    .lt('date', untilDay)
    .order('funnel_id')
    .order('step_index')
    .limit(500);
  if (error) throw new Error('funnel_analytics read failed');
  return {
    funnel_steps: (data ?? []).map((r: Record<string, unknown>) => ({
      funnel_id: r.funnel_id,
      step_index: r.step_index,
      step_name: r.step_name,
      sessions_entered: r.sessions_entered,
      sessions_completed: r.sessions_completed,
      drop_off_rate: r.drop_off_rate,
    })),
    window: { since, until },
  };
};
