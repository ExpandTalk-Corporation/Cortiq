// utm_medium values the CortIQ-side Ads view (paid-ads-analytics) counts as paid.
// Same list in get_paid_ads_summary (SQL) and paid-ads-analytics; tests/foundation/counting-fixes.test.mjs compares them.
export const PAID_MEDIUMS = ['cpc', 'ppc', 'paid', 'paid-social', 'paid_social', 'paidsocial', 'paid-search', 'paid_search', 'paidsearch', 'display'] as const;
