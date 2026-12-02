// supabase/functions/_shared/jurisdiction-collectors.ts
// Which collectors call the jurisdiction gate and which do not yet. Kept in sync with the
// `jurisdiction_decisions_daily.fn` CHECK and the runbook's "Not yet wired" section by
// tests/foundation/jurisdiction-collectors.test.mjs.

/** Functions that log every decision and honour the customer's Off. */
export const WIRED_COLLECTORS = [
  'aggregate-hit', 'server-hit', 'ai-bot-tracker', 'track-event', 'visitor-identification', 'record-conversion',
  'store-consent', 'google-ads-quality-upload', 'ai-search-tracker', 'link-click-counter', 'ecommerce-tracking',
  'canary-tracker', 'track-web-vitals', 'pixel-tracking', 'content-tracking', 'media-analytics', 'cloudflare-ingest',
  'import-server-logs',
] as const;

export interface UnwiredCollector { fn: string; status: 'by_design' | 'not_assessed'; reason: string }

/** Functions that do not call the gate: a customer Off does not reach them. */
export const NOT_YET_WIRED: readonly UnwiredCollector[] = [
  {
    fn: 'agent-telemetry', status: 'by_design',
    reason: "Company-scoped OpenTelemetry spans from the customer's own AI agents; no site_id and no visitor data, so no site purpose applies.",
  },
  {
    fn: 'hubspot-lead-webhook', status: 'not_assessed',
    reason: 'Updates lead quality on existing conversion rows; not assessed in the 2026-11-20 pass.',
  },
];
