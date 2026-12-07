CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT plan(6);

-- Existing lock-down (20260923000003) holds.
SELECT ok(NOT has_function_privilege('anon', 'public.validate_api_key(text)', 'execute'), 'anon cannot validate keys');
SELECT ok(NOT has_function_privilege('authenticated', 'public.validate_api_key(text)', 'execute'), 'authenticated cannot validate keys');
SELECT ok(has_function_privilege('service_role', 'public.validate_api_key(text)', 'execute'), 'service_role validates keys');

-- Real prod gap (dump: GRANT ALL ON TABLE api_keys TO anon) — not a replay artifact. Fixed by Task 4.
SELECT todo_start('Task 4: revoke anon grants on api_keys');
SELECT ok(NOT has_table_privilege('anon', 'public.api_keys', 'select'), 'anon cannot read api_keys');
SELECT todo_end();

-- Known gaps (removed by Tasks 4 and 5).
SELECT todo_start('Task 4: expired keys still validate');
SELECT is((SELECT count(*)::int FROM public.validate_api_key(encode(sha256(convert_to('ctq_test_A1_EXPD_0000000000000003','UTF8')),'hex'))), 0, 'expired key returns no row');
SELECT todo_end();
SELECT todo_start('Task 5: consume_rate_limit does not exist yet');
SELECT has_function('public', 'consume_rate_limit', ARRAY['uuid','integer','integer'], 'consume_rate_limit exists');
SELECT todo_end();

SELECT * FROM finish();
ROLLBACK;
