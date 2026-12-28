// tests/foundation/funnel-engine.test.mjs
// Funnel engine: session_events, funnel_daily, report RPCs (docs/superpowers/plans/2026-11-29-funnel-engine.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';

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
  const migration = read('../../supabase/migrations/20261231200029_funnel_engine.sql');

  assert.match(migration, /cron\.schedule\('funnels-nightly',\s*'[^']*',\s*'CALL public\.run_funnels_nightly\(\)'\)/,
    'cron must CALL the committing procedure, not SELECT the function');

  const procMatch = migration.match(/CREATE OR REPLACE PROCEDURE public\.run_funnels_nightly\(\)[\s\S]*?\nEND \$\$;/);
  assert.ok(procMatch, 'run_funnels_nightly procedure must exist');
  const loopMatch = procMatch[0].match(/FOR r IN[\s\S]*?END LOOP;/);
  assert.ok(loopMatch, 'procedure must loop over funnels');
  assert.match(loopMatch[0], /\bCOMMIT;/, 'procedure must COMMIT inside the loop, once per funnel');
  // Task 12 review M8: a new month partition takes an ACCESS EXCLUSIVE lock on session_events; the procedure must
  // commit right after creating partitions, before the funnel loop, so ingest is not blocked until the first funnel.
  assert.match(procMatch[0], /PERFORM public\.ensure_session_event_partitions\([^;]*\);(?:\s*--[^\n]*)*\s*COMMIT;\s*FOR r IN/,
    'procedure must COMMIT right after ensure_session_event_partitions, before the funnel loop');

  // Fix round 2: both SET and SECURITY DEFINER are implemented as an implicit SAVEPOINT around the
  // call, and Postgres forbids transaction control (COMMIT) inside one — the header between the
  // CREATE and the body's AS $$ must have neither.
  const headerMatch = procMatch[0].match(/CREATE OR REPLACE PROCEDURE public\.run_funnels_nightly\(\)([\s\S]*?)AS \$\$/);
  assert.ok(headerMatch, 'procedure header must be found');
  assert.doesNotMatch(headerMatch[1], /\bSET\b/, 'procedure must not have a SET clause (forbids COMMIT)');
  assert.doesNotMatch(headerMatch[1], /SECURITY DEFINER/, 'procedure must not be SECURITY DEFINER (forbids COMMIT)');
});

// Behavioural proof for fix round 2: a SET clause on the procedure makes Postgres reject the first
// COMMIT with "invalid transaction termination", which rolls back the whole nightly run every night.
// This must run on its own PGlite instance, at the top level (no surrounding BEGIN...ROLLBACK) — the
// main fixture above runs everything inside one transaction, where CALLing a COMMIT-ing procedure
// isn't possible at all, so it cannot prove this one way or the other.
test('PostgreSQL: run_funnels_nightly() CALLs successfully and backfills a pending funnel', async () => {
  const db = new PGlite();
  const migration1 = read('../../supabase/migrations/20261231200028_session_events.sql');
  const migration2 = read('../../supabase/migrations/20261231200029_funnel_engine.sql');
  try {
    // Minimal stand-ins for the app tables these migrations assume exist (same shape as the main
    // fixture's preamble), plus the roles the migrations' REVOKE/GRANT statements reference.
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid NOT NULL, domain text,
        aggregate_measurement boolean NOT NULL DEFAULT false, session_timeout_minutes integer);
      -- Same as 20261231200012_site_timezone.sql.
      ALTER TABLE public.sites ADD COLUMN timezone text NOT NULL DEFAULT 'UTC';
      CREATE FUNCTION public.site_tz(p_site_id uuid) RETURNS text LANGUAGE sql STABLE SET search_path = '' AS $tz$
        SELECT coalesce((SELECT s.timezone FROM public.sites s WHERE s.id = p_site_id), 'UTC')
      $tz$;
      CREATE TABLE public.tracking_sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid, session_id text,
        started_at timestamptz DEFAULT now(), last_activity timestamptz, page_views integer DEFAULT 1);
      CREATE TABLE public.gdpr_settings (site_id uuid PRIMARY KEY, data_retention_days integer);
    `);
    await db.exec(migration1);
    // public.funnels pre-exists in production (migration 2 only ALTERs it); same minimal shape as
    // the main fixture's preamble (tests/foundation/funnel-engine.sql).
    await db.exec(`
      CREATE TABLE public.funnels (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE, funnel_name text NOT NULL, steps jsonb NOT NULL,
        is_active boolean DEFAULT true, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
    `);
    await db.exec(migration2);

    const site = '33333333-3333-4333-8333-333333333333';
    await db.query('INSERT INTO public.sites (id, user_id) VALUES ($1, gen_random_uuid())', [site]);
    await db.query(
      `INSERT INTO public.tracking_sessions (site_id, session_id, started_at, last_activity)
       VALUES ($1, 'sess-1', now() - interval '2 minutes', now())`,
      [site]);
    const steps = JSON.stringify([
      { name: 'View', match: { event_name: 'page_view' } },
      { name: 'Add', match: { event_name: 'add_to_cart' } },
    ]);
    const { rows: [{ id: funnelId }] } = await db.query(
      `INSERT INTO public.funnels (site_id, funnel_name, steps) VALUES ($1, 'Nightly', $2::jsonb) RETURNING id`,
      [site, steps]);
    // record_session_event is service_role-only by grant, but this session is the PGlite superuser,
    // which bypasses grants — same as the main fixture calling it directly.
    await db.query(
      `SELECT public.record_session_event($1, 'sess-1', now(), 'page_view', '/products', '{}'::jsonb, 'tab')`,
      [site]);
    await db.query(
      `SELECT public.record_session_event($1, 'sess-1', now() + interval '30 seconds', 'add_to_cart', '/products', '{}'::jsonb, 'tab')`,
      [site]);

    await assert.doesNotReject(db.exec('CALL public.run_funnels_nightly();'),
      'CALL must not raise "invalid transaction termination"');

    const { rows: funnelRows } = await db.query('SELECT backfill_pending FROM public.funnels WHERE id = $1', [funnelId]);
    assert.equal(funnelRows[0].backfill_pending, false, 'backfill_pending must be cleared');
    const { rows: dailyRows } = await db.query(
      'SELECT count(*)::int AS n FROM public.funnel_daily WHERE funnel_id = $1', [funnelId]);
    assert.ok(dailyRows[0].n > 0, 'funnel_daily must have rows for the backfilled funnel');
  } finally {
    await db.close();
  }
});
