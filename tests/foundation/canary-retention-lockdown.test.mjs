// tests/foundation/canary-retention-lockdown.test.mjs
// run_canary_retention() is SECURITY DEFINER and deletes rows; only cron (owner) and service_role may run it
// (20261222000001_canary_retention_lockdown.sql).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('anon and authenticated cannot execute run_canary_retention; service_role can', async () => {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE FUNCTION public.run_canary_retention() RETURNS jsonb LANGUAGE sql SECURITY DEFINER
      AS $$ SELECT '{}'::jsonb $$;
  `);
  await db.exec(read('../../supabase/migrations/20261222000001_canary_retention_lockdown.sql'));
  const { rows } = await db.query(`
    SELECT r, has_function_privilege(r, 'public.run_canary_retention()', 'execute') AS ok
    FROM unnest(array['anon', 'authenticated', 'service_role']) r ORDER BY r`);
  assert.deepEqual(rows, [
    { r: 'anon', ok: false }, { r: 'authenticated', ok: false }, { r: 'service_role', ok: true },
  ]);
});

test('the removed Google functions stay removed', () => {
  for (const fn of ['ga4-conversion-sync', 'sitekit-sync', 'google-sitekit-data']) {
    assert.throws(() => read(`../../supabase/functions/${fn}/index.ts`), /ENOENT/, fn);
  }
});
