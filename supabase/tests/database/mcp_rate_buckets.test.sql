CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT plan(6);
SELECT ok(NOT has_table_privilege('ext_app_reader', 'public.mcp_rate_buckets', 'select'), 'other-app default SELECT revoked');
SELECT ok(NOT has_table_privilege('ext_app_2', 'public.mcp_rate_buckets', 'select'), 'authenticated member has no SELECT');
SELECT ok(NOT has_function_privilege('authenticated', 'public.consume_rate_limit(uuid,integer,integer)', 'execute'), 'authenticated cannot consume');
SELECT is(public.consume_rate_limit('00000000-0000-4000-c000-000000000005', 3, 3), true, 'charge to the limit');
-- Same effective-grant inventory as Task 4 (G2): PUBLIC must not appear in the ACL at all, not just the roles above.
SELECT ok((SELECT relacl IS NOT NULL AND NOT EXISTS (SELECT 1 FROM aclexplode(relacl) a WHERE a.grantee = 0)
           FROM pg_class WHERE oid = 'public.mcp_rate_buckets'::regclass), 'no PUBLIC table privilege');
SELECT ok((SELECT proacl IS NOT NULL AND NOT EXISTS (SELECT 1 FROM aclexplode(proacl) a WHERE a.grantee = 0)
           FROM pg_proc WHERE oid = 'public.consume_rate_limit(uuid,integer,integer)'::regprocedure), 'no PUBLIC execute');
SELECT * FROM finish();
ROLLBACK;
