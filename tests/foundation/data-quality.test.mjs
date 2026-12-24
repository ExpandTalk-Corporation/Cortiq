// get_data_quality(): incomplete periods per series (spec 2026-12-16-measurement-intelligence-design.md §10, §16).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { intelDb, asUser, OWNER, OTHER, S1 } from './measurement-intel-fixture.mjs';

const TZ = 'Europe/Stockholm';
async function db() {
  const pg = await intelDb();
  // The fixture may stop at an earlier migration; this one is idempotent.
  await pg.exec(readFileSync(new URL('../../supabase/migrations/20261231200052_data_quality.sql', import.meta.url), 'utf8'));
  await pg.query('UPDATE public.sites SET timezone = $2 WHERE id = $1', [S1, TZ]);
  return pg;
}
const day = async (pg, n) => (await pg.query(`SELECT ((now() AT TIME ZONE '${TZ}')::date - $1::int)::text AS d`, [n])).rows[0].d;
const quality = (pg, from, to, series = ['page_views'], user = OWNER) => asUser(pg, user, async () => (await pg.query(
  `SELECT series, day_from::text, day_to::text, days, status, basis, coverage FROM public.get_data_quality($1, $2::date, $3::date, $4::text[])`,
  [S1, from, to, series])).rows);
const view = (pg, d) => pg.query('INSERT INTO public.page_views (site_id, viewed_at) VALUES ($1, $2::timestamptz)', [S1, `${d} 12:00:00 ${TZ}`]);

test('gaps are merged per state; measured days and today are never listed', async () => {
  const pg = await db();
  const d = []; for (let n = 0; n <= 9; n++) d[n] = await day(pg, n);
  await view(pg, d[7]); await view(pg, d[4]);
  const rows = await quality(pg, d[9], d[0]);
  const gap = (from, to, days, coverage) => ({ series: 'page_views', day_from: from, day_to: to, days, status: 'missing', basis: 'coverage', coverage });
  assert.deepEqual(rows, [gap(d[9], d[8], 2, 'not_measured'), gap(d[6], d[5], 2, 'unknown'), gap(d[3], d[1], 3, 'unknown')]);
  assert.deepEqual(await quality(pg, d[0], d[0]), [], 'today alone');
  assert.deepEqual(await quality(pg, d[9], d[0], ['page_views'], OTHER), [], 'another account sees nothing');
});

test('a range over 400 days is one gap, and bad input raises', async () => {
  const pg = await db();
  const [far, d2, d1] = [await day(pg, 700), await day(pg, 2), await day(pg, 1)];
  await view(pg, d1);
  const rows = await quality(pg, far, d1);
  assert.deepEqual(rows.map((r) => [r.day_from, r.day_to, r.days]), [[far, d2, 699]]);
  await assert.rejects(quality(pg, await day(pg, 900), d1), /invalid range/);
  await assert.rejects(quality(pg, d2, d1, []), /between 1 and 6/);
  await assert.rejects(quality(pg, d2, d1, ['campaigns']), /unknown series/);
});

test('stored periods are clipped to the range; a shadow diagnosis stays hidden from the owner', async () => {
  const pg = await db();
  const [d6, d5, d4, d2] = [await day(pg, 6), await day(pg, 5), await day(pg, 4), await day(pg, 2)];
  for (const d of [d6, d5, d4]) await view(pg, d);
  await pg.query(`INSERT INTO public.measurement_quality_periods (site_id, series, day_from, day_to, status, basis, visible_to_owner) VALUES
    ($1, 'page_views', $2::date, $3::date, 'suspected_fault', 'owner_reported', false),
    ($1, 'page_views', $2::date, $3::date, 'suspected_fault', 'diagnosis', false),
    ($1, 'server_hits', $2::date, $3::date, 'partial', 'owner_reported', false)`, [S1, d6, d2]);
  assert.deepEqual(await quality(pg, d5, d4), [
    { series: 'page_views', day_from: d5, day_to: d4, days: 2, status: 'suspected_fault', basis: 'owner_reported', coverage: null }]);
});
