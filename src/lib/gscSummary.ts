// Search Console totals for the cards. Pure; no '@/' imports.
import { ratio } from './metrics.ts';

export interface GSCSummary {
  totalClicks: number;
  totalImpressions: number;
  /** null when there are no impressions to divide by. */
  avgCtr: number | null;
  avgPosition: number | null;
}

/** Totals over the listed queries. `ctr` is a fraction (clicks / impressions), like the rows' own ctr. */
export function summariseGSC(rows: { clicks: number; impressions: number; position?: number | null }[]): GSCSummary {
  const totalClicks = rows.reduce((s, r) => s + r.clicks, 0);
  const totalImpressions = rows.reduce((s, r) => s + r.impressions, 0);
  // Weighted by impressions, like Search Console's own average position.
  const ranked = rows.filter((r) => r.position != null && r.impressions > 0);
  return {
    totalClicks,
    totalImpressions,
    avgCtr: ratio(totalClicks, totalImpressions),
    avgPosition: ratio(
      ranked.reduce((s, r) => s + r.position! * r.impressions, 0),
      ranked.reduce((s, r) => s + r.impressions, 0),
    ),
  };
}
