-- MCP follow-up M2 (docs/runbooks/mcp-plan1-rollout.md step 10): at most one rate_limited audit row per key and
-- rate window. Once a key is over its hourly limit every further call is rate_limited until the next UTC hour, so
-- without this a caller could grow mcp_tool_calls without bound. A BEFORE INSERT trigger stamps rate_window (the same
-- UTC hour consume_rate_limit charges) on rate_limited rows only; the unique index lets the Edge Function's
-- ON CONFLICT DO NOTHING drop repeats. Other outcomes keep rate_window NULL, and NULLs never conflict.
-- Idempotent: scripts/mcp-test/apply-fixtures.sh may re-run it.

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.mcp_tool_calls ADD COLUMN IF NOT EXISTS rate_window timestamptz;

-- Set by the database, never by the caller: a client-sent value is overwritten.
CREATE OR REPLACE FUNCTION public.mcp_tool_calls_rate_window()
RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
  NEW.rate_window := CASE WHEN NEW.outcome = 'rate_limited' THEN date_trunc('hour', now(), 'UTC') END;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.mcp_tool_calls_rate_window() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS mcp_tool_calls_rate_window ON public.mcp_tool_calls;
CREATE TRIGGER mcp_tool_calls_rate_window BEFORE INSERT ON public.mcp_tool_calls
  FOR EACH ROW EXECUTE FUNCTION public.mcp_tool_calls_rate_window();

CREATE UNIQUE INDEX IF NOT EXISTS mcp_tool_calls_rate_limited_once
  ON public.mcp_tool_calls (api_key_id, rate_window);
