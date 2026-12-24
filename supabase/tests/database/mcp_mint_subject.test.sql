-- Plan 1b: who a per-request MCP token may act as, and how the claim is read.
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT plan(16);

SELECT set_config('request.jwt.claims', '', true);
SELECT is(public.mcp_claim_site(), NULL, 'no claims → null');
SELECT set_config('request.jwt.claims', '{"role":"authenticated"}', true);
SELECT is(public.mcp_claim_site(), NULL, 'a normal session → null');
SELECT set_config('request.jwt.claims', '{"cortiq_site":"00000000-0000-4000-b000-0000000000a1"}', true);
SELECT is(public.mcp_claim_site(), '00000000-0000-4000-b000-0000000000a1'::uuid, 'the claim is returned');
SELECT set_config('request.jwt.claims', '{"cortiq_site":null}', true);
SELECT is(public.mcp_claim_site(), '00000000-0000-0000-0000-000000000000'::uuid, 'a null claim matches nothing');
SELECT set_config('request.jwt.claims', '{"cortiq_site":""}', true);
SELECT is(public.mcp_claim_site(), '00000000-0000-0000-0000-000000000000'::uuid, 'an empty claim matches nothing');
SELECT set_config('request.jwt.claims', '{"cortiq_site":"x"}', true);
SELECT throws_ok('SELECT public.mcp_claim_site()', '22P02', NULL, 'a malformed claim raises');
SELECT set_config('request.jwt.claims', '', true);

CREATE FUNCTION pg_temp.subject(k text, s text) RETURNS uuid LANGUAGE sql AS $$
  SELECT public.mcp_mint_subject(('00000000-0000-4000-c000-00000000000' || k)::uuid, ('00000000-0000-4000-b000-0000000000' || s)::uuid) $$;
SELECT is(pg_temp.subject('1', 'a1'), '00000000-0000-4000-a000-00000000000a'::uuid, 'an active key on its own site → the owner');
SELECT is(pg_temp.subject('1', 'a2'), NULL, 'another site of the same owner → refused');
SELECT is(pg_temp.subject('3', 'a1'), NULL, 'an expired key → refused');
SELECT is(pg_temp.subject('4', 'a1'), NULL, 'an inactive key → refused');
SELECT is(pg_temp.subject('9', 'b1'), NULL, 'a key created by a former owner of the site → refused');
UPDATE auth.users SET banned_until = now() + interval '1 day' WHERE id = '00000000-0000-4000-a000-00000000000a';
SELECT is(pg_temp.subject('1', 'a1'), NULL, 'a banned user → refused');
UPDATE auth.users SET banned_until = NULL, deleted_at = now() WHERE id = '00000000-0000-4000-a000-00000000000a';
SELECT is(pg_temp.subject('1', 'a1'), NULL, 'a deleted user → refused');

SELECT ok(has_function_privilege('service_role', 'public.mcp_mint_subject(uuid, uuid)', 'EXECUTE'), 'service_role may ask');
SELECT ok(NOT has_function_privilege('authenticated', 'public.mcp_mint_subject(uuid, uuid)', 'EXECUTE'), 'authenticated may not');
SELECT ok(NOT has_function_privilege('anon', 'public.mcp_mint_subject(uuid, uuid)', 'EXECUTE'), 'anon may not');

SELECT * FROM finish();
ROLLBACK;
