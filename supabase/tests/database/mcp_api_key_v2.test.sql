CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT plan(8);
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
SELECT * FROM finish();
ROLLBACK;
