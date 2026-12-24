// Zero-click risk per page from AI crawler hits. Pure; no '@/' imports.
import { addDays, dayInZone, todayInZone } from './siteTime.ts';

export interface CrawlRow {
  url: string | null; bot_name: string | null; bot_type: string | null; request_type: string | null; detected_at: string;
}
export type Trend = 'rising' | 'stable' | 'falling' | 'unknown';
export type RiskLevel = 'critical' | 'high' | 'medium' | 'low' | 'insufficient';

export interface ZeroClickRiskPage {
  url: string;
  totalVisits: number;
  trainingCrawls: number;
  citationCrawls: number;
  generalCrawls: number;
  /** Relative to the busiest page (0–100); null below MIN_CRAWLS_FOR_RISK. */
  riskScore: number | null;
  riskLevel: RiskLevel;
  trend: Trend;
  /** Full 7-day periods, oldest first; `week` is the first site day (YYYY-MM-DD). */
  weeklyTrend: { week: string; visits: number }[];
  topBot: string;
}

export interface ZeroClickRiskData {
  /** The LISTED_PAGES pages with the highest score. */
  pages: ZeroClickRiskPage[];
  totalPages: number;
  summary: {
    criticalPages: number; highRiskPages: number; totalCrawlerVisits: number; mostActiveBot: string; overallTrend: Trend;
  };
}

/** The score is relative to the busiest page, so on a quiet site one hit would score 100. Below this many hits a page gets no level. */
export const MIN_CRAWLS_FOR_RISK = 10;
/** Hits needed in the two compared weeks together before a change is called a trend. */
export const MIN_CRAWLS_FOR_TREND = 10;
export const LISTED_PAGES = 20;

/** Full 7-day periods inside the range, oldest first. They end yesterday at the latest: today is not over. */
export function fullWeeks(from: string, to: string, today: string): string[] {
  const yesterday = addDays(today, -1);
  const weeks: string[] = [];
  for (let start = addDays(to < yesterday ? to : yesterday, -6); start >= from; start = addDays(start, -7)) weeks.unshift(start);
  return weeks;
}

function trendOf(weekly: { visits: number }[]): Trend {
  if (weekly.length < 2) return 'unknown';
  const [prev, recent] = weekly.slice(-2).map((w) => w.visits);
  if (prev + recent < MIN_CRAWLS_FOR_TREND) return 'unknown';
  return recent > prev * 1.2 ? 'rising' : recent < prev * 0.8 ? 'falling' : 'stable';
}

const botOf = (r: CrawlRow) => r.bot_name || r.bot_type || 'Unknown';
function topBot(rows: CrawlRow[]): string {
  const freq = new Map<string, number>();
  for (const r of rows) freq.set(botOf(r), (freq.get(botOf(r)) ?? 0) + 1);
  return [...freq].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '-';
}

export function computeZeroClickRisk(
  rows: CrawlRow[], range: { from: string; to: string; tz?: string }, now: Date = new Date(),
): ZeroClickRiskData {
  const tz = range.tz ?? 'UTC';
  const weeks = fullWeeks(range.from, range.to, todayInZone(tz, now));
  const weekly = (hits: CrawlRow[]) => {
    const counts = new Array<number>(weeks.length).fill(0);
    for (const h of hits) {
      const day = dayInZone(h.detected_at, tz);
      const i = weeks.findIndex((w) => day >= w && day < addDays(w, 7));
      if (i >= 0) counts[i]++;
    }
    return weeks.map((week, i) => ({ week, visits: counts[i] }));
  };

  const byUrl = new Map<string, CrawlRow[]>();
  for (const r of rows) {
    const url = r.url || '/';
    const list = byUrl.get(url);
    if (list) list.push(r); else byUrl.set(url, [r]);
  }
  const maxVisits = [...byUrl.values()].reduce((m, v) => Math.max(m, v.length), 0);

  const all = [...byUrl].map(([url, hits]): ZeroClickRiskPage => {
    const total = hits.length;
    const training = hits.filter((h) => h.request_type === 'training').length;
    const citation = hits.filter((h) => h.request_type === 'citation').length;
    const general = total - training - citation;
    // Training crawls have the largest potential to replace the visit.
    const score = total < MIN_CRAWLS_FOR_RISK ? null
      : Math.min(100, Math.round(((training * 3 + citation * 2 + general) / (maxVisits * 3)) * 100));
    const weeklyTrend = weekly(hits);
    return {
      url, totalVisits: total, trainingCrawls: training, citationCrawls: citation, generalCrawls: general,
      riskScore: score,
      riskLevel: score === null ? 'insufficient' : score >= 75 ? 'critical' : score >= 50 ? 'high' : score >= 25 ? 'medium' : 'low',
      trend: trendOf(weeklyTrend), weeklyTrend, topBot: topBot(hits),
    };
  }).sort((a, b) => (b.riskScore ?? -1) - (a.riskScore ?? -1) || b.totalVisits - a.totalVisits);

  return {
    pages: all.slice(0, LISTED_PAGES),
    totalPages: all.length,
    // Counted over every page, not only the listed ones.
    summary: {
      criticalPages: all.filter((p) => p.riskLevel === 'critical').length,
      highRiskPages: all.filter((p) => p.riskLevel === 'high' || p.riskLevel === 'critical').length,
      totalCrawlerVisits: rows.length,
      mostActiveBot: topBot(rows),
      overallTrend: trendOf(weekly(rows)),
    },
  };
}
