-- Read-only. Daniel runs: psql "$PROD_DB_URL" -f scripts/mcp-test/inventory-grants.sql > ~/mcp-inventory.txt
-- The output names other apps' roles and schemas: keep it OUT of the repo. Use it to update the aliased fixture
-- (supabase/tests/fixtures/other-apps-grants.sql) with the same SHAPES under ext_app_N names.
--
-- This file is also exercised locally against the MCP test stack (never against prod) to confirm it is valid
-- SQL before Daniel runs it for real.
\echo '== roles and memberships'
SELECT r.rolname, r.rolcanlogin, r.rolbypassrls, array_agg(m.rolname ORDER BY m.rolname) FILTER (WHERE m.rolname IS NOT NULL) AS member_of
FROM pg_roles r LEFT JOIN pg_auth_members am ON am.member = r.oid LEFT JOIN pg_roles m ON m.oid = am.roleid
WHERE r.rolname NOT LIKE 'pg\_%' GROUP BY 1,2,3 ORDER BY 1;
\echo '== default privileges'
SELECT pg_get_userbyid(d.defaclrole) AS owner, n.nspname, d.defaclobjtype, d.defaclacl
FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace ORDER BY 1,2,3;
\echo '== public-schema functions executable by PUBLIC (proacl NULL or grantee 0)'
SELECT p.oid::regprocedure, p.prosecdef
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND (p.proacl IS NULL OR EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0))
ORDER BY 1::text;
\echo '== SECURITY DEFINER functions in public'
SELECT p.oid::regprocedure, pg_get_userbyid(p.proowner), p.proconfig FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prosecdef ORDER BY 1::text;
\echo '== non-Supabase grantees on public tables'
SELECT c.relname, pg_get_userbyid(a.grantee) AS grantee, a.privilege_type
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace, aclexplode(c.relacl) a
WHERE n.nspname = 'public' AND c.relkind IN ('r','v','m','p')
  AND pg_get_userbyid(a.grantee) NOT IN ('postgres','service_role','supabase_admin','anon','authenticated')
ORDER BY 1,2,3;
