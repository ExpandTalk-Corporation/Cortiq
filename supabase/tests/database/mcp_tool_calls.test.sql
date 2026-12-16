CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT plan(17);
SELECT ok(NOT has_table_privilege('ext_app_reader', 'public.mcp_tool_calls', 'select'), 'other-app default SELECT revoked');
SELECT ok(NOT has_table_privilege('authenticated', 'public.mcp_tool_calls', 'select'), 'authenticated cannot read table');
SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.mcp_tool_calls'::regclass), 'RLS on');
-- M1 (final-fixes.md): append-only for the API role. mcp_retention() (SECURITY DEFINER) does the deleting.
SELECT ok(NOT has_table_privilege('service_role', 'public.mcp_tool_calls', 'delete'), 'service_role has no DELETE on mcp_tool_calls');
SELECT ok(NOT has_table_privilege('service_role', 'public.mcp_tool_calls', 'update')
          AND NOT has_table_privilege('service_role', 'public.mcp_tool_calls', 'truncate'), 'service_role has no UPDATE/TRUNCATE on mcp_tool_calls');
SELECT ok(has_table_privilege('service_role', 'public.mcp_tool_calls', 'select')
          AND has_table_privilege('service_role', 'public.mcp_tool_calls', 'insert'), 'service_role keeps SELECT + INSERT on mcp_tool_calls');
-- Same effective-grant inventory as Task 4 (G2): PUBLIC must not appear in the ACL at all.
SELECT ok((SELECT relacl IS NOT NULL AND NOT EXISTS (SELECT 1 FROM aclexplode(relacl) a WHERE a.grantee = 0)
           FROM pg_class WHERE oid = 'public.mcp_tool_calls'::regclass), 'no PUBLIC table privilege');
SELECT ok((SELECT proacl IS NOT NULL AND NOT EXISTS (SELECT 1 FROM aclexplode(proacl) a WHERE a.grantee = 0)
           FROM pg_proc WHERE oid = 'public.get_mcp_recent_calls(uuid,integer)'::regprocedure), 'no PUBLIC execute on recent-calls RPC');
-- authenticated with no request.jwt.claim.sub set at all (postgres has no membership in the fixture's
-- ext_app_2/ext_app_1 roles to SET ROLE into them directly; plain "authenticated" with an unset claim
-- exercises the same auth.uid() IS NULL branch).
SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT * FROM public.get_mcp_recent_calls('00000000-0000-4000-b000-0000000000a1', 10) $$, '42501', NULL, 'no auth.uid → refused');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-a000-00000000000b', true);
SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT * FROM public.get_mcp_recent_calls('00000000-0000-4000-b000-0000000000a1', 10) $$, '42501', NULL, 'owner B cannot read site A1');
RESET ROLE;

-- Exact non-superuser grantee sets (same dynamic set_eq pattern as Task 4/5): catches any other role, named or via
-- membership, that still has effective access, not just the roles spot-checked above. pg_read_all_data (and its
-- members) can read every table project-wide by platform design, not something this migration grants — excluded
-- from both sides the same way superusers are, via role membership rather than a hardcoded name list.
SELECT set_eq(
  $$SELECT rolname::text FROM pg_roles
     WHERE has_table_privilege(oid, 'public.mcp_tool_calls', 'select') AND NOT rolsuper
       AND NOT pg_has_role(oid, 'pg_read_all_data', 'member')$$,
  $$SELECT pg_get_userbyid(relowner)::text FROM pg_class WHERE oid = 'public.mcp_tool_calls'::regclass
      AND NOT (SELECT rolsuper FROM pg_roles WHERE oid = pg_class.relowner)
      AND NOT pg_has_role(pg_class.relowner, 'pg_read_all_data', 'member')
    UNION
    SELECT 'service_role'::text$$,
  'exact non-superuser select-privilege roles: mcp_tool_calls'
);
SELECT set_eq(
  $$SELECT rolname::text FROM pg_roles
     WHERE has_function_privilege(oid, 'public.mcp_retention()', 'execute') AND NOT rolsuper$$,
  $$SELECT pg_get_userbyid(proowner)::text FROM pg_proc WHERE oid = 'public.mcp_retention()'::regprocedure
      AND NOT (SELECT rolsuper FROM pg_roles WHERE oid = pg_proc.proowner)
    UNION
    SELECT 'service_role'::text$$,
  'exact non-superuser execute roles: mcp_retention'
);
-- get_mcp_recent_calls is intentionally granted to authenticated (every dashboard owner calls it with their own
-- auth.uid() check doing the real gating). The fixture's ext_app_2 merely inherits authenticated (other-apps-grants.sql,
-- simulating "another app's role granted membership in authenticated") and would otherwise show up as an unaccounted
-- extra row; excluded the same way pg_read_all_data is excluded elsewhere, but only for non-owner, non-"authenticated"
-- members, so the owner (postgres, independently also a member of authenticated) and "authenticated" itself stay in.
SELECT set_eq(
  $$SELECT rolname::text FROM pg_roles
     WHERE has_function_privilege(oid, 'public.get_mcp_recent_calls(uuid,integer)', 'execute') AND NOT rolsuper
       AND NOT (pg_has_role(oid, 'authenticated', 'member') AND rolname <> 'authenticated'
                AND oid <> (SELECT proowner FROM pg_proc WHERE oid = 'public.get_mcp_recent_calls(uuid,integer)'::regprocedure))$$,
  $$SELECT pg_get_userbyid(proowner)::text FROM pg_proc WHERE oid = 'public.get_mcp_recent_calls(uuid,integer)'::regprocedure
      AND NOT (SELECT rolsuper FROM pg_roles WHERE oid = pg_proc.proowner)
    UNION
    SELECT 'authenticated'::text$$,
  'exact non-superuser execute roles: get_mcp_recent_calls'
);

-- Both functions are SECURITY DEFINER with a fixed (non-default) search_path.
SELECT ok((SELECT bool_and(prosecdef) AND bool_and(proconfig IS NOT NULL)
           FROM pg_proc
           WHERE oid IN ('public.get_mcp_recent_calls(uuid,integer)'::regprocedure,
                         'public.mcp_retention()'::regprocedure)),
          'both functions are SECURITY DEFINER with a search_path set');

-- Owner A sees their own row, including key_prefix, via the real fixture (site A1, key ctq_test_A1_READ...).
INSERT INTO public.mcp_tool_calls (api_key_id, site_id, tool, permission, outcome, duration_ms, rows_returned)
VALUES ('00000000-0000-4000-c000-000000000001', '00000000-0000-4000-b000-0000000000a1', 'cortiq_top_pages', 'analytics:read', 'ok', 5, 2);
SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-a000-00000000000a', true);
SET LOCAL ROLE authenticated;
SELECT results_eq(
  $$ SELECT tool, outcome, key_prefix FROM public.get_mcp_recent_calls('00000000-0000-4000-b000-0000000000a1', 10)
     WHERE tool = 'cortiq_top_pages' $$,
  $$ VALUES ('cortiq_top_pages'::text, 'ok'::text, 'ctq_test_A1_'::text) $$,
  'owner A sees own row with key_prefix'
);
RESET ROLE;

-- p_limit is clamped: 0 -> 1 row even though 2 rows exist; 1000 -> capped at 200 even though >200 rows exist.
INSERT INTO public.mcp_tool_calls (api_key_id, site_id, tool, outcome)
VALUES ('00000000-0000-4000-c000-000000000001', '00000000-0000-4000-b000-0000000000a1', 'cortiq_x2', 'ok');
INSERT INTO public.mcp_tool_calls (site_id, tool, outcome)
SELECT '00000000-0000-4000-b000-0000000000a1', 'cortiq_bulk', 'ok' FROM generate_series(1, 205);
SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-a000-00000000000a', true);
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*)::int FROM public.get_mcp_recent_calls('00000000-0000-4000-b000-0000000000a1', 0)), 1, 'p_limit 0 clamps to 1');
SELECT is((SELECT count(*)::int FROM public.get_mcp_recent_calls('00000000-0000-4000-b000-0000000000a1', 1000)), 200, 'p_limit 1000 clamps to 200');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
