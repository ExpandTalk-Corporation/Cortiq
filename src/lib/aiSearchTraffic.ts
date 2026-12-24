// First-party AI-referred visits (ai_search_traffic, written by ai-search-tracker). Pure; no '@/' imports.
import { dayInZone } from './siteTime.ts';
import { meanMeasured, percent } from './metrics.ts';

export interface AISearchRow {
  id: string; session_id: string; url: string; ai_platform: string | null; landed_at: string;
  pages_viewed: number | null; session_duration: number | null; bounce: boolean | null;
}

export interface AISearchTrafficData {
  totalSessions: number;
  totalPageviews: number;
  /** Seconds; null when no visit reported its time. */
  avgSessionDuration: number | null;
  /** Percent of the visits that reported engagement; null when none did. */
  bounceRate: number | null;
  platforms: {
    name: string; sessions: number; pageviews: number; avgDuration: number | null; bounceRate: number | null; percentage: number;
  }[];
  dailyTrend: { date: string; sessions: number }[];
  topLandingPages: { url: string; sessions: number }[];
}

function groupBy(rows: AISearchRow[], key: (r: AISearchRow) => string): [string, AISearchRow[]][] {
  const map = new Map<string, AISearchRow[]>();
  for (const r of rows) {
    const list = map.get(key(r));
    if (list) list.push(r); else map.set(key(r), [r]);
  }
  return [...map];
}

// Time and bounce arrive together in one update when the page is hidden. Before that the row says
// bounce = false and session_duration = null, which means "not reported", not "no bounce, 0 seconds".
const engagement = (rows: AISearchRow[]) => {
  const reported = rows.filter((r) => r.session_duration !== null);
  const duration = meanMeasured(reported.map((r) => r.session_duration));
  return {
    duration: duration === null ? null : Math.round(duration),
    bounceRate: percent(reported.filter((r) => r.bounce).length, reported.length),
  };
};
const pageviews = (rows: AISearchRow[]) => rows.reduce((s, r) => s + (r.pages_viewed ?? 0), 0);

export function summariseAISearch(rows: AISearchRow[], tz = 'UTC'): AISearchTrafficData {
  const total = engagement(rows);
  return {
    totalSessions: rows.length,
    totalPageviews: pageviews(rows),
    avgSessionDuration: total.duration,
    bounceRate: total.bounceRate,
    platforms: groupBy(rows, (r) => r.ai_platform || 'other').map(([name, list]) => {
      const e = engagement(list);
      return {
        name: name.charAt(0).toUpperCase() + name.slice(1), sessions: list.length, pageviews: pageviews(list),
        avgDuration: e.duration, bounceRate: e.bounceRate, percentage: (list.length / rows.length) * 100,
      };
    }).sort((a, b) => b.sessions - a.sessions),
    dailyTrend: groupBy(rows, (r) => dayInZone(r.landed_at, tz))
      .map(([date, list]) => ({ date, sessions: new Set(list.map((r) => r.session_id)).size }))
      .sort((a, b) => a.date.localeCompare(b.date)),
    topLandingPages: groupBy(rows, (r) => r.url)
      .map(([url, list]) => ({ url, sessions: list.length }))
      .sort((a, b) => b.sessions - a.sessions).slice(0, 10),
  };
}
