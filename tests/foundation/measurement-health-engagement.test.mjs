// Aggregate engagement time check (P0 2026-12-07): a site with aggregate measurement and enough visits but no
// engagement time is a suspected measurement fault, confirmed only when the home page shows a tracker < 5.5.9.
// Below 50 visits in 7 days nothing is judged. Sites without aggregate measurement get no check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { measurementDb, asUser, S1, OWNER } from './measurement-fixture.mjs';

const NOW = '2026-12-07T12:00:00Z';
const check = async (pg) => {
  const h = await asUser(pg, OWNER, async () =>
    (await pg.query(`SELECT public.get_measurement_health($1, $2) AS h`, [S1, NOW])).rows[0].h);
  return h.checks.find((c) => c.key === 'aggregate_engagement') ?? null;
};
const day = (n) => new Date(Date.parse(NOW) - n * 86_400_000).toISOString().slice(0, 10);
const addDays = (pg, from, to, visits, ms) => Promise.all(Array.from({ length: from - to + 1 }, (_, i) =>
  pg.query(`INSERT INTO aggregate_sources_daily (site_id, day, visits, engagement_ms) VALUES ($1, $2, $3, $4)`, [S1, day(from - i), visits, ms])));
const aggregateOn = (pg) => pg.query(`UPDATE sites SET aggregate_measurement = true WHERE id = $1`, [S1]);

test('no check when aggregate measurement is off', async () => {
  const pg = await measurementDb();
  try {
    await addDays(pg, 6, 0, 40, 0);
    assert.equal(await check(pg), null);
  } finally { await pg.close(); }
});

test('fewer than 50 visits in 7 days: unknown, nothing judged', async () => {
  const pg = await measurementDb();
  try {
    await aggregateOn(pg);
    await addDays(pg, 6, 0, 7, 0);
    const c = await check(pg);
    assert.equal(c.status, 'unknown');
    assert.equal(c.evidence.visits_7d, 49);
    assert.equal(c.evidence.min_visits, 50);
    assert.equal(c.evidence.confidence, null);
  } finally { await pg.close(); }
});

test('visits but never any engagement time, version unknown: suspected', async () => {
  const pg = await measurementDb();
  try {
    await aggregateOn(pg);
    await addDays(pg, 30, 0, 40, 0);
    const c = await check(pg);
    assert.equal(c.status, 'warning');
    assert.deepEqual(
      { reason: c.evidence.reason, confidence: c.evidence.confidence, since: c.evidence.measured_since, v: c.evidence.snippet_version },
      { reason: 'never_measured', confidence: 'suspected', since: null, v: null });
    assert.equal(c.evidence.visits_7d, 280);
    assert.equal(c.evidence.engagement_ms_7d, 0);
  } finally { await pg.close(); }
});

test('home page shows a tracker older than 5.5.9: confirmed', async () => {
  const pg = await measurementDb();
  try {
    await aggregateOn(pg);
    await addDays(pg, 6, 0, 40, 0);
    await pg.query(`SELECT public.record_uptime_check($1, NULL, 200, NULL, true, '2026-12-07T11:00:00Z', '5.5.8')`, [S1]);
    const c = await check(pg);
    assert.equal(c.status, 'warning');
    assert.equal(c.evidence.confidence, 'confirmed');
    assert.equal(c.evidence.snippet_version, '5.5.8');
  } finally { await pg.close(); }
});

test('a tracker of 5.5.9 or later on the home page stays suspected (it may not be the aggregate beacon)', async () => {
  const pg = await measurementDb();
  try {
    await aggregateOn(pg);
    await addDays(pg, 6, 0, 40, 0);
    await pg.query(`SELECT public.record_uptime_check($1, NULL, 200, NULL, true, '2026-12-07T11:00:00Z', '5.5.10')`, [S1]);
    assert.equal((await check(pg)).evidence.confidence, 'suspected');
  } finally { await pg.close(); }
});

test('engagement time stopped after it used to arrive: suspected, last day measured kept', async () => {
  const pg = await measurementDb();
  try {
    await aggregateOn(pg);
    await addDays(pg, 20, 10, 40, 60_000);
    await addDays(pg, 9, 0, 40, 0);
    const c = await check(pg);
    assert.equal(c.status, 'warning');
    assert.equal(c.evidence.reason, 'stopped');
    assert.equal(c.evidence.confidence, 'suspected');
    assert.equal(c.evidence.measured_since, day(20));
    assert.equal(c.evidence.last_measured, day(10));
  } finally { await pg.close(); }
});

test('engagement time arrives: ok, measured_since documents when the method changed', async () => {
  const pg = await measurementDb();
  try {
    await aggregateOn(pg);
    await addDays(pg, 30, 3, 40, 0);
    await addDays(pg, 2, 0, 40, 90_000);
    const c = await check(pg);
    assert.equal(c.status, 'ok');
    assert.equal(c.evidence.measured_since, day(2));
    assert.equal(c.evidence.engagement_ms_7d, 270_000);
    assert.equal(c.evidence.confidence, null);
  } finally { await pg.close(); }
});

test('get_aggregate_summary counts the days that carry engagement time', async () => {
  const pg = await measurementDb();
  try {
    await addDays(pg, 6, 2, 40, 0);
    await addDays(pg, 1, 0, 40, 5_000);
    const s = await asUser(pg, OWNER, async () =>
      (await pg.query(`SELECT public.get_aggregate_summary($1, $2, $3) AS s`, [S1, day(6), day(0)])).rows[0].s);
    assert.equal(s.engagement_days, 2);
    assert.equal(s.source_days, 7);
  } finally { await pg.close(); }
});
