// tests/foundation/funnel-loadtest.test.mjs
// The funnel load test (spec §6E) is manual, but its guard and its SQL are checked here: it must refuse the
// production project, call only functions the migrations define, and use the spec's targets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TARGETS, args, guard, prodRef } from '../../scripts/funnel-loadtest/run.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel) => readFileSync(join(root, rel), 'utf8');
const dir = 'scripts/funnel-loadtest';
const sqlFiles = readdirSync(join(root, dir)).filter((f) => f.endsWith('.sql'));

test('guard refuses production, a missing URL and anything that is not postgres', () => {
  const ref = prodRef(read('supabase/config.toml'));
  assert.match(ref, /^[a-z]{20}$/);
  assert.match(guard(undefined, ref), /not set/);
  assert.match(guard('https://example.com', ref), /postgres/);
  assert.match(guard(`postgresql://postgres:x@db.${ref}.supabase.co:5432/postgres`, ref), /production/);
  assert.match(guard('postgresql://postgres:x@db.abcdefghijklmnopqrst.supabase.co:5432/postgres', null), /production project ref/);
  assert.equal(guard('postgresql://postgres:x@db.abcdefghijklmnopqrst.supabase.co:5432/postgres', ref), null);
  // Review round 1 (M2): any case, the pooler user name, percent-encoding, and URLs that do not parse.
  const up = ref.toUpperCase();
  assert.match(guard(`postgresql://postgres:x@db.${up}.supabase.co:5432/postgres`, ref), /production/);
  assert.match(guard(`POSTGRESQL://postgres:x@DB.${up}.SUPABASE.CO:5432/postgres`, ref), /production/);
  assert.match(guard(`postgresql://postgres.${ref}:x@aws-0-eu-north-1.pooler.supabase.com:5432/postgres`, ref), /production/);
  const encoded = [...ref].map((c) => `%${c.charCodeAt(0).toString(16)}`).join('');
  assert.match(guard(`postgresql://postgres.${encoded}:x@aws-0-eu-north-1.pooler.supabase.com:5432/postgres`, ref), /production/);
  assert.match(guard('postgresql://postgres:x@db.abcdefghijklmnopqrst.supabase.co:5432/postgres?options=%E0%A4%A', ref), /not a valid URL/);
  assert.match(guard('postgresql://', ref), /no host|not a valid URL/);
});

test('psql gets ON_ERROR_STOP=1 and the connection last, after the options (review round 1, C1 and M3)', () => {
  const a = args('nightly.sql', { label: 'x' }, 'postgresql://postgres:x@db.abcdefghijklmnopqrst.supabase.co:5432/postgres');
  assert.deepEqual(a.slice(0, 4), ['-X', '-q', '-v', 'ON_ERROR_STOP=1']);
  assert.deepEqual(a.slice(-2), ['-d', 'postgresql://postgres:x@db.abcdefghijklmnopqrst.supabase.co:5432/postgres']);
  assert.ok(!a.includes('-1') && !a.includes('--single-transaction'), 'no single transaction: the CALL must be able to COMMIT');
});

// Review round 1 (C1-C3): the jobs catch errors per funnel and ingest returns NULL when it inserts nothing, so a fast
// run can be a run that did nothing. Each script must check the outcome and fail.
test('the load test fails on swallowed job errors and on ingest calls that inserted nothing', () => {
  const nightly = read(`${dir}/nightly.sql`);
  assert.match(nightly, /r := public\.refresh_funnels_nightly\(\);[\s\S]*?'failed'[\s\S]*?'backfilled'[\s\S]*?RAISE EXCEPTION/,
    'nightly.sql raises when the function reports a failed funnel or too few backfills');
  const afterCall = nightly.slice(nightly.indexOf('CALL public.run_funnels_nightly();'));
  assert.match(afterCall, /backfill_pending[\s\S]*?RAISE EXCEPTION/, 'nightly.sql raises when a funnel is still pending after the CALL');

  const ingest = read(`${dir}/ingest.sql`);
  assert.match(ingest, /v_id := public\.record_session_event\(/, 'ingest.sql keeps the return value');
  assert.doesNotMatch(ingest, /PERFORM public\.record_session_event/, 'ingest.sql does not discard the return value');
  assert.match(ingest, /v_id IS NULL/, 'ingest.sql counts a NULL return');
  const summary = read(`${dir}/summary.sql`);
  assert.match(summary, /null_returns = 0/, 'summary.sql fails ingest on NULL returns');
  assert.match(summary, /RAISE EXCEPTION 'load test FAIL/, 'summary.sql exits non-zero when a target is not PASS');

  const reads = read(`${dir}/reads.sql`);
  assert.match(reads, /n := public\.refresh_funnels_hourly\(\);[\s\S]*?RAISE EXCEPTION[\s\S]*?RAISE EXCEPTION/,
    'reads.sql checks the hourly result and every load-test funnel');
});

test('targets are the spec §5 numbers', () => {
  assert.deepEqual(TARGETS, { ingest_p95_ms: 5, hourly_job_ms: 60_000, nightly_job_ms: 600_000, report_ms: 500, explore_ms: 15_000 });
});

test('the SQL calls only public functions and procedures the migrations define', () => {
  const migrations = readdirSync(join(root, 'supabase/migrations')).filter((f) => f.endsWith('.sql')).map((f) => read(`supabase/migrations/${f}`)).join('\n');
  for (const f of sqlFiles) {
    for (const [, name] of read(`${dir}/${f}`).matchAll(/public\.([a-z_]+)\(/g)) {
      assert.match(migrations, new RegExp(`(?:FUNCTION|PROCEDURE) public\\.${name}\\(`), `${f}: public.${name} is defined by a migration`);
    }
  }
});

test('the load test writes only to its own site and schema', () => {
  for (const f of sqlFiles) {
    const sql = read(`${dir}/${f}`);
    for (const m of sql.matchAll(/\b(?:UPDATE|DELETE FROM)\s+public\.([a-z_]+)[\s\S]*?;/g)) {
      assert.match(m[0], /funnel-loadtest\.invalid|v_site|site_id = \(SELECT id FROM public\.sites WHERE domain = 'funnel-loadtest\.invalid'\)/,
        `${f}: every UPDATE/DELETE on public.${m[1]} is limited to the load-test site`);
    }
  }
  assert.match(read(`${dir}/seed.sql`), /'funnel-loadtest\.invalid'/);
});

// Production cron CALLs run_funnels_nightly(), which commits per funnel; the load test must time that path too.
test('the production nightly procedure is timed, reported and documented', () => {
  const nightly = read(`${dir}/nightly.sql`);
  // A procedure that COMMITs cannot run inside DO or a function: the CALL must be a top-level statement.
  const topLevel = nightly.replace(/\$\$[\s\S]*?\$\$/g, '');
  assert.match(topLevel, /^CALL public\.run_funnels_nightly\(\);/m, 'nightly.sql CALLs the procedure at top level');
  assert.match(topLevel, /'nightly_procedure'/, 'nightly.sql records the procedure time as nightly_procedure');
  // The function run clears backfill_pending, so the funnels are re-marked between it and the CALL.
  const fnEnd = nightly.indexOf('END $$;');
  const remark = nightly.indexOf('backfill_pending = true', fnEnd);
  const call = nightly.indexOf('CALL public.run_funnels_nightly();');
  assert.ok(fnEnd > 0 && remark > fnEnd && remark < call, 'nightly.sql re-marks the funnels pending before the CALL');

  const summary = read(`${dir}/summary.sql`);
  assert.match(summary, /SELECT 'nightly_procedure', ms, [^\n]*ms < :nightly_job_ms FROM r WHERE [^\n]*metric = 'nightly_procedure'/,
    'summary.sql checks the measured nightly_procedure against the nightly target');
  for (const metric of ['ingest_p95', 'ingest_p95_during_backfill', 'hourly_job', 'nightly_job', 'nightly_procedure', 'report_p95', 'explore']) {
    assert.match(summary, new RegExp(`\\('${metric}'`), `summary.sql expects a ${metric} row`);
  }

  const runbook = read('docs/runbooks/funnel-engine.md');
  assert.match(runbook, /nightly_procedure/, 'the runbook names nightly_procedure');
  assert.match(runbook, /8 s/, 'the runbook names the 8 s authenticated timeout');
  assert.match(runbook, /idx_ecommerce_events_site_created/, 'the runbook warns about the non-concurrent index');
});
