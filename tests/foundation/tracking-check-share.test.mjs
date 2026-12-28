import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';
import { shareExpiryDays, SHARE_MAX_DAYS } from '../../supabase/functions/_shared/tracking-check/share.ts';

test('expiry is always set, clamped to 1..90, default 30', () => {
  assert.equal(shareExpiryDays(null), 30);
  assert.equal(shareExpiryDays(undefined), 30);
  assert.equal(shareExpiryDays(365), SHARE_MAX_DAYS);
  assert.equal(shareExpiryDays(0), 1);
  assert.equal(shareExpiryDays(7.9), 7);
  assert.equal(shareExpiryDays('90'), 30);
});

const mig = (f) => readFileSync(new URL(`../../supabase/migrations/${f}`, import.meta.url), 'utf8');

test('migration backfills open-ended links to ≤ 90 days and forbids new ones', async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT null::uuid $$; CREATE TABLE auth.users (id uuid PRIMARY KEY);`);
    for (const f of ['20261012000001_tracking_check.sql', '20261013000001_tracking_check_liveness.sql']) await db.exec(mig(f));
    await db.exec(`INSERT INTO tracking_check_runs (user_id, mode, target_url, share_token, share_expires_at) VALUES
      (gen_random_uuid(), 'policy', 'https://a.example', 'never', null),
      (gen_random_uuid(), 'policy', 'https://a.example', 'year', now() + interval '365 days'),
      (gen_random_uuid(), 'policy', 'https://a.example', 'week', now() + interval '7 days');`);
    await db.exec(mig('20261219000001_tracking_check_share_expiry.sql'));
    const { rows } = await db.query(`SELECT share_token, share_expires_at <= now() + interval '90 days 1 minute' AS ok, share_expires_at > now() + interval '6 days' AS kept FROM tracking_check_runs ORDER BY share_token`);
    assert.deepEqual(rows.map((r) => [r.share_token, r.ok]), [['never', true], ['week', true], ['year', true]]);
    assert.equal(rows.find((r) => r.share_token === 'week').kept, true, 'shorter expiry kept');
    await assert.rejects(db.exec(`INSERT INTO tracking_check_runs (user_id, mode, target_url, share_token) VALUES (gen_random_uuid(), 'policy', 'https://a.example', 'x')`));
  } finally { await db.close(); }
});
