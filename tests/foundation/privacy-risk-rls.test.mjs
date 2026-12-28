// tests/foundation/privacy-risk-rls.test.mjs
// Spec 2026-12-12 §7: RLS isolation for the owner-only sensitivity data and the test-programme gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', ADMIN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const files = ['20261012000001_tracking_check.sql', '20261013000001_tracking_check_liveness.sql', '20261106000001_tracking_check_account_deletion.sql',
  '20261118000001_tracking_check_schedules.sql', '20261219000001_tracking_check_share_expiry.sql', '20261231200015_context_risk_sensitivity.sql'];

async function setup() {
  const db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role; -- as on Supabase: auth.uid() callable by API roles
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE auth.users (id uuid PRIMARY KEY); INSERT INTO auth.users VALUES ('${A}'), ('${B}'), ('${ADMIN}');
    CREATE TYPE public.app_role AS ENUM ('admin', 'user');
    CREATE TABLE public.user_roles (user_id uuid, role public.app_role);
    INSERT INTO public.user_roles VALUES ('${ADMIN}', 'admin');
    CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
      AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role) $$;
    CREATE TABLE public.sites (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, domain text NOT NULL);
    ALTER TABLE public.sites ENABLE ROW LEVEL SECURITY;
    CREATE POLICY sites_owner ON public.sites FOR ALL TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
    GRANT SELECT, UPDATE ON public.sites TO authenticated;`);
  for (const f of files) await db.exec(readFileSync(new URL(`../../supabase/migrations/${f}`, import.meta.url), 'utf8'));
  const site = async (user, domain) => (await db.query(`INSERT INTO sites (user_id, domain) VALUES ($1, $2) RETURNING id`, [user, domain])).rows[0].id;
  const run = async (user, url) => (await db.query(`INSERT INTO tracking_check_runs (user_id, mode, target_url) VALUES ($1, 'policy', $2) RETURNING id`, [user, url])).rows[0].id;
  const siteA = await site(A, 'a.example'), siteB = await site(B, 'b.example'), siteA2 = await site(A, 'a2.example');
  const runA = await run(A, 'https://a.example/'), runB = await run(B, 'https://b.example/'), runA2 = await run(A, 'https://a2.example/');
  await db.query(`INSERT INTO privacy_risk_test_sites (site_id) VALUES ($1), ($2)`, [siteA, siteB]); // siteA2 not flagged
  for (const [s, r] of [[siteA, runA], [siteB, runB], [siteA2, runA2]]) {
    await db.query(`INSERT INTO site_sensitive_paths (site_id, path_pattern, category, status, source, matched_term) VALUES ($1, '/ivf', 'health', 'suggested', 'term', 'ivf')`, [s]);
    await db.query(`INSERT INTO tracking_check_owner_risk (run_id, site_id, version, data) VALUES ($1, $2, 'v', '{}')`, [r, s]);
  }
  return { db, siteA, siteB, siteA2, runA, runB, runA2 };
}
async function as(db, role, user, fn) {
  await db.exec(`SET ROLE ${role}; SELECT set_config('request.jwt.claim.sub', '${user ?? ''}', false);`);
  try { return await fn(); } finally { await db.exec('RESET ROLE'); }
}
const count = async (db, sql, params) => (await db.query(sql, params)).rows[0].n;

test('owner sees own flagged rows, nothing of B, nothing of an unflagged own site; anon nothing', async () => {
  const { db, siteA, siteB, siteA2, runA, runB, runA2 } = await setup();
  try {
    await as(db, 'authenticated', A, async () => {
      assert.equal(await count(db, `SELECT count(*)::int n FROM site_sensitive_paths WHERE site_id = $1`, [siteA]), 1, 'own flagged');
      assert.equal(await count(db, `SELECT count(*)::int n FROM site_sensitive_paths WHERE site_id = $1`, [siteB]), 0, "B's");
      assert.equal(await count(db, `SELECT count(*)::int n FROM site_sensitive_paths WHERE site_id = $1`, [siteA2]), 0, 'own unflagged');
      assert.equal(await count(db, `SELECT count(*)::int n FROM tracking_check_owner_risk WHERE run_id = $1`, [runA]), 1);
      assert.equal(await count(db, `SELECT count(*)::int n FROM tracking_check_owner_risk WHERE run_id = $1`, [runB]), 0);
      assert.equal(await count(db, `SELECT count(*)::int n FROM tracking_check_owner_risk WHERE run_id = $1`, [runA2]), 0);
      assert.equal((await db.query(`SELECT public.privacy_risk_enabled($1) e`, [siteA])).rows[0].e, true);
      assert.equal((await db.query(`SELECT public.privacy_risk_enabled($1) e`, [siteB])).rows[0].e, false, "B's flagged site is not A's");
      assert.equal(await count(db, `SELECT count(*)::int n FROM privacy_risk_test_sites`), 0, 'gate table is admin-only');
    });
    for (const t of ['site_sensitive_paths', 'tracking_check_owner_risk', 'privacy_risk_test_sites']) {
      await assert.rejects(as(db, 'anon', null, () => db.query(`SELECT 1 FROM ${t}`)), undefined, `anon reads ${t}`);
    }
  } finally { await db.close(); }
});

test('owner cannot write owner risk, cannot write into B, cannot forge a term suggestion; decisions are stamped', async () => {
  const { db, siteA, siteB, runA } = await setup();
  try {
    await as(db, 'authenticated', A, async () => {
      await assert.rejects(db.query(`INSERT INTO tracking_check_owner_risk (run_id, site_id, version, data) VALUES ($1, $2, 'v', '{}')`, [runA, siteA]));
      await assert.rejects(db.query(`INSERT INTO site_sensitive_paths (site_id, path_pattern, category, status) VALUES ($1, '/x', 'health', 'confirmed')`, [siteB]));
      await db.query(`INSERT INTO site_sensitive_paths (site_id, path_pattern, category, status, source, matched_term) VALUES ($1, '/kontakt', 'health', 'confirmed', 'term', 'forged')`, [siteA]);
      const row = (await db.query(`SELECT source, matched_term, decided_by FROM site_sensitive_paths WHERE site_id = $1 AND path_pattern = '/kontakt'`, [siteA])).rows[0];
      assert.equal(row.source, 'customer');
      assert.equal(row.matched_term, null);
      assert.equal(row.decided_by, A);
      await assert.rejects(db.query(`INSERT INTO site_sensitive_paths (site_id, path_pattern, category, status) VALUES ($1, '/y', 'health', 'suggested')`, [siteA]), undefined, 'customers cannot add suggestions');
      await db.query(`UPDATE site_sensitive_paths SET status = 'rejected' WHERE site_id = $1 AND path_pattern = '/ivf'`, [siteA]);
      const ivf = (await db.query(`SELECT status, decided_by, decided_at FROM site_sensitive_paths WHERE site_id = $1 AND path_pattern = '/ivf'`, [siteA])).rows[0];
      assert.equal(ivf.status, 'rejected');
      assert.equal(ivf.decided_by, A);
      assert.ok(ivf.decided_at);
      await assert.rejects(db.query(`UPDATE site_sensitive_paths SET path_pattern = '/other' WHERE site_id = $1 AND path_pattern = '/ivf'`, [siteA]), undefined, 'pattern is immutable');
      await assert.rejects(db.query(`INSERT INTO site_sensitive_paths (site_id, path_pattern, category, status) VALUES ($1, 'nope', 'health', 'confirmed')`, [siteA]), undefined, 'bad pattern');
      await assert.rejects(db.query(`UPDATE sites SET sensitive_industry = 'astrology' WHERE id = $1`, [siteA]), undefined, 'bad preset');
      await db.query(`UPDATE sites SET sensitive_industry = 'health' WHERE id = $1`, [siteA]);
    });
  } finally { await db.close(); }
});

test('rejected suggestion survives a re-suggest upsert (Review Focus 3) and unflagging hides rows (Review Focus 5)', async () => {
  const { db, siteA, runA } = await setup();
  try {
    await db.query(`UPDATE site_sensitive_paths SET status = 'rejected' WHERE site_id = $1`, [siteA]);
    await db.query(`INSERT INTO site_sensitive_paths (site_id, path_pattern, category, status, source, matched_term) VALUES ($1, '/ivf', 'health', 'suggested', 'term', 'ivf') ON CONFLICT (site_id, path_pattern, category) DO NOTHING`, [siteA]);
    assert.equal((await db.query(`SELECT status FROM site_sensitive_paths WHERE site_id = $1`, [siteA])).rows[0].status, 'rejected');
    await db.query(`DELETE FROM privacy_risk_test_sites WHERE site_id = $1`, [siteA]);
    await as(db, 'authenticated', A, async () => {
      assert.equal(await count(db, `SELECT count(*)::int n FROM tracking_check_owner_risk WHERE run_id = $1`, [runA]), 0);
      assert.equal(await count(db, `SELECT count(*)::int n FROM site_sensitive_paths WHERE site_id = $1`, [siteA]), 0);
    });
  } finally { await db.close(); }
});

test('admin manages the gate table; deleting a run deletes its owner risk', async () => {
  const { db, siteA2, runA } = await setup();
  try {
    await as(db, 'authenticated', ADMIN, () => db.query(`INSERT INTO privacy_risk_test_sites (site_id) VALUES ($1)`, [siteA2]));
    assert.equal(await count(db, `SELECT count(*)::int n FROM privacy_risk_test_sites WHERE site_id = $1`, [siteA2]), 1);
    await db.query(`DELETE FROM tracking_check_runs WHERE id = $1`, [runA]);
    assert.equal(await count(db, `SELECT count(*)::int n FROM tracking_check_owner_risk WHERE run_id = $1`, [runA]), 0);
  } finally { await db.close(); }
});
