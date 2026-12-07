-- MCP plan 1 (spec 2026-12-06 §5.1): validate_api_key v2.
-- * v1 already returned only active, unexpired keys on its SELECT (baseline 7166-7172); the UPDATE that sets
--   last_used_at was not scoped the same way, so it touched last_used_at even for an expired/inactive/non-matching
--   key. v2 scopes the UPDATE...RETURNING itself to active/unexpired rows, so last_used_at is no longer touched
--   for those; returned rows are otherwise unchanged.
-- * Returns expires_at (new column) so the edge code can double-check.
-- * search_path '' + fully qualified names. DROP+CREATE loses grants (20260923000003), so they are set again below.
-- * permissions limited to known values; 'sql:execute' is deliberately absent until plan 3 adds its guard.
-- Idempotent: scripts/mcp-test/apply-fixtures.sh re-runs it on the local stack.

SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.validate_api_key(text);
CREATE FUNCTION public.validate_api_key(p_key_hash text)
RETURNS TABLE(api_key_id uuid, company_id uuid, site_id uuid, permissions text[], rate_limit integer, expires_at timestamptz)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  WITH hit AS (
    UPDATE public.api_keys k
       SET last_used_at = now()
     WHERE k.key_hash = p_key_hash
       AND k.is_active IS TRUE
       AND (k.expires_at IS NULL OR k.expires_at > now())
    RETURNING k.id, k.company_id, k.site_id, k.permissions, k.rate_limit, k.expires_at
  )
  SELECT hit.id, hit.company_id, hit.site_id, hit.permissions, hit.rate_limit, hit.expires_at FROM hit;
$$;

-- log_api_usage keeps its body; it gets a fixed search_path (it had none).
ALTER FUNCTION public.log_api_usage(uuid, text, text, integer, integer, text, text) SET search_path = public, pg_temp;

-- Guard: ADD CONSTRAINT below validates every existing row. A bare constraint violation aborts db push with
-- no indication of which value is at fault; fail loudly and name the offending values instead.
DO $$
DECLARE bad text[];
BEGIN
  SELECT array_agg(DISTINCT v) INTO bad
    FROM public.api_keys k, unnest(k.permissions) AS v
   WHERE NOT (ARRAY[v] <@ ARRAY['read', 'analytics:read', 'ga4:read']::text[]);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'api_keys.permissions contains unknown values: %', bad;
  END IF;
END $$;

ALTER TABLE public.api_keys DROP CONSTRAINT IF EXISTS api_keys_permissions_known;
ALTER TABLE public.api_keys ADD CONSTRAINT api_keys_permissions_known
  CHECK (permissions <@ ARRAY['read', 'analytics:read', 'ga4:read']::text[]);

-- Real prod gap found in Task 2's inventory (dump: GRANT ALL ON TABLE api_keys TO anon; only RLS, no anon
-- policy, protects it today). authenticated keeps its grants from 20260209102124 — its RLS policies
-- (20260924000001, api_keys_select/insert/update/delete_own_site) govern dashboard access, scoped to site
-- ownership. Idempotent: revoking a privilege a role does not hold is a no-op, never an error.
REVOKE ALL ON TABLE public.api_keys FROM anon;

-- Same class of gap on api_key_usage + its id sequence (dump: GRANT ALL TO anon on both). Verified: no code
-- in src/ or supabase/functions/ reads or writes api_key_usage as anon — the two call sites of log_api_usage
-- (mcp-server/index.ts:1137, public-api/index.ts:69) both use the service-role client, and the only reader
-- is the authenticated-scoped RLS policy api_key_usage_select_own_site.
REVOKE ALL ON TABLE public.api_key_usage FROM anon;
REVOKE ALL ON SEQUENCE public.api_key_usage_id_seq FROM anon;

-- Grants: PUBLIC, anon, authenticated and every other grantee (other apps' default privileges) out; service_role in.
-- Owner excluded via p.proowner (not a hardcoded role name) so this holds whatever role runs the push.
DO $$
DECLARE f regprocedure; r record;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.validate_api_key(text)'::regprocedure,
                           'public.log_api_usage(uuid,text,text,integer,integer,text,text)'::regprocedure] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    FOR r IN SELECT DISTINCT a.grantee AS gid, pg_get_userbyid(a.grantee) AS g
               FROM pg_proc p, aclexplode(p.proacl) a
              WHERE p.oid = f AND a.grantee <> 0
                AND a.grantee <> p.proowner
                AND pg_get_userbyid(a.grantee) NOT IN ('service_role', 'supabase_admin') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r.g);
    END LOOP;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;

-- DROP+CREATE briefly drops validate_api_key from PostgREST's schema cache until its DDL watcher reloads;
-- nudge it immediately rather than waiting (it is not called over PostgREST anyway — edge functions use the
-- service-role client's .rpc() — but this removes the window entirely at no cost).
NOTIFY pgrst, 'reload schema';
