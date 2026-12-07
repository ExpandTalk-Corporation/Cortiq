-- MCP plan 1 (spec 2026-12-06 §5.3): atomic, fail-closed rate limit. One statement charges the bucket; concurrent
-- calls serialise on the row lock, so no overshoot. Denied calls are not charged. Fixed 1-hour window.
-- check_rate_limit (both overloads) stays: other functions use it.
-- Idempotent: scripts/mcp-test/apply-fixtures.sh re-runs it on the local stack.

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.mcp_rate_buckets (
  api_key_id   uuid        NOT NULL REFERENCES public.api_keys(id) ON DELETE CASCADE,
  window_start timestamptz NOT NULL,
  used         integer     NOT NULL CHECK (used >= 0),
  PRIMARY KEY (api_key_id, window_start)
);
ALTER TABLE public.mcp_rate_buckets ENABLE ROW LEVEL SECURITY;  -- no policies: service role only

CREATE OR REPLACE FUNCTION public.consume_rate_limit(p_api_key_id uuid, p_cost integer, p_limit integer)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_used integer;
BEGIN
  IF p_api_key_id IS NULL OR p_cost IS NULL OR p_cost < 1 OR p_cost > 1000
     OR p_limit IS NULL OR p_limit < 1 OR p_limit > 100000 THEN
    RAISE EXCEPTION 'invalid rate limit arguments' USING ERRCODE = '22023';
  END IF;
  IF p_cost > p_limit THEN
    RETURN false;
  END IF;
  -- UTC explicitly (review finding 3): date_trunc('hour', timestamptz) alone truncates in the session
  -- TimeZone, so two sessions on different fractional-hour zones (e.g. +05:30) could write to different
  -- buckets for the same wall-clock hour. The 3-arg form is stable regardless of session TimeZone.
  INSERT INTO public.mcp_rate_buckets AS b (api_key_id, window_start, used)
  VALUES (p_api_key_id, date_trunc('hour', now(), 'UTC'), p_cost)
  ON CONFLICT (api_key_id, window_start)
    DO UPDATE SET used = b.used + EXCLUDED.used
    WHERE b.used + EXCLUDED.used <= p_limit
  RETURNING b.used INTO v_used;
  RETURN FOUND;
END $$;

-- Grants: PUBLIC, anon, authenticated and every other grantee (other apps' default privileges) out; service_role
-- in. Owner excluded via relowner/proowner (oid, not a hardcoded role name) so this holds whatever role runs the
-- push (Task 4 review finding 7).
DO $$
DECLARE r record;
BEGIN
  REVOKE ALL ON TABLE public.mcp_rate_buckets FROM PUBLIC, anon, authenticated;
  REVOKE ALL ON FUNCTION public.consume_rate_limit(uuid, integer, integer) FROM PUBLIC, anon, authenticated;
  FOR r IN SELECT DISTINCT a.grantee AS gid, pg_get_userbyid(a.grantee) AS g
             FROM pg_class c, aclexplode(c.relacl) a
            WHERE c.oid = 'public.mcp_rate_buckets'::regclass AND a.grantee <> 0
              AND a.grantee <> c.relowner
              AND pg_get_userbyid(a.grantee) NOT IN ('service_role', 'supabase_admin') LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.mcp_rate_buckets FROM %I', r.g);
  END LOOP;
  FOR r IN SELECT DISTINCT a.grantee AS gid, pg_get_userbyid(a.grantee) AS g
             FROM pg_proc p, aclexplode(p.proacl) a
            WHERE p.oid = 'public.consume_rate_limit(uuid,integer,integer)'::regprocedure AND a.grantee <> 0
              AND a.grantee <> p.proowner
              AND pg_get_userbyid(a.grantee) NOT IN ('service_role', 'supabase_admin') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.consume_rate_limit(uuid, integer, integer) FROM %I', r.g);
  END LOOP;
  -- service_role is excluded from the sweep above, so it still holds whatever a new table gets by default
  -- (ALL, including TRUNCATE/REFERENCES/TRIGGER) — the GRANT below would not narrow anything on its own
  -- (review finding 6). Revoke first, then grant back only what consume_rate_limit (SECURITY INVOKER, runs
  -- as the caller) actually needs for its one statement: SELECT (the ON CONFLICT ... WHERE and RETURNING
  -- clauses read b.used — verified: INSERT+UPDATE alone is not enough, Postgres requires SELECT too),
  -- INSERT and UPDATE (the upsert itself). No DELETE: retention cleanup is Task 6's job and grants it there
  -- when it exists (finding 2, out of scope here). No sequence to narrow: the PK is composite, not serial.
  REVOKE ALL ON TABLE public.mcp_rate_buckets FROM service_role;
  GRANT SELECT, INSERT, UPDATE ON TABLE public.mcp_rate_buckets TO service_role;
  GRANT EXECUTE ON FUNCTION public.consume_rate_limit(uuid, integer, integer) TO service_role;
END $$;

-- New function must be visible to PostgREST immediately (tests/mcp-e2e/rate-limit.test.mjs calls it over
-- /rest/v1/rpc/consume_rate_limit); nudge the schema cache rather than waiting for the DDL watcher.
NOTIFY pgrst, 'reload schema';
