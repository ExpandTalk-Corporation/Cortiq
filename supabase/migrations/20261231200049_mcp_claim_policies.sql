-- MCP plan 1b, part 2. RESTRICTIVE policies are ANDed with the existing owner policies, so a token with the claim
-- `cortiq_site` sees that site's rows and can write nothing. Without the claim every expression is true and the
-- existing policies decide alone. `(SELECT …)` makes Postgres read the claim once per query, not once per row.
-- A new table read by an MCP tool or public-api must be added in a new migration
-- (tests/foundation/mcp-no-service-role-reads.test.mjs fails otherwise). Idempotent.

SET LOCAL lock_timeout = '5s';

-- web_vitals was readable only through an organization, so the owner of a site without one saw no rows (every other
-- table here has an owner policy). The service role hid that from MCP until now.
DROP POLICY IF EXISTS web_vitals_select_own ON public.web_vitals;
CREATE POLICY web_vitals_select_own ON public.web_vitals FOR SELECT TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = (SELECT auth.uid())));

DO $$
DECLARE
  t text;
  row_site text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'sites', 'tracking_sessions', 'page_views', 'ai_agent_sessions', 'ai_agent_journey_steps', 'ai_bot_traffic',
    'ai_search_traffic', 'behavioral_incidents', 'heatmap_data', 'link_click_counts', 'web_vitals', 'form_sessions',
    'funnels', 'user_interactions', 'conversion_events'
  ] LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = format('public.%I', t)::regclass) THEN
      RAISE EXCEPTION 'row level security is off on public.%', t;
    END IF;
    row_site := CASE t
      WHEN 'sites' THEN 'id = (SELECT public.mcp_claim_site())'
      WHEN 'user_interactions' THEN 'EXISTS (SELECT 1 FROM public.page_views pv WHERE pv.id = user_interactions.page_view_id AND pv.site_id = (SELECT public.mcp_claim_site()))'
      ELSE 'site_id = (SELECT public.mcp_claim_site())' END;

    EXECUTE format('DROP POLICY IF EXISTS mcp_claim_select ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS mcp_claim_no_insert ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS mcp_claim_no_update ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS mcp_claim_no_delete ON public.%I', t);
    EXECUTE format('CREATE POLICY mcp_claim_select ON public.%I AS RESTRICTIVE FOR SELECT TO public
      USING ((SELECT public.mcp_claim_site()) IS NULL OR %s)', t, row_site);
    EXECUTE format('CREATE POLICY mcp_claim_no_insert ON public.%I AS RESTRICTIVE FOR INSERT TO public
      WITH CHECK ((SELECT public.mcp_claim_site()) IS NULL)', t);
    EXECUTE format('CREATE POLICY mcp_claim_no_update ON public.%I AS RESTRICTIVE FOR UPDATE TO public
      USING ((SELECT public.mcp_claim_site()) IS NULL) WITH CHECK ((SELECT public.mcp_claim_site()) IS NULL)', t);
    EXECUTE format('CREATE POLICY mcp_claim_no_delete ON public.%I AS RESTRICTIVE FOR DELETE TO public
      USING ((SELECT public.mcp_claim_site()) IS NULL)', t);
  END LOOP;
END $$;
