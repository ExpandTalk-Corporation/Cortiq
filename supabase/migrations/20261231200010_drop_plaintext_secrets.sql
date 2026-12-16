-- Step 2 of 20261231200003 + 20261231200004: drop the plaintext columns.
--
-- Kept in supabase/migrations-after-sealing/ until seal-legacy-secrets reported 0 everywhere
-- (2026-12-10), then moved here. The guard below refuses to drop anything while a plaintext
-- value is still present.

DO $$
DECLARE
  n bigint;
BEGIN
  SELECT count(*) INTO n FROM public.companies WHERE api_key IS NOT NULL OR api_key_hash IS NULL;
  IF n > 0 THEN RAISE EXCEPTION 'companies: % rows still have a plaintext api_key or no api_key_hash', n; END IF;

  SELECT count(*) INTO n FROM public.site_google_credentials
   WHERE refresh_token IS NOT NULL OR access_token IS NOT NULL OR refresh_token_sealed IS NULL;
  IF n > 0 THEN RAISE EXCEPTION 'site_google_credentials: % rows not sealed yet', n; END IF;

  SELECT count(*) INTO n FROM public.sites WHERE hubspot_webhook_secret IS NOT NULL;
  IF n > 0 THEN RAISE EXCEPTION 'sites: % rows still hold hubspot_webhook_secret', n; END IF;

  SELECT count(*) INTO n FROM public.company_secrets WHERE anthropic_api_key IS NOT NULL;
  IF n > 0 THEN RAISE EXCEPTION 'company_secrets: % rows still hold anthropic_api_key', n; END IF;
END;
$$;

-- Account keys: only the hash remains.
DROP TRIGGER IF EXISTS companies_sync_api_key_hash ON public.companies;
DROP FUNCTION IF EXISTS public.companies_sync_api_key_hash();
ALTER TABLE public.companies DROP COLUMN IF EXISTS api_key;

-- issue_company_api_key() cleared api_key; PL/pgSQL resolves columns at call time, so redefine it
-- without the dropped column.
CREATE OR REPLACE FUNCTION public.issue_company_api_key(p_company_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_key text := 'cak_' || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
BEGIN
  UPDATE public.companies
     SET api_key_hash = encode(sha256(convert_to(v_key, 'UTF8')), 'hex')
   WHERE id = p_company_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'company not found';
  END IF;
  RETURN v_key;
END;
$$;
REVOKE ALL ON FUNCTION public.issue_company_api_key(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_company_api_key(uuid) TO service_role;

-- Search Console: only the sealed refresh token remains (the has_refresh_token CHECK goes with
-- the column).
ALTER TABLE public.site_google_credentials DROP COLUMN IF EXISTS refresh_token;
ALTER TABLE public.site_google_credentials DROP COLUMN IF EXISTS access_token;
ALTER TABLE public.site_google_credentials ALTER COLUMN refresh_token_sealed SET NOT NULL;

-- HubSpot and Anthropic.
ALTER TABLE public.sites DROP COLUMN IF EXISTS hubspot_webhook_secret;
ALTER TABLE public.company_secrets DROP COLUMN IF EXISTS anthropic_api_key;
