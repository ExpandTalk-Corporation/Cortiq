#!/usr/bin/env node
// Funnel engine load test (spec §5, §6E). Runs ONLY against a Supabase branch database — never production.
//   LOADTEST_DB_URL=postgresql://postgres:…@db.<branch-ref>.supabase.co:5432/postgres \
//   LOADTEST_OWNER_ID=<an auth.users id on the branch> node scripts/funnel-loadtest/run.mjs
// Optional: LOADTEST_SESSIONS_PER_DAY (default 33334 ≈ 1M sessions a month). Needs psql on PATH.
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export const TARGETS = { ingest_p95_ms: 5, hourly_job_ms: 60_000, nightly_job_ms: 600_000, report_ms: 500, explore_ms: 15_000 };

export function prodRef(configToml) {
  return /^project_id\s*=\s*"([^"]+)"/m.exec(configToml)?.[1] ?? null;
}

export function guard(url, ref) {
  if (!url) return 'LOADTEST_DB_URL is not set';
  if (!/^postgres(ql)?:\/\//.test(url)) return 'LOADTEST_DB_URL must be a postgres connection string';
  if (!ref) return 'refusing: could not read the production project ref from supabase/config.toml';
  if (url.includes(ref)) return `refusing: LOADTEST_DB_URL points at the production project (${ref}); use a branch`;
  return null;
}

function args(file, vars) {
  const a = [process.env.LOADTEST_DB_URL, '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', join(here, file)];
  for (const [k, v] of Object.entries(vars)) a.push('-v', `${k}=${v}`);
  return a;
}

function psql(file, vars = {}) {
  console.log(`→ ${file}`);
  const r = spawnSync('psql', args(file, vars), { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`${file} failed (exit ${r.status})`);
}

function psqlBackground(file, vars = {}) {
  console.log(`→ ${file} (background)`);
  const p = spawn('psql', args(file, vars), { stdio: 'inherit' });
  return new Promise((resolve, reject) => p.on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`${file} failed (exit ${c})`)))));
}

async function main() {
  const err = guard(process.env.LOADTEST_DB_URL, prodRef(readFileSync(join(here, '../../supabase/config.toml'), 'utf8')));
  if (err) throw new Error(err);
  const owner = process.env.LOADTEST_OWNER_ID ?? '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(owner)) {
    throw new Error('LOADTEST_OWNER_ID must be an auth.users id on the branch');
  }
  const perDay = Number(process.env.LOADTEST_SESSIONS_PER_DAY ?? 33334);
  if (!Number.isInteger(perDay) || perDay < 1) throw new Error('LOADTEST_SESSIONS_PER_DAY must be a positive integer');

  psql('seed.sql', { owner, per_day: perDay });
  psql('ingest.sql', { label: 'baseline' });
  psql('nightly.sql', { label: 'nightly_job' });
  psql('reads.sql', { owner });
  // Backfill again while ingest runs: the backfill must not block writes.
  const backfill = psqlBackground('nightly.sql', { label: 'nightly_concurrent' });
  await new Promise((r) => setTimeout(r, 3000));
  psql('ingest.sql', { label: 'during_backfill' });
  await backfill;
  psql('summary.sql', {
    ingest_p95_ms: TARGETS.ingest_p95_ms, hourly_job_ms: TARGETS.hourly_job_ms, nightly_job_ms: TARGETS.nightly_job_ms,
    report_ms: TARGETS.report_ms, explore_ms: TARGETS.explore_ms,
  });
  console.log('Copy the table above into docs/runbooks/funnel-engine.md. Run cleanup.sql or delete the branch.');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
