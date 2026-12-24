import { matchesPrefix, urlFilter, urlPath } from '../privacy.ts';
import type { ToolHandler } from '../types.ts';
import { addDays, avg, byViewedAt, dayInZone, limitOf, pct, windowOf, readRows } from './common.ts';

export const cortiq_sessions_summary: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input, ctx);
  const [sessRes, pvRes] = await Promise.all([
    readRows(ctx, () => ctx.db.select('tracking_sessions', 'session_id, duration_seconds, page_views').gte('started_at', since).lt('started_at', until)),
    ctx.db.select('page_views', 'id', { count: 'exact', head: true }).gte('viewed_at', since).lt('viewed_at', until),
  ]);
  if (sessRes.error) throw new Error('tracking_sessions read failed');
  if (pvRes.error) throw new Error('page_views read failed');
  const sessions = sessRes.data ?? [];
  const totalSessions = sessions.length;
  const uniqueVisitors = totalSessions; // No visitor_id on sessions — use session count as proxy
  const bounces = sessions.filter((s: Record<string, number>) => (s.page_views ?? 1) <= 1).length;
  const avgDuration = avg(sessions.map((s: Record<string, number>) => s.duration_seconds ?? 0));
  return {
    total_sessions: totalSessions,
    unique_visitors: uniqueVisitors,
    total_pageviews: pvRes.count ?? 0,
    avg_session_duration_seconds: Math.round(avgDuration),
    bounce_rate_pct: pct(bounces, totalSessions),
    window: { since, until },
  };
};

const MAX_FILLED_DAYS = 400;

// Every local day in [sinceDay, untilDay), so a day without sessions shows as 0 instead of missing. Only the
// last MAX_FILLED_DAYS of a longer window are filled (days with data always show), which keeps the answer small.
function dayRange(sinceDay: string, untilDay: string, byDay: Map<string, number>): string[] {
  const days = new Set(byDay.keys());
  const first = sinceDay > addDays(untilDay, -MAX_FILLED_DAYS) ? sinceDay : addDays(untilDay, -MAX_FILLED_DAYS);
  for (let d = first; d < untilDay; d = addDays(d, 1)) days.add(d);
  return [...days].sort();
}

export const cortiq_daily_visitors: ToolHandler = async (ctx, input) => {
  const { since, until, sinceDay, untilDay, timeZone } = windowOf(input, ctx);
  const { data, error } = await readRows(ctx, () => ctx.db.select('tracking_sessions', 'session_id, started_at').gte('started_at', since).lt('started_at', until));
  if (error) throw new Error('tracking_sessions read failed');
  const byDay = new Map<string, number>();
  for (const s of data ?? []) {
    const day = dayInZone(String(s.started_at), timeZone);   // the site's local day
    byDay.set(day, (byDay.get(day) ?? 0) + 1);
  }
  return {
    daily_visitors: dayRange(sinceDay, untilDay, byDay).map((date) => ({ date, sessions: byDay.get(date) ?? 0 })),
    time_zone: timeZone,
    window: { since, until },
  };
};

export const cortiq_bounce_rate: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input, ctx);
  const { data, error } = await readRows(ctx, () => ctx.db.select('tracking_sessions', 'page_views').gte('started_at', since).lt('started_at', until));
  if (error) throw new Error('tracking_sessions read failed');
  const sessions = data ?? [];
  const total = sessions.length;
  const bounces = sessions.filter((s: Record<string, number>) => (s.page_views ?? 1) <= 1).length;
  return { total_sessions: total, bounces, bounce_rate_pct: pct(bounces, total), window: { since, until } };
};

export const cortiq_top_pages: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input, ctx);
  const limit = limitOf(input);
  const prefix = input.url_prefix ? String(input.url_prefix) : null;
  const { data, error } = await readRows(ctx, () => {
    const query = ctx.db.select('page_views', 'url, session_id').gte('viewed_at', since).lt('viewed_at', until);
    return prefix ? query.like('url', urlFilter(prefix)) : query;
  });
  if (error) throw new Error('page_views read failed');
  const urlMap = new Map<string, { pv: number; sessions: Set<string> }>();
  for (const pv of data ?? []) {
    if (prefix && !matchesPrefix(pv.url, prefix)) continue;
    const p = urlPath(pv.url);
    const e = urlMap.get(p) ?? { pv: 0, sessions: new Set() };
    e.pv++;
    if (pv.session_id) e.sessions.add(String(pv.session_id));
    urlMap.set(p, e);
  }
  return {
    pages: [...urlMap.entries()]
      .sort((a, b) => b[1].pv - a[1].pv)
      .slice(0, limit)
      .map(([url, v]) => ({ url, pageviews: v.pv, unique_sessions: v.sessions.size })),
    window: { since, until },
  };
};

export const cortiq_top_sources: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input, ctx);
  const limit = limitOf(input);
  const { data, error } = await readRows(ctx, () => ctx.db.select('page_views', 'referrer, session_id').gte('viewed_at', since).lt('viewed_at', until));
  if (error) throw new Error('page_views read failed');
  const srcMap = new Map<string, { pv: number; visitors: Set<string> }>();
  for (const pv of data ?? []) {
    let src = '(direct)';
    try { if (pv.referrer) src = new URL(String(pv.referrer)).hostname || '(direct)'; } catch { /* keep direct */ }
    const e = srcMap.get(src) ?? { pv: 0, visitors: new Set() };
    e.pv++;
    if (pv.session_id) e.visitors.add(String(pv.session_id));
    srcMap.set(src, e);
  }
  return {
    sources: [...srcMap.entries()]
      .sort((a, b) => b[1].pv - a[1].pv)
      .slice(0, limit)
      .map(([source, v]) => ({ source, pageviews: v.pv, unique_visitors: v.visitors.size })),
    window: { since, until },
  };
};

export const cortiq_top_entry_pages: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input, ctx);
  const limit = limitOf(input);
  // Keyed by id: that's tracking_sessions' uuid primary key, which page_views.session_id (below)
  // actually references. tracking_sessions.session_id is a separate client-generated TEXT value and
  // would never match — see F1 in task-9-fixes-r1.md.
  const { data, error } = await readRows(ctx, () => ctx.db.select('tracking_sessions', 'id, page_views').gte('started_at', since).lt('started_at', until));
  if (error) throw new Error('tracking_sessions read failed');
  const { data: pvData, error: pvError } = await readRows(ctx, () => ctx.db.select('page_views', 'url, session_id, viewed_at').gte('viewed_at', since).lt('viewed_at', until));
  if (pvError) throw new Error('page_views read failed');
  // Entry page = the first page view of every session that started in the window (no session cap).
  const started = new Set((data ?? []).map((s) => String(s.id)));
  const firstPagePerSession = new Map<string, string>();
  for (const pv of [...(pvData ?? [])].sort(byViewedAt)) {
    const sid = String(pv.session_id);
    if (started.has(sid) && !firstPagePerSession.has(sid)) firstPagePerSession.set(sid, urlPath(pv.url));
  }
  const sessionPageViews = new Map<string, number>();
  for (const s of data ?? []) {
    const pv = Number(s.page_views);
    sessionPageViews.set(String(s.id), Number.isFinite(pv) ? pv : 1); // null/undefined/NaN all default to 1
  }
  const entryMap = new Map<string, { sessions: number; bounces: number }>();
  for (const [sessionId, url] of firstPagePerSession) {
    const e = entryMap.get(url) ?? { sessions: 0, bounces: 0 };
    e.sessions++;
    if ((sessionPageViews.get(sessionId) ?? 1) <= 1) e.bounces++;
    entryMap.set(url, e);
  }
  return {
    entry_pages: [...entryMap.entries()]
      .sort((a, b) => b[1].sessions - a[1].sessions)
      .slice(0, limit)
      .map(([url, v]) => ({ url, sessions: v.sessions, bounces: v.bounces, bounce_rate_pct: pct(v.bounces, v.sessions) })),
    window: { since, until },
  };
};

export const cortiq_top_exit_pages: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input, ctx);
  const limit = limitOf(input);
  // Exit page = the last page view of each session in the window. page_views.exit_page has no writer, so it is not read.
  const { data, error } = await readRows(ctx, () => ctx.db.select('page_views', 'url, session_id, viewed_at').gte('viewed_at', since).lt('viewed_at', until));
  if (error) throw new Error('page_views read failed');
  const lastPage = new Map<string, string>();
  for (const pv of [...(data ?? [])].sort(byViewedAt)) if (pv.session_id) lastPage.set(String(pv.session_id), urlPath(pv.url));
  const exitMap = new Map<string, number>();
  for (const p of lastPage.values()) exitMap.set(p, (exitMap.get(p) ?? 0) + 1);
  return {
    exit_pages: [...exitMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([url, exit_sessions]) => ({ url, exit_sessions })),
    window: { since, until },
  };
};

export const cortiq_pageviews_by_device: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input, ctx);
  const { data, error } = await readRows(ctx, () => ctx.db.select('tracking_sessions', 'device_type, session_id').gte('started_at', since).lt('started_at', until));
  if (error) throw new Error('tracking_sessions read failed');
  const devMap = new Map<string, { sessions: number; visitors: Set<string> }>();
  for (const s of data ?? []) {
    const dt = String(s.device_type || 'unknown');
    const e = devMap.get(dt) ?? { sessions: 0, visitors: new Set() };
    e.sessions++;
    if (s.session_id) e.visitors.add(String(s.session_id));
    devMap.set(dt, e);
  }
  const total = [...devMap.values()].reduce((sum, v) => sum + v.sessions, 0);
  return {
    by_device: [...devMap.entries()]
      .sort((a, b) => b[1].sessions - a[1].sessions)
      .map(([device_type, v]) => ({ device_type, sessions: v.sessions, unique_visitors: v.visitors.size, pct_of_total: pct(v.sessions, total) })),
    window: { since, until },
  };
};
