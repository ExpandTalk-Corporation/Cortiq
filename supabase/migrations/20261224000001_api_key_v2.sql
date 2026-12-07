-- MCP plan 1 (spec 2026-12-06 §5.1): validate_api_key v2.
-- * Returns (and touches last_used_at for) only active, unexpired keys — before: any matching hash, expired included.
-- * Returns expires_at so the edge code can double-check.
-- * search_path '' + fully qualified names. DROP+CREATE loses grants (20260923000003), so they are set again below.
-- * permissions limited to known values; 'sql:execute' is deliberately absent until plan 3 adds its guard.
-- Idempotent: scripts/mcp-test/apply-fixtures.sh re-runs it on the local stack.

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

ALTER TABLE public.api_keys DROP CONSTRAINT IF EXISTS api_keys_permissions_known;
ALTER TABLE public.api_keys ADD CONSTRAINT api_keys_permissions_known
  CHECK (permissions <@ ARRAY['read', 'analytics:read', 'ga4:read']::text[]);

-- Real prod gap found in Task 2's inventory (dump: GRANT ALL ON TABLE api_keys TO anon; only RLS, no anon
-- policy, protects it today). authenticated keeps its grants from 20260209102124 — its RLS policies
-- (20260924000001, api_keys_select/insert/update/delete_own_site) govern dashboard access, scoped to site
-- ownership. Idempotent: revoking a privilege a role does not hold is a no-op, never an error.
REVOKE ALL ON TABLE public.api_keys FROM anon;

-- Grants: PUBLIC, anon, authenticated and every other grantee (other apps' default privileges) out; service_role in.
DO $$
DECLARE f regprocedure; r record;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.validate_api_key(text)'::regprocedure,
                           'public.log_api_usage(uuid,text,text,integer,integer,text,text)'::regprocedure] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    FOR r IN SELECT DISTINCT pg_get_userbyid(a.grantee) AS g
               FROM pg_proc p, aclexplode(p.proacl) a
              WHERE p.oid = f AND a.grantee <> 0
                AND pg_get_userbyid(a.grantee) NOT IN ('postgres', 'service_role', 'supabase_admin') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r.g);
    END LOOP;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;
