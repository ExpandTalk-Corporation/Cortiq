// get_measurement_series(): values per site day and coverage (spec 2026-12-16-measurement-intelligence-design.md
// §7.1, §7.2). Missing data is never 0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { intelDb, asUser, OWNER, OTHER, S1 } from './measurement-intel-fixture.mjs';
import { SERIES, SERIES_KEYS } from '../../supabase/functions/_shared/measurement-intel/series.ts';

const TZ = 'Europe/Stockholm';
async function db() {
  const pg = await intelDb();
  await pg.query(`UPDATE public.sites SET timezone = $2 WHERE id = $1`, [S1, TZ]);
  return pg;
}
/** Local day n days before today in Stockholm, as 'YYYY-MM-DD'. */
const day = async (pg, n) => (await pg.query(
  `SELECT ((now() AT TIME ZONE '${TZ}')::date - $1::int)::text AS d`, [n])).rows[0].d;
/** Local noon of a day, as an instant. */
const noon = (d) => `${d} 12:00:00 ${TZ}`;
const series = (pg, key, from, to, subject = null, user = OWNER) => asUser(pg, user, async () => (await pg.query(
  `SELECT day::text, value::float8 AS value, denominator::float8 AS denominator, coverage
     FROM public.get_measurement_series($1, $2, $3::date, $4::date, $5::jsonb)`,
  [S1, key, from, to, subject === null ? null : JSON.stringify(subject)])).rows);
const pick = (rows, d) => rows.find((r) => r.day === d);

test('unknown series and invalid ranges raise', async () => {
  const pg = await db();
  const d = await day(pg, 3);
  await assert.rejects(series(pg, 'campaigns', d, d), /unknown series/);
  await assert.rejects(series(pg, 'sessions', d, await day(pg, 4)), /invalid range/);
  await assert.rejects(series(pg, 'sessions', await day(pg, 405), d), /invalid range/);   // 402 days
});

test('days are site-local; missing is not zero', async () => {
  const pg = await db();
  const [d10, d6, d5, d4] = [await day(pg, 10), await day(pg, 6), await day(pg, 5), await day(pg, 4)];
  await pg.query(`INSERT INTO public.tracking_sessions (site_id, started_at) VALUES ($1, $2::timestamptz), ($1, $3::timestamptz)`,
    [S1, noon(d10), `${d5}T23:30:00Z`]);                          // 23:30 UTC = 00:30 or 01:30 next local day
  await pg.query(`INSERT INTO public.page_views (site_id, viewed_at) VALUES ($1, $2::timestamptz)`, [S1, noon(d5)]);
  const rows = await series(pg, 'sessions', d6, d4);
  assert.deepEqual(rows.map((r) => r.day), [d6, d5, d4]);
  assert.deepEqual(pick(rows, d4), { day: d4, value: 1, denominator: null, coverage: 'measured' });
  assert.deepEqual(pick(rows, d5), { day: d5, value: 0, denominator: null, coverage: 'measured' }, 'another signal → real zero');
  assert.deepEqual(pick(rows, d6), { day: d6, value: null, denominator: null, coverage: 'unknown' }, 'no signal → unknown');
  const before = await series(pg, 'sessions', await day(pg, 12), await day(pg, 11));
  assert.ok(before.every((r) => r.coverage === 'not_measured' && r.value === null), 'before the first data');
});

test('a down alert covering the whole local day is not measured; a partial one is', async () => {
  const pg = await db();
  const [d12, d8, d7, d6, d5] = [await day(pg, 12), await day(pg, 8), await day(pg, 7), await day(pg, 6), await day(pg, 5)];
  await pg.query(`INSERT INTO public.tracking_sessions (site_id, started_at) VALUES ($1, $2::timestamptz)`, [S1, noon(d12)]);
  for (const d of [d8, d7, d6, d5]) {
    await pg.query(`INSERT INTO public.page_views (site_id, viewed_at) VALUES ($1, $2::timestamptz)`, [S1, noon(d)]);
  }
  await pg.query(`INSERT INTO public.uptime_alerts (site_id, kind, opened_at, resolved_at) VALUES
    ($1, 'down', ($2::date::timestamp AT TIME ZONE '${TZ}') - interval '1 hour', ($3::date::timestamp AT TIME ZONE '${TZ}') + interval '10 minutes'),
    ($1, 'snippet_missing', ($4::date::timestamp AT TIME ZONE '${TZ}') - interval '1 hour', ($4::date::timestamp AT TIME ZONE '${TZ}') + interval '25 hours')`,
    [S1, d8, d6, d5]);
  const rows = await series(pg, 'sessions', d8, d5);
  assert.equal(pick(rows, d8).coverage, 'not_measured');
  assert.equal(pick(rows, d7).coverage, 'not_measured');
  assert.deepEqual(pick(rows, d6), { day: d6, value: 0, denominator: null, coverage: 'measured' }, '10 minutes down');
  assert.deepEqual(pick(rows, d5), { day: d5, value: null, denominator: null, coverage: 'unknown' }, 'snippet gone all day');
});

test('rates return numerator and denominator; forms filter by form_id', async () => {
  const pg = await db();
  const [d4, d3] = [await day(pg, 4), await day(pg, 3)];
  await pg.query(`INSERT INTO public.cookie_consents (site_id, created_at, consent_types) VALUES
    ($1, $2::timestamptz, '{"analytics": true}'), ($1, $2::timestamptz, '{"analytics": false}'), ($1, $2::timestamptz, '{}'),
    ($1, $3::timestamptz, '{"analytics": true}')`, [S1, noon(d3), noon(d4)]);
  await pg.query(`INSERT INTO public.form_sessions (site_id, form_id, started_at, completed_at) VALUES
    ($1, 'contact', $2::timestamptz, $2::timestamptz), ($1, 'contact', $2::timestamptz, NULL),
    ($1, 'newsletter', $2::timestamptz, $2::timestamptz), ($1, 'contact', $3::timestamptz, NULL)`, [S1, noon(d3), noon(d4)]);
  await pg.query(`INSERT INTO public.page_views (site_id, viewed_at) VALUES ($1, $2::timestamptz)`, [S1, noon(d4)]);
  assert.deepEqual(pick(await series(pg, 'analytics_accept_rate', d4, d3), d3), { day: d3, value: 1, denominator: 3, coverage: 'measured' });
  assert.equal(pick(await series(pg, 'consent_choices', d4, d3), d3).value, 3);
  assert.deepEqual(pick(await series(pg, 'form_completion_rate', d4, d3, { form_id: 'contact' }), d3),
    { day: d3, value: 1, denominator: 2, coverage: 'measured' });
  assert.equal(pick(await series(pg, 'form_starts', d4, d3), d3).value, 3);
  assert.equal(pick(await series(pg, 'form_completions', d4, d3, { form_id: 'contact' }), d4).value, 0,
    'd4: a start but no completion, with signals → measured zero');
});

test('goal conversions: one goal, all goals, unknown goal, cookieless mode', async () => {
  const pg = await db();
  const d3 = await day(pg, 3);
  await pg.query(`UPDATE public.sites SET conversion_goals = $2::jsonb WHERE id = $1`, [S1, JSON.stringify([
    { id: 'g1', name: 'lead', type: 'form_submission', selector: '#contact-form, .alt' },
    { id: 'g2', name: 'call', type: 'phone_click', selector: '' },
  ])]);
  await pg.query(`INSERT INTO public.conversion_events (site_id, event_name, element_selector, created_at) VALUES
    ($1, 'lead', NULL, $2::timestamptz), ($1, 'submit', 'form#contact-form.big', $2::timestamptz),
    ($1, 'call', NULL, $2::timestamptz), ($1, 'other', 'div.x', $2::timestamptz)`, [S1, noon(d3)]);
  assert.equal(pick(await series(pg, 'goal_conversions', d3, d3, { goal_id: 'g1' }), d3).value, 2);
  assert.equal(pick(await series(pg, 'goal_conversions', d3, d3), d3).value, 3);
  await assert.rejects(series(pg, 'goal_conversions', d3, d3, { goal_id: 'g9' }), /unknown goal/);
  await pg.query(`UPDATE public.sites SET tracking_mode = 'cookieless' WHERE id = $1`, [S1]);
  const d2 = await day(pg, 2);
  await pg.query(`INSERT INTO public.page_views (site_id, viewed_at) VALUES ($1, $2::timestamptz)`, [S1, noon(d2)]);
  assert.equal(pick(await series(pg, 'goal_conversions', d2, d2), d2).coverage, 'not_measured', 'cookieless records no conversions');
});

test('another user gets no rows; aggregate series follow the method', async () => {
  const pg = await db();
  const [d6, d5, d4] = [await day(pg, 6), await day(pg, 5), await day(pg, 4)];
  await pg.query(`INSERT INTO public.page_views (site_id, viewed_at) VALUES ($1, $2::timestamptz)`, [S1, noon(d5)]);
  assert.deepEqual(await series(pg, 'page_views', d6, d4, null, OTHER), []);

  await pg.query(`INSERT INTO public.aggregate_sources_daily (site_id, day, visits) VALUES ($1, $2, 7), ($1, $3, 9)`, [S1, d6, d4]);
  let rows = await series(pg, 'aggregate_visits', d6, d4);
  assert.ok(rows.every((r) => r.coverage === 'measured' || r.coverage === 'not_measured'));
  assert.equal(pick(rows, d5).coverage, 'not_measured', 'aggregate off and no own data');

  await pg.query(`UPDATE public.sites SET aggregate_measurement = true, aggregate_enabled_at = $2::timestamptz WHERE id = $1`,
    [S1, noon(d5)]);
  rows = await series(pg, 'aggregate_visits', d6, d4);
  assert.equal(pick(rows, d6).value, 7, 'own data is measured');
  assert.equal(pick(rows, d4).value, 9);
  assert.deepEqual(pick(rows, d5), { day: d5, value: null, denominator: null, coverage: 'unknown' },
    'a page view says nothing about the beacon');
  await pg.query(`INSERT INTO public.aggregate_filtered_daily (site_id, day, hits) VALUES ($1, $2, 3)`, [S1, d5]);
  rows = await series(pg, 'aggregate_visits', d6, d4);
  assert.deepEqual(pick(rows, d5), { day: d5, value: 0, denominator: null, coverage: 'measured' }, 'beacon hits, all filtered');
});

test('retention cutoff, inactive sites, today and the future', async () => {
  const pg = await db();
  const [d50, d40, d35, d1] = [await day(pg, 50), await day(pg, 40), await day(pg, 35), await day(pg, 1)];
  const today = await day(pg, 0), tomorrow = await day(pg, -1);
  await pg.query(`INSERT INTO public.gdpr_settings (site_id, data_retention_days) VALUES ($1, 30)`, [S1]);
  await pg.query(`INSERT INTO public.tracking_sessions (site_id, started_at) VALUES ($1, $2::timestamptz)`, [S1, noon(d50)]);
  for (const d of [d40, d1, today]) {
    await pg.query(`INSERT INTO public.page_views (site_id, viewed_at) VALUES ($1, $2::timestamptz)`, [S1, noon(d)]);
  }
  assert.ok((await series(pg, 'sessions', d40, d35)).every((r) => r.coverage === 'not_measured'), 'before the cutoff');
  const recent = await series(pg, 'sessions', d1, tomorrow);
  assert.equal(pick(recent, d1).coverage, 'measured');
  assert.equal(pick(recent, today).coverage, 'unknown', 'today is not closed');
  assert.equal(pick(recent, tomorrow).coverage, 'not_measured');
  await pg.query(`UPDATE public.sites SET is_active = false WHERE id = $1`, [S1]);
  assert.equal(pick(await series(pg, 'sessions', d1, d1), d1).coverage, 'not_measured', 'inactive site');
});

test('coverage asks the series\' own collector', async () => {
  const pg = await db();
  const [d8, d4, d3] = [await day(pg, 8), await day(pg, 4), await day(pg, 3)];
  await pg.query(`UPDATE public.sites SET aggregate_measurement = true, aggregate_enabled_at = $2::timestamptz WHERE id = $1`,
    [S1, noon(d8)]);
  await pg.query(`INSERT INTO public.tracking_sessions (site_id, started_at) VALUES ($1, $2::timestamptz)`, [S1, noon(d8)]);
  await pg.query(`INSERT INTO public.aggregate_sources_daily (site_id, day, visits) VALUES ($1, $2, 4), ($1, $3, 5)`, [S1, d8, d4]);
  await pg.query(`INSERT INTO public.page_views (site_id, viewed_at) VALUES ($1, $2::timestamptz)`, [S1, noon(d3)]);
  assert.equal(pick(await series(pg, 'sessions', d4, d4), d4).coverage, 'unknown', 'tracker silent, beacon active');
  assert.equal(pick(await series(pg, 'aggregate_visits', d4, d4), d4).coverage, 'measured');
  assert.equal(pick(await series(pg, 'aggregate_visits', d3, d3), d3).coverage, 'unknown', 'beacon silent, tracker active');
  assert.deepEqual(pick(await series(pg, 'sessions', d3, d3), d3), { day: d3, value: 0, denominator: null, coverage: 'measured' });
});

test('server hits: only the adapter counts, and a missing snippet does not affect it', async () => {
  const pg = await db();
  const [d9, d5, d4, d3, d2] = [await day(pg, 9), await day(pg, 5), await day(pg, 4), await day(pg, 3), await day(pg, 2)];
  const hit = (d) => pg.query(`INSERT INTO public.ai_bot_traffic (site_id, source, detected_at) VALUES ($1, 'server_log', $2::timestamptz)`, [S1, noon(d)]);
  await hit(d9);
  await pg.query(`INSERT INTO public.page_views (site_id, viewed_at) VALUES ($1, $2::timestamptz)`, [S1, noon(d5)]);
  await hit(d4);
  await hit(d3);
  const allDay = (kind, d) => pg.query(`INSERT INTO public.uptime_alerts (site_id, kind, opened_at, resolved_at) VALUES
    ($1, $2, ($3::date::timestamp AT TIME ZONE '${TZ}') - interval '1 hour', ($3::date::timestamp AT TIME ZONE '${TZ}') + interval '25 hours')`,
    [S1, kind, d]);
  await allDay('snippet_missing', d4);
  await allDay('down', d2);
  const rows = await series(pg, 'server_hits', d5, d2);
  assert.equal(pick(rows, d5).coverage, 'unknown', 'page views say nothing about the adapter');
  assert.deepEqual(pick(rows, d4), { day: d4, value: 1, denominator: null, coverage: 'measured' }, 'snippet gone, adapter fine');
  assert.equal(pick(rows, d3).value, 1);
  assert.equal(pick(rows, d2).coverage, 'not_measured', 'site down all day stops every collector');
});

test('the RPC collector map matches series.ts', () => {
  const m = SQL.match(/v_collector text := CASE([\s\S]*?)END;/)[1];
  for (const [key, def] of Object.entries(SERIES)) {
    const branch = m.split('WHEN').find((b) => b.includes(`'${key}'`));
    const got = branch ? branch.match(/THEN '([a-z_]+)'/)[1] : m.match(/ELSE '([a-z_]+)'/)[1];
    assert.equal(got, def.collector, key);
  }
});

const MIG = new URL('../../supabase/migrations/', import.meta.url);
const SQL = readFileSync(new URL(readdirSync(MIG).filter((f) => f.endsWith('.sql')).sort().reverse().find((f) =>
  readFileSync(new URL(f, MIG), 'utf8').includes('CREATE OR REPLACE FUNCTION public.get_measurement_series')) ?? 'missing', MIG), 'utf8');

test('the RPC follows the site time zone pattern', () => {
  const head = SQL.slice(SQL.indexOf('CREATE OR REPLACE FUNCTION public.get_measurement_series'), SQL.search(/\bAS \$\$/));
  assert.match(head, /SECURITY INVOKER/);
  assert.match(head, /SET "TimeZone" = 'UTC'/);
  assert.match(SQL, /DECLARE\s+v_site_tz text := public\.use_site_timezone\(p_site_id\);/);
  assert.doesNotMatch(SQL.replace(/SET "TimeZone" = 'UTC'/, ''), /'UTC'/, 'no hard-coded UTC day');
});

test('the RPC accepts exactly SERIES_KEYS', () => {
  const list = SQL.match(/p_series NOT IN \(([^)]*)\)/)[1].split(',').map((s) => s.trim().replace(/'/g, ''));
  assert.deepEqual(list.sort(), [...SERIES_KEYS].sort());
});
