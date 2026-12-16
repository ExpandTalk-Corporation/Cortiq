CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT plan(13);
SELECT is((SELECT count(*)::int FROM public.validate_api_key(encode(sha256(convert_to('ctq_test_A1_EXPD_0000000000000003','UTF8')),'hex'))), 0, 'expired');
SELECT is((SELECT count(*)::int FROM public.validate_api_key(encode(sha256(convert_to('ctq_test_A1_INAC_0000000000000004','UTF8')),'hex'))), 0, 'inactive');
SELECT is((SELECT count(*)::int FROM public.validate_api_key(encode(sha256(convert_to('ctq_test_A1_READ_0000000000000001','UTF8')),'hex'))), 1, 'valid');
SELECT ok((SELECT last_used_at IS NULL FROM public.api_keys WHERE id = '00000000-0000-4000-c000-000000000003'), 'expired key not touched');
SELECT ok((SELECT proacl IS NOT NULL AND NOT EXISTS (SELECT 1 FROM aclexplode(proacl) a WHERE a.grantee = 0)
           FROM pg_proc WHERE oid = 'public.validate_api_key(text)'::regprocedure), 'no PUBLIC execute');
SELECT ok(NOT has_function_privilege('ext_app_reader', 'public.validate_api_key(text)', 'execute'), 'other-app role revoked');
SELECT ok(NOT has_function_privilege('ext_app_2', 'public.validate_api_key(text)', 'execute'), 'member of authenticated revoked');
-- Real prod gap (Task 2 inventory: GRANT ALL ON TABLE api_keys TO anon) — closed by this migration's
-- table-level REVOKE; mirrors the now-hard assertion in mcp_baseline.test.sql.
SELECT ok(NOT has_table_privilege('anon', 'public.api_keys', 'select'), 'anon cannot read api_keys');
-- Same class of gap on api_key_usage + its id sequence (Task 2 inventory: GRANT ALL TO anon on both).
SELECT ok(NOT has_table_privilege('anon', 'public.api_key_usage', 'select'), 'anon cannot read api_key_usage');
SELECT ok(NOT has_sequence_privilege('anon', 'public.api_key_usage_id_seq', 'usage'), 'anon cannot use api_key_usage_id_seq');
-- Exact non-superuser EXECUTE role set equals {owner, service_role} — catches any other role (named or via
-- membership) that still has effective EXECUTE, not just the four roles spot-checked above.
SELECT set_eq(
  $$SELECT rolname::text FROM pg_roles
     WHERE has_function_privilege(oid, 'public.validate_api_key(text)', 'execute') AND NOT rolsuper$$,
  $$SELECT pg_get_userbyid(proowner)::text FROM pg_proc WHERE oid = 'public.validate_api_key(text)'::regprocedure
      AND NOT (SELECT rolsuper FROM pg_roles WHERE oid = pg_proc.proowner)
    UNION
    SELECT 'service_role'::text$$,
  'exact non-superuser execute roles: validate_api_key'
);
SELECT set_eq(
  $$SELECT rolname::text FROM pg_roles
     WHERE has_function_privilege(oid, 'public.log_api_usage(uuid,text,text,integer,integer,text,text)', 'execute')
       AND NOT rolsuper$$,
  $$SELECT pg_get_userbyid(proowner)::text FROM pg_proc
      WHERE oid = 'public.log_api_usage(uuid,text,text,integer,integer,text,text)'::regprocedure
        AND NOT (SELECT rolsuper FROM pg_roles WHERE oid = pg_proc.proowner)
    UNION
    SELECT 'service_role'::text$$,
  'exact non-superuser execute roles: log_api_usage'
);
SELECT is((SELECT count(*)::int FROM public.validate_api_key(encode(sha256(convert_to('ctq_test_XFER_0000000000000009', 'UTF8')), 'hex'))),
          0, 'a key whose site changed owner is refused');
SELECT * FROM finish();
ROLLBACK;
