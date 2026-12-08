CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
BEGIN;
SELECT plan(24);

-- Fixture: owner A ('...0a') owns sites A1/A2, owner B ('...0b') owns B1; key c...01 is A1's '{read}' key.

-- ── create_api_key as owner A on own site ────────────────────────────────────────────────────────────────
SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-a000-00000000000a', true);
SET LOCAL ROLE authenticated;
CREATE TEMP TABLE created ON COMMIT DROP AS
  SELECT * FROM public.create_api_key('00000000-0000-4000-b000-0000000000a1', '  Task13 key  ',
    encode(sha256(convert_to('ctq_test_T13_0000000000000000001','UTF8')),'hex'), 'ctq_test_T13', now() + interval '30 days');
RESET ROLE;
SELECT is((SELECT count(*)::int FROM created), 1, 'owner creates a key on own site');
SELECT results_eq(
  $$ SELECT name, permissions, rate_limit, is_active FROM created $$,
  $$ VALUES ('Task13 key'::text, ARRAY['read']::text[], 1000, true) $$,
  'returned row: trimmed name, permissions {read}, rate_limit 1000, active');
SELECT ok(NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'pg_temp.created'::regclass AND attname = 'key_hash'),
  'key_hash is not returned');
SELECT results_eq(
  $$ SELECT k.created_by, k.company_id, k.permissions, k.rate_limit FROM public.api_keys k JOIN created c ON c.id = k.id $$,
  $$ VALUES ('00000000-0000-4000-a000-00000000000a'::uuid, NULL::uuid, ARRAY['read']::text[], 1000) $$,
  'stored row: created_by = caller, company_id NULL, permissions {read}, rate_limit 1000');

-- ── refusals ─────────────────────────────────────────────────────────────────────────────────────────────
SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT public.create_api_key('00000000-0000-4000-b000-0000000000b1', 'Steal', repeat('a', 64), 'p', NULL) $$,
  '42501', NULL, 'other owner''s site → refused');
RESET ROLE;
SELECT set_config('request.jwt.claim.sub', '', true);
SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT public.create_api_key('00000000-0000-4000-b000-0000000000a1', 'No uid', repeat('a', 64), 'p', NULL) $$,
  '42501', NULL, 'no auth.uid → refused');
RESET ROLE;
SET LOCAL ROLE anon;
SELECT throws_ok($$ SELECT public.create_api_key('00000000-0000-4000-b000-0000000000a1', 'Anon', repeat('a', 64), 'p', NULL) $$,
  '42501', NULL, 'anon cannot execute');
RESET ROLE;

SELECT set_config('request.jwt.claim.sub', '00000000-0000-4000-a000-00000000000a', true);
SET LOCAL ROLE authenticated;
SELECT throws_ok($$ SELECT public.create_api_key('00000000-0000-4000-b000-0000000000a1', 'Past', repeat('a', 64), 'p', now() - interval '1 minute') $$,
  '22023', NULL, 'expires_at in the past → refused');
SELECT throws_ok($$ SELECT public.create_api_key('00000000-0000-4000-b000-0000000000a1', 'Far', repeat('a', 64), 'p', now() + interval '367 days') $$,
  '22023', NULL, 'expires_at > 366 days → refused');
SELECT throws_ok($$ SELECT public.create_api_key('00000000-0000-4000-b000-0000000000a1', 'Upper', repeat('A', 64), 'p', NULL) $$,
  '22023', NULL, 'non-lowercase-hex hash → refused');
SELECT throws_ok($$ SELECT public.create_api_key('00000000-0000-4000-b000-0000000000a1', 'Short', repeat('a', 63), 'p', NULL) $$,
  '22023', NULL, '63-char hash → refused');
SELECT throws_ok($$ SELECT public.create_api_key('00000000-0000-4000-b000-0000000000a1', '   ', repeat('a', 64), 'p', NULL) $$,
  '22023', NULL, 'blank name → refused');
SELECT throws_ok($$ SELECT public.create_api_key('00000000-0000-4000-b000-0000000000a1', 'Long prefix', repeat('a', 64), repeat('x', 17), NULL) $$,
  '22023', NULL, '17-char key_prefix → refused');

-- ── direct table writes as authenticated owner ───────────────────────────────────────────────────────────
SELECT throws_ok($$ INSERT INTO public.api_keys (site_id, key_hash, key_prefix, name, created_by)
                    VALUES ('00000000-0000-4000-b000-0000000000a1', repeat('b', 64), 'p', 'Direct', '00000000-0000-4000-a000-00000000000a') $$,
  '42501', NULL, 'direct INSERT → permission denied');
SELECT throws_ok($$ UPDATE public.api_keys SET permissions = ARRAY['analytics:read','ga4:read'] WHERE id = '00000000-0000-4000-c000-000000000001' $$,
  '42501', NULL, 'UPDATE permissions → permission denied');
SELECT throws_ok($$ UPDATE public.api_keys SET rate_limit = 100000 WHERE id = '00000000-0000-4000-c000-000000000001' $$,
  '42501', NULL, 'UPDATE rate_limit → permission denied');
SELECT throws_ok($$ UPDATE public.api_keys SET site_id = '00000000-0000-4000-b000-0000000000b1' WHERE id = '00000000-0000-4000-c000-000000000001' $$,
  '42501', NULL, 'UPDATE site_id → permission denied');
SELECT lives_ok($$ UPDATE public.api_keys SET is_active = false, name = 'A1 renamed' WHERE id = '00000000-0000-4000-c000-000000000001' $$,
  'UPDATE is_active + name as owner works');
RESET ROLE;
SELECT results_eq(
  $$ SELECT is_active, name FROM public.api_keys WHERE id = '00000000-0000-4000-c000-000000000001' $$,
  $$ VALUES (false, 'A1 renamed'::text) $$,
  'is_active and name were updated');

-- SELECT and DELETE are unchanged for authenticated (RLS-scoped).
SELECT ok(has_table_privilege('authenticated', 'public.api_keys', 'select')
          AND has_table_privilege('authenticated', 'public.api_keys', 'delete')
          AND NOT has_table_privilege('authenticated', 'public.api_keys', 'insert')
          AND NOT has_table_privilege('authenticated', 'public.api_keys', 'update'),
  'authenticated: SELECT + DELETE kept, table-level INSERT/UPDATE gone');
SELECT ok(NOT has_table_privilege('authenticated', 'public.api_keys', 'truncate')
          AND NOT has_table_privilege('authenticated', 'public.api_keys', 'references')
          AND NOT has_table_privilege('authenticated', 'public.api_keys', 'trigger'),
  'authenticated: no TRUNCATE, REFERENCES or TRIGGER on api_keys');

-- ── function properties and exact grantee set ────────────────────────────────────────────────────────────
SELECT ok((SELECT prosecdef AND proconfig = ARRAY['search_path=""']
           FROM pg_proc WHERE oid = 'public.create_api_key(uuid,text,text,text,timestamptz)'::regprocedure),
  'SECURITY DEFINER with search_path ''''');
SELECT ok((SELECT proacl IS NOT NULL AND NOT EXISTS (SELECT 1 FROM aclexplode(proacl) a WHERE a.grantee = 0)
           FROM pg_proc WHERE oid = 'public.create_api_key(uuid,text,text,text,timestamptz)'::regprocedure),
  'no PUBLIC execute');
-- Same exclusion as get_mcp_recent_calls (mcp_tool_calls.test.sql): fixture role ext_app_2 inherits authenticated.
SELECT set_eq(
  $$SELECT rolname::text FROM pg_roles
     WHERE has_function_privilege(oid, 'public.create_api_key(uuid,text,text,text,timestamptz)', 'execute') AND NOT rolsuper
       AND NOT (pg_has_role(oid, 'authenticated', 'member') AND rolname <> 'authenticated'
                AND oid <> (SELECT proowner FROM pg_proc WHERE oid = 'public.create_api_key(uuid,text,text,text,timestamptz)'::regprocedure))$$,
  $$SELECT pg_get_userbyid(proowner)::text FROM pg_proc WHERE oid = 'public.create_api_key(uuid,text,text,text,timestamptz)'::regprocedure
      AND NOT (SELECT rolsuper FROM pg_roles WHERE oid = pg_proc.proowner)
    UNION
    SELECT 'authenticated'::text$$,
  'exact non-superuser execute roles: create_api_key'
);

SELECT * FROM finish();
ROLLBACK;
