-- Plan 1b, BLOCKS-LAUNCH tests 2 and 3: with the cortiq_site claim a token reads one site and writes nothing; without
-- it, the owner's dashboard access is what it was. Data: supabase/tests/fixtures/mcp-synthetic.sql (A owns A1 and A2).
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT no_plan();

CREATE FUNCTION pg_temp.claims(p_site text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', (jsonb_build_object('role', 'authenticated', 'sub', '00000000-0000-4000-a000-00000000000a')
    || CASE WHEN p_site IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('cortiq_site', p_site) END)::text, true),
         set_config('request.jwt.claim.sub', '00000000-0000-4000-a000-00000000000a', true);
$$;
CREATE TEMP TABLE t (name text, site text, a1 int, a2 int) ON COMMIT DROP;
GRANT ALL ON t TO authenticated;

INSERT INTO t (name, site)
SELECT c.relname, CASE c.relname WHEN 'sites' THEN 'id'
    WHEN 'user_interactions' THEN '(SELECT pv.site_id FROM public.page_views pv WHERE pv.id = page_view_id)' ELSE 'site_id' END
  FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
 WHERE p.polname = 'mcp_claim_select' AND NOT p.polpermissive;
SELECT is((SELECT count(*)::int FROM t), 15, 'every table MCP and public-api read has the claim policy');

DO $$
DECLARE r record; a1 int; a2 int;
BEGIN
  FOR r IN SELECT name, site FROM t LOOP
    EXECUTE format('SELECT count(*) FILTER (WHERE %1$s = %2$L), count(*) FILTER (WHERE %1$s = %3$L) FROM public.%4$I', r.site,
      '00000000-0000-4000-b000-0000000000a1', '00000000-0000-4000-b000-0000000000a2', r.name) INTO a1, a2;
    EXECUTE 'UPDATE pg_temp.t SET a1 = $1, a2 = $2 WHERE name = $3' USING a1, a2, r.name;
  END LOOP;
END $$;
SELECT is((SELECT string_agg(name, ',') FROM t WHERE a1 = 0 OR a2 = 0), NULL, 'the fixture has A1 and A2 rows in every table');

CREATE FUNCTION pg_temp.seen(p_table text, p_site text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE total int; a1 int;
BEGIN
  EXECUTE format('SELECT count(*), count(*) FILTER (WHERE %s = %L) FROM public.%I', p_site, '00000000-0000-4000-b000-0000000000a1', p_table) INTO total, a1;
  RETURN total || '/' || a1;
END $$;

SET LOCAL ROLE authenticated;
SELECT pg_temp.claims('00000000-0000-4000-b000-0000000000a1');
SELECT is(pg_temp.seen(name, site), a1 || '/' || a1, name || ': the A1 claim sees all of A1 and nothing else') FROM t ORDER BY name;
SELECT pg_temp.claims('00000000-0000-4000-b000-0000000000b1');
SELECT is(pg_temp.seen(name, site), '0/0', name || ': a claim for another owner''s site sees nothing') FROM t ORDER BY name;
SELECT pg_temp.claims('');
SELECT is(pg_temp.seen(name, site), '0/0', name || ': an empty claim sees nothing') FROM t ORDER BY name;
SELECT pg_temp.claims(NULL);
SELECT is(pg_temp.seen(name, site), (a1 + a2) || '/' || a1, name || ': without a claim the owner sees A1 and A2, as before') FROM t ORDER BY name;
SELECT pg_temp.claims('not-a-uuid');
SELECT throws_ok('SELECT count(*) FROM public.page_views', '22P02', NULL, 'a malformed claim raises');

-- Writes.
SELECT pg_temp.claims('00000000-0000-4000-b000-0000000000a1');
SELECT throws_ok($$ INSERT INTO public.sites (domain, site_name, tracking_id, user_id) VALUES ('x.example.test', 'x', 'trk-x', '00000000-0000-4000-a000-00000000000a') $$,
  '42501', NULL, 'the claim cannot create a site');
SELECT throws_ok($$ INSERT INTO public.page_views (site_id, url) VALUES ('00000000-0000-4000-b000-0000000000a1', 'https://a1.example.test/') $$,
  '42501', NULL, 'the claim cannot insert a page view');
SELECT is_empty($$ UPDATE public.sites SET site_name = 'changed' RETURNING id $$, 'the claim cannot update a site');
SELECT is_empty($$ UPDATE public.behavioral_incidents SET severity = 'low' RETURNING id $$, 'the claim cannot update an incident');
SELECT is_empty($$ UPDATE public.funnels SET funnel_name = 'changed' RETURNING id $$, 'the claim cannot update a funnel');
SELECT is_empty($$ DELETE FROM public.funnels RETURNING id $$, 'the claim cannot delete a funnel');
SELECT is_empty($$ DELETE FROM public.sites RETURNING id $$, 'the claim cannot delete a site');
SELECT pg_temp.claims(NULL);
SELECT isnt_empty($$ UPDATE public.sites SET site_name = 'Site A1' WHERE id = '00000000-0000-4000-b000-0000000000a1' RETURNING id $$, 'the owner still updates a site');
SELECT isnt_empty($$ UPDATE public.behavioral_incidents SET severity = 'low' RETURNING id $$, 'the owner still updates an incident');

-- Functions MCP reaches (_shared/mcp/rpcs.ts).
SELECT pg_temp.claims('00000000-0000-4000-b000-0000000000a2');
SELECT throws_ok($$ SELECT public.get_funnel_report('00000000-0000-4000-b000-0000000000a1', '00000000-0000-4000-9000-000000000001', current_date - 7, current_date) $$,
  '42501', NULL, 'a claim for A2 cannot read A1''s funnel, although both sites have the same owner');
SELECT pg_temp.claims('00000000-0000-4000-b000-0000000000a1');
SELECT lives_ok($$ SELECT public.get_funnel_report('00000000-0000-4000-b000-0000000000a1', '00000000-0000-4000-9000-000000000001', current_date - 7, current_date) $$,
  'the A1 claim reads A1''s funnel');
RESET ROLE;
-- Keep the name list equal to MCP_RPCS (tests/foundation/mcp-no-service-role-reads.test.mjs compares them).
SELECT ok(NOT p.prosecdef OR p.prosrc LIKE '%mcp_claim_site()%', p.proname || ' is SECURITY INVOKER or checks the claim itself')
  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY (ARRAY['get_funnel_report']);

SELECT * FROM finish();
ROLLBACK;
