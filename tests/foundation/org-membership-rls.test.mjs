// Organization membership inserts: only org owners/admins can add members, and a new
// organization is created with its first owner through create_organization().
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const migration = name => readFileSync(new URL(`../../supabase/migrations/${name}`, import.meta.url), 'utf8');
const ORGS = migration('20251216064711_5bd57a07-fb90-4c17-ad58-9ec1b5d3506d.sql');
const FIX = migration('20261226000001_org_membership_insert_policy.sql');

const ALICE = '00000000-0000-4000-8000-00000000000a';
const MALLORY = '00000000-0000-4000-8000-00000000000b';

async function setup() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
      AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated;
    GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb DEFAULT '{}'::jsonb);
    CREATE TABLE public.sites (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid);
    CREATE TABLE public.agent_registry (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
  `);
  await db.exec(ORGS);
  await db.exec(FIX);
  await db.exec(`
    GRANT USAGE ON SCHEMA public TO anon, authenticated;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.organizations, public.organization_members TO anon, authenticated;
    INSERT INTO auth.users (id, email) VALUES ('${ALICE}', 'alice@example.test'), ('${MALLORY}', 'mallory@example.test');
  `);
  return db;
}

async function as(db, role, sub, sql, params) {
  await db.exec(`SET ROLE ${role}`);
  await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [sub ?? '']);
  try {
    return await db.query(sql, params);
  } finally {
    await db.exec('RESET ROLE');
  }
}

const aliceOrg = db => db.query(
  `SELECT organization_id AS id FROM public.organization_members WHERE user_id = $1 AND role = 'owner'`, [ALICE],
).then(r => r.rows[0].id);

test('signup trigger still creates a personal organization with its owner', async () => {
  const db = await setup();
  try {
    const { rows } = await db.query(`SELECT user_id, role FROM public.organization_members ORDER BY user_id`);
    assert.deepEqual(rows, [{ user_id: ALICE, role: 'owner' }, { user_id: MALLORY, role: 'owner' }]);
  } finally { await db.close(); }
});

test('a user cannot add themselves to another organization, as owner or any other role', async () => {
  const db = await setup();
  try {
    const org = await aliceOrg(db);
    for (const role of ['owner', 'admin', 'member', 'viewer']) {
      await assert.rejects(
        as(db, 'authenticated', MALLORY,
          `INSERT INTO public.organization_members (organization_id, user_id, role) VALUES ($1, $2, $3)`,
          [org, MALLORY, role]),
        /row-level security/, `self-insert as ${role} must be rejected`);
    }
    const { rows } = await db.query(`SELECT count(*)::int AS n FROM public.organization_members WHERE organization_id = $1`, [org]);
    assert.equal(rows[0].n, 1);
  } finally { await db.close(); }
});

test('an organization owner can still add members', async () => {
  const db = await setup();
  try {
    const org = await aliceOrg(db);
    await as(db, 'authenticated', ALICE,
      `INSERT INTO public.organization_members (organization_id, user_id, role, invited_by) VALUES ($1, $2, 'member', $3)`,
      [org, MALLORY, ALICE]);
    const { rows } = await db.query(
      `SELECT role FROM public.organization_members WHERE organization_id = $1 AND user_id = $2`, [org, MALLORY]);
    assert.equal(rows[0].role, 'member');
  } finally { await db.close(); }
});

test('organizations cannot be inserted directly', async () => {
  const db = await setup();
  try {
    await assert.rejects(
      as(db, 'authenticated', MALLORY, `INSERT INTO public.organizations (name, slug) VALUES ('X', 'x-direct')`),
      /row-level security/);
  } finally { await db.close(); }
});

test('create_organization creates the organization with the caller as its only owner', async () => {
  const db = await setup();
  try {
    const { rows } = await as(db, 'authenticated', MALLORY,
      `SELECT id, name, slug, billing_email FROM public.create_organization($1, $2)`, ['  Team  ', 'Team-1']);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, 'Team');
    assert.equal(rows[0].slug, 'team-1');
    assert.equal(rows[0].billing_email, 'mallory@example.test');
    const members = await db.query(
      `SELECT user_id, role FROM public.organization_members WHERE organization_id = $1`, [rows[0].id]);
    assert.deepEqual(members.rows, [{ user_id: MALLORY, role: 'owner' }]);
    // The new owner passes the admin check, so can add members to it.
    const admin = await as(db, 'authenticated', MALLORY, `SELECT public.is_org_admin($1) AS ok`, [rows[0].id]);
    assert.equal(admin.rows[0].ok, true);
  } finally { await db.close(); }
});

test('create_organization rejects anonymous callers and invalid input', async () => {
  const db = await setup();
  try {
    await assert.rejects(as(db, 'anon', null, `SELECT public.create_organization('A', 'a')`), /permission denied/);
    await assert.rejects(as(db, 'authenticated', null, `SELECT public.create_organization('A', 'a')`), /not authenticated/);
    await assert.rejects(as(db, 'authenticated', MALLORY, `SELECT public.create_organization('', 'a')`), /invalid organization name/);
    await assert.rejects(as(db, 'authenticated', MALLORY, `SELECT public.create_organization('A', 'bad slug!')`), /invalid organization slug/);
    const { rows } = await db.query(`SELECT count(*)::int AS n FROM public.organizations`);
    assert.equal(rows[0].n, 2, 'only the two personal organizations exist');
  } finally { await db.close(); }
});
