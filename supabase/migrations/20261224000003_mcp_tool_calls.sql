-- MCP plan 1 (spec 2026-12-06 §5.4): one audit row per tools/call. No arguments, no output, no IP — only what was
-- called, by which key, for which (own) site, and how it ended. Service role writes; owners read through
-- get_mcp_recent_calls (SECURITY DEFINER + explicit owner check, because the table has no policies).
-- Retention: 400 days (audit), 2 hours (rate buckets). Idempotent: scripts/mcp-test/apply-fixtures.sh re-runs it.

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.mcp_tool_calls (
  id             bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  api_key_id     uuid        REFERENCES public.api_keys(id) ON DELETE SET NULL,
  site_id        uuid        NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  tool           text        NOT NULL CHECK (tool ~ '^[a-z][a-z0-9_]{1,63}$'),
  permission     text        CHECK (permission IN ('analytics:read', 'ga4:read', 'sql:execute')),
  outcome        text        NOT NULL CHECK (outcome IN ('ok', 'denied_permission', 'denied_site', 'rate_limited',
                                                         'rate_limit_unavailable', 'invalid_input', 'error')),
  cost_units     integer     NOT NULL DEFAULT 1 CHECK (cost_units BETWEEN 0 AND 1000),
  duration_ms    integer     CHECK (duration_ms >= 0),
  rows_returned  integer     CHECK (rows_returned >= 0),
  bytes_returned integer     CHECK (bytes_returned >= 0),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mcp_tool_calls_site_created_idx ON public.mcp_tool_calls (site_id, created_at DESC);
ALTER TABLE public.mcp_tool_calls ENABLE ROW LEVEL SECURITY;  -- no policies: service role writes, owners read via RPC

CREATE OR REPLACE FUNCTION public.get_mcp_recent_calls(p_site_id uuid, p_limit integer DEFAULT 50)
RETURNS TABLE(created_at timestamptz, tool text, outcome text, key_prefix text, duration_ms integer, rows_returned integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
#variable_conflict use_column
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.sites s WHERE s.id = p_site_id AND s.user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT c.created_at, c.tool, c.outcome, k.key_prefix, c.duration_ms, c.rows_returned
      FROM public.mcp_tool_calls c
      LEFT JOIN public.api_keys k ON k.id = c.api_key_id
     WHERE c.site_id = p_site_id
     ORDER BY c.created_at DESC
     LIMIT least(greatest(coalesce(p_limit, 50), 1), 200);
END $$;

-- SECURITY DEFINER, owned by postgres: deletes across the whole mcp_tool_calls / mcp_rate_buckets tables, which
-- service_role has no DELETE grant on (mcp_rate_buckets: Task 5; mcp_tool_calls: below). Only service_role may
-- call it (via pg_cron or an Edge Function) — it never runs as, or on behalf of, a caller's own privileges.
CREATE OR REPLACE FUNCTION public.mcp_retention()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE n integer; m integer;
BEGIN
  DELETE FROM public.mcp_tool_calls WHERE created_at < now() - interval '400 days';
  GET DIAGNOSTICS n = ROW_COUNT;
  DELETE FROM public.mcp_rate_buckets WHERE window_start < now() - interval '2 hours';
  GET DIAGNOSTICS m = ROW_COUNT;
  RETURN n + m;
END $$;

-- Grants: PUBLIC, anon, authenticated and every other grantee (other apps' default privileges) out; service_role
-- re-granted only what each object actually needs. Owner excluded via oid (a.grantee <> c.relowner / <> p.proowner),
-- not a hardcoded role name, so this holds whatever role runs the push (Task 4/5 pattern).
DO $$
DECLARE r record; f regprocedure;
BEGIN
  REVOKE ALL ON TABLE public.mcp_tool_calls FROM PUBLIC, anon, authenticated;
  FOR r IN SELECT DISTINCT a.grantee AS gid, pg_get_userbyid(a.grantee) AS g
             FROM pg_class c, aclexplode(c.relacl) a
            WHERE c.oid = 'public.mcp_tool_calls'::regclass AND a.grantee <> 0
              AND a.grantee <> c.relowner
              AND pg_get_userbyid(a.grantee) NOT IN ('service_role', 'supabase_admin') LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.mcp_tool_calls FROM %I', r.g);
  END LOOP;
  -- service_role is excluded from the sweep above, so it still holds whatever a new table gets by default; revoke
  -- first, then grant back exactly what it needs to write and read the audit trail. No DELETE: mcp_retention() is
  -- SECURITY DEFINER owned by postgres and does the deleting itself, so service_role never needs it directly.
  REVOKE ALL ON TABLE public.mcp_tool_calls FROM service_role;
  GRANT SELECT, INSERT, DELETE ON TABLE public.mcp_tool_calls TO service_role;

  FOREACH f IN ARRAY ARRAY['public.get_mcp_recent_calls(uuid,integer)'::regprocedure,
                           'public.mcp_retention()'::regprocedure] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    FOR r IN SELECT DISTINCT a.grantee AS gid, pg_get_userbyid(a.grantee) AS g
               FROM pg_proc p, aclexplode(p.proacl) a
              WHERE p.oid = f AND a.grantee <> 0
                AND a.grantee <> p.proowner
                AND pg_get_userbyid(a.grantee) NOT IN ('service_role', 'supabase_admin') LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r.g);
    END LOOP;
  END LOOP;
  -- get_mcp_recent_calls is for dashboard owners only (authenticated, with its own auth.uid() check) — service_role
  -- never calls it, so it is revoked there rather than re-granted. mcp_retention() is the opposite: service_role
  -- (cron/Edge Function) only, never authenticated.
  REVOKE ALL ON FUNCTION public.get_mcp_recent_calls(uuid, integer) FROM service_role;
  GRANT EXECUTE ON FUNCTION public.get_mcp_recent_calls(uuid, integer) TO authenticated;
  GRANT EXECUTE ON FUNCTION public.mcp_retention() TO service_role;
END $$;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('mcp-retention', '17 * * * *', 'SELECT public.mcp_retention()');
  END IF;
END $$;

-- New objects must be visible to PostgREST immediately (get_mcp_recent_calls is called over /rest/v1/rpc/...).
NOTIFY pgrst, 'reload schema';
