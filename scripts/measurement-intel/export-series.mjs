#!/usr/bin/env node
// Read-only export of one site's Measurement Intelligence inputs for the backtest (spec §14.1): daily series from
// get_measurement_series(), top forms, goals, site_changes, alerts and filtered bot hits — aggregate counts and
// configuration only. Real data never enters the repo: the output directory must be outside it.
//
// Usage: node scripts/measurement-intel/export-series.mjs <site-uuid> <from YYYY-MM-DD> <to YYYY-MM-DD> [outDir]
// outDir defaults to MI_DATA_DIR. Runs `supabase db query --remote --read-only` against the linked project.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SERIES, SERIES_KEYS } from '../../supabase/functions/_shared/measurement-intel/series.ts';
import { targetKey } from '../../supabase/functions/_shared/measurement-intel/collect.ts';
import { dayInZone, rangeBoundsInZone } from '../../supabase/functions/_shared/site-time.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_FORMS = 10;

export function checkArgs({ site, from, to, out }, repoRoot = REPO) {
  if (!UUID.test(site ?? '')) return 'site id must be a uuid';
  if (!DAY.test(from ?? '') || !DAY.test(to ?? '') || from > to) return 'from and to must be YYYY-MM-DD with from <= to';
  if (!out) return 'no output directory: pass one or set MI_DATA_DIR';
  const rel = path.relative(path.resolve(repoRoot), path.resolve(out));
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return 'the output directory must be outside the repo';
  return null;
}

const lit = (s) => `'${String(s).replaceAll("'", "''")}'`;

function query(sql) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mi-export-'));
  const file = path.join(dir, 'q.sql');
  writeFileSync(file, sql);
  try {
    const win = process.platform === 'win32';
    const args = ['db', 'query', '--remote', '--read-only', '--output-format', 'json', '--file', win ? `"${file}"` : file];
    const out = execFileSync('supabase', args, { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, shell: win, stdio: ['ignore', 'pipe', 'inherit'] });
    return JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)).rows;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const num = (v) => (v === null || v === undefined ? null : Number(v));

async function main([site, from, to, outArg]) {
  const out = outArg ?? process.env.MI_DATA_DIR;
  const bad = checkArgs({ site, from, to, out });
  if (bad) {
    console.error(`export-series: ${bad}`);
    process.exit(2);
  }
  const S = `${lit(site)}::uuid`;
  const [siteRow] = query(`select timezone, conversion_goals from public.sites where id = ${S}`);
  if (!siteRow) throw new Error('site not found');
  const timezone = siteRow.timezone || 'UTC';
  const goalIds = (Array.isArray(siteRow.conversion_goals) ? siteRow.conversion_goals : [])
    .map((g) => g?.id).filter((id) => typeof id === 'string' && id).slice(0, MAX_FORMS);
  const forms = query(`select form_id from public.mi_top_forms(${S}, ${lit(from)}::date, ${lit(to)}::date, ${MAX_FORMS})`).map((r) => r.form_id);

  const targets = [
    ...SERIES_KEYS.filter((k) => SERIES[k].subject === null).map((series) => [series, {}]),
    ['goal_conversions', {}],
    ...forms.flatMap((form_id) => ['form_starts', 'form_completions', 'form_completion_rate'].map((series) => [series, { form_id }])),
    ...goalIds.map((goal_id) => ['goal_conversions', { goal_id }]),
  ];
  const parts = targets.map(([series, subject]) => {
    const p = subject.form_id ? `jsonb_build_object('form_id', ${lit(subject.form_id)})`
      : subject.goal_id ? `jsonb_build_object('goal_id', ${lit(subject.goal_id)})` : 'null';
    return `select ${lit(targetKey(series, subject))} as k, day::text as day, value, denominator, coverage
      from public.get_measurement_series(${S}, ${lit(series)}, ${lit(from)}::date, ${lit(to)}::date, ${p})`;
  });
  const series = {};
  for (const r of query(parts.join('\nunion all\n'))) {
    (series[r.k] ??= []).push({ day: r.day, value: num(r.value), denominator: num(r.denominator), coverage: r.coverage });
  }
  for (const points of Object.values(series)) points.sort((a, b) => (a.day < b.day ? -1 : 1));

  const { start, end } = rangeBoundsInZone(from, to, timezone);
  const iso = (col) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
  const changes = query(`select ${iso('changed_at')} as changed_at, kind, setting, source from public.site_changes
      where site_id = ${S} and changed_at >= ${lit(start)}::timestamptz and changed_at < ${lit(end)}::timestamptz
      order by changed_at`)
    .map((c) => ({ ...c, day: dayInZone(c.changed_at, timezone) }));
  const window = `site_id = ${S} and opened_at < ${lit(end)}::timestamptz and (resolved_at is null or resolved_at >= ${lit(start)}::timestamptz)`;
  const alerts = query(`
      select 'uptime_alerts' as t, id::text, kind, null::text as subject, ${iso('opened_at')} as o, ${iso('resolved_at')} as r from public.uptime_alerts where ${window}
      union all
      select 'pipeline_alerts', id::text, pipeline, null, ${iso('opened_at')}, ${iso('resolved_at')} from public.pipeline_alerts where ${window}
      union all
      select 'conversion_alerts', id::text, kind, subject, ${iso('opened_at')}, ${iso('resolved_at')} from public.conversion_alerts where ${window}`)
    .map((a) => ({ table: a.t, id: a.id, kind: a.kind, subject: a.subject, opened_day: dayInZone(a.o, timezone), resolved_day: a.r ? dayInZone(a.r, timezone) : null }));
  const botDays = query(`select day::text as day, sum(hits)::bigint as hits from public.aggregate_filtered_daily
      where site_id = ${S} and day between ${lit(from)}::date and ${lit(to)}::date group by day order by day`)
    .map((b) => ({ day: b.day, hits: Number(b.hits) }));

  mkdirSync(out, { recursive: true });
  const file = path.join(out, `${site}.json`);
  writeFileSync(file, JSON.stringify({ version: 1, from, to, site: { timezone, goal_ids: goalIds }, forms, series, changes, alerts, botDays }));
  console.log(`export-series: ${Object.keys(series).length} series, ${changes.length} changes, ${alerts.length} alerts → ${file}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
