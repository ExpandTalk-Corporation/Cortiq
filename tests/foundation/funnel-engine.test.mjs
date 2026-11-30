// tests/foundation/funnel-engine.test.mjs
// Funnel engine: session_events, funnel_daily, report RPCs (docs/superpowers/plans/2026-11-29-funnel-engine.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('PostgreSQL: session_events storage, funnels, daily aggregates and report RPCs', async () => {
  const db = new PGlite();
  const sql = read('./funnel-engine.sql').replace(/^\\ir \.\.\/\.\.\/(.*)$/gm, (_, p) => read(`../../${p}`));
  try {
    await assert.doesNotReject(db.exec(sql));
  } finally {
    await db.close();
  }
});

// run_funnels_nightly() commits after each funnel so the nightly job never holds a lock on
// public.funnels across the whole run (controller ruling, fix round 1, item 1). PGlite runs its
// fixture inside one BEGIN...ROLLBACK block, so the procedure itself cannot be CALLed there — these
// are static source-text checks on the migration instead.
test('migration: nightly cron calls the committing procedure, which commits inside its loop', () => {
  const migration = read('../../supabase/migrations/20261216000002_funnel_engine.sql');

  assert.match(migration, /cron\.schedule\('funnels-nightly',\s*'[^']*',\s*'CALL public\.run_funnels_nightly\(\)'\)/,
    'cron must CALL the committing procedure, not SELECT the function');

  const procMatch = migration.match(/CREATE OR REPLACE PROCEDURE public\.run_funnels_nightly\(\)[\s\S]*?\nEND \$\$;/);
  assert.ok(procMatch, 'run_funnels_nightly procedure must exist');
  const loopMatch = procMatch[0].match(/FOR r IN[\s\S]*?END LOOP;/);
  assert.ok(loopMatch, 'procedure must loop over funnels');
  assert.match(loopMatch[0], /\bCOMMIT;/, 'procedure must COMMIT inside the loop, once per funnel');
});
