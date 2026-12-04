-- RUN AFTER ALL ROWS ARE SEALED (step 2 of 20261204240001).
--
-- Lives outside supabase/migrations on purpose, so `db push` does not apply it early. Apply it
-- only when:
--   1. bing-webmaster-data, seal-legacy-secrets, tracking-check-start, tracking-check-report,
--      canary-tracker and agent-telemetry from this change are deployed, and the dist with the
--      new Bing setup and Tracking Check share UI is live;
--   2. seal-legacy-secrets reports 0 for bing and company_integrations.
-- Then move it into supabase/migrations/ (after 20261204220003) and push. The guard refuses to
-- drop anything while a secret would be lost.

-- Share and canary tokens are hashed in SQL; hash anything written by old function versions
-- between 20261204240001 and the deploy.
UPDATE public.tracking_check_runs
   SET share_token_hash = encode(sha256(convert_to(share_token, 'UTF8')), 'hex')
 WHERE share_token IS NOT NULL AND share_token_hash IS NULL;
UPDATE public.canary_hits
   SET token_hash = encode(sha256(convert_to(token, 'UTF8')), 'hex')
 WHERE token IS NOT NULL AND token_hash IS NULL;

DO $$
DECLARE
  n bigint;
BEGIN
  SELECT count(*) INTO n FROM public.site_integrations WHERE encrypted_credentials IS NOT NULL;
  IF n > 0 THEN RAISE EXCEPTION 'site_integrations: % rows still hold a plaintext key', n; END IF;

  SELECT count(*) INTO n FROM public.company_integrations
   WHERE (credentials IS NOT NULL AND credentials <> '{}'::jsonb)
      OR oauth_access_token IS NOT NULL OR oauth_refresh_token IS NOT NULL;
  IF n > 0 THEN RAISE EXCEPTION 'company_integrations: % rows still hold plaintext secrets', n; END IF;
END;
$$;

-- Bing: the key lives in site_secrets.bing_api_key_sealed.
ALTER TABLE public.site_integrations DROP COLUMN IF EXISTS encrypted_credentials;

-- company_integrations: only secrets_sealed remains.
ALTER TABLE public.company_integrations DROP COLUMN IF EXISTS credentials;
ALTER TABLE public.company_integrations DROP COLUMN IF EXISTS oauth_access_token;
ALTER TABLE public.company_integrations DROP COLUMN IF EXISTS oauth_refresh_token;

-- Tracking Check share links: only the hash remains.
ALTER TABLE public.tracking_check_runs DROP CONSTRAINT IF EXISTS tracking_check_runs_share_expiry;
ALTER TABLE public.tracking_check_runs DROP COLUMN IF EXISTS share_token;
ALTER TABLE public.tracking_check_runs
  ADD CONSTRAINT tracking_check_runs_share_expiry CHECK (share_token_hash IS NULL OR share_expires_at IS NOT NULL);

-- Canary hits: only the hash remains.
DROP INDEX IF EXISTS public.canary_hits_token_idx;
ALTER TABLE public.canary_hits DROP COLUMN IF EXISTS token;
