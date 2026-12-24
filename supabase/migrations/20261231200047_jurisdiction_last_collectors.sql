-- The customer's Off and the decision log now also cover hubspot-lead-webhook and agent-telemetry (its link between
-- an AI agent's span and a visit). Push this BEFORE deploying them, or their log rows are refused (non-fatal).

ALTER TABLE public.jurisdiction_decisions_daily DROP CONSTRAINT IF EXISTS jurisdiction_decisions_daily_fn_check;
ALTER TABLE public.jurisdiction_decisions_daily ADD CONSTRAINT jurisdiction_decisions_daily_fn_check CHECK (fn IN (
  'aggregate-hit','server-hit','ai-bot-tracker','track-event','visitor-identification',
  'record-conversion','store-consent','google-ads-quality-upload',
  'ai-search-tracker','link-click-counter','ecommerce-tracking','canary-tracker','track-web-vitals',
  'pixel-tracking','content-tracking','media-analytics','cloudflare-ingest','import-server-logs',
  'hubspot-lead-webhook','agent-telemetry'));
