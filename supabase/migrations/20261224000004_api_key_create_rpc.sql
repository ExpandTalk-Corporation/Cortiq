-- MCP plan 1 Task 13 (Task 4 ruling on api_keys writes): keys are created only through create_api_key. The dashboard
-- used to INSERT into api_keys directly as authenticated, choosing permissions and rate_limit itself (any value the
-- CHECKs allow, e.g. 'ga4:read' or 100 000/hour). Now permissions are always {read} (Global Constraint 10), rate_limit
-- is always 1000 (DEFAULT_RATE_LIMIT in _shared/mcp/principal.ts), expiry is bounded, and authenticated keeps only
-- UPDATE (name, is_active) plus the unchanged RLS-scoped SELECT and DELETE.
-- Key generation and hashing stay in the browser: only the SHA-256 hex hash and the display prefix reach the DB.
-- Idempotent: scripts/mcp-test/apply-fixtures.sh re-runs it.

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.create_api_key(
  p_site_id uuid, p_name text, p_key_hash text, p_key_prefix text, p_expires_at timestamptz)
RETURNS TABLE(id uuid, name text, key_prefix text, site_id uuid, permissions text[], rate_limit integer,
              is_active boolean, expires_at timestamptz, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_uid  uuid := auth.uid();
  v_name text := btrim(p_name);
  v_id   uuid;
BEGIN
  -- Same ownership expression as the api_keys_*_own_site RLS policies (20260924000001).
  IF v_uid IS NULL OR p_site_id IS NULL OR p_site_id NOT IN (
       SELECT sites.id FROM public.sites WHERE sites.user_id = v_uid) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_expires_at IS NOT NULL AND (p_expires_at <= now() OR p_expires_at > now() + interval '366 days') THEN
    RAISE EXCEPTION 'expires_at must be empty or within the next 366 days' USING ERRCODE = '22023';
  END IF;
  -- 3..100 matches the table's api_keys_name_length CHECK, so the caller gets 22023 instead of 23514.
  IF v_name IS NULL OR char_length(v_name) NOT BETWEEN 3 AND 100 THEN
    RAISE EXCEPTION 'name must be 3-100 characters' USING ERRCODE = '22023';
  END IF;
  IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'key_hash must be 64 lowercase hex characters' USING ERRCODE = '22023';
  END IF;
  IF p_key_prefix IS NULL OR char_length(p_key_prefix) NOT BETWEEN 1 AND 16 THEN
    RAISE EXCEPTION 'key_prefix must be 1-16 characters' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.api_keys (company_id, site_id, key_hash, key_prefix, name, permissions, rate_limit,
                               created_by, expires_at, is_active)
  VALUES (NULL, p_site_id, p_key_hash, p_key_prefix, v_name, ARRAY['read']::text[], 1000,
          v_uid, p_expires_at, true)
  RETURNING api_keys.id INTO v_id;

  RETURN QUERY
    SELECT k.id, k.name, k.key_prefix, k.site_id, k.permissions, k.rate_limit, k.is_active, k.expires_at, k.created_at
      FROM public.api_keys k
     WHERE k.id = v_id;
END $$;

-- Table: authenticated loses INSERT and table-wide UPDATE; UPDATE comes back on (name, is_active) only. SELECT and
-- DELETE stay (RLS-scoped by api_keys_*_own_site). service_role is not touched.
REVOKE INSERT ON TABLE public.api_keys FROM authenticated;
REVOKE UPDATE ON TABLE public.api_keys FROM authenticated;
-- Supabase's default grants also give authenticated these; none is needed and TRUNCATE would bypass RLS.
REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE public.api_keys FROM authenticated;
GRANT UPDATE (name, is_active) ON TABLE public.api_keys TO authenticated;

-- Function: PUBLIC, anon and every other grantee (other apps' default privileges) out; authenticated only. Owner
-- excluded via oid, not a hardcoded role name (Task 4/5 pattern). service_role never calls it (Edge Functions do not
-- create keys), so it is revoked there like get_mcp_recent_calls.
DO $$
DECLARE r record; f regprocedure := 'public.create_api_key(uuid,text,text,text,timestamptz)'::regprocedure;
BEGIN
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
  FOR r IN SELECT DISTINCT a.grantee AS gid, pg_get_userbyid(a.grantee) AS g
             FROM pg_proc p, aclexplode(p.proacl) a
            WHERE p.oid = f AND a.grantee <> 0
              AND a.grantee <> p.proowner
              AND pg_get_userbyid(a.grantee) NOT IN ('service_role', 'supabase_admin') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r.g);
  END LOOP;
  EXECUTE format('REVOKE ALL ON FUNCTION %s FROM service_role', f);
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
END $$;

-- create_api_key is called over /rest/v1/rpc/...; make it visible to PostgREST immediately.
NOTIFY pgrst, 'reload schema';
