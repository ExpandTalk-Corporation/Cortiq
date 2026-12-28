import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const files = ['20261012000001_tracking_check.sql', '20261013000001_tracking_check_liveness.sql', '20261106000001_tracking_check_account_deletion.sql',
  '20261118000001_tracking_check_schedules.sql', '20261219000001_tracking_check_share_expiry.sql'];

// Per-table owner column used to scope "other user's rows" / "my own rows" checks, since both
// A and B now have their own seeded data (positive control needs something of A's to find).
const RUN_SCOPED = ['tracking_check_runs', 'tracking_check_tasks', 'tracking_check_observations', 'tracking_check_findings'];
const RUN_COL = { tracking_check_runs: 'id', tracking_check_tasks: 'run_id', tracking_check_observations: 'run_id', tracking_check_findings: 'run_id' };

async function setup() {
  const db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE auth.users (id uuid PRIMARY KEY); INSERT INTO auth.users VALUES ('${A}'), ('${B}');`);
  for (const f of files) await db.exec(readFileSync(new URL(`../../supabase/migrations/${f}`, import.meta.url), 'utf8'));

  async function seedRun(user, url, token) {
    const { rows } = await db.query(`INSERT INTO tracking_check_runs (user_id, mode, target_url, auth_ciphertext, share_token, share_expires_at)
      VALUES ($1, 'policy', $2, 'sealed', $3, now() + interval '1 day') RETURNING id`, [user, url, token]);
    const run = rows[0].id;
    const t = (await db.query(`INSERT INTO tracking_check_tasks (run_id, site_role, path, kind) VALUES ($1, 'target', '/', 'fetch') RETURNING id`, [run])).rows[0].id;
    await db.query(`INSERT INTO tracking_check_observations (run_id, task_id, data) VALUES ($1, $2, '{}')`, [run, t]);
    await db.query(`INSERT INTO tracking_check_findings (run_id, sort_order, scope, check_key, title, status) VALUES ($1, 0, 'Tags', 'k', 't', 'pass')`, [run]);
    return run;
  }
  // B's data is the attacker's target; A's own data is the positive control (A must still see this).
  const run = await seedRun(B, 'https://b.example', 'tok');
  const ownRun = await seedRun(A, 'https://a.example', 'tokA');
  await db.query(`INSERT INTO tracking_check_schedules (user_id, mode, target_url, frequency, next_run_at)
    VALUES ($1, 'policy', 'https://b.example', 'weekly', now() + interval '7 days')`, [B]);
  await db.query(`INSERT INTO tracking_check_schedules (user_id, mode, target_url, frequency, next_run_at)
    VALUES ($1, 'policy', 'https://a.example', 'weekly', now() + interval '7 days')`, [A]);
  return { db, run, ownRun };
}
async function as(db, role, user, fn) {
  await db.exec(`SET ROLE ${role}; SELECT set_config('request.jwt.claim.sub', '${user ?? ''}', false);`);
  try { return await fn(); } finally { await db.exec('RESET ROLE'); }
}

test('user A sees its own rows and nothing of user B; anon sees nothing', async () => {
  const { db, run, ownRun } = await setup();
  try {
    for (const table of [...RUN_SCOPED, 'tracking_check_schedules']) {
      const otherFilter = table === 'tracking_check_schedules' ? ['user_id', B] : [RUN_COL[table], run];
      const mineFilter = table === 'tracking_check_schedules' ? ['user_id', A] : [RUN_COL[table], ownRun];

      const other = await as(db, 'authenticated', A, async () =>
        (await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${otherFilter[0]} = $1`, [otherFilter[1]])).rows[0].n);
      assert.equal(other, 0, `A reads B's rows in ${table}`);

      // Positive control: a deny-all policy would also make this 0, catching a broken "fix" that
      // hides everyone's rows instead of isolating them.
      const mine = await as(db, 'authenticated', A, async () =>
        (await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${mineFilter[0]} = $1`, [mineFilter[1]])).rows[0].n);
      assert.ok(mine >= 1, `A reads its own rows in ${table}`);

      await assert.rejects(as(db, 'anon', null, () => db.query(`SELECT 1 FROM ${table}`)), undefined, `anon reads ${table}`);
    }

    // Negative control: A cannot delete or change B's run/findings.
    const badDelete = await as(db, 'authenticated', A, () => db.query(`DELETE FROM tracking_check_runs WHERE id = $1`, [run]));
    assert.equal(badDelete.affectedRows, 0, "A's delete of B's run affects 0 rows");
    await as(db, 'authenticated', A, () => db.query(`UPDATE tracking_check_findings SET verified_at = now() WHERE run_id = $1`, [run]));
    const left = await db.query(`SELECT (SELECT count(*)::int FROM tracking_check_runs WHERE id = $1) AS runs,
      (SELECT count(*)::int FROM tracking_check_findings WHERE run_id = $1 AND verified_at IS NOT NULL) AS verified`, [run]);
    assert.deepEqual(left.rows[0], { runs: 1, verified: 0 });
    await assert.rejects(as(db, 'authenticated', B, () => db.query(`SELECT auth_ciphertext FROM tracking_check_runs`)), /permission denied/);
    await assert.rejects(as(db, 'authenticated', B, () => db.query(`UPDATE tracking_check_runs SET share_token = 'mine'`)), /permission denied/);

    // Positive control: A CAN delete its own run. A dedicated run keeps this from disturbing the
    // assertions above (which depend on `run` and `ownRun` still existing with their original data).
    const { rows } = await db.query(`INSERT INTO tracking_check_runs (user_id, mode, target_url) VALUES ('${A}', 'policy', 'https://a2.example') RETURNING id`);
    const dedicated = rows[0].id;
    const goodDelete = await as(db, 'authenticated', A, () => db.query(`DELETE FROM tracking_check_runs WHERE id = $1`, [dedicated]));
    assert.equal(goodDelete.affectedRows, 1, 'A deletes its own run');
    const goneCheck = await db.query(`SELECT count(*)::int AS n FROM tracking_check_runs WHERE id = $1`, [dedicated]);
    assert.equal(goneCheck.rows[0].n, 0, "A's own run is gone when re-read as superuser");
  } finally { await db.close(); }
});
