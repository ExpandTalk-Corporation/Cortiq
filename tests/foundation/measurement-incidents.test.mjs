// PR 2 migration (spec §7.4, §7.5, §9.2, §10, §14.2, §15): run contract, shadow RLS, quality FK, top forms, cron secret,
// retention. The SQL run contract is checked against the same rules as MemoryStore (Task 5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { intelDb, asUser, ADMIN, OWNER, OTHER, S1, S2 } from './measurement-intel-fixture.mjs';
import { SERIES_KEYS } from '../../supabase/functions/_shared/measurement-intel/series.ts';
import { CAUSES, SUPPORT } from '../../supabase/functions/_shared/measurement-intel/diagnosis.ts';
import { DETECTOR_VERSION, DIAGNOSIS_RULES_VERSION, MI_RUN_CONTRACT, THRESHOLDS as T }
  from '../../supabase/functions/_shared/measurement-intel/thresholds.ts';
import { DETECTOR_SETTLE_HOURS, claimWindow } from '../../supabase/functions/_shared/measurement-intel/run.ts';

const MIG = new URL('../../supabase/migrations/', import.meta.url);
const SQL = readFileSync(new URL(readdirSync(MIG).find((n) => n.endsWith('_measurement_incidents.sql')), MIG), 'utf8');

const NOW = '2026-06-12T00:30:00Z';   // 02:30 in Stockholm: 2026-06-11 has not settled yet
const ids = { inc: '0e000000-0000-4000-8000-000000000001', diag: '0d000000-0000-4000-8000-000000000001',
  an: '0a000000-0000-4000-8000-000000000001' };

const claim = async (pg, now = NOW, limit = 25) => (await pg.query(
  `SELECT run_id, attempts, site_id, day::text AS day, timezone, goal_ids
     FROM public.mi_claim_site_days($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz)`,
  [limit, DETECTOR_VERSION, DIAGNOSIS_RULES_VERSION, MI_RUN_CONTRACT, T.catchUpDays, DETECTOR_SETTLE_HOURS,
    T.staleRunMinutes, T.maxAttempts, now])).rows;
const recover = async (pg, now = NOW) => (await pg.query(
  `SELECT public.mi_recover_stale_runs($1, $2, $3, $4, $5::timestamptz) AS n`,
  [DETECTOR_VERSION, DIAGNOSIS_RULES_VERSION, T.staleRunMinutes, T.maxAttempts, now])).rows[0].n;
const apply = (pg, c, payload) =>
  pg.query(`SELECT public.mi_apply_site_day($1, $2, $3::jsonb)`, [c.run_id, c.attempts, JSON.stringify(payload)]);
const fail = (pg, c, error, now = NOW) => pg.query(`SELECT public.mi_fail_run($1, $2, $3, $4, $5, $6::timestamptz)`,
  [c.run_id, c.attempts, error, T.staleRunMinutes, T.maxAttempts, now]);
const count = async (pg, user, table) =>
  asUser(pg, user, async () => Number((await pg.query(`SELECT count(*)::int AS n FROM public.${table}`)).rows[0].n));
const one = async (pg, sql, params = []) => (await pg.query(sql, params)).rows[0];
const counts = { series: 1, skipped: 0, opened: 1, extended: 0, resolved: 0, incidentsOpened: 1, incidentsResolved: 0, diagnoses: 1 };

/** One new incident with its first diagnosis, one new anomaly and one diagnosis-based quality row (spec §7.4 order). */
function payload(day, over = {}) {
  return {
    incidents: [{ id: ids.inc, is_new: true, day_from: day, day_to: day, status: 'open', headline_cause: 'measurement_fault',
      headline_support: 'moderate', immediate: false, current_diagnosis_id: ids.diag }],
    diagnoses: [{ id: ids.diag, incident_id: ids.inc, seq: 1, detector_version: DETECTOR_VERSION,
      rules_version: DIAGNOSIS_RULES_VERSION, evidence_schema_version: 2, headline_cause: 'measurement_fault',
      hypotheses: [{ cause: 'measurement_fault', support: 'moderate', for: ['e1'], against: [] }], evidence: [] }],
    anomalies: [{ id: ids.an, is_new: true, series: 'sessions', subject: {}, kind: 'drop', method: 'daily', day_from: day,
      day_to: day, observed: 3, expected: { median: 100, low: 80, high: 120 }, score: -9.5, p: 1e-12, tests_in_family: 4,
      status: 'open', incident_id: ids.inc, detector_version: DETECTOR_VERSION }],
    quality: { incident_ids: [ids.inc], rows: [{ incident_id: ids.inc, series: 'sessions', subject: {}, day_from: day,
      day_to: day, status: 'suspected_fault', basis: 'diagnosis' }] },
    counts,
    ...over,
  };
}

async function db() {
  const pg = await intelDb();
  await pg.exec(`UPDATE public.sites SET timezone = 'Europe/Stockholm',
    conversion_goals = '[{"id":"g1"},{"id":""},{"name":"no id"},{"id":"g2"}]' WHERE id = '${S1}'`);
  return pg;
}

test('CHECK lists match the code and the SQL never names the self-reported source', async () => {
  const pg = await db();
  const defs = async (table) => (await pg.query(
    `SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid = $1::regclass AND contype = 'c'`,
    [`public.${table}`])).rows.map((r) => r.d).join('\n');
  const anomalies = await defs('measurement_anomalies');
  for (const k of SERIES_KEYS) assert.match(anomalies, new RegExp(`'${k}'`), k);
  for (const k of ['drop', 'spike', 'zero_while_active', 'rate_shift', 'daily', 'weekly_poisson', 'rate']) {
    assert.match(anomalies, new RegExp(`'${k}'`), k);
  }
  for (const table of ['measurement_incidents', 'measurement_incident_diagnoses']) {
    const d = await defs(table);
    for (const c of [...CAUSES, 'mixed', 'unknown']) assert.match(d, new RegExp(`'${c}'`), `${table} ${c}`);
  }
  const incidents = await defs('measurement_incidents');
  for (const s of SUPPORT) assert.match(incidents, new RegExp(`'${s}'`), s);
  assert.doesNotMatch(SQL, /reported_?channel|reportedChannel/i);
  assert.match(SQL, /NOTIFY pgrst, 'reload schema';\s*$/);
});

test('claim: oldest unsettled-free day per site, mirrors claimWindow, never today, one running run per site', async () => {
  const pg = await db();
  const first = await claim(pg);
  assert.equal(first.length, 2);
  const s1 = first.find((c) => c.site_id === S1);
  const s2 = first.find((c) => c.site_id === S2);
  assert.equal(s1.day, claimWindow(new Date(NOW), 'Europe/Stockholm')[0]);
  assert.equal(s1.day, '2026-06-08');            // window 06-08..06-10: 06-11 settles at 01:00Z
  assert.equal(s2.day, claimWindow(new Date(NOW), 'UTC')[0]);
  assert.equal(s1.timezone, 'Europe/Stockholm');
  assert.deepEqual(s1.goal_ids, ['g1', 'g2']);   // empty and missing ids are dropped
  assert.equal(s1.attempts, 1);
  assert.deepEqual(await claim(pg), []);         // both sites have a running run
  assert.deepEqual(await claim(pg, NOW, 0), []);
  const run = await one(pg, `SELECT contract_version, detector_version, rules_version, status FROM public.measurement_intel_runs WHERE id = $1`, [s1.run_id]);
  assert.deepEqual(run, { contract_version: MI_RUN_CONTRACT, detector_version: DETECTOR_VERSION,
    rules_version: DIAGNOSIS_RULES_VERSION, status: 'running' });

  // After 01:00Z the Stockholm day 06-11 is settled: the window moves one day.
  assert.equal(claimWindow(new Date('2026-06-12T01:00:00Z'), 'Europe/Stockholm').at(-1), '2026-06-11');
});

test('apply round-trip: circular diagnosis FK, shadow flags, run ok, next claim takes the next day', async () => {
  const pg = await db();
  const c = (await claim(pg)).find((x) => x.site_id === S1);
  await apply(pg, c, payload(c.day));
  const inc = await one(pg, `SELECT current_diagnosis_id, visible_to_owner, run_id, opened_notified_at, investigation
    FROM public.measurement_incidents WHERE id = $1`, [ids.inc]);
  assert.deepEqual(inc, { current_diagnosis_id: ids.diag, visible_to_owner: false, run_id: c.run_id,
    opened_notified_at: null, investigation: null });
  const an = await one(pg, `SELECT p, tests_in_family, visible_to_owner, run_id, subject FROM public.measurement_anomalies WHERE id = $1`, [ids.an]);
  assert.deepEqual(an, { p: 1e-12, tests_in_family: 4, visible_to_owner: false, run_id: c.run_id, subject: {} });
  const q = await one(pg, `SELECT subject, rules_version, visible_to_owner, run_id FROM public.measurement_quality_periods WHERE incident_id = $1`, [ids.inc]);
  assert.deepEqual(q, { subject: null, rules_version: DIAGNOSIS_RULES_VERSION, visible_to_owner: false, run_id: c.run_id });
  const run = await one(pg, `SELECT status, counts, finished_at IS NOT NULL AS done FROM public.measurement_intel_runs WHERE id = $1`, [c.run_id]);
  assert.deepEqual(run, { status: 'ok', counts, done: true });

  // Second day: the anomaly extends (only mutable fields change), the quality rows of the incident are replaced.
  const next = (await claim(pg)).find((x) => x.site_id === S1);
  assert.equal(next.day, '2026-06-09');
  const p2 = payload(next.day);
  p2.incidents[0] = { ...p2.incidents[0], is_new: false, day_from: c.day };
  p2.diagnoses = [];
  p2.anomalies[0] = { ...p2.anomalies[0], is_new: false, day_from: '2001-01-01', series: 'page_views', day_to: next.day, observed: 5 };
  p2.quality.rows = [{ ...p2.quality.rows[0], day_from: c.day }];
  await apply(pg, next, p2);
  const an2 = await one(pg, `SELECT series, day_from::text AS f, day_to::text AS t, observed FROM public.measurement_anomalies WHERE id = $1`, [ids.an]);
  assert.deepEqual(an2, { series: 'sessions', f: c.day, t: next.day, observed: 5 });
  assert.equal((await pg.query(`SELECT 1 FROM public.measurement_quality_periods WHERE incident_id = $1`, [ids.inc])).rows.length, 1);
  assert.deepEqual(await one(pg, `SELECT current_diagnosis_id FROM public.measurement_incidents WHERE id = $1`, [ids.inc]),
    { current_diagnosis_id: ids.diag });
});

test('an apply from a stale attempt raises and writes nothing', async () => {
  const pg = await db();
  const c1 = (await claim(pg)).find((x) => x.site_id === S1);
  // The first attempt hangs past staleRunMinutes; the next invocation re-claims the same run.
  const later = new Date(Date.parse(NOW) + (T.staleRunMinutes + 1) * 60_000).toISOString();
  const c2 = (await claim(pg, later)).find((x) => x.site_id === S1);
  assert.equal(c2.run_id, c1.run_id);
  assert.equal(c2.attempts, 2);
  await assert.rejects(apply(pg, c1, payload(c1.day)), (e) => e.code === '55000' && /stale run/.test(e.message));
  for (const t of ['measurement_incidents', 'measurement_incident_diagnoses', 'measurement_anomalies', 'measurement_quality_periods']) {
    assert.equal((await pg.query(`SELECT 1 FROM public.${t}`)).rows.length, 0, t);
  }
  assert.equal((await one(pg, `SELECT status FROM public.measurement_intel_runs WHERE id = $1`, [c1.run_id])).status, 'running');
  await apply(pg, c2, payload(c2.day));
  assert.equal((await one(pg, `SELECT status FROM public.measurement_intel_runs WHERE id = $1`, [c1.run_id])).status, 'ok');
  // A finished run refuses any further apply, from either attempt.
  await assert.rejects(apply(pg, c2, payload(c2.day)), (e) => e.code === '55000');
});

test('apply refuses rows of another site', async () => {
  const pg = await db();
  const c = (await claim(pg)).find((x) => x.site_id === S1);
  await pg.exec(`INSERT INTO public.measurement_incidents (id, site_id, day_from, day_to, status, headline_cause, headline_support)
    VALUES ('${ids.inc}', '${S2}', '2026-06-01', '2026-06-01', 'open', 'unknown', 'none')`);
  const p = payload(c.day);
  p.incidents[0].is_new = false;
  await assert.rejects(apply(pg, c, p), (e) => e.code === '22023');
  assert.equal((await one(pg, `SELECT status FROM public.measurement_intel_runs WHERE id = $1`, [c.run_id])).status, 'running');
});

test('fail, recover and supersede follow the run contract', async () => {
  const pg = await db();
  const c = (await claim(pg)).find((x) => x.site_id === S1);
  await fail(pg, c, 'x'.repeat(300));
  const r1 = await one(pg, `SELECT status, attempts, length(error) AS len FROM public.measurement_intel_runs WHERE id = $1`, [c.run_id]);
  assert.deepEqual(r1, { status: 'running', attempts: 1, len: 200 });
  const again = (await claim(pg)).find((x) => x.site_id === S1);   // claimable at once, no 15 min wait
  assert.deepEqual([again.run_id, again.attempts], [c.run_id, 2]);
  await fail(pg, again, 'boom');
  await fail(pg, again, 'ignored');                                 // the same attempt, now re-claimable: still counts
  const third = (await claim(pg)).find((x) => x.site_id === S1);
  assert.equal(third.attempts, 3);
  await fail(pg, again, 'from an old attempt');                     // ignored
  assert.equal((await one(pg, `SELECT error FROM public.measurement_intel_runs WHERE id = $1`, [c.run_id])).error, 'ignored');
  await fail(pg, third, 'last');
  assert.equal((await one(pg, `SELECT status FROM public.measurement_intel_runs WHERE id = $1`, [c.run_id])).status, 'failed');
  // The failed day counts as evaluated: the next claim takes the next day.
  assert.equal((await claim(pg)).find((x) => x.site_id === S1).day, '2026-06-09');

  // A stale run of an old detector version is superseded; a stale current run at maxAttempts is failed.
  await pg.exec(`UPDATE public.measurement_intel_runs SET detector_version = 'mi-detector-1', claimed_at = '2026-06-11T00:00:00Z'
    WHERE site_id = '${S1}' AND status = 'running'`);
  await pg.exec(`UPDATE public.measurement_intel_runs SET attempts = ${T.maxAttempts}, claimed_at = '2026-06-11T00:00:00Z'
    WHERE site_id = '${S2}' AND status = 'running'`);
  assert.equal(await recover(pg), 2);
  const rows = (await pg.query(`SELECT site_id, status, error FROM public.measurement_intel_runs WHERE claimed_at = '2026-06-11T00:00:00Z' ORDER BY site_id`)).rows;
  assert.deepEqual(rows, [{ site_id: S1, status: 'superseded', error: null }, { site_id: S2, status: 'failed', error: 'stale' }]);
  assert.equal(await recover(pg), 0);
});

test('owners never see shadow rows in any MI table', async () => {
  const pg = await db();
  const c = (await claim(pg)).find((x) => x.site_id === S1);
  await apply(pg, c, payload(c.day));
  // A coverage gap written before PR 2 (no incident) stays owner-visible.
  await pg.exec(`INSERT INTO public.measurement_quality_periods (site_id, series, day_from, day_to, status, basis)
    VALUES ('${S1}', 'all', '2026-06-01', '2026-06-01', 'missing', 'coverage')`);
  const tables = ['measurement_intel_runs', 'measurement_anomalies', 'measurement_incidents', 'measurement_incident_diagnoses',
    'measurement_quality_periods'];
  // Sequential: asUser switches the role of the one shared connection.
  const see = async (user) => {
    const out = {};
    for (const t of tables) out[t] = await count(pg, user, t);
    return out;
  };
  assert.deepEqual(await see(ADMIN), { measurement_intel_runs: 2, measurement_anomalies: 1, measurement_incidents: 1,
    measurement_incident_diagnoses: 1, measurement_quality_periods: 2 });
  assert.deepEqual(await see(OWNER), { measurement_intel_runs: 0, measurement_anomalies: 0, measurement_incidents: 0,
    measurement_incident_diagnoses: 0, measurement_quality_periods: 1 });
  assert.deepEqual(await see(OTHER), { measurement_intel_runs: 0, measurement_anomalies: 0, measurement_incidents: 0,
    measurement_incident_diagnoses: 0, measurement_quality_periods: 0 });

  await asUser(pg, OWNER, async () => {
    await assert.rejects(pg.query(`UPDATE public.measurement_incidents SET visible_to_owner = true`), /permission denied/);
    await assert.rejects(pg.query(`SELECT public.mi_claim_site_days(1, 'a', 'b', 1, 3, 3, 15, 3)`), /permission denied/);
  });

  // Once an incident is made visible (a later PR), its rows show; diagnoses stay admin-only.
  await pg.exec(`UPDATE public.measurement_incidents SET visible_to_owner = true;
    UPDATE public.measurement_anomalies SET visible_to_owner = true; UPDATE public.measurement_quality_periods SET visible_to_owner = true`);
  assert.deepEqual(await see(OWNER), { measurement_intel_runs: 0, measurement_anomalies: 1, measurement_incidents: 1,
    measurement_incident_diagnoses: 0, measurement_quality_periods: 2 });
});

test('quality rows need a real incident and go with it; anomalies keep their row', async () => {
  const pg = await db();
  await assert.rejects(pg.exec(`INSERT INTO public.measurement_quality_periods (site_id, series, day_from, day_to, status, basis, incident_id)
    VALUES ('${S1}', 'sessions', '2026-06-01', '2026-06-01', 'suspected_fault', 'diagnosis', gen_random_uuid())`), /foreign key/);
  const c = (await claim(pg)).find((x) => x.site_id === S1);
  await apply(pg, c, payload(c.day));
  await pg.exec(`DELETE FROM public.measurement_incidents WHERE id = '${ids.inc}'`);
  assert.equal((await pg.query(`SELECT 1 FROM public.measurement_quality_periods WHERE incident_id IS NOT NULL`)).rows.length, 0);
  assert.equal((await pg.query(`SELECT 1 FROM public.measurement_incident_diagnoses`)).rows.length, 0);
  assert.deepEqual(await one(pg, `SELECT incident_id FROM public.measurement_anomalies WHERE id = $1`, [ids.an]), { incident_id: null });
});

test('one open anomaly per series and subject; status stamps resolved_at', async () => {
  const pg = await db();
  const ins = (id, subject) => pg.exec(`INSERT INTO public.measurement_anomalies (id, site_id, series, subject, kind, method,
    day_from, day_to, observed, expected, score, tests_in_family, status, detector_version)
    VALUES ('${id}', '${S1}', 'form_starts', '${subject}', 'drop', 'daily', '2026-06-01', '2026-06-01', 1,
      '{"median":10,"low":8,"high":12}', -5, 1, 'open', '${DETECTOR_VERSION}')`);
  await ins('0a000000-0000-4000-8000-000000000011', '{"form_id":"a"}');
  await ins('0a000000-0000-4000-8000-000000000012', '{"form_id":"b"}');
  await assert.rejects(ins('0a000000-0000-4000-8000-000000000013', '{"form_id":"a"}'), /duplicate key/);
  await pg.exec(`UPDATE public.measurement_anomalies SET status = 'resolved' WHERE id = '0a000000-0000-4000-8000-000000000011'`);
  assert.equal((await one(pg, `SELECT resolved_at IS NOT NULL AS r FROM public.measurement_anomalies WHERE id = '0a000000-0000-4000-8000-000000000011'`)).r, true);
  await ins('0a000000-0000-4000-8000-000000000013', '{"form_id":"a"}');   // a new open one may follow a resolved one
  await pg.exec(`UPDATE public.measurement_anomalies SET status = 'open' WHERE id = '0a000000-0000-4000-8000-000000000012'`);
  assert.equal((await one(pg, `SELECT resolved_at IS NULL AS r FROM public.measurement_anomalies WHERE id = '0a000000-0000-4000-8000-000000000012'`)).r, true);
});

test('mi_top_forms ranks forms by starts in site days; service role only', async () => {
  const pg = await db();
  await pg.exec(`INSERT INTO public.form_sessions (site_id, form_id, started_at) VALUES
    ('${S1}', 'a', '2026-06-10 08:00+00'), ('${S1}', 'a', '2026-06-10 09:00+00'), ('${S1}', 'a', '2026-06-11 09:00+00'),
    ('${S1}', 'b', '2026-06-10 10:00+00'), ('${S1}', 'b', '2026-06-10 11:00+00'), ('${S1}', 'b', '2026-06-11 12:00+00'),
    ('${S1}', 'c', '2026-06-10 12:00+00'),
    ('${S1}', 'late', '2026-06-11 22:30+00'),
    ('${S1}', NULL, '2026-06-10 12:00+00'),
    ('${S2}', 'x', '2026-06-10 12:00+00')`);
  const top = async (limit) => (await pg.query(`SELECT form_id FROM public.mi_top_forms($1, '2026-06-10', '2026-06-11', $2)`, [S1, limit])).rows.map((r) => r.form_id);
  assert.deepEqual(await top(10), ['a', 'b', 'c']);   // 22:30Z on 06-11 is 06-12 in Stockholm
  assert.deepEqual(await top(2), ['a', 'b']);
  await asUser(pg, OWNER, async () => {
    await assert.rejects(pg.query(`SELECT * FROM public.mi_top_forms('${S1}', '2026-06-10', '2026-06-11', 10)`), /permission denied/);
  });
});

test('cron secret check fails closed without Vault; schedule and URL are in the SQL', async () => {
  const pg = await db();
  for (const s of [null, 'short', 'x'.repeat(64)]) {
    assert.equal((await one(pg, `SELECT public.measurement_intel_cron_secret_matches($1) AS ok`, [s])).ok, false);
  }
  await asUser(pg, OWNER, async () => {
    await assert.rejects(pg.query(`SELECT public.measurement_intel_cron_secret_matches('x')`), /permission denied/);
  });
  assert.match(SQL, /'measurement-intel',\s*'47 \* \* \* \*'/);
  assert.match(SQL, /functions\/v1\/measurement-intel'/);
});

test('retention: least(site cutoff, 400) days for MI rows, 400 days for runs; diagnoses and quality rows go with their incident', async () => {
  const pg = await db();
  await pg.exec(`INSERT INTO public.gdpr_settings (site_id, data_retention_days) VALUES ('${S1}', 30)`);
  const inc = (id, site, ago) => `INSERT INTO public.measurement_incidents (id, site_id, day_from, day_to, status, headline_cause, headline_support)
    VALUES ('${id}', '${site}', current_date - ${ago}, current_date - ${ago}, 'resolved', 'unknown', 'none');`;
  const an = (id, site, ago) => `INSERT INTO public.measurement_anomalies (id, site_id, series, subject, kind, method, day_from, day_to,
    observed, expected, score, tests_in_family, status, detector_version)
    VALUES ('${id}', '${site}', 'sessions', '{}', 'drop', 'daily', current_date - ${ago}, current_date - ${ago}, 1,
      '{"median":10,"low":8,"high":12}', -5, 1, 'resolved', 'mi-detector-2');`;
  await pg.exec([
    inc('0e000000-0000-4000-8000-0000000000a1', S1, 40),    // S1 cutoff 30 → deleted
    inc('0e000000-0000-4000-8000-0000000000a2', S1, 10),    // kept
    inc('0e000000-0000-4000-8000-0000000000a3', S2, 380),   // S2 default 365 → deleted
    an('0a000000-0000-4000-8000-0000000000a1', S1, 40),
    an('0a000000-0000-4000-8000-0000000000a2', S2, 300),    // kept
    `INSERT INTO public.measurement_incident_diagnoses (incident_id, seq, detector_version, rules_version, evidence_schema_version,
       headline_cause, hypotheses, evidence) VALUES ('0e000000-0000-4000-8000-0000000000a1', 1, 'd', 'r', 2, 'unknown', '[]', '[]');`,
    `INSERT INTO public.measurement_quality_periods (site_id, series, day_from, day_to, status, basis, incident_id)
       VALUES ('${S1}', 'sessions', current_date - 10, current_date - 10, 'suspected_fault', 'diagnosis', '0e000000-0000-4000-8000-0000000000a1');`,
    `INSERT INTO public.measurement_intel_runs (site_id, day, contract_version, detector_version, rules_version, status, attempts, created_at)
       VALUES ('${S1}', current_date - 402, 1, 'd', 'r', 'ok', 1, now() - interval '401 days'),
              ('${S1}', current_date - 5, 1, 'd', 'r', 'ok', 1, now() - interval '5 days');`,
  ].join('\n'));
  const out = (await one(pg, `SELECT public.measurement_intel_retention() AS r`)).r;
  assert.equal(out.measurement_incidents, 2);
  assert.equal(out.measurement_anomalies, 1);
  assert.equal(out.measurement_intel_runs, 1);
  assert.equal(out.measurement_quality_periods, 0);   // its row went with the incident (cascade), not by its own day_to
  for (const k of ['external_conversions_daily', 'external_import_runs', 'runs_timed_out', 'site_change_log']) assert.ok(k in out, k);
  assert.equal((await pg.query(`SELECT 1 FROM public.measurement_incident_diagnoses`)).rows.length, 0);
  assert.equal((await pg.query(`SELECT 1 FROM public.measurement_quality_periods`)).rows.length, 0);
  assert.equal((await pg.query(`SELECT 1 FROM public.measurement_incidents`)).rows.length, 1);
});
