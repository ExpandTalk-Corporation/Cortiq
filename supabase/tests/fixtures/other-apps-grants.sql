-- Simulates OTHER apps sharing this database (aliases only — never real names; see scripts/mcp-test/inventory-grants.sql).
-- Applied BEFORE the MCP migrations are re-run (by apply-fixtures.sh) so default privileges hit the new objects.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ext_app_1') THEN CREATE ROLE ext_app_1 NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ext_app_2') THEN CREATE ROLE ext_app_2 NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ext_app_reader') THEN CREATE ROLE ext_app_reader NOLOGIN; END IF;
END $$;
GRANT authenticated TO ext_app_2;                 -- a role that inherits authenticated
-- The local/CI connection role (postgres) is not a superuser here (only CREATEROLE), so it must be a member of
-- ext_app_1 before it can own a schema AUTHORIZATION ext_app_1.
GRANT ext_app_1 TO postgres;
CREATE SCHEMA IF NOT EXISTS ext_app_1_data AUTHORIZATION ext_app_1;
-- Another app's migration owner set broad default privileges in public (the dangerous shape).
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT ON TABLES TO ext_app_reader;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO ext_app_reader;
-- Another app's SECURITY DEFINER helper in public.
CREATE OR REPLACE FUNCTION public.ext_app_1_helper() RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path = ''
  AS $$ SELECT 1 $$;
