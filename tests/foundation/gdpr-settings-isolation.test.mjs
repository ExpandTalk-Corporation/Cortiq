import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';

const dir = new URL('../../supabase/migrations/', import.meta.url);
const all = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => [f, readFileSync(new URL(f, dir), 'utf8')]);

test('only the known statements change gdpr_settings row security', () => {
  const touching = all.flatMap(([f, sql]) => [...sql.matchAll(/(CREATE|DROP|ALTER)\s+POLICY[^;]*ON\s+(public\.)?gdpr_settings[^;]*;|ALTER TABLE\s+(public\.)?gdpr_settings\s+(DISABLE|ENABLE|NO FORCE|FORCE)\s+ROW LEVEL SECURITY/gi)].map(() => f));
  assert.deepEqual([...new Set(touching)], ['20250719054801_37e3c4d2-2ce9-42b8-8e12-5248ffbb60cb.sql'],
    'a migration changed gdpr_settings RLS: review it and extend this test');
});

test('the gdpr_settings policy isolates sites by owner', async () => {
  const src = all.find(([f]) => f.startsWith('20250719054801'))[1];
  const policy = /CREATE POLICY "Site owners can manage GDPR settings"[\s\S]*?\)\);/.exec(src)[0];
  const db = new PGlite();
  try {
    // This legacy migration has no explicit GRANT/REVOKE for anon or authenticated on gdpr_settings
    // or sites: both rely on Supabase's default-privilege bootstrap (outside migration history),
    // which hands out the same table grants to anon and authenticated. Modelled identically for both
    // roles here — "do not invent extra grants" means none beyond what that bootstrap would give.
    await db.exec(`CREATE ROLE authenticated; CREATE ROLE anon; CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid NOT NULL);
      GRANT SELECT ON public.sites TO authenticated; GRANT SELECT ON public.sites TO anon;
      CREATE TABLE public.gdpr_settings (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL, privacy_policy_url text);
      ALTER TABLE public.gdpr_settings ENABLE ROW LEVEL SECURITY;
      GRANT ALL ON public.gdpr_settings TO authenticated; GRANT ALL ON public.gdpr_settings TO anon;
      ${policy}
      INSERT INTO sites VALUES ('11111111-1111-4111-8111-111111111111','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'), ('22222222-2222-4222-8222-222222222222','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
      INSERT INTO gdpr_settings (site_id, privacy_policy_url) VALUES ('22222222-2222-4222-8222-222222222222', 'https://b.example/privacy');`);

    await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', false);`);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM gdpr_settings')).rows[0].n, 0);
    await db.query(`UPDATE gdpr_settings SET privacy_policy_url = 'https://evil.example/'`);
    await assert.rejects(db.query(`INSERT INTO gdpr_settings (site_id) VALUES ('22222222-2222-4222-8222-222222222222')`), /row-level security/);
    await db.exec('RESET ROLE');

    // Positive control: B, reading as itself under RLS (not as superuser), still sees its own row
    // untouched by A's attempted update above.
    await db.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', false);`);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM gdpr_settings')).rows[0].n, 1);
    assert.equal((await db.query('SELECT privacy_policy_url FROM gdpr_settings')).rows[0].privacy_policy_url, 'https://b.example/privacy');
    await db.exec('RESET ROLE');

    assert.equal((await db.query('SELECT privacy_policy_url FROM gdpr_settings')).rows[0].privacy_policy_url, 'https://b.example/privacy');

    // anon: no jwt claim at all, so auth.uid() is NULL and the policy's EXISTS clause is false for
    // every row regardless of site_id. Clear the sub claim left over from the authenticated checks
    // above, since anon requests carry none.
    await db.exec(`SET ROLE anon; SELECT set_config('request.jwt.claim.sub', '', false);`);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM gdpr_settings')).rows[0].n, 0, 'anon reads 0 rows');
    const anonUpdate = await db.query(`UPDATE gdpr_settings SET privacy_policy_url = 'https://evil.example/anon'`);
    assert.equal(anonUpdate.affectedRows, 0, 'anon update touches 0 rows');
    await assert.rejects(
      db.query(`INSERT INTO gdpr_settings (site_id) VALUES ('22222222-2222-4222-8222-222222222222')`),
      /row-level security/,
      'anon cannot insert',
    );
    await db.exec('RESET ROLE');
    assert.equal((await db.query('SELECT privacy_policy_url FROM gdpr_settings')).rows[0].privacy_policy_url, 'https://b.example/privacy');
  } finally { await db.close(); }
});
