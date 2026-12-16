import { readAll } from '../../read-all.ts';
import { likePrefix, linkTarget, urlPath } from '../privacy.ts';
import type { ToolHandler } from '../types.ts';
import { avg, isMissingTableError, limitOf, windowOf, MAX_ROWS } from './common.ts';

export const cortiq_avg_engagement_time: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input, ctx);
  const limit = limitOf(input);
  const { data, error } = await readAll(() => {
    const query = ctx.db.select('page_views', 'url, time_on_page, scroll_depth').gte('viewed_at', since).lt('viewed_at', until).not('time_on_page', 'is', null);
    return input.url_prefix ? query.like('url', likePrefix(String(input.url_prefix))) : query;
  }, MAX_ROWS);
  if (error) throw new Error('page_views read failed');
  const urlMap = new Map<string, { times: number[]; scrolls: number[] }>();
  for (const pv of data ?? []) {
    const p = urlPath(pv.url);
    const e = urlMap.get(p) ?? { times: [], scrolls: [] };
    if (pv.time_on_page) e.times.push(Number(pv.time_on_page));
    if (pv.scroll_depth != null) e.scrolls.push(Number(pv.scroll_depth));
    urlMap.set(p, e);
  }
  return {
    engagement: [...urlMap.entries()]
      .filter(([, v]) => v.times.length > 0)
      .sort((a, b) => b[1].times.length - a[1].times.length)
      .slice(0, limit)
      .map(([url, v]) => ({
        url,
        pageviews: v.times.length,
        avg_time_on_page_ms: Math.round(avg(v.times)),
        avg_scroll_depth_pct: v.scrolls.length > 0 ? Math.round(avg(v.scrolls)) : null,
      })),
    window: { since, until },
  };
};

export const cortiq_click_counts: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input, ctx);
  const limit = limitOf(input);
  const sids = await ctx.db.siteSessionIds(since, until, 5000);
  if (sids.length === 0) return { elements: [], total_clicks: 0, window: { since, until } };
  const { data, error } = await ctx.db.bySessions('user_interactions', 'element_tag, element_class', sids, (q) => q.eq('interaction_type', 'click'));
  if (error) throw new Error('user_interactions read failed');
  const elemMap = new Map<string, number>();
  for (const i of data ?? []) {
    const key = `${i.element_tag || 'unknown'}|${i.element_class || ''}`;
    elemMap.set(key, (elemMap.get(key) ?? 0) + 1);
  }
  const rows = [...elemMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([key, clicks]) => {
      const [tag, cls] = key.split('|');
      return { element_tag: tag, class_chain: cls || null, clicks };
    });
  return { elements: rows, total_clicks: rows.reduce((s, r) => s + r.clicks, 0), window: { since, until } };
};

export const cortiq_heatmap_grid: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input, ctx);
  const { data, error } = await readAll(() => {
    const query = ctx.db.select('heatmap_data', 'grid_x, grid_y').like('url', likePrefix(String(input.url))).gte('created_at', since).lt('created_at', until);
    return input.device_type ? query.eq('device_type', input.device_type) : query;
  }, MAX_ROWS);
  if (error) throw new Error('heatmap_data read failed');
  const gridMap = new Map<string, number>();
  for (const h of data ?? []) {
    const key = `${Math.round(Number(h.grid_x))},${Math.round(Number(h.grid_y))}`;
    gridMap.set(key, (gridMap.get(key) ?? 0) + 1);
  }
  const grid = [...gridMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([coord, clicks]) => {
      const [vx_pct, vy_pct] = coord.split(',').map(Number);
      return { vx_pct, vy_pct, clicks };
    });
  return { url: urlPath(String(input.url)), grid, total_clicks: grid.reduce((s, r) => s + r.clicks, 0), window: { since, until } };
};

// behavioral_incidents has no url/element_* columns — behavioral-analysis's createIncident() writes those
// into the incident_data jsonb (type, location, clicks_count, time_window, url, element_selector), and the
// alert_type it stores is 'rage_clicks' (plural), not 'rage_click'. One row = one detected burst, not a
// per-element aggregate, so the count across the window is built here.
// incident_data is visitor-controlled text (written via legacy public-ingest paths), so element_selector
// can carry ids, emails or prompt-injection strings (task-10-fixes-r1.md F1, binding ruling). It is
// dropped entirely — no sanitised form — and incidents are grouped/counted by page path only.
export const cortiq_top_rage_clicks: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input, ctx);
  const limit = limitOf(input);
  const { data, error } = await readAll(() => ctx.db.select('behavioral_incidents', 'incident_data')
    .eq('incident_type', 'rage_clicks')
    .gte('created_at', since)
    .lt('created_at', until), MAX_ROWS);
  if (error) throw new Error('behavioral_incidents read failed');
  const byPath = new Map<string, number>();
  for (const row of (data ?? []) as Array<{ incident_data: Record<string, unknown> | null }>) {
    const d = row.incident_data ?? {};
    const url = typeof d.url === 'string' ? d.url : null;
    if (!url) continue;
    const path = urlPath(url);
    byPath.set(path, (byPath.get(path) ?? 0) + 1);
  }
  return {
    rage_clicks: [...byPath.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([url, incident_count]) => ({ url, incident_count })),
    window: { since, until },
  };
};

export const cortiq_top_outbound: ToolHandler = async (ctx, input) => {
  const { since, until, sinceDay, untilDay } = windowOf(input, ctx);
  const limit = limitOf(input);
  // link_click_counts.day is a date key: filter by the window's day labels, not by the UTC instants.
  const { data, error } = await readAll(() => ctx.db.select('link_click_counts', 'link_key, click_count')
    .eq('link_kind', 'link').gte('day', sinceDay).lt('day', untilDay), MAX_ROWS);
  if (error) throw new Error('link_click_counts read failed');
  const byTarget = new Map<string, number>();
  for (const r of data ?? []) {
    const target = linkTarget(r.link_key);
    if (!target) continue;
    byTarget.set(target, (byTarget.get(target) ?? 0) + Number(r.click_count ?? 0));
  }
  return {
    outbound: [...byTarget.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit)
      .map(([target, clicks]) => ({ target, clicks })),
    note: 'Daily link click counter; host + path with identifying segments masked. Labels and visitors are not returned.',
    window: { since, until },
  };
};

// Core Web Vitals live in web_vitals (page_url, lcp, cls, measured_at) — page_views has no lcp/cls columns
// at all (see migration 20260706190000_assistant_web_vitals.sql, which fixed the same bug for the legacy
// ai-assistant tool with a DB-side RPC; this handler can only use ScopedDb's plain select, so it aggregates
// in-app instead of calling that RPC).
export const cortiq_web_vitals: ToolHandler = async (ctx, input) => {
  const { since, until } = windowOf(input, ctx);
  const limit = limitOf(input);
  const { data, error } = await readAll(() => ctx.db.select('web_vitals', 'page_url, lcp, cls').not('lcp', 'is', null).gte('measured_at', since).lt('measured_at', until), MAX_ROWS);
  if (error) {
    // "Not available" is only true when the table itself is missing — any other error (permission,
    // timeout, ...) must surface, not be mistaken for a feature that was never enabled (F4).
    if (isMissingTableError(error)) return { vitals: [], note: 'Web Vitals not available for this period', window: { since, until } };
    throw new Error('web_vitals read failed');
  }
  const urlMap = new Map<string, { lcps: number[]; clss: number[] }>();
  for (const pv of data ?? []) {
    const p = urlPath(pv.page_url);
    const e = urlMap.get(p) ?? { lcps: [], clss: [] };
    if (pv.lcp) e.lcps.push(Number(pv.lcp));
    if (pv.cls != null) e.clss.push(Number(pv.cls));
    urlMap.set(p, e);
  }
  return {
    vitals: [...urlMap.entries()]
      .filter(([, v]) => v.lcps.length >= 3)
      .sort((a, b) => b[1].lcps.length - a[1].lcps.length)
      .slice(0, limit)
      .map(([url, v]) => {
        const sorted = [...v.lcps].sort((a, b) => a - b);
        const p75 = sorted[Math.floor(sorted.length * 0.75)];
        return {
          url,
          sample_count: v.lcps.length,
          avg_lcp_ms: Math.round(avg(v.lcps)),
          p75_lcp_ms: p75 ?? null,
          avg_cls: v.clss.length > 0 ? Math.round(avg(v.clss) * 1000) / 1000 : null,
          lcp_status: p75 < 2500 ? 'good' : p75 < 4000 ? 'needs_improvement' : 'poor',
        };
      }),
    window: { since, until },
  };
};
