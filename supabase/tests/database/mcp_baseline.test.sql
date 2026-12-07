CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT plan(6);

-- Existing lock-down (20260923000003) holds.
SELECT ok(NOT has_function_privilege('anon', 'public.validate_api_key(text)', 'execute'), 'anon cannot validate keys');
SELECT ok(NOT has_function_privilege('authenticated', 'public.validate_api_key(text)', 'execute'), 'authenticated cannot validate keys');
SELECT ok(has_function_privilege('service_role', 'public.validate_api_key(text)', 'execute'), 'service_role validates keys');

-- Real prod gap (dump: GRANT ALL ON TABLE api_keys TO anon) — not a replay artifact. Fixed by Task 4
-- (20261224000001_api_key_v2.sql: REVOKE ALL ON TABLE public.api_keys FROM anon). Hard assertion now.
SELECT ok(NOT has_table_privilege('anon', 'public.api_keys', 'select'), 'anon cannot read api_keys');

-- Fixed by Task 4 (validate_api_key v2 filters is_active/expires_at before returning or touching a row).
SELECT is((SELECT count(*)::int FROM public.validate_api_key(encode(sha256(convert_to('ctq_test_A1_EXPD_0000000000000003','UTF8')),'hex'))), 0, 'expired key returns no row');

-- Known gap (removed by Task 5).
SELECT todo_start('Task 5: consume_rate_limit does not exist yet');
SELECT has_function('public', 'consume_rate_limit', ARRAY['uuid','integer','integer'], 'consume_rate_limit exists');
SELECT todo_end();

SELECT * FROM finish();
ROLLBACK;
