// tests/foundation/gsc-date-range.test.mjs
// The Google Search tab follows the global date range. GSC rows are stored per month, so
// get_gsc_aggregated sums every month that overlaps the range; no range = all months.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';

const src = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const MIGRATION = src('supabase/migrations/20261231200025_gsc_aggregated_date_range.sql');

const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SITE = '11111111-1111-4111-8111-111111111111';

test('PostgreSQL: get_gsc_aggregated sums only months that overlap the range', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid NOT NULL);
      CREATE TABLE public.gsc_data (site_id uuid, period_start date, period_end date, dimension text,
        value text, clicks int, impressions int, ctr float, position float);
      -- The deployed 3-argument version, replaced by the migration.
      CREATE FUNCTION public.get_gsc_aggregated(p_site_id uuid, p_dimension text, p_limit integer DEFAULT 200)
        RETURNS jsonb LANGUAGE sql AS $$ SELECT '[]'::jsonb $$;
      INSERT INTO public.sites VALUES ('${SITE}', '${OWNER}');
      INSERT INTO public.gsc_data VALUES
        ('${SITE}', '2026-09-01', '2026-09-30', 'query', 'a', 10, 100, 0.1, 2),
        ('${SITE}', '2026-10-01', '2026-10-31', 'query', 'a',  5, 100, 0.05, 4),
        ('${SITE}', '2026-11-01', '2026-11-30', 'query', 'a',  1,  10, 0.1, 8),
        ('${SITE}', '2026-10-01', '2026-10-31', 'page',  'p',  3,  30, 0.1, 1);
    `);
    await db.exec(MIGRATION);

    const overloads = await db.query(`SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'get_gsc_aggregated'`);
    assert.equal(overloads.rows[0].n, 1, 'old signature dropped, no ambiguous overload');

    const call = async (args) => {
      const r = await db.query(`SELECT public.get_gsc_aggregated(${args}) AS j`);
      return r.rows[0].j;
    };
    await db.exec(`SELECT set_config('request.jwt.claim.sub', '${OWNER}', false)`);

    // No range: every month, as before.
    const all = await call(`'${SITE}', 'query'`);
    assert.equal(all[0].clicks, 16);
    assert.equal(all[0].impressions, 210);

    // 2026-09-20..2026-10-05 touches September and October: whole months count.
    const mid = await call(`'${SITE}', 'query', 200, '2026-09-20', '2026-10-05'`);
    assert.equal(mid[0].clicks, 15);
    assert.equal(mid[0].impressions, 200);
    assert.equal(mid[0].position, 3, 'impression-weighted over the two months');

    // Range on the first and last day of a month.
    assert.equal((await call(`'${SITE}', 'query', 200, '2026-11-01', '2026-11-01'`))[0].clicks, 1);
    assert.equal((await call(`'${SITE}', 'query', 200, '2026-09-30', '2026-09-30'`))[0].clicks, 10);
    assert.deepEqual(await call(`'${SITE}', 'query', 200, '2026-12-01', '2026-12-31'`), []);

    // Ownership guard unchanged.
    await db.exec(`SELECT set_config('request.jwt.claim.sub', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', false)`);
    assert.deepEqual(await call(`'${SITE}', 'query'`), []);
  } finally {
    await db.close();
  }
});

test('the migration keeps SECURITY DEFINER and the dashboard-only grants', () => {
  assert.match(MIGRATION, /DROP FUNCTION IF EXISTS public\.get_gsc_aggregated\(uuid, text, integer\);/);
  assert.match(MIGRATION, /SECURITY DEFINER\s+SET search_path = ''/);
  assert.match(MIGRATION, /REVOKE EXECUTE ON FUNCTION public\.get_gsc_aggregated\(uuid, text, integer, date, date\) FROM PUBLIC, anon;/);
  assert.match(MIGRATION, /GRANT EXECUTE ON FUNCTION public\.get_gsc_aggregated\(uuid, text, integer, date, date\) TO authenticated, service_role;/);
});

test('the Google Search tab passes the global range and says it is rounded to months', () => {
  const tabs = src('src/components/dashboard/DashboardTabs.tsx');
  const aware = tabs.match(/const DATE_AWARE = new Set\(\[([^\]]+)\]\)/)[1];
  assert.match(aware, /'google-search'/);
  assert.match(tabs, /<GSCVisibilitySection[\s\S]*?startDate=\{filters\.from\}[\s\S]*?endDate=\{filters\.to\}/);
  assert.match(tabs, /'google-search': \{ date: '[^']*whole months/);
  assert.match(src('src/components/dashboard/FilterScopeNotice.tsx'), /supports\.date && notes\?\.date/);
  const hook = src('src/hooks/useGSCData.ts');
  assert.match(hook, /p_from: range\.from, p_to: range\.to/);
  assert.match(hook, /queryKey: \['gsc-data', siteId, dimension, limit, range\?\.from/);
});
