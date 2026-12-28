// 20261224000004: keys are created only through create_api_key (owner check, fixed permissions/rate limit, bounded
// expiry); authenticated loses direct INSERT and keeps UPDATE only on name and is_active.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const A = '00000000-0000-4000-a000-00000000000a', B = '00000000-0000-4000-a000-00000000000b';
const SA = '00000000-0000-4000-b000-0000000000a1', SB = '00000000-0000-4000-b000-0000000000b1';
const HASH = 'a'.repeat(64);
const FN = 'public.create_api_key(uuid,text,text,text,timestamptz)';

async function setup() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE ext_app_reader;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO ext_app_reader;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
      AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO authenticated; GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
    CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid);
    CREATE TABLE public.api_keys (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, site_id uuid NOT NULL REFERENCES public.sites(id),
      key_hash text NOT NULL UNIQUE, key_prefix text NOT NULL, name text NOT NULL,
      permissions text[] DEFAULT '{read}', rate_limit integer DEFAULT 1000, last_used_at timestamptz, created_by uuid,
      created_at timestamptz DEFAULT now(), expires_at timestamptz, is_active boolean DEFAULT true,
      CONSTRAINT api_keys_name_length CHECK (char_length(name) BETWEEN 3 AND 100));
    ALTER TABLE public.api_keys ENABLE ROW LEVEL SECURITY;
    CREATE POLICY api_keys_select_own_site ON public.api_keys FOR SELECT TO authenticated
      USING (site_id IN (SELECT sites.id FROM public.sites WHERE sites.user_id = auth.uid()));
    CREATE POLICY api_keys_update_own_site ON public.api_keys FOR UPDATE TO authenticated
      USING (site_id IN (SELECT sites.id FROM public.sites WHERE sites.user_id = auth.uid()))
      WITH CHECK (site_id IN (SELECT sites.id FROM public.sites WHERE sites.user_id = auth.uid()));
    CREATE POLICY api_keys_insert_own_site ON public.api_keys FOR INSERT TO authenticated
      WITH CHECK (site_id IN (SELECT sites.id FROM public.sites WHERE sites.user_id = auth.uid()) AND created_by = auth.uid());
    GRANT ALL ON TABLE public.api_keys TO authenticated, service_role;
    GRANT SELECT ON TABLE public.sites TO authenticated;
    INSERT INTO public.sites VALUES ('${SA}', '${A}'), ('${SB}', '${B}');`);
  const m = read('../../supabase/migrations/20261224000004_api_key_create_rpc.sql');
  await db.exec(m); await db.exec(m); // idempotent: apply-fixtures.sh re-runs it
  return db;
}
const asUser = async (db, uid, q) => {
  await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${uid ?? ''}', false);`);
  try { return await db.query(q); } finally { await db.exec('RESET ROLE'); }
};
const create = (site, { name = 'My key', hash = HASH, prefix = 'ck_live_abcd...', exp = 'NULL' } = {}) =>
  `SELECT * FROM public.create_api_key('${site}', '${name}', '${hash}', '${prefix}', ${exp})`;

test('owner creates a key: permissions {read}, rate_limit 1000, created_by = caller, no key_hash returned', async () => {
  const db = await setup();
  const r = await asUser(db, A, create(SA, { name: '  Trimmed  ', exp: "now() + interval '30 days'" }));
  assert.equal(r.rows.length, 1);
  assert.ok(!r.fields.some((f) => f.name === 'key_hash'));
  assert.deepEqual(r.fields.map((f) => f.name),
    ['id', 'name', 'key_prefix', 'site_id', 'permissions', 'rate_limit', 'is_active', 'expires_at', 'created_at']);
  const row = r.rows[0];
  assert.equal(row.name, 'Trimmed');
  assert.deepEqual(row.permissions, ['read']);
  assert.equal(row.rate_limit, 1000);
  assert.equal(row.is_active, true);
  const { rows } = await db.query(`SELECT created_by, company_id, key_hash FROM public.api_keys`);
  assert.deepEqual(rows, [{ created_by: A, company_id: null, key_hash: HASH }]);
});

test('refused: no auth.uid, another owner\'s site, bad input', async () => {
  const db = await setup();
  await assert.rejects(asUser(db, null, create(SA)), /not allowed/);
  await assert.rejects(asUser(db, A, create(SB)), /not allowed/);
  await assert.rejects(asUser(db, A, create(SA, { exp: "now() - interval '1 minute'" })), /expires_at/);
  await assert.rejects(asUser(db, A, create(SA, { exp: "now() + interval '367 days'" })), /expires_at/);
  await assert.rejects(asUser(db, A, create(SA, { hash: 'A'.repeat(64) })), /key_hash/);
  await assert.rejects(asUser(db, A, create(SA, { hash: 'a'.repeat(63) })), /key_hash/);
  await assert.rejects(asUser(db, A, create(SA, { name: '  ' })), /name/);
  await assert.rejects(asUser(db, A, create(SA, { prefix: 'x'.repeat(17) })), /key_prefix/);
  await assert.rejects(asUser(db, A, create(SA, { prefix: '' })), /key_prefix/);
  const ok = await asUser(db, A, create(SA, { exp: "now() + interval '366 days' - interval '1 minute'" }));
  assert.equal(ok.rows.length, 1);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM public.api_keys`)).rows[0].n, 1);
});

test('authenticated: no direct INSERT; UPDATE only name and is_active', async () => {
  const db = await setup();
  await asUser(db, A, create(SA));
  await assert.rejects(asUser(db, A, `INSERT INTO public.api_keys (site_id, key_hash, key_prefix, name, created_by)
    VALUES ('${SA}', '${'b'.repeat(64)}', 'p', 'direct', '${A}')`), /permission denied/);
  for (const set of [`permissions = '{analytics:read,ga4:read}'`, 'rate_limit = 100000', `site_id = '${SB}'`]) {
    await assert.rejects(asUser(db, A, `UPDATE public.api_keys SET ${set}`), /permission denied/, set);
  }
  await asUser(db, A, `UPDATE public.api_keys SET is_active = false, name = 'Renamed'`);
  const { rows } = await db.query(`SELECT is_active, name FROM public.api_keys`);
  assert.deepEqual(rows, [{ is_active: false, name: 'Renamed' }]);
});

test('grants: only authenticated executes; SECURITY DEFINER with empty search_path', async () => {
  const db = await setup();
  const { rows } = await db.query(`
    SELECT r, has_function_privilege(r, '${FN}', 'execute') AS ok
    FROM unnest(array['anon','authenticated','ext_app_reader','service_role']) r ORDER BY r`);
  assert.deepEqual(rows, [
    { r: 'anon', ok: false }, { r: 'authenticated', ok: true },
    { r: 'ext_app_reader', ok: false }, { r: 'service_role', ok: false },
  ]);
  const p = (await db.query(`SELECT prosecdef, proconfig FROM pg_proc WHERE oid = '${FN}'::regprocedure`)).rows[0];
  assert.equal(p.prosecdef, true);
  assert.deepEqual(p.proconfig, ['search_path=""']);
});
