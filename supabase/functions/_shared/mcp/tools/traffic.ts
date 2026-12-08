import { readAll } from '../../read-all.ts';
import { likePrefix, urlPath } from '../privacy.ts';
import type { ToolHandler } from '../types.ts';
import { avg, limitOf, pct, windowOf, MAX_ROWS } from './common.ts';

export const cortiq_sessions_summary: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input);
  const [sessRes, pvRes] = await Promise.all([
    readAll(() => ctx.db.select('tracking_sessions', 'session_id, duration_seconds, page_views').gte('started_at', since).lt('started_at', until), MAX_ROWS),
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

const DAY_MS = 86_400_000;
const MAX_FILLED_DAYS = 400;

// Every UTC day in [since, until), so a day without sessions shows as 0 instead of missing. Only the last
// MAX_FILLED_DAYS of a longer window are filled (days with data always show), which keeps the answer small.
function dayRange(since: string, until: string, byDay: Map<string, number>): string[] {
  const start = Date.parse(`${since.substring(0, 10)}T00:00:00Z`);
  const end = Date.parse(until.length === 10 ? `${until}T00:00:00Z` : until);
  const days = new Set(byDay.keys());
  if (!Number.isFinite(start) || !Number.isFinite(end)) return [...days].sort();
  const from = Math.max(start, end - MAX_FILLED_DAYS * DAY_MS);
  for (let t = from; t < end; t += DAY_MS) days.add(new Date(t).toISOString().substring(0, 10));
  return [...days].sort();
}

export const cortiq_daily_visitors: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input);
  const { data, error } = await readAll(() => ctx.db.select('tracking_sessions', 'session_id, started_at').gte('started_at', since).lt('started_at', until), MAX_ROWS);
  if (error) throw new Error('tracking_sessions read failed');
  const byDay = new Map<string, number>();
  for (const s of data ?? []) {
    const day = String(s.started_at).substring(0, 10);
    byDay.set(day, (byDay.get(day) ?? 0) + 1);
  }
  return {
    daily_visitors: dayRange(since, until, byDay).map((date) => ({ date, sessions: byDay.get(date) ?? 0 })),
    window: { since, until },
  };
};

export const cortiq_bounce_rate: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input);
  const { data, error } = await readAll(() => ctx.db.select('tracking_sessions', 'page_views').gte('started_at', since).lt('started_at', until), MAX_ROWS);
  if (error) throw new Error('tracking_sessions read failed');
  const sessions = data ?? [];
  const total = sessions.length;
  const bounces = sessions.filter((s: Record<string, number>) => (s.page_views ?? 1) <= 1).length;
  return { total_sessions: total, bounces, bounce_rate_pct: pct(bounces, total), window: { since, until } };
};

export const cortiq_top_pages: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input);
  const limit = limitOf(input);
  const { data, error } = await readAll(() => {
    const query = ctx.db.select('page_views', 'url, session_id').gte('viewed_at', since).lt('viewed_at', until);
    return input.url_prefix ? query.like('url', likePrefix(String(input.url_prefix))) : query;
  }, MAX_ROWS);
  if (error) throw new Error('page_views read failed');
  const urlMap = new Map<string, { pv: number; sessions: Set<string> }>();
  for (const pv of data ?? []) {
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
  const { since, until } = windowOf(input);
  const limit = limitOf(input);
  const { data, error } = await readAll(() => ctx.db.select('page_views', 'referrer, session_id').gte('viewed_at', since).lt('viewed_at', until), MAX_ROWS);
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
  const { since, until } = windowOf(input);
  const limit = limitOf(input);
  // Keyed by id: that's tracking_sessions' uuid primary key, which page_views.session_id (below)
  // actually references. tracking_sessions.session_id is a separate client-generated TEXT value and
  // would never match — see F1 in task-9-fixes-r1.md.
  const { data, error } = await readAll(() => ctx.db.select('tracking_sessions', 'id, page_views').gte('started_at', since).lt('started_at', until), MAX_ROWS);
  if (error) throw new Error('tracking_sessions read failed');
  // Derive entry page from first page_view per session. The 500-cap session ids come straight from
  // siteSessionIds and are passed into bySessions unmodified — a .slice() copy would not be the same
  // array object issued by this scope, and bySessions would reject it.
  const sids = await ctx.db.siteSessionIds(since, until, 500);
  const pvData = (await ctx.db.bySessions('page_views', 'url, session_id, viewed_at', sids)).data ?? [];
  const firstPagePerSession = new Map<string, string>();
  for (const pv of [...pvData].sort((a: Record<string, unknown>, b: Record<string, unknown>) => String(a.viewed_at).localeCompare(String(b.viewed_at)))) {
    if (!firstPagePerSession.has(String(pv.session_id))) firstPagePerSession.set(String(pv.session_id), urlPath(pv.url));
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
  const { since, until } = windowOf(input);
  const limit = limitOf(input);
  const { data, error } = await readAll(() => ctx.db.select('page_views', 'url').eq('exit_page', true).gte('viewed_at', since).lt('viewed_at', until), MAX_ROWS);
  if (error) throw new Error('page_views read failed');
  const exitMap = new Map<string, number>();
  for (const pv of data ?? []) {
    const p = urlPath(pv.url);
    exitMap.set(p, (exitMap.get(p) ?? 0) + 1);
  }
  return {
    exit_pages: [...exitMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([url, exit_sessions]) => ({ url, exit_sessions })),
    window: { since, until },
  };
};

export const cortiq_pageviews_by_device: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input);
  const { data, error } = await readAll(() => ctx.db.select('tracking_sessions', 'device_type, session_id').gte('started_at', since).lt('started_at', until), MAX_ROWS);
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
