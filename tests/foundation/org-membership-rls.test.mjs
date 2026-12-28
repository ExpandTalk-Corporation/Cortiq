// Organization membership inserts: only org owners/admins can add members, and a new
// organization is created with its first owner through create_organization().
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';

const migration = name => readFileSync(new URL(`../../supabase/migrations/${name}`, import.meta.url), 'utf8');
const ORGS = migration('20251216064711_5bd57a07-fb90-4c17-ad58-9ec1b5d3506d.sql');
const FIX = migration('20261230000001_org_membership_insert_policy.sql');
const ROLES = migration('20261231000001_org_role_order_and_owner_guard.sql');
const LAST_OWNER = migration('20261231200046_last_owner_guard.sql');

const ALICE = '00000000-0000-4000-8000-00000000000a';
const MALLORY = '00000000-0000-4000-8000-00000000000b';
const ADA = '00000000-0000-4000-8000-00000000000c';
const VIC = '00000000-0000-4000-8000-00000000000d';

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
  await db.exec(ROLES);
  await db.exec(LAST_OWNER);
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

// Alice owns her org; Ada is an admin and Vic a viewer in it. Mallory is outside.
async function team(db) {
  const org = await aliceOrg(db);
  // Added here, not in setup(): the signup trigger gives each new user a personal organization.
  await db.query(`INSERT INTO auth.users (id, email) VALUES ($1, 'ada@example.test'), ($2, 'vic@example.test')`, [ADA, VIC]);
  await db.query(
    `INSERT INTO public.organization_members (organization_id, user_id, role) VALUES ($1, $2, 'admin'), ($1, $3, 'viewer')`,
    [org, ADA, VIC]);
  return org;
}
const roleOf = (db, org, user) => db.query(
  `SELECT role FROM public.organization_members WHERE organization_id = $1 AND user_id = $2`, [org, user],
).then(r => r.rows[0]?.role ?? null);

test('is_org_member ranks owner > admin > member > viewer', async () => {
  const db = await setup();
  try {
    const org = await team(db);
    const check = async (user, min) => (await as(db, 'authenticated', user,
      `SELECT public.is_org_member($1, $2::public.org_role) AS ok`, [org, min])).rows[0].ok;
    assert.equal(await check(ALICE, 'viewer'), true);
    assert.equal(await check(ALICE, 'owner'), true);
    assert.equal(await check(ADA, 'member'), true);
    assert.equal(await check(ADA, 'owner'), false);
    assert.equal(await check(VIC, 'viewer'), true);
    assert.equal(await check(VIC, 'member'), false);
    assert.equal(await check(MALLORY, 'viewer'), false);
    // Default min_role: the owner can read her own organization and its members.
    const orgs = await as(db, 'authenticated', ALICE, `SELECT id FROM public.organizations`);
    assert.deepEqual(orgs.rows.map(r => r.id), [org], 'owner sees her organization, and only that one');
    const members = await as(db, 'authenticated', ALICE,
      `SELECT user_id FROM public.organization_members WHERE organization_id = $1`, [org]);
    assert.equal(members.rows.length, 3);
  } finally { await db.close(); }
});

test('an admin cannot add, promote to, demote or remove an owner', async () => {
  const db = await setup();
  try {
    const org = await team(db);
    await assert.rejects(as(db, 'authenticated', ADA,
      `INSERT INTO public.organization_members (organization_id, user_id, role) VALUES ($1, $2, 'owner')`, [org, MALLORY]),
      /row-level security/);
    for (const user of [ADA, VIC]) {
      await as(db, 'authenticated', ADA,
        `UPDATE public.organization_members SET role = 'owner' WHERE organization_id = $1 AND user_id = $2`, [org, user])
        .catch(() => {});
      assert.notEqual(await roleOf(db, org, user), 'owner', 'admin must not grant owner');
    }
    await as(db, 'authenticated', ADA,
      `UPDATE public.organization_members SET role = 'viewer' WHERE organization_id = $1 AND user_id = $2`, [org, ALICE]);
    await as(db, 'authenticated', ADA,
      `DELETE FROM public.organization_members WHERE organization_id = $1 AND user_id = $2`, [org, ALICE]);
    assert.equal(await roleOf(db, org, ALICE), 'owner');
  } finally { await db.close(); }
});

test('an admin still manages non-owner members, and anyone can leave', async () => {
  const db = await setup();
  try {
    const org = await team(db);
    await as(db, 'authenticated', ADA,
      `INSERT INTO public.organization_members (organization_id, user_id, role) VALUES ($1, $2, 'member')`, [org, MALLORY]);
    await as(db, 'authenticated', ADA,
      `UPDATE public.organization_members SET role = 'member' WHERE organization_id = $1 AND user_id = $2`, [org, VIC]);
    assert.equal(await roleOf(db, org, VIC), 'member');
    await as(db, 'authenticated', ADA,
      `DELETE FROM public.organization_members WHERE organization_id = $1 AND user_id = $2`, [org, MALLORY]);
    assert.equal(await roleOf(db, org, MALLORY), null);
    await as(db, 'authenticated', VIC,
      `DELETE FROM public.organization_members WHERE organization_id = $1 AND user_id = $2`, [org, VIC]);
    assert.equal(await roleOf(db, org, VIC), null);
  } finally { await db.close(); }
});

test('a viewer cannot change roles', async () => {
  const db = await setup();
  try {
    const org = await team(db);
    await as(db, 'authenticated', VIC,
      `UPDATE public.organization_members SET role = 'admin' WHERE organization_id = $1 AND user_id = $2`, [org, VIC]);
    assert.equal(await roleOf(db, org, VIC), 'viewer');
  } finally { await db.close(); }
});

test('an owner can make another member owner', async () => {
  const db = await setup();
  try {
    const org = await team(db);
    await as(db, 'authenticated', ALICE,
      `UPDATE public.organization_members SET role = 'owner' WHERE organization_id = $1 AND user_id = $2`, [org, ADA]);
    assert.equal(await roleOf(db, org, ADA), 'owner');
  } finally { await db.close(); }
});

test('the last owner cannot leave, be demoted or be moved; the message says what to do', async () => {
  const db = await setup();
  try {
    const org = await team(db);
    const other = (await db.query(`SELECT organization_id AS id FROM public.organization_members WHERE user_id = $1`, [MALLORY])).rows[0].id;
    for (const [sql, args] of [
      ['DELETE FROM public.organization_members WHERE organization_id = $1 AND user_id = $2', [org, ALICE]],
      [`UPDATE public.organization_members SET role = 'admin' WHERE organization_id = $1 AND user_id = $2`, [org, ALICE]],
    ]) await assert.rejects(as(db, 'authenticated', ALICE, sql, args), /needs at least one owner\. Make another member owner first/);
    // The service role gets the same answer: the rule is about the data, not about who asks.
    await assert.rejects(db.query('UPDATE public.organization_members SET organization_id = $2 WHERE organization_id = $1 AND user_id = $3', [org, other, ALICE]), /at least one owner/);
    await assert.rejects(db.query('DELETE FROM public.organization_members WHERE organization_id = $1', [org]), /at least one owner/);
    assert.equal(await roleOf(db, org, ALICE), 'owner');
  } finally { await db.close(); }
});

test('an owner can leave once there is another owner, who is then the last one', async () => {
  const db = await setup();
  try {
    const org = await team(db);
    await as(db, 'authenticated', ALICE,
      `UPDATE public.organization_members SET role = 'owner' WHERE organization_id = $1 AND user_id = $2`, [org, ADA]);
    await as(db, 'authenticated', ALICE,
      `DELETE FROM public.organization_members WHERE organization_id = $1 AND user_id = $2`, [org, ALICE]);
    assert.equal(await roleOf(db, org, ALICE), null);
    await assert.rejects(as(db, 'authenticated', ADA,
      `DELETE FROM public.organization_members WHERE organization_id = $1 AND user_id = $2`, [org, ADA]), /at least one owner/);
  } finally { await db.close(); }
});

test('deleting the organization or the user account is never blocked', async () => {
  const db = await setup();
  try {
    const org = await team(db);
    await db.query('DELETE FROM public.organizations WHERE id = $1', [org]);
    assert.equal(await roleOf(db, org, ALICE), null);
    await db.query('DELETE FROM auth.users WHERE id = $1', [MALLORY]);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM public.organization_members WHERE user_id = $1', [MALLORY])).rows[0].n, 0);
  } finally { await db.close(); }
});
