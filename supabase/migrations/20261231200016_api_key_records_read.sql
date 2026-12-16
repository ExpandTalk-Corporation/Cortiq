-- 'records:read' lets a key read the record-level public-api endpoints (visits, pages, agents, conversions,
-- heatmaps). Those rows cannot be suppressed like a group under 5 (MCP spec §5.5), so create_api_key never grants
-- it (it still sets {read}); an admin adds it per key by SQL. Every key existing today has no such value.
ALTER TABLE public.api_keys DROP CONSTRAINT IF EXISTS api_keys_permissions_known;
ALTER TABLE public.api_keys ADD CONSTRAINT api_keys_permissions_known
  CHECK (permissions <@ ARRAY['read', 'analytics:read', 'records:read', 'ga4:read']::text[]);
