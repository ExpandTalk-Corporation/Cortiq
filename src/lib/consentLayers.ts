// Consent Impact figures. Only the consent-free aggregate counts are an all-visitor base: page_views are
// already limited to visitors who accepted analytics, so acceptance must never be applied to them again.
// No '@/' imports.
export function consentLayers({ aggregate, acceptance }: {
  /** get_aggregate_summary for the period; null when aggregate measurement is off or not loaded. */
  aggregate: { pageviews: number; daysWithData: number } | null;
  /** Share of banner answers that accepted analytics (0..1); null without answers. */
  acceptance: number | null;
}): { allPageViews: number | null; acceptancePct: number | null; ga4Estimate: number | null } {
  // No day with data = the beacon has not reported: not measured, not zero page views.
  const allPageViews = aggregate && aggregate.daysWithData > 0 ? aggregate.pageviews : null;
  return {
    allPageViews,
    acceptancePct: acceptance === null ? null : Math.round(acceptance * 100),
    ga4Estimate: allPageViews === null || acceptance === null ? null : Math.round(allPageViews * acceptance),
  };
}
