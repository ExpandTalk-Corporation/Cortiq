# Measurement Intelligence PR 2 — Detector, diagnosis and incidents (shadow) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every hour, CortIQ checks yesterday's site day for every active site. It opens and resolves anomalies per series, groups them into incidents, and gives each incident a deterministic diagnosis with evidence and data quality periods. Everything stays in shadow mode: only admins can see it, and nothing is sent.

**Architecture:**
- Pure TypeScript under `supabase/functions/_shared/measurement-intel/`:
  - `thresholds.ts`: every number.
  - `baseline.ts`: one day's verdict for one series.
  - `detect.ts`: open, extend or resolve.
  - `diagnosis.ts`: evidence → ranked hypotheses.
  - `collect.ts`: anomalies + sibling series + changes + alerts → evidence.
  - `incidents.ts`: grouping, quality rows, resolution.
  - `run.ts`: one site run over a `Store` interface.
  - `memory-store.ts`: in-memory `Store` for the tests and the backtest.
  - `supabase-store.ts`: `Store` over the service-role client.
- One migration adds:
  - `measurement_anomalies`, `measurement_incidents`, `measurement_intel_site_state`;
  - the incident foreign key on `measurement_quality_periods`, with a shadow-aware owner policy;
  - two RPCs (`mi_replace_incident_quality`, `mi_top_forms`);
  - the hourly cron and its Vault secret;
  - the redefined retention function.
- The `measurement-intel` Edge Function runs `runSite` for each active site. It sends no email, calls no AI and sets no notify flag.
- Two local scripts (`export-series.mjs`, `backtest.mjs`) replay real or synthetic data through the same `runSite`. Real exports stay outside the repo.

**Tech Stack:** TypeScript run by Node 24 type stripping (tests import `.ts` directly), node:test, PGlite foundation tests, the edge harness (`tests/foundation/edge-harness.mjs`), Supabase Postgres (RLS, pg_cron, pg_net, Vault).

**Spec:** `docs/superpowers/specs/2026-12-16-measurement-intelligence-design.md` §7.3–§9, §10, §14, §15 (retention), §16 (tests). Index and planning decisions: `docs/superpowers/plans/2026-12-16-measurement-intelligence-index.md`. PR 1 (`…-pr1-data-model.md`, merged #283) must be in main: this PR reads `get_measurement_series`, `site_changes`, `measurement_quality_periods`, `series.ts` and `evidence.ts`, and redefines `measurement_intel_retention()`.

## Global Constraints

- The migration version comes only from the script. In the PR worktree, run `node scripts/next-migration.mjs measurement_incidents` and create the file it prints. Never pick a version by hand. Never edit a `*_ontology_sync.sql` migration.
- The migration ends with `NOTIFY pgrst, 'reload schema';`. The cron schedule runs only when `pg_cron`, `pg_net` and `supabase_vault` all exist (same block as `20261115000001_pipeline_freshness.sql`).
- Shadow mode (§14.2): `visible_to_owner` is always `false` in this PR. Owners see no anomaly, incident or incident quality row; admins (`public.has_role(auth.uid(), 'admin')`) see them all. No email, no AI call and no notify column is written.
- Detector thresholds come from `thresholds.ts` only.
  - Daily robust baseline when the expected value is at least 20 per day; otherwise a 7-day Poisson window.
  - Anomaly when |z| ≥ 4 (or p ≤ 0.001) **and** |relative change| ≥ 40 %.
  - Resolve after 2 measured ok days.
  - Rates need at least 10 events in the denominator (equal to `CONVERSION_ALERT_THRESHOLDS.spikeMinStarts`).
- `not_measured` and `unknown` days are never zero. The detector skips them, and they never count toward resolution.
- The diagnosis is deterministic and versioned (`DIAGNOSIS_RULES_VERSION`). The §8 hard guards each have a test:
  - one page or a tracker version change alone caps a cause at `weak`;
  - a time zone change is `configuration_change` `strong` and gets a `partial` quality day;
  - two `strong` causes give `mixed`;
  - `external_event` comes only from external evidence;
  - no cause is `strong` from `inferred` evidence alone.
- `confirmed_fault` needs confirmed observed evidence: an uptime alert (opened after two checks) or a sibling series steady while this one was a measured 0 on 2 or more days (§10).
- Retention (§15): anomalies and incidents 400 days after `day_to`. An incident's quality rows are deleted with it (FK `ON DELETE CASCADE`).
- New files never contain the strings `reported_channel` or `reportedChannel` (`tests/foundation/reported-channel-boundaries.test.mjs`). Never cut `toISOString()` to a day in `supabase/functions` (`site-day-static.test.mjs`); use `_shared/site-time.ts`.
- Real exports and incident labels never enter the repo. `export-series.mjs` refuses an output directory inside the repo. CI uses only the synthetic fixture in `tests/measurement-intel/fixtures/`.
- Code, comments and docs in English. Never name a customer, tested site, person or site id in code, tests, fixtures or commits (public repo). Never commit `.env`, keys or tokens.

## Review Focus

1. **A site day that is `not_measured` in the middle of a recovery** (snippet down for a day right after the fault is fixed). That day must neither resolve nor extend the anomaly. Two measured ok days still resolve it, whether or not they are consecutive. Pinned in Task 2, test "a not_measured day between two ok days does not block resolution".
2. **A goal deleted from the site's goal list while the cron runs.** `get_measurement_series` raises 22023 "unknown goal". That one target is skipped and counted, and the rest of the site and the other sites still run. Pinned in Task 5, test "an unknown goal is skipped and the site still finishes", and in Task 7, test "one failing site does not stop the others".
3. **The cron misses hours or days** (deploy, outage). Each site catches up on at most 3 days. It evaluates every missed day once, never today, and never the same day twice. Pinned in Task 5, test "dueDays catches up at most 3 days and never repeats a day".
4. **A shadow incident's quality rows** (`suspected_fault` on the owner's data). The owner's dashboard reads `measurement_quality_periods`, so those rows must stay hidden until the incident is visible, while coverage rows without an incident stay visible. Pinned in Task 6, test "owners never see quality rows of a shadow incident".
5. **A sparse series** (2 form completions a day). A normal quiet day must not open an anomaly. Seven days at zero must. Pinned in Task 1, tests "weekly Poisson: a quiet week is not an anomaly" and "weekly Poisson: a whole week at zero is".

---

## File structure

| File | Responsibility |
|---|---|
| `supabase/functions/_shared/measurement-intel/thresholds.ts` (create) | `DETECTOR_VERSION`, `DIAGNOSIS_RULES_VERSION`, `THRESHOLDS` (no imports) |
| `supabase/functions/_shared/measurement-intel/baseline.ts` (create) | `evaluateDay()`: daily robust, weekly Poisson and rate verdicts; Poisson helpers |
| `supabase/functions/_shared/measurement-intel/detect.ts` (create) | `stepSeries()`: open / extend / resolve / none |
| `supabase/functions/_shared/measurement-intel/diagnosis.ts` (create) | `diagnose()`, `isImmediate()`, `alertWeight()`, `CAUSES`, `SUPPORT` |
| `supabase/functions/_shared/measurement-intel/collect.ts` (create) | `collectEvidence()`, `SIBLINGS`, `siblingSubject()`, `changeRef()`, `refKeys()`, `targetKey()`, row types |
| `supabase/functions/_shared/measurement-intel/incidents.ts` (create) | `chooseIncident()`, `qualityRows()`, `incidentResolved()`, `IncidentRow`, `QualityPeriodInput` |
| `supabase/functions/_shared/measurement-intel/run.ts` (create) | `Store`, `runSite()`, `dueDays()`, `SeriesError`, counts |
| `supabase/functions/_shared/measurement-intel/memory-store.ts` (create) | `MemoryStore` (tests + backtest) |
| `supabase/functions/_shared/measurement-intel/supabase-store.ts` (create) | `SupabaseStore` over the service-role client |
| `supabase/functions/measurement-intel/index.ts` (create) | Hourly cron entry |
| `supabase/config.toml` (modify) | `[functions.measurement-intel] verify_jwt = false` |
| `supabase/migrations/<version>_measurement_incidents.sql` (create) | Tables, RLS, FK, RPCs, cron secret + schedule, retention |
| `scripts/measurement-intel/export-series.mjs` (create) | Read-only export of one site to a directory outside the repo |
| `scripts/measurement-intel/backtest.mjs` (create) | `injectFault`, `replay`, `summarize`; CLI |
| `tests/measurement-intel/fixtures/synthetic.mjs` (create) | 200 deterministic synthetic days |
| `tests/foundation/measurement-intel-fixture.mjs` (modify) | `has_role` stub + the new migration |
| `tests/foundation/mi-baseline.test.mjs` (create) | Task 1 |
| `tests/foundation/mi-detect.test.mjs` (create) | Task 2 |
| `tests/foundation/mi-diagnosis.test.mjs` (create) | Task 3 |
| `tests/foundation/mi-collect.test.mjs` (create) | Task 4 |
| `tests/foundation/mi-run.test.mjs` (create) | Task 5 |
| `tests/foundation/measurement-incidents.test.mjs` (create) | Task 6 (PGlite) |
| `tests/foundation/mi-supabase-store.test.mjs` (create) | Task 7 (store mapping) |
| `tests/foundation/measurement-intel-edge.test.mjs` (create) | Task 7 (edge harness) |
| `tests/foundation/measurement-intel-backtest.test.mjs` (create) | Task 8 |
| `CLAUDE.md` (modify) | "Measurement Intelligence" section |
| `docs/superpowers/plans/2026-12-16-measurement-intelligence-index.md` (modify) | Status line |

Run every test file with `node --test tests/foundation/<file>`. The full suite is `node --test tests/foundation/*.test.mjs`.

Shared test helper, used in Tasks 1–5 (each test file defines it locally, since tests are independent):

```js
import { addDays } from '../../supabase/functions/_shared/site-time.ts';
const DAY0 = '2026-06-01';
/** values[i] is day DAY0 + i; null = not_measured. denominators optional (rates). */
const pts = (values, denominators = null) => values.map((v, i) => ({
  day: addDays(DAY0, i),
  value: v === null ? null : v,
  denominator: denominators ? denominators[i] : null,
  coverage: v === null ? 'not_measured' : 'measured',
}));
const dayN = (i) => addDays(DAY0, i);
```

---

### Task 1: Thresholds and the baseline

**Files:**
- Create: `supabase/functions/_shared/measurement-intel/thresholds.ts`
- Create: `supabase/functions/_shared/measurement-intel/baseline.ts`
- Test: `tests/foundation/mi-baseline.test.mjs`

**Interfaces:**
- Consumes: `SeriesPoint` from `series.ts`; `addDays` from `../site-time.ts`; `CONVERSION_ALERT_THRESHOLDS` from `../conversion-alerts.ts` (test only).
- Produces:
  - `THRESHOLDS`, `DETECTOR_VERSION = 'mi-detector-1'`, `DIAGNOSIS_RULES_VERSION = 'mi-diagnosis-1'`.
  - `type Method = 'daily' | 'weekly_poisson' | 'rate'`.
  - `type AnomalyKind = 'drop' | 'spike' | 'zero_while_active' | 'rate_shift'`.
  - `type VerdictStatus = 'ok' | 'anomaly' | 'not_measured' | 'insufficient_history' | 'insufficient_data'`.
  - `interface Band { median: number; low: number; high: number; p?: number }`.
  - `interface Verdict { status; method: Method | null; kind: AnomalyKind | null; observed: number | null; expected: Band | null; score: number | null; p: number | null; relChange: number | null; windowDays: 1 | 7 | null }`.
  - `evaluateDay(points: SeriesPoint[], day: string, excluded?: Set<string>, opts?: { rate?: boolean }): Verdict`.
  - Helpers: `median`, `mad`, `lnGamma`, `poissonLower(k, λ)` = P(X ≤ k), `poissonUpper(k, λ)` = P(X ≥ k).

- [ ] **Step 1: Write the failing test**

`tests/foundation/mi-baseline.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../../supabase/functions/_shared/site-time.ts';
import { THRESHOLDS, DETECTOR_VERSION, DIAGNOSIS_RULES_VERSION } from '../../supabase/functions/_shared/measurement-intel/thresholds.ts';
import { CONVERSION_ALERT_THRESHOLDS } from '../../supabase/functions/_shared/conversion-alerts.ts';
import { evaluateDay, lnGamma, poissonLower, poissonUpper, median, mad } from '../../supabase/functions/_shared/measurement-intel/baseline.ts';

const DAY0 = '2026-06-01';
const pts = (values, denominators = null) => values.map((v, i) => ({
  day: addDays(DAY0, i), value: v === null ? null : v,
  denominator: denominators ? denominators[i] : null, coverage: v === null ? 'not_measured' : 'measured',
}));
const dayN = (i) => addDays(DAY0, i);
const flat = (n, v) => Array.from({ length: n }, () => v);
const close = (a, b, eps = 1e-4) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

test('versions and thresholds; the rate floor equals the conversion alert floor', () => {
  assert.equal(DETECTOR_VERSION, 'mi-detector-1');
  assert.equal(DIAGNOSIS_RULES_VERSION, 'mi-diagnosis-1');
  assert.equal(THRESHOLDS.rateMinDenominator, CONVERSION_ALERT_THRESHOLDS.spikeMinStarts);
  assert.equal(THRESHOLDS.zThreshold, 4);
  assert.equal(THRESHOLDS.minRelativeChange, 0.4);
  assert.equal(THRESHOLDS.resolveDays, 2);
});

test('math helpers', () => {
  close(lnGamma(5), Math.log(24));
  close(lnGamma(0.5), Math.log(Math.sqrt(Math.PI)));
  close(poissonLower(0, 1), Math.exp(-1));
  close(poissonUpper(3, 1), 1 - Math.exp(-1) * 2.5);
  close(poissonLower(2, 10), Math.exp(-10) * 61, 1e-7);
  assert.equal(poissonUpper(0, 5), 1);
  close(poissonUpper(400, 5), 0, 1e-12); // far tail terminates
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(mad([1, 1, 2, 2, 4, 6, 9]), 1);
});

test('daily: a flat 100 series flags a halving, a zero and a spike, not a +30 % day', () => {
  const at = (v) => evaluateDay(pts([...flat(99, 100), v]), dayN(99));
  const ok = at(100);
  assert.equal(ok.status, 'ok');
  assert.equal(ok.method, 'daily');
  assert.deepEqual(ok.expected, { median: 100, low: 60, high: 140 });
  const drop = at(50);
  assert.equal(drop.status, 'anomaly'); assert.equal(drop.kind, 'drop'); close(drop.score, -5); close(drop.relChange, -0.5);
  assert.equal(at(0).kind, 'zero_while_active');
  assert.equal(at(170).kind, 'spike');
  assert.equal(at(130).status, 'ok');   // z = 3
});

test('daily: noise widens the band', () => {
  // Alternating 80/120: the same weekday also alternates (7 is odd), median 100, MAD 20.
  const v = Array.from({ length: 99 }, (_, i) => (i % 2 ? 120 : 80));
  const r = evaluateDay(pts([...v, 40]), dayN(99));
  assert.equal(r.status, 'ok', 'z ≈ -2 although the value fell 60 %');
});

test('daily: not_measured, insufficient history and the 28-day fallback', () => {
  assert.equal(evaluateDay(pts([...flat(99, 100), null]), dayN(99)).status, 'not_measured');
  assert.equal(evaluateDay(pts(flat(10, 100)), dayN(9)).status, 'insufficient_history');
  // 20 days: only 2 same weekdays, but 19 days in the 28-day window.
  const r = evaluateDay(pts(flat(20, 100)), dayN(19));
  assert.equal(r.status, 'ok');
  assert.equal(r.expected.median, 100);
});

test('daily: excluded days leave the baseline', () => {
  const v = flat(100, 100);
  for (let w = 1; w <= 6; w++) v[99 - 7 * w] = 0;
  v[99] = 50;
  assert.equal(evaluateDay(pts(v), dayN(99)).status, 'ok', 'median of six 0s and six 100s is 50');
  const excluded = new Set([1, 2, 3, 4, 5, 6].map((w) => dayN(99 - 7 * w)));
  const r = evaluateDay(pts(v), dayN(99), excluded);
  assert.equal(r.status, 'anomaly');
  assert.equal(r.expected.median, 100);
});

test('weekly Poisson: a quiet week is not an anomaly', () => {
  const v = flat(100, 2);
  v[96] = 0;                                    // one quiet day: 12 against λ = 14
  const r = evaluateDay(pts(v), dayN(99));
  assert.equal(r.method, 'weekly_poisson');
  assert.equal(r.windowDays, 7);
  assert.equal(r.status, 'ok');
});

test('weekly Poisson: a whole week at zero is', () => {
  const v = flat(100, 2);
  for (let i = 93; i <= 99; i++) v[i] = 0;
  const r = evaluateDay(pts(v), dayN(99));
  assert.equal(r.status, 'anomaly');
  assert.equal(r.kind, 'zero_while_active');
  assert.equal(r.observed, 0);
  assert.equal(r.expected.median, 14);
  assert.ok(r.p <= THRESHOLDS.pThreshold);
});

test('weekly Poisson: too little volume or a gap in the current week', () => {
  assert.equal(evaluateDay(pts(flat(100, 1)), dayN(99)).status, 'insufficient_data', 'λ = 7 < 10');
  const v = flat(100, 2);
  v[95] = null;
  assert.equal(evaluateDay(pts(v), dayN(99)).status, 'insufficient_data');
});

test('rate: a completion rate falling to 0 is a rate shift; small denominators are not judged', () => {
  const den = flat(100, 100);
  const num = flat(100, 40);
  const ok = evaluateDay(pts(num, den), dayN(99), new Set(), { rate: true });
  assert.equal(ok.status, 'ok'); assert.equal(ok.method, 'rate'); close(ok.expected.median, 0.4);
  for (let i = 93; i <= 99; i++) num[i] = 0;
  const r = evaluateDay(pts(num, den), dayN(99), new Set(), { rate: true });
  assert.equal(r.status, 'anomaly'); assert.equal(r.kind, 'rate_shift'); assert.equal(r.observed, 0);
  assert.equal(evaluateDay(pts(flat(100, 0), flat(100, 1)), dayN(99), new Set(), { rate: true }).status,
    'insufficient_data', 'n1 = 7 < 10');
  assert.equal(evaluateDay(pts(flat(15, 4), flat(15, 10)), dayN(14), new Set(), { rate: true }).status,
    'insufficient_history', '8 reference days < 14');
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/foundation/mi-baseline.test.mjs`
Expected: FAIL with `Cannot find module …/thresholds.ts`.

- [ ] **Step 3: Write `thresholds.ts`**

```ts
// Measurement Intelligence detector and diagnosis numbers (spec §7.3, §8). No imports. Changing a number here changes
// what opens an anomaly; bump DETECTOR_VERSION (detector) or DIAGNOSIS_RULES_VERSION (diagnosis) with it.

export const DETECTOR_VERSION = 'mi-detector-1';
export const DIAGNOSIS_RULES_VERSION = 'mi-diagnosis-1';

export const THRESHOLDS = {
  minDailyExpected: 20,        // below this expected value per day the 7-day Poisson window is used
  minWeeklyExpected: 10,       // a 7-day expectation below this is too sparse to judge
  zThreshold: 4,
  pThreshold: 0.001,
  minRelativeChange: 0.4,      // and at least 40 % away from the expectation
  resolveDays: 2,              // measured ok days after the last anomalous day
  rateMinDenominator: 10,      // = CONVERSION_ALERT_THRESHOLDS.spikeMinStarts (test)
  sameWeekdayWeeks: 12,
  sameWeekdayMin: 6,
  fallbackDays: 28,
  fallbackMin: 14,
  catchUpDays: 3,              // a site that missed runs evaluates at most this many days
  historyDays: 91,             // series window read before the first due day
  siblingSteadyChange: 0.25,   // a sibling within ±25 % of its expectation is steady
  maxSubjects: 10,             // forms and goals evaluated per site
  botSignalFactor: 2,
  botSignalMin: 20,            // filtered hits per day
} as const;
```

- [ ] **Step 4: Write `baseline.ts`**

```ts
// One series, one site day → a verdict (spec §7.3). Daily robust baseline (same weekday, else 28 days) when the
// expectation is ≥ 20/day; otherwise a 7-day Poisson window with overdispersion; rates use a pooled binomial z.
// Only `measured` days count; a not_measured or unknown day is never a zero.
import type { SeriesPoint } from './series.ts';
import { THRESHOLDS as T } from './thresholds.ts';
import { addDays } from '../site-time.ts';

export type Method = 'daily' | 'weekly_poisson' | 'rate';
export type AnomalyKind = 'drop' | 'spike' | 'zero_while_active' | 'rate_shift';
export type VerdictStatus = 'ok' | 'anomaly' | 'not_measured' | 'insufficient_history' | 'insufficient_data';
export interface Band { median: number; low: number; high: number; p?: number }
export interface Verdict {
  status: VerdictStatus;
  method: Method | null;
  kind: AnomalyKind | null;
  observed: number | null;
  expected: Band | null;
  score: number | null;
  p: number | null;
  relChange: number | null;
  windowDays: 1 | 7 | null;
}

const EMPTY = { method: null, kind: null, observed: null, expected: null, score: null, p: null, relChange: null, windowDays: null };
const bare = (status: VerdictStatus, method: Method | null = null): Verdict => ({ ...EMPTY, status, method });

export function median(xs: number[]): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function mad(xs: number[]): number {
  const m = median(xs);
  return median(xs.map((x) => Math.abs(x - m)));
}

const LANCZOS = [676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
  12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];

export function lnGamma(z: number): number {
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lnGamma(1 - z);
  const x = z - 1;
  let a = 0.99999999999980993;
  for (let i = 0; i < 8; i++) a += LANCZOS[i] / (x + i + 1);
  const t = x + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

const logPmf = (i: number, lambda: number) => i * Math.log(lambda) - lambda - lnGamma(i + 1);

/** P(X ≤ k) for X ~ Poisson(λ). */
export function poissonLower(k: number, lambda: number): number {
  if (k < 0) return 0;
  if (lambda <= 0) return 1;
  let s = 0;
  for (let i = 0; i <= k; i++) s += Math.exp(logPmf(i, lambda));
  return Math.min(1, s);
}

/** P(X ≥ k) for X ~ Poisson(λ), summed from k upward (no 1 − x cancellation in the far tail). */
export function poissonUpper(k: number, lambda: number): number {
  if (k <= 0) return 1;
  if (lambda <= 0) return 0;
  let s = 0;
  for (let i = k; i < k + 100000; i++) {
    const t = Math.exp(logPmf(i, lambda));
    s += t;
    if (i > lambda && t <= s * 1e-12) break;
  }
  return Math.min(1, s);
}

const isMeasured = (p: SeriesPoint | undefined): p is SeriesPoint & { value: number } =>
  !!p && p.coverage === 'measured' && p.value !== null;

function countKind(observed: number, expected: number): AnomalyKind {
  if (observed === 0) return 'zero_while_active';
  return observed < expected ? 'drop' : 'spike';
}

/** Same weekday over 12 weeks (≥ 6), else the last 28 days (≥ 14); excluded days never count. */
function referenceValues(byDay: Map<string, SeriesPoint>, day: string, excluded: Set<string>): number[] | null {
  const take = (d: string) => { const p = byDay.get(d); return !excluded.has(d) && isMeasured(p) ? p.value : null; };
  const weekday: number[] = [];
  for (let w = 1; w <= T.sameWeekdayWeeks; w++) { const v = take(addDays(day, -7 * w)); if (v !== null) weekday.push(v); }
  if (weekday.length >= T.sameWeekdayMin) return weekday;
  const recent: number[] = [];
  for (let i = 1; i <= T.fallbackDays; i++) { const v = take(addDays(day, -i)); if (v !== null) recent.push(v); }
  return recent.length >= T.fallbackMin ? recent : null;
}

function dailyVerdict(obs: number, ref: number[]): Verdict {
  const med = median(ref);
  const s = Math.max(1.4826 * mad(ref), Math.sqrt(med), 1);
  const z = (obs - med) / s;
  const rel = (obs - med) / med;
  const expected = { median: med, low: Math.max(0, med - T.zThreshold * s), high: med + T.zThreshold * s };
  const hit = Math.abs(z) >= T.zThreshold && Math.abs(rel) >= T.minRelativeChange;
  return { status: hit ? 'anomaly' : 'ok', method: 'daily', kind: hit ? countKind(obs, med) : null, observed: obs,
    expected, score: z, p: null, relChange: rel, windowDays: 1 };
}

/** Sum of the 7 days ending on `end`, or null when one of them is not measured (or excluded when `skip` is given). */
function windowSum(byDay: Map<string, SeriesPoint>, end: string, skip: Set<string> | null): number | null {
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    const d = addDays(end, -i);
    const p = byDay.get(d);
    if (!isMeasured(p) || (skip && skip.has(d))) return null;
    sum += p.value;
  }
  return sum;
}

function weeklyVerdict(byDay: Map<string, SeriesPoint>, day: string, excluded: Set<string>): Verdict {
  const cur = windowSum(byDay, day, null);
  if (cur === null) return bare('insufficient_data', 'weekly_poisson');
  const sums: number[] = [];
  for (let w = 1; w <= T.sameWeekdayWeeks; w++) {
    const s = windowSum(byDay, addDays(day, -7 * w), excluded);
    if (s !== null) sums.push(s);
  }
  if (sums.length < T.sameWeekdayMin) return bare('insufficient_history', 'weekly_poisson');
  const lambda = median(sums);
  if (lambda < T.minWeeklyExpected) return bare('insufficient_data', 'weekly_poisson');
  const mean = sums.reduce((a, b) => a + b, 0) / sums.length;
  const variance = sums.reduce((a, b) => a + (b - mean) ** 2, 0) / sums.length;
  const phi = Math.max(1, mean > 0 ? variance / mean : 1);
  const k = Math.round(cur / phi);
  const p = cur < lambda ? poissonLower(k, lambda / phi) : poissonUpper(k, lambda / phi);
  const rel = (cur - lambda) / lambda;
  const sd = Math.sqrt(lambda * phi);
  const hit = p <= T.pThreshold && Math.abs(rel) >= T.minRelativeChange;
  return { status: hit ? 'anomaly' : 'ok', method: 'weekly_poisson', kind: hit ? countKind(cur, lambda) : null,
    observed: cur, expected: { median: lambda, low: Math.max(0, lambda - T.zThreshold * sd), high: lambda + T.zThreshold * sd, p },
    score: (cur - lambda) / sd, p, relChange: rel, windowDays: 7 };
}

function rateVerdict(byDay: Map<string, SeriesPoint>, day: string, excluded: Set<string>): Verdict {
  let x1 = 0, n1 = 0, x0 = 0, n0 = 0, refDays = 0;
  for (let i = 0; i < 7; i++) {
    const p = byDay.get(addDays(day, -i));
    if (isMeasured(p) && p.denominator !== null) { x1 += p.value; n1 += p.denominator; }
  }
  for (let i = 7; i <= 90; i++) {
    const d = addDays(day, -i);
    const p = byDay.get(d);
    if (excluded.has(d) || !isMeasured(p) || p.denominator === null || p.denominator <= 0) continue;
    x0 += p.value; n0 += p.denominator; refDays++;
  }
  if (refDays < T.fallbackMin) return bare('insufficient_history', 'rate');
  if (n1 < T.rateMinDenominator || n0 < T.rateMinDenominator) return bare('insufficient_data', 'rate');
  const p1 = x1 / n1, p0 = x0 / n0, pp = (x0 + x1) / (n0 + n1);
  const se = Math.sqrt(pp * (1 - pp) * (1 / n0 + 1 / n1));
  const z = se > 0 ? (p1 - p0) / se : 0;
  const rel = p0 > 0 ? (p1 - p0) / p0 : (p1 > 0 ? Infinity : 0);
  const half = T.zThreshold * Math.sqrt((p0 * (1 - p0)) / n1);
  const hit = Math.abs(z) >= T.zThreshold && Math.abs(rel) >= T.minRelativeChange;
  return { status: hit ? 'anomaly' : 'ok', method: 'rate', kind: hit ? 'rate_shift' : null, observed: p1,
    expected: { median: p0, low: Math.max(0, p0 - half), high: Math.min(1, p0 + half) }, score: z, p: null,
    relChange: Number.isFinite(rel) ? rel : null, windowDays: 7 };
}

/** The verdict for `day`. `excluded` = days of known anomalies or quality periods, left out of the baseline. */
export function evaluateDay(points: SeriesPoint[], day: string, excluded: Set<string> = new Set(),
  { rate = false }: { rate?: boolean } = {}): Verdict {
  const byDay = new Map(points.map((p) => [p.day, p]));
  const cur = byDay.get(day);
  if (!isMeasured(cur)) return bare('not_measured');
  if (rate) return rateVerdict(byDay, day, excluded);
  const ref = referenceValues(byDay, day, excluded);
  if (!ref) return bare('insufficient_history');
  if (median(ref) >= T.minDailyExpected) return dailyVerdict(cur.value, ref);
  return weeklyVerdict(byDay, day, excluded);
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `node --test tests/foundation/mi-baseline.test.mjs`
Expected: PASS (10 tests).

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/measurement-intel/thresholds.ts supabase/functions/_shared/measurement-intel/baseline.ts tests/foundation/mi-baseline.test.mjs
git commit -m "feat(mi): detector thresholds and per-day baseline verdicts"
```

---

### Task 2: Open, extend, resolve

**Files:**
- Create: `supabase/functions/_shared/measurement-intel/detect.ts`
- Test: `tests/foundation/mi-detect.test.mjs`

**Interfaces:**
- Consumes: `evaluateDay`, `Verdict` (Task 1); `THRESHOLDS.resolveDays`; `addDays`.
- Produces: `type StepAction = 'none' | 'open' | 'extend' | 'resolve'`; `stepSeries(points: SeriesPoint[], day: string, open: { day_to: string } | null, excluded: Set<string>, opts?: { rate?: boolean }): { action: StepAction; verdict: Verdict }`.

- [ ] **Step 1: Write the failing test**

`tests/foundation/mi-detect.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../../supabase/functions/_shared/site-time.ts';
import { stepSeries } from '../../supabase/functions/_shared/measurement-intel/detect.ts';

const DAY0 = '2026-06-01';
const pts = (values) => values.map((v, i) => ({ day: addDays(DAY0, i), value: v, denominator: null,
  coverage: v === null ? 'not_measured' : 'measured' }));
const dayN = (i) => addDays(DAY0, i);
const flat = (n, v) => Array.from({ length: n }, () => v);
const none = new Set();

test('an anomalous day opens, the next one extends', () => {
  const v = [...flat(99, 100), 0, 0];
  assert.equal(stepSeries(pts(v), dayN(99), null, none).action, 'open');
  const r = stepSeries(pts(v), dayN(100), { day_to: dayN(99) }, new Set([dayN(99)]));
  assert.equal(r.action, 'extend');
  assert.equal(r.verdict.kind, 'zero_while_active');
});

test('one ok day keeps it open; two resolve it', () => {
  const v = [...flat(99, 100), 0, 100, 100];
  const open = { day_to: dayN(99) };
  const ex = new Set([dayN(99)]);
  assert.equal(stepSeries(pts(v), dayN(100), open, ex).action, 'none');
  assert.equal(stepSeries(pts(v), dayN(101), open, ex).action, 'resolve');
});

test('a not_measured day between two ok days does not block resolution', () => {
  const v = [...flat(99, 100), 0, 100, null, 100];
  const open = { day_to: dayN(99) };
  const ex = new Set([dayN(99)]);
  assert.equal(stepSeries(pts(v), dayN(101), open, ex).action, 'none', 'not_measured: nothing to decide');
  assert.equal(stepSeries(pts(v), dayN(102), open, ex).action, 'resolve');
});

test('a measured non-ok day breaks the ok run', () => {
  // Day 101 is a measured 0 again: only day 102 counts as ok since then, so nothing resolves.
  const v = [...flat(99, 100), 0, 100, 0, 100];
  const r = stepSeries(pts(v), dayN(102), { day_to: dayN(99) }, new Set([dayN(99)]));
  assert.equal(r.action, 'none');
});

test('no open anomaly and an ok day: nothing', () => {
  assert.equal(stepSeries(pts(flat(100, 100)), dayN(99), null, none).action, 'none');
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/foundation/mi-detect.test.mjs`
Expected: FAIL with `Cannot find module …/detect.ts`.

- [ ] **Step 3: Write `detect.ts`**

```ts
// One step of the detector for one series (spec §7.3 steps 4–5): open on an anomalous day, extend while it lasts,
// resolve after THRESHOLDS.resolveDays measured ok days since the last anomalous day. not_measured days are skipped,
// never counted; any other non-ok day (anomaly, too little data) breaks the run of ok days.
import type { SeriesPoint } from './series.ts';
import type { Verdict } from './baseline.ts';
import { evaluateDay } from './baseline.ts';
import { THRESHOLDS } from './thresholds.ts';
import { addDays } from '../site-time.ts';

export type StepAction = 'none' | 'open' | 'extend' | 'resolve';

export function stepSeries(points: SeriesPoint[], day: string, open: { day_to: string } | null,
  excluded: Set<string>, opts: { rate?: boolean } = {}): { action: StepAction; verdict: Verdict } {
  const verdict = evaluateDay(points, day, excluded, opts);
  if (verdict.status === 'anomaly') return { action: open ? 'extend' : 'open', verdict };
  if (!open) return { action: 'none', verdict };
  let okDays = 0;
  for (let d = day; d > open.day_to; d = addDays(d, -1)) {
    const v = d === day ? verdict : evaluateDay(points, d, excluded, opts);
    if (v.status === 'not_measured') continue;
    if (v.status !== 'ok') break;
    okDays++;
  }
  return { action: okDays >= THRESHOLDS.resolveDays ? 'resolve' : 'none', verdict };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test tests/foundation/mi-detect.test.mjs`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/measurement-intel/detect.ts tests/foundation/mi-detect.test.mjs
git commit -m "feat(mi): open, extend and resolve anomalies per series"
```

---

### Task 3: Deterministic diagnosis

**Files:**
- Create: `supabase/functions/_shared/measurement-intel/diagnosis.ts`
- Test: `tests/foundation/mi-diagnosis.test.mjs`

**Interfaces:**
- Consumes: `DiagnosticEvidence` from `evidence.ts` (PR 1); `DIAGNOSIS_RULES_VERSION` (Task 1); `addDays` from `../site-time.ts`.
- Produces:
  - `CAUSES = ['measurement_fault', 'configuration_change', 'real_change', 'bot_traffic', 'external_event'] as const`, `type Cause`.
  - `SUPPORT = ['none', 'weak', 'moderate', 'strong'] as const`, `type Support`.
  - `type Headline = Cause | 'mixed' | 'unknown'`.
  - `interface Hypothesis { cause: Cause; support: Support; for: string[]; against: string[] }` (`for`/`against` = evidence ids).
  - `interface Diagnosis { headline: Headline; hypotheses: Hypothesis[]; rulesVersion: string }` — always five hypotheses, strongest first, ties in `CAUSES` order.
  - `diagnose(evidence: DiagnosticEvidence[]): Diagnosis`.
  - `alertWeight(e: DiagnosticEvidence): number` — 0–3; reads `e.source` (alert table) and `e.subject.value` (alert kind).
  - `isImmediate(d: Diagnosis, evidence: DiagnosticEvidence[]): boolean`.

Rules (spec §8). The direction of the incident is taken from the first `series_anomaly`: `down` when observed < expected median. Support levels are scores 0–3 (`SUPPORT[score]`).

| Evidence | Effect |
|---|---|
| `sibling_signal_steady` | always against `real_change`; on a drop: fault +2 if confirmed, else +1 (max, not summed) |
| `sibling_signal_moved` in the same direction | `real_change` base 2; against `measurement_fault` |
| `breakdown_spread` | `real_change` 3 with a moved sibling, else 1 |
| `existing_alert` on a drop | fault + `alertWeight` (uptime 3; pipeline 2, `aggregate_never` 0; conversion 2, `form_abandon_spike` 1) |
| `breakdown_concentration` | drop: fault +1; spike: bot |
| `bot_signal` on a spike | bot |
| `setting_change` / `snippet_version_change` / `import_run` | change day in [from−1, to] → 3; in [from−7, from−2] → 2; `timezone` anywhere in [from−7, to] → 3 |
| `external_source_moved` same direction | `external_event` 2 (only when no steady external source, no configuration change and no steady sibling); against fault |
| `external_source_moved` opposite direction | against `external_event` |
| `external_source_steady` | against `external_event`; on a drop fault +1 |

Fault = min(3, sibling + alert + concentration + external steady). Bot = 3 with both a concentration and a bot signal, 2 with one. Then, in order: any `against` → −1 (not below 0); supporters all `snippet_version_change` → max 1; the only supporter a `breakdown_concentration` → max 1; all supporters `inferred` → max 2. Headline: two or more `strong` → `mixed`; else the top cause when it is at least `moderate`; else `unknown`.

- [ ] **Step 1: Write the failing test**

`tests/foundation/mi-diagnosis.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../../supabase/functions/_shared/site-time.ts';
import { diagnose, isImmediate, CAUSES } from '../../supabase/functions/_shared/measurement-intel/diagnosis.ts';

const D = '2026-06-10';
let n = 0;
const ev = (kind, extra = {}) => ({ id: `e${++n}`, kind, source: 'test', subject: {}, period: { from: D, to: D },
  level: 'observed', confidence: 'confirmed', ruleId: 'test', rulesVersion: 'test', ...extra });
const drop = () => ev('series_anomaly', { subject: { metric: 'form_completions' }, observed: 0,
  expected: { median: 20, low: 8, high: 32 } });
const spike = () => ev('series_anomaly', { subject: { metric: 'page_views' }, observed: 900,
  expected: { median: 300, low: 230, high: 370 } });
const steady = (extra = {}) => ev('sibling_signal_steady', { subject: { metric: 'form_starts' }, observed: 50,
  expected: { median: 52, low: 39, high: 65 }, ...extra });
const change = (kind, setting, day) => ev(kind, { subject: { value: setting }, period: { from: day, to: day },
  level: 'configuration' });
const alert = (source, kind) => ev('existing_alert', { source, subject: { value: kind }, refs: [{ table: source, id: 'a1' }] });
const sup = (d, cause) => d.hypotheses.find((h) => h.cause === cause);

test('always five hypotheses; with no support they keep CAUSES order and the headline is unknown', () => {
  const d = diagnose([drop()]);
  assert.deepEqual(d.hypotheses.map((h) => h.cause), [...CAUSES]);
  assert.ok(d.hypotheses.every((h) => h.support === 'none'));
  assert.equal(d.headline, 'unknown');
  assert.equal(d.rulesVersion, 'mi-diagnosis-1');
});

test('a confirmed sibling steady during a drop: measurement fault moderate, real change opposed', () => {
  const s = steady();
  const d = diagnose([drop(), s]);
  assert.equal(sup(d, 'measurement_fault').support, 'moderate');
  assert.deepEqual(sup(d, 'measurement_fault').for, [s.id]);
  assert.deepEqual(sup(d, 'real_change').against, [s.id]);
  assert.equal(d.headline, 'measurement_fault');
  assert.equal(d.hypotheses[0].cause, 'measurement_fault');
  assert.equal(sup(diagnose([drop(), steady({ confidence: 'suspected' })]), 'measurement_fault').support, 'weak');
});

test('a sibling that moved the same way: real change moderate, fault opposed', () => {
  const m = ev('sibling_signal_moved', { subject: { metric: 'form_starts' }, observed: 10,
    expected: { median: 20, low: 15, high: 25 } });
  const d = diagnose([drop(), m]);
  assert.equal(sup(d, 'real_change').support, 'moderate');
  assert.deepEqual(sup(d, 'measurement_fault').against, [m.id]);
  assert.equal(d.headline, 'real_change');
});

test('a moved sibling plus a drop spread over every source: real change strong', () => {
  const m = ev('sibling_signal_moved', { observed: 10, expected: { median: 20, low: 15, high: 25 } });
  const d = diagnose([drop(), m, ev('breakdown_spread', { subject: { dimension: 'source' } })]);
  assert.equal(sup(d, 'real_change').support, 'strong');
  assert.equal(d.headline, 'real_change');
});

test('guard: a tracker version change alone is weak at most', () => {
  const d = diagnose([drop(), change('snippet_version_change', 'snippet_version', D)]);
  assert.equal(sup(d, 'configuration_change').support, 'weak');
  assert.equal(d.headline, 'unknown');
});

test('a tracker version change with a setting change the same day: configuration change strong', () => {
  const d = diagnose([drop(), change('snippet_version_change', 'snippet_version', D),
    change('setting_change', 'tracking_mode', D)]);
  assert.equal(sup(d, 'configuration_change').support, 'strong');
  assert.equal(d.headline, 'configuration_change');
});

test('guard: a time zone change in the week before is configuration change strong', () => {
  const d = diagnose([drop(), change('setting_change', 'timezone', addDays(D, -5))]);
  assert.equal(sup(d, 'configuration_change').support, 'strong');
  assert.equal(d.headline, 'configuration_change');
});

test('guard: two strong causes give mixed', () => {
  const d = diagnose([drop(), steady(), alert('uptime_alerts', 'down'), change('setting_change', 'tracking_mode', D)]);
  assert.equal(sup(d, 'measurement_fault').support, 'strong');
  assert.equal(sup(d, 'configuration_change').support, 'strong');
  assert.equal(d.headline, 'mixed');
});

test('guard: external_event comes only from external evidence', () => {
  const moved = ev('external_source_moved', { source: 'ga4', subject: { metric: 'form_completions' }, observed: 2,
    expected: { median: 20, low: 8, high: 32 } });
  let d = diagnose([drop(), moved]);
  assert.equal(sup(d, 'external_event').support, 'moderate');
  assert.deepEqual(sup(d, 'measurement_fault').against, [moved.id]);
  d = diagnose([drop(), ev('external_source_steady', { source: 'ga4', observed: 19, expected: { median: 20, low: 8, high: 32 } })]);
  assert.equal(sup(d, 'external_event').support, 'none');
  assert.equal(sup(d, 'measurement_fault').support, 'weak');
  assert.equal(sup(diagnose([spike()]), 'external_event').support, 'none');
});

test('guard: inferred evidence alone never makes a cause strong', () => {
  const inferred = { level: 'inferred', confidence: 'suspected' };
  const bot = (extra) => ev('bot_signal', { observed: 600, expected: { median: 40, low: 0, high: 80 }, ...extra });
  const conc = (extra) => ev('breakdown_concentration', { subject: { dimension: 'page' }, ...extra });
  let d = diagnose([spike(), bot(inferred), conc(inferred)]);
  assert.equal(sup(d, 'bot_traffic').support, 'moderate');
  d = diagnose([spike(), bot({}), conc({})]);
  assert.equal(sup(d, 'bot_traffic').support, 'strong');
  assert.equal(d.headline, 'bot_traffic');
});

test('guard: one page alone is weak at most', () => {
  let d = diagnose([spike(), ev('breakdown_concentration', { subject: { dimension: 'page' } })]);
  assert.equal(sup(d, 'bot_traffic').support, 'weak');
  d = diagnose([spike(), ev('bot_signal', { observed: 600, expected: { median: 40, low: 0, high: 80 } })]);
  assert.equal(sup(d, 'bot_traffic').support, 'moderate');
});

test('a setting change counts the day before (strong) and in the week before (moderate), not earlier', () => {
  const at = (day) => sup(diagnose([drop(), change('setting_change', 'tracking_mode', day)]), 'configuration_change').support;
  assert.equal(at(addDays(D, -1)), 'strong');
  assert.equal(at(addDays(D, -5)), 'moderate');
  assert.equal(at(addDays(D, -10)), 'none');
});

test('isImmediate: a strong fault, or an uptime, pipeline or goal alert', () => {
  let e = [drop(), steady(), ev('breakdown_concentration', { subject: { dimension: 'page' } }),
    ev('external_source_steady', { source: 'ga4', observed: 19, expected: { median: 20, low: 8, high: 32 } })];
  let d = diagnose(e);
  assert.equal(sup(d, 'measurement_fault').support, 'strong');
  assert.equal(isImmediate(d, e), true, 'strong fault without any alert');
  e = [spike(), alert('pipeline_alerts', 'page_views')];
  assert.equal(isImmediate(diagnose(e), e), true);
  e = [drop(), alert('pipeline_alerts', 'aggregate_never')];
  assert.equal(isImmediate(diagnose(e), e), false);
  e = [drop(), alert('conversion_alerts', 'form_abandon_spike')];
  d = diagnose(e);
  assert.equal(sup(d, 'measurement_fault').support, 'weak');
  assert.equal(isImmediate(d, e), false);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/foundation/mi-diagnosis.test.mjs`
Expected: FAIL with `Cannot find module …/diagnosis.ts`.

- [ ] **Step 3: Write `diagnosis.ts`**

```ts
// Deterministic diagnosis (spec §8): evidence → five ranked cause hypotheses, with the §8 hard guards. Pure, no I/O.
// Every number here is a rule; changing one means bumping DIAGNOSIS_RULES_VERSION in thresholds.ts.
import type { DiagnosticEvidence } from './evidence.ts';
import { DIAGNOSIS_RULES_VERSION } from './thresholds.ts';
import { addDays } from '../site-time.ts';

export const CAUSES = ['measurement_fault', 'configuration_change', 'real_change', 'bot_traffic', 'external_event'] as const;
export type Cause = typeof CAUSES[number];
export const SUPPORT = ['none', 'weak', 'moderate', 'strong'] as const;
export type Support = typeof SUPPORT[number];
export type Headline = Cause | 'mixed' | 'unknown';
export interface Hypothesis { cause: Cause; support: Support; for: string[]; against: string[] }
export interface Diagnosis { headline: Headline; hypotheses: Hypothesis[]; rulesVersion: string }

/** How strongly an existing alert points at a measurement fault (0–3). source = alert table, subject.value = kind. */
export function alertWeight(e: DiagnosticEvidence): number {
  if (e.kind !== 'existing_alert') return 0;
  const kind = e.subject.value;
  if (e.source === 'uptime_alerts') return 3;
  if (e.source === 'pipeline_alerts') return kind === 'aggregate_never' ? 0 : 2;
  if (e.source === 'conversion_alerts') return kind === 'form_abandon_spike' ? 1 : 2;
  return 0;
}

const CHANGE_KINDS = new Set(['setting_change', 'snippet_version_change', 'import_run']);

/** 3 = the change is in [from−1, to] (a time zone change anywhere in [from−7, to]); 2 = in [from−7, from−2]. */
function changeWeight(e: DiagnosticEvidence, from: string, to: string): number {
  const c = e.period.from;
  if (c > to || c < addDays(from, -7)) return 0;
  if (e.subject.value === 'timezone') return 3;
  return c >= addDays(from, -1) ? 3 : 2;
}

export function diagnose(evidence: DiagnosticEvidence[]): Diagnosis {
  const anomalies = evidence.filter((e) => e.kind === 'series_anomaly');
  const lead = anomalies.find((e) => typeof e.observed === 'number' && e.expected);
  const down = !!lead && (lead.observed as number) < lead.expected!.median;
  let from = '9999-12-31', to = '0000-01-01';
  for (const a of anomalies) {
    if (a.period.from < from) from = a.period.from;
    if (a.period.to > to) to = a.period.to;
  }

  const pro = new Map<Cause, string[]>(CAUSES.map((c) => [c, []]));
  const con = new Map<Cause, string[]>(CAUSES.map((c) => [c, []]));
  const support = (c: Cause, e: DiagnosticEvidence) => { pro.get(c)!.push(e.id); };
  const oppose = (c: Cause, e: DiagnosticEvidence) => { con.get(c)!.push(e.id); };
  let sib = 0, alert = 0, conc = 0, ext = 0, cfg = 0;
  let moved = false, spread = false, botConc = false, botSig = false, extMoved = false, extSteady = false;

  for (const e of evidence) {
    const dir = typeof e.observed === 'number' && e.expected ? Math.sign(e.observed - e.expected.median) : 0;
    const same = dir !== 0 && (dir < 0) === down;
    switch (e.kind) {
      case 'sibling_signal_steady':
        oppose('real_change', e);
        if (down) { sib = Math.max(sib, e.confidence === 'confirmed' ? 2 : 1); support('measurement_fault', e); }
        break;
      case 'sibling_signal_moved':
        if (same) { moved = true; support('real_change', e); oppose('measurement_fault', e); }
        break;
      case 'existing_alert': {
        const w = alertWeight(e);
        if (down && w > 0) { alert = Math.max(alert, w); support('measurement_fault', e); }
        break;
      }
      case 'breakdown_concentration':
        if (down) { conc = 1; support('measurement_fault', e); } else { botConc = true; support('bot_traffic', e); }
        break;
      case 'breakdown_spread':
        spread = true; support('real_change', e);
        break;
      case 'bot_signal':
        if (!down) { botSig = true; support('bot_traffic', e); }
        break;
      case 'external_source_moved':
        if (same) { extMoved = true; support('external_event', e); oppose('measurement_fault', e); }
        else if (dir !== 0) oppose('external_event', e);
        break;
      case 'external_source_steady':
        extSteady = true; oppose('external_event', e);
        if (down) { ext = 1; support('measurement_fault', e); }
        break;
      default:
        if (CHANGE_KINDS.has(e.kind)) {
          const w = changeWeight(e, from, to);
          if (w > 0) { cfg = Math.max(cfg, w); support('configuration_change', e); }
        }
    }
  }

  const score: Record<Cause, number> = {
    measurement_fault: Math.min(3, sib + alert + conc + ext),
    configuration_change: cfg,
    real_change: moved ? (spread ? 3 : 2) : (spread ? 1 : 0),
    bot_traffic: botConc && botSig ? 3 : (botConc || botSig ? 2 : 0),
    external_event: extMoved && !extSteady && cfg === 0 && sib === 0 ? 2 : 0,
  };

  const byId = new Map(evidence.map((e) => [e.id, e]));
  const hypotheses: Hypothesis[] = CAUSES.map((cause) => {
    let s = score[cause];
    const ids = pro.get(cause)!;
    const sups = ids.map((id) => byId.get(id)!);
    if (con.get(cause)!.length > 0) s = Math.max(0, s - 1);
    if (sups.length > 0 && sups.every((e) => e.kind === 'snippet_version_change')) s = Math.min(s, 1);
    if (sups.length === 1 && sups[0].kind === 'breakdown_concentration') s = Math.min(s, 1);
    if (sups.length > 0 && sups.every((e) => e.level === 'inferred')) s = Math.min(s, 2);
    return { cause, support: SUPPORT[s], for: ids, against: con.get(cause)! };
  });
  const rank = (h: Hypothesis) => SUPPORT.indexOf(h.support);
  hypotheses.sort((a, b) => rank(b) - rank(a));   // stable: ties keep CAUSES order

  const strong = hypotheses.filter((h) => h.support === 'strong').length;
  const headline: Headline = strong >= 2 ? 'mixed' : (rank(hypotheses[0]) >= 2 ? hypotheses[0].cause : 'unknown');
  return { headline, hypotheses, rulesVersion: DIAGNOSIS_RULES_VERSION };
}

/** Spec §12: an incident is "immediate" with a strong measurement fault or an uptime/pipeline/goal alert. */
export function isImmediate(d: Diagnosis, evidence: DiagnosticEvidence[]): boolean {
  const fault = d.hypotheses.find((h) => h.cause === 'measurement_fault');
  return (d.headline === 'measurement_fault' && fault?.support === 'strong') || evidence.some((e) => alertWeight(e) >= 2);
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test tests/foundation/mi-diagnosis.test.mjs`
Expected: PASS (13 tests).

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/measurement-intel/diagnosis.ts tests/foundation/mi-diagnosis.test.mjs
git commit -m "feat(mi): deterministic diagnosis with hard guards"
```

---

### Task 4: Evidence collection and incident rules

**Files:**
- Create: `supabase/functions/_shared/measurement-intel/collect.ts`
- Create: `supabase/functions/_shared/measurement-intel/incidents.ts`
- Test: `tests/foundation/mi-collect.test.mjs`

**Interfaces:**
- Consumes: `SERIES`, `seriesForChange`, `SeriesKey`, `SeriesPoint` (`series.ts`, PR 1); `DiagnosticEvidence`, `EvidenceKind`, `isDiagnosticEvidence` (`evidence.ts`, PR 1); `median`, `Band`, `AnomalyKind`, `Method` (Task 1); `diagnose`, `Diagnosis`, `Headline`, `Hypothesis`, `SUPPORT` (Task 3); `THRESHOLDS`, `DIAGNOSIS_RULES_VERSION`; `addDays`.
- Produces (`collect.ts`):
  - `interface Subject { form_id?: string; goal_id?: string }`.
  - `interface AnomalyRow { id; series: SeriesKey; subject: Subject; kind: AnomalyKind; method: Method; day_from; day_to; observed: number; expected: Band; score: number; status: 'open' | 'resolved'; incident_id: string | null }`.
  - `interface ChangeRow { changed_at: string; day: string; kind: 'setting' | 'snippet_version' | 'import_run'; setting: string; source: string }` (`day` = the site day of `changed_at`).
  - `type AlertTable = 'uptime_alerts' | 'pipeline_alerts' | 'conversion_alerts'`; `interface AlertRow { table: AlertTable; id; kind: string; subject: string | null; opened_day: string; resolved_day: string | null }` (`kind` = `pipeline` for pipeline alerts).
  - `interface BotDay { day: string; hits: number }`.
  - `interface CollectInput { anomalies: AnomalyRow[]; series: Map<string, SeriesPoint[]>; changes: ChangeRow[]; alerts: AlertRow[]; botDays: BotDay[] }`.
  - `targetKey(series: string, subject?: Subject): string` = `series|form_id|goal_id`.
  - `SIBLINGS: Record<SeriesKey, SeriesKey[]>`, `siblingSubject(sibling, anomaly): Subject`, `changeRef(c: ChangeRow): string` = `source:setting:changed_at`.
  - `collectEvidence(input: CollectInput): DiagnosticEvidence[]`, `refKeys(evidence): Set<string>` (`table:id`).
- Produces (`incidents.ts`):
  - `interface IncidentRow { id; day_from; day_to; status: 'open' | 'resolved'; headline_cause: Headline; hypotheses: Hypothesis[]; evidence: DiagnosticEvidence[]; rules_version: string; immediate: boolean }`.
  - `interface QualityPeriodInput { series: SeriesKey | 'all'; subject: Subject; day_from; day_to; status: 'partial' | 'suspected_fault' | 'confirmed_fault'; basis: 'diagnosis' | 'coverage' }`.
  - `chooseIncident(open: IncidentRow[], anomaly: AnomalyRow, refs: Set<string>): IncidentRow | null`.
  - `qualityRows(d: Diagnosis, evidence: DiagnosticEvidence[], anomalies: AnomalyRow[], series: Map<string, SeriesPoint[]>): QualityPeriodInput[]`.
  - `incidentResolved(anomalies: AnomalyRow[]): boolean`.

Sibling series (spec §8, "a related series moved or stayed steady"). A sibling keeps the anomaly's form/goal only when it is a series of the same subject kind; otherwise it is read for the whole site:

| Series | Siblings |
|---|---|
| `sessions` | `page_views`, `consent_choices` |
| `page_views` | `sessions`, `consent_choices` |
| `aggregate_visits` | `page_views`, `consent_choices` |
| `consent_choices` | `page_views`, `aggregate_visits` |
| `analytics_accept_rate` | `consent_choices` |
| `form_starts` | `page_views` |
| `form_completions`, `form_completion_rate` | `form_starts` (same form) |
| `goal_conversions` | `sessions`, `page_views` |
| `server_hits` | none (no browser series measures the same thing) |

Sibling rule: observed = mean of the sibling's measured days in the anomaly's period; reference = median of its measured days in the 28 days before `day_from` (at least 14, and > 0). |change| ≤ 25 % → `sibling_signal_steady`; ≥ 40 % → `sibling_signal_moved`; in between → no evidence. `confirmed` when every day of the period is measured, else `suspected`.

- [ ] **Step 1: Write the failing test**

`tests/foundation/mi-collect.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../../supabase/functions/_shared/site-time.ts';
import { isDiagnosticEvidence } from '../../supabase/functions/_shared/measurement-intel/evidence.ts';
import { diagnose } from '../../supabase/functions/_shared/measurement-intel/diagnosis.ts';
import { collectEvidence, refKeys, targetKey, siblingSubject, changeRef, SIBLINGS }
  from '../../supabase/functions/_shared/measurement-intel/collect.ts';
import { chooseIncident, qualityRows, incidentResolved } from '../../supabase/functions/_shared/measurement-intel/incidents.ts';

const DAY0 = '2026-06-01';
const pts = (values) => values.map((v, i) => ({ day: addDays(DAY0, i), value: v, denominator: null,
  coverage: v === null ? 'not_measured' : 'measured' }));
const dayN = (i) => addDays(DAY0, i);
const flat = (n, v) => Array.from({ length: n }, () => v);
const A = (extra = {}) => ({ id: 'a1', series: 'form_completions', subject: { form_id: 'f1' }, kind: 'zero_while_active',
  method: 'weekly_poisson', day_from: dayN(60), day_to: dayN(62), observed: 0,
  expected: { median: 14, low: 0, high: 29, p: 0.0001 }, score: -3.7, status: 'open', incident_id: null, ...extra });
const STARTS = targetKey('form_starts', { form_id: 'f1' });
const input = (sib, extra = {}) => ({ anomalies: [A()], series: new Map(sib ? [[STARTS, pts(sib)]] : []),
  changes: [], alerts: [], botDays: [], ...extra });
const of = (ev, kind) => ev.filter((e) => e.kind === kind);
const change = (i, setting, kind = 'setting', source = 'site_change_log') =>
  ({ changed_at: `${dayN(i)}T10:00:00+00:00`, day: dayN(i), kind, setting, source });

test('targetKey, sibling subjects and the sibling table', () => {
  assert.equal(targetKey('page_views'), 'page_views||');
  assert.equal(targetKey('goal_conversions', { goal_id: 'g1' }), 'goal_conversions||g1');
  assert.deepEqual(siblingSubject('form_starts', A()), { form_id: 'f1' });
  assert.deepEqual(siblingSubject('page_views', A({ series: 'goal_conversions', subject: { goal_id: 'g1' } })), {});
  assert.deepEqual(SIBLINGS.server_hits, []);
  assert.equal(changeRef(change(5, 'timezone')), `site_change_log:timezone:${dayN(5)}T10:00:00+00:00`);
});

test('the anomaly itself becomes series_anomaly evidence without p', () => {
  const [e] = collectEvidence(input(null));
  assert.equal(e.id, 'e1');
  assert.equal(e.kind, 'series_anomaly');
  assert.deepEqual(e.subject, { metric: 'form_completions', formId: 'f1' });
  assert.deepEqual(e.period, { from: dayN(60), to: dayN(62) });
  assert.deepEqual(e.expected, { median: 14, low: 0, high: 29 });
  assert.deepEqual(e.refs, [{ table: 'measurement_anomalies', id: 'a1' }]);
  assert.equal(e.confidence, 'confirmed');
  assert.ok(isDiagnosticEvidence(e));
});

test('siblings: steady, moved, or nothing in between', () => {
  let [s] = of(collectEvidence(input(flat(70, 50))), 'sibling_signal_steady');
  assert.equal(s.confidence, 'confirmed');
  assert.equal(s.observed, 50);
  assert.deepEqual(s.expected, { median: 50, low: 37.5, high: 62.5 });
  assert.deepEqual(s.subject, { metric: 'form_starts', formId: 'f1' });
  const moved = [...flat(60, 50), ...flat(10, 10)];
  assert.equal(of(collectEvidence(input(moved)), 'sibling_signal_moved').length, 1);
  const between = [...flat(60, 50), ...flat(10, 35)];
  const ev = collectEvidence(input(between));
  assert.equal(of(ev, 'sibling_signal_steady').length + of(ev, 'sibling_signal_moved').length, 0);
});

test('siblings: a gap in the period makes it suspected; thin history gives nothing', () => {
  const gap = flat(70, 50);
  gap[61] = null;
  assert.equal(of(collectEvidence(input(gap)), 'sibling_signal_steady')[0].confidence, 'suspected');
  const thin = [...flat(50, null), ...flat(20, 50)];   // 10 measured days before day 60
  assert.equal(collectEvidence(input(thin)).length, 1);
});

test('changes: in the window and able to move the series', () => {
  const ev = collectEvidence(input(null, { changes: [
    change(55, 'tracking_mode'),                          // from−5, moves form series → in
    change(50, 'tracking_mode'),                          // from−10 → out
    change(61, 'ga4', 'import_run', 'external_import_runs'), // GA4 import maps to no series → out
    change(61, 'anonymize_ip'),                           // recorded, never a cause → out
    change(61, 'snippet_version', 'snippet_version', 'site_uptime'),
  ] }));
  const s = of(ev, 'setting_change');
  assert.equal(s.length, 1);
  assert.deepEqual(s[0].subject, { value: 'tracking_mode' });
  assert.deepEqual(s[0].period, { from: dayN(55), to: dayN(55) });
  assert.equal(s[0].level, 'configuration');
  assert.deepEqual(s[0].refs, [{ table: 'site_changes', id: `site_change_log:tracking_mode:${dayN(55)}T10:00:00+00:00` }]);
  assert.equal(of(ev, 'snippet_version_change').length, 1);
  assert.equal(of(ev, 'import_run').length, 0);
});

test('alerts: overlapping ones only; conversion alerts must name the anomaly form or goal', () => {
  const ev = collectEvidence(input(null, { alerts: [
    { table: 'uptime_alerts', id: 'u1', kind: 'down', subject: null, opened_day: dayN(61), resolved_day: null },
    { table: 'pipeline_alerts', id: 'p1', kind: 'page_views', subject: null, opened_day: dayN(50), resolved_day: dayN(58) },
    { table: 'conversion_alerts', id: 'c1', kind: 'form_zero_completions', subject: 'f1', opened_day: dayN(62), resolved_day: null },
    { table: 'conversion_alerts', id: 'c2', kind: 'form_zero_completions', subject: 'f2', opened_day: dayN(62), resolved_day: null },
  ] }));
  const al = of(ev, 'existing_alert');
  assert.deepEqual(al.map((e) => e.refs[0].id), ['u1', 'c1']);
  assert.equal(al[0].confidence, 'confirmed');
  assert.equal(al[1].confidence, 'suspected');
  assert.deepEqual(al[0].period, { from: dayN(61), to: dayN(62) });
  assert.deepEqual(al[1].subject, { value: 'form_zero_completions' });
});

test('bot signal: a filtered-hit peak above twice the usual and at least 20', () => {
  const days = (peak) => [...Array.from({ length: 60 }, (_, i) => ({ day: dayN(i), hits: 10 })), { day: dayN(61), hits: peak }];
  const [b] = of(collectEvidence(input(null, { botDays: days(100) })), 'bot_signal');
  assert.equal(b.observed, 100);
  assert.deepEqual(b.expected, { median: 10, low: 0, high: 20 });
  assert.equal(b.confidence, 'suspected');
  assert.equal(of(collectEvidence(input(null, { botDays: days(19) })), 'bot_signal').length, 0);
});

test('every collected item passes the evidence shape check, ids in order', () => {
  const ev = collectEvidence(input(flat(70, 50), {
    changes: [change(61, 'timezone')],
    alerts: [{ table: 'uptime_alerts', id: 'u1', kind: 'down', subject: null, opened_day: dayN(61), resolved_day: dayN(62) }],
    botDays: [{ day: dayN(61), hits: 90 }],
  }));
  assert.ok(ev.length >= 5);
  ev.forEach((e, i) => { assert.equal(e.id, `e${i + 1}`); assert.ok(isDiagnosticEvidence(e), JSON.stringify(e)); });
  assert.ok(refKeys(ev).has('uptime_alerts:u1'));
  assert.ok(refKeys(ev).has('measurement_anomalies:a1'));
});

test('chooseIncident: overlap within a day, or a shared alert or change, never a shared anomaly', () => {
  const inc = { id: 'i1', day_from: dayN(55), day_to: dayN(59), status: 'open', headline_cause: 'unknown', hypotheses: [],
    evidence: [{ refs: [{ table: 'uptime_alerts', id: 'u1' }] }, { refs: [{ table: 'measurement_anomalies', id: 'a9' }] }],
    rules_version: 'mi-diagnosis-1', immediate: false };
  assert.equal(chooseIncident([inc], A(), new Set())?.id, 'i1', 'day 60 touches day 59');
  const later = A({ day_from: dayN(62), day_to: dayN(62) });
  assert.equal(chooseIncident([inc], later, new Set()), null);
  assert.equal(chooseIncident([inc], later, new Set(['uptime_alerts:u1']))?.id, 'i1');
  assert.equal(chooseIncident([inc], later, new Set(['measurement_anomalies:a9'])), null);
});

test('qualityRows: suspected or confirmed fault per anomaly; a time zone change is a partial day', () => {
  const zeros = new Map([[STARTS, pts(flat(70, 50))],
    [targetKey('form_completions', { form_id: 'f1' }), pts([...flat(60, 14), 0, 0, 0])]]);
  let ev = collectEvidence({ ...input(flat(70, 50)), series: zeros });
  let d = diagnose(ev);
  assert.equal(d.headline, 'measurement_fault');
  assert.deepEqual(qualityRows(d, ev, [A()], zeros), [{ series: 'form_completions', subject: { form_id: 'f1' },
    day_from: dayN(60), day_to: dayN(62), status: 'confirmed_fault', basis: 'diagnosis' }]);
  ev = collectEvidence(input(flat(70, 50)));                 // anomaly's own points unknown: no measured zeros
  assert.equal(qualityRows(diagnose(ev), ev, [A()], new Map())[0].status, 'suspected_fault');
  const gap = flat(70, 50); gap[61] = null;                  // suspected sibling → weak fault → no row
  ev = collectEvidence(input(gap));
  assert.deepEqual(qualityRows(diagnose(ev), ev, [A()], new Map()), []);
  ev = collectEvidence(input(null, { changes: [change(58, 'timezone')] }));
  assert.deepEqual(qualityRows(diagnose(ev), ev, [A()], new Map()), [{ series: 'all', subject: {}, day_from: dayN(58),
    day_to: dayN(58), status: 'partial', basis: 'coverage' }]);
});

test('incidentResolved: every anomaly resolved, and at least one', () => {
  assert.equal(incidentResolved([]), false);
  assert.equal(incidentResolved([A({ status: 'resolved' }), A({ id: 'a2' })]), false);
  assert.equal(incidentResolved([A({ status: 'resolved' })]), true);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/foundation/mi-collect.test.mjs`
Expected: FAIL with `Cannot find module …/collect.ts`.

- [ ] **Step 3: Write `collect.ts`**

```ts
// Evidence for one incident (spec §6, §8): its anomalies, sibling series, site changes, overlapping alerts and the
// aggregate bot counter. Pure: run.ts loads the rows and passes them in. Breakdown, health check, external source,
// coverage and Tracking Check evidence arrive in PR 3. Subject values are always strings (isDiagnosticEvidence).
import type { SeriesKey, SeriesPoint } from './series.ts';
import { SERIES, seriesForChange } from './series.ts';
import type { AnomalyKind, Band, Method } from './baseline.ts';
import { median } from './baseline.ts';
import type { DiagnosticEvidence, EvidenceKind } from './evidence.ts';
import { DIAGNOSIS_RULES_VERSION, THRESHOLDS as T } from './thresholds.ts';
import { addDays } from '../site-time.ts';

export interface Subject { form_id?: string; goal_id?: string }
export interface AnomalyRow {
  id: string;
  series: SeriesKey;
  subject: Subject;
  kind: AnomalyKind;
  method: Method;
  day_from: string;
  day_to: string;
  observed: number;
  expected: Band;
  score: number;
  status: 'open' | 'resolved';
  incident_id: string | null;
}
export interface ChangeRow { changed_at: string; day: string; kind: 'setting' | 'snippet_version' | 'import_run'; setting: string; source: string }
export type AlertTable = 'uptime_alerts' | 'pipeline_alerts' | 'conversion_alerts';
export interface AlertRow { table: AlertTable; id: string; kind: string; subject: string | null; opened_day: string; resolved_day: string | null }
export interface BotDay { day: string; hits: number }
export interface CollectInput {
  anomalies: AnomalyRow[];
  series: Map<string, SeriesPoint[]>;   // targetKey → points, siblings included
  changes: ChangeRow[];
  alerts: AlertRow[];
  botDays: BotDay[];
}

export const targetKey = (series: string, subject: Subject = {}): string =>
  `${series}|${subject.form_id ?? ''}|${subject.goal_id ?? ''}`;

export const SIBLINGS: Record<SeriesKey, SeriesKey[]> = {
  sessions: ['page_views', 'consent_choices'],
  page_views: ['sessions', 'consent_choices'],
  aggregate_visits: ['page_views', 'consent_choices'],
  consent_choices: ['page_views', 'aggregate_visits'],
  analytics_accept_rate: ['consent_choices'],
  form_starts: ['page_views'],
  form_completions: ['form_starts'],
  form_completion_rate: ['form_starts'],
  goal_conversions: ['sessions', 'page_views'],
  server_hits: [],
};

/** The anomaly's form/goal when the sibling is per form/goal of the same kind; otherwise the whole site. */
export function siblingSubject(sibling: SeriesKey, anomaly: AnomalyRow): Subject {
  const kind = SERIES[sibling].subject;
  return kind && kind === SERIES[anomaly.series].subject ? { ...anomaly.subject } : {};
}

export const changeRef = (c: ChangeRow): string => `${c.source}:${c.setting}:${c.changed_at}`;

const CHANGE_KIND: Record<ChangeRow['kind'], EvidenceKind> =
  { setting: 'setting_change', snippet_version: 'snippet_version_change', import_run: 'import_run' };

const evSubject = (metric: string, s: Subject) =>
  ({ metric, ...(s.form_id ? { formId: s.form_id } : {}), ...(s.goal_id ? { goalId: s.goal_id } : {}) });

const isMeasured = (p: SeriesPoint | undefined): p is SeriesPoint & { value: number } =>
  !!p && p.coverage === 'measured' && p.value !== null;

function siblingVerdict(points: SeriesPoint[], from: string, to: string) {
  const byDay = new Map(points.map((p) => [p.day, p]));
  const cur: number[] = [];
  let complete = true;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const p = byDay.get(d);
    if (isMeasured(p)) cur.push(p.value); else complete = false;
  }
  if (!cur.length) return null;
  const ref: number[] = [];
  for (let i = 1; i <= T.fallbackDays; i++) { const p = byDay.get(addDays(from, -i)); if (isMeasured(p)) ref.push(p.value); }
  if (ref.length < T.fallbackMin) return null;
  const r = median(ref);
  if (!(r > 0)) return null;
  const observed = cur.reduce((a, b) => a + b, 0) / cur.length;
  const rel = (observed - r) / r;
  const kind: EvidenceKind | null = Math.abs(rel) <= T.siblingSteadyChange ? 'sibling_signal_steady'
    : Math.abs(rel) >= T.minRelativeChange ? 'sibling_signal_moved' : null;
  if (!kind) return null;
  return { kind, observed, complete,
    expected: { median: r, low: r * (1 - T.siblingSteadyChange), high: r * (1 + T.siblingSteadyChange) } };
}

export function collectEvidence(input: CollectInput): DiagnosticEvidence[] {
  const out: DiagnosticEvidence[] = [];
  const push = (e: Omit<DiagnosticEvidence, 'id' | 'rulesVersion'>) =>
    out.push({ id: `e${out.length + 1}`, ...e, rulesVersion: DIAGNOSIS_RULES_VERSION });
  const { anomalies } = input;
  if (!anomalies.length) return out;
  const minFrom = anomalies.reduce((m, a) => (a.day_from < m ? a.day_from : m), anomalies[0].day_from);
  const maxTo = anomalies.reduce((m, a) => (a.day_to > m ? a.day_to : m), anomalies[0].day_to);

  for (const a of anomalies) {
    push({ kind: 'series_anomaly', source: 'measurement_anomalies', subject: evSubject(a.series, a.subject),
      period: { from: a.day_from, to: a.day_to }, observed: a.observed,
      expected: { median: a.expected.median, low: a.expected.low, high: a.expected.high },
      level: 'observed', confidence: 'confirmed', ruleId: `mi.detector.${a.method}`,
      refs: [{ table: 'measurement_anomalies', id: a.id }] });
  }

  const seen = new Set<string>();
  for (const a of anomalies) {
    for (const sib of SIBLINGS[a.series]) {
      const subject = siblingSubject(sib, a);
      const key = targetKey(sib, subject);
      if (seen.has(key)) continue;
      seen.add(key);
      const points = input.series.get(key);
      const v = points ? siblingVerdict(points, a.day_from, a.day_to) : null;
      if (!v) continue;
      push({ kind: v.kind, source: SERIES[sib].source, subject: evSubject(sib, subject),
        period: { from: a.day_from, to: a.day_to }, observed: v.observed, expected: v.expected, level: 'observed',
        confidence: v.complete ? 'confirmed' : 'suspected', ruleId: 'mi.sibling.window' });
    }
  }

  const series = new Set<string>(anomalies.map((a) => a.series));
  for (const c of input.changes) {
    if (c.day < addDays(minFrom, -7) || c.day > maxTo) continue;
    if (!seriesForChange(c.setting).some((s) => series.has(s))) continue;
    push({ kind: CHANGE_KIND[c.kind], source: 'site_changes', subject: { value: c.setting },
      period: { from: c.day, to: c.day }, level: 'configuration', confidence: 'confirmed', ruleId: 'mi.change.window',
      refs: [{ table: 'site_changes', id: changeRef(c) }] });
  }

  for (const al of input.alerts) {
    const end = al.resolved_day ?? maxTo;
    if (al.opened_day > maxTo || end < minFrom) continue;
    if (al.table === 'conversion_alerts'
      && !anomalies.some((a) => al.subject !== null && (a.subject.form_id === al.subject || a.subject.goal_id === al.subject))) continue;
    push({ kind: 'existing_alert', source: al.table, subject: { value: al.kind },
      period: { from: al.opened_day, to: end }, level: 'observed',
      confidence: al.table === 'uptime_alerts' ? 'confirmed' : 'suspected', ruleId: 'mi.alert.overlap',
      refs: [{ table: al.table, id: al.id }] });
  }

  const hits = new Map(input.botDays.map((b) => [b.day, b.hits]));
  const ref = median(Array.from({ length: T.fallbackDays }, (_, i) => hits.get(addDays(minFrom, -(i + 1))) ?? 0));
  let peak = 0;
  for (let d = minFrom; d <= maxTo; d = addDays(d, 1)) peak = Math.max(peak, hits.get(d) ?? 0);
  if (peak >= T.botSignalMin && peak > T.botSignalFactor * ref) {
    push({ kind: 'bot_signal', source: 'aggregate_filtered_daily', subject: {}, period: { from: minFrom, to: maxTo },
      observed: peak, expected: { median: ref, low: 0, high: T.botSignalFactor * ref }, level: 'observed',
      confidence: 'suspected', ruleId: 'mi.bot.filtered' });
  }
  return out;
}

export function refKeys(evidence: { refs?: { table: string; id: string }[] }[]): Set<string> {
  const keys = new Set<string>();
  for (const e of evidence) for (const r of e.refs ?? []) keys.add(`${r.table}:${r.id}`);
  return keys;
}
```

- [ ] **Step 4: Write `incidents.ts`**

```ts
// Incident rules (spec §9, §10): which open incident an anomaly joins, which quality periods a diagnosis writes,
// and when an incident is over. Pure.
import type { DiagnosticEvidence } from './evidence.ts';
import type { Diagnosis, Headline, Hypothesis } from './diagnosis.ts';
import { SUPPORT } from './diagnosis.ts';
import type { SeriesKey, SeriesPoint } from './series.ts';
import type { AnomalyRow, Subject } from './collect.ts';
import { refKeys, targetKey } from './collect.ts';
import { addDays } from '../site-time.ts';

export interface IncidentRow {
  id: string;
  day_from: string;
  day_to: string;
  status: 'open' | 'resolved';
  headline_cause: Headline;
  hypotheses: Hypothesis[];
  evidence: DiagnosticEvidence[];
  rules_version: string;
  immediate: boolean;
}
export interface QualityPeriodInput {
  series: SeriesKey | 'all';
  subject: Subject;
  day_from: string;
  day_to: string;
  status: 'partial' | 'suspected_fault' | 'confirmed_fault';
  basis: 'diagnosis' | 'coverage';
}

/** An open incident whose days touch the anomaly's (±1 day), else one sharing an alert or change ref. */
export function chooseIncident(open: IncidentRow[], anomaly: AnomalyRow, refs: Set<string>): IncidentRow | null {
  const touching = open.find((i) => anomaly.day_from <= addDays(i.day_to, 1) && anomaly.day_to >= addDays(i.day_from, -1));
  if (touching) return touching;
  return open.find((i) => [...refKeys(i.evidence)].some((k) => !k.startsWith('measurement_anomalies:') && refs.has(k))) ?? null;
}

function measuredZeros(points: SeriesPoint[], from: string, to: string): number {
  return points.filter((p) => p.day >= from && p.day <= to && p.coverage === 'measured' && p.value === 0).length;
}

/**
 * Quality periods for an incident (§10). A measurement fault of at least moderate support marks every anomaly
 * suspected_fault; confirmed_fault needs a confirmed uptime alert, or a confirmed steady sibling while the series was
 * a measured 0 on 2+ days. A time zone change marks its own day partial for every series.
 */
export function qualityRows(d: Diagnosis, evidence: DiagnosticEvidence[], anomalies: AnomalyRow[],
  series: Map<string, SeriesPoint[]>): QualityPeriodInput[] {
  const rows: QualityPeriodInput[] = [];
  const fault = d.hypotheses.find((h) => h.cause === 'measurement_fault');
  if (fault && SUPPORT.indexOf(fault.support) >= 2) {
    const uptime = evidence.some((e) => e.kind === 'existing_alert' && e.source === 'uptime_alerts' && e.confidence === 'confirmed');
    const steady = evidence.some((e) => e.kind === 'sibling_signal_steady' && e.confidence === 'confirmed');
    for (const a of anomalies) {
      const zeros = measuredZeros(series.get(targetKey(a.series, a.subject)) ?? [], a.day_from, a.day_to);
      rows.push({ series: a.series, subject: { ...a.subject }, day_from: a.day_from, day_to: a.day_to,
        status: uptime || (steady && zeros >= 2) ? 'confirmed_fault' : 'suspected_fault', basis: 'diagnosis' });
    }
  }
  for (const e of evidence) {
    if (e.kind === 'setting_change' && e.subject.value === 'timezone') {
      rows.push({ series: 'all', subject: {}, day_from: e.period.from, day_to: e.period.from, status: 'partial', basis: 'coverage' });
    }
  }
  return rows;
}

export const incidentResolved = (anomalies: AnomalyRow[]): boolean =>
  anomalies.length > 0 && anomalies.every((a) => a.status === 'resolved');
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `node --test tests/foundation/mi-collect.test.mjs`
Expected: PASS (11 tests).

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/measurement-intel/collect.ts supabase/functions/_shared/measurement-intel/incidents.ts tests/foundation/mi-collect.test.mjs
git commit -m "feat(mi): evidence collection and incident rules"
```

---

### Task 5: One site run over a store

**Files:**
- Create: `supabase/functions/_shared/measurement-intel/run.ts`
- Create: `supabase/functions/_shared/measurement-intel/memory-store.ts`
- Test: `tests/foundation/mi-run.test.mjs`

**Interfaces:**
- Consumes: `stepSeries` (Task 2); `diagnose`, `isImmediate` (Task 3); `collectEvidence`, `refKeys`, `targetKey`, `AnomalyRow`, `ChangeRow`, `AlertRow`, `BotDay`, `Subject` (Task 4); `chooseIncident`, `qualityRows`, `incidentResolved`, `IncidentRow`, `QualityPeriodInput` (Task 4); `THRESHOLDS`, `DETECTOR_VERSION`, `DIAGNOSIS_RULES_VERSION`; `SERIES`, `SERIES_KEYS`, `SeriesKey`, `SeriesPoint`; `addDays`.
- Produces (`run.ts`):
  - `interface SiteInfo { id: string; timezone: string; goal_ids: string[] }` (`goal_ids` = the `id` of each entry in `sites.conversion_goals`).
  - `class SeriesError extends Error { code: string }` — `new SeriesError(code, message)`; a store throws it when `get_measurement_series` refuses one target (22023).
  - `type NewAnomaly = Omit<AnomalyRow, 'id' | 'status' | 'incident_id'> & { detector_version: string }`.
  - `type AnomalyPatch = Partial<Pick<AnomalyRow, 'day_to' | 'observed' | 'expected' | 'score' | 'kind' | 'status' | 'incident_id'>>`.
  - `type IncidentPatch = Partial<Omit<IncidentRow, 'id'>>`.
  - `interface Store` (all methods async):
    `siteState(siteId) → string | null`; `setSiteState(siteId, day)`;
    `series(siteId, key: SeriesKey, from, to, subject: Subject | null) → SeriesPoint[]` (throws `SeriesError`);
    `topForms(siteId, from, to, limit) → string[]`;
    `excludedDays(siteId, key: SeriesKey, subject: Subject, from, to) → Set<string>` (days of quality periods and of earlier anomalies of that target);
    `openAnomalies(siteId) → AnomalyRow[]`; `insertAnomaly(siteId, row: NewAnomaly) → AnomalyRow`; `updateAnomaly(id, patch: AnomalyPatch)`;
    `openIncidents(siteId) → IncidentRow[]`; `insertIncident(siteId, row: Omit<IncidentRow, 'id'>) → IncidentRow`; `updateIncident(id, patch: IncidentPatch)`;
    `incidentAnomalies(incidentId) → AnomalyRow[]`; `replaceIncidentQuality(siteId, incidentId, rows: QualityPeriodInput[])`;
    `changes(siteId, from, to, timezone) → ChangeRow[]`; `alerts(siteId, from, to, timezone) → AlertRow[]`; `botDays(siteId, from, to) → BotDay[]`.
  - `interface RunCounts { days; series; opened; extended; resolved; incidentsOpened; incidentsResolved; skipped }` (all numbers).
  - `dueDays(last: string | null, today: string): string[]`.
  - `runSite(store: Store, site: SiteInfo, today: string): Promise<RunCounts>` (`today` = the site's local day, from `todayInZone`).
- Produces (`memory-store.ts`): `class MemoryStore implements Store`, constructor `new MemoryStore({ series?: Record<targetKey, SeriesPoint[]>, forms?: string[], changes?, alerts?, botDays?, unknownGoals?: string[] })`. Public state for tests and the backtest: `lastDay`, `anomalies` (rows with `detector_version`), `incidents`, `quality: Map<incidentId, QualityPeriodInput[]>`, `alertsList`, `seriesCalls`.

Run order per site (spec §7.3, §9):
1. `dueDays`: yesterday on the first run; after a gap, every missed day but at most the last 3; never today; nothing when `last_evaluated_day` is already yesterday.
2. Targets: the six site series with no subject + `goal_conversions` for all goals; the top 10 forms of the last 28 days × the three form series; up to 10 goals × `goal_conversions`. About 50 series calls per site per day, each over 91 days of history + the due days. A `SeriesError` skips that target (`skipped`).
3. Per target and due day: `stepSeries` with the store's excluded days plus the open anomaly's days. Open → insert (`day_from` = the day − window + 1, so a weekly or rate anomaly can span 7 days; `expected` carries `p` when there is one). Extend → `day_to`, latest observed/expected/score/kind. Resolve → `status = 'resolved'`.
4. Each new anomaly joins `chooseIncident(...)` or a new incident.
5. Each touched incident: `collectEvidence` → `diagnose` → span, headline, hypotheses, evidence, `immediate` (sticky: once true, stays true), resolved when `incidentResolved`; then `replaceIncidentQuality` with `qualityRows`.
6. `setSiteState(site, last due day)` — only after everything above, so a crashed run is redone (open anomalies extend rather than duplicate).

- [ ] **Step 1: Write the failing test**

`tests/foundation/mi-run.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../../supabase/functions/_shared/site-time.ts';
import { dueDays, runSite } from '../../supabase/functions/_shared/measurement-intel/run.ts';
import { MemoryStore } from '../../supabase/functions/_shared/measurement-intel/memory-store.ts';
import { targetKey } from '../../supabase/functions/_shared/measurement-intel/collect.ts';

const DAY0 = '2026-06-01';
const dayN = (i) => addDays(DAY0, i);
const pts = (values) => values.map((v, i) => ({ day: dayN(i), value: v, denominator: null,
  coverage: v === null ? 'not_measured' : 'measured' }));
const flat = (n, v) => Array.from({ length: n }, () => v);
const SITE = { id: 'site-1', timezone: 'UTC', goal_ids: [] };

// Form f1: ~100 starts and ~40 completions a day for 100 days; completions are 0 on days 100–101, then recover.
function formStore(extra = {}) {
  const starts = flat(110, 100);
  const completions = [...flat(100, 40), 0, 0, ...flat(8, 40)];
  return new MemoryStore({
    forms: ['f1'],
    series: {
      [targetKey('form_starts', { form_id: 'f1' })]: pts(starts),
      [targetKey('form_completions', { form_id: 'f1' })]: pts(completions),
    },
    ...extra,
  });
}

test('dueDays catches up at most 3 days and never repeats a day', () => {
  assert.deepEqual(dueDays(null, dayN(10)), [dayN(9)]);
  assert.deepEqual(dueDays(dayN(9), dayN(10)), []);
  assert.deepEqual(dueDays(dayN(10), dayN(10)), []);
  assert.deepEqual(dueDays(dayN(7), dayN(10)), [dayN(8), dayN(9)]);
  assert.deepEqual(dueDays(dayN(1), dayN(10)), [dayN(7), dayN(8), dayN(9)]);
});

test('an unknown goal is skipped and the site still finishes', async () => {
  const store = new MemoryStore({ unknownGoals: ['g-gone'] });
  const counts = await runSite(store, { ...SITE, goal_ids: ['g-gone'] }, dayN(50));
  assert.equal(counts.skipped, 1);
  assert.equal(counts.days, 1);
  assert.equal(store.lastDay, dayN(49));
});

test('form completions at 0 while starts hold: measurement fault, suspected then confirmed', async () => {
  const store = formStore();
  let counts = await runSite(store, SITE, dayN(101));                 // evaluates day 100
  assert.equal(counts.opened, 1);
  assert.equal(counts.incidentsOpened, 1);
  assert.equal(store.anomalies.length, 1);
  const [a] = store.anomalies;
  assert.equal(a.series, 'form_completions');
  assert.deepEqual(a.subject, { form_id: 'f1' });
  assert.equal(a.detector_version, 'mi-detector-1');
  const [inc] = store.incidents;
  assert.equal(inc.headline_cause, 'measurement_fault');
  assert.ok(inc.evidence.some((e) => e.kind === 'sibling_signal_steady'));
  assert.deepEqual(store.quality.get(inc.id), [{ series: 'form_completions', subject: { form_id: 'f1' },
    day_from: dayN(100), day_to: dayN(100), status: 'suspected_fault', basis: 'diagnosis' }]);

  counts = await runSite(store, SITE, dayN(102));                     // day 101: still 0
  assert.equal(counts.extended, 1);
  assert.equal(store.anomalies[0].day_to, dayN(101));
  assert.equal(store.quality.get(inc.id)[0].status, 'confirmed_fault', 'steady sibling + 2 measured zeros');
});

test('a second run the same day changes nothing', async () => {
  const store = formStore();
  await runSite(store, SITE, dayN(101));
  const before = JSON.stringify([store.anomalies, store.incidents, [...store.quality], store.lastDay]);
  const calls = store.seriesCalls;
  const counts = await runSite(store, SITE, dayN(101));
  assert.equal(counts.days, 0);
  assert.equal(store.seriesCalls, calls);
  assert.equal(JSON.stringify([store.anomalies, store.incidents, [...store.quality], store.lastDay]), before);
});

test('two ok days resolve the anomaly and the incident; quality rows stay', async () => {
  const store = formStore();
  for (const today of [101, 102, 103]) await runSite(store, SITE, dayN(today));
  assert.equal(store.anomalies[0].status, 'open', 'one ok day (102) is not enough');
  const counts = await runSite(store, SITE, dayN(104));               // day 103: second ok day
  assert.equal(counts.resolved, 1);
  assert.equal(counts.incidentsResolved, 1);
  assert.equal(store.anomalies[0].status, 'resolved');
  assert.equal(store.incidents[0].status, 'resolved');
  assert.equal(store.quality.get(store.incidents[0].id).length, 1);
});

test('immediate stays true after the alert that set it is gone', async () => {
  const store = formStore({ alerts: [{ table: 'uptime_alerts', id: 'u1', kind: 'down', subject: null,
    opened_day: dayN(100), resolved_day: null }] });
  await runSite(store, SITE, dayN(101));
  assert.equal(store.incidents[0].immediate, true);
  store.alertsList = [];
  await runSite(store, SITE, dayN(102));
  assert.equal(store.incidents[0].immediate, true);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/foundation/mi-run.test.mjs`
Expected: FAIL with `Cannot find module …/run.ts`.

- [ ] **Step 3: Write `run.ts`**

```ts
// One detector run for one site (spec §7.3, §9): due days → per-target open/extend/resolve → incidents → diagnosis
// and quality periods. All I/O goes through `Store`, so the Edge Function, the tests and the backtest run the same code.
// Shadow mode: nothing here sends, notifies or calls an AI.
import type { SeriesKey, SeriesPoint } from './series.ts';
import { SERIES, SERIES_KEYS } from './series.ts';
import type { Verdict } from './baseline.ts';
import { stepSeries } from './detect.ts';
import { diagnose, isImmediate } from './diagnosis.ts';
import type { AlertRow, AnomalyRow, BotDay, ChangeRow, Subject } from './collect.ts';
import { collectEvidence, refKeys, targetKey } from './collect.ts';
import type { IncidentRow, QualityPeriodInput } from './incidents.ts';
import { chooseIncident, incidentResolved, qualityRows } from './incidents.ts';
import { DETECTOR_VERSION, DIAGNOSIS_RULES_VERSION, THRESHOLDS as T } from './thresholds.ts';
import { addDays } from '../site-time.ts';

export interface SiteInfo { id: string; timezone: string; goal_ids: string[] }

export class SeriesError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'SeriesError';
    this.code = code;
  }
}

export type NewAnomaly = Omit<AnomalyRow, 'id' | 'status' | 'incident_id'> & { detector_version: string };
export type AnomalyPatch = Partial<Pick<AnomalyRow, 'day_to' | 'observed' | 'expected' | 'score' | 'kind' | 'status' | 'incident_id'>>;
export type IncidentPatch = Partial<Omit<IncidentRow, 'id'>>;

export interface Store {
  siteState(siteId: string): Promise<string | null>;
  setSiteState(siteId: string, day: string): Promise<void>;
  series(siteId: string, key: SeriesKey, from: string, to: string, subject: Subject | null): Promise<SeriesPoint[]>;
  topForms(siteId: string, from: string, to: string, limit: number): Promise<string[]>;
  excludedDays(siteId: string, key: SeriesKey, subject: Subject, from: string, to: string): Promise<Set<string>>;
  openAnomalies(siteId: string): Promise<AnomalyRow[]>;
  insertAnomaly(siteId: string, row: NewAnomaly): Promise<AnomalyRow>;
  updateAnomaly(id: string, patch: AnomalyPatch): Promise<void>;
  openIncidents(siteId: string): Promise<IncidentRow[]>;
  insertIncident(siteId: string, row: Omit<IncidentRow, 'id'>): Promise<IncidentRow>;
  updateIncident(id: string, patch: IncidentPatch): Promise<void>;
  incidentAnomalies(incidentId: string): Promise<AnomalyRow[]>;
  replaceIncidentQuality(siteId: string, incidentId: string, rows: QualityPeriodInput[]): Promise<void>;
  changes(siteId: string, from: string, to: string, timezone: string): Promise<ChangeRow[]>;
  alerts(siteId: string, from: string, to: string, timezone: string): Promise<AlertRow[]>;
  botDays(siteId: string, from: string, to: string): Promise<BotDay[]>;
}

export interface RunCounts {
  days: number;
  series: number;
  opened: number;
  extended: number;
  resolved: number;
  incidentsOpened: number;
  incidentsResolved: number;
  skipped: number;
}

const FORM_SERIES: SeriesKey[] = ['form_starts', 'form_completions', 'form_completion_rate'];
const SITE_SERIES: SeriesKey[] = SERIES_KEYS.filter((k) => SERIES[k].subject === null);

/** Site days to evaluate: yesterday first time; after a gap the missed days, at most the last catchUpDays. */
export function dueDays(last: string | null, today: string): string[] {
  const yesterday = addDays(today, -1);
  const floor = addDays(today, -T.catchUpDays);
  let start = last === null ? yesterday : addDays(last, 1);
  if (start < floor) start = floor;
  const out: string[] = [];
  for (let d = start; d <= yesterday; d = addDays(d, 1)) out.push(d);
  return out;
}

const hasSubject = (s: Subject) => !!(s.form_id || s.goal_id);

function band(v: Verdict) {
  const e = v.expected ?? { median: 0, low: 0, high: 0 };
  return { median: e.median, low: e.low, high: e.high, ...(v.p !== null ? { p: v.p } : {}) };
}

function daysOf(from: string, to: string, into: Set<string>) {
  for (let d = from; d <= to; d = addDays(d, 1)) into.add(d);
}

export async function runSite(store: Store, site: SiteInfo, today: string): Promise<RunCounts> {
  const counts: RunCounts = { days: 0, series: 0, opened: 0, extended: 0, resolved: 0, incidentsOpened: 0, incidentsResolved: 0, skipped: 0 };
  const days = dueDays(await store.siteState(site.id), today);
  if (!days.length) return counts;
  counts.days = days.length;
  const lastDay = days[days.length - 1];
  const from = addDays(days[0], -T.historyDays);

  const forms = await store.topForms(site.id, addDays(lastDay, -(T.fallbackDays - 1)), lastDay, T.maxSubjects);
  const targets: { series: SeriesKey; subject: Subject }[] = [
    ...SITE_SERIES.map((series) => ({ series, subject: {} })),
    { series: 'goal_conversions', subject: {} },
    ...forms.flatMap((form_id) => FORM_SERIES.map((series) => ({ series, subject: { form_id } }))),
    ...site.goal_ids.slice(0, T.maxSubjects).map((goal_id) => ({ series: 'goal_conversions' as SeriesKey, subject: { goal_id } })),
  ];

  const series = new Map<string, SeriesPoint[]>();
  const loaded: typeof targets = [];
  for (const t of targets) {
    try {
      series.set(targetKey(t.series, t.subject), await store.series(site.id, t.series, from, lastDay, hasSubject(t.subject) ? t.subject : null));
      loaded.push(t);
    } catch (e) {
      if (e instanceof SeriesError) { counts.skipped++; continue; }
      throw e;
    }
  }
  counts.series = loaded.length;

  const openByKey = new Map<string, AnomalyRow>();
  for (const a of await store.openAnomalies(site.id)) openByKey.set(targetKey(a.series, a.subject), a);
  const touched = new Map<string, AnomalyRow>();

  for (const t of loaded) {
    const key = targetKey(t.series, t.subject);
    const points = series.get(key) ?? [];
    const base = await store.excludedDays(site.id, t.series, t.subject, from, lastDay);
    for (const day of days) {
      const cur = openByKey.get(key) ?? null;
      const excluded = new Set(base);
      if (cur) daysOf(cur.day_from, cur.day_to, excluded);
      const { action, verdict } = stepSeries(points, day, cur, excluded, { rate: SERIES[t.series].rate });
      if (action === 'open') {
        const row = await store.insertAnomaly(site.id, {
          series: t.series, subject: { ...t.subject }, kind: verdict.kind ?? 'drop', method: verdict.method ?? 'daily',
          day_from: addDays(day, 1 - (verdict.windowDays ?? 1)), day_to: day, observed: verdict.observed ?? 0,
          expected: band(verdict), score: verdict.score ?? 0, detector_version: DETECTOR_VERSION,
        });
        openByKey.set(key, row);
        touched.set(row.id, row);
        counts.opened++;
      } else if (action === 'extend' && cur) {
        const patch: AnomalyPatch = { day_to: day, observed: verdict.observed ?? 0, expected: band(verdict),
          score: verdict.score ?? 0, kind: verdict.kind ?? cur.kind };
        await store.updateAnomaly(cur.id, patch);
        const row = { ...cur, ...patch } as AnomalyRow;
        openByKey.set(key, row);
        touched.set(row.id, row);
        counts.extended++;
      } else if (action === 'resolve' && cur) {
        await store.updateAnomaly(cur.id, { status: 'resolved' });
        openByKey.delete(key);
        touched.set(cur.id, { ...cur, status: 'resolved' });
        counts.resolved++;
      }
    }
  }
  if (!touched.size) {
    await store.setSiteState(site.id, lastDay);
    return counts;
  }

  const [changes, alerts, botDays] = await Promise.all([
    store.changes(site.id, from, lastDay, site.timezone),
    store.alerts(site.id, from, lastDay, site.timezone),
    store.botDays(site.id, from, lastDay),
  ]);
  const incidents = await store.openIncidents(site.id);
  const touchedIncidents = new Set<string>();
  for (const a of touched.values()) {
    if (a.incident_id) { touchedIncidents.add(a.incident_id); continue; }
    const refs = refKeys(collectEvidence({ anomalies: [a], series, changes, alerts, botDays }));
    let inc = chooseIncident(incidents, a, refs);
    if (!inc) {
      inc = await store.insertIncident(site.id, { day_from: a.day_from, day_to: a.day_to, status: 'open',
        headline_cause: 'unknown', hypotheses: [], evidence: [], rules_version: DIAGNOSIS_RULES_VERSION, immediate: false });
      incidents.push(inc);
      counts.incidentsOpened++;
    }
    if (a.day_from < inc.day_from) inc.day_from = a.day_from;
    if (a.day_to > inc.day_to) inc.day_to = a.day_to;
    await store.updateAnomaly(a.id, { incident_id: inc.id });
    touchedIncidents.add(inc.id);
  }

  for (const id of touchedIncidents) {
    const inc = incidents.find((i) => i.id === id);
    if (!inc) continue;   // an anomaly of an already resolved incident: left as it is
    const anomalies = await store.incidentAnomalies(id);
    const evidence = collectEvidence({ anomalies, series, changes, alerts, botDays });
    const d = diagnose(evidence);
    const resolved = incidentResolved(anomalies);
    await store.updateIncident(id, {
      day_from: anomalies.reduce((m, a) => (a.day_from < m ? a.day_from : m), inc.day_from),
      day_to: anomalies.reduce((m, a) => (a.day_to > m ? a.day_to : m), inc.day_to),
      status: resolved ? 'resolved' : 'open',
      headline_cause: d.headline, hypotheses: d.hypotheses, evidence, rules_version: d.rulesVersion,
      immediate: inc.immediate || isImmediate(d, evidence),
    });
    await store.replaceIncidentQuality(site.id, id, qualityRows(d, evidence, anomalies, series));
    if (resolved) counts.incidentsResolved++;
  }
  await store.setSiteState(site.id, lastDay);
  return counts;
}
```

- [ ] **Step 4: Write `memory-store.ts`**

```ts
// In-memory Store for the tests and the backtest: one site, rows kept in arrays, same semantics as SupabaseStore
// (an unknown goal throws SeriesError 22023; quality rows are replaced per incident).
import type { SeriesKey, SeriesPoint } from './series.ts';
import type { AlertRow, AnomalyRow, BotDay, ChangeRow, Subject } from './collect.ts';
import { targetKey } from './collect.ts';
import type { IncidentRow, QualityPeriodInput } from './incidents.ts';
import type { AnomalyPatch, IncidentPatch, NewAnomaly, Store } from './run.ts';
import { SeriesError } from './run.ts';
import { addDays } from '../site-time.ts';

export interface MemoryStoreInit {
  series?: Record<string, SeriesPoint[]>;   // targetKey → points
  forms?: string[];
  changes?: ChangeRow[];
  alerts?: AlertRow[];
  botDays?: BotDay[];
  unknownGoals?: string[];
}

const sameSubject = (a: Subject, b: Subject) => (a.form_id ?? '') === (b.form_id ?? '') && (a.goal_id ?? '') === (b.goal_id ?? '');
const clone = <T>(x: T): T => structuredClone(x);

export class MemoryStore implements Store {
  seriesData: Map<string, SeriesPoint[]>;
  forms: string[];
  changesList: ChangeRow[];
  alertsList: AlertRow[];
  botList: BotDay[];
  unknownGoals: Set<string>;
  lastDay: string | null = null;
  anomalies: (AnomalyRow & { detector_version: string })[] = [];
  incidents: IncidentRow[] = [];
  quality = new Map<string, QualityPeriodInput[]>();
  seriesCalls = 0;
  private seq = 0;

  constructor(init: MemoryStoreInit = {}) {
    this.seriesData = new Map(Object.entries(init.series ?? {}));
    this.forms = init.forms ?? [];
    this.changesList = init.changes ?? [];
    this.alertsList = init.alerts ?? [];
    this.botList = init.botDays ?? [];
    this.unknownGoals = new Set(init.unknownGoals ?? []);
  }

  private id(prefix: string) { return `${prefix}-${++this.seq}`; }

  async siteState() { return this.lastDay; }
  async setSiteState(_siteId: string, day: string) { this.lastDay = day; }

  async series(_siteId: string, key: SeriesKey, from: string, to: string, subject: Subject | null) {
    this.seriesCalls++;
    if (subject?.goal_id && this.unknownGoals.has(subject.goal_id)) throw new SeriesError('22023', `unknown goal ${subject.goal_id}`);
    return clone((this.seriesData.get(targetKey(key, subject ?? {})) ?? []).filter((p) => p.day >= from && p.day <= to));
  }

  async topForms(_siteId: string, _from: string, _to: string, limit: number) { return this.forms.slice(0, limit); }

  async excludedDays(_siteId: string, key: SeriesKey, subject: Subject, from: string, to: string) {
    const out = new Set<string>();
    const add = (a: string, b: string) => {
      for (let d = a < from ? from : a; d <= (b > to ? to : b); d = addDays(d, 1)) out.add(d);
    };
    for (const rows of this.quality.values()) {
      for (const q of rows) {
        if (q.status === 'partial') continue;
        if (q.series === 'all' || (q.series === key && sameSubject(q.subject, subject))) add(q.day_from, q.day_to);
      }
    }
    for (const a of this.anomalies) if (a.series === key && sameSubject(a.subject, subject)) add(a.day_from, a.day_to);
    return out;
  }

  async openAnomalies() { return clone(this.anomalies.filter((a) => a.status === 'open')); }

  async insertAnomaly(_siteId: string, row: NewAnomaly) {
    const full = { ...clone(row), id: this.id('a'), status: 'open' as const, incident_id: null };
    this.anomalies.push(full);
    return clone(full);
  }

  async updateAnomaly(id: string, patch: AnomalyPatch) {
    const a = this.anomalies.find((x) => x.id === id);
    if (a) Object.assign(a, clone(patch));
  }

  async openIncidents() { return clone(this.incidents.filter((i) => i.status === 'open')); }

  async insertIncident(_siteId: string, row: Omit<IncidentRow, 'id'>) {
    const full = { ...clone(row), id: this.id('i') };
    this.incidents.push(full);
    return clone(full);
  }

  async updateIncident(id: string, patch: IncidentPatch) {
    const i = this.incidents.find((x) => x.id === id);
    if (i) Object.assign(i, clone(patch));
  }

  async incidentAnomalies(incidentId: string) { return clone(this.anomalies.filter((a) => a.incident_id === incidentId)); }

  async replaceIncidentQuality(_siteId: string, incidentId: string, rows: QualityPeriodInput[]) {
    this.quality.set(incidentId, clone(rows));
  }

  async changes(_siteId: string, from: string, to: string) { return clone(this.changesList.filter((c) => c.day >= from && c.day <= to)); }
  async alerts(_siteId: string, from: string, to: string) {
    return clone(this.alertsList.filter((a) => a.opened_day <= to && (a.resolved_day ?? to) >= from));
  }
  async botDays(_siteId: string, from: string, to: string) { return clone(this.botList.filter((b) => b.day >= from && b.day <= to)); }
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `node --test tests/foundation/mi-run.test.mjs`
Expected: PASS (6 tests).

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/measurement-intel/run.ts supabase/functions/_shared/measurement-intel/memory-store.ts tests/foundation/mi-run.test.mjs
git commit -m "feat(mi): site run over a store, in-memory store"
```

---

### Task 6: Migration — anomalies, incidents, run state, RPCs, cron, retention

**Files:**
- Create: `supabase/migrations/<version>_measurement_incidents.sql` (version from `node scripts/next-migration.mjs measurement_incidents`; on 2026-12-16 that prints `20261231200021_measurement_incidents.sql`)
- Modify: `tests/foundation/measurement-intel-fixture.mjs` (has_role stub, `ADMIN`, the new migration in `INTEL_MIGRATIONS`)
- Test: `tests/foundation/measurement-incidents.test.mjs`

**Interfaces:**
- Consumes: `measurement_quality_periods` and `measurement_intel_retention()` from `20261231200019_site_change_log.sql` (PR 1); `public.has_role(uuid, app_role)`; `public.site_tz(uuid)`; `form_sessions(site_id, form_id, started_at)`; the series keys, anomaly kinds, methods, causes and headlines from Tasks 1–3 (the SQL CHECKs repeat them; the test compares them).
- Produces (SQL):
  - `measurement_incidents(id, site_id, day_from, day_to, status 'open'|'resolved', headline_cause, hypotheses jsonb, evidence jsonb, rules_version, immediate, visible_to_owner default false, opened_at, resolved_at, updated_at)`.
  - `measurement_anomalies(id, site_id, series, subject jsonb NOT NULL default '{}', kind, method, day_from, day_to, observed, expected jsonb, score, detector_version, status, incident_id → measurement_incidents ON DELETE SET NULL, opened_at, resolved_at)`; at most one open row per (site, series, subject).
  - `measurement_intel_site_state(site_id PK, last_evaluated_day, updated_at)` — service role only.
  - Trigger `mi_stamp_status()`: `resolved_at` when status turns resolved (cleared when reopened); incidents also get `updated_at`.
  - `measurement_quality_periods.incident_id` FK → `measurement_incidents ON DELETE CASCADE`; owners see a row only when it has no incident or its incident is visible to them.
  - `mi_replace_incident_quality(p_site_id uuid, p_incident_id uuid, p_rows jsonb) → integer` (rows written; 22023 when the incident is not the site's). Each row: `{series, subject, day_from, day_to, status, basis}`; an empty subject is stored as NULL.
  - `mi_top_forms(p_site_id uuid, p_from date, p_to date, p_limit integer) → TABLE(form_id text)` — forms with the most started sessions in those site days, ties by form_id, at most `least(p_limit, 50)`.
  - `measurement_intel_cron_secret_matches(p_secret text) → boolean`; Vault secret `measurement_intel_cron_secret`; cron job `measurement-intel` at `47 * * * *`.
  - `measurement_intel_retention()` returns the PR 1 keys plus `measurement_anomalies` and `measurement_incidents` (both kept 400 days after `day_to`).
  - All RPCs above: service role only.

RLS while in shadow mode (spec §11, §16): admins (`has_role(auth.uid(), 'admin')`) read every incident, anomaly and quality row; an owner reads an incident only when `visible_to_owner` is true (nothing sets it in PR 2), an anomaly only through such an incident, and never the quality rows of a shadow incident. Evidence keeps exact counts — it is admin-only until PR 3 decides what an owner sees.

- [ ] **Step 1: Get the migration version**

Run: `node scripts/next-migration.mjs measurement_incidents`
Expected: `supabase/migrations/20261231200021_measurement_incidents.sql` (use whatever it prints; never "latest + 1").

- [ ] **Step 2: Extend the fixture**

In `tests/foundation/measurement-intel-fixture.mjs`:

1. Replace the export line `export { asUser, OWNER, OTHER, S1, S2 };` with:

```js
export { asUser, OWNER, OTHER, S1, S2 };
export const ADMIN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
```

2. Replace the `INTEL_MIGRATIONS` line with:

```js
export const INTEL_MIGRATIONS = ['_ga4_external_conversions.sql', '_site_change_log.sql', '_measurement_series.sql',
  '_measurement_incidents.sql'];
```

3. At the top of the SQL string passed to `pg.exec` in `intelDb` (before `ALTER TABLE public.sites ADD COLUMN tracking_mode …`), add the role stub — same as `20250806194534` and `privacy-risk-rls.test.mjs`:

```js
    CREATE TYPE public.app_role AS ENUM ('admin', 'moderator', 'user');
    CREATE TABLE public.user_roles (user_id uuid, role public.app_role);
    INSERT INTO public.user_roles VALUES ('${ADMIN}', 'admin');
    CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean LANGUAGE sql STABLE
      SECURITY DEFINER SET search_path = ''
      AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role) $$;
```

- [ ] **Step 3: Write the failing test**

`tests/foundation/measurement-incidents.test.mjs`:

```js
// measurement_anomalies, measurement_incidents, run state, quality-period visibility, RPCs, cron secret and retention
// (spec 2026-12-16-measurement-intelligence-design.md §7.3, §9, §10, §11, §15). Shadow mode: owners see nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { intelDb, asUser, OWNER, OTHER, ADMIN, S1, S2 } from './measurement-intel-fixture.mjs';
import { SERIES_KEYS } from '../../supabase/functions/_shared/measurement-intel/series.ts';
import { CAUSES } from '../../supabase/functions/_shared/measurement-intel/diagnosis.ts';

const MIG = new URL('../../supabase/migrations/', import.meta.url);
const SQL = readFileSync(new URL(readdirSync(MIG).find((f) => f.endsWith('_measurement_incidents.sql')), MIG), 'utf8');

async function incident(pg, site = S1, extra = '') {
  return (await pg.query(`INSERT INTO public.measurement_incidents (site_id, day_from, day_to, rules_version${extra ? ', visible_to_owner' : ''})
    VALUES ($1, current_date - 3, current_date - 2, 'mi-diagnosis-1'${extra ? `, ${extra}` : ''}) RETURNING id`, [site])).rows[0].id;
}
async function anomaly(pg, { site = S1, series = 'form_completions', subject = { form_id: 'f1' }, incidentId = null, dayTo = 'current_date - 2' } = {}) {
  return (await pg.query(`INSERT INTO public.measurement_anomalies (site_id, series, subject, kind, method, day_from, day_to,
      observed, expected, score, detector_version, incident_id)
    VALUES ($1, $2, $3::jsonb, 'zero_while_active', 'daily', ${dayTo}, ${dayTo}, 0, '{"median":40,"low":30,"high":50}', 9.5,
      'mi-detector-1', $4) RETURNING id`, [site, series, JSON.stringify(subject), incidentId])).rows[0].id;
}
const count = async (pg, user, table) => asUser(pg, user, async () =>
  (await pg.query(`SELECT count(*)::int AS n FROM public.${table}`)).rows[0].n);

test('SQL CHECKs list exactly the series keys and causes the code knows', () => {
  for (const k of SERIES_KEYS) assert.match(SQL, new RegExp(`'${k}'`), `series ${k}`);
  for (const c of [...CAUSES, 'mixed', 'unknown']) assert.match(SQL, new RegExp(`'${c}'`), `cause ${c}`);
  for (const k of ['drop', 'spike', 'zero_while_active', 'rate_shift', 'daily', 'weekly_poisson', 'rate']) {
    assert.match(SQL, new RegExp(`'${k}'`), k);
  }
  assert.ok(!/reported_channel/.test(SQL));
});

test('one open anomaly per site, series and subject; resolved_at and updated_at are stamped', async () => {
  const pg = await intelDb();
  const a = await anomaly(pg);
  await assert.rejects(anomaly(pg), /duplicate key/);
  await anomaly(pg, { subject: { form_id: 'f2' } });                 // other subject: fine
  await anomaly(pg, { site: S2 });                                    // other site: fine
  await pg.query(`UPDATE public.measurement_anomalies SET status = 'resolved' WHERE id = $1`, [a]);
  const row = (await pg.query(`SELECT resolved_at FROM public.measurement_anomalies WHERE id = $1`, [a])).rows[0];
  assert.ok(row.resolved_at instanceof Date);
  await anomaly(pg);                                                  // a new open one after resolving

  const i = await incident(pg);
  const before = (await pg.query(`SELECT updated_at FROM public.measurement_incidents WHERE id = $1`, [i])).rows[0].updated_at;
  await pg.query(`UPDATE public.measurement_incidents SET status = 'resolved', updated_at = '2000-01-01' WHERE id = $1`, [i]);
  const after = (await pg.query(`SELECT resolved_at, updated_at FROM public.measurement_incidents WHERE id = $1`, [i])).rows[0];
  assert.ok(after.resolved_at instanceof Date);
  assert.ok(after.updated_at >= before, 'updated_at is set by the trigger');
  await assert.rejects(pg.query(`UPDATE public.measurement_incidents SET headline_cause = 'gremlins' WHERE id = $1`, [i]), /check/);
});

test('shadow mode: admins read incidents and anomalies, owners only visible ones of their own sites', async () => {
  const pg = await intelDb();
  const shadow = await incident(pg);
  await anomaly(pg, { incidentId: shadow });
  assert.equal(await count(pg, ADMIN, 'measurement_incidents'), 1);
  assert.equal(await count(pg, ADMIN, 'measurement_anomalies'), 1);
  assert.equal(await count(pg, OWNER, 'measurement_incidents'), 0);
  assert.equal(await count(pg, OWNER, 'measurement_anomalies'), 0);

  await pg.query(`UPDATE public.measurement_incidents SET visible_to_owner = true WHERE id = $1`, [shadow]);
  assert.equal(await count(pg, OWNER, 'measurement_incidents'), 1);
  assert.equal(await count(pg, OWNER, 'measurement_anomalies'), 1);
  assert.equal(await count(pg, OTHER, 'measurement_incidents'), 0, 'never another owner');
  assert.equal(await count(pg, OTHER, 'measurement_anomalies'), 0);
  await assert.rejects(asUser(pg, OWNER, () => pg.query(`UPDATE public.measurement_incidents SET status = 'resolved'`)),
    /permission denied/);
  await assert.rejects(asUser(pg, OWNER, () => pg.query(`SELECT * FROM public.measurement_intel_site_state`)), /permission denied/);
});

test('owners never see quality rows of a shadow incident; deleting the incident deletes its rows', async () => {
  const pg = await intelDb();
  const i = await incident(pg);
  await pg.query(`INSERT INTO public.measurement_quality_periods (site_id, series, day_from, day_to, status, basis, incident_id)
    VALUES ($1, 'form_completions', current_date - 3, current_date - 2, 'suspected_fault', 'diagnosis', $2),
           ($1, 'sessions', current_date - 9, current_date - 9, 'missing', 'coverage', NULL)`, [S1, i]);
  assert.equal(await count(pg, OWNER, 'measurement_quality_periods'), 1, 'only the row without an incident');
  assert.equal(await count(pg, ADMIN, 'measurement_quality_periods'), 2);
  await pg.query(`UPDATE public.measurement_incidents SET visible_to_owner = true WHERE id = $1`, [i]);
  assert.equal(await count(pg, OWNER, 'measurement_quality_periods'), 2);
  await assert.rejects(pg.query(`INSERT INTO public.measurement_quality_periods (site_id, series, day_from, day_to, status, basis, incident_id)
    VALUES ($1, 'sessions', current_date, current_date, 'partial', 'coverage', gen_random_uuid())`, [S1]), /foreign key/);
  await pg.query(`DELETE FROM public.measurement_incidents WHERE id = $1`, [i]);
  assert.equal((await pg.query(`SELECT count(*)::int AS n FROM public.measurement_quality_periods`)).rows[0].n, 1);
});

test('mi_replace_incident_quality replaces the rows of one incident and checks the site', async () => {
  const pg = await intelDb();
  const i = await incident(pg);
  const other = await incident(pg, S2);
  const rows = (status) => JSON.stringify([
    { series: 'form_completions', subject: { form_id: 'f1' }, day_from: '2026-06-01', day_to: '2026-06-02', status, basis: 'diagnosis' },
    { series: 'all', subject: {}, day_from: '2026-06-02', day_to: '2026-06-02', status: 'partial', basis: 'coverage' },
  ]);
  const call = (site, inc, r) => pg.query(`SELECT public.mi_replace_incident_quality($1, $2, $3::jsonb) AS n`, [site, inc, r]);
  assert.equal((await call(S1, i, rows('suspected_fault'))).rows[0].n, 2);
  assert.equal((await call(S1, i, rows('confirmed_fault'))).rows[0].n, 2);
  const q = (await pg.query(`SELECT series, subject, status FROM public.measurement_quality_periods
    WHERE incident_id = $1 ORDER BY series`, [i])).rows;
  assert.deepEqual(q, [{ series: 'all', subject: null, status: 'partial' },
    { series: 'form_completions', subject: { form_id: 'f1' }, status: 'confirmed_fault' }]);
  assert.equal((await call(S1, i, '[]')).rows[0].n, 0);
  assert.equal((await pg.query(`SELECT count(*)::int AS n FROM public.measurement_quality_periods`)).rows[0].n, 0);
  await assert.rejects(call(S1, other, rows('suspected_fault')), /not an incident of this site/);
  await assert.rejects(asUser(pg, OWNER, () => call(S1, i, '[]')), /permission denied/);
});

test('mi_top_forms ranks forms by started sessions in site days', async () => {
  const pg = await intelDb();
  await pg.query(`UPDATE public.sites SET timezone = 'Europe/Stockholm' WHERE id = $1`, [S1]);
  await pg.exec(`
    INSERT INTO public.form_sessions (site_id, form_id, started_at) VALUES
      ('${S1}', 'a', '2026-06-10 10:00+00'), ('${S1}', 'a', '2026-06-10 11:00+00'), ('${S1}', 'a', '2026-06-11 11:00+00'),
      ('${S1}', 'b', '2026-06-10 12:00+00'), ('${S1}', 'b', '2026-06-10 13:00+00'), ('${S1}', 'b', '2026-06-10 14:00+00'),
      ('${S1}', 'c', '2026-06-10 15:00+00'),
      ('${S1}', 'late', '2026-06-11 22:30+00'),             -- 2026-06-12 00:30 in Stockholm: outside
      ('${S1}', NULL, '2026-06-10 15:00+00'),
      ('${S2}', 'x', '2026-06-10 15:00+00');`);
  const top = async (limit) => (await pg.query(`SELECT form_id FROM public.mi_top_forms($1, '2026-06-10', '2026-06-11', $2)`,
    [S1, limit])).rows.map((r) => r.form_id);
  assert.deepEqual(await top(10), ['a', 'b', 'c']);
  assert.deepEqual(await top(2), ['a', 'b']);
  await assert.rejects(asUser(pg, OWNER, () => top(10)), /permission denied/);
});

test('cron secret: false without Vault or with a short secret; service role only', async () => {
  const pg = await intelDb();
  const m = async (s) => (await pg.query(`SELECT public.measurement_intel_cron_secret_matches($1) AS ok`, [s])).rows[0].ok;
  assert.equal(await m(null), false);
  assert.equal(await m('short'), false);
  assert.equal(await m('x'.repeat(64)), false, 'no vault schema here');
  await assert.rejects(asUser(pg, OWNER, () => m('x'.repeat(64))), /permission denied/);
  assert.match(SQL, /'measurement-intel',\s*'47 \* \* \* \*'/);
  assert.match(SQL, /functions\/v1\/measurement-intel'/);
});

test('retention keeps anomalies and incidents 400 days and the PR 1 keys', async () => {
  const pg = await intelDb();
  const oldInc = (await pg.query(`INSERT INTO public.measurement_incidents (site_id, day_from, day_to, status, rules_version)
    VALUES ($1, current_date - 410, current_date - 405, 'resolved', 'mi-diagnosis-1') RETURNING id`, [S1])).rows[0].id;
  await incident(pg);
  await anomaly(pg, { incidentId: oldInc, dayTo: 'current_date - 405' });
  await anomaly(pg, { subject: { form_id: 'f2' }, dayTo: 'current_date - 399' });
  await pg.query(`UPDATE public.measurement_anomalies SET status = 'resolved'`);
  const r = (await pg.query(`SELECT public.measurement_intel_retention() AS r`)).rows[0].r;
  assert.equal(r.measurement_anomalies, 1);
  assert.equal(r.measurement_incidents, 1);
  for (const k of ['external_conversions_daily', 'external_import_runs', 'runs_timed_out', 'site_change_log',
    'measurement_quality_periods']) assert.ok(k in r, k);
  assert.equal((await pg.query(`SELECT count(*)::int AS n FROM public.measurement_incidents`)).rows[0].n, 1);
});
```

- [ ] **Step 4: Run the test to verify it fails**

Run: `node --test tests/foundation/measurement-incidents.test.mjs`
Expected: FAIL — every test errors with `migration *_measurement_incidents.sql missing` (the fixture loads it), except the first, which errors reading the SQL file.

- [ ] **Step 5: Write the migration**

`supabase/migrations/20261231200021_measurement_incidents.sql`:

```sql
-- Measurement Intelligence PR 2 (spec 2026-12-16-measurement-intelligence-design.md §7.3, §9, §10, §11, §15):
-- anomalies per series, incidents with their diagnosis, the per-site run state, quality periods tied to incidents,
-- the hourly measurement-intel cron job and retention. Shadow mode: owners see nothing until visible_to_owner is set
-- (PR 3); nothing here notifies anyone.

CREATE TABLE IF NOT EXISTS public.measurement_incidents (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id          uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  day_from         date NOT NULL,
  day_to           date NOT NULL CHECK (day_to >= day_from),
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  headline_cause   text NOT NULL DEFAULT 'unknown' CHECK (headline_cause IN ('measurement_fault', 'configuration_change',
                     'real_change', 'bot_traffic', 'external_event', 'mixed', 'unknown')),
  hypotheses       jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Evidence keeps exact counts: admin-only while in shadow mode.
  evidence         jsonb NOT NULL DEFAULT '[]'::jsonb,
  rules_version    text NOT NULL,
  -- Sticky: once an incident qualified for an immediate alert it stays so (the run never sets it back to false).
  immediate        boolean NOT NULL DEFAULT false,
  visible_to_owner boolean NOT NULL DEFAULT false,
  opened_at        timestamptz NOT NULL DEFAULT now(),
  resolved_at      timestamptz,
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS measurement_incidents_site ON public.measurement_incidents (site_id, status, day_to DESC);

CREATE TABLE IF NOT EXISTS public.measurement_anomalies (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id          uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  series           text NOT NULL CHECK (series IN ('sessions', 'page_views', 'aggregate_visits', 'consent_choices',
                     'analytics_accept_rate', 'form_starts', 'form_completions', 'form_completion_rate', 'goal_conversions',
                     'server_hits')),
  -- {} for a site series, {"form_id": …} or {"goal_id": …} for one form or goal.
  subject          jsonb NOT NULL DEFAULT '{}'::jsonb,
  kind             text NOT NULL CHECK (kind IN ('drop', 'spike', 'zero_while_active', 'rate_shift')),
  method           text NOT NULL CHECK (method IN ('daily', 'weekly_poisson', 'rate')),
  -- A weekly Poisson or rate anomaly starts at the first day of its 7-day window.
  day_from         date NOT NULL,
  day_to           date NOT NULL CHECK (day_to >= day_from),
  observed         numeric NOT NULL,
  expected         jsonb NOT NULL,   -- {median, low, high, p?}
  score            numeric NOT NULL,
  detector_version text NOT NULL,
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  incident_id      uuid REFERENCES public.measurement_incidents(id) ON DELETE SET NULL,
  opened_at        timestamptz NOT NULL DEFAULT now(),
  resolved_at      timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS measurement_anomalies_one_open
  ON public.measurement_anomalies (site_id, series, subject) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS measurement_anomalies_incident ON public.measurement_anomalies (incident_id);
CREATE INDEX IF NOT EXISTS measurement_anomalies_site ON public.measurement_anomalies (site_id, series, day_to DESC);

-- Last site day the detector evaluated (one row per site); the run catches up at most 3 days.
CREATE TABLE IF NOT EXISTS public.measurement_intel_site_state (
  site_id            uuid PRIMARY KEY REFERENCES public.sites(id) ON DELETE CASCADE,
  last_evaluated_day date NOT NULL,
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.mi_stamp_status()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.status = 'resolved' AND OLD.status IS DISTINCT FROM 'resolved' THEN
    NEW.resolved_at := now();
  ELSIF NEW.status = 'open' THEN
    NEW.resolved_at := NULL;
  END IF;
  IF TG_TABLE_NAME = 'measurement_incidents' THEN
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.mi_stamp_status() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS mi_stamp_incident ON public.measurement_incidents;
CREATE TRIGGER mi_stamp_incident BEFORE UPDATE ON public.measurement_incidents
  FOR EACH ROW EXECUTE FUNCTION public.mi_stamp_status();
DROP TRIGGER IF EXISTS mi_stamp_anomaly ON public.measurement_anomalies;
CREATE TRIGGER mi_stamp_anomaly BEFORE UPDATE ON public.measurement_anomalies
  FOR EACH ROW EXECUTE FUNCTION public.mi_stamp_status();

ALTER TABLE public.measurement_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.measurement_anomalies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.measurement_intel_site_state ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins read incidents" ON public.measurement_incidents;
CREATE POLICY "Admins read incidents" ON public.measurement_incidents FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));
DROP POLICY IF EXISTS "Owners read visible incidents" ON public.measurement_incidents;
CREATE POLICY "Owners read visible incidents" ON public.measurement_incidents FOR SELECT TO authenticated
  USING (visible_to_owner AND site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));

DROP POLICY IF EXISTS "Admins read anomalies" ON public.measurement_anomalies;
CREATE POLICY "Admins read anomalies" ON public.measurement_anomalies FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));
DROP POLICY IF EXISTS "Owners read anomalies of visible incidents" ON public.measurement_anomalies;
CREATE POLICY "Owners read anomalies of visible incidents" ON public.measurement_anomalies FOR SELECT TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid())
         AND incident_id IN (SELECT i.id FROM public.measurement_incidents i WHERE i.visible_to_owner));

REVOKE ALL ON public.measurement_incidents, public.measurement_anomalies, public.measurement_intel_site_state
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.measurement_incidents, public.measurement_anomalies TO authenticated;
GRANT ALL ON public.measurement_incidents, public.measurement_anomalies, public.measurement_intel_site_state TO service_role;

-- Quality periods (PR 1) belong to their incident: deleted with it, and hidden from the owner while it is in shadow.
ALTER TABLE public.measurement_quality_periods DROP CONSTRAINT IF EXISTS measurement_quality_periods_incident_fk;
ALTER TABLE public.measurement_quality_periods ADD CONSTRAINT measurement_quality_periods_incident_fk
  FOREIGN KEY (incident_id) REFERENCES public.measurement_incidents(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS measurement_quality_periods_incident ON public.measurement_quality_periods (incident_id);
DROP POLICY IF EXISTS "Owners read their quality periods" ON public.measurement_quality_periods;
CREATE POLICY "Owners read their quality periods" ON public.measurement_quality_periods FOR SELECT TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid())
         AND (incident_id IS NULL
              OR incident_id IN (SELECT i.id FROM public.measurement_incidents i WHERE i.visible_to_owner)));
DROP POLICY IF EXISTS "Admins read quality periods" ON public.measurement_quality_periods;
CREATE POLICY "Admins read quality periods" ON public.measurement_quality_periods FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

-- The detector's quality rows for one incident, replaced as a whole on every run.
CREATE OR REPLACE FUNCTION public.mi_replace_incident_quality(p_site_id uuid, p_incident_id uuid, p_rows jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_n integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.measurement_incidents WHERE id = p_incident_id AND site_id = p_site_id) THEN
    RAISE EXCEPTION 'not an incident of this site' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.measurement_quality_periods WHERE site_id = p_site_id AND incident_id = p_incident_id;
  INSERT INTO public.measurement_quality_periods (site_id, series, subject, day_from, day_to, status, basis, incident_id)
  SELECT p_site_id, r->>'series', nullif(r->'subject', '{}'::jsonb), (r->>'day_from')::date, (r->>'day_to')::date,
         r->>'status', r->>'basis', p_incident_id
    FROM jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) AS r;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.mi_replace_incident_quality(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mi_replace_incident_quality(uuid, uuid, jsonb) TO service_role;

-- Forms with the most started sessions in [p_from, p_to] site days: the run watches at most 10 of them.
CREATE OR REPLACE FUNCTION public.mi_top_forms(p_site_id uuid, p_from date, p_to date, p_limit integer)
RETURNS TABLE(form_id text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT f.form_id
    FROM public.form_sessions f
   WHERE f.site_id = p_site_id
     AND f.form_id IS NOT NULL
     AND f.started_at >= (p_from::timestamp AT TIME ZONE public.site_tz(p_site_id))
     AND f.started_at < ((p_to + 1)::timestamp AT TIME ZONE public.site_tz(p_site_id))
   GROUP BY f.form_id
   ORDER BY count(*) DESC, f.form_id
   LIMIT least(greatest(coalesce(p_limit, 10), 0), 50);
$$;
REVOKE ALL ON FUNCTION public.mi_top_forms(uuid, date, date, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mi_top_forms(uuid, date, date, integer) TO service_role;

-- Cron auth, as for pipeline-freshness: a random secret in Vault, sent in x-cron-secret.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'supabase_vault') THEN
    IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'measurement_intel_cron_secret') THEN
      PERFORM vault.create_secret(
        encode(extensions.gen_random_bytes(32), 'hex'),
        'measurement_intel_cron_secret',
        'x-cron-secret for the measurement-intel cron job → measurement-intel Edge Function'
      );
    END IF;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.measurement_intel_cron_secret_matches(p_secret text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_secret IS NULL OR length(p_secret) < 32 THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM vault.decrypted_secrets
    WHERE name = 'measurement_intel_cron_secret' AND decrypted_secret = p_secret
  );
EXCEPTION WHEN undefined_table OR invalid_schema_name THEN
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION public.measurement_intel_cron_secret_matches(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.measurement_intel_cron_secret_matches(text) TO service_role;

-- Hourly at :47 (after pipeline-freshness at :41). Needs pg_cron, pg_net and Vault (not in every environment).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net')
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'supabase_vault') THEN
    PERFORM cron.schedule(
      'measurement-intel',
      '47 * * * *',
      $job$
      SELECT net.http_post(
        url := 'https://cxmkdtgfocgbfizawlwa.supabase.co/functions/v1/measurement-intel',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'measurement_intel_cron_secret')
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 60000
      );
      $job$
    );
  END IF;
END $$;

-- Retention (§15): PR 0 and PR 1 parts unchanged, plus anomalies and incidents 400 days after they ended
-- (an incident's quality rows go with it through the FK).
CREATE OR REPLACE FUNCTION public.measurement_intel_retention()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_timed_out bigint;
  v_daily     bigint;
  v_runs      bigint;
  v_changes   bigint;
  v_periods   bigint;
  v_anomalies bigint;
  v_incidents bigint;
BEGIN
  UPDATE public.external_import_runs SET status = 'failed', error = 'timeout', finished_at = now()
   WHERE status = 'running' AND started_at < now() - interval '1 hour';
  GET DIAGNOSTICS v_timed_out = ROW_COUNT;

  DELETE FROM public.external_conversions_daily e
   USING public.sites s LEFT JOIN public.gdpr_settings g ON g.site_id = s.id
   WHERE e.site_id = s.id AND e.day < (now() - make_interval(days => coalesce(g.data_retention_days, 365)))::date;
  GET DIAGNOSTICS v_daily = ROW_COUNT;

  DELETE FROM public.external_import_runs WHERE started_at < now() - interval '400 days';
  GET DIAGNOSTICS v_runs = ROW_COUNT;

  DELETE FROM public.site_change_log l
   USING public.sites s LEFT JOIN public.gdpr_settings g ON g.site_id = s.id
   WHERE l.site_id = s.id
     AND l.changed_at < now() - make_interval(days => greatest(coalesce(g.data_retention_days, 365), 400));
  GET DIAGNOSTICS v_changes = ROW_COUNT;

  DELETE FROM public.measurement_quality_periods q
   USING public.sites s LEFT JOIN public.gdpr_settings g ON g.site_id = s.id
   WHERE q.site_id = s.id AND q.day_to < (now() - make_interval(days => coalesce(g.data_retention_days, 365)))::date;
  GET DIAGNOSTICS v_periods = ROW_COUNT;

  DELETE FROM public.measurement_anomalies WHERE day_to < (now() - interval '400 days')::date;
  GET DIAGNOSTICS v_anomalies = ROW_COUNT;

  DELETE FROM public.measurement_incidents WHERE day_to < (now() - interval '400 days')::date;
  GET DIAGNOSTICS v_incidents = ROW_COUNT;

  RETURN jsonb_build_object('external_conversions_daily', v_daily, 'external_import_runs', v_runs,
                            'runs_timed_out', v_timed_out, 'site_change_log', v_changes,
                            'measurement_quality_periods', v_periods,
                            'measurement_anomalies', v_anomalies, 'measurement_incidents', v_incidents);
END;
$$;
REVOKE ALL ON FUNCTION public.measurement_intel_retention() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.measurement_intel_retention() TO service_role;

NOTIFY pgrst, 'reload schema';
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `node --test tests/foundation/measurement-incidents.test.mjs tests/foundation/site-change-log.test.mjs tests/foundation/measurement-series.test.mjs tests/foundation/ga4-external-conversions.test.mjs tests/foundation/migration-dates.test.mjs`
Expected: PASS (8 new tests; the PR 0/PR 1 suites unchanged now that the fixture loads the new migration too).

- [ ] **Step 7: Commit**

```bash
git add supabase/migrations/20261231200021_measurement_incidents.sql tests/foundation/measurement-intel-fixture.mjs tests/foundation/measurement-incidents.test.mjs
git commit -m "feat(mi): anomalies, incidents, run state, cron and retention"
```

---

### Task 7: SupabaseStore and the measurement-intel Edge Function

**Files:**
- Create: `supabase/functions/_shared/measurement-intel/supabase-store.ts`
- Create: `supabase/functions/measurement-intel/index.ts`
- Modify: `supabase/config.toml` (add `[functions.measurement-intel]` after `[functions.pipeline-freshness]`)
- Test: `tests/foundation/mi-supabase-store.test.mjs`, `tests/foundation/measurement-intel-edge.test.mjs`

**Interfaces:**
- Consumes: `Store`, `SeriesError`, `runSite`, `SiteInfo`, `RunCounts`, `NewAnomaly`, `AnomalyPatch`, `IncidentPatch` (Task 5); `AnomalyRow`, `AlertRow`, `AlertTable`, `BotDay`, `ChangeRow`, `Subject` (Task 4); `IncidentRow`, `QualityPeriodInput` (Task 4); `SeriesKey`, `SeriesPoint`, `Coverage` (PR 1 `series.ts`); `dayInZone`, `rangeBoundsInZone`, `todayInZone` (`_shared/site-time.ts`); SQL from Task 6 (`measurement_anomalies`, `measurement_incidents`, `measurement_intel_site_state`, `mi_replace_incident_quality`, `mi_top_forms`, `measurement_intel_cron_secret_matches`) and PR 1 (`get_measurement_series`, `site_changes`, `measurement_quality_periods`); `uptime_alerts(kind)`, `pipeline_alerts(pipeline)`, `conversion_alerts(kind, subject)` (all with `opened_at`, `resolved_at`); `aggregate_filtered_daily(site_id, day, reason, hits)`.
- Produces:
  - `export interface Db { from(table: string): any; rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: DbError | null }> }`, `export interface DbError { code?: string; message: string }`.
  - `export class SupabaseStore implements Store { constructor(db: Db) }`.
  - Edge Function `measurement-intel`: POST only (405), `x-cron-secret` checked by `measurement_intel_cron_secret_matches` (401), runs `runSite` for every active site at its own `todayInZone`, returns `{ sites, failed, days, series, opened, extended, resolved, incidentsOpened, incidentsResolved, skipped }`.

Store semantics that differ from a plain table read:
- `series()`: PostgREST returns `numeric` as a number or a string — both become numbers; `null` stays `null`. Error code `22023` (unknown series/goal, bad range) → `SeriesError`, so `runSite` skips that target; any other error is thrown and fails the site.
- `changes()` / `alerts()`: the window is the site days `[from, to]` turned into instants with `rangeBoundsInZone`; each row's day is `dayInZone(…, timezone)`. `pipeline_alerts` has no `kind`: its `pipeline` is the kind. Only `conversion_alerts` has a subject.
- `excludedDays()`: quality periods that are not `partial` (series `all`, or the same series and subject) plus earlier anomalies of the same target, clipped to `[from, to]` — same as `MemoryStore`.
- `botDays()`: `aggregate_filtered_daily` summed over reasons per day (the burst filter's dropped hits). Server/AI hits are their own series (`server_hits`), so they are not counted twice here.

- [ ] **Step 1: Write the failing store test**

`tests/foundation/mi-supabase-store.test.mjs`:

```js
// SupabaseStore against a recorded PostgREST mock: numeric mapping, SeriesError on 22023, site-day windows for
// changes and alerts, excluded days and bot days (spec §7.3, §8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockDatabase } from './edge-harness.mjs';
import { SupabaseStore } from '../../supabase/functions/_shared/measurement-intel/supabase-store.ts';
import { SeriesError } from '../../supabase/functions/_shared/measurement-intel/run.ts';

const S = '11111111-1111-4111-8111-111111111111';
const cond = (op, column, kind = 'eq') => op.conditions.find((c) => c.column === column && c.op === kind)?.value;

test('series maps numeric strings, keeps nulls, and turns 22023 into SeriesError', async () => {
  const { client, calls } = mockDatabase((op) => {
    if (op.args.p_subject?.goal_id === 'gone') return { data: null, error: { code: '22023', message: 'unknown goal gone' } };
    if (op.args.p_series === 'page_views') return { data: null, error: { code: '57014', message: 'timeout' } };
    return { data: [{ day: '2026-06-01', value: '12', denominator: null, coverage: 'measured' },
      { day: '2026-06-02', value: null, denominator: null, coverage: 'not_measured' }], error: null };
  });
  const store = new SupabaseStore(client);
  assert.deepEqual(await store.series(S, 'sessions', '2026-06-01', '2026-06-02', null), [
    { day: '2026-06-01', value: 12, denominator: null, coverage: 'measured' },
    { day: '2026-06-02', value: null, denominator: null, coverage: 'not_measured' }]);
  assert.deepEqual(calls[0].args, { p_site_id: S, p_series: 'sessions', p_from: '2026-06-01', p_to: '2026-06-02', p_subject: null });
  await assert.rejects(store.series(S, 'goal_conversions', '2026-06-01', '2026-06-02', { goal_id: 'gone' }),
    (e) => e instanceof SeriesError && e.code === '22023');
  await assert.rejects(store.series(S, 'page_views', '2026-06-01', '2026-06-02', null),
    (e) => !(e instanceof SeriesError) && /timeout/.test(e.message));
});

test('changes and alerts use site-day bounds and local days', async () => {
  const { client, calls } = mockDatabase((op) => {
    if (op.table === 'site_changes') {
      return { data: [{ changed_at: '2026-06-10T22:30:00+00:00', kind: 'setting', setting: 'tracking_mode', source: 'site_change_log' }], error: null };
    }
    if (op.table === 'uptime_alerts') return { data: [{ id: 'u1', kind: 'down', opened_at: '2026-06-10T21:59:00Z', resolved_at: null }], error: null };
    if (op.table === 'pipeline_alerts') {
      return { data: [{ id: 'p1', pipeline: 'consents', opened_at: '2026-06-10T10:00:00Z', resolved_at: '2026-06-11T23:00:00Z' }], error: null };
    }
    if (op.table === 'conversion_alerts') {
      return { data: [{ id: 'c1', kind: 'form_zero_completions', subject: 'f1', opened_at: '2026-06-10T10:00:00Z', resolved_at: null }], error: null };
    }
    return { data: [], error: null };
  });
  const store = new SupabaseStore(client);
  const tz = 'Europe/Stockholm';
  assert.deepEqual(await store.changes(S, '2026-06-01', '2026-06-11', tz), [
    { changed_at: '2026-06-10T22:30:00+00:00', day: '2026-06-11', kind: 'setting', setting: 'tracking_mode', source: 'site_change_log' }]);
  const ch = calls.find((c) => c.table === 'site_changes');
  assert.equal(cond(ch, 'changed_at', 'gte'), '2026-05-31T22:00:00.000Z');
  assert.equal(cond(ch, 'changed_at', 'lt'), '2026-06-11T22:00:00.000Z');

  const alerts = await store.alerts(S, '2026-06-01', '2026-06-11', tz);
  assert.deepEqual(alerts, [
    { table: 'uptime_alerts', id: 'u1', kind: 'down', subject: null, opened_day: '2026-06-10', resolved_day: null },
    { table: 'pipeline_alerts', id: 'p1', kind: 'consents', subject: null, opened_day: '2026-06-10', resolved_day: '2026-06-12' },
    { table: 'conversion_alerts', id: 'c1', kind: 'form_zero_completions', subject: 'f1', opened_day: '2026-06-10', resolved_day: null }]);
  for (const t of ['uptime_alerts', 'pipeline_alerts', 'conversion_alerts']) {
    const op = calls.find((c) => c.table === t);
    assert.equal(cond(op, 'site_id'), S);
    assert.equal(cond(op, 'opened_at', 'lt'), '2026-06-11T22:00:00.000Z');
  }
});

test('excludedDays: non-partial quality rows of the target or all, earlier anomalies of the target, clipped', async () => {
  const { client } = mockDatabase((op) => {
    if (op.table === 'measurement_quality_periods') {
      return { data: [
        { series: 'all', subject: null, day_from: '2026-05-30', day_to: '2026-06-01', status: 'suspected_fault' },
        { series: 'form_completions', subject: { form_id: 'f1' }, day_from: '2026-06-04', day_to: '2026-06-04', status: 'confirmed_fault' },
        { series: 'form_completions', subject: { form_id: 'f2' }, day_from: '2026-06-05', day_to: '2026-06-05', status: 'confirmed_fault' },
        { series: 'form_completions', subject: { form_id: 'f1' }, day_from: '2026-06-06', day_to: '2026-06-06', status: 'partial' },
      ], error: null };
    }
    if (op.table === 'measurement_anomalies') {
      return { data: [{ subject: { form_id: 'f1' }, day_from: '2026-06-08', day_to: '2026-06-09' },
        { subject: { form_id: 'f2' }, day_from: '2026-06-07', day_to: '2026-06-07' }], error: null };
    }
    return { data: [], error: null };
  });
  const days = await new SupabaseStore(client).excludedDays(S, 'form_completions', { form_id: 'f1' }, '2026-06-01', '2026-06-10');
  assert.deepEqual([...days].sort(), ['2026-06-01', '2026-06-04', '2026-06-08', '2026-06-09']);
});

test('botDays sums the burst filter over reasons; quality rows go through the RPC', async () => {
  const { client, calls } = mockDatabase((op) => {
    if (op.table === 'aggregate_filtered_daily') {
      return { data: [{ day: '2026-06-01', hits: 5 }, { day: '2026-06-01', hits: 7 }, { day: '2026-06-02', hits: 1 }], error: null };
    }
    if (op.rpc === 'mi_replace_incident_quality' && op.args.p_incident_id === 'bad') return { data: null, error: { code: '22023', message: 'not an incident of this site' } };
    return { data: 1, error: null };
  });
  const store = new SupabaseStore(client);
  assert.deepEqual(await store.botDays(S, '2026-06-01', '2026-06-02'), [{ day: '2026-06-01', hits: 12 }, { day: '2026-06-02', hits: 1 }]);
  const rows = [{ series: 'all', subject: {}, day_from: '2026-06-01', day_to: '2026-06-01', status: 'partial', basis: 'coverage' }];
  await store.replaceIncidentQuality(S, 'i1', rows);
  assert.deepEqual(calls.at(-1).args, { p_site_id: S, p_incident_id: 'i1', p_rows: rows });
  await assert.rejects(store.replaceIncidentQuality(S, 'bad', rows), /not an incident of this site/);
});

test('anomaly rows: numeric columns become numbers; site state is read and upserted', async () => {
  const { client, calls } = mockDatabase((op) => {
    if (op.table === 'measurement_anomalies' && op.type === 'select') {
      return { data: [{ id: 'a1', series: 'sessions', subject: {}, kind: 'drop', method: 'daily', day_from: '2026-06-01',
        day_to: '2026-06-01', observed: '3', expected: { median: 40, low: 30, high: 50 }, score: '7.25', status: 'open', incident_id: null }], error: null };
    }
    if (op.table === 'measurement_intel_site_state' && op.type === 'select') return { data: { last_evaluated_day: '2026-06-09' }, error: null };
    return { data: null, error: null };
  });
  const store = new SupabaseStore(client);
  const [a] = await store.openAnomalies(S);
  assert.equal(a.observed, 3);
  assert.equal(a.score, 7.25);
  assert.equal(await store.siteState(S), '2026-06-09');
  await store.setSiteState(S, '2026-06-10');
  const up = calls.find((c) => c.table === 'measurement_intel_site_state' && c.type === 'upsert');
  assert.equal(up.payload.site_id, S);
  assert.equal(up.payload.last_evaluated_day, '2026-06-10');
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test tests/foundation/mi-supabase-store.test.mjs`
Expected: FAIL with `Cannot find module …/supabase-store.ts`

- [ ] **Step 3: Write `supabase-store.ts`**

`supabase/functions/_shared/measurement-intel/supabase-store.ts`:

```ts
// Store backed by PostgREST with the service role, for the measurement-intel Edge Function (spec §7.3). Same
// semantics as MemoryStore: an unknown series or goal (22023) is a SeriesError, quality rows are replaced per incident.
import type { Coverage, SeriesKey, SeriesPoint } from './series.ts';
import type { AlertRow, AlertTable, AnomalyRow, BotDay, ChangeRow, Subject } from './collect.ts';
import type { IncidentRow, QualityPeriodInput } from './incidents.ts';
import type { AnomalyPatch, IncidentPatch, NewAnomaly, Store } from './run.ts';
import { SeriesError } from './run.ts';
import { addDays, dayInZone, rangeBoundsInZone } from '../site-time.ts';

export interface DbError { code?: string; message: string }
// The part of the supabase-js client the store uses; query builders stay untyped.
export interface Db {
  // deno-lint-ignore no-explicit-any
  from(table: string): any;
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: DbError | null }>;
}
type Result<T> = { data: T | null; error: DbError | null };

const ANOMALY_COLS = 'id, series, subject, kind, method, day_from, day_to, observed, expected, score, status, incident_id';
const INCIDENT_COLS = 'id, day_from, day_to, status, headline_cause, hypotheses, evidence, rules_version, immediate';
const ALERT_KIND: Record<AlertTable, string> = { uptime_alerts: 'kind', pipeline_alerts: 'pipeline', conversion_alerts: 'kind' };

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const sameSubject = (a: Subject | null, b: Subject) =>
  (a?.form_id ?? '') === (b.form_id ?? '') && (a?.goal_id ?? '') === (b.goal_id ?? '');

function rows<T>(r: Result<T>, what: string): T {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data as T;
}

// deno-lint-ignore no-explicit-any
function toAnomaly(r: any): AnomalyRow {
  return { id: r.id, series: r.series, subject: r.subject ?? {}, kind: r.kind, method: r.method, day_from: r.day_from,
    day_to: r.day_to, observed: Number(r.observed), expected: r.expected, score: Number(r.score), status: r.status,
    incident_id: r.incident_id };
}

export class SupabaseStore implements Store {
  db: Db;
  constructor(db: Db) { this.db = db; }

  async siteState(siteId: string) {
    const r = await this.db.from('measurement_intel_site_state').select('last_evaluated_day').eq('site_id', siteId).maybeSingle();
    return rows<{ last_evaluated_day: string } | null>(r, 'site state')?.last_evaluated_day ?? null;
  }

  async setSiteState(siteId: string, day: string) {
    rows(await this.db.from('measurement_intel_site_state')
      .upsert({ site_id: siteId, last_evaluated_day: day, updated_at: new Date().toISOString() }), 'set site state');
  }

  async series(siteId: string, key: SeriesKey, from: string, to: string, subject: Subject | null): Promise<SeriesPoint[]> {
    const r = await this.db.rpc('get_measurement_series', { p_site_id: siteId, p_series: key, p_from: from, p_to: to, p_subject: subject });
    if (r.error) {
      if (r.error.code === '22023') throw new SeriesError('22023', r.error.message);
      throw new Error(`series ${key}: ${r.error.message}`);
    }
    return ((r.data ?? []) as { day: string; value: unknown; denominator: unknown; coverage: Coverage }[])
      .map((p) => ({ day: String(p.day), value: num(p.value), denominator: num(p.denominator), coverage: p.coverage }));
  }

  async topForms(siteId: string, from: string, to: string, limit: number) {
    const r = await this.db.rpc('mi_top_forms', { p_site_id: siteId, p_from: from, p_to: to, p_limit: limit });
    return (rows(r as Result<{ form_id: string }[]>, 'top forms') ?? []).map((f) => f.form_id);
  }

  async excludedDays(siteId: string, key: SeriesKey, subject: Subject, from: string, to: string) {
    const out = new Set<string>();
    const add = (a: string, b: string) => {
      for (let d = a < from ? from : a; d <= (b > to ? to : b); d = addDays(d, 1)) out.add(d);
    };
    const quality = rows<{ series: string; subject: Subject | null; day_from: string; day_to: string; status: string }[]>(
      await this.db.from('measurement_quality_periods').select('series, subject, day_from, day_to, status')
        .eq('site_id', siteId).neq('status', 'partial').lte('day_from', to).gte('day_to', from), 'quality periods') ?? [];
    for (const q of quality) {
      if (q.status === 'partial') continue;
      if (q.series === 'all' || (q.series === key && sameSubject(q.subject, subject))) add(q.day_from, q.day_to);
    }
    const earlier = rows<{ subject: Subject; day_from: string; day_to: string }[]>(
      await this.db.from('measurement_anomalies').select('subject, day_from, day_to')
        .eq('site_id', siteId).eq('series', key).lte('day_from', to).gte('day_to', from), 'earlier anomalies') ?? [];
    for (const a of earlier) if (sameSubject(a.subject, subject)) add(a.day_from, a.day_to);
    return out;
  }

  async openAnomalies(siteId: string) {
    const r = await this.db.from('measurement_anomalies').select(ANOMALY_COLS).eq('site_id', siteId).eq('status', 'open');
    return (rows<unknown[]>(r, 'open anomalies') ?? []).map(toAnomaly);
  }

  async insertAnomaly(siteId: string, row: NewAnomaly) {
    const r = await this.db.from('measurement_anomalies').insert({ site_id: siteId, ...row }).select(ANOMALY_COLS).single();
    return toAnomaly(rows(r, 'insert anomaly'));
  }

  async updateAnomaly(id: string, patch: AnomalyPatch) {
    rows(await this.db.from('measurement_anomalies').update(patch).eq('id', id), 'update anomaly');
  }

  async openIncidents(siteId: string) {
    const r = await this.db.from('measurement_incidents').select(INCIDENT_COLS).eq('site_id', siteId).eq('status', 'open');
    return rows<IncidentRow[]>(r, 'open incidents') ?? [];
  }

  async insertIncident(siteId: string, row: Omit<IncidentRow, 'id'>) {
    const r = await this.db.from('measurement_incidents').insert({ site_id: siteId, ...row }).select(INCIDENT_COLS).single();
    return rows<IncidentRow>(r, 'insert incident');
  }

  async updateIncident(id: string, patch: IncidentPatch) {
    rows(await this.db.from('measurement_incidents').update(patch).eq('id', id), 'update incident');
  }

  async incidentAnomalies(incidentId: string) {
    const r = await this.db.from('measurement_anomalies').select(ANOMALY_COLS).eq('incident_id', incidentId);
    return (rows<unknown[]>(r, 'incident anomalies') ?? []).map(toAnomaly);
  }

  async replaceIncidentQuality(siteId: string, incidentId: string, list: QualityPeriodInput[]) {
    rows(await this.db.rpc('mi_replace_incident_quality', { p_site_id: siteId, p_incident_id: incidentId, p_rows: list }), 'quality rows');
  }

  async changes(siteId: string, from: string, to: string, timezone: string): Promise<ChangeRow[]> {
    const { start, end } = rangeBoundsInZone(from, to, timezone);
    const r = await this.db.from('site_changes').select('changed_at, kind, setting, source')
      .eq('site_id', siteId).gte('changed_at', start).lt('changed_at', end);
    return (rows<Omit<ChangeRow, 'day'>[]>(r, 'site changes') ?? [])
      .map((c) => ({ changed_at: c.changed_at, day: dayInZone(c.changed_at, timezone), kind: c.kind, setting: c.setting, source: c.source }));
  }

  async alerts(siteId: string, from: string, to: string, timezone: string): Promise<AlertRow[]> {
    const { start, end } = rangeBoundsInZone(from, to, timezone);
    const out: AlertRow[] = [];
    for (const table of Object.keys(ALERT_KIND) as AlertTable[]) {
      const cols = `id, ${ALERT_KIND[table]}, ${table === 'conversion_alerts' ? 'subject, ' : ''}opened_at, resolved_at`;
      const r = await this.db.from(table).select(cols).eq('site_id', siteId).lt('opened_at', end)
        .or(`resolved_at.is.null,resolved_at.gte.${start}`);
      // deno-lint-ignore no-explicit-any
      for (const a of rows<any[]>(r, table) ?? []) {
        out.push({ table, id: a.id, kind: a[ALERT_KIND[table]], subject: table === 'conversion_alerts' ? a.subject : null,
          opened_day: dayInZone(a.opened_at, timezone), resolved_day: a.resolved_at ? dayInZone(a.resolved_at, timezone) : null });
      }
    }
    return out;
  }

  async botDays(siteId: string, from: string, to: string): Promise<BotDay[]> {
    const r = await this.db.from('aggregate_filtered_daily').select('day, hits').eq('site_id', siteId).gte('day', from).lte('day', to);
    const sum = new Map<string, number>();
    for (const b of rows<{ day: string; hits: number }[]>(r, 'bot days') ?? []) sum.set(b.day, (sum.get(b.day) ?? 0) + Number(b.hits));
    return [...sum].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, hits]) => ({ day, hits }));
  }
}
```

- [ ] **Step 4: Run it to verify it passes**

Run: `node --test tests/foundation/mi-supabase-store.test.mjs`
Expected: PASS (5 tests)

- [ ] **Step 5: Write the failing Edge Function test**

`tests/foundation/measurement-intel-edge.test.mjs`:

```js
// measurement-intel Edge Function (spec §7.3, §11): POST only, cron secret, one failing site never stops the others,
// an unknown goal skips that series. Shadow mode: no outbound requests (loadEdge fails on any fetch).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadEdge, mockDatabase } from './edge-harness.mjs';

const SECRET = 's'.repeat(64);
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const post = (secret = SECRET) => new Request('https://x.supabase.co/functions/v1/measurement-intel',
  { method: 'POST', headers: { 'x-cron-secret': secret } });

function db({ sites, failState = [], goneGoals = [] }) {
  return mockDatabase((op) => {
    if (op.rpc === 'measurement_intel_cron_secret_matches') return { data: op.args.p_secret === SECRET, error: null };
    if (op.rpc === 'get_measurement_series') {
      if (goneGoals.includes(op.args.p_subject?.goal_id)) return { data: null, error: { code: '22023', message: 'unknown goal' } };
      return { data: [], error: null };
    }
    if (op.rpc === 'mi_top_forms') return { data: [], error: null };
    if (op.table === 'sites') return { data: sites, error: null };
    if (op.table === 'measurement_intel_site_state' && op.type === 'select') {
      const id = op.conditions.find((c) => c.column === 'site_id')?.value;
      return failState.includes(id) ? { data: null, error: { message: 'boom' } } : { data: null, error: null };
    }
    return { data: [], error: null };
  });
}

test('405 for anything but POST; 401 without the cron secret', async () => {
  const { client, calls } = db({ sites: [] });
  const handler = loadEdge('measurement-intel', client);
  assert.equal((await handler(new Request('https://x.supabase.co/functions/v1/measurement-intel'))).status, 405);
  assert.equal((await handler(post('wrong'))).status, 401);
  assert.ok(!calls.some((c) => c.table === 'sites'), 'no site is read without the secret');
});

test('one failing site does not stop the others', async () => {
  const sites = [{ id: A, timezone: 'Europe/Stockholm', conversion_goals: [] }, { id: B, timezone: null, conversion_goals: null }];
  const { client, calls } = db({ sites, failState: [A] });
  const res = await loadEdge('measurement-intel', client)(post());
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.sites, 1);
  assert.equal(body.failed, 1);
  assert.equal(body.days, 1, 'first run evaluates yesterday');
  const sitesOp = calls.find((c) => c.table === 'sites');
  assert.deepEqual(sitesOp.filters, [['is_active', true]]);
  const up = calls.filter((c) => c.table === 'measurement_intel_site_state' && c.type === 'upsert');
  assert.deepEqual(up.map((c) => c.payload.site_id), [B]);
});

test('an unknown goal skips that series; the run still completes', async () => {
  const sites = [{ id: A, timezone: 'UTC', conversion_goals: [{ id: 'g-gone', name: 'Old' }, { name: 'no id' }] }];
  const { client } = db({ sites, goneGoals: ['g-gone'] });
  const body = await (await loadEdge('measurement-intel', client)(post())).json();
  assert.equal(body.failed, 0);
  assert.equal(body.skipped, 1);
});

test('the function is cron-only and needs no JWT', () => {
  const toml = readFileSync(new URL('../../supabase/config.toml', import.meta.url), 'utf8');
  assert.match(toml, /\[functions\.measurement-intel\]\s*\nverify_jwt = false/);
});
```

- [ ] **Step 6: Run it to verify it fails**

Run: `node --test tests/foundation/measurement-intel-edge.test.mjs`
Expected: FAIL with `ENOENT … supabase/functions/measurement-intel/index.ts` (three tests) and the config assertion.

- [ ] **Step 7: Write the Edge Function and its config entry**

`supabase/functions/measurement-intel/index.ts`:

```ts
import { createClient } from '../_shared/supabase.ts';
import { runSite, type RunCounts, type SiteInfo } from '../_shared/measurement-intel/run.ts';
import { SupabaseStore } from '../_shared/measurement-intel/supabase-store.ts';
import { todayInZone } from '../_shared/site-time.ts';

// Hourly from pg_cron at :47 (x-cron-secret, checked against a Vault secret; verify_jwt is off in config.toml).
// Spec 2026-12-16-measurement-intelligence-design.md §7.3, §11. Each site is evaluated once per site day after its
// midnight (measurement_intel_site_state); later runs that day find nothing due. Shadow mode: anomalies, incidents,
// diagnosis and quality periods are written; nothing is sent, nobody is notified, no AI is called.

function goalIds(goals: unknown): string[] {
  if (!Array.isArray(goals)) return [];
  return goals.map((g) => (g && typeof g === 'object' ? (g as { id?: unknown }).id : null))
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  const { data: ok } = await supabase.rpc('measurement_intel_cron_secret_matches', { p_secret: req.headers.get('x-cron-secret') });
  if (ok !== true) return new Response('Unauthorized', { status: 401 });

  const { data: sites, error } = await supabase.from('sites').select('id, timezone, conversion_goals').eq('is_active', true);
  if (error) {
    console.error('measurement-intel sites', error);
    return Response.json({ error: 'sites failed' }, { status: 500 });
  }

  const store = new SupabaseStore(supabase);
  const total: RunCounts & { sites: number; failed: number } = { sites: 0, failed: 0, days: 0, series: 0, opened: 0,
    extended: 0, resolved: 0, incidentsOpened: 0, incidentsResolved: 0, skipped: 0 };
  for (const s of sites ?? []) {
    const site: SiteInfo = { id: s.id, timezone: s.timezone || 'UTC', goal_ids: goalIds(s.conversion_goals) };
    try {
      const c = await runSite(store, site, todayInZone(site.timezone));
      for (const k of Object.keys(c) as (keyof RunCounts)[]) total[k] += c[k];
      total.sites++;
    } catch (e) {
      // The site keeps its last_evaluated_day, so the next hourly run retries the same days.
      total.failed++;
      console.error('measurement-intel site failed', s.id, e instanceof Error ? e.message : e);
    }
  }
  return Response.json(total);
});
```

In `supabase/config.toml`, directly after the `[functions.pipeline-freshness]` block, add:

```toml
[functions.measurement-intel]
verify_jwt = false
```

- [ ] **Step 8: Run the tests to verify they pass**

Run: `node --test tests/foundation/mi-supabase-store.test.mjs tests/foundation/measurement-intel-edge.test.mjs tests/foundation/edge-function-tables.test.mjs tests/foundation/site-day-static.test.mjs tests/foundation/supabase-js-pin.test.mjs`
Expected: PASS (9 new tests; the three guard suites stay green — every table the store names is created by a migration, no UTC day cuts, supabase-js imported from `_shared/supabase.ts`).

- [ ] **Step 9: Commit**

```bash
git add supabase/functions/_shared/measurement-intel/supabase-store.ts supabase/functions/measurement-intel/index.ts supabase/config.toml tests/foundation/mi-supabase-store.test.mjs tests/foundation/measurement-intel-edge.test.mjs
git commit -m "feat(mi): SupabaseStore and the hourly measurement-intel function (shadow)"
```

Deploy after merge (not part of this task): `supabase db push --remote --yes`, then `supabase functions deploy measurement-intel`. Check the first run with `select * from cron.job_run_details where jobid = (select jobid from cron.job where jobname = 'measurement-intel') order by start_time desc limit 5` and `select count(*) from measurement_anomalies`.

---

### Task 8: Backtest and export scripts

**Files:**
- Create: `tests/measurement-intel/fixtures/synthetic.mjs`
- Create: `scripts/measurement-intel/backtest.mjs`
- Create: `scripts/measurement-intel/export-series.mjs`
- Test: `tests/foundation/measurement-intel-backtest.test.mjs`

**Interfaces:**
- Consumes: `MemoryStore` and its public `alertsList`, `anomalies`, `incidents`, `lastDay` (Task 5); `runSite`, `SiteInfo` (Task 5); `targetKey` (Task 4); `THRESHOLDS` (Task 1); `SERIES`, `SERIES_KEYS`, `SeriesPoint` (PR 1 `series.ts`); `addDays`, `dayInZone`, `rangeBoundsInZone` (`_shared/site-time.ts`); SQL `get_measurement_series`, `mi_top_forms`, `site_changes`, the three alert tables, `aggregate_filtered_daily`.
- Produces:
  - Dataset (JSON, the export's output and the backtest's input): `{ version: 1, from, to, site: { timezone, goal_ids }, forms: string[], series: Record<targetKey, SeriesPoint[]>, changes: ChangeRow[], alerts: AlertRow[], botDays: BotDay[] }`. It holds aggregate daily counts and configuration only.
  - `syntheticSite({ days = 200, start = '2026-01-05', seed = 7 } = {})` → dataset (fixture).
  - `backtest.mjs`: `INJECTIONS` (`form_zero`, `source_zero`, `consent_halved`, `goal_double`, `bot_burst`); `injectFault(data, { kind, day, days?, share? })` → `{ data, label: { name, from, to } | null, skipped?: string }`; `injectAll(data, { startIndex = 60, spacing = 21 } = {})` → `{ data, labels, skipped }`; `replay(data, { from?, to? } = {})` → `{ from, to, evaluated, anomalies, incidents: ReplayIncident[] }`; `summarize(result, labels)` → `Summary`; CLI.
  - `ReplayIncident = { id, opened, resolved, immediateOn, day_from, day_to, headline }` (`opened`/`resolved`/`immediateOn` are evaluation days).
  - `export-series.mjs`: `checkArgs({ site, from, to, out }, repoRoot)` → error message or `null`; CLI `node scripts/measurement-intel/export-series.mjs <site-uuid> <from> <to> [outDir]` (outDir defaults to `MI_DATA_DIR`), exit 2 on bad arguments.

How the replay maps to production: each day of history is evaluated exactly once, in order, by the same `runSite` against a `MemoryStore` that only returns rows up to that day. An alert resolved after the evaluated day is seen as still open on that day (no look-ahead). Emails are projected from incident events, as §12 will send them: one immediate email when an incident becomes `immediate`; a digest day for every evaluation day on which a non-immediate incident opened or any incident resolved.

Injections (spec §14.1). Each mutates only `measured` points, so a `not_measured` day stays not measured:
- `form_zero`: the first form's completions are 0 for 7 days (`form_completion_rate` numerator 0, its starts unchanged).
- `source_zero`: one traffic source stops. Breakdown series are PR 3, so it shows as a drop of that source's share (`share`, default 0.5) in `sessions` and `page_views`.
- `consent_halved`: `consent_choices` and both parts of `analytics_accept_rate` halved for 7 days (the rate stays).
- `goal_double`: every `goal_conversions` target doubled for 7 days.
- `bot_burst`: one day with 3× the page views (or aggregate visits on an aggregate-only site) and the same extra count in `botDays`.

- [ ] **Step 1: Write the synthetic fixture**

`tests/measurement-intel/fixtures/synthetic.mjs`:

```js
// Synthetic Measurement Intelligence dataset for CI (spec §14.1): deterministic, no real site. A weekday pattern,
// Poisson-like noise, one form, one goal, server hits, a few filtered bot hits; aggregate visits not measured.
import { addDays } from '../../../supabase/functions/_shared/site-time.ts';

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function syntheticSite({ days = 200, start = '2026-01-05', seed = 7 } = {}) {
  const r = rng(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  const noisy = (mean) => Math.max(0, Math.round(mean + Math.sqrt(mean) * gauss()));
  const series = {};
  const put = (key, point) => (series[key] ??= []).push(point);
  const measured = (day, value, denominator = null) => ({ day, value, denominator, coverage: 'measured' });
  const botDays = [];
  for (let i = 0; i < days; i++) {
    const day = addDays(start, i);
    const weekend = i % 7 >= 5;   // start is a Monday
    const sessions = noisy(weekend ? 250 : 400);
    const choices = noisy(weekend ? 190 : 300);
    const accepts = Math.round(choices * 0.6);
    const starts = noisy(weekend ? 25 : 40);
    const completions = Math.min(starts, noisy(weekend ? 8 : 12));
    const conversions = noisy(weekend ? 10 : 15);
    put('sessions||', measured(day, sessions));
    put('page_views||', measured(day, noisy(sessions * 2.5)));
    put('aggregate_visits||', { day, value: null, denominator: null, coverage: 'not_measured' });
    put('consent_choices||', measured(day, choices));
    put('analytics_accept_rate||', measured(day, accepts, choices));
    put('form_starts|f1|', measured(day, starts));
    put('form_completions|f1|', measured(day, completions));
    put('form_completion_rate|f1|', measured(day, completions, starts));
    put('goal_conversions||', measured(day, conversions));
    put('goal_conversions||g1', measured(day, conversions));
    put('server_hits||', measured(day, noisy(80)));
    botDays.push({ day, hits: noisy(5) });
  }
  return {
    version: 1, from: start, to: addDays(start, days - 1),
    site: { timezone: 'UTC', goal_ids: ['g1'] },
    forms: ['f1'], series, changes: [], alerts: [], botDays,
  };
}
```

- [ ] **Step 2: Write the failing smoke test**

`tests/foundation/measurement-intel-backtest.test.mjs`:

```js
// Backtest smoke test on the synthetic fixture (spec §14.1): a clean history opens nothing, every injected fault is
// detected, the replay evaluates every day once, and the export refuses a directory inside the repo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { syntheticSite } from '../measurement-intel/fixtures/synthetic.mjs';
import { INJECTIONS, injectAll, injectFault, replay, summarize } from '../../scripts/measurement-intel/backtest.mjs';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const EXPORT = path.join(REPO, 'scripts/measurement-intel/export-series.mjs');
const SITE = '11111111-1111-4111-8111-111111111111';
const STABLE = '2026-02-16';   // fixture start + 6 weeks: the same-weekday baseline applies from here

test('the fixture is deterministic', () => {
  assert.deepEqual(syntheticSite(), syntheticSite());
  assert.equal(syntheticSite().series['sessions||'].length, 200);
});

test('a clean synthetic history opens no incident once the same-weekday baseline exists', async () => {
  const data = syntheticSite();
  const result = await replay(data, { from: STABLE });
  assert.equal(result.to, data.to);
  assert.equal(result.evaluated, 158, 'every day from STABLE to the last day, once');
  assert.equal(result.incidents.length, 0);
  assert.equal(result.anomalies, 0);
});

test('known limitation: the 28-day fallback flags weekend days before six same-weekday weeks exist', async () => {
  // Pinned so a baseline change is a visible decision; the PR 4 gate reads it from real data (spec §7.3).
  const result = await replay(syntheticSite());
  assert.equal(result.from, '2026-02-02', 'the default starts after fallbackDays of history');
  assert.equal(result.evaluated, 172);
  assert.ok(result.incidents.length > 0);
  for (const i of result.incidents) {
    assert.ok(i.day_to < STABLE, `${i.day_from} is inside the fallback period`);
    assert.ok([0, 6].includes(new Date(`${i.day_from}T00:00:00Z`).getUTCDay()), `${i.day_from} is a weekend day`);
  }
});

test('every injected fault is detected; labels and the gate are summarised', async () => {
  const { data, labels, skipped } = injectAll(syntheticSite());
  assert.deepEqual(skipped, []);
  assert.deepEqual(labels.map((l) => l.name), INJECTIONS.map((k) => `inject:${k}`));
  const summary = summarize(await replay(data, { from: STABLE }), labels);
  for (const l of summary.labels) assert.equal(l.detected, true, `${l.name} detected`);
  assert.equal(summary.gate.allLabelsDetected, true);
  assert.deepEqual(summary.falseAlarms, []);
  assert.equal(typeof summary.gate.immediatePer30Days, 'number');
  assert.equal(typeof summary.gate.digestDaysPerWeek, 'number');
  assert.ok(summary.emailsPerDay >= 0);
});

test('injections touch measured points only and skip what the site does not have', () => {
  const data = syntheticSite();
  data.series['sessions||'][100] = { day: data.series['sessions||'][100].day, value: null, denominator: null, coverage: 'not_measured' };
  const day = data.series['sessions||'][100].day;
  const { data: out, label } = injectFault(data, { kind: 'source_zero', day, days: 2 });
  assert.equal(out.series['sessions||'][100].coverage, 'not_measured');
  assert.equal(out.series['sessions||'][100].value, null);
  assert.equal(out.series['sessions||'][101].value, Math.round(data.series['sessions||'][101].value * 0.5));
  assert.deepEqual(label, { name: 'inject:source_zero', from: day, to: data.series['sessions||'][101].day });
  assert.notEqual(out, data, 'the input is not mutated');
  const noForms = { ...syntheticSite(), forms: [] };
  assert.equal(injectFault(noForms, { kind: 'form_zero', day }).skipped, 'no form');
});

test('an alert resolved later is still open on the evaluated day (no look-ahead)', async () => {
  const data = syntheticSite({ days: 60 });
  data.alerts = [{ table: 'uptime_alerts', id: 'u1', kind: 'down', subject: null, opened_day: '2026-02-20', resolved_day: '2026-02-25' }];
  const seen = [];
  await replay(data, { from: '2026-02-21', to: '2026-02-22', onDay: (day, store) => seen.push([day, store.alertsList[0]?.resolved_day ?? null]) });
  assert.deepEqual(seen, [['2026-02-21', null], ['2026-02-22', null]]);
});

test('export-series refuses an output directory inside the repo and a bad site id', () => {
  const run = (...args) => spawnSync(process.execPath, [EXPORT, ...args], { encoding: 'utf8', env: { ...process.env, MI_DATA_DIR: '' } });
  let r = run(SITE, '2026-01-01', '2026-06-30', path.join(REPO, 'tmp-mi'));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /outside the repo/);
  r = run('not-a-uuid', '2026-01-01', '2026-06-30', os.tmpdir());
  assert.equal(r.status, 2);
  assert.match(r.stderr, /site id/);
  r = run(SITE, '2026-06-30', '2026-01-01', os.tmpdir());
  assert.equal(r.status, 2);
  assert.match(r.stderr, /from.*to/);
  r = run(SITE, '2026-01-01', '2026-06-30');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /MI_DATA_DIR/);
});
```

- [ ] **Step 3: Run it to verify it fails**

Run: `node --test tests/foundation/measurement-intel-backtest.test.mjs`
Expected: FAIL with `Cannot find module …/scripts/measurement-intel/backtest.mjs`

- [ ] **Step 4: Write `backtest.mjs`**

`scripts/measurement-intel/backtest.mjs`:

```js
#!/usr/bin/env node
// Measurement Intelligence backtest (spec §14.1). Replays a dataset (export-series.mjs output, or the synthetic
// fixture) day by day through the same runSite() the cron uses, with optional injected faults, and reports anomalies,
// incidents, projected emails, recall on labels and candidate false alarms.
//
// Usage: node scripts/measurement-intel/backtest.mjs <dataset.json ...> [--inject] [--labels <file>]
//        node scripts/measurement-intel/backtest.mjs --synthetic [--inject]
// Labels (default MI_LABELS): JSON [{ "name", "from", "to", "site"? }] — outside the repo, real labels name sites.
// "site" matches the dataset file name without .json; a label without it applies to every dataset.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { MemoryStore } from '../../supabase/functions/_shared/measurement-intel/memory-store.ts';
import { runSite } from '../../supabase/functions/_shared/measurement-intel/run.ts';
import { THRESHOLDS } from '../../supabase/functions/_shared/measurement-intel/thresholds.ts';
import { addDays } from '../../supabase/functions/_shared/site-time.ts';

export const INJECTIONS = ['form_zero', 'source_zero', 'consent_halved', 'goal_double', 'bot_burst'];

const daysFrom = (day, n) => Array.from({ length: n }, (_, i) => addDays(day, i));
const dayCount = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;

function allDays(data) {
  const set = new Set();
  for (const points of Object.values(data.series)) for (const p of points) set.add(p.day);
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

export function injectFault(input, { kind, day, days, share = 0.5 }) {
  const data = structuredClone(input);
  const length = days ?? (kind === 'bot_burst' ? 1 : 7);
  const span = daysFrom(day, length);
  const inside = new Set(span);
  let changed = 0;
  if (kind === 'form_zero') {
    const form = data.forms[0];
    if (!form) return { data, label: null, skipped: 'no form' };
    changed += mutate(data, `form_completions|${form}|`, inside, (p) => { p.value = 0; });
    mutate(data, `form_completion_rate|${form}|`, inside, (p) => { p.value = 0; });
  } else if (kind === 'source_zero') {
    // Breakdown series come in PR 3: a source that stops shows as a drop of its share in the site totals.
    for (const key of ['sessions||', 'page_views||']) changed += mutate(data, key, inside, (p) => { p.value = Math.round(p.value * (1 - share)); });
  } else if (kind === 'consent_halved') {
    changed += mutate(data, 'consent_choices||', inside, (p) => { p.value = Math.round(p.value / 2); });
    mutate(data, 'analytics_accept_rate||', inside, (p) => {
      p.value = Math.round(p.value / 2);
      p.denominator = Math.round(p.denominator / 2);
    });
  } else if (kind === 'goal_double') {
    for (const key of Object.keys(data.series).filter((k) => k.startsWith('goal_conversions|'))) {
      changed += mutate(data, key, inside, (p) => { p.value *= 2; });
    }
  } else if (kind === 'bot_burst') {
    for (const key of ['page_views||', 'aggregate_visits||']) {
      let extra = 0;
      if (mutate(data, key, inside, (p) => { extra = p.value * 2; p.value += extra; }) === 0) continue;
      changed++;
      const bot = data.botDays.find((b) => b.day === day);
      if (bot) bot.hits += extra; else data.botDays.push({ day, hits: extra });
      break;
    }
  } else {
    throw new Error(`unknown injection ${kind}`);
  }
  if (changed === 0) return { data: input, label: null, skipped: 'no measured data' };
  return { data, label: { name: `inject:${kind}`, from: span[0], to: span[span.length - 1] } };
}

/** All injections, each on its own stretch of history so their incidents never merge. */
export function injectAll(input, { startIndex = 60, spacing = 21 } = {}) {
  const days = allDays(input);
  let data = input;
  const labels = [];
  const skipped = [];
  INJECTIONS.forEach((kind, i) => {
    const day = days[startIndex + i * spacing];
    if (!day) { skipped.push(`${kind}: history too short`); return; }
    const r = injectFault(data, { kind, day });
    if (r.label) { data = r.data; labels.push(r.label); } else skipped.push(`${kind}: ${r.skipped}`);
  });
  return { data, labels, skipped };
}

export async function replay(data, { from, to, onDay } = {}) {
  const days = allDays(data);
  const first = from ?? addDays(days[0], THRESHOLDS.fallbackDays);
  const last = to ?? days[days.length - 1];
  const store = new MemoryStore(structuredClone(data));
  const site = { id: 'backtest', timezone: data.site.timezone, goal_ids: data.site.goal_ids };
  const seen = new Map();
  let evaluated = 0;
  for (let day = first; day <= last; day = addDays(day, 1)) {
    // What the cron would see on that day: an alert resolved later is still open.
    store.alertsList = data.alerts.filter((a) => a.opened_day <= day)
      .map((a) => ({ ...a, resolved_day: a.resolved_day && a.resolved_day <= day ? a.resolved_day : null }));
    onDay?.(day, store);
    evaluated += (await runSite(store, site, addDays(day, 1))).days;
    for (const i of store.incidents) {
      let e = seen.get(i.id);
      if (!e) { e = { id: i.id, opened: day, resolved: null, immediateOn: null }; seen.set(i.id, e); }
      if (i.immediate && !e.immediateOn) e.immediateOn = day;
      if (i.status === 'resolved' && !e.resolved) e.resolved = day;
      Object.assign(e, { day_from: i.day_from, day_to: i.day_to, headline: i.headline_cause });
    }
  }
  return { from: first, to: last, evaluated, anomalies: store.anomalies.length, incidents: [...seen.values()] };
}

export function summarize(result, labels = []) {
  const days = dayCount(result.from, result.to);
  const overlaps = (i, l) => i.day_from <= l.to && i.day_to >= l.from;
  const immediate = result.incidents.filter((i) => i.immediateOn).length;
  const digestDays = new Set();
  for (const i of result.incidents) {
    if (i.immediateOn !== i.opened) digestDays.add(i.opened);
    if (i.resolved) digestDays.add(i.resolved);
  }
  const labelRows = labels.map((l) => {
    const hits = result.incidents.filter((i) => overlaps(i, l));
    return { ...l, detected: hits.length > 0, headlines: hits.map((i) => i.headline), realChange: hits.some((i) => i.headline === 'real_change') };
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
      noLabelRealChange: labelRows.every((l) => !l.realChange),
      immediatePer30Days: (immediate * 30) / days,
      digestDaysPerWeek: (digestDays.size * 7) / days,
    },
  };
}

async function main(argv) {
  const files = argv.filter((a) => !a.startsWith('--'));
  const labelsAt = argv.indexOf('--labels');
  const labelFile = labelsAt >= 0 ? argv[labelsAt + 1] : process.env.MI_LABELS;
  const allLabels = labelFile ? JSON.parse(readFileSync(labelFile, 'utf8')) : [];
  const sets = [];
  if (argv.includes('--synthetic')) {
    const { syntheticSite } = await import('../../tests/measurement-intel/fixtures/synthetic.mjs');
    sets.push(['synthetic', syntheticSite()]);
  }
  for (const f of files.filter((f) => f !== labelFile)) sets.push([path.basename(f, '.json'), JSON.parse(readFileSync(f, 'utf8'))]);
  if (!sets.length) {
    console.error('usage: backtest.mjs <dataset.json ...> | --synthetic  [--inject] [--labels <file>]');
    process.exit(2);
  }
  const out = { sites: {}, total: { incidents: 0, immediateEmails: 0, emailsPerDay: 0, resendFreePerDay: 100 } };
  for (const [name, raw] of sets) {
    let data = raw;
    const labels = allLabels.filter((l) => !l.site || l.site === name);
    let skipped = [];
    if (argv.includes('--inject')) {
      const inj = injectAll(raw);
      data = inj.data;
      labels.push(...inj.labels);
      skipped = inj.skipped;
    }
    const s = summarize(await replay(data), labels);
    out.sites[name] = { ...s, injectionsSkipped: skipped };
    out.total.incidents += s.incidents;
    out.total.immediateEmails += s.immediateEmails;
    out.total.emailsPerDay += s.emailsPerDay;
  }
  console.log(JSON.stringify(out, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
```

- [ ] **Step 5: Write `export-series.mjs`**

`scripts/measurement-intel/export-series.mjs`:

```js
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
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `node --test tests/foundation/measurement-intel-backtest.test.mjs`
Expected: PASS (7 tests)

- [ ] **Step 7: Run the backtest by hand**

Run: `node scripts/measurement-intel/backtest.mjs --synthetic --inject`
Expected: JSON with `sites.synthetic.gate.allLabelsDetected: true`, five `inject:*` labels each `detected: true` (headlines `measurement_fault` for form_zero and consent_halved, `bot_traffic` for bot_burst, `unknown` for source_zero and goal_double until PR 3 adds breakdown and health evidence), `injectionsSkipped: []`, and two `falseAlarms` on weekend days in February (the fallback limitation below).

Known limitation, found by this backtest: until a series has six same-weekday weeks, the baseline is the last 28 days (spec §7.3), which mixes weekdays and weekends. On a site with a strong weekly pattern, a weekend day in weeks 5–6 can open a `real_change` incident. The test pins it rather than changing the baseline in this PR: incidents stay in shadow until PR 4, and the PR 4 gate (`falseAlarms`, `digestDaysPerWeek` on real exports) decides whether the fallback needs a weekday/weekend split.

With real data (after merge, outside CI): `MI_DATA_DIR=<dir outside the repo> node scripts/measurement-intel/export-series.mjs <site-uuid> <from> <to>`, then `node scripts/measurement-intel/backtest.mjs "$MI_DATA_DIR"/*.json --inject` (with `MI_LABELS` set to the labels file). Never commit the dataset or the labels.

- [ ] **Step 8: Commit**

```bash
git add tests/measurement-intel/fixtures/synthetic.mjs scripts/measurement-intel/backtest.mjs scripts/measurement-intel/export-series.mjs tests/foundation/measurement-intel-backtest.test.mjs
git commit -m "feat(mi): backtest with fault injection, read-only series export, synthetic fixture"
```

---

### Task 9: Conventions, guard tests and the full suite

**Files:**
- Modify: `CLAUDE.md` (section "Measurement Intelligence (added 2026-12-16)", from PR 1)
- Modify: `docs/superpowers/plans/2026-12-16-measurement-intelligence-index.md` (row 2)

**Interfaces:**
- Consumes: every file from Tasks 1–8.
- Produces: nothing new in code.

- [ ] **Step 1: Add the PR 2 conventions to CLAUDE.md**

In the "Measurement Intelligence (added 2026-12-16)" section, replace the retention bullet:

```
- Retention: `measurement_intel_retention()` (cron `25 4 * * *`): change log site cutoff but ≥ 400 days; quality
  periods and external conversions at the site cutoff.
```

with:

```
- **Detector (PR 2):** `measurement-intel` Edge Function, cron hourly at :47 (`x-cron-secret` from Vault,
  `measurement_intel_cron_secret_matches`). Per active site it evaluates closed site days after
  `measurement_intel_site_state.last_evaluated_day` (yesterday on the first run, at most 3 days of catch-up, never
  today) through `runSite()` (`_shared/measurement-intel/run.ts`) over a `Store` (`supabase-store.ts`; tests and the
  backtest use `memory-store.ts`). Every number is in `thresholds.ts` (`DETECTOR_VERSION`); `not_measured`/`unknown`
  days are skipped and never count toward resolution.
- **Diagnosis:** `diagnosis.ts` is deterministic (`DIAGNOSIS_RULES_VERSION`); the §8 guards each have a test. Evidence
  comes from `collect.ts` (sibling series, `site_changes`, the three alert tables, `aggregate_filtered_daily`).
  `confirmed_fault` needs confirmed observed evidence. An incident writes its own `measurement_quality_periods` rows
  (`mi_replace_incident_quality`, FK cascade).
- **Shadow until PR 4:** `visible_to_owner` is false; owners see no anomaly, incident or incident quality row, admins
  see all. No email, AI call or notify column. Bump `DETECTOR_VERSION`/`DIAGNOSIS_RULES_VERSION` on any rule change.
- **Backtest:** `node scripts/measurement-intel/backtest.mjs --synthetic --inject` (CI fixture in
  `tests/measurement-intel/fixtures/`). Real data: `export-series.mjs <site> <from> <to>` writes to `MI_DATA_DIR`,
  which must be outside the repo; real exports and labels are never committed. Known limitation: the 28-day fallback
  (before six same-weekday weeks) can flag weekend days on sites with a strong weekly pattern.
- Retention: `measurement_intel_retention()` (cron `25 4 * * *`): change log site cutoff but ≥ 400 days; quality
  periods and external conversions at the site cutoff; anomalies and incidents 400 days after `day_to`.
```

- [ ] **Step 2: Run the guard tests**

Run: `node --test tests/foundation/reported-channel-boundaries.test.mjs tests/foundation/site-day-static.test.mjs tests/foundation/edge-function-tables.test.mjs tests/foundation/migration-dates.test.mjs`
Expected: PASS. A failure here names the new file that breaks the rule; fix the file, not the test.

- [ ] **Step 3: Run the full foundation suite**

Run: `node --test tests/foundation/*.test.mjs`
Expected: PASS, no failures. Then `npm run build` (it starts with the ontology `--check` and the tracker pin; neither changes in this PR).

- [ ] **Step 4: Update the index row**

In `docs/superpowers/plans/2026-12-16-measurement-intelligence-index.md`, set row 2's status to `merged #<PR>, db pushed + deployed <date>, shadow` once it is merged and deployed.

- [ ] **Step 5: Commit**

```bash
git add CLAUDE.md docs/superpowers/plans/2026-12-16-measurement-intelligence-index.md
git commit -m "docs: Measurement Intelligence detector conventions (shadow, backtest)"
```

After merge: `supabase db push --remote --yes`, `supabase functions deploy measurement-intel`, then check the first cron run (Task 7, deploy notes). Nothing reaches the dashboard, so no dist FTP is needed.
