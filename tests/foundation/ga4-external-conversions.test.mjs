// external_conversions_daily (spec 2026-12-16 §4): re-import replaces the run's day range, rows outside it are
// ignored, masked duplicates are summed, conversion_events refuses ga4_import, owners read only their own rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';
import { asUser, OWNER, OTHER, S1, S2 } from './measurement-fixture.mjs';

const MIG = new URL('../../supabase/migrations/', import.meta.url);
const FILES = ['_ga4_external_conversions.sql', '_ga4_run_contract.sql']
  .map((s) => readdirSync(MIG).find((f) => f.endsWith(s)));

async function db() {
  const pg = new PGlite();
  await pg.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid NOT NULL);
    CREATE TABLE public.gdpr_settings (site_id uuid, data_retention_days integer);
    CREATE TABLE public.conversion_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid, event_type text, created_at timestamptz DEFAULT now());
    INSERT INTO public.sites VALUES ('${S1}', '${OWNER}'), ('${S2}', '${OTHER}');
    GRANT USAGE ON SCHEMA auth TO authenticated; GRANT SELECT ON public.sites TO authenticated;
  `);
  for (const f of FILES) {
    assert.ok(f, 'migration exists');
    await pg.exec(readFileSync(new URL(f, MIG), 'utf8'));
  }
  return pg;
}

async function run(pg, site, from, to) {
  const r = await pg.query(`INSERT INTO public.external_import_runs (site_id, source, date_from, date_to)
    VALUES ($1, 'ga4', $2, $3) RETURNING id`, [site, from, to]);
  return r.rows[0].id;
}
const row = (day, conversions, extra = {}) => ({
  day, event_name: 'generate_lead', source_medium: 'google / organic', device: 'desktop', page_path: '/contact',
  conversions, event_count: conversions, ...extra,
});
async function replace(pg, runId, rows, status = 'ok', through = null) {
  return (await pg.query(`SELECT public.replace_external_conversions($1, $2::jsonb, $3, $4::date) AS n`,
    [runId, JSON.stringify(rows), status, through])).rows[0].n;
}
async function days(pg, site = S1) {
  return (await pg.query(`SELECT to_char(day, 'YYYY-MM-DD') AS day, conversions::int AS c
    FROM public.external_conversions_daily WHERE site_id = $1 ORDER BY day`, [site])).rows;
}
async function runAt(pg, site, from, to, ago) {   // a run that started `ago` before now
  const r = await pg.query(`INSERT INTO public.external_import_runs (site_id, source, date_from, date_to, started_at)
    VALUES ($1, 'ga4', $2, $3, now() - $4::interval) RETURNING id`, [site, from, to, ago]);
  return r.rows[0].id;
}
const runRow = async (pg, id) => (await pg.query(`SELECT status, rows, skipped_days,
  to_char(complete_through, 'YYYY-MM-DD') AS through FROM public.external_import_runs WHERE id = $1`, [id])).rows[0];
const coverage = (pg, from, to, user = OWNER) => asUser(pg, user, async () => (await pg.query(
  `SELECT day::text, coverage FROM public.get_import_coverage($1, 'ga4', $2::date, $3::date)`, [S1, from, to])).rows);

test('re-importing the same range replaces it, never adds', async () => {
  const pg = await db();
  await replace(pg, await run(pg, S1, '2026-10-01', '2026-10-02'), [row('2026-10-01', 3), row('2026-10-02', 4)]);
  await replace(pg, await run(pg, S1, '2026-10-01', '2026-10-02'), [row('2026-10-01', 5)]);
  assert.deepEqual(await days(pg), [{ day: '2026-10-01', c: 5 }]);
});

test('an overlapping range only replaces its own days', async () => {
  const pg = await db();
  await replace(pg, await run(pg, S1, '2026-10-01', '2026-10-07'),
    ['01', '02', '03', '04', '05', '06', '07'].map((d) => row(`2026-10-${d}`, 2)));
  await replace(pg, await run(pg, S1, '2026-10-05', '2026-10-11'), [row('2026-10-05', 9), row('2026-10-11', 1)]);
  assert.deepEqual(await days(pg), [
    { day: '2026-10-01', c: 2 }, { day: '2026-10-02', c: 2 }, { day: '2026-10-03', c: 2 }, { day: '2026-10-04', c: 2 },
    { day: '2026-10-05', c: 9 }, { day: '2026-10-11', c: 1 },
  ]);
});

test('rows outside the run range are ignored and equal keys are summed', async () => {
  const pg = await db();
  const id = await run(pg, S1, '2026-10-01', '2026-10-01');
  const n = await replace(pg, id, [row('2026-10-01', 2), row('2026-10-01', 3), row('2026-09-30', 7)], 'truncated', '2026-10-01');
  assert.equal(n, 1);
  assert.deepEqual(await days(pg), [{ day: '2026-10-01', c: 5 }]);
  const r = (await pg.query(`SELECT status, rows, finished_at IS NOT NULL AS done FROM public.external_import_runs WHERE id = $1`, [id])).rows[0];
  assert.deepEqual(r, { status: 'truncated', rows: 1, done: true });
});

test('a truncated run only replaces the days it read completely', async () => {
  const pg = await db();
  const week = ['01', '02', '03', '04', '05', '06', '07'].map((d) => `2026-10-${d}`);
  await replace(pg, await run(pg, S1, week[0], week[6]), week.map((d) => row(d, 2)));
  // GA4 stopped partway through 10-04: rows for 01..04 arrived, 04 is partial.
  await replace(pg, await run(pg, S1, week[0], week[6]), week.slice(0, 4).map((d) => row(d, 9)), 'truncated', week[2]);
  assert.deepEqual((await days(pg)).map((d) => d.c), [9, 9, 9, 2, 2, 2, 2]);
});

test('a truncated run with no complete day changes nothing', async () => {
  const pg = await db();
  await replace(pg, await run(pg, S1, '2026-10-01', '2026-10-02'), [row('2026-10-01', 2), row('2026-10-02', 2)]);
  const n = await replace(pg, await run(pg, S1, '2026-10-01', '2026-10-02'), [row('2026-10-01', 9)], 'truncated', '2026-09-30');
  assert.equal(n, 0);
  assert.deepEqual((await days(pg)).map((d) => d.c), [2, 2]);
});

test('a finished run cannot be replayed and the status is validated', async () => {
  const pg = await db();
  const id = await run(pg, S1, '2026-10-01', '2026-10-01');
  await replace(pg, id, [row('2026-10-01', 1)]);
  await assert.rejects(replace(pg, id, [row('2026-10-01', 8)]), /not running/);
  await assert.rejects(replace(pg, await run(pg, S1, '2026-10-01', '2026-10-01'), [], 'failed'), /invalid status/);
});

test('conversion_events refuses ga4_import rows', async () => {
  const pg = await db();
  await assert.rejects(pg.query(`INSERT INTO public.conversion_events (site_id, event_type) VALUES ($1, 'ga4_import')`, [S1]),
    /conversion_events_not_ga4_import/);
  await pg.query(`INSERT INTO public.conversion_events (site_id, event_type) VALUES ($1, 'form_submission')`, [S1]);
});

test('owners read only their own rows; signed-in users cannot write or call the RPC', async () => {
  const pg = await db();
  await replace(pg, await run(pg, S1, '2026-10-01', '2026-10-01'), [row('2026-10-01', 1)]);
  await asUser(pg, OWNER, async () => {
    assert.equal((await pg.query(`SELECT count(*)::int AS n FROM public.external_conversions_daily`)).rows[0].n, 1);
    assert.equal((await pg.query(`SELECT count(*)::int AS n FROM public.external_import_runs`)).rows[0].n, 1);
    await assert.rejects(pg.query(`INSERT INTO public.external_import_runs (site_id, source, date_from, date_to) VALUES ('${S1}', 'ga4', '2026-10-01', '2026-10-01')`));
    await assert.rejects(pg.query(`SELECT public.replace_external_conversions(gen_random_uuid(), '[]', 'ok')`));
  });
  await asUser(pg, OTHER, async () => {
    assert.equal((await pg.query(`SELECT count(*)::int AS n FROM public.external_conversions_daily`)).rows[0].n, 0);
    assert.equal((await pg.query(`SELECT count(*)::int AS n FROM public.external_import_runs`)).rows[0].n, 0);
  });
});

test('retention trims by the site cutoff, keeps runs 400 days and times out stuck runs', async () => {
  const pg = await db();
  await pg.query(`INSERT INTO public.gdpr_settings VALUES ($1, 30)`, [S1]);
  const old = (await pg.query(`SELECT (now() - interval '40 days')::date::text AS d`)).rows[0].d;
  const recent = (await pg.query(`SELECT (now() - interval '5 days')::date::text AS d`)).rows[0].d;
  await replace(pg, await run(pg, S1, old, recent), [row(old, 1), row(recent, 1)]);
  await replace(pg, await run(pg, S2, old, old), [row(old, 1)]);           // S2: default 365 days, kept
  const ancient = await run(pg, S1, recent, recent);   // before `stuck`: one running run per site and source
  await pg.query(`UPDATE public.external_import_runs SET started_at = now() - interval '401 days', status = 'ok' WHERE id = $1`, [ancient]);
  const stuck = await run(pg, S1, recent, recent);
  await pg.query(`UPDATE public.external_import_runs SET started_at = now() - interval '2 hours' WHERE id = $1`, [stuck]);

  const r = (await pg.query(`SELECT public.measurement_intel_retention() AS r`)).rows[0].r;
  assert.equal(r.external_conversions_daily, 1);
  assert.equal(r.external_import_runs, 1);
  assert.equal(r.runs_timed_out, 1);
  assert.deepEqual((await days(pg)).map((d) => d.day), [recent]);
  assert.equal((await days(pg, S2)).length, 1);
  assert.equal((await pg.query(`SELECT status FROM public.external_import_runs WHERE id = $1`, [stuck])).rows[0].status, 'failed');
});

test('a truncated run without p_through is refused', async () => {
  const pg = await db();
  const id = await run(pg, S1, '2026-10-01', '2026-10-02');
  await assert.rejects(replace(pg, id, [row('2026-10-01', 1)], 'truncated'), /needs p_through/);
});

test('a truncated run with nothing complete deletes nothing and covers nothing', async () => {
  const pg = await db();
  await replace(pg, await run(pg, S1, '2026-10-01', '2026-10-02'), [row('2026-10-01', 3), row('2026-10-02', 4)]);
  const id = await run(pg, S1, '2026-10-01', '2026-10-02');
  assert.equal(await replace(pg, id, [], 'truncated', '2026-09-30'), 0);
  assert.deepEqual(await days(pg), [{ day: '2026-10-01', c: 3 }, { day: '2026-10-02', c: 4 }]);
  assert.deepEqual(await runRow(pg, id), { status: 'truncated', rows: 0, skipped_days: 0, through: null });
});

test('only one running import per site and source', async () => {
  const pg = await db();
  await run(pg, S1, '2026-10-01', '2026-10-02');
  await assert.rejects(run(pg, S1, '2026-10-03', '2026-10-04'), /external_import_runs_one_running/);
  await run(pg, S2, '2026-10-01', '2026-10-02');   // another site is independent
});

test('an older run never overwrites days a newer run finished', async () => {
  const pg = await db();
  const newer = await run(pg, S1, '2026-10-01', '2026-10-03');
  await replace(pg, newer, [row('2026-10-01', 5), row('2026-10-02', 5), row('2026-10-03', 5)]);
  const older = await runAt(pg, S1, '2026-10-01', '2026-10-03', '10 minutes');
  assert.equal(await replace(pg, older, [row('2026-10-01', 1), row('2026-10-02', 1), row('2026-10-03', 1)]), 0);
  assert.deepEqual((await days(pg)).map((d) => d.c), [5, 5, 5]);
  assert.deepEqual(await runRow(pg, older), { status: 'superseded', rows: 0, skipped_days: 3, through: '2026-10-03' });
});

test('a partly overlapping older run writes only the days no newer run covers', async () => {
  const pg = await db();
  const newer = await run(pg, S1, '2026-10-02', '2026-10-03');
  await replace(pg, newer, [row('2026-10-02', 5)]);   // 10-03 has no conversions: covered all the same
  const older = await runAt(pg, S1, '2026-10-01', '2026-10-04', '10 minutes');
  await replace(pg, older, ['01', '02', '03', '04'].map((d) => row(`2026-10-${d}`, 1)));
  assert.deepEqual(await days(pg), [
    { day: '2026-10-01', c: 1 }, { day: '2026-10-02', c: 5 }, { day: '2026-10-04', c: 1 },
  ]);
  assert.deepEqual(await runRow(pg, older), { status: 'ok', rows: 2, skipped_days: 2, through: '2026-10-04' });
});

test('import coverage follows complete_through; failed runs and other users see unknown', async () => {
  const pg = await db();
  await replace(pg, await run(pg, S1, '2026-10-01', '2026-10-04'), [row('2026-10-01', 1)], 'truncated', '2026-10-02');
  const failed = await run(pg, S1, '2026-10-05', '2026-10-06');
  await pg.query(`UPDATE public.external_import_runs SET status = 'failed' WHERE id = $1`, [failed]);
  assert.deepEqual(await coverage(pg, '2026-10-01', '2026-10-06'), [
    { day: '2026-10-01', coverage: 'measured' }, { day: '2026-10-02', coverage: 'measured' },
    { day: '2026-10-03', coverage: 'unknown' }, { day: '2026-10-04', coverage: 'unknown' },
    { day: '2026-10-05', coverage: 'unknown' }, { day: '2026-10-06', coverage: 'unknown' },
  ]);
  assert.ok((await coverage(pg, '2026-10-01', '2026-10-02', OTHER)).every((r) => r.coverage === 'unknown'));
  await assert.rejects(coverage(pg, '2026-10-02', '2026-10-01'), /invalid range/);
  await assert.rejects(coverage(pg, '2025-01-01', '2026-10-01'), /invalid range/);
});

test('an ok run is complete through its date_to', async () => {
  const pg = await db();
  const id = await run(pg, S1, '2026-10-01', '2026-10-02');
  await replace(pg, id, [row('2026-10-01', 1)]);
  assert.equal((await runRow(pg, id)).through, '2026-10-02');
});
