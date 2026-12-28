// tests/foundation/traffic-baseline-sql.test.mjs
// 20261231200024_traffic_baseline.sql on PGlite: the shape rollup runs before the visitor map is deleted (pilot
// sites only), bot counts land as 'bot:<class>' without touching the burst number on the dashboard, and the model
// input reads visits from the daily totals with the shape beside them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';

const migration = (file) => readFileSync(new URL(`../../supabase/migrations/${file}`, import.meta.url), 'utf8');
const PILOT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

async function db() {
  const pg = new PGlite();
  await pg.exec(`
    SET TIME ZONE 'UTC';
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
    CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid NOT NULL, domain text);
    CREATE TABLE public.tracking_sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid, started_at timestamptz,
      referrer text, utm_source text, utm_medium text, page_views integer, duration_seconds integer, device_type text);
    CREATE TABLE public.gsc_data (site_id uuid, period_start date, period_end date, dimension text, value text, clicks integer);
    CREATE TABLE public.ai_bot_traffic (site_id uuid, source text, detected_at timestamptz);
    ${migration('20261030000001_aggregate_measurement.sql')}
    ${migration('20261107000001_aggregate_bursts_and_engagement.sql')}
    -- Site days (20261231200012/14), reduced to what this migration reads.
    ALTER TABLE public.sites ADD COLUMN timezone text NOT NULL DEFAULT 'UTC';
    CREATE FUNCTION public.site_day(p_site_id uuid, p_ts timestamptz) RETURNS date LANGUAGE sql STABLE AS
      $$ SELECT (p_ts AT TIME ZONE coalesce((SELECT timezone FROM public.sites WHERE id = p_site_id), 'UTC'))::date $$;
    CREATE TABLE public.aggregate_site_salts (site_id uuid NOT NULL, day date NOT NULL, tz text NOT NULL, salt text NOT NULL,
      PRIMARY KEY (site_id, day));
    ALTER TABLE public.aggregate_visitors ADD COLUMN utc_salt boolean NOT NULL DEFAULT true;
    ${migration('20261231200024_traffic_baseline.sql')}
    INSERT INTO sites VALUES ('${PILOT}', gen_random_uuid(), 'https://www.pilot.test/'), ('${OTHER}', gen_random_uuid(), 'other.test');
    INSERT INTO traffic_baseline_pilot_sites (site_id) VALUES ('${PILOT}');
  `);
  return pg;
}
const q = async (pg, sql) => (await pg.query(sql)).rows;

test('segment twin: same answers as the TypeScript model', async () => {
  const pg = await db();
  const rows = await q(pg, `SELECT traffic_segment('www.google.se', '', '') a, traffic_segment('blog.example', '', '') b,
    traffic_segment('', 'news', 'Newsletter') c, traffic_segment('www.google.se', 'ads', 'cpc') d, traffic_segment('', '', '') e,
    traffic_referrer_host('https://WWW.Example.org/x?y') f, traffic_referrer_host('') g`);
  assert.deepEqual(rows[0], { a: 'search', b: 'referral', c: 'email', d: 'campaign', e: 'direct', f: 'example.org', g: '' });
});

test('retention rolls the ended day up for pilot sites, then deletes the visitor map', async () => {
  const pg = await db();
  const ins = (site, hash, ref, pv, ms, startMin, lastMin, dev = 'desktop', entry = '/') => `
    INSERT INTO aggregate_visitors (site_id, day, visitor_hash, visit_started_at, last_seen_at, referrer_domain, device,
      entry_path, visit_pageviews, visit_engaged, visit_engagement_ms)
    VALUES ('${site}', current_date - 1, '${hash}', (current_date - 1)::timestamptz + interval '${startMin} minutes',
      (current_date - 1)::timestamptz + interval '${lastMin} minutes', '${ref}', '${dev}', '${entry}', ${pv}, ${pv >= 2 || ms >= 10000}, ${ms});`;
  await pg.exec([
    ins(PILOT, 'h1', '', 1, 0, 60, 60),
    ins(PILOT, 'h2', '', 1, 0, 61, 61),
    ins(PILOT, 'h3', '', 3, 25000, 600, 640, 'mobile', '/b'),
    ins(PILOT, 'h4', 'www.google.com', 1, 4000, 700, 700),
    ins(OTHER, 'h5', '', 1, 0, 60, 60),
  ].join('\n'));
  await pg.exec(`SELECT aggregate_retention()`);

  assert.equal((await q(pg, `SELECT count(*)::int n FROM aggregate_visitors`))[0].n, 0, 'hashes deleted');
  const shapes = await q(pg, `SELECT site_id, segment, visits, single_pageview_visits, pv2plus_visits, top_entry_share,
    entry_paths, engaged_visits, engagement_measured_visits, zero_duration_visits, device_counts, hour_counts
    FROM aggregate_shape_daily ORDER BY segment`);
  assert.equal(shapes.length, 2, 'pilot only, one row per segment');
  const direct = shapes.find((r) => r.segment === 'direct');
  assert.equal(direct.site_id, PILOT);
  assert.equal(direct.visits, 3);
  assert.equal(direct.single_pageview_visits, 2);
  assert.equal(direct.pv2plus_visits, 1);
  assert.ok(Math.abs(direct.top_entry_share - 2 / 3) < 1e-6);
  assert.equal(direct.entry_paths, 2);
  assert.equal(direct.engaged_visits, 1);
  assert.equal(direct.engagement_measured_visits, 1);
  assert.equal(direct.zero_duration_visits, 2);
  assert.deepEqual(direct.device_counts, { desktop: 2, mobile: 1 });
  assert.equal(direct.hour_counts.length, 24);
  assert.equal(direct.hour_counts[1], 2);
  assert.equal(direct.hour_counts[10], 1);
  assert.equal(shapes.find((r) => r.segment === 'search').visits, 1);
});

test('a failing rollup never keeps the hashes', async () => {
  const pg = await db();
  await pg.exec(`
    INSERT INTO aggregate_visitors (site_id, day, visitor_hash, visit_started_at, last_seen_at)
    VALUES ('${PILOT}', current_date - 1, 'h', now() - interval '1 day', now() - interval '1 day');
    CREATE OR REPLACE FUNCTION public.rollup_shape(p_stream text, p_day date, p_site_id uuid DEFAULT NULL)
    RETURNS integer LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$;
    SELECT aggregate_retention();`);
  assert.equal((await q(pg, `SELECT count(*)::int n FROM aggregate_visitors`))[0].n, 0);
});

test('sessions stream: own-host referrers are direct, missing duration is not measured', async () => {
  const pg = await db();
  await pg.exec(`
    INSERT INTO tracking_sessions (site_id, started_at, referrer, page_views, duration_seconds, device_type) VALUES
      ('${PILOT}', (current_date - 3)::timestamptz + interval '5 hours', 'https://pilot.test/a', 1, 0, 'desktop'),
      ('${PILOT}', (current_date - 3)::timestamptz + interval '6 hours', 'https://news.example/x', 2, 40, 'mobile'),
      ('${PILOT}', (current_date - 3)::timestamptz + interval '7 hours', NULL, 1, NULL, NULL);
    SELECT rollup_sessions_shape_range('${PILOT}', current_date - 5, current_date - 1);`);
  const rows = await q(pg, `SELECT segment, visits, engagement_measured_visits, zero_duration_visits, top_entry_share
    FROM aggregate_shape_daily WHERE stream = 'sessions' ORDER BY segment`);
  assert.deepEqual(rows.map((r) => [r.segment, r.visits, r.engagement_measured_visits, r.zero_duration_visits, r.top_entry_share]),
    [['direct', 2, 1, 1, null], ['referral', 1, 1, 0, null]]);
});

test('bot counts are per class, validated, and kept out of filtered_hits', async () => {
  const pg = await db();
  await pg.exec(`
    SELECT count_aggregate_bot('${PILOT}', 'training_crawler');
    SELECT count_aggregate_bot('${PILOT}', 'training_crawler');
    SELECT count_aggregate_bot('${PILOT}', 'generic_bot');
    INSERT INTO aggregate_filtered_daily (site_id, day, reason, hits) VALUES ('${PILOT}', current_date, 'burst', 4);`);
  assert.equal((await q(pg, `SELECT count_aggregate_bot('${PILOT}', 'Bad Class') ok`))[0].ok, false);
  const rows = await q(pg, `SELECT reason, hits FROM aggregate_filtered_daily ORDER BY reason`);
  assert.deepEqual(rows.map((r) => [r.reason, r.hits]), [['bot:generic_bot', 1], ['bot:training_crawler', 2], ['burst', 4]]);
  await assert.rejects(pg.exec(`INSERT INTO aggregate_filtered_daily (site_id, day, reason, hits) VALUES ('${PILOT}', current_date, 'gpc', 1)`));
  assert.match(migration('20261231200017_measurement_gaps.sql'), /aggregate_filtered_daily\s+WHERE[^)]*reason = 'burst'/);
});

test('model input: visits from daily totals, referrers for referral, shape beside them', async () => {
  const pg = await db();
  await pg.exec(`
    INSERT INTO aggregate_sources_daily (site_id, day, referrer_domain, utm_source, utm_medium, utm_campaign, device, visits, visitors) VALUES
      ('${PILOT}', current_date - 2, '', '', '', '', 'desktop', 30, 30),
      ('${PILOT}', current_date - 2, '', '', '', '', 'mobile', 10, 10),
      ('${PILOT}', current_date - 2, 'a.example', '', '', '', 'desktop', 5, 5),
      ('${PILOT}', current_date - 2, 'b.example', '', '', '', 'desktop', 2, 2);
    INSERT INTO aggregate_shape_daily (site_id, day, stream, segment, visits, single_pageview_visits, pv2plus_visits,
      hour_counts, engaged_visits, engagement_measured_visits, engagement_ms, zero_duration_visits, device_counts)
    VALUES ('${PILOT}', current_date - 2, 'aggregate', 'direct', 35, 20, 15, array_fill(0, ARRAY[24]), 10, 30, 1000, 3, '{"desktop":35}');`);
  const [{ r }] = await q(pg, `SELECT traffic_baseline_inputs('${PILOT}', 'aggregate', current_date - 7, current_date - 1) r`);
  const direct = r.find((x) => x.segment === 'direct');
  const referral = r.find((x) => x.segment === 'referral');
  assert.equal(direct.visits, 40);
  assert.equal(direct.shape.visits, 35);
  assert.equal(direct.shape.topEntryShare, null);
  assert.equal(direct.referrers, null);
  assert.deepEqual(referral.referrers, { 'a.example': 5, 'b.example': 2 });
  assert.equal(referral.shape, null);
});

test('support: GSC rise needs a covering pair of periods; server logs are null when never sent', async () => {
  const pg = await db();
  await pg.exec(`
    INSERT INTO gsc_data VALUES
      ('${PILOT}', current_date - 60, current_date - 31, 'page', '/a', 100),
      ('${PILOT}', current_date - 30, current_date - 1, 'page', '/a', 130);`);
  const [{ r }] = await q(pg, `SELECT traffic_baseline_support('${PILOT}', current_date - 40, current_date - 1) r`);
  const last = r[r.length - 1];
  assert.equal(last.gsc_rise, true);
  assert.equal(last.server_log_hits, null);
  assert.equal(r[0].gsc_rise, null, 'no previous period for the first one');
});

test('site days: bot counts and session days follow the site time zone', async () => {
  const pg = await db();
  await pg.exec(`UPDATE sites SET timezone = 'Europe/Stockholm' WHERE id = '${PILOT}';
    SELECT count_aggregate_bot('${PILOT}', 'training_crawler', '2026-12-10 23:30+00');
    INSERT INTO tracking_sessions (site_id, started_at, referrer, page_views, duration_seconds)
      VALUES ('${PILOT}', '2026-12-10 23:30+00', '', 1, 5);`);
  assert.deepEqual((await q(pg, `SELECT day::text FROM aggregate_filtered_daily`)).map((r) => r.day), ['2026-12-11']);
  const out = (await q(pg, `SELECT traffic_baseline_inputs('${PILOT}', 'sessions', '2026-12-10', '2026-12-11') j`))[0].j;
  assert.deepEqual(out.map((r) => r.day), ['2026-12-11']);
});
