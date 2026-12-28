// validate_api_key returns a key only while its creator still owns the key's site (spec 2026-12-16 §11.2): a site
// transfer or a key without a creator is a 401, and last_used_at is not touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';

const MIG = new URL('../../supabase/migrations/', import.meta.url);
const read = (suffix) => readFileSync(new URL(readdirSync(MIG).find((f) => f.endsWith(suffix)), MIG), 'utf8');
const h = (k) => `encode(sha256(convert_to('${k}','UTF8')),'hex')`;
const A = '00000000-0000-4000-a000-00000000000a', B = '00000000-0000-4000-a000-00000000000b';
const SITE = '00000000-0000-4000-b000-0000000000a1';

async function setup() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid);
    CREATE TABLE public.api_keys (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, site_id uuid NOT NULL, key_hash text UNIQUE,
      permissions text[] DEFAULT '{read}', rate_limit integer DEFAULT 1000, last_used_at timestamptz,
      expires_at timestamptz, is_active boolean DEFAULT true, created_by uuid);
    CREATE TABLE public.api_key_usage (id bigserial PRIMARY KEY, api_key_id uuid, endpoint text, method text,
      status_code int, response_time_ms int, request_ip text, user_agent text);
    CREATE FUNCTION public.validate_api_key(p_key_hash text) RETURNS TABLE(api_key_id uuid) LANGUAGE sql AS $$ SELECT null::uuid $$;
    CREATE FUNCTION public.log_api_usage(p_api_key_id uuid, p_endpoint text, p_method text, p_status_code integer,
      p_response_time_ms integer, p_request_ip text, p_user_agent text) RETURNS void LANGUAGE sql AS $$ SELECT $$;
    INSERT INTO public.sites VALUES ('${SITE}', '${A}');
    INSERT INTO public.api_keys (site_id, key_hash, created_by, expires_at) VALUES
      ('${SITE}', ${h('own')}, '${A}', NULL), ('${SITE}', ${h('nocreator')}, NULL, NULL),
      ('${SITE}', ${h('expired')}, '${A}', '2020-01-01');
  `);
  await db.exec(read('_api_key_v2.sql'));
  await db.exec(read('_api_key_site_owner.sql'));
  await db.exec(read('_api_key_site_owner.sql'));   // idempotent
  return db;
}
const validate = async (db, k) => (await db.query(`SELECT * FROM public.validate_api_key(${h(k)})`)).rows;
const lastUsed = async (db, k) => (await db.query(`SELECT last_used_at FROM public.api_keys WHERE key_hash = ${h(k)}`)).rows[0].last_used_at;

test('the creator who owns the site gets the key', async () => {
  const db = await setup();
  assert.equal((await validate(db, 'own')).length, 1);
  assert.ok(await lastUsed(db, 'own'));
});

test('after a site transfer the key is refused and not touched', async () => {
  const db = await setup();
  await db.query(`UPDATE public.sites SET user_id = $1 WHERE id = $2`, [B, SITE]);
  assert.deepEqual(await validate(db, 'own'), []);
  assert.equal(await lastUsed(db, 'own'), null);
});

test('a key without a creator and an expired key are refused', async () => {
  const db = await setup();
  assert.deepEqual(await validate(db, 'nocreator'), []);
  assert.deepEqual(await validate(db, 'expired'), []);
});

test('only the service role may execute it', async () => {
  const db = await setup();
  const can = async (role) => (await db.query(
    `SELECT has_function_privilege($1, 'public.validate_api_key(text)', 'EXECUTE') AS ok`, [role])).rows[0].ok;
  assert.equal(await can('service_role'), true);
  assert.equal(await can('authenticated'), false);
  assert.equal(await can('anon'), false);
});
