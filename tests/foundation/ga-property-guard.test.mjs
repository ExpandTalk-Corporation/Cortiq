// tests/foundation/ga-property-guard.test.mjs
// GA4 Edge Functions read sites.ga_property_id with one shared service account, so a site owner who could set any
// property ID could read another customer's GA4 property. Only admins and server-side roles may set or change it,
// and every change is logged (20261221000001_ga_property_guard.sql).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ADMIN = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SITE = '11111111-1111-4111-8111-111111111111';

async function setup() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;
    CREATE TYPE public.app_role AS ENUM ('admin', 'moderator', 'user');
    CREATE TABLE public.user_roles (user_id uuid, role public.app_role);
    CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
      SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role) $$;
    CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid, site_name text, ga_property_id text);
    GRANT SELECT, INSERT, UPDATE ON public.sites TO anon, authenticated, service_role;
    INSERT INTO public.user_roles VALUES ('${ADMIN}', 'admin');
    INSERT INTO public.sites VALUES ('${SITE}', '${OWNER}', 'Site', '111');
  `);
  await db.exec(read('../../supabase/migrations/20261221000001_ga_property_guard.sql'));
  return db;
}

async function as(db, role, sub, sql) {
  await db.exec(`SET ROLE ${role}; SELECT set_config('request.jwt.claim.sub', '${sub ?? ''}', false);`);
  try {
    return await db.query(sql);
  } finally {
    await db.exec('RESET ROLE;');
  }
}

const propertyOf = async (db, id = SITE) =>
  (await db.query(`SELECT ga_property_id FROM public.sites WHERE id = '${id}'`)).rows[0]?.ga_property_id;

test('a site owner cannot point their site at another GA4 property', async () => {
  const db = await setup();
  try {
    await assert.rejects(
      as(db, 'authenticated', OWNER, `UPDATE public.sites SET ga_property_id = '999' WHERE id = '${SITE}'`),
      /ga_property_id_locked/,
    );
    await assert.rejects(
      as(db, 'authenticated', OWNER, `UPDATE public.sites SET ga_property_id = NULL WHERE id = '${SITE}'`),
      /ga_property_id_locked/,
    );
    assert.equal(await propertyOf(db), '111');
  } finally {
    await db.close();
  }
});

test('a site owner cannot create a site with a GA4 property, but can create one without', async () => {
  const db = await setup();
  try {
    await assert.rejects(
      as(db, 'authenticated', OWNER, `INSERT INTO public.sites VALUES ('22222222-2222-4222-8222-222222222222', '${OWNER}', 'New', '999')`),
      /ga_property_id_locked/,
    );
    await as(db, 'authenticated', OWNER, `INSERT INTO public.sites VALUES ('33333333-3333-4333-8333-333333333333', '${OWNER}', 'New', NULL)`);
    assert.equal(await propertyOf(db, '33333333-3333-4333-8333-333333333333'), null);
  } finally {
    await db.close();
  }
});

test('saving the GA form with an unchanged property ID still works', async () => {
  const db = await setup();
  try {
    await as(db, 'authenticated', OWNER, `UPDATE public.sites SET ga_property_id = '111', site_name = 'Renamed' WHERE id = '${SITE}'`);
    const { rows } = await db.query('SELECT count(*)::int AS n FROM public.ga_property_changes');
    assert.equal(rows[0].n, 0, 'unchanged value is not logged');
  } finally {
    await db.close();
  }
});

test('an admin and the service role can change the property, and each change is logged', async () => {
  const db = await setup();
  try {
    await as(db, 'authenticated', ADMIN, `UPDATE public.sites SET ga_property_id = '222' WHERE id = '${SITE}'`);
    await as(db, 'service_role', null, `UPDATE public.sites SET ga_property_id = '333' WHERE id = '${SITE}'`);
    assert.equal(await propertyOf(db), '333');
    const { rows } = await db.query(
      'SELECT old_property_id, new_property_id, changed_by, changed_role FROM public.ga_property_changes ORDER BY id');
    assert.deepEqual(rows, [
      { old_property_id: '111', new_property_id: '222', changed_by: ADMIN, changed_role: 'authenticated' },
      { old_property_id: '222', new_property_id: '333', changed_by: null, changed_role: 'service_role' },
    ]);
  } finally {
    await db.close();
  }
});

test('clients cannot read the change log', async () => {
  const db = await setup();
  try {
    await assert.rejects(as(db, 'authenticated', ADMIN, 'SELECT * FROM public.ga_property_changes'), /permission denied/);
    await assert.rejects(as(db, 'anon', null, 'SELECT * FROM public.ga_property_changes'), /permission denied/);
    await as(db, 'service_role', null, 'SELECT * FROM public.ga_property_changes');
  } finally {
    await db.close();
  }
});
