import { readAll } from '../../read-all.ts';
import { urlPath } from '../privacy.ts';
import type { ToolHandler } from '../types.ts';
import { avg, isMissingTableError, limitOf, pct, windowOf, MAX_ROWS } from './common.ts';

export const cortiq_ai_agent_traffic: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input, ctx);
  const limit = limitOf(input);
  const { data, error } = await readAll(() => ctx.db.select('ai_search_traffic', 'ai_platform, session_id, created_at').gte('created_at', since).lt('created_at', until), MAX_ROWS);
  if (error) throw new Error('ai_search_traffic read failed');
  const platMap = new Map<string, { sessions: number }>();
  for (const s of data ?? []) {
    const p = String(s.ai_platform || 'unknown');
    const e = platMap.get(p) ?? { sessions: 0 };
    e.sessions++;
    platMap.set(p, e);
  }
  return {
    ai_traffic: [...platMap.entries()]
      .sort((a, b) => b[1].sessions - a[1].sessions)
      .slice(0, limit)
      .map(([ai_platform, v]) => ({ ai_platform, sessions: v.sessions })),
    note: 'Detailed AI session metrics (duration, bounce, conversion) require ai_search_traffic data to be populated.',
    window: { since, until },
  };
};

export const cortiq_ai_bot_analysis: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input, ctx);
  const limit = limitOf(input);
  const { data, error } = await readAll(() => ctx.db.select('ai_bot_traffic', 'bot_name, bot_type, request_type, js_executed, probe_triggered').gte('created_at', since).lt('created_at', until), MAX_ROWS);
  if (error) throw new Error('ai_bot_traffic read failed');
  // request_type is the authoritative 3-way classification written at ingest
  // (training|agentic|citation, fallback 'unknown'). The old bot_category column
  // is legacy dead data (always 'other') — do not read it.
  const botMap = new Map<string, { type: string; category: string; requests: number; js_exec: number; probes: number }>();
  for (const b of data ?? []) {
    const key = String(b.bot_name || 'unknown');
    const e = botMap.get(key) ?? { type: String(b.bot_type || 'unknown'), category: String(b.request_type || 'unknown'), requests: 0, js_exec: 0, probes: 0 };
    e.requests++;
    if (b.js_executed) e.js_exec++;
    if (b.probe_triggered) e.probes++;
    botMap.set(key, e);
  }
  return {
    bots: [...botMap.entries()]
      .sort((a, b) => b[1].requests - a[1].requests)
      .slice(0, limit)
      .map(([bot_name, v]) => ({
        bot_name,
        bot_type: v.type,
        category: v.category, // training | agentic | citation | unknown
        requests: v.requests,
        js_capable_pct: pct(v.js_exec, v.requests),
        probe_rate_pct: pct(v.probes, v.requests),
      })),
    window: { since, until },
  };
};

// ai_agent_journey_steps has no ai_platform column (url, time_on_page_ms, session_id, created_at, ... only) and
// ai_agent_sessions has no pages_viewed array or ai_platform column either (bot_type, bot_name, conversion_page,
// total_pages_viewed as a count). A per-step platform breakdown would need a session_id join from
// ai_agent_journey_steps to ai_agent_sessions.bot_name, which ScopedDb cannot do (bySessions() only joins on ids
// from siteSessionIds(), i.e. tracking_sessions — not this table pair — and select() rejects embedded/nested
// selects). So the per-URL aggregate below carries no platform dimension, and the session-level fallback reports
// bot_name/bot_type (the real "which AI agent" fields on that table) instead of the non-existent ai_platform.
export const cortiq_ai_agent_journey: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input, ctx);
  const limit = limitOf(input);
  const { data, error } = await readAll(() => ctx.db.select('ai_agent_journey_steps', 'url, time_on_page_ms').gte('created_at', since).lt('created_at', until), MAX_ROWS);
  // M5 (final-fixes.md): fall back only when the journey table itself is missing (F4); any other error throws.
  if (error && !isMissingTableError(error)) throw new Error('ai_agent_journey_steps read failed');
  if (error) {
    const { data: fallback, error: fallbackError } = await ctx.db.select('ai_agent_sessions', 'bot_name, bot_type, conversion_page, total_pages_viewed').gte('created_at', since).lt('created_at', until).limit(1000);
    if (fallbackError) throw new Error('ai_agent_sessions read failed');
    return {
      ai_journey: (fallback ?? []).map((r: Record<string, unknown>) => ({
        bot_name: r.bot_name ?? null,
        bot_type: r.bot_type ?? null,
        conversion_page: r.conversion_page ? urlPath(r.conversion_page as string) : null,
        total_pages_viewed: typeof r.total_pages_viewed === 'number' ? r.total_pages_viewed : null,
      })),
      note: 'Showing session-level data (journey steps not available)',
      window: { since, until },
    };
  }
  const urlMap = new Map<string, { visits: number; times: number[] }>();
  for (const step of data ?? []) {
    const p = urlPath(step.url);
    const e = urlMap.get(p) ?? { visits: 0, times: [] };
    e.visits++;
    if (step.time_on_page_ms) e.times.push(Number(step.time_on_page_ms));
    urlMap.set(p, e);
  }
  return {
    ai_journey: [...urlMap.entries()]
      .sort((a, b) => b[1].visits - a[1].visits)
      .slice(0, limit)
      .map(([url, v]) => ({
        url,
        ai_visits: v.visits,
        avg_time_on_page_ms: v.times.length > 0 ? Math.round(avg(v.times)) : null,
      })),
    window: { since, until },
  };
};

export const cortiq_ai_vs_human: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input, ctx);
  const [aiRes, sessRes] = await Promise.all([
    readAll(() => ctx.db.select('ai_search_traffic', 'ai_platform, session_id').gte('created_at', since).lt('created_at', until), MAX_ROWS),
    readAll(() => ctx.db.select('tracking_sessions', 'duration_seconds, page_views').gte('started_at', since).lt('started_at', until), MAX_ROWS),
  ]);
  if (aiRes.error) throw new Error('ai_search_traffic read failed');
  if (sessRes.error) throw new Error('tracking_sessions read failed');
  const ai = aiRes.data ?? [];
  const all = sessRes.data ?? [];
  const aiCount = ai.length;
  const allCount = all.length;

  const humAvgDur = Math.round(avg(all.map((r: Record<string, number>) => r.duration_seconds ?? 0)));
  const humBounces = all.filter((r: Record<string, number>) => (r.page_views ?? 1) <= 1).length;
  const humBouncePct = pct(humBounces, allCount);
  const humAvgPages = allCount > 0 ? Math.round(all.reduce((s: number, r: Record<string, number>) => s + (r.page_views ?? 0), 0) / allCount * 10) / 10 : 0;

  return {
    comparison: {
      ai_agents: { sessions: aiCount, note: 'Detailed metrics require ai_search_traffic data' },
      all_visitors: { sessions: allCount, avg_duration_seconds: humAvgDur, bounce_rate_pct: humBouncePct, avg_pages_per_session: humAvgPages },
    },
    note: 'all_visitors includes AI agent sessions. ai_agents is a subset.',
    window: { since, until },
  };
};
