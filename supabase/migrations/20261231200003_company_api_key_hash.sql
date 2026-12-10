-- Account keys (companies.api_key) are stored as a SHA-256 hash.
--
-- The account key is an account-wide credential: it authenticates tracking for every site the
-- owner has (track-event, aggregate-hit, link-click-counter) and is the Bearer for OTLP spans
-- (agent-telemetry). Old WordPress installs still send it from public pages, so clients keep
-- sending the same raw key; only the stored form changes. The Edge Functions look the key up by
-- api_key_hash (_shared/account-key.ts: lower-case hex SHA-256 of the UTF-8 bytes, the same
-- format as api_keys.key_hash).
--
-- Step 1 (this migration): add + backfill the hash, keep it in sync with a trigger, and add
-- issue_company_api_key() which hands out a new key once and stores only its hash.
-- Step 2 (supabase/migrations-after-sealing/, after the functions are deployed): drop api_key.

ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS api_key_hash text;

UPDATE public.companies
   SET api_key_hash = encode(sha256(convert_to(api_key, 'UTF8')), 'hex')
 WHERE api_key IS NOT NULL;

ALTER TABLE public.companies DROP CONSTRAINT IF EXISTS companies_api_key_hash_format;
ALTER TABLE public.companies
  ADD CONSTRAINT companies_api_key_hash_format CHECK (api_key_hash IS NULL OR api_key_hash ~ '^[0-9a-f]{64}$');
CREATE UNIQUE INDEX IF NOT EXISTS companies_api_key_hash_key ON public.companies (api_key_hash);

-- New companies get no plaintext key once step 2 drops the column; until then the column may be null.
ALTER TABLE public.companies ALTER COLUMN api_key DROP NOT NULL;

CREATE OR REPLACE FUNCTION public.companies_sync_api_key_hash()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.api_key IS NOT NULL THEN
    NEW.api_key_hash := encode(sha256(convert_to(NEW.api_key, 'UTF8')), 'hex');
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS companies_sync_api_key_hash ON public.companies;
CREATE TRIGGER companies_sync_api_key_hash
  BEFORE INSERT OR UPDATE OF api_key ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.companies_sync_api_key_hash();

-- Issues (or rotates) a company's account key. Returns the raw key exactly once; only its hash is
-- stored and the plaintext column is cleared. Service role only (admin scripts, future settings
-- function); a rotation stops every install that still sends the old key.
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
     SET api_key = NULL,
         api_key_hash = encode(sha256(convert_to(v_key, 'UTF8')), 'hex')
   WHERE id = p_company_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'company not found';
  END IF;
  RETURN v_key;
END;
$$;

REVOKE ALL ON FUNCTION public.issue_company_api_key(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_company_api_key(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.companies_sync_api_key_hash() FROM PUBLIC, anon, authenticated;

COMMENT ON COLUMN public.companies.api_key_hash IS
  'SHA-256 (hex) of the account key. The raw key is never stored once api_key is dropped.';
