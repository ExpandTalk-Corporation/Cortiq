-- Sealed and hashed columns for the remaining plaintext secrets (step 1 of 2).
--
-- Sealed values (AES-256-GCM, SECRETS_SEAL_KEY, 'v1:' + base64) are written by the Edge
-- Functions; SQL cannot seal, so legacy plaintext is sealed lazily on first read and by the
-- one-off seal-legacy-secrets sweep. Tokens that are only ever compared are hashed here
-- (SHA-256 hex, built-in sha256(), no pgcrypto). The plaintext columns are dropped by
-- supabase/migrations-after-sealing/20261231900002_drop_plaintext_secrets_2.sql, which refuses
-- to run while any plaintext remains.

-- 1. Bing Webmaster Tools API key: the browser wrote it in plaintext to
--    site_integrations.encrypted_credentials and read it back. It now goes through the
--    bing-webmaster-data function into site_secrets; site_integrations keeps a marker row only
--    and is service-role only.
ALTER TABLE public.site_secrets ADD COLUMN IF NOT EXISTS bing_api_key_sealed text;
ALTER TABLE public.site_secrets DROP CONSTRAINT IF EXISTS site_secrets_bing_api_key_sealed_format;
ALTER TABLE public.site_secrets
  ADD CONSTRAINT site_secrets_bing_api_key_sealed_format
  CHECK (bing_api_key_sealed IS NULL OR bing_api_key_sealed LIKE 'v1:%');
ALTER TABLE public.site_integrations ALTER COLUMN encrypted_credentials DROP NOT NULL;
REVOKE ALL ON public.site_integrations FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.site_integrations TO service_role;

-- 2. company_integrations: credentials + OAuth tokens sealed together as one JSON document.
--    No server code reads them and the browser hook is gone, so authenticated keeps SELECT on
--    the non-secret columns only.
ALTER TABLE public.company_integrations ADD COLUMN IF NOT EXISTS secrets_sealed text;
ALTER TABLE public.company_integrations DROP CONSTRAINT IF EXISTS company_integrations_secrets_sealed_format;
ALTER TABLE public.company_integrations
  ADD CONSTRAINT company_integrations_secrets_sealed_format
  CHECK (secrets_sealed IS NULL OR secrets_sealed LIKE 'v1:%');
ALTER TABLE public.company_integrations ALTER COLUMN credentials DROP NOT NULL;
REVOKE ALL ON public.company_integrations FROM PUBLIC, anon, authenticated;
GRANT SELECT (id, company_id, integration_type, token_expires_at, oauth_scopes, account_metadata, status,
              error_message, last_synced_at, created_by, created_at, updated_at)
  ON public.company_integrations TO authenticated;
GRANT ALL ON public.company_integrations TO service_role;

-- 3. remarketing_settings.meta_access_token: never read or written by any code.
ALTER TABLE public.remarketing_settings DROP COLUMN IF EXISTS meta_access_token;

-- 4. Tracking Check share links: only the SHA-256 of the token is kept. The token is shown once
--    when the link is created; tracking-check-report hashes the presented token to look it up.
ALTER TABLE public.tracking_check_runs ADD COLUMN IF NOT EXISTS share_token_hash text UNIQUE
  CHECK (share_token_hash IS NULL OR share_token_hash ~ '^[0-9a-f]{64}$');
UPDATE public.tracking_check_runs
   SET share_token_hash = encode(sha256(convert_to(share_token, 'UTF8')), 'hex')
 WHERE share_token IS NOT NULL AND share_token_hash IS NULL;
ALTER TABLE public.tracking_check_runs DROP CONSTRAINT IF EXISTS tracking_check_runs_share_expiry;
ALTER TABLE public.tracking_check_runs
  ADD CONSTRAINT tracking_check_runs_share_expiry
  CHECK ((share_token IS NULL AND share_token_hash IS NULL) OR share_expires_at IS NOT NULL);
REVOKE SELECT (share_token) ON public.tracking_check_runs FROM authenticated;

-- 5. Canary hits: the canary token is stored as its SHA-256 only (correlation needs equality,
--    not the value).
ALTER TABLE public.canary_hits ADD COLUMN IF NOT EXISTS token_hash text
  CHECK (token_hash IS NULL OR token_hash ~ '^[0-9a-f]{64}$');
UPDATE public.canary_hits
   SET token_hash = encode(sha256(convert_to(token, 'UTF8')), 'hex')
 WHERE token IS NOT NULL AND token_hash IS NULL;
ALTER TABLE public.canary_hits ALTER COLUMN token DROP NOT NULL;
CREATE INDEX IF NOT EXISTS canary_hits_token_hash_idx ON public.canary_hits(token_hash);

-- 6. Agent telemetry: OTLP exporters can put credentials in span attributes
--    (e.g. http.request.header.authorization). agent-telemetry now redacts them on ingest
--    (_shared/redact-attributes.ts); this replaces the stored ones with 'sha256:' + hex using the
--    same key rule: split camelCase, lowercase, split on . _ -, and match a sensitive segment
--    (or 'api' followed by 'key'). 'tokens' and 'token' + 'count' are not a match, so token
--    counts (gen_ai.usage.input_tokens, llm.token_count.prompt) stay.
CREATE OR REPLACE FUNCTION pg_temp.is_sensitive_attr(k text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  WITH parts AS (
    SELECT p, ord FROM unnest(regexp_split_to_array(
      lower(regexp_replace(k, '([a-z0-9])([A-Z])', '\1_\2', 'g')), '[._-]+')) WITH ORDINALITY AS t(p, ord)
  )
  SELECT EXISTS (
    SELECT 1 FROM parts a LEFT JOIN parts b ON b.ord = a.ord + 1
     WHERE a.p IN ('authorization', 'apikey', 'token', 'secret', 'password', 'passwd', 'cookie', 'bearer',
                   'credential', 'credentials')
       AND NOT (a.p = 'token' AND b.p IN ('count', 'counts'))
  ) OR EXISTS (
    SELECT 1 FROM parts a JOIN parts b ON b.ord = a.ord + 1 WHERE a.p = 'api' AND b.p = 'key'
  )
$$;

CREATE OR REPLACE FUNCTION pg_temp.redact_attrs(attrs jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(jsonb_object_agg(
           key,
           CASE WHEN pg_temp.is_sensitive_attr(key) AND jsonb_typeof(value) <> 'null'
                THEN to_jsonb('sha256:' || encode(sha256(convert_to(
                       CASE WHEN jsonb_typeof(value) = 'string' THEN value #>> '{}' ELSE value::text END,
                       'UTF8')), 'hex'))
                ELSE value END), '{}'::jsonb)
    FROM jsonb_each(attrs)
$$;

UPDATE public.agent_spans
   SET attributes          = pg_temp.redact_attrs(attributes),
       resource_attributes = pg_temp.redact_attrs(resource_attributes)
 WHERE jsonb_typeof(attributes) = 'object' AND jsonb_typeof(resource_attributes) = 'object'
   AND (EXISTS (SELECT 1 FROM jsonb_object_keys(attributes) k WHERE pg_temp.is_sensitive_attr(k))
     OR EXISTS (SELECT 1 FROM jsonb_object_keys(resource_attributes) k WHERE pg_temp.is_sensitive_attr(k)));
