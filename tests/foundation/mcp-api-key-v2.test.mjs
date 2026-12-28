// 20261224000001: validate_api_key v2 rejects expired/inactive keys without touching them, keeps the lock-down
// against PUBLIC, anon, authenticated and roles given privileges by OTHER apps' default privileges.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const MIGRATION = '../../supabase/migrations/20261224000001_api_key_v2.sql';
const h = (k) => `encode(sha256(convert_to('${k}','UTF8')),'hex')`;

async function setup() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE ext_app_reader;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO ext_app_reader;
    CREATE TABLE public.api_keys (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, site_id uuid NOT NULL, key_hash text UNIQUE,
      permissions text[] DEFAULT '{read}', rate_limit integer DEFAULT 1000, last_used_at timestamptz,
      expires_at timestamptz, is_active boolean DEFAULT true);
    CREATE TABLE public.api_key_usage (id bigserial PRIMARY KEY, api_key_id uuid, endpoint text, method text,
      status_code int, response_time_ms int, request_ip text, user_agent text);
    CREATE FUNCTION public.validate_api_key(p_key_hash text) RETURNS TABLE(api_key_id uuid, company_id uuid,
      site_id uuid, permissions text[], rate_limit integer) LANGUAGE sql SECURITY DEFINER AS $$ SELECT null::uuid, null::uuid, null::uuid, null::text[], 0 $$;
    CREATE FUNCTION public.log_api_usage(p_api_key_id uuid, p_endpoint text, p_method text, p_status_code integer,
      p_response_time_ms integer, p_request_ip text, p_user_agent text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
      AS $$ BEGIN INSERT INTO api_key_usage (api_key_id, endpoint, method, status_code, response_time_ms, request_ip, user_agent)
        VALUES (p_api_key_id, p_endpoint, p_method, p_status_code, p_response_time_ms, p_request_ip, p_user_agent); END $$;
    INSERT INTO public.api_keys (id, site_id, key_hash, expires_at, is_active) VALUES
      ('00000000-0000-4000-c000-000000000001', gen_random_uuid(), ${h('ok')}, NULL, true),
      ('00000000-0000-4000-c000-000000000002', gen_random_uuid(), ${h('expired')}, now() - interval '1 day', true),
      ('00000000-0000-4000-c000-000000000003', gen_random_uuid(), ${h('inactive')}, NULL, false),
      ('00000000-0000-4000-c000-000000000004', gen_random_uuid(), ${h('nullactive')}, NULL, NULL);
  `);
  await db.exec(read(MIGRATION));
  await db.exec(read(MIGRATION)); // idempotent: apply-fixtures.sh re-runs it
  return db;
}

test('only active, unexpired keys validate; others are not touched', async () => {
  const db = await setup();
  const count = async (k) => (await db.query(`SELECT count(*)::int AS n FROM public.validate_api_key(${h(k)})`)).rows[0].n;
  assert.equal(await count('ok'), 1);
  assert.equal(await count('expired'), 0);
  assert.equal(await count('inactive'), 0);
  assert.equal(await count('nullactive'), 0);
  const { rows } = await db.query(`SELECT id, last_used_at IS NOT NULL AS touched FROM public.api_keys ORDER BY id`);
  assert.deepEqual(rows.map((r) => r.touched), [true, false, false, false]);
  const cols = (await db.query(`SELECT * FROM public.validate_api_key(${h('ok')})`)).fields.map((f) => f.name);
  assert.deepEqual(cols, ['api_key_id', 'company_id', 'site_id', 'permissions', 'rate_limit', 'expires_at']);
});

test('grants: only service_role executes; foreign default privileges are revoked', async () => {
  const db = await setup();
  for (const fn of ['public.validate_api_key(text)', 'public.log_api_usage(uuid,text,text,integer,integer,text,text)']) {
    const { rows } = await db.query(`
      SELECT r, has_function_privilege(r, '${fn}', 'execute') AS ok
      FROM unnest(array['anon','authenticated','ext_app_reader','service_role']) r ORDER BY r`);
    assert.deepEqual(rows, [
      { r: 'anon', ok: false }, { r: 'authenticated', ok: false },
      { r: 'ext_app_reader', ok: false }, { r: 'service_role', ok: true },
    ], fn);
  }
});

test('permissions CHECK accepts known values and rejects sql:execute', async () => {
  const db = await setup();
  await db.exec(`UPDATE public.api_keys SET permissions = '{read,analytics:read,ga4:read}' WHERE is_active`);
  await assert.rejects(db.exec(`UPDATE public.api_keys SET permissions = '{sql:execute}' WHERE is_active`), /api_keys_permissions_known/);
  await assert.rejects(db.exec(`UPDATE public.api_keys SET permissions = '{admin}' WHERE is_active`), /api_keys_permissions_known/);
});

test('both functions are SECURITY DEFINER with a fixed search_path; log_api_usage still inserts', async () => {
  const db = await setup();
  const { rows } = await db.query(`
    SELECT oid::regprocedure::text AS f, prosecdef, proconfig
    FROM pg_proc
    WHERE oid IN ('public.validate_api_key(text)'::regprocedure,
                  'public.log_api_usage(uuid,text,text,integer,integer,text,text)'::regprocedure)`);
  const byName = Object.fromEntries(rows.map((r) => [r.f, r]));
  const validate = byName['validate_api_key(text)'];
  const logUsage = byName['log_api_usage(uuid,text,text,integer,integer,text,text)'];
  assert.equal(validate.prosecdef, true);
  assert.equal(logUsage.prosecdef, true);
  assert.deepEqual(validate.proconfig, ['search_path=""']);
  assert.deepEqual(logUsage.proconfig, ['search_path=public, pg_temp']);

  await db.exec(`SELECT public.log_api_usage(
    '00000000-0000-4000-c000-000000000001', '/t', 'GET', 200, 10, '127.0.0.1', 'ua')`);
  const { rows: usage } = await db.query(
    `SELECT count(*)::int AS n FROM public.api_key_usage WHERE api_key_id = '00000000-0000-4000-c000-000000000001'`);
  assert.equal(usage[0].n, 1);
});
