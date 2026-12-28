// tests/foundation/site-timezone-aggregate.test.mjs
// Site timezone phase 2 (migration 20261231200014): consent-free aggregate measurement counts per
// site-local day. For every hit, day key = salt day = visitor-hash day = site_day(site, at), the salt
// and the visitor rows are deleted once that local day has ended, and UTC sites behave as before.
// Spec: docs/superpowers/specs/2026-12-04-site-timezone-design.md §(c).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';
import { visitorHash } from '../../supabase/functions/_shared/aggregate.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const mig = (f) => read(`../../supabase/migrations/${f}`);
const PHASE2 = mig('20261231200014_site_timezone_aggregate.sql');

const STO = '11111111-1111-4111-8111-111111111111';
const UTC = '22222222-2222-4222-8222-222222222222';
const NYC = '33333333-3333-4333-8333-333333333333';
const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const IP = '203.0.113.9';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36';

async function db() {
  const pg = new PGlite();
  await pg.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid NOT NULL, is_active boolean DEFAULT true);
    GRANT SELECT ON public.sites TO authenticated;
    CREATE TABLE public.page_views (site_id uuid, viewed_at timestamptz);
    CREATE TABLE public.cookie_consents (site_id uuid, created_at timestamptz);
    CREATE TABLE public.ai_bot_traffic (site_id uuid, source text, detected_at timestamptz);
    CREATE TABLE public.link_click_counts (site_id uuid, day date, click_count int, updated_at timestamptz);
  `);
  for (const f of ['20261030000001_aggregate_measurement.sql', '20261107000001_aggregate_bursts_and_engagement.sql',
    '20261115000001_pipeline_freshness.sql', '20261202000002_aggregate_never_alert.sql',
    '20261203000002_aggregate_countries.sql', '20261207000004_aggregate_goal_countries.sql',
    '20261231200012_site_timezone.sql']) {
    await pg.exec(mig(f));
  }
  await pg.exec(PHASE2);
  await pg.exec(`
    INSERT INTO public.sites (id, user_id) VALUES ('${STO}', '${OWNER}'), ('${UTC}', '${OWNER}'), ('${NYC}', '${OWNER}');
    UPDATE public.sites SET timezone = 'Europe/Stockholm' WHERE id = '${STO}';
    UPDATE public.sites SET timezone = 'America/New_York' WHERE id = '${NYC}';
  `);
  return pg;
}
const one = async (pg, sql, params = []) => Object.values((await pg.query(sql, params)).rows[0] ?? {})[0];

// What aggregate-hit does: salt for the site's day, hash, then ingest keyed on the returned instant.
async function hit(pg, site, ts, { kind = 'pageview', path = '/', ref = '', goal = null, ms = null, ip = IP } = {}) {
  const s = await one(pg, `SELECT public.aggregate_site_salt($1, $2)`, [site, ts]);
  const hash = await visitorHash(s.salt, site, ip, UA);
  const counted = await one(pg,
    `SELECT public.ingest_aggregate_hit($1, $2, $3, $4, $5, '', '', '', 'desktop', $6, $7, $8, $9::timestamptz)`,
    [site, hash, kind, path, ref, goal, goal ? 'Goal ' + goal : null, ms, s.at]);
  if (kind === 'pageview' && counted) await pg.query(`SELECT public.ingest_aggregate_country($1, 'SE', $2::timestamptz)`, [site, s.at]);
  if (kind === 'goal' && counted) await pg.query(`SELECT public.ingest_aggregate_goal_country($1, 'SE', $2, $3::timestamptz)`, [site, goal, s.at]);
  return { ...s, hash, counted };
}
const rows = async (pg, sql, params = []) => (await pg.query(sql, params)).rows;
const days = (pg, table, site) => rows(pg, `SELECT day::text AS day FROM public.${table} WHERE site_id = $1 ORDER BY day`, [site])
  .then((r) => r.map((x) => x.day));

test('Stockholm 23:30 and 00:30 local: two local days, two salts, no cross-day link', async () => {
  const pg = await db();
  try {
    // December: Stockholm = UTC+1. 22:30Z = 23:30 on the 11th, 23:30Z = 00:30 on the 12th.
    const a = await hit(pg, STO, '2026-12-11 22:30Z');
    const b = await hit(pg, STO, '2026-12-11 23:30Z');
    assert.equal(a.day, '2026-12-11');
    assert.equal(b.day, '2026-12-12');
    assert.notEqual(a.salt, b.salt, 'a new salt for the new local day');
    assert.notEqual(a.hash, b.hash, 'the same visitor cannot be linked across the two days');
    assert.deepEqual(await days(pg, 'aggregate_pages_daily', STO), ['2026-12-11', '2026-12-12']);
    assert.deepEqual(await days(pg, 'aggregate_sources_daily', STO), ['2026-12-11', '2026-12-12']);
    assert.deepEqual(await days(pg, 'aggregate_countries_daily', STO), ['2026-12-11', '2026-12-12']);
    const v = await rows(pg, `SELECT day::text AS day, visitor_hash FROM public.aggregate_visitors WHERE site_id = $1 ORDER BY day`, [STO]);
    assert.deepEqual(v, [{ day: '2026-12-11', visitor_hash: a.hash }, { day: '2026-12-12', visitor_hash: b.hash }],
      'visitor-hash day = salt day = day key');
    const salts = await rows(pg, `SELECT day::text AS day, tz, salt FROM public.aggregate_site_salts WHERE site_id = $1 ORDER BY day`, [STO]);
    assert.deepEqual(salts, [{ day: '2026-12-11', tz: 'Europe/Stockholm', salt: a.salt }, { day: '2026-12-12', tz: 'Europe/Stockholm', salt: b.salt }]);
  } finally { await pg.close(); }
});

test('same visitor at 21:30Z and 22:30Z (same Stockholm day) is one visitor; 22:30Z and 23:30Z are two days', async () => {
  const pg = await db();
  try {
    const x = await hit(pg, STO, '2026-12-11 21:30Z', { path: '/a', ref: 'google.com' });
    const y = await hit(pg, STO, '2026-12-11 22:00Z', { path: '/b' });
    const z = await hit(pg, STO, '2026-12-11 22:30Z', { kind: 'goal', path: '/tack', goal: 'g1' });
    assert.equal(x.hash, y.hash);
    assert.equal(y.hash, z.hash);
    const src = await rows(pg, `SELECT day::text AS day, visitors, visits, engaged_visits FROM public.aggregate_sources_daily WHERE site_id = $1`, [STO]);
    assert.deepEqual(src, [{ day: '2026-12-11', visitors: 1, visits: 1, engaged_visits: 1 }]);
    assert.equal(await one(pg, `SELECT conversions FROM public.aggregate_conversions_daily WHERE site_id = $1 AND referrer_domain = 'google.com'`, [STO]), 1,
      'the goal stays with the visit source on the same local day');
    assert.deepEqual(await days(pg, 'aggregate_goal_countries_daily', STO), ['2026-12-11']);
    // 23:30Z is already the 12th in Stockholm, the same UTC day as above.
    await hit(pg, STO, '2026-12-11 23:30Z', { path: '/a', ref: 'google.com' });
    const byDay = await rows(pg, `SELECT day::text AS day, sum(visitors)::int AS visitors FROM public.aggregate_sources_daily WHERE site_id = $1 GROUP BY day ORDER BY day`, [STO]);
    assert.deepEqual(byDay, [{ day: '2026-12-11', visitors: 1 }, { day: '2026-12-12', visitors: 1 }],
      'counted once on each local day, not linked into one UTC-day visitor');
    // Burst filter keys and counts on the local day too.
    for (let i = 1; i <= 4; i++) await hit(pg, STO, `2026-12-11 23:40:0${i}Z`, { path: '/x', ip: `198.51.100.${i}` });
    assert.deepEqual(await rows(pg, `SELECT day::text AS day, hits FROM public.aggregate_filtered_daily WHERE site_id = $1`, [STO]),
      [{ day: '2026-12-12', hits: 1 }]);
    // Engagement is added to the visit of the same local day.
    await hit(pg, STO, '2026-12-11 23:45Z', { kind: 'engagement', path: '/a', ms: 12000 });
    assert.equal(await one(pg, `SELECT engagement_ms FROM public.aggregate_sources_daily WHERE site_id = $1 AND day = '2026-12-12' AND referrer_domain = 'google.com'`, [STO]).then(Number), 12000);
  } finally { await pg.close(); }
});

test('retention deletes each site\'s salts and visitor rows once its own local day has ended', async () => {
  const pg = await db();
  try {
    await hit(pg, STO, '2026-12-11 12:00Z');
    await hit(pg, UTC, '2026-12-11 12:00Z');
    await hit(pg, NYC, '2026-12-11 12:00Z');
    const left = async () => rows(pg, `
      SELECT s.site_id, s.day::text AS day, (SELECT count(*)::int FROM public.aggregate_visitors v WHERE v.site_id = s.site_id AND v.day = s.day) AS visitors
        FROM public.aggregate_site_salts s ORDER BY s.site_id, s.day`);
    // 23:10Z: Stockholm is on the 12th, UTC and New York still on the 11th.
    await pg.query(`SELECT public.aggregate_retention('2026-12-11 23:10Z')`);
    assert.deepEqual(await left(), [{ site_id: UTC, day: '2026-12-11', visitors: 1 }, { site_id: NYC, day: '2026-12-11', visitors: 1 }]);
    assert.equal(await one(pg, `SELECT count(*)::int FROM public.aggregate_visitors WHERE site_id = $1`, [STO]), 0);
    await pg.query(`SELECT public.aggregate_retention('2026-12-12 00:10Z')`);
    assert.deepEqual(await left(), [{ site_id: NYC, day: '2026-12-11', visitors: 1 }]);
    await pg.query(`SELECT public.aggregate_retention('2026-12-12 04:59Z')`);
    assert.equal((await left()).length, 1, 'New York day 11 runs until 05:00Z');
    await pg.query(`SELECT public.aggregate_retention('2026-12-12 05:00Z')`);
    assert.deepEqual(await left(), []);
    assert.equal(await one(pg, `SELECT count(*)::int FROM public.aggregate_visitors`), 0);
    assert.equal(await one(pg, `SELECT sum(pageviews)::int FROM public.aggregate_pages_daily`), 3, 'daily totals are kept');
  } finally { await pg.close(); }
});

test('UTC site: same days, same salt as the legacy UTC salt, same retention as before', async () => {
  const pg = await db();
  try {
    const legacy = await one(pg, `SELECT public.aggregate_daily_salt('2026-12-11 08:00Z')`);
    const a = await hit(pg, UTC, '2026-12-11 23:59Z');
    assert.equal(a.day, '2026-12-11');
    assert.equal(a.salt, legacy, 'the first site salt of the day is the legacy salt: hashes match across the cut-over');
    const b = await hit(pg, UTC, '2026-12-12 00:01Z');
    assert.equal(b.day, '2026-12-12');
    assert.notEqual(b.salt, a.salt);
    // A legacy caller (no p_now) on the same UTC day lands on the same row as a new caller.
    const old = await one(pg, `SELECT public.ingest_aggregate_hit($1, $2, 'pageview', '/', '', '', '', '', 'desktop', NULL, NULL, NULL)`, [UTC, 'legacyHash']);
    assert.equal(old, true);
    assert.equal(await one(pg, `SELECT day::text FROM public.aggregate_visitors WHERE visitor_hash = 'legacyHash'`),
      await one(pg, `SELECT (now() AT TIME ZONE 'UTC')::date::text`));
    // Retention at 00:30Z the next UTC day: exactly the old rule.
    await pg.query(`SELECT public.aggregate_retention('2026-12-12 00:30Z')`);
    assert.equal(await one(pg, `SELECT count(*)::int FROM public.aggregate_salts WHERE day < '2026-12-12'`), 0, 'legacy UTC salt deleted');
    assert.deepEqual(await days(pg, 'aggregate_site_salts', UTC), ['2026-12-12']);
    // The legacy row above is keyed on the wall-clock UTC day, so leave it out of the fixed-date counts.
    assert.equal(await one(pg, `SELECT count(*)::int FROM public.aggregate_visitors WHERE site_id = $1 AND day < '2026-12-12' AND visitor_hash <> 'legacyHash'`, [UTC]), 0);
    assert.equal(await one(pg, `SELECT count(*)::int FROM public.aggregate_visitors WHERE site_id = $1 AND day = '2026-12-12' AND visitor_hash <> 'legacyHash'`, [UTC]), 1);
    assert.equal(await one(pg, `SELECT visitor_hash FROM public.aggregate_visitors WHERE site_id = $1 AND day = '2026-12-12' AND visitor_hash <> 'legacyHash'`, [UTC]), b.hash);
  } finally { await pg.close(); }
});

test('cut-over: legacy callers keep UTC day = UTC salt day; legacy salts and orphan rows are deleted', async () => {
  const pg = await db();
  try {
    // The old aggregate-hit on a Stockholm site: UTC-day salt, no p_now → UTC-day key.
    assert.equal(await one(pg, `SELECT public.ingest_aggregate_hit($1, 'oldFn', 'pageview', '/', '', '', '', '', 'desktop', NULL, NULL, NULL)`, [STO]), true);
    await pg.query(`SELECT public.ingest_aggregate_country($1, 'SE')`, [STO]);
    await pg.query(`SELECT public.ingest_aggregate_goal_country($1, 'SE', 'g')`, [STO]);
    const utcToday = await one(pg, `SELECT (now() AT TIME ZONE 'UTC')::date::text`);
    for (const t of ['aggregate_visitors', 'aggregate_pages_daily', 'aggregate_countries_daily', 'aggregate_goal_countries_daily']) {
      assert.deepEqual(await days(pg, t, STO), [utcToday], t);
    }
    // Legacy salts from before the switch go when the UTC day ends; a visitor row whose day has no
    // salt of either kind goes at the next run.
    await pg.exec(`INSERT INTO public.aggregate_salts VALUES ('2026-12-10', 'x'), ('2026-12-11', 'y');
                   INSERT INTO public.aggregate_visitors (site_id, day, visitor_hash, visit_started_at, last_seen_at)
                   VALUES ('${UTC}', '2026-12-12', 'orphan', '2026-12-12 00:00Z', '2026-12-12 00:00Z');`);
    await pg.query(`SELECT public.aggregate_retention('2026-12-11 12:00Z')`);
    assert.deepEqual(await rows(pg, `SELECT day::text AS day FROM public.aggregate_salts WHERE day <= '2026-12-11' ORDER BY day`), [{ day: '2026-12-11' }]);
    assert.equal(await one(pg, `SELECT count(*)::int FROM public.aggregate_visitors WHERE visitor_hash = 'orphan'`), 0,
      'a hash never outlives every salt of its day');
  } finally { await pg.close(); }
});

test('cut-over west of UTC: a row hashed with the legacy UTC salt goes when that salt goes, not at the local day end', async () => {
  const pg = await db();
  try {
    // Rows from before the migration and from the old function have utc_salt = true.
    await pg.exec(`INSERT INTO public.aggregate_salts VALUES ('2026-12-11', 'legacy');
                   INSERT INTO public.aggregate_visitors (site_id, day, visitor_hash, visit_started_at, last_seen_at, utc_salt)
                   VALUES ('${NYC}', '2026-12-11', 'oldUtcHash', '2026-12-11 20:00Z', '2026-12-11 20:00Z', true);`);
    // A new-path row for the same New York day (site salt, local day 11th).
    const fresh = await hit(pg, NYC, '2026-12-11 21:00Z');
    assert.equal(fresh.day, '2026-12-11');
    assert.equal(await one(pg, `SELECT utc_salt FROM public.aggregate_visitors WHERE visitor_hash = $1`, [fresh.hash]), false);
    assert.equal(await one(pg, `SELECT public.ingest_aggregate_hit($1, 'oldFnRow', 'pageview', '/', '', '', '', '', 'desktop', NULL, NULL, NULL)`, [NYC]), true);
    assert.equal(await one(pg, `SELECT utc_salt FROM public.aggregate_visitors WHERE visitor_hash = 'oldFnRow'`), true);
    // 00:30Z on the 12th: the UTC day (and its legacy salt) has ended; New York is still on the 11th.
    await pg.query(`SELECT public.aggregate_retention('2026-12-12 00:30Z')`);
    assert.equal(await one(pg, `SELECT count(*)::int FROM public.aggregate_salts WHERE day = '2026-12-11'`), 0);
    assert.equal(await one(pg, `SELECT count(*)::int FROM public.aggregate_visitors WHERE visitor_hash = 'oldUtcHash'`), 0,
      'the legacy-salt hash does not outlive its salt');
    assert.equal(await one(pg, `SELECT count(*)::int FROM public.aggregate_visitors WHERE visitor_hash = $1`, [fresh.hash]), 1,
      'the site-salt row of the running local day stays');
    assert.deepEqual(await days(pg, 'aggregate_site_salts', NYC), ['2026-12-11'], 'the live site salt is not deleted early');
  } finally { await pg.close(); }
});

test('DST: a Stockholm salt lives for the whole local day, 25 h in October and 23 h in March', async () => {
  const pg = await db();
  try {
    const salt = async (ts) => (await one(pg, `SELECT public.aggregate_site_salt($1, $2)`, [STO, ts]));
    // 25 October 2026: clocks go back, the local day runs 2026-10-24 22:00Z .. 2026-10-25 23:00Z.
    const first = await salt('2026-10-24 22:00Z');
    assert.equal(first.day, '2026-10-25');
    assert.equal((await salt('2026-10-25 22:59Z')).salt, first.salt, 'one salt for all 25 hours');
    const next = await salt('2026-10-25 23:00Z');
    assert.equal(next.day, '2026-10-26');
    assert.notEqual(next.salt, first.salt);
    await pg.query(`SELECT public.aggregate_retention('2026-10-25 22:59Z')`);
    assert.deepEqual(await days(pg, 'aggregate_site_salts', STO), ['2026-10-25', '2026-10-26']);
    await pg.query(`SELECT public.aggregate_retention('2026-10-25 23:00Z')`);
    assert.deepEqual(await days(pg, 'aggregate_site_salts', STO), ['2026-10-26']);
    // 29 March 2026: clocks go forward, the local day runs 2026-03-28 23:00Z .. 2026-03-29 22:00Z.
    const spring = await salt('2026-03-28 23:00Z');
    assert.equal(spring.day, '2026-03-29');
    assert.equal((await salt('2026-03-29 21:59Z')).salt, spring.salt);
    assert.equal((await salt('2026-03-29 22:00Z')).day, '2026-03-30');
    await pg.query(`SELECT public.aggregate_retention('2026-03-29 22:00Z')`);
    assert.equal(await one(pg, `SELECT count(*)::int FROM public.aggregate_site_salts WHERE site_id = $1 AND day = '2026-03-29'`, [STO]), 0);
  } finally { await pg.close(); }
});

test('changing the site timezone deletes that site\'s salts and visitor rows at once', async () => {
  const pg = await db();
  try {
    const before = await hit(pg, STO, '2026-12-11 12:00Z');
    await hit(pg, UTC, '2026-12-11 12:00Z');
    await pg.exec(`UPDATE public.sites SET is_active = true WHERE id = '${STO}'`);
    assert.equal(await one(pg, `SELECT count(*)::int FROM public.aggregate_site_salts WHERE site_id = $1`, [STO]), 1, 'other updates keep them');
    await pg.exec(`UPDATE public.sites SET timezone = 'Europe/Helsinki' WHERE id = '${STO}'`);
    assert.equal(await one(pg, `SELECT count(*)::int FROM public.aggregate_site_salts WHERE site_id = $1`, [STO]), 0);
    assert.equal(await one(pg, `SELECT count(*)::int FROM public.aggregate_visitors WHERE site_id = $1`, [STO]), 0);
    assert.equal(await one(pg, `SELECT count(*)::int FROM public.aggregate_site_salts WHERE site_id = $1`, [UTC]), 1, 'other sites untouched');
    const after = await hit(pg, STO, '2026-12-11 12:00Z');
    assert.notEqual(after.salt, before.salt, 'a new salt in the new zone');
    // A salt made for another zone (a hit racing the change) is replaced, never reused, and retention drops it.
    await pg.exec(`UPDATE public.aggregate_site_salts SET tz = 'Europe/Stockholm', salt = 'stale' WHERE site_id = '${STO}'`);
    assert.notEqual((await one(pg, `SELECT public.aggregate_site_salt($1, '2026-12-11 12:00Z')`, [STO])).salt, 'stale');
    await pg.exec(`UPDATE public.aggregate_site_salts SET tz = 'Europe/Stockholm' WHERE site_id = '${STO}'`);
    await pg.query(`SELECT public.aggregate_retention('2026-12-11 12:05Z')`);
    assert.equal(await one(pg, `SELECT count(*)::int FROM public.aggregate_site_salts WHERE site_id = $1`, [STO]), 0);
    assert.equal(await one(pg, `SELECT public.aggregate_site_salt('44444444-4444-4444-8444-444444444444', now())`), null, 'unknown site: no salt');
  } finally { await pg.close(); }
});

test('readers take stored days as local days and never shift them again', async () => {
  const pg = await db();
  try {
    await hit(pg, STO, '2026-12-11 23:30Z'); // local 2026-12-12 00:30
    await pg.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [OWNER]);
    await pg.exec(`SET ROLE authenticated`);
    const sum = async (from, to) => (await one(pg, `SELECT public.get_aggregate_summary($1, $2, $3)`, [STO, from, to])).pageviews;
    assert.equal(await sum('2026-12-12', '2026-12-12'), 1, 'the local day the hit belongs to');
    assert.equal(await sum('2026-12-11', '2026-12-11'), 0, 'not the UTC day');
    await pg.exec(`RESET ROLE`);
    // pipeline_activity: the aggregate day counts as itself and ends at local midnight.
    const act = (await rows(pg, `SELECT pipeline, last_at, days::int FROM public.pipeline_activity('2026-12-11 00:00Z', '2026-12-14 00:00Z') WHERE site_id = $1`, [STO]))[0];
    assert.equal(act.pipeline, 'aggregate');
    assert.equal(act.days, 1);
    assert.equal(act.last_at.toISOString(), '2026-12-12T23:00:00.000Z');
    // A New York hit stored on its local day must not look like "no hit since enabling".
    await pg.exec(`UPDATE public.sites SET aggregate_measurement = true WHERE id = '${NYC}';
                   UPDATE public.sites SET aggregate_enabled_at = '2025-12-11 02:00Z' WHERE id = '${NYC}';
                   INSERT INTO public.aggregate_pages_daily (site_id, day, path, pageviews, entries) VALUES ('${NYC}', '2025-12-10', '/', 1, 1);`);
    await pg.exec(`SET ROLE authenticated`);
    const st = await one(pg, `SELECT public.get_aggregate_install_status($1)`, [NYC]);
    await pg.exec(`RESET ROLE`);
    assert.equal(st.missing, false, 'enabled on local 2025-12-10, hit on local 2025-12-10');
    const open = await rows(pg, `SELECT pipeline FROM public.check_pipeline_freshness('2025-12-12 12:00Z') WHERE site_id = $1`, [NYC]);
    assert.deepEqual(open, [], 'no aggregate_never alert');
  } finally { await pg.close(); }
});

test('privileges, and the migration is re-runnable', async () => {
  const pg = await db();
  try {
    for (const role of ['anon', 'authenticated']) {
      assert.equal(await one(pg, `SELECT has_function_privilege('${role}', 'public.aggregate_site_salt(uuid,timestamptz)', 'EXECUTE')`), false);
      assert.equal(await one(pg, `SELECT has_table_privilege('${role}', 'public.aggregate_site_salts', 'SELECT')`), false);
      assert.equal(await one(pg, `SELECT has_function_privilege('${role}', 'public.aggregate_retention(timestamptz)', 'EXECUTE')`), false);
      assert.equal(await one(pg, `SELECT has_function_privilege('${role}', 'public.ingest_aggregate_hit(uuid,text,text,text,text,text,text,text,text,text,text,numeric,timestamptz)', 'EXECUTE')`), false);
      assert.equal(await one(pg, `SELECT has_function_privilege('${role}', 'public.ingest_aggregate_country(uuid,text,timestamptz)', 'EXECUTE')`), false);
      assert.equal(await one(pg, `SELECT has_function_privilege('${role}', 'public.ingest_aggregate_goal_country(uuid,text,text,timestamptz)', 'EXECUTE')`), false);
    }
    assert.equal(await one(pg, `SELECT has_function_privilege('service_role', 'public.aggregate_site_salt(uuid,timestamptz)', 'EXECUTE')`), true);
    assert.equal(await one(pg, `SELECT has_function_privilege('authenticated', 'public.get_measurement_health(uuid,timestamptz)', 'EXECUTE')`), true);
    assert.equal(await one(pg, `SELECT has_function_privilege('anon', 'public.get_aggregate_install_status(uuid)', 'EXECUTE')`), false);
    await hit(pg, STO, '2026-12-11 12:00Z');
    await pg.exec(PHASE2);
    assert.equal(await one(pg, `SELECT count(*)::int FROM public.aggregate_site_salts`), 1, 're-running keeps today\'s salt');
  } finally { await pg.close(); }
});

test('the existing aggregate fixture passes unchanged on top of phase 2 (UTC sites)', async () => {
  const pg = new PGlite();
  const fixture = read('./aggregate-measurement.sql').replace(
    /^\\ir \.\.\/\.\.\/supabase\/migrations\/20261107000001_aggregate_bursts_and_engagement\.sql$/m,
    (line) => `${line}\nSET check_function_bodies = off;\nCREATE TABLE public.link_click_counts (site_id uuid, day date);\n` +
      ['20261115000001_pipeline_freshness.sql', '20261202000002_aggregate_never_alert.sql', '20261203000002_aggregate_countries.sql',
        '20261207000004_aggregate_goal_countries.sql', '20261231200012_site_timezone.sql', '20261231200014_site_timezone_aggregate.sql']
        .map((f) => `\\ir ../../supabase/migrations/${f}`).join('\n'));
  assert.match(fixture, /20261231200014/);
  try {
    await assert.doesNotReject(pg.exec(fixture.replace(/^\\ir \.\.\/\.\.\/supabase\/migrations\/(\S+)$/gm, (_, f) => mig(f))));
  } finally { await pg.close(); }
});
