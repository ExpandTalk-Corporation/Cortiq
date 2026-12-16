-- Sealed columns for secrets that must be recovered later (step 1 of 2).
--
-- Values are AES-256-GCM sealed by the Edge Functions (_shared/sealed-secret.ts, key
-- SECRETS_SEAL_KEY, format 'v1:' + base64). SQL cannot seal them, so there is no SQL backfill:
-- the functions seal a legacy plaintext value the first time they read it (lazy migration) and
-- the one-off seal-legacy-secrets function seals whatever is left. The plaintext columns are
-- dropped by supabase/migrations-after-sealing/20261231900001_drop_plaintext_secrets.sql, which
-- refuses to run while any plaintext remains.
--
-- None of the sealed columns is readable by anon or authenticated:
--  * site_google_credentials has column-level grants only (20261003000001); the new column is
--    not granted.
--  * site_secrets and company_secrets have RLS on, no anon/authenticated policy and no grants.

-- 1. Search Console: sealed refresh token. Access tokens are no longer stored.
ALTER TABLE public.site_google_credentials ADD COLUMN IF NOT EXISTS refresh_token_sealed text;
ALTER TABLE public.site_google_credentials DROP CONSTRAINT IF EXISTS site_google_credentials_refresh_token_sealed_format;
ALTER TABLE public.site_google_credentials
  ADD CONSTRAINT site_google_credentials_refresh_token_sealed_format
  CHECK (refresh_token_sealed IS NULL OR refresh_token_sealed LIKE 'v1:%');
ALTER TABLE public.site_google_credentials ALTER COLUMN refresh_token DROP NOT NULL;
ALTER TABLE public.site_google_credentials DROP CONSTRAINT IF EXISTS site_google_credentials_has_refresh_token;
ALTER TABLE public.site_google_credentials
  ADD CONSTRAINT site_google_credentials_has_refresh_token
  CHECK (refresh_token IS NOT NULL OR refresh_token_sealed IS NOT NULL);
REVOKE ALL (refresh_token_sealed) ON public.site_google_credentials FROM anon, authenticated;

-- 2. HubSpot webhook signing secret: its own service-only table, so plain reads of sites never
--    carry it. Written by hubspot-lead-webhook (_configure), read by the webhook itself.
CREATE TABLE IF NOT EXISTS public.site_secrets (
  site_id uuid PRIMARY KEY REFERENCES public.sites(id) ON DELETE CASCADE,
  hubspot_webhook_secret_sealed text CHECK (hubspot_webhook_secret_sealed IS NULL OR hubspot_webhook_secret_sealed LIKE 'v1:%'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.site_secrets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.site_secrets FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.site_secrets TO service_role;
COMMENT ON TABLE public.site_secrets IS
  'Sealed per-site secrets (AES-GCM, SECRETS_SEAL_KEY). Service role only; never returned to clients.';

-- 3. Anthropic BYOK key: sealed, plus the last four characters for the status hint.
ALTER TABLE public.company_secrets ADD COLUMN IF NOT EXISTS anthropic_api_key_sealed text;
ALTER TABLE public.company_secrets DROP CONSTRAINT IF EXISTS company_secrets_anthropic_api_key_sealed_format;
ALTER TABLE public.company_secrets
  ADD CONSTRAINT company_secrets_anthropic_api_key_sealed_format
  CHECK (anthropic_api_key_sealed IS NULL OR anthropic_api_key_sealed LIKE 'v1:%');
ALTER TABLE public.company_secrets ADD COLUMN IF NOT EXISTS anthropic_api_key_last4 text
  CHECK (anthropic_api_key_last4 IS NULL OR char_length(anthropic_api_key_last4) <= 4);
UPDATE public.company_secrets
   SET anthropic_api_key_last4 = right(anthropic_api_key, 4)
 WHERE anthropic_api_key IS NOT NULL AND anthropic_api_key_last4 IS NULL;
REVOKE ALL ON public.company_secrets FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.company_secrets TO service_role;

-- 4. sites.google_ads_access_token: nulled and deprecated in 20261117000004, no reader or writer.
ALTER TABLE public.sites DROP COLUMN IF EXISTS google_ads_access_token;
