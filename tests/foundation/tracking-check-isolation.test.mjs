import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const files = ['20261012000001_tracking_check.sql', '20261013000001_tracking_check_liveness.sql', '20261106000001_tracking_check_account_deletion.sql',
  '20261118000001_tracking_check_schedules.sql', '20261219000001_tracking_check_share_expiry.sql'];

async function setup() {
  const db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE auth.users (id uuid PRIMARY KEY); INSERT INTO auth.users VALUES ('${A}'), ('${B}');`);
  for (const f of files) await db.exec(readFileSync(new URL(`../../supabase/migrations/${f}`, import.meta.url), 'utf8'));
  const { rows } = await db.query(`INSERT INTO tracking_check_runs (user_id, mode, target_url, auth_ciphertext, share_token, share_expires_at)
    VALUES ('${B}', 'policy', 'https://b.example', 'sealed', 'tok', now() + interval '1 day') RETURNING id`);
  const run = rows[0].id;
  const t = (await db.query(`INSERT INTO tracking_check_tasks (run_id, site_role, path, kind) VALUES ($1, 'target', '/', 'fetch') RETURNING id`, [run])).rows[0].id;
  await db.query(`INSERT INTO tracking_check_observations (run_id, task_id, data) VALUES ($1, $2, '{}')`, [run, t]);
  await db.query(`INSERT INTO tracking_check_findings (run_id, sort_order, scope, check_key, title, status) VALUES ($1, 0, 'Tags', 'k', 't', 'pass')`, [run]);
  return { db, run };
}
async function as(db, role, user, fn) {
  await db.exec(`SET ROLE ${role}; SELECT set_config('request.jwt.claim.sub', '${user ?? ''}', false);`);
  try { return await fn(); } finally { await db.exec('RESET ROLE'); }
}

test('user A sees and changes nothing of user B; anon sees nothing', async () => {
  const { db, run } = await setup();
  try {
    for (const table of ['tracking_check_runs', 'tracking_check_tasks', 'tracking_check_observations', 'tracking_check_findings', 'tracking_check_schedules']) {
      const n = await as(db, 'authenticated', A, async () => (await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n);
      assert.equal(n, 0, `A reads ${table}`);
      await assert.rejects(as(db, 'anon', null, () => db.query(`SELECT 1 FROM ${table}`)), undefined, `anon reads ${table}`);
    }
    await as(db, 'authenticated', A, () => db.query(`DELETE FROM tracking_check_runs WHERE id = $1`, [run]));
    await as(db, 'authenticated', A, () => db.query(`UPDATE tracking_check_findings SET verified_at = now() WHERE run_id = $1`, [run]));
    const left = await db.query(`SELECT (SELECT count(*)::int FROM tracking_check_runs) AS runs, (SELECT count(*)::int FROM tracking_check_findings WHERE verified_at IS NOT NULL) AS verified`);
    assert.deepEqual(left.rows[0], { runs: 1, verified: 0 });
    await assert.rejects(as(db, 'authenticated', B, () => db.query(`SELECT auth_ciphertext FROM tracking_check_runs`)), /permission denied/);
    await assert.rejects(as(db, 'authenticated', B, () => db.query(`UPDATE tracking_check_runs SET share_token = 'mine'`)), /permission denied/);
  } finally { await db.close(); }
});
