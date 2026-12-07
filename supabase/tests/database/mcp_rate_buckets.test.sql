CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT plan(8);
-- De-flake (review finding 5): clear this key's bucket (any window) first, so a row left behind by an
-- earlier run in the same hour (or a fixture re-seed) can never change the "charge to the limit" result.
DELETE FROM public.mcp_rate_buckets WHERE api_key_id = '00000000-0000-4000-c000-000000000005';
SELECT ok(NOT has_table_privilege('ext_app_reader', 'public.mcp_rate_buckets', 'select'), 'other-app default SELECT revoked');
SELECT ok(NOT has_table_privilege('ext_app_2', 'public.mcp_rate_buckets', 'select'), 'authenticated member has no SELECT');
SELECT ok(NOT has_function_privilege('authenticated', 'public.consume_rate_limit(uuid,integer,integer)', 'execute'), 'authenticated cannot consume');
SELECT is(public.consume_rate_limit('00000000-0000-4000-c000-000000000005', 3, 3), true, 'charge to the limit');
-- Same effective-grant inventory as Task 4 (G2): PUBLIC must not appear in the ACL at all, not just the roles above.
SELECT ok((SELECT relacl IS NOT NULL AND NOT EXISTS (SELECT 1 FROM aclexplode(relacl) a WHERE a.grantee = 0)
           FROM pg_class WHERE oid = 'public.mcp_rate_buckets'::regclass), 'no PUBLIC table privilege');
SELECT ok((SELECT proacl IS NOT NULL AND NOT EXISTS (SELECT 1 FROM aclexplode(proacl) a WHERE a.grantee = 0)
           FROM pg_proc WHERE oid = 'public.consume_rate_limit(uuid,integer,integer)'::regprocedure), 'no PUBLIC execute');
-- Exact non-superuser role set equals {owner, service_role} (review finding 1; same dynamic set_eq pattern
-- as mcp_api_key_v2.test.sql, Task 4 review ruling 8) — catches any other role, named or via membership,
-- that still has effective access, not just the roles spot-checked above.
SELECT set_eq(
  $$SELECT rolname::text FROM pg_roles
     WHERE has_function_privilege(oid, 'public.consume_rate_limit(uuid,integer,integer)', 'execute') AND NOT rolsuper$$,
  $$SELECT pg_get_userbyid(proowner)::text FROM pg_proc WHERE oid = 'public.consume_rate_limit(uuid,integer,integer)'::regprocedure
      AND NOT (SELECT rolsuper FROM pg_roles WHERE oid = pg_proc.proowner)
    UNION
    SELECT 'service_role'::text$$,
  'exact non-superuser execute roles: consume_rate_limit'
);
-- pg_read_all_data (and its members supabase_etl_admin/supabase_read_only_user, platform infra on every
-- local stack — on this stack the table owner is also a member) can read every table project-wide by
-- design, not something this migration grants — excluded from both sides the same way superusers are, via
-- role membership rather than a hardcoded name list, so the two sides stay symmetric whichever role owns
-- the table.
SELECT set_eq(
  $$SELECT rolname::text FROM pg_roles
     WHERE has_table_privilege(oid, 'public.mcp_rate_buckets', 'select') AND NOT rolsuper
       AND NOT pg_has_role(oid, 'pg_read_all_data', 'member')$$,
  $$SELECT pg_get_userbyid(relowner)::text FROM pg_class WHERE oid = 'public.mcp_rate_buckets'::regclass
      AND NOT (SELECT rolsuper FROM pg_roles WHERE oid = pg_class.relowner)
      AND NOT pg_has_role(pg_class.relowner, 'pg_read_all_data', 'member')
    UNION
    SELECT 'service_role'::text$$,
  'exact non-superuser select-privilege roles: mcp_rate_buckets'
);
SELECT * FROM finish();
ROLLBACK;
