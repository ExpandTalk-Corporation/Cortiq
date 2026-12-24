#!/usr/bin/env node
// Measurement Intelligence backtest (spec §14.1, §14.3). Replays a dataset (export-series.mjs output, or the synthetic
// fixture) day by day through the same runOnce() the Edge Function calls, injects the §14.1 scenarios on a time split,
// resamples whole weeks for natural variation, and reports the gate metrics, projected emails and candidate false alarms.
//
// Usage: node scripts/measurement-intel/backtest.mjs <dataset.json ...> [--inject] [--split dev|validation|test]
//          [--repeats N] [--seed N] [--labels <file>]
//        node scripts/measurement-intel/backtest.mjs --synthetic [--inject] [...]
// Labels (default MI_LABELS): JSON [{ "name", "from", "to", "site"? }] — outside the repo, real labels name sites.
// "site" matches the dataset file name without .json; a label without it applies to every dataset.
// The test split is evaluated once per detector + rules version (printed with the report); re-tuning after looking at
// it needs a version bump.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { MemoryStore } from '../../supabase/functions/_shared/measurement-intel/memory-store.ts';
import { DETECTOR_SETTLE_HOURS, runOnce } from '../../supabase/functions/_shared/measurement-intel/run.ts';
import { DETECTOR_VERSION, DIAGNOSIS_RULES_VERSION, THRESHOLDS as T } from '../../supabase/functions/_shared/measurement-intel/thresholds.ts';
import { SUPPORT } from '../../supabase/functions/_shared/measurement-intel/diagnosis.ts';
import { SERIES, seriesForChange } from '../../supabase/functions/_shared/measurement-intel/series.ts';
import { addDays, zonedMidnightUtc } from '../../supabase/functions/_shared/site-time.ts';

const HOUR = 3_600_000;
const FAULT = ['measurement_fault', 'mixed'];

/** Spec §14.1 scenarios. len = label days; span = days the scenario needs from its first day. */
export const SCENARIOS = {
  form_zero: { cls: 'technical', len: 7, span: 7, expect: FAULT },
  consent_halved: { cls: 'technical', len: 7, span: 7, expect: FAULT },
  goal_double: { cls: 'technical', len: 7, span: 7, expect: null },   // upward: `unknown` until PR 3 health evidence
  traffic_up_30: { cls: 'real', len: 14, span: 14, factor: 1.3, sustained: true },
  traffic_up_80: { cls: 'real', len: 14, span: 14, factor: 1.8, sustained: true },
  traffic_down_40: { cls: 'real', len: 14, span: 14, factor: 0.6, sustained: true },
  holiday_dip: { cls: 'real', len: 4, span: 4, factor: 0.5, sustained: false },
  bot_burst: { cls: 'bot', len: 1, span: 1 },
  tracking_mode: { cls: 'config', len: 7, span: 14, setting: 'tracking_mode' },
  goal_edited: { cls: 'config', len: 7, span: 14, setting: 'conversion_goals' },
  timezone: { cls: 'config', len: 7, span: 14, setting: 'timezone' },
};

/** mulberry32: small, deterministic, good enough for picking days and weeks. */
export function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const daysFrom = (day, n) => Array.from({ length: n }, (_, i) => addDays(day, i));
const dayCount = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;
const later = (a, b) => (a > b ? a : b);
const earlier = (a, b) => (a < b ? a : b);

function allDays(data) {
  const set = new Set();
  for (const points of Object.values(data.series)) for (const p of points) set.add(p.day);
  return [...set].sort();
}

function measuredDays(data) {
  const set = new Set();
  for (const points of Object.values(data.series)) for (const p of points) if (p.coverage === 'measured') set.add(p.day);
  return [...set].sort();
}

/** Applies fn(point) to the measured points of one target inside the days; returns how many changed. */
function mutate(data, key, days, fn) {
  let n = 0;
  for (const p of data.series[key] ?? []) {
    if (p.coverage !== 'measured' || !days.has(p.day)) continue;
    fn(p);
    n++;
  }
  return n;
}

/** Multiplies the targets by f on the days; a rate series scales numerator and denominator together. */
function scale(data, keys, days, f) {
  let n = 0;
  for (const key of keys) {
    const rate = SERIES[key.split('|')[0]]?.rate === true;
    n += mutate(data, key, days, (p) => {
      p.value = Math.round(p.value * f);
      if (rate && p.denominator !== null) p.denominator = Math.round(p.denominator * f);
    });
  }
  return n;
}

const traffic = (data) => Object.keys(data.series).filter((k) => !k.startsWith('server_hits|'));

function addChange(data, day, setting) {
  const changed_at = new Date(zonedMidnightUtc(day, data.site.timezone).getTime() + 9 * HOUR).toISOString();
  data.changes.push({ changed_at, day, kind: 'setting', setting, source: 'site_change_log' });
}

export function injectFault(input, { kind, day }) {
  const sc = SCENARIOS[kind];
  if (!sc) throw new Error(`unknown scenario ${kind}`);
  const data = structuredClone(input);
  const labelDays = daysFrom(day, sc.len);
  const onwards = new Set(allDays(data).filter((d) => d >= day));
  const first = (n) => new Set(daysFrom(day, n));
  let changed = 0;
  if (kind === 'form_zero') {
    const form = data.forms[0];
    if (!form) return { data: input, label: null, skipped: 'no form' };
    changed += mutate(data, `form_completions|${form}|`, first(7), (p) => { p.value = 0; });
    mutate(data, `form_completion_rate|${form}|`, first(7), (p) => { p.value = 0; });
  } else if (kind === 'consent_halved') {
    changed += mutate(data, 'consent_choices||', first(7), (p) => { p.value = Math.round(p.value / 2); });
    mutate(data, 'analytics_accept_rate||', first(7), (p) => {
      p.value = Math.round(p.value / 2);
      p.denominator = Math.round(p.denominator / 2);
    });
  } else if (kind === 'goal_double') {
    for (const key of Object.keys(data.series).filter((k) => k.startsWith('goal_conversions|'))) {
      changed += mutate(data, key, first(7), (p) => { p.value *= 2; });
    }
  } else if (sc.cls === 'real') {
    changed += scale(data, traffic(data), sc.sustained ? onwards : first(sc.len), sc.factor);
  } else if (kind === 'bot_burst') {
    for (const key of ['page_views||', 'aggregate_visits||']) {
      let extra = 0;
      if (mutate(data, key, first(1), (p) => { extra = p.value * 2; p.value += extra; }) === 0) continue;
      changed++;
      const bot = data.botDays.find((b) => b.day === day);
      if (bot) bot.hits += extra; else data.botDays.push({ day, hits: extra });
      break;
    }
  } else if (kind === 'tracking_mode') {
    const hit = new Set(seriesForChange('tracking_mode'));
    changed += scale(data, Object.keys(data.series).filter((k) => hit.has(k.split('|')[0])), onwards, 0.5);
  } else if (kind === 'goal_edited') {
    changed += scale(data, Object.keys(data.series).filter((k) => k.startsWith('goal_conversions|')), onwards, 2);
  } else if (kind === 'timezone') {
    changed += scale(data, traffic(data), first(1), 0.55);
  }
  if (changed === 0) return { data: input, label: null, skipped: 'no measured data' };
  if (sc.setting) addChange(data, day, sc.setting);
  return { data, label: { name: `inject:${kind}`, from: day, to: labelDays[labelDays.length - 1] } };
}

/** Time split of the measured days (§14.1): 60 % development, 20 % validation, 20 % test; one seed per split. */
export function splitDays(data, seed = 0) {
  const days = measuredDays(data);
  const n = days.length;
  const a = Math.round(n * 0.6);
  const b = Math.round(n * 0.8);
  const part = (i, j, k) => ({ from: days[i], to: days[j - 1], seed: seed + k });
  return { dev: part(0, a, 1), validation: part(a, b, 2), test: part(b, n, 3) };
}

/** Block bootstrap by week (§14.1 natural variation): whole 7-day blocks from the first day, so weekdays are kept. */
export function resampleWeeks(input, seed) {
  const days = allDays(input);
  const blocks = Math.floor(days.length / 7);
  const r = rng(seed);
  const source = new Map();   // output day → input day, in day order
  for (let w = 0; w < blocks; w++) {
    const j = Math.floor(r() * blocks);
    for (let k = 0; k < 7; k++) source.set(days[w * 7 + k], days[j * 7 + k]);
  }
  const remap = (rows) => {
    const by = new Map(rows.map((p) => [p.day, p]));
    const out = [];
    for (const [day, from] of source) { const p = by.get(from); if (p) out.push({ ...p, day }); }
    return out;
  };
  return {
    version: input.version, from: days[0], to: days[blocks * 7 - 1],
    site: structuredClone(input.site), forms: [...input.forms],
    series: Object.fromEntries(Object.entries(input.series).map(([k, pts]) => [k, remap(pts)])),
    changes: [], alerts: [], botDays: remap(input.botDays),
  };
}

export async function replay(data, { from, to, onDay } = {}) {
  const days = allDays(data);
  const first = from ?? addDays(days[0], T.fallbackDays);
  const last = to ?? days[days.length - 1];
  const tz = data.site.timezone;
  const copy = structuredClone(data);
  const store = new MemoryStore({ site: { id: 'backtest', timezone: tz, goal_ids: copy.site.goal_ids },
    series: copy.series, forms: copy.forms, changes: copy.changes, botDays: copy.botDays });
  // The days before `first` count as evaluated, so the catch-up window claims only the replayed day.
  for (let i = T.catchUpDays - 1; i >= 1; i--) {
    const day = addDays(first, -i);
    store.runs.push({ id: `seed-${day}`, day, attempts: 1, status: 'ok', claimed_at: 0,
      detector_version: DETECTOR_VERSION, rules_version: DIAGNOSIS_RULES_VERSION, error: null, counts: null });
  }
  const seen = new Map();
  let evaluated = 0;
  for (let day = first; day <= last; day = addDays(day, 1)) {
    // What the cron would see on that day: an alert resolved later is still open.
    store.alertsList = data.alerts.filter((a) => a.opened_day <= day)
      .map((a) => ({ ...a, resolved_day: a.resolved_day && a.resolved_day <= day ? a.resolved_day : null }));
    onDay?.(day, store);
    store.now = new Date(zonedMidnightUtc(addDays(day, 1), tz).getTime() + (DETECTOR_SETTLE_HOURS + 1) * HOUR);
    const sum = await runOnce(store);
    if (sum.failed > 0) throw new Error(`replay ${day}: ${store.runs.find((r) => r.day === day)?.error ?? 'run failed'}`);
    evaluated += sum.days;
    for (const i of store.incidents) {
      let e = seen.get(i.id);
      if (!e) { e = { id: i.id, opened: day, resolved: null, immediateOn: null, confirmedFault: false }; seen.set(i.id, e); }
      if (i.immediate && !e.immediateOn) e.immediateOn = day;
      if (i.status === 'resolved' && !e.resolved) e.resolved = day;
      e.confirmedFault ||= (store.quality.get(i.id) ?? []).some((q) => q.status === 'confirmed_fault');
      Object.assign(e, { day_from: i.day_from, day_to: i.day_to, headline: i.headline_cause, support: i.headline_support });
    }
  }
  return { from: first, to: last, evaluated, anomalies: store.anomalies.length, incidents: [...seen.values()] };
}

const overlaps = (i, l) => i.day_from <= l.to && i.day_to >= l.from;

export function summarize(result, labels = []) {
  const days = dayCount(result.from, result.to);
  const immediate = result.incidents.filter((i) => i.immediateOn).length;
  const digestDays = new Set();
  for (const i of result.incidents) {
    if (i.immediateOn !== i.opened) digestDays.add(i.opened);
    if (i.resolved) digestDays.add(i.resolved);
  }
  const labelRows = labels.map((l) => {
    const hits = result.incidents.filter((i) => overlaps(i, l));
    return { ...l, detected: hits.length > 0, headlines: hits.map((i) => i.headline) };
  });
  const falseAlarms = result.incidents.filter((i) => !labels.some((l) => overlaps(i, l)))
    .map(({ id, day_from, day_to, headline }) => ({ id, day_from, day_to, headline }));
  const byHeadline = {};
  for (const i of result.incidents) byHeadline[i.headline] = (byHeadline[i.headline] ?? 0) + 1;
  return {
    from: result.from, to: result.to, days, anomalies: result.anomalies, incidents: result.incidents.length, byHeadline,
    immediateEmails: immediate, digestDays: digestDays.size, emailsPerDay: (immediate + digestDays.size) / days,
    labels: labelRows, falseAlarms,
    gate: {
      allLabelsDetected: labelRows.every((l) => l.detected),
      immediatePer30Days: (immediate * 30) / days,
      digestDaysPerWeek: (digestDays.size * 7) / days,
    },
  };
}

/** A deterministic first day for a scenario inside the split, after the same-weekday baseline exists. */
function pickDay(data, split, index, repeat, span) {
  const days = allDays(data);
  const lo = later(split.from, addDays(days[0], T.sameWeekdayMin * 7 + 7));
  const hi = earlier(split.to, addDays(days[days.length - 1], -(span - 1)));
  const range = days.filter((d) => d >= lo && d <= hi);
  if (!range.length) return null;
  const r = rng(split.seed * 7919 + index * 131 + repeat);
  return range[Math.floor(r() * range.length)];
}

export async function runBacktest(data, { split = 'dev', seed = 0, repeats = 1, labels = [] } = {}) {
  const range = splitDays(data, seed)[split];
  if (!range) throw new Error(`unknown split ${split}`);
  const days = allDays(data);
  const last = days[days.length - 1];
  const runs = [];
  const skipped = [];
  const names = Object.keys(SCENARIOS);
  for (let rep = 0; rep < repeats; rep++) {
    for (const [index, scenario] of names.entries()) {
      const sc = SCENARIOS[scenario];
      const day = pickDay(data, range, index, rep, sc.span);
      if (!day) { skipped.push(`${scenario}: split too short`); continue; }
      const inj = injectFault(data, { kind: scenario, day });
      if (!inj.label) { skipped.push(`${scenario}: ${inj.skipped}`); continue; }
      const result = await replay(inj.data, { from: addDays(day, -7), to: earlier(addDays(inj.label.to, 14), last) });
      runs.push({ scenario, cls: sc.cls, day, label: inj.label, result });
    }
  }
  const from = later(range.from, addDays(days[0], T.sameWeekdayMin * 7));
  const natural = [];
  let base = null;
  if (from <= range.to) {
    for (let rep = 0; rep < repeats; rep++) {
      const sample = resampleWeeks(data, range.seed * 1000 + rep);
      natural.push(await replay(sample, { from, to: earlier(range.to, sample.to) }));
    }
    const inSplit = labels.filter((l) => l.from <= range.to && l.to >= range.from);
    base = summarize(await replay(data, { from, to: range.to }), inSplit);
  }
  return { split, range, versions: { detector: DETECTOR_VERSION, rules: DIAGNOSIS_RULES_VERSION }, runs, natural, base, skipped };
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const share = (rows, fn) => (rows.length ? rows.filter(fn).length / rows.length : null);
const atLeastModerate = (support) => SUPPORT.indexOf(support) >= SUPPORT.indexOf('moderate');

/** The §14.3 metrics the backtest can compute (duplicate notifications and disclosure are measured elsewhere). */
export function gateMetrics(bt) {
  const hits = (run) => run.result.incidents.filter((i) => overlaps(i, run.label));
  const of = (cls) => bt.runs.filter((r) => r.cls === cls);
  const technical = of('technical');
  const real = of('real');
  const naturalIncidents = bt.natural.flatMap((n) => n.incidents);
  const all = bt.runs.reduce((n, r) => n + r.result.incidents.length, 0) + naturalIncidents.length;
  const matched = bt.runs.reduce((n, r) => n + hits(r).length, 0);
  const timing = {};
  for (const r of bt.runs) {
    const t = (timing[r.scenario] ??= { ttd: [], ttr: [] });
    const h = hits(r);
    if (!h.length) continue;
    t.ttd.push(dayCount(r.label.from, h.map((i) => i.opened).sort()[0]) - 1);
    if (h.every((i) => i.resolved)) t.ttr.push(dayCount(r.label.to, h.map((i) => i.resolved).sort().at(-1)) - 1);
  }
  const m = {
    runs: bt.runs.length,
    recallTechnical: share(technical, (r) => hits(r).length > 0),
    technicalHeadlineOk: share(technical.filter((r) => SCENARIOS[r.scenario].expect),
      (r) => hits(r).some((i) => SCENARIOS[r.scenario].expect.includes(i.headline))),
    precision: all ? matched / all : null,
    falseConfirmedFault: [...real.flatMap((r) => r.result.incidents), ...naturalIncidents].filter((i) => i.confirmedFault).length,
    realChangeAsFault: share(real, (r) => r.result.incidents.some((i) => i.headline === 'measurement_fault' && atLeastModerate(i.support))),
    realChangeOk: share(real, (r) => !r.result.incidents.some((i) => ['measurement_fault', 'bot_traffic', 'mixed'].includes(i.headline))),
    botOk: share(of('bot'), (r) => hits(r).every((i) => i.headline === 'bot_traffic')),
    configOk: share(of('config'), (r) => hits(r).some((i) => ['configuration_change', 'mixed'].includes(i.headline))),
    ttd: Object.fromEntries(Object.entries(timing).map(([k, v]) => [k, mean(v.ttd)])),
    ttr: Object.fromEntries(Object.entries(timing).map(([k, v]) => [k, mean(v.ttr)])),
    immediatePer30Days: bt.base?.gate.immediatePer30Days ?? null,
    digestDaysPerWeek: bt.base?.gate.digestDaysPerWeek ?? null,
    falseAlarms: naturalIncidents.length,
  };
  return {
    ...m,
    pass: {
      recall: m.recallTechnical !== null && m.recallTechnical >= 0.95,
      precision: m.precision === null || m.precision >= 0.8,
      noFalseConfirmed: m.falseConfirmedFault === 0,
      realChange: m.realChangeAsFault !== null && m.realChangeAsFault <= 0.05,
      emailBudget: m.immediatePer30Days !== null && m.immediatePer30Days <= 1 && m.digestDaysPerWeek <= 2,
    },
  };
}

async function main(argv) {
  const valueAt = new Set();
  const opt = (name, fallback) => {
    const i = argv.indexOf(name);
    if (i < 0) return fallback;
    valueAt.add(i + 1);
    return argv[i + 1];
  };
  const labelFile = opt('--labels', process.env.MI_LABELS);
  const split = opt('--split', 'dev');
  const repeats = Number(opt('--repeats', '1'));
  const seed = Number(opt('--seed', '0'));
  const files = argv.filter((a, i) => !a.startsWith('--') && !valueAt.has(i));
  const allLabels = labelFile ? JSON.parse(readFileSync(labelFile, 'utf8')) : [];
  const sets = [];
  if (argv.includes('--synthetic')) {
    const { syntheticSite } = await import('../../tests/measurement-intel/fixtures/synthetic.mjs');
    sets.push(['synthetic', syntheticSite()]);
  }
  for (const f of files) sets.push([path.basename(f, '.json'), JSON.parse(readFileSync(f, 'utf8'))]);
  if (!sets.length || !Number.isInteger(repeats) || repeats < 1 || !Number.isInteger(seed)) {
    console.error('usage: backtest.mjs <dataset.json ...> | --synthetic  [--inject] [--split dev|validation|test] [--repeats N] [--seed N] [--labels <file>]');
    process.exit(2);
  }
  const out = { versions: { detector: DETECTOR_VERSION, rules: DIAGNOSIS_RULES_VERSION }, sites: {},
    total: { incidents: 0, immediateEmails: 0, emailsPerDay: 0, resendFreePerDay: 100 } };
  for (const [name, data] of sets) {
    const labels = allLabels.filter((l) => !l.site || l.site === name);
    const s = summarize(await replay(data), labels);
    const entry = { ...s };
    if (argv.includes('--inject')) {
      const bt = await runBacktest(data, { split, seed, repeats, labels });
      entry.backtest = { split: bt.split, range: bt.range, skipped: bt.skipped, base: bt.base, metrics: gateMetrics(bt),
        runs: bt.runs.map(({ scenario, day, label, result }) => ({ scenario, day, label,
          incidents: result.incidents.map(({ day_from, day_to, headline, support, confirmedFault }) => ({ day_from, day_to, headline, support, confirmedFault })) })) };
    }
    out.sites[name] = entry;
    out.total.incidents += s.incidents;
    out.total.immediateEmails += s.immediateEmails;
    out.total.emailsPerDay += s.emailsPerDay;
  }
  console.log(JSON.stringify(out, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
