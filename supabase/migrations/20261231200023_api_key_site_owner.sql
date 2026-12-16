-- Measurement Intelligence PR 1b (spec 2026-12-16-measurement-intelligence-design.md §11.2): an API key works only
-- while the user who created it still owns the key's site. A site transfer (or a key without a creator) makes the
-- key invalid at once: zero rows = 401 in _shared/mcp/principal.ts and sentrisk-api. last_used_at is not touched
-- for a refused key. Same signature and return table as 20261224000001, so CREATE OR REPLACE keeps the grants;
-- they are set again anyway. Idempotent (scripts/mcp-test/apply-fixtures.sh re-runs it).

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.validate_api_key(p_key_hash text)
RETURNS TABLE(api_key_id uuid, company_id uuid, site_id uuid, permissions text[], rate_limit integer, expires_at timestamptz)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  WITH hit AS (
    UPDATE public.api_keys k
       SET last_used_at = now()
      FROM public.sites s
     WHERE k.key_hash = p_key_hash
       AND k.is_active IS TRUE
       AND (k.expires_at IS NULL OR k.expires_at > now())
       AND s.id = k.site_id
       AND s.user_id = k.created_by
    RETURNING k.id, k.company_id, k.site_id, k.permissions, k.rate_limit, k.expires_at
  )
  SELECT hit.id, hit.company_id, hit.site_id, hit.permissions, hit.rate_limit, hit.expires_at FROM hit;
$$;

REVOKE ALL ON FUNCTION public.validate_api_key(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_api_key(text) TO service_role;

NOTIFY pgrst, 'reload schema';
