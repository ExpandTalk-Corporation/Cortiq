-- MCP plan 1b (docs/superpowers/plans/2026-12-08-mcp-plan1b-tenant-isolation.md): the database itself limits an MCP
-- read to the one site its key is bound to. mcp-server and public-api sign a 60-second token per request, as the key's
-- owner, with the claim `cortiq_site`; the policies in the next migration compare rows with that claim.
-- A normal dashboard session has no such claim, so nothing changes for it. Idempotent (the local MCP stack re-runs it).

SET LOCAL lock_timeout = '5s';

-- null = no claim (a normal session). A claim that is present but empty becomes the nil uuid, which matches no
-- site; a malformed one raises. Both fail closed.
CREATE OR REPLACE FUNCTION public.mcp_claim_site() RETURNS uuid
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN auth.jwt() ? 'cortiq_site'
    THEN coalesce(nullif(auth.jwt() ->> 'cortiq_site', '')::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
  END
$$;
GRANT EXECUTE ON FUNCTION public.mcp_claim_site() TO anon, authenticated, service_role;

-- Who the token acts as; null = do not sign one. Asked on every call, so a revoked key, a transferred site or a banned
-- user stops working at once. Same ownership rule as validate_api_key (20261231200023).
CREATE OR REPLACE FUNCTION public.mcp_mint_subject(p_key_id uuid, p_site_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT k.created_by
    FROM public.api_keys k
    JOIN public.sites s ON s.id = k.site_id AND s.user_id = k.created_by
    JOIN auth.users u ON u.id = k.created_by
   WHERE k.id = p_key_id AND k.site_id = p_site_id AND k.is_active IS TRUE
     AND (k.expires_at IS NULL OR k.expires_at > now())
     AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until <= now())
$$;
REVOKE ALL ON FUNCTION public.mcp_mint_subject(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_mint_subject(uuid, uuid) TO service_role;

-- The one function MCP tools call (_shared/mcp/rpcs.ts). It is SECURITY DEFINER, so row policies do not run inside it
-- and it checks the claim itself. Otherwise unchanged from 20261231200029.
CREATE OR REPLACE FUNCTION public.get_funnel_report(p_site_id uuid, p_funnel_id uuid, p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF public.mcp_claim_site() <> p_site_id THEN  -- null (no claim) passes on to the owner check
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN public.funnel_report_core(p_site_id, p_funnel_id, p_from, p_to);
END $$;
REVOKE ALL ON FUNCTION public.get_funnel_report(uuid, uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_funnel_report(uuid, uuid, date, date) TO authenticated, service_role;

-- A refused token gets its own audit outcome.
ALTER TABLE public.mcp_tool_calls DROP CONSTRAINT IF EXISTS mcp_tool_calls_outcome_check;
ALTER TABLE public.mcp_tool_calls ADD CONSTRAINT mcp_tool_calls_outcome_check CHECK (outcome IN (
  'ok', 'denied_permission', 'denied_site', 'denied_mint', 'rate_limited', 'rate_limit_unavailable', 'invalid_input', 'error'));

NOTIFY pgrst, 'reload schema';
