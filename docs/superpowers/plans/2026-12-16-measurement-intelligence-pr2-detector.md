# Measurement Intelligence PR 2 — Detector, diagnosis and incidents (shadow) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Revision 2 (2026-12-17).** Rewritten against spec rev 2. Rev 1 of this plan (site state table, overlap-only
> grouping, "steady sibling + zeros" confirm, plain 400-day retention) is superseded; see the index for what changed.

**Goal:** Every hour, CortIQ claims each active site's settled, not yet evaluated site days. For each day it opens,
extends and resolves anomalies per series (Bonferroni over the day's family of tests), groups related anomalies into
incidents, appends a versioned deterministic diagnosis, and writes quality periods. Everything is applied atomically
per site day and stays in shadow mode: only admins can see it, and nothing is sent.

**Architecture:**
- Pure TypeScript under `supabase/functions/_shared/measurement-intel/`:
  - `thresholds.ts`: every number and the three versions.
  - `baseline.ts`: one day's verdict for one series (family cut, transition window, re-baseline).
  - `detect.ts`: open, extend or resolve.
  - `diagnosis.ts`: evidence → ranked hypotheses, `isImmediate`, `diagnosisKey`.
  - `collect.ts`: anomalies + sibling series + changes + alerts + coverage → evidence.
  - `incidents.ts`: grouping relations, quality rows (direct-evidence confirm), resolution.
  - `run.ts`: `evaluateSiteDay()` over a `Store`, producing one apply payload; `runOnce()` = recover → claim → evaluate → apply.
  - `memory-store.ts`: in-memory `Store` with the same run contract (tests + backtest).
  - `supabase-store.ts`: `Store` over the service-role client.
- One migration adds:
  - `measurement_intel_runs` (the run contract, spec §7.4);
  - `measurement_anomalies`, `measurement_incidents`, `measurement_incident_diagnoses`;
  - `run_id`, `rules_version`, `visible_to_owner` and the incident FK on `measurement_quality_periods`, with a shadow-aware owner policy;
  - RPCs `mi_claim_site_days`, `mi_recover_stale_runs`, `mi_apply_site_day`, `mi_fail_run`, `mi_top_forms`;
  - the hourly cron and its Vault secret;
  - the redefined retention function (site cutoff or 400 days, whichever is shorter).
- The `measurement-intel` Edge Function calls `runOnce`. It sends no email, calls no AI and writes no notify column.
- Two local scripts (`export-series.mjs`, `backtest.mjs`) replay real or synthetic data through the same
  `evaluateSiteDay` and `MemoryStore` claim/apply, with 60/20/20 time splits and the §14.3 metrics. Real exports stay
  outside the repo.

**Tech Stack:** TypeScript run by Node 24 type stripping (tests import `.ts` directly), node:test, PGlite foundation tests, the edge harness (`tests/foundation/edge-harness.mjs`), Supabase Postgres (RLS, pg_cron, pg_net, Vault).

**Spec:** `docs/superpowers/specs/2026-12-16-measurement-intelligence-design.md` rev 2: §7.3 (baseline, family, transition, settle), §7.4 (run contract), §7.5, §8 + §8.1 (diagnosis, history), §9.1–§9.2 (grouping, incidents), §10 (quality, direct-evidence confirm), §14.1–§14.3 (backtest, shadow, gate metrics), §15 (retention), §17 (tests). Index and planning decisions: `docs/superpowers/plans/2026-12-16-measurement-intelligence-index.md`. PR 1 (#283) and PR 1b (#285) must be in main: this PR reads `get_measurement_series` (per-collector coverage), `site_changes`, `measurement_quality_periods`, `series.ts` (`collector`, `MATERIAL_SETTINGS`) and `evidence.ts` v2 (`direct`, `DIRECT_EVIDENCE_RULES`), and redefines `measurement_intel_retention()`.

## Global Constraints

- The migration version comes only from the script. In the PR worktree, run `node scripts/next-migration.mjs measurement_incidents` and create exactly the file it prints (`supabase/migrations/<version>_measurement_incidents.sql`); this plan writes `<version>` for it. Never pick a version by hand. Never edit a `*_ontology_sync.sql` migration.
- The migration ends with `NOTIFY pgrst, 'reload schema';`. The cron schedule runs only when `pg_cron`, `pg_net` and `supabase_vault` all exist (same block as `20261115000001_pipeline_freshness.sql`).
- Shadow mode (§14.2): `visible_to_owner` is always `false` in this PR, on anomalies, incidents and diagnosis-based quality rows. Owners see none of them; admins (`public.has_role(auth.uid(), 'admin')`) see them all. Diagnoses are admin-only. Coverage rows without an incident stay owner-visible. No email, no AI call; the notify columns (`opened_notified_at`, `resolved_notified_at`, `digest_notified_at`) and the investigation columns exist and stay `NULL`.
- Run contract (§7.4): one `running` run per site; a site day is evaluated once per `(detector_version, rules_version)`; at most 3 days of catch-up, never today, a day only after its collectors settled (`settleHours`); days of one site apply in order; a run `running` > 15 min returns to claimable, `failed` after 3 attempts; everything for one site day is written by one RPC, which raises when the run is no longer this attempt's.
- Detector thresholds come from `thresholds.ts` only.
  - Daily robust baseline when the expected value is at least 20 per day; otherwise a 7-day Poisson window.
  - All series × subjects of one site day are one family of `m` tests: anomaly only when p ≤ min(`pThreshold` 0.001, `familyAlpha` 0.01 / m), **and** |z| ≥ 4 (daily and rate), **and** |relative change| ≥ 40 %. `m` is stored on the anomaly (`tests_in_family`), p in its own column.
  - Resolve after 2 measured ok days.
  - Rates need at least 10 events in the denominator (equal to `CONVERSION_ALERT_THRESHOLDS.spikeMinStarts`).
  - A `MATERIAL_SETTINGS` change on day c mapped to the series: `[c, c+6]` is scored against the old baseline; from c+7 only days ≥ c are reference days.
- `not_measured` and `unknown` days are never zero. The detector skips them, and they never count toward resolution.
- The diagnosis is deterministic and versioned (`DIAGNOSIS_RULES_VERSION`). The §8 hard guards each have a test:
  - one page or a tracker version change alone caps a cause at `weak`;
  - a time zone change is `configuration_change` `strong` and gets a `partial` quality day;
  - two `strong` causes give `mixed`;
  - `external_event` comes only from external evidence;
  - no cause is `strong` from `inferred` evidence alone.
- A diagnosis is never updated in place: a changed diagnosis (or a new rules version on an open incident) appends a `measurement_incident_diagnoses` row and moves `current_diagnosis_id`.
- `confirmed_fault` needs at least one evidence item with `direct: true` (`DIRECT_EVIDENCE_RULES`, §10). Statistical evidence (steady sibling, zeros, goal/form/pipeline alerts) never confirms. Test file `mi-confirmed-fault.test.mjs`.
- Time overlap alone never groups (§9.1): a new anomaly joins an open incident only when periods overlap within ±1 day **and** a relation holds.
- Retention (§15): anomalies, incidents, diagnoses and quality periods go when `day_to` is older than `least(site cutoff, 400)` days; runs after 400 days; an incident's diagnoses and quality rows are deleted with it (FK `ON DELETE CASCADE`).
- New files never contain the strings `reported_channel` or `reportedChannel` (`tests/foundation/reported-channel-boundaries.test.mjs`). Never cut `toISOString()` to a day in `supabase/functions` (`site-day-static.test.mjs`); use `_shared/site-time.ts`.
- `tests/foundation/measurement-intel-fixture.mjs` keeps all five PR 0/1/1b migrations in `INTEL_MIGRATIONS` and appends the new one.
- Real exports and incident labels never enter the repo. `export-series.mjs` refuses an output directory inside the repo. CI uses only the synthetic fixture in `tests/measurement-intel/fixtures/`.
- Code, comments and docs in English. Never name a customer, tested site, person or site id in code, tests, fixtures or commits (public repo). Never commit `.env`, keys or tokens.

## Review Focus

1. **A run recovered as stale while its first attempt is still running** (a slow Edge Function invocation past 15 min). The late apply from the old attempt must raise and write nothing; only the new attempt's apply lands. Pinned in Task 6, test "an apply from a stale attempt raises and writes nothing", and in Task 5, test "MemoryStore refuses an apply from an old attempt".
2. **Two unrelated events on the same day** (a bot spike on page views and a broken form). They must become two incidents, while a site-wide `snippet_missing` alert attaches to both. Pinned in Task 4, test "time overlap alone never groups; a site-wide alert attaches to both".
3. **A tracking mode switch that halves sessions on purpose.** Inside the 7-day transition window the drop is detected and headlined `configuration_change`; from day c+7 the series is `insufficient_history` until 14 new-method days exist, never a false alarm. Pinned in Task 1, test "transition window: old baseline inside, re-baseline after", and in Task 5, test "a tracking mode change: configuration change inside the window, silent after".
4. **A shadow incident's quality rows** (`suspected_fault` on the owner's data). The owner's dashboard reads `measurement_quality_periods`, so those rows stay hidden until the incident is visible, while coverage rows without an incident stay visible. Pinned in Task 6, test "owners never see shadow rows in any MI table".
5. **A not_measured or unknown day in the middle of a recovery** (snippet down for a day right after the fault is fixed). That day must neither resolve nor extend the anomaly. Two measured ok days still resolve it. Pinned in Task 2, tests "a not_measured day between two ok days does not block resolution" and "an unknown day is skipped like not_measured".

---

## File structure

| File | Responsibility |
|---|---|
| `supabase/functions/_shared/measurement-intel/thresholds.ts` (create) | `DETECTOR_VERSION`, `DIAGNOSIS_RULES_VERSION`, `MI_RUN_CONTRACT`, `THRESHOLDS`, `SETTLE_HOURS` (imports only the `Collector` type) |
| `supabase/functions/_shared/measurement-intel/baseline.ts` (create) | `evaluateDay()`: daily robust, weekly Poisson and rate verdicts with the family cut and transition; math helpers |
| `supabase/functions/_shared/measurement-intel/detect.ts` (create) | `stepSeries()`: open / extend / resolve / none |
| `supabase/functions/_shared/measurement-intel/diagnosis.ts` (create) | `diagnose()`, `isImmediate()`, `headlineSupport()`, `diagnosisKey()`, `alertWeight()`, `changeWeight()`, `CAUSES`, `SUPPORT` |
| `supabase/functions/_shared/measurement-intel/collect.ts` (create) | `collectEvidence()`, `SIBLINGS`, `siblingSubject()`, `changeRef()`, `refKeys()`, `targetKey()`, row types |
| `supabase/functions/_shared/measurement-intel/incidents.ts` (create) | `related()`, `chooseIncident()`, `qualityRows()`, `incidentResolved()`, `IncidentRow`, `QualityPeriodInput` |
| `supabase/functions/_shared/measurement-intel/run.ts` (create) | `Store`, `Claim`, `ApplyPayload`, `evaluateSiteDay()`, `runOnce()`, `SeriesError`, `StaleRunError` |
| `supabase/functions/_shared/measurement-intel/memory-store.ts` (create) | `MemoryStore` with the run contract (tests + backtest) |
| `supabase/functions/_shared/measurement-intel/supabase-store.ts` (create) | `SupabaseStore` over the service-role client |
| `supabase/functions/measurement-intel/index.ts` (create) | Hourly cron entry |
| `supabase/config.toml` (modify) | `[functions.measurement-intel] verify_jwt = false` |
| `supabase/migrations/<version>_measurement_incidents.sql` (create) | Tables, RLS, FK, run-contract RPCs, cron secret + schedule, retention |
| `scripts/measurement-intel/export-series.mjs` (create) | Read-only export of one site to a directory outside the repo |
| `scripts/measurement-intel/backtest.mjs` (create) | `injectFault`, `splitDays`, `replay`, `summarize`, `gateMetrics`; CLI |
| `tests/measurement-intel/fixtures/synthetic.mjs` (create) | 200 deterministic synthetic days |
| `tests/foundation/measurement-intel-fixture.mjs` (modify) | `has_role` stub, `ADMIN`, the new migration appended |
| `tests/foundation/mi-baseline.test.mjs` (create) | Task 1 |
| `tests/foundation/mi-detect.test.mjs` (create) | Task 2 |
| `tests/foundation/mi-diagnosis.test.mjs` (create) | Task 3 |
| `tests/foundation/mi-collect.test.mjs` (create) | Task 4 |
| `tests/foundation/mi-confirmed-fault.test.mjs` (create) | Task 4 (§10 direct-evidence rule) |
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
- Consumes: `SeriesPoint` from `series.ts`; `Collector` type from `evidence.ts`; `addDays` from `../site-time.ts`; `CONVERSION_ALERT_THRESHOLDS` from `../conversion-alerts.ts` (test only).
- Produces:
  - `DETECTOR_VERSION = 'mi-detector-2'`, `DIAGNOSIS_RULES_VERSION = 'mi-diagnosis-2'`, `MI_RUN_CONTRACT = 1`.
  - `THRESHOLDS` (fields below), `SETTLE_HOURS: Record<Collector, number>` (tracker, aggregate_beacon, banner, server_adapter 3; import 72).
  - `type Method = 'daily' | 'weekly_poisson' | 'rate'`.
  - `type AnomalyKind = 'drop' | 'spike' | 'zero_while_active' | 'rate_shift'`.
  - `type VerdictStatus = 'ok' | 'anomaly' | 'not_measured' | 'insufficient_history' | 'insufficient_data'`.
  - `interface Band { median: number; low: number; high: number }` (no p: p has its own field and column).
  - `interface Verdict { status; method: Method | null; kind: AnomalyKind | null; observed: number | null; expected: Band | null; score: number | null; p: number | null; relChange: number | null; windowDays: 1 | 7 | null }`.
  - `interface EvalOpts { rate?: boolean; testsInFamily?: number; rebaselineFrom?: string | null }`.
  - `evaluateDay(points: SeriesPoint[], day: string, excluded?: Set<string>, opts?: EvalOpts): Verdict`.
  - `familyCut(testsInFamily: number): number` = min(pThreshold, familyAlpha / max(1, m)).
  - Helpers: `median`, `mad`, `lnGamma`, `poissonLower(k, λ)` = P(X ≤ k), `poissonUpper(k, λ)` = P(X ≥ k), `erfc`, `normalTwoSided(z)`.

- [ ] **Step 1: Write the failing test**

`tests/foundation/mi-baseline.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../../supabase/functions/_shared/site-time.ts';
import { THRESHOLDS, SETTLE_HOURS, DETECTOR_VERSION, DIAGNOSIS_RULES_VERSION, MI_RUN_CONTRACT } from '../../supabase/functions/_shared/measurement-intel/thresholds.ts';
import { COLLECTORS } from '../../supabase/functions/_shared/measurement-intel/evidence.ts';
import { CONVERSION_ALERT_THRESHOLDS } from '../../supabase/functions/_shared/conversion-alerts.ts';
import { evaluateDay, familyCut, lnGamma, poissonLower, poissonUpper, median, mad, erfc, normalTwoSided } from '../../supabase/functions/_shared/measurement-intel/baseline.ts';

const DAY0 = '2026-06-01';
const pts = (values, denominators = null) => values.map((v, i) => ({
  day: addDays(DAY0, i), value: v === null ? null : v,
  denominator: denominators ? denominators[i] : null, coverage: v === null ? 'not_measured' : 'measured',
}));
const dayN = (i) => addDays(DAY0, i);
const flat = (n, v) => Array.from({ length: n }, () => v);
const close = (a, b, eps = 1e-4) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

test('versions and thresholds; the rate floor equals the conversion alert floor', () => {
  assert.equal(DETECTOR_VERSION, 'mi-detector-2');
  assert.equal(DIAGNOSIS_RULES_VERSION, 'mi-diagnosis-2');
  assert.equal(MI_RUN_CONTRACT, 1);
  assert.equal(THRESHOLDS.rateMinDenominator, CONVERSION_ALERT_THRESHOLDS.spikeMinStarts);
  assert.equal(THRESHOLDS.zThreshold, 4);
  assert.equal(THRESHOLDS.pThreshold, 0.001);
  assert.equal(THRESHOLDS.familyAlpha, 0.01);
  assert.equal(THRESHOLDS.minRelativeChange, 0.4);
  assert.equal(THRESHOLDS.resolveDays, 2);
  assert.equal(THRESHOLDS.transitionDays, 7);
  assert.equal(THRESHOLDS.catchUpDays, 3);
  assert.equal(THRESHOLDS.staleRunMinutes, 15);
  assert.equal(THRESHOLDS.maxAttempts, 3);
  assert.deepEqual(Object.keys(SETTLE_HOURS).sort(), [...COLLECTORS].sort());
  assert.equal(SETTLE_HOURS.tracker, 3);
  assert.equal(SETTLE_HOURS.import, 72);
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
  close(erfc(0), 1, 1e-6);
  close(erfc(-1) + erfc(1), 2, 1e-6);
  close(normalTwoSided(0), 1, 1e-6);
  close(normalTwoSided(1.959964), 0.05, 1e-5);
  close(normalTwoSided(-4) / 6.334e-5, 1, 1e-3);
  assert.equal(familyCut(1), 0.001);
  assert.equal(familyCut(0), 0.001);
  close(familyCut(40), 0.00025, 1e-12);
});

test('daily: a flat 100 series flags a halving, a zero and a spike, not a +30 % day', () => {
  const at = (v) => evaluateDay(pts([...flat(99, 100), v]), dayN(99));
  const ok = at(100);
  assert.equal(ok.status, 'ok');
  assert.equal(ok.method, 'daily');
  assert.deepEqual(ok.expected, { median: 100, low: 60, high: 140 });
  const drop = at(50);
  assert.equal(drop.status, 'anomaly'); assert.equal(drop.kind, 'drop'); close(drop.score, -5); close(drop.relChange, -0.5);
  assert.ok(drop.p > 0 && drop.p < 1e-5, 'normal tail of z = -5');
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

test('Bonferroni: the family size decides a borderline day', () => {
  // Flat 100: spread = √100 = 10, so 58 is z = -4.2 (p ≈ 2.67e-5) and -42 %.
  const v = [...flat(99, 100), 58];
  assert.equal(evaluateDay(pts(v), dayN(99), new Set(), { testsInFamily: 1 }).status, 'anomaly');
  assert.equal(evaluateDay(pts(v), dayN(99), new Set(), { testsInFamily: 10 }).status, 'anomaly', 'cut 0.001');
  const big = evaluateDay(pts(v), dayN(99), new Set(), { testsInFamily: 400 });
  assert.equal(big.status, 'ok', 'cut 2.5e-5 < p');
  close(big.score, -4.2);
});

test('daily: not_measured, unknown, insufficient history and the 28-day fallback', () => {
  assert.equal(evaluateDay(pts([...flat(99, 100), null]), dayN(99)).status, 'not_measured');
  const unknown = pts(flat(100, 100));
  unknown[99] = { ...unknown[99], value: null, coverage: 'unknown' };
  assert.equal(evaluateDay(unknown, dayN(99)).status, 'not_measured', 'unknown is never a zero');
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

test('transition window: old baseline inside, re-baseline after', () => {
  // A method change on day 80 halves the series for good.
  const v = flat(100, 100);
  for (let i = 80; i < 100; i++) v[i] = 50;
  const c = dayN(80);
  assert.equal(evaluateDay(pts(v), dayN(99)).status, 'anomaly', 'without the change, day 99 looks like a drop');
  const inside = evaluateDay(pts(v), dayN(82), new Set(), { rebaselineFrom: c });
  assert.equal(inside.status, 'anomaly', 'inside [c, c+6] the old baseline still applies');
  assert.equal(inside.expected.median, 100);
  assert.equal(evaluateDay(pts(v), dayN(87), new Set(), { rebaselineFrom: c }).status, 'insufficient_history',
    'c+7: only 7 days since the change');
  const after = evaluateDay(pts(v), dayN(94), new Set(), { rebaselineFrom: c });
  assert.equal(after.status, 'ok', '14 days since the change: the new level is the baseline');
  assert.equal(after.expected.median, 50);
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
  const r = evaluateDay(pts(v), dayN(99), new Set(), { testsInFamily: 40 });
  assert.equal(r.status, 'anomaly');
  assert.equal(r.kind, 'zero_while_active');
  assert.equal(r.observed, 0);
  assert.equal(r.expected.median, 14);
  assert.equal('p' in r.expected, false, 'p is its own field');
  assert.ok(r.p <= familyCut(40));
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
  assert.ok(r.p < 1e-10);
  assert.equal(evaluateDay(pts(flat(100, 0), flat(100, 1)), dayN(99), new Set(), { rate: true }).status,
    'insufficient_data', 'n1 = 7 < 10');
  assert.equal(evaluateDay(pts(flat(15, 4), flat(15, 10)), dayN(14), new Set(), { rate: true }).status,
    'insufficient_history', '8 reference days < 14');
});
```

`COLLECTORS` is imported from the `measurement-intel/evidence.ts` path because that is where PR 1 put it; check with `ls supabase/functions/_shared/measurement-intel/evidence.ts` before running.

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/foundation/mi-baseline.test.mjs`
Expected: FAIL with `Cannot find module …/thresholds.ts`.

- [ ] **Step 3: Write `thresholds.ts`**

```ts
// Measurement Intelligence detector, diagnosis and run numbers (spec §7.3, §7.4, §8). Changing a detector number
// changes what opens an anomaly: bump DETECTOR_VERSION with it (DIAGNOSIS_RULES_VERSION for diagnosis rules,
// MI_RUN_CONTRACT when the shape of what a run writes changes). Imports only a type.
import type { Collector } from './evidence.ts';

export const DETECTOR_VERSION = 'mi-detector-2';
export const DIAGNOSIS_RULES_VERSION = 'mi-diagnosis-2';
export const MI_RUN_CONTRACT = 1;

export const THRESHOLDS = {
  minDailyExpected: 20,        // below this expected value per day the 7-day Poisson window is used
  minWeeklyExpected: 10,       // a 7-day expectation below this is too sparse to judge
  zThreshold: 4,               // floor for the daily and rate methods
  pThreshold: 0.001,           // floor for every method
  familyAlpha: 0.01,           // Bonferroni: p ≤ familyAlpha / m over the m tests of one site day
  minRelativeChange: 0.4,      // and at least 40 % away from the expectation
  resolveDays: 2,              // measured ok days after the last anomalous day
  rateMinDenominator: 10,      // = CONVERSION_ALERT_THRESHOLDS.spikeMinStarts (test)
  sameWeekdayWeeks: 12,
  sameWeekdayMin: 6,
  fallbackDays: 28,
  fallbackMin: 14,
  transitionDays: 7,           // [c, c+6] scored on the old baseline after a material change on day c
  catchUpDays: 3,              // a site that missed runs evaluates at most this many days
  historyDays: 91,             // series window read before the evaluated day
  staleRunMinutes: 15,         // a running run older than this is claimable again
  maxAttempts: 3,              // then it is failed
  siblingSteadyChange: 0.25,   // a sibling within ±25 % of its expectation is steady
  siblingMovedChange: 0.4,     // a sibling at least 40 % away moved
  maxSubjects: 10,             // forms and goals evaluated per site
  topFormsDays: 28,            // forms ranked by starts over this many days
  botSignalFactor: 2,
  botSignalMin: 20,            // filtered hits per day
} as const;

/** Hours after the local day ends before a collector's day is settled (§7.3 step 8). */
export const SETTLE_HOURS: Record<Collector, number> = {
  tracker: 3,
  aggregate_beacon: 3,
  banner: 3,
  server_adapter: 3,
  import: 72,
};
```

- [ ] **Step 4: Write `baseline.ts`**

```ts
// One series, one site day → a verdict (spec §7.3). Daily robust baseline (same weekday, else 28 days) when the
// expectation is ≥ 20/day; otherwise a 7-day Poisson window with overdispersion; rates use a pooled binomial z.
// Every p is compared with the site day's family cut (Bonferroni). Only `measured` days count; a not_measured or
// unknown day is never a zero. After a material change on day c, [c, c+6] keeps the old baseline and from c+7 only
// days ≥ c are reference days.
import type { SeriesPoint } from './series.ts';
import { THRESHOLDS as T } from './thresholds.ts';
import { addDays } from '../site-time.ts';

export type Method = 'daily' | 'weekly_poisson' | 'rate';
export type AnomalyKind = 'drop' | 'spike' | 'zero_while_active' | 'rate_shift';
export type VerdictStatus = 'ok' | 'anomaly' | 'not_measured' | 'insufficient_history' | 'insufficient_data';
export interface Band { median: number; low: number; high: number }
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
export interface EvalOpts { rate?: boolean; testsInFamily?: number; rebaselineFrom?: string | null }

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

/** Complementary error function (Chebyshev fit, fractional error < 1.2e-7). */
export function erfc(x: number): number {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418
    + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587
    + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}

/** Two-sided normal tail of z. */
export const normalTwoSided = (z: number): number => erfc(Math.abs(z) / Math.SQRT2);

/** The p-value a result must reach in a family of m tests: min(pThreshold, familyAlpha / m). */
export const familyCut = (testsInFamily: number): number =>
  Math.min(T.pThreshold, T.familyAlpha / Math.max(1, testsInFamily));

type Skip = (day: string) => boolean;

const isMeasured = (p: SeriesPoint | undefined): p is SeriesPoint & { value: number } =>
  !!p && p.coverage === 'measured' && p.value !== null;

function countKind(observed: number, expected: number): AnomalyKind {
  if (observed === 0) return 'zero_while_active';
  return observed < expected ? 'drop' : 'spike';
}

/** Same weekday over 12 weeks (≥ 6), else the last 28 days (≥ 14); skipped days never count. */
function referenceValues(byDay: Map<string, SeriesPoint>, day: string, skip: Skip): number[] | null {
  const take = (d: string) => { const p = byDay.get(d); return !skip(d) && isMeasured(p) ? p.value : null; };
  const weekday: number[] = [];
  for (let w = 1; w <= T.sameWeekdayWeeks; w++) { const v = take(addDays(day, -7 * w)); if (v !== null) weekday.push(v); }
  if (weekday.length >= T.sameWeekdayMin) return weekday;
  const recent: number[] = [];
  for (let i = 1; i <= T.fallbackDays; i++) { const v = take(addDays(day, -i)); if (v !== null) recent.push(v); }
  return recent.length >= T.fallbackMin ? recent : null;
}

function dailyVerdict(obs: number, ref: number[], cut: number): Verdict {
  const med = median(ref);
  const s = Math.max(1.4826 * mad(ref), Math.sqrt(med), 1);
  const z = (obs - med) / s;
  const rel = (obs - med) / med;
  const p = normalTwoSided(z);
  const expected = { median: med, low: Math.max(0, med - T.zThreshold * s), high: med + T.zThreshold * s };
  const hit = Math.abs(z) >= T.zThreshold && p <= cut && Math.abs(rel) >= T.minRelativeChange;
  return { status: hit ? 'anomaly' : 'ok', method: 'daily', kind: hit ? countKind(obs, med) : null, observed: obs,
    expected, score: z, p, relChange: rel, windowDays: 1 };
}

/** Sum of the 7 days ending on `end`, or null when one of them is not measured (or skipped when `skip` is given). */
function windowSum(byDay: Map<string, SeriesPoint>, end: string, skip: Skip | null): number | null {
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    const d = addDays(end, -i);
    const p = byDay.get(d);
    if (!isMeasured(p) || (skip && skip(d))) return null;
    sum += p.value;
  }
  return sum;
}

function weeklyVerdict(byDay: Map<string, SeriesPoint>, day: string, skip: Skip, cut: number): Verdict {
  const cur = windowSum(byDay, day, null);
  if (cur === null) return bare('insufficient_data', 'weekly_poisson');
  const sums: number[] = [];
  for (let w = 1; w <= T.sameWeekdayWeeks; w++) {
    const s = windowSum(byDay, addDays(day, -7 * w), skip);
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
  const hit = p <= cut && Math.abs(rel) >= T.minRelativeChange;
  return { status: hit ? 'anomaly' : 'ok', method: 'weekly_poisson', kind: hit ? countKind(cur, lambda) : null,
    observed: cur, expected: { median: lambda, low: Math.max(0, lambda - T.zThreshold * sd), high: lambda + T.zThreshold * sd },
    score: (cur - lambda) / sd, p, relChange: rel, windowDays: 7 };
}

function rateVerdict(byDay: Map<string, SeriesPoint>, day: string, skip: Skip, cut: number): Verdict {
  let x1 = 0, n1 = 0, x0 = 0, n0 = 0, refDays = 0;
  for (let i = 0; i < 7; i++) {
    const p = byDay.get(addDays(day, -i));
    if (isMeasured(p) && p.denominator !== null) { x1 += p.value; n1 += p.denominator; }
  }
  for (let i = 7; i <= 90; i++) {
    const d = addDays(day, -i);
    const p = byDay.get(d);
    if (skip(d) || !isMeasured(p) || p.denominator === null || p.denominator <= 0) continue;
    x0 += p.value; n0 += p.denominator; refDays++;
  }
  if (refDays < T.fallbackMin) return bare('insufficient_history', 'rate');
  if (n1 < T.rateMinDenominator || n0 < T.rateMinDenominator) return bare('insufficient_data', 'rate');
  const p1 = x1 / n1, p0 = x0 / n0, pp = (x0 + x1) / (n0 + n1);
  const se = Math.sqrt(pp * (1 - pp) * (1 / n0 + 1 / n1));
  const z = se > 0 ? (p1 - p0) / se : 0;
  const p = normalTwoSided(z);
  const rel = p0 > 0 ? (p1 - p0) / p0 : (p1 > 0 ? Infinity : 0);
  const half = T.zThreshold * Math.sqrt((p0 * (1 - p0)) / n1);
  const hit = Math.abs(z) >= T.zThreshold && p <= cut && Math.abs(rel) >= T.minRelativeChange;
  return { status: hit ? 'anomaly' : 'ok', method: 'rate', kind: hit ? 'rate_shift' : null, observed: p1,
    expected: { median: p0, low: Math.max(0, p0 - half), high: Math.min(1, p0 + half) }, score: z, p,
    relChange: Number.isFinite(rel) ? rel : null, windowDays: 7 };
}

/**
 * The verdict for `day`. `excluded` = days of known anomalies or fault quality periods, left out of the baseline.
 * `testsInFamily` = m for the Bonferroni cut. `rebaselineFrom` = day c of the last material change for this series.
 */
export function evaluateDay(points: SeriesPoint[], day: string, excluded: Set<string> = new Set(),
  { rate = false, testsInFamily = 1, rebaselineFrom = null }: EvalOpts = {}): Verdict {
  const byDay = new Map(points.map((p) => [p.day, p]));
  const cur = byDay.get(day);
  if (!isMeasured(cur)) return bare('not_measured');
  const cut = familyCut(testsInFamily);
  const since = rebaselineFrom && day >= addDays(rebaselineFrom, T.transitionDays) ? rebaselineFrom : null;
  const skip: Skip = (d) => excluded.has(d) || (since !== null && d < since);
  if (rate) return rateVerdict(byDay, day, skip, cut);
  const ref = referenceValues(byDay, day, skip);
  if (!ref) return bare('insufficient_history');
  if (median(ref) >= T.minDailyExpected) return dailyVerdict(cur.value, ref, cut);
  return weeklyVerdict(byDay, day, skip, cut);
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `node --test tests/foundation/mi-baseline.test.mjs`
Expected: PASS (12 tests).

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/measurement-intel/thresholds.ts supabase/functions/_shared/measurement-intel/baseline.ts tests/foundation/mi-baseline.test.mjs
git commit -m "feat(mi): detector thresholds and per-day verdicts with family cut and re-baseline"
```

---

### Task 2: Open, extend, resolve

**Files:**
- Create: `supabase/functions/_shared/measurement-intel/detect.ts`
- Test: `tests/foundation/mi-detect.test.mjs`

**Interfaces:**
- Consumes: `evaluateDay`, `Verdict`, `EvalOpts` (Task 1); `THRESHOLDS.resolveDays`; `addDays`.
- Produces: `type StepAction = 'none' | 'open' | 'extend' | 'resolve'`; `stepSeries(points: SeriesPoint[], day: string, open: { day_to: string } | null, excluded: Set<string>, opts?: EvalOpts): { action: StepAction; verdict: Verdict }`. The same `opts` (family size, rebaseline day) are used for the evaluated day and for the earlier days it re-reads while counting ok days.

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

test('an unknown day is skipped like not_measured', () => {
  const p = pts([...flat(99, 100), 0, 100, 100, 100]);
  p[101] = { ...p[101], value: null, coverage: 'unknown' };
  const open = { day_to: dayN(99) };
  const ex = new Set([dayN(99)]);
  const r = stepSeries(p, dayN(101), open, ex);
  assert.equal(r.action, 'none');
  assert.equal(r.verdict.status, 'not_measured');
  assert.equal(stepSeries(p, dayN(102), open, ex).action, 'resolve', 'days 100 and 102 are the two ok days');
});

test('a measured non-ok day breaks the ok run', () => {
  // Day 101 is a measured 0 again: only day 102 counts as ok since then, so nothing resolves.
  const v = [...flat(99, 100), 0, 100, 0, 100];
  const r = stepSeries(pts(v), dayN(102), { day_to: dayN(99) }, new Set([dayN(99)]));
  assert.equal(r.action, 'none');
});

test('the family size passes through to the verdict', () => {
  const v = [...flat(99, 100), 58];   // z = -4.2: an anomaly alone, not in a family of 400
  assert.equal(stepSeries(pts(v), dayN(99), null, none, { testsInFamily: 1 }).action, 'open');
  assert.equal(stepSeries(pts(v), dayN(99), null, none, { testsInFamily: 400 }).action, 'none');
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
// One step of the detector for one series (spec §7.3 step 6): open on an anomalous day, extend while it lasts,
// resolve after THRESHOLDS.resolveDays measured ok days since the last anomalous day. not_measured and unknown days
// (both 'not_measured' verdicts) are skipped, never counted; any other non-ok day breaks the run of ok days.
import type { SeriesPoint } from './series.ts';
import type { EvalOpts, Verdict } from './baseline.ts';
import { evaluateDay } from './baseline.ts';
import { THRESHOLDS } from './thresholds.ts';
import { addDays } from '../site-time.ts';

export type StepAction = 'none' | 'open' | 'extend' | 'resolve';

export function stepSeries(points: SeriesPoint[], day: string, open: { day_to: string } | null,
  excluded: Set<string>, opts: EvalOpts = {}): { action: StepAction; verdict: Verdict } {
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
Expected: PASS (7 tests).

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
- Consumes: `DiagnosticEvidence` from `evidence.ts` (PR 1b); `DIAGNOSIS_RULES_VERSION` (Task 1); `addDays` from `../site-time.ts`.
- Produces:
  - `CAUSES = ['measurement_fault', 'configuration_change', 'real_change', 'bot_traffic', 'external_event'] as const`, `type Cause`.
  - `SUPPORT = ['none', 'weak', 'moderate', 'strong'] as const`, `type Support`.
  - `type Headline = Cause | 'mixed' | 'unknown'`.
  - `interface Hypothesis { cause: Cause; support: Support; for: string[]; against: string[] }` (`for`/`against` = evidence ids).
  - `interface Diagnosis { headline: Headline; hypotheses: Hypothesis[]; rulesVersion: string }` — always five hypotheses, strongest first, ties in `CAUSES` order.
  - `diagnose(evidence: DiagnosticEvidence[]): Diagnosis`.
  - `alertWeight(e: DiagnosticEvidence): number` — 0–3; reads `e.source` (alert table) and `e.subject.value` (alert kind).
  - `changeWeight(e: DiagnosticEvidence, from: string, to: string): number` — 0, 2 or 3.
  - `isImmediate(d: Diagnosis, evidence: DiagnosticEvidence[]): boolean` (§9.2).
  - `headlineSupport(d: Diagnosis): Support` — the headline cause's support; `mixed` → `strong`; `unknown` → the top hypothesis' support.
  - `diagnosisKey(x: { headline: Headline; hypotheses: Hypothesis[]; evidence: DiagnosticEvidence[]; rulesVersion: string }): string` — canonical JSON (object keys sorted, `undefined` dropped), so a diagnosis read back from jsonb compares equal to the one computed.

Rules (spec §8). The direction of the incident is taken from the first `series_anomaly`: `down` when observed < expected median. Support levels are scores 0–3 (`SUPPORT[score]`).

| Evidence | Effect |
|---|---|
| `sibling_signal_steady` | always against `real_change`; on a drop: fault +2 if confirmed, else +1 (max, not summed) |
| `sibling_signal_moved` in the same direction | `real_change` base 2; against `measurement_fault` |
| `breakdown_spread` | `real_change` 3 with a moved sibling, else 1 |
| `existing_alert` on a drop | fault + `alertWeight` (uptime 3; pipeline 2, `aggregate_never` 0; conversion 2, `form_abandon_spike` 1) |
| `breakdown_concentration` | drop: fault +1; spike: bot |
| `bot_signal` on a spike | bot |
| `coverage_gap` | none (it explains missing days; it is never a cause by itself) |
| `setting_change` / `snippet_version_change` / `import_run` | change day in [from−1, to] → 3; in [from−7, from−2] → 2; `timezone` anywhere in [from−7, to] → 3 |
| `external_source_moved` same direction | `external_event` 2 (only when no steady external source, no configuration change and no steady sibling); against fault |
| `external_source_moved` opposite direction | against `external_event` |
| `external_source_steady` | against `external_event`; on a drop fault +1 |

Fault = min(3, sibling + alert + concentration + external steady). Bot = 3 with both a concentration and a bot signal, 2 with one. Then, in order: any `against` → −1 (not below 0); supporters all `snippet_version_change` → max 1; the only supporter a `breakdown_concentration` → max 1; all supporters `inferred` → max 2. Headline: two or more `strong` → `mixed`; else the top cause when it is at least `moderate`; else `unknown`.

`immediate` (§9.2) = headline `measurement_fault` with `strong` support, or an `existing_alert` of: `uptime_alerts` kind `down` or `snippet_missing`; `pipeline_alerts` of any pipeline except `aggregate_never` (pipeline stopped); `conversion_alerts` kind `goal_silent` or `form_zero_completions`. `form_abandon_spike` is never immediate.

- [ ] **Step 1: Write the failing test**

`tests/foundation/mi-diagnosis.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../../supabase/functions/_shared/site-time.ts';
import { diagnose, isImmediate, headlineSupport, diagnosisKey, CAUSES } from '../../supabase/functions/_shared/measurement-intel/diagnosis.ts';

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
  assert.equal(d.rulesVersion, 'mi-diagnosis-2');
  assert.equal(headlineSupport(d), 'none');
});

test('a confirmed sibling steady during a drop: measurement fault moderate, real change opposed', () => {
  const s = steady();
  const d = diagnose([drop(), s]);
  assert.equal(sup(d, 'measurement_fault').support, 'moderate');
  assert.deepEqual(sup(d, 'measurement_fault').for, [s.id]);
  assert.deepEqual(sup(d, 'real_change').against, [s.id]);
  assert.equal(d.headline, 'measurement_fault');
  assert.equal(headlineSupport(d), 'moderate');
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

test('a coverage gap is never a cause by itself', () => {
  const d = diagnose([drop(), ev('coverage_gap', { subject: { collector: 'tracker' }, observed: null })]);
  assert.ok(d.hypotheses.every((h) => h.support === 'none'));
});

test('guard: a tracker version change alone is weak at most', () => {
  const d = diagnose([drop(), change('snippet_version_change', 'snippet_version', D)]);
  assert.equal(sup(d, 'configuration_change').support, 'weak');
  assert.equal(d.headline, 'unknown');
  assert.equal(headlineSupport(d), 'weak');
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
  assert.equal(headlineSupport(d), 'strong');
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

test('isImmediate: a strong fault, or an uptime down/snippet_missing, pipeline stopped, goal_silent or form_zero_completions alert', () => {
  let e = [drop(), steady(), ev('breakdown_concentration', { subject: { dimension: 'page' } }),
    ev('external_source_steady', { source: 'ga4', observed: 19, expected: { median: 20, low: 8, high: 32 } })];
  let d = diagnose(e);
  assert.equal(sup(d, 'measurement_fault').support, 'strong');
  assert.equal(isImmediate(d, e), true, 'strong fault without any alert');
  for (const [table, kind, want] of [
    ['uptime_alerts', 'down', true], ['uptime_alerts', 'snippet_missing', true],
    ['pipeline_alerts', 'page_views', true], ['pipeline_alerts', 'aggregate_never', false],
    ['conversion_alerts', 'goal_silent', true], ['conversion_alerts', 'form_zero_completions', true],
    ['conversion_alerts', 'form_abandon_spike', false],
  ]) {
    e = [spike(), alert(table, kind)];
    assert.equal(isImmediate(diagnose(e), e), want, `${table}/${kind}`);
  }
  e = [drop(), alert('conversion_alerts', 'form_abandon_spike')];
  d = diagnose(e);
  assert.equal(sup(d, 'measurement_fault').support, 'weak');
  assert.equal(isImmediate(d, e), false);
});

test('diagnosisKey: equal after a jsonb round trip, different when support or evidence changes', () => {
  const e = [drop(), steady()];
  const d = diagnose(e);
  const k = diagnosisKey({ ...d, evidence: e });
  // jsonb sorts object keys; build a copy with reversed key order.
  const reorder = (v) => Array.isArray(v) ? v.map(reorder)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).reverse().map(([a, b]) => [a, reorder(b)])) : v;
  assert.equal(diagnosisKey(reorder({ ...d, evidence: e })), k);
  const weaker = diagnose([drop(), steady({ confidence: 'suspected' })]);
  assert.notEqual(diagnosisKey({ ...weaker, evidence: e }), k);
  assert.notEqual(diagnosisKey({ ...d, evidence: [...e, alert('uptime_alerts', 'down')] }), k);
  assert.notEqual(diagnosisKey({ ...d, rulesVersion: 'mi-diagnosis-3', evidence: e }), k);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/foundation/mi-diagnosis.test.mjs`
Expected: FAIL with `Cannot find module …/diagnosis.ts`.

- [ ] **Step 3: Write `diagnosis.ts`**

```ts
// Deterministic diagnosis (spec §8): evidence → five ranked cause hypotheses, with the §8 hard guards. Pure, no I/O.
// Every number here is a rule; changing one means bumping DIAGNOSIS_RULES_VERSION in thresholds.ts. Support is never
// a quality status: confirmed_fault needs direct evidence (incidents.ts, §10).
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
export function changeWeight(e: DiagnosticEvidence, from: string, to: string): number {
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

/** The support stored next to headline_cause: the headline's own; mixed = strong; unknown = the top hypothesis'. */
export function headlineSupport(d: Diagnosis): Support {
  if (d.headline === 'mixed') return 'strong';
  if (d.headline === 'unknown') return d.hypotheses[0]?.support ?? 'none';
  return d.hypotheses.find((h) => h.cause === d.headline)?.support ?? 'none';
}

const IMMEDIATE_ALERTS: Record<string, (kind: string | undefined) => boolean> = {
  uptime_alerts: (k) => k === 'down' || k === 'snippet_missing',
  pipeline_alerts: (k) => k !== 'aggregate_never',
  conversion_alerts: (k) => k === 'goal_silent' || k === 'form_zero_completions',
};

/** Spec §9.2: a strong measurement-fault headline, or an attached alert that means collection stopped. */
export function isImmediate(d: Diagnosis, evidence: DiagnosticEvidence[]): boolean {
  if (d.headline === 'measurement_fault' && headlineSupport(d) === 'strong') return true;
  return evidence.some((e) => e.kind === 'existing_alert' && (IMMEDIATE_ALERTS[e.source]?.(e.subject.value) ?? false));
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    const keys = Object.keys(v as Record<string, unknown>).filter((k) => (v as Record<string, unknown>)[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

/** Identity of a diagnosis for §8.1 history: a new row is appended only when this changes. */
export function diagnosisKey(x: { headline: Headline; hypotheses: Hypothesis[]; evidence: DiagnosticEvidence[]; rulesVersion: string }): string {
  return canonical({ headline: x.headline, hypotheses: x.hypotheses, evidence: x.evidence, rulesVersion: x.rulesVersion });
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test tests/foundation/mi-diagnosis.test.mjs`
Expected: PASS (16 tests).

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/measurement-intel/diagnosis.ts tests/foundation/mi-diagnosis.test.mjs
git commit -m "feat(mi): deterministic diagnosis with hard guards, immediate rule and history key"
```

---



### Task 4: Evidence collection and incident rules

**Files:**
- Create: `supabase/functions/_shared/measurement-intel/collect.ts`
- Create: `supabase/functions/_shared/measurement-intel/incidents.ts`
- Test: `tests/foundation/mi-collect.test.mjs`
- Test: `tests/foundation/mi-confirmed-fault.test.mjs`

**Interfaces:**
- Consumes:
  - from `series.ts` (PR 1): `SERIES`, `seriesForChange`, `SeriesKey`, `SeriesPoint`;
  - from `evidence.ts` (PR 1b): `DiagnosticEvidence`, `EvidenceKind`, `Collector`, `isDiagnosticEvidence`;
  - from Task 1: `median`, `Band`, `AnomalyKind`, `Method`, `THRESHOLDS`, `DIAGNOSIS_RULES_VERSION`;
  - from Task 3: `diagnose`, `Diagnosis`, `Headline`, `Hypothesis`, `Support`, `SUPPORT`;
  - `addDays`.
- Produces (`collect.ts`):
  - `interface Subject { form_id?: string; goal_id?: string }`.
  - `interface AnomalyRow { id: string; series: SeriesKey; subject: Subject; kind: AnomalyKind; method: Method; day_from: string; day_to: string; observed: number; expected: Band; score: number; p: number | null; tests_in_family: number; status: 'open' | 'resolved'; incident_id: string | null }`.
  - `interface ChangeRow { changed_at: string; day: string; kind: 'setting' | 'snippet_version' | 'import_run'; setting: string; source: string }` (`day` = the site day of `changed_at`).
  - `type AlertTable = 'uptime_alerts' | 'pipeline_alerts' | 'conversion_alerts'`.
  - `interface AlertRow { table: AlertTable; id: string; kind: string; subject: string | null; opened_day: string; resolved_day: string | null }`.
    - `kind` = the alert's own type: uptime `down` / `snippet_missing`, the pipeline name for pipeline alerts (`aggregate_never`, …), the conversion alert kind.
    - `subject` = the form or goal id of a conversion alert, else null.
  - `interface BotDay { day: string; hits: number }`.
  - `interface CollectInput { anomalies: AnomalyRow[]; series: Map<string, SeriesPoint[]>; changes: ChangeRow[]; alerts: AlertRow[]; botDays: BotDay[] }`.
  - `targetKey(series: string, subject?: Subject): string` = `series|form_id|goal_id`.
  - `SIBLINGS: Record<SeriesKey, SeriesKey[]>`, `siblingSubject(sibling: SeriesKey, anomaly: AnomalyRow): Subject`.
  - `changeRef(c: ChangeRow): string` = `source:setting:changed_at`.
  - `collectEvidence(input: CollectInput): DiagnosticEvidence[]`.
  - `refKeys(evidence: { refs?: { table: string; id: string }[] }[]): Set<string>` (`table:id`).
- Produces (`incidents.ts`):
  - `interface CurrentDiagnosis { id: string; seq: number; rules_version: string; headline: Headline; hypotheses: Hypothesis[]; evidence: DiagnosticEvidence[] }`.
  - `interface IncidentRow { id: string; day_from: string; day_to: string; status: 'open' | 'resolved'; headline_cause: Headline; headline_support: Support; immediate: boolean; current: CurrentDiagnosis | null }` (§9.2 columns the detector reads; the store fills `current` from `current_diagnosis_id`).
  - `interface QualityPeriodInput { series: SeriesKey | 'all'; subject: Subject; day_from: string; day_to: string; status: 'partial' | 'suspected_fault' | 'confirmed_fault'; basis: 'diagnosis' | 'coverage' }`.
  - `interface GroupContext { anomalies: Map<string, AnomalyRow[]>; evidence: Map<string, DiagnosticEvidence[]> }` (per incident id: its anomalies, and the evidence seen so far).
  - `related(inc: IncidentRow, anomaly: AnomalyRow, evidence: DiagnosticEvidence[], ctx: GroupContext): boolean`.
  - `chooseIncident(open: IncidentRow[], anomaly: AnomalyRow, evidence: DiagnosticEvidence[], ctx: GroupContext): IncidentRow | null`. `open` is ordered oldest first.
  - `qualityRows(d: Diagnosis, evidence: DiagnosticEvidence[], anomalies: AnomalyRow[]): QualityPeriodInput[]`.
  - `incidentResolved(anomalies: AnomalyRow[], attachedAlerts: AlertRow[], asOf: string): boolean`.

Sibling series (spec §8, "a related series moved or stayed steady"). A sibling keeps the anomaly's form or goal only
when it is a series of the same subject kind; otherwise it is read for the whole site.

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

Sibling rule:
- observed = the mean of the sibling's measured days in the anomaly's period;
- reference = the median of its measured days in the 28 days before `day_from` (at least 14 days, and > 0);
- |change| ≤ 25 % → `sibling_signal_steady`; ≥ 40 % → `sibling_signal_moved`; in between → no evidence;
- `confirmed` when every day of the period is measured, else `suspected`.

Evidence rules added in rev 2:
- `series_anomaly` carries the series' `collector` in its subject. Expected is the band only; p and the family size stay on the anomaly row.
- Uptime `down` and `snippet_missing` are direct evidence (§10): ruleId `uptime.down` / `uptime.snippet_missing`, `observed` + `confirmed`, `direct: true`.
- Every other alert is `suspected` with ruleId `mi.alert.overlap` and no `direct`.
- Uptime and pipeline alerts are site-wide: they attach to every incident they overlap. A conversion alert attaches only when it names one of the incident's forms or goals.
- `coverage_gap`: one item per collector.
  - It covers the `not_measured` and `unknown` days inside the incident's days, over the anomaly targets and their siblings.
  - `source` = `get_measurement_series`, subject `{ collector }`, `observed: null`, `observed` + `suspected`, ruleId `mi.coverage.gap`.
  - A target that was not loaded says nothing.

Grouping rules (§9.1). A new anomaly joins the oldest open incident for which all of the following hold:
- **Time.** Its days are within ±1 day of the incident's days.
- **A relation.** At least one of these:
  1. same series and subject as one of the incident's anomalies;
  2. a sibling of one of them (same form for form series);
  3. a `coverage_gap` on a collector that the anomaly and one of the incident's anomalies share;
  4. a shared ref to a site change or a conversion alert (never `measurement_anomalies`, and never a site-wide `uptime_alerts`/`pipeline_alerts` row, which attaches to everything);
  5. a `breakdown_concentration` on the same dimension and value, in the same direction (PR 3 produces these; the rule is tested here with hand-built evidence).

- [ ] **Step 1: Write the failing tests**

`tests/foundation/mi-collect.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../../supabase/functions/_shared/site-time.ts';
import { isDiagnosticEvidence } from '../../supabase/functions/_shared/measurement-intel/evidence.ts';
import { diagnose } from '../../supabase/functions/_shared/measurement-intel/diagnosis.ts';
import { collectEvidence, refKeys, targetKey, siblingSubject, changeRef, SIBLINGS }
  from '../../supabase/functions/_shared/measurement-intel/collect.ts';
import { related, chooseIncident, qualityRows, incidentResolved }
  from '../../supabase/functions/_shared/measurement-intel/incidents.ts';

const DAY0 = '2026-06-01';
const pts = (values) => values.map((v, i) => ({ day: addDays(DAY0, i), value: v, denominator: null,
  coverage: v === null ? 'not_measured' : 'measured' }));
const dayN = (i) => addDays(DAY0, i);
const flat = (n, v) => Array.from({ length: n }, () => v);
const A = (extra = {}) => ({ id: 'a1', series: 'form_completions', subject: { form_id: 'f1' }, kind: 'zero_while_active',
  method: 'weekly_poisson', day_from: dayN(60), day_to: dayN(62), observed: 0,
  expected: { median: 14, low: 0, high: 29 }, score: -3.7, p: 0.0001, tests_in_family: 10,
  status: 'open', incident_id: null, ...extra });
const STARTS = targetKey('form_starts', { form_id: 'f1' });
const input = (sib, extra = {}) => ({ anomalies: [A()], series: new Map(sib ? [[STARTS, pts(sib)]] : []),
  changes: [], alerts: [], botDays: [], ...extra });
const of = (ev, kind) => ev.filter((e) => e.kind === kind);
const change = (i, setting, kind = 'setting', source = 'site_change_log') =>
  ({ changed_at: `${dayN(i)}T10:00:00+00:00`, day: dayN(i), kind, setting, source });
const alert = (table, id, kind, opened, resolved = null, subject = null) =>
  ({ table, id, kind, subject, opened_day: dayN(opened), resolved_day: resolved === null ? null : dayN(resolved) });

/** An open incident holding `members`, with its current evidence, plus the grouping context for it. */
function incident(members, evidence = [], extra = {}) {
  const inc = { id: 'i1', day_from: dayN(60), day_to: dayN(62), status: 'open', headline_cause: 'unknown',
    headline_support: 'none', immediate: false, current: null, ...extra };
  const ctx = { anomalies: new Map([[inc.id, members]]), evidence: new Map([[inc.id, evidence]]) };
  return { inc, ctx };
}
const own = (a, extra = {}) => collectEvidence({ anomalies: [a], series: new Map(), changes: [], alerts: [], botDays: [], ...extra });

test('targetKey, sibling subjects and the sibling table', () => {
  assert.equal(targetKey('page_views'), 'page_views||');
  assert.equal(targetKey('goal_conversions', { goal_id: 'g1' }), 'goal_conversions||g1');
  assert.deepEqual(siblingSubject('form_starts', A()), { form_id: 'f1' });
  assert.deepEqual(siblingSubject('page_views', A({ series: 'goal_conversions', subject: { goal_id: 'g1' } })), {});
  assert.deepEqual(SIBLINGS.server_hits, []);
  assert.equal(changeRef(change(5, 'timezone')), `site_change_log:timezone:${dayN(5)}T10:00:00+00:00`);
});

test('the anomaly becomes series_anomaly evidence with its collector; p stays on the row', () => {
  const [e] = collectEvidence(input(null));
  assert.equal(e.id, 'e1');
  assert.equal(e.kind, 'series_anomaly');
  assert.deepEqual(e.subject, { metric: 'form_completions', formId: 'f1', collector: 'tracker' });
  assert.deepEqual(e.period, { from: dayN(60), to: dayN(62) });
  assert.deepEqual(e.expected, { median: 14, low: 0, high: 29 });
  assert.equal(e.ruleId, 'mi.detector.weekly_poisson');
  assert.deepEqual(e.refs, [{ table: 'measurement_anomalies', id: 'a1' }]);
  assert.equal(e.confidence, 'confirmed');
  assert.equal('p' in e || 'p' in e.expected, false);
  assert.equal(e.direct, undefined);
  assert.ok(isDiagnosticEvidence(e));
});

test('siblings: steady, moved, or nothing in between', () => {
  const [s] = of(collectEvidence(input(flat(70, 50))), 'sibling_signal_steady');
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

test('coverage gaps: one per collector over the targets and their siblings, unknown included', () => {
  const starts = pts(flat(70, 50));
  starts[61] = { ...starts[61], value: null, coverage: 'not_measured' };
  const own = pts([...flat(60, 14), 0, 0, 0]);
  own[60] = { ...own[60], value: null, coverage: 'unknown' };
  const series = new Map([[STARTS, starts], [targetKey('form_completions', { form_id: 'f1' }), own]]);
  const gaps = of(collectEvidence({ ...input(null), series }), 'coverage_gap');
  assert.equal(gaps.length, 1, 'both series are tracker: one item');
  assert.deepEqual(gaps[0].subject, { collector: 'tracker' });
  assert.deepEqual(gaps[0].period, { from: dayN(60), to: dayN(61) });
  assert.equal(gaps[0].observed, null);
  assert.equal(gaps[0].source, 'get_measurement_series');
  assert.equal(gaps[0].ruleId, 'mi.coverage.gap');
  assert.equal(gaps[0].confidence, 'suspected');
  assert.ok(isDiagnosticEvidence(gaps[0]));
  assert.equal(of(collectEvidence(input(flat(70, 50))), 'coverage_gap').length, 0, 'fully measured');
  assert.equal(of(collectEvidence(input(null)), 'coverage_gap').length, 0, 'not loaded says nothing');
});

test('changes: in the window and able to move the series', () => {
  const ev = collectEvidence(input(null, { changes: [
    change(55, 'tracking_mode'),                              // from−5, moves form series → in
    change(50, 'tracking_mode'),                              // from−10 → out
    change(61, 'ga4', 'import_run', 'external_import_runs'),  // GA4 import maps to no series → out
    change(61, 'anonymize_ip'),                               // recorded, never a cause → out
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

test('alerts: overlapping only; uptime is direct, pipeline is site-wide, conversion must name the form', () => {
  const ev = collectEvidence(input(null, { alerts: [
    alert('uptime_alerts', 'u1', 'down', 61),
    alert('uptime_alerts', 'u2', 'snippet_missing', 60, 61),
    alert('pipeline_alerts', 'p1', 'page_views', 50, 58),       // over before day 60 → out
    alert('pipeline_alerts', 'p2', 'page_views', 59),
    alert('conversion_alerts', 'c1', 'form_zero_completions', 62, null, 'f1'),
    alert('conversion_alerts', 'c2', 'form_zero_completions', 62, null, 'f2'),
  ] }));
  const al = of(ev, 'existing_alert');
  assert.deepEqual(al.map((e) => e.refs[0].id), ['u1', 'u2', 'p2', 'c1']);
  const [u1, u2, p2, c1] = al;
  assert.deepEqual([u1.ruleId, u1.confidence, u1.direct], ['uptime.down', 'confirmed', true]);
  assert.deepEqual(u1.subject, { value: 'down' });
  assert.deepEqual(u1.period, { from: dayN(61), to: dayN(62) });
  assert.deepEqual(u2.subject, { value: 'snippet_missing', collector: 'tracker' });
  assert.equal(u2.direct, true);
  assert.deepEqual([p2.ruleId, p2.confidence, p2.direct], ['mi.alert.overlap', 'suspected', undefined]);
  assert.deepEqual(c1.subject, { value: 'form_zero_completions' });
  assert.equal(c1.direct, undefined);
  al.forEach((e) => assert.ok(isDiagnosticEvidence(e), JSON.stringify(e)));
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
    alerts: [alert('uptime_alerts', 'u1', 'down', 61, 62)],
    botDays: [{ day: dayN(61), hits: 90 }],
  }));
  assert.ok(ev.length >= 5);
  ev.forEach((e, i) => { assert.equal(e.id, `e${i + 1}`); assert.ok(isDiagnosticEvidence(e), JSON.stringify(e)); });
  assert.ok(refKeys(ev).has('uptime_alerts:u1'));
  assert.ok(refKeys(ev).has('measurement_anomalies:a1'));
});

test('time overlap alone never groups; a site-wide alert attaches to both', () => {
  const alerts = [alert('uptime_alerts', 'u1', 'snippet_missing', 60)];
  const spike = A({ id: 'a1', series: 'page_views', subject: {}, kind: 'spike', method: 'daily', day_from: dayN(60),
    day_to: dayN(60), observed: 900, expected: { median: 300, low: 230, high: 370 } });
  const drop = A({ id: 'a2', day_from: dayN(60), day_to: dayN(60) });
  const evSpike = own(spike, { alerts });
  const evDrop = own(drop, { alerts });
  const { inc, ctx } = incident([spike], evSpike, { day_from: dayN(60), day_to: dayN(60) });
  assert.equal(related(inc, drop, evDrop, ctx), false);
  assert.equal(chooseIncident([inc], drop, evDrop, ctx), null, 'a second incident');
  for (const ev of [evSpike, evDrop]) assert.ok(refKeys(ev).has('uptime_alerts:u1'), 'the alert is evidence in both');
});

test('related: same target, a sibling of the same form, or a shared change', () => {
  const starts = A({ id: 'a0', series: 'form_starts' });
  const { inc, ctx } = incident([starts]);
  assert.equal(related(inc, A(), own(A()), ctx), true, 'starts and completions of one form');
  const other = A({ id: 'a2', subject: { form_id: 'f2' } });
  assert.equal(related(inc, other, own(other), ctx), false, 'another form is not a sibling');
  const same = A({ id: 'a3', series: 'form_starts', day_from: dayN(63), day_to: dayN(63) });
  assert.equal(related(inc, same, own(same), ctx), true, 'same target, touching day');
  const late = A({ id: 'a4', series: 'form_starts', day_from: dayN(64), day_to: dayN(64) });
  assert.equal(related(inc, late, own(late), ctx), false, 'two days after: outside ±1 day');

  const server = A({ id: 's1', series: 'server_hits', subject: {}, kind: 'drop', method: 'daily' });
  const tz = [change(60, 'timezone')];
  const two = incident([A()], own(A(), { changes: tz }));
  assert.equal(related(two.inc, server, own(server), two.ctx), false, 'different collector, no shared ref');
  assert.equal(related(two.inc, server, own(server, { changes: tz }), two.ctx), true, 'two series citing one change');
});

test('related: a coverage gap on a shared collector; the oldest related incident wins', () => {
  const sessions = A({ id: 'a0', series: 'sessions', subject: {}, kind: 'drop', method: 'daily' });
  const gap = [{ id: 'e9', kind: 'coverage_gap', source: 'get_measurement_series', subject: { collector: 'tracker' },
    period: { from: dayN(61), to: dayN(61) }, observed: null, level: 'observed', confidence: 'suspected',
    ruleId: 'mi.coverage.gap', rulesVersion: 'mi-diagnosis-2' }];
  const { inc, ctx } = incident([sessions], gap);
  assert.equal(related(inc, A(), own(A()), ctx), true, 'tracker gap, both tracker');
  const server = A({ id: 's1', series: 'server_hits', subject: {}, kind: 'drop', method: 'daily' });
  assert.equal(related(inc, server, own(server), ctx), false, 'server adapter does not share the tracker gap');

  const older = { ...inc, id: 'i0' };
  ctx.anomalies.set('i0', [sessions]);
  ctx.evidence.set('i0', gap);
  assert.equal(chooseIncident([older, inc], A(), own(A()), ctx).id, 'i0');
});

test('related: a breakdown concentration on the same value and direction', () => {
  const ev = (dir, id) => [
    { id: 'e1', kind: 'series_anomaly', source: 'measurement_anomalies', subject: { metric: 'page_views' },
      period: { from: dayN(60), to: dayN(60) }, observed: dir > 0 ? 900 : 10, expected: { median: 300, low: 230, high: 370 },
      level: 'observed', confidence: 'confirmed', ruleId: 'mi.detector.daily', rulesVersion: 'mi-diagnosis-2',
      refs: [{ table: 'measurement_anomalies', id }] },
    { id: 'e2', kind: 'breakdown_concentration', source: 'page_views', subject: { dimension: 'path', value: '/checkout' },
      period: { from: dayN(60), to: dayN(60) }, level: 'observed', confidence: 'suspected',
      ruleId: 'mi.breakdown.concentration', rulesVersion: 'mi-diagnosis-2' },
  ];
  const pv = A({ id: 'a0', series: 'page_views', subject: {}, kind: 'spike', method: 'daily' });
  const { inc, ctx } = incident([pv], ev(1, 'a0'));
  const server = A({ id: 's1', series: 'server_hits', subject: {}, kind: 'spike', method: 'daily' });
  assert.equal(related(inc, server, ev(1, 's1'), ctx), true);
  assert.equal(related(inc, server, ev(-1, 's1'), ctx), false, 'opposite direction');
});

test('qualityRows: suspected without direct evidence, confirmed with it; material switches are partial days', () => {
  const zeros = new Map([[STARTS, pts(flat(70, 50))]]);
  let ev = collectEvidence({ ...input(null), series: zeros });
  let d = diagnose(ev);
  assert.equal(d.headline, 'measurement_fault');
  assert.deepEqual(qualityRows(d, ev, [A()]), [{ series: 'form_completions', subject: { form_id: 'f1' },
    day_from: dayN(60), day_to: dayN(62), status: 'suspected_fault', basis: 'diagnosis' }]);
  ev = collectEvidence({ ...input(null), series: zeros, alerts: [alert('uptime_alerts', 'u1', 'down', 61)] });
  assert.equal(qualityRows(diagnose(ev), ev, [A()])[0].status, 'confirmed_fault');
  const gap = flat(70, 50); gap[61] = null;                  // suspected sibling → weak fault → no fault row
  ev = collectEvidence(input(gap));
  assert.deepEqual(qualityRows(diagnose(ev), ev, [A()]), []);
  for (const setting of ['timezone', 'tracking_mode', 'aggregate_measurement']) {
    const a = setting === 'aggregate_measurement' ? A({ series: 'aggregate_visits', subject: {} }) : A();
    ev = collectEvidence({ ...input(null), anomalies: [a], changes: [change(58, setting)] });
    assert.deepEqual(qualityRows(diagnose(ev), ev, [a]).filter((r) => r.basis === 'coverage'),
      [{ series: 'all', subject: {}, day_from: dayN(58), day_to: dayN(58), status: 'partial', basis: 'coverage' }], setting);
  }
});

test('incidentResolved: every anomaly resolved and every attached alert resolved by then', () => {
  const done = A({ status: 'resolved' });
  assert.equal(incidentResolved([], [], dayN(70)), false);
  assert.equal(incidentResolved([done, A({ id: 'a2' })], [], dayN(70)), false);
  assert.equal(incidentResolved([done], [], dayN(70)), true);
  assert.equal(incidentResolved([done], [alert('uptime_alerts', 'u1', 'snippet_missing', 60)], dayN(70)), false);
  assert.equal(incidentResolved([done], [alert('uptime_alerts', 'u1', 'snippet_missing', 60, 71)], dayN(70)), false,
    'resolved after the evaluated day');
  assert.equal(incidentResolved([done], [alert('uptime_alerts', 'u1', 'snippet_missing', 60, 65)], dayN(70)), true);
});
```

`tests/foundation/mi-confirmed-fault.test.mjs`:

```js
// Spec §10: confirmed_fault needs direct evidence (DIRECT_EVIDENCE_RULES). No statistical combination confirms.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../../supabase/functions/_shared/site-time.ts';
import { isDiagnosticEvidence } from '../../supabase/functions/_shared/measurement-intel/evidence.ts';
import { diagnose } from '../../supabase/functions/_shared/measurement-intel/diagnosis.ts';
import { collectEvidence } from '../../supabase/functions/_shared/measurement-intel/collect.ts';
import { qualityRows } from '../../supabase/functions/_shared/measurement-intel/incidents.ts';

const dayN = (i) => addDays('2026-06-01', i);
const PERIOD = { from: dayN(60), to: dayN(62) };
const BAND = { median: 14, low: 0, high: 29 };
const ROW = { id: 'a1', series: 'form_completions', subject: { form_id: 'f1' }, kind: 'zero_while_active', method: 'daily',
  day_from: dayN(60), day_to: dayN(62), observed: 0, expected: BAND, score: -6, p: 1e-9, tests_in_family: 10,
  status: 'open', incident_id: null };
const item = (e) => ({ period: PERIOD, level: 'observed', rulesVersion: 'mi-diagnosis-2', ...e });
const ANOMALY = item({ kind: 'series_anomaly', source: 'measurement_anomalies',
  subject: { metric: 'form_completions', formId: 'f1', collector: 'tracker' }, observed: 0, expected: BAND,
  confidence: 'confirmed', ruleId: 'mi.detector.daily', refs: [{ table: 'measurement_anomalies', id: 'a1' }] });
const STATISTICAL = [
  item({ kind: 'sibling_signal_steady', source: 'form_sessions', subject: { metric: 'form_starts', formId: 'f1' },
    observed: 50, expected: { median: 50, low: 37.5, high: 62.5 }, confidence: 'confirmed', ruleId: 'mi.sibling.window' }),
  item({ kind: 'existing_alert', source: 'pipeline_alerts', subject: { value: 'page_views' }, confidence: 'suspected',
    ruleId: 'mi.alert.overlap', refs: [{ table: 'pipeline_alerts', id: 'p1' }] }),
  item({ kind: 'existing_alert', source: 'conversion_alerts', subject: { value: 'goal_silent' }, confidence: 'suspected',
    ruleId: 'mi.alert.overlap', refs: [{ table: 'conversion_alerts', id: 'c1' }] }),
  item({ kind: 'existing_alert', source: 'conversion_alerts', subject: { value: 'form_zero_completions' },
    confidence: 'suspected', ruleId: 'mi.alert.overlap', refs: [{ table: 'conversion_alerts', id: 'c2' }] }),
  item({ kind: 'external_source_steady', source: 'ga4', subject: { metric: 'form_completions' }, observed: 14,
    expected: BAND, confidence: 'suspected', ruleId: 'mi.external.steady' }),
  item({ kind: 'breakdown_concentration', source: 'form_sessions', subject: { dimension: 'device', value: 'mobile' },
    confidence: 'suspected', ruleId: 'mi.breakdown.concentration' }),
];
const UPTIME = item({ kind: 'existing_alert', source: 'uptime_alerts', subject: { value: 'down' }, confidence: 'confirmed',
  ruleId: 'uptime.down', refs: [{ table: 'uptime_alerts', id: 'u1' }], direct: true });
const numbered = (list) => list.map((e, i) => ({ ...e, id: `e${i + 1}` }));
const statuses = (ev) => qualityRows(diagnose(ev), ev, [ROW]).map((r) => r.status);

test('no combination of statistical evidence confirms a fault', () => {
  let suspected = 0;
  for (let mask = 0; mask < 1 << STATISTICAL.length; mask++) {
    const ev = numbered([ANOMALY, ...STATISTICAL.filter((_, i) => mask & (1 << i))]);
    ev.forEach((e) => assert.ok(isDiagnosticEvidence(e), JSON.stringify(e)));
    const s = statuses(ev);
    assert.ok(!s.includes('confirmed_fault'), `mask ${mask}: ${s}`);
    if (s.includes('suspected_fault')) suspected++;
  }
  assert.ok(suspected > 0, 'the strong statistical cases still give suspected_fault');
});

test('a direct uptime alert confirms; a forged direct flag does not', () => {
  assert.deepEqual(statuses(numbered([ANOMALY, STATISTICAL[0], UPTIME])), ['confirmed_fault']);
  const forgedPipeline = { ...STATISTICAL[1], direct: true };
  const forgedUptime = { ...UPTIME, confidence: 'suspected' };
  for (const forged of [forgedPipeline, forgedUptime]) {
    const ev = numbered([ANOMALY, STATISTICAL[0], forged]);
    assert.equal(isDiagnosticEvidence(ev[2]), false);
    assert.ok(!statuses(ev).includes('confirmed_fault'), JSON.stringify(forged));
  }
});

test('isDiagnosticEvidence rejects direct outside DIRECT_EVIDENCE_RULES, levels and confidence', () => {
  const ok = { ...UPTIME, id: 'e1' };
  assert.equal(isDiagnosticEvidence(ok), true);
  assert.equal(isDiagnosticEvidence({ ...ok, ruleId: 'mi.alert.overlap' }), false);
  assert.equal(isDiagnosticEvidence({ ...ok, ruleId: 'mi.sibling.window' }), false);
  assert.equal(isDiagnosticEvidence({ ...ok, level: 'configuration' }), false);
  assert.equal(isDiagnosticEvidence({ ...ok, level: 'inferred' }), false);
  assert.equal(isDiagnosticEvidence({ ...ok, confidence: 'possible' }), false);
});

test('collectEvidence sets direct only on uptime down and snippet_missing', () => {
  const alerts = [
    { table: 'uptime_alerts', id: 'u1', kind: 'down', subject: null, opened_day: dayN(60), resolved_day: null },
    { table: 'uptime_alerts', id: 'u2', kind: 'snippet_missing', subject: null, opened_day: dayN(60), resolved_day: null },
    { table: 'pipeline_alerts', id: 'p1', kind: 'page_views', subject: null, opened_day: dayN(60), resolved_day: null },
    { table: 'conversion_alerts', id: 'c1', kind: 'form_zero_completions', subject: 'f1', opened_day: dayN(60), resolved_day: null },
  ];
  const ev = collectEvidence({ anomalies: [ROW], series: new Map(), changes: [], alerts, botDays: [] })
    .filter((e) => e.kind === 'existing_alert');
  assert.deepEqual(ev.map((e) => [e.refs[0].id, e.direct]), [['u1', true], ['u2', true], ['p1', undefined], ['c1', undefined]]);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test tests/foundation/mi-collect.test.mjs tests/foundation/mi-confirmed-fault.test.mjs`
Expected: FAIL with `Cannot find module …/collect.ts`.

- [ ] **Step 3: Write `collect.ts`**

```ts
// Evidence for one incident (spec §6, §8): its anomalies, sibling series, coverage gaps, site changes, overlapping
// alerts and the aggregate bot counter. Pure: run.ts loads the rows and passes them in. Breakdown, health check,
// external source and Tracking Check evidence arrive in PR 3. Subject values are always strings
// (isDiagnosticEvidence). Only uptime down/snippet_missing are direct evidence (§10, DIRECT_EVIDENCE_RULES).
import type { SeriesKey, SeriesPoint } from './series.ts';
import { SERIES, seriesForChange } from './series.ts';
import type { AnomalyKind, Band, Method } from './baseline.ts';
import { median } from './baseline.ts';
import type { Collector, DiagnosticEvidence, EvidenceKind } from './evidence.ts';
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
  p: number | null;
  tests_in_family: number;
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

/** Uptime kinds that observe the collector itself (DIRECT_EVIDENCE_RULES: `uptime.<kind>`). */
const DIRECT_UPTIME = new Set(['down', 'snippet_missing']);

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
    : Math.abs(rel) >= T.siblingMovedChange ? 'sibling_signal_moved' : null;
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
    push({ kind: 'series_anomaly', source: 'measurement_anomalies',
      subject: { ...evSubject(a.series, a.subject), collector: SERIES[a.series].collector },
      period: { from: a.day_from, to: a.day_to }, observed: a.observed,
      expected: { median: a.expected.median, low: a.expected.low, high: a.expected.high },
      level: 'observed', confidence: 'confirmed', ruleId: `mi.detector.${a.method}`,
      refs: [{ table: 'measurement_anomalies', id: a.id }] });
  }

  // Targets and their siblings, each once: siblings give steady/moved evidence, all of them give coverage gaps.
  const targets = new Map<string, SeriesKey>();
  for (const a of anomalies) targets.set(targetKey(a.series, a.subject), a.series);
  const seen = new Set<string>();
  for (const a of anomalies) {
    for (const sib of SIBLINGS[a.series]) {
      const subject = siblingSubject(sib, a);
      const key = targetKey(sib, subject);
      if (!targets.has(key)) targets.set(key, sib);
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

  const gaps = new Map<Collector, { from: string; to: string }>();
  for (const [key, s] of targets) {
    for (const p of input.series.get(key) ?? []) {
      if (p.day < minFrom || p.day > maxTo || p.coverage === 'measured') continue;
      const c = SERIES[s].collector;
      const g = gaps.get(c);
      gaps.set(c, g ? { from: p.day < g.from ? p.day : g.from, to: p.day > g.to ? p.day : g.to } : { from: p.day, to: p.day });
    }
  }
  for (const [collector, period] of gaps) {
    push({ kind: 'coverage_gap', source: 'get_measurement_series', subject: { collector }, period, observed: null,
      level: 'observed', confidence: 'suspected', ruleId: 'mi.coverage.gap' });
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
    const direct = al.table === 'uptime_alerts' && DIRECT_UPTIME.has(al.kind);
    push({ kind: 'existing_alert', source: al.table,
      subject: { value: al.kind, ...(direct && al.kind === 'snippet_missing' ? { collector: 'tracker' as const } : {}) },
      period: { from: al.opened_day, to: end }, level: 'observed',
      confidence: direct ? 'confirmed' : 'suspected', ruleId: direct ? `uptime.${al.kind}` : 'mi.alert.overlap',
      refs: [{ table: al.table, id: al.id }], ...(direct ? { direct: true } : {}) });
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
// Incident rules (spec §9.1, §9.2, §10): which open incident an anomaly joins (time window AND a relation, never time
// alone), which quality periods a diagnosis writes (confirmed_fault only with direct evidence), and when an incident is
// over (its anomalies and its attached alerts). Pure.
import type { Collector, DiagnosticEvidence } from './evidence.ts';
import { isDiagnosticEvidence } from './evidence.ts';
import type { Diagnosis, Headline, Hypothesis, Support } from './diagnosis.ts';
import { SUPPORT } from './diagnosis.ts';
import type { SeriesKey } from './series.ts';
import { SERIES } from './series.ts';
import type { AlertRow, AnomalyRow, Subject } from './collect.ts';
import { SIBLINGS, refKeys, siblingSubject, targetKey } from './collect.ts';
import { addDays } from '../site-time.ts';

export interface CurrentDiagnosis {
  id: string;
  seq: number;
  rules_version: string;
  headline: Headline;
  hypotheses: Hypothesis[];
  evidence: DiagnosticEvidence[];
}
export interface IncidentRow {
  id: string;
  day_from: string;
  day_to: string;
  status: 'open' | 'resolved';
  headline_cause: Headline;
  headline_support: Support;
  immediate: boolean;
  current: CurrentDiagnosis | null;
}
export interface QualityPeriodInput {
  series: SeriesKey | 'all';
  subject: Subject;
  day_from: string;
  day_to: string;
  status: 'partial' | 'suspected_fault' | 'confirmed_fault';
  basis: 'diagnosis' | 'coverage';
}
export interface GroupContext { anomalies: Map<string, AnomalyRow[]>; evidence: Map<string, DiagnosticEvidence[]> }

// Site-wide alerts attach to every overlapping incident, so sharing one says nothing about a common cause.
const GROUP_REF_SKIP = new Set(['measurement_anomalies', 'uptime_alerts', 'pipeline_alerts']);
// A switch of these is a method change for every series that day (§10 basis 'coverage').
const PARTIAL_SETTINGS = new Set(['timezone', 'tracking_mode', 'aggregate_measurement']);

const gapCollectors = (ev: DiagnosticEvidence[]): Set<Collector> =>
  new Set(ev.filter((e) => e.kind === 'coverage_gap' && e.subject.collector).map((e) => e.subject.collector as Collector));

function direction(ev: DiagnosticEvidence[]): number {
  const a = ev.find((e) => e.kind === 'series_anomaly' && typeof e.observed === 'number' && e.expected);
  return a ? Math.sign((a.observed as number) - a.expected!.median) : 0;
}

function concentrations(ev: DiagnosticEvidence[]): Set<string> {
  const dir = direction(ev);
  if (dir === 0) return new Set();
  return new Set(ev.filter((e) => e.kind === 'breakdown_concentration')
    .map((e) => `${e.subject.dimension ?? ''}|${e.subject.value ?? ''}|${dir}`));
}

/** b is one of a's siblings (same form/goal where the sibling is per form/goal). */
const isSibling = (a: AnomalyRow, b: AnomalyRow) =>
  SIBLINGS[a.series].includes(b.series) && targetKey(b.series, siblingSubject(b.series, a)) === targetKey(b.series, b.subject);

/** §9.1: within ±1 day of the incident AND at least one relation. `evidence` = the anomaly's own evidence. */
export function related(inc: IncidentRow, anomaly: AnomalyRow, evidence: DiagnosticEvidence[], ctx: GroupContext): boolean {
  if (anomaly.day_from > addDays(inc.day_to, 1) || anomaly.day_to < addDays(inc.day_from, -1)) return false;
  const members = ctx.anomalies.get(inc.id) ?? [];
  const incEvidence = ctx.evidence.get(inc.id) ?? inc.current?.evidence ?? [];

  const key = targetKey(anomaly.series, anomaly.subject);
  if (members.some((m) => targetKey(m.series, m.subject) === key)) return true;
  if (members.some((m) => isSibling(anomaly, m) || isSibling(m, anomaly))) return true;

  const collector = SERIES[anomaly.series].collector;
  const gaps = new Set([...gapCollectors(evidence), ...gapCollectors(incEvidence)]);
  if (gaps.has(collector) && members.some((m) => SERIES[m.series].collector === collector)) return true;

  const theirs = refKeys(incEvidence);
  for (const k of refKeys(evidence)) {
    if (!GROUP_REF_SKIP.has(k.slice(0, k.indexOf(':'))) && theirs.has(k)) return true;
  }

  const mine = concentrations(evidence);
  const other = concentrations(incEvidence);
  return [...mine].some((k) => other.has(k));
}

/** The oldest open incident the anomaly relates to; `open` is ordered oldest first. */
export function chooseIncident(open: IncidentRow[], anomaly: AnomalyRow, evidence: DiagnosticEvidence[],
  ctx: GroupContext): IncidentRow | null {
  return open.find((i) => i.status === 'open' && related(i, anomaly, evidence, ctx)) ?? null;
}

/**
 * Quality periods for an incident (§10). A measurement fault of at least moderate support marks every anomaly
 * suspected_fault, or confirmed_fault when a valid direct evidence item exists (DIRECT_EVIDENCE_RULES). A time zone,
 * tracking mode or aggregate measurement switch marks its own day partial for every series.
 */
export function qualityRows(d: Diagnosis, evidence: DiagnosticEvidence[], anomalies: AnomalyRow[]): QualityPeriodInput[] {
  const rows: QualityPeriodInput[] = [];
  const fault = d.hypotheses.find((h) => h.cause === 'measurement_fault');
  if (fault && SUPPORT.indexOf(fault.support) >= 2) {
    const confirmed = evidence.some((e) => e.direct === true && isDiagnosticEvidence(e));
    for (const a of anomalies) {
      rows.push({ series: a.series, subject: { ...a.subject }, day_from: a.day_from, day_to: a.day_to,
        status: confirmed ? 'confirmed_fault' : 'suspected_fault', basis: 'diagnosis' });
    }
  }
  const days = new Set<string>();
  for (const e of evidence) {
    if (e.kind !== 'setting_change' || !PARTIAL_SETTINGS.has(e.subject.value ?? '') || days.has(e.period.from)) continue;
    days.add(e.period.from);
    rows.push({ series: 'all', subject: {}, day_from: e.period.from, day_to: e.period.from, status: 'partial', basis: 'coverage' });
  }
  return rows;
}

/** §9.2: over when every anomaly is resolved and every attached alert was resolved by `asOf` (the evaluated day). */
export const incidentResolved = (anomalies: AnomalyRow[], attachedAlerts: AlertRow[], asOf: string): boolean =>
  anomalies.length > 0 && anomalies.every((a) => a.status === 'resolved')
  && attachedAlerts.every((al) => al.resolved_day !== null && al.resolved_day <= asOf);
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `node --test tests/foundation/mi-collect.test.mjs tests/foundation/mi-confirmed-fault.test.mjs`
Expected: PASS (15 + 4 tests).

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/measurement-intel/collect.ts supabase/functions/_shared/measurement-intel/incidents.ts tests/foundation/mi-collect.test.mjs tests/foundation/mi-confirmed-fault.test.mjs
git commit -m "feat(mi): evidence collection, grouping relations and direct-evidence quality rule"
```

---

### Task 5: One site day over a store, with the run contract

**Files:**
- Create: `supabase/functions/_shared/measurement-intel/run.ts`
- Create: `supabase/functions/_shared/measurement-intel/memory-store.ts`
- Test: `tests/foundation/mi-run.test.mjs`

**Interfaces:**
- Consumes:
  - from Task 1: `THRESHOLDS`, `SETTLE_HOURS`, `DETECTOR_VERSION`, `DIAGNOSIS_RULES_VERSION`, `Verdict`;
  - from Task 2: `stepSeries`;
  - from Task 3: `diagnose`, `diagnosisKey`, `headlineSupport`, `isImmediate`, `Headline`, `Hypothesis`, `Support`;
  - from Task 4: `collectEvidence`, `refKeys`, `targetKey`, `AnomalyRow`, `ChangeRow`, `AlertRow`, `BotDay`, `Subject`, `chooseIncident`, `qualityRows`, `incidentResolved`, `IncidentRow`, `CurrentDiagnosis`, `QualityPeriodInput`, `GroupContext`;
  - `SERIES`, `SERIES_KEYS`, `MATERIAL_SETTINGS`, `seriesForChange`, `SeriesKey`, `SeriesPoint`;
  - `EVIDENCE_SCHEMA_VERSION`, `DiagnosticEvidence`;
  - `addDays`, `todayInZone`, `zonedMidnightUtc`.
- Produces (`run.ts`):
  - `interface Claim { run_id: string; attempts: number; site_id: string; day: string; timezone: string; goal_ids: string[] }`. `goal_ids` = the `id` of each entry in `sites.conversion_goals`.
  - `class SeriesError extends Error { code: string }` — `new SeriesError(code, message)`; a store throws it when `get_measurement_series` refuses one target (22023).
  - `class StaleRunError extends Error` — `new StaleRunError(runId)`; `applySiteDay` throws it when the run is no longer `running` with this attempt.
  - `interface AnomalyWrite extends AnomalyRow { is_new: boolean; detector_version: string }`. On update only `day_to, observed, expected, score, p, tests_in_family, kind, status, incident_id` change.
  - `interface IncidentWrite { id; is_new: boolean; day_from; day_to; status: 'open' | 'resolved'; headline_cause: Headline; headline_support: Support; immediate: boolean; current_diagnosis_id: string | null }`.
  - `interface DiagnosisWrite { id; incident_id; seq: number; detector_version; rules_version; evidence_schema_version: number; headline_cause: Headline; hypotheses: Hypothesis[]; evidence: DiagnosticEvidence[] }`.
  - `interface QualityWrite extends QualityPeriodInput { incident_id: string }`.
  - `interface RunCounts { series; skipped; opened; extended; resolved; incidentsOpened; incidentsResolved; diagnoses }` (all numbers).
  - `interface ApplyPayload { anomalies: AnomalyWrite[]; incidents: IncidentWrite[]; diagnoses: DiagnosisWrite[]; quality: { incident_ids: string[]; rows: QualityWrite[] }; counts: RunCounts }`. New rows carry client-generated UUIDs, so one RPC can insert anomalies, incidents and diagnoses with their foreign keys. `quality.incident_ids` = the incidents whose diagnosis-based and coverage rows are replaced.
  - `interface Store` (all async):
    - run contract: `recoverStaleRuns() → number`; `claimSiteDays(limit) → Claim[]`; `applySiteDay(claim, payload)` (throws `StaleRunError`); `failRun(claim, error)`;
    - reads: `series(siteId, key: SeriesKey, from, to, subject: Subject | null) → SeriesPoint[]` (throws `SeriesError`); `topForms(siteId, from, to, limit) → string[]`;
    - `excludedDays(siteId, key, subject, from, to) → Set<string>`: days of non-partial quality periods (`all` or this target) and of this target's earlier anomalies;
    - `openAnomalies(siteId) → AnomalyRow[]`; `openIncidents(siteId) → IncidentRow[]` (oldest first, `current` filled); `incidentAnomalies(incidentIds: string[]) → AnomalyRow[]`;
    - `changes(siteId, from, to, timezone) → ChangeRow[]`; `alerts(siteId, from, to, timezone) → AlertRow[]`; `botDays(siteId, from, to) → BotDay[]`.
  - `DETECTOR_SETTLE_HOURS` = the largest `SETTLE_HOURS` over the collectors in `SERIES` (3 in PR 2; the SQL claim uses the same number, Task 6 test).
  - `claimWindow(now: Date, timezone: string): string[]` — the up to `catchUpDays` latest settled site days, oldest first; never today.
  - `rebaselineDay(changes: ChangeRow[], series: SeriesKey, day: string): string | null`.
  - `evaluateSiteDay(store: Store, claim: Claim, newId?: () => string): Promise<ApplyPayload>` (pure apart from store reads).
  - `interface RunSummary extends RunCounts { days: number; failed: number; stale: number; recovered: number }`.
  - `runOnce(store: Store, opts?: { limit?: number; deadlineMs?: number; clock?: () => number }): Promise<RunSummary>`.
- Produces (`memory-store.ts`):
  - `class MemoryStore implements Store`, `new MemoryStore({ site?, now?, series?: Record<targetKey, SeriesPoint[]>, forms?, changes?, alerts?, botDays?, unknownGoals? })`.
  - One site (default `{ id: 'site-1', timezone: 'UTC', goal_ids: [] }`). `now: Date` is a public field that tests and the backtest move forward.
  - Public state: `runs: RunRow[]`, `anomalies` (rows + `detector_version`, `visible_to_owner`, `run_id`), `incidents` (IncidentWrite fields without `is_new`, + `visible_to_owner`, `run_id`), `diagnoses: DiagnosisWrite[]`, `quality: Map<incidentId, QualityWrite[]>`, `alertsList`, `seriesCalls`.
  - `interface RunRow { id; day; attempts; status: 'running' | 'ok' | 'failed' | 'superseded'; claimed_at: number; detector_version; rules_version; error: string | null; counts: RunCounts | null }`.

Run contract (spec §7.4), the same in `MemoryStore` and in SQL (Task 6):
- `recoverStaleRuns`. A `running` run claimed more than `staleRunMinutes` ago becomes:
  - `superseded` when its versions differ from the current ones;
  - `failed` when it has had `maxAttempts` attempts.
- `claimSiteDays(limit)`, per site, at most one claim:
  1. A stale `running` run of the current versions with attempts < `maxAttempts` is re-claimed: `attempts + 1`, `claimed_at = now`.
  2. Otherwise, a site with no `running` run gets its first day in `claimWindow(now, tz)` that has no `ok`/`failed` run of the current versions. That gives a new `running` run with attempts 1.
  - A day after an unfinished day is never claimed: the site holds one run at a time, and days are taken oldest first.
- `applySiteDay(claim, payload)` writes everything of the site day and marks the run `ok` with its counts. It raises `StaleRunError` and writes nothing when the run is not `running` with `claim.attempts`.
- `failRun(claim, error)` records `error` (≤ 200 chars).
  - At `maxAttempts` the run is `failed`.
  - Before that, the run is made stale at once, so the next claim retries it.
- `runOnce` calls `recoverStaleRuns` once, then claims, evaluates and applies in a loop until there is no claim or `deadlineMs` has passed. A `StaleRunError` counts as `stale`; any other error is passed to `failRun` and counted as `failed`.

`evaluateSiteDay(store, claim)` for site day `d` (spec §7.3, §8.1, §9):
1. **Targets.**
   - The six site series with no subject, plus `goal_conversions` for all goals.
   - The top 10 forms of the 28 days ending on `d` × the three form series.
   - Up to 10 goals × `goal_conversions`.
   - Each series is read over `[d − 91, d]`. A `SeriesError` skips that target (`skipped`).
   - m = the number of loaded targets = the family size for every verdict of the day.
2. **Per target.** Run `stepSeries` with:
   - the store's excluded days plus the open anomaly's days;
   - `rate`;
   - `testsInFamily: m`;
   - `rebaselineFrom: rebaselineDay(changes, series, d)` (the latest `MATERIAL_SETTINGS` change on or before `d` that maps to the series).

   The outcomes:
   - Open → a new row with `day_from = d − windowDays + 1`, `p`, `tests_in_family = m`.
   - Extend → latest `day_to`/observed/expected/score/p/kind.
   - Resolve → `status = 'resolved'`.
3. **Grouping.**
   - Each new anomaly joins `chooseIncident(openIncidents, …)` with its own evidence, or else a new incident.
   - An incident created earlier in the same day is a candidate for the next anomaly, with the evidence it has gathered so far.
4. **Touched incidents.** An incident is touched when one of its anomalies changed, or when it is open and its current diagnosis has an older `rules_version`. For each touched incident:
   - `collectEvidence` → `diagnose`.
   - A `DiagnosisWrite` (seq + 1) is appended only when `diagnosisKey` differs from the current diagnosis.
   - span = its anomalies;
   - `immediate` is sticky;
   - `resolved` = `incidentResolved(anomalies, attached alerts, d)`;
   - its quality rows are replaced.
5. Nothing is written by `evaluateSiteDay`; the payload is applied by the store, atomically.

- [ ] **Step 1: Write the failing test**

`tests/foundation/mi-run.test.mjs`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../../supabase/functions/_shared/site-time.ts';
import { claimWindow, evaluateSiteDay, rebaselineDay, runOnce, StaleRunError, DETECTOR_SETTLE_HOURS }
  from '../../supabase/functions/_shared/measurement-intel/run.ts';
import { MemoryStore } from '../../supabase/functions/_shared/measurement-intel/memory-store.ts';
import { targetKey } from '../../supabase/functions/_shared/measurement-intel/collect.ts';

const DAY0 = '2026-06-01';
const dayN = (i) => addDays(DAY0, i);
const pts = (values) => values.map((v, i) => ({ day: dayN(i), value: v, denominator: null,
  coverage: v === null ? 'not_measured' : 'measured' }));
const flat = (n, v) => Array.from({ length: n }, () => v);
/** 04:00 UTC on day i: day i−1 has ended and settled (3 h), day i is today. */
const at = (i) => new Date(`${dayN(i)}T04:00:00Z`);
const snapshot = (s) => JSON.stringify([s.runs, s.anomalies, s.incidents, s.diagnoses, [...s.quality]]);
const FORM_KEYS = { starts: targetKey('form_starts', { form_id: 'f1' }), completions: targetKey('form_completions', { form_id: 'f1' }) };

// Form f1: 100 starts and 40 completions a day; completions are 0 on days 100–101, then recover.
function formStore(extra = {}) {
  return new MemoryStore({
    now: at(101),
    forms: ['f1'],
    series: {
      [FORM_KEYS.starts]: pts(flat(110, 100)),
      [FORM_KEYS.completions]: pts([...flat(100, 40), 0, 0, ...flat(8, 40)]),
    },
    ...extra,
  });
}
async function runTo(store, i) { store.now = at(i); return runOnce(store); }

test('claimWindow: three settled days, never today; settle hours apply', () => {
  assert.equal(DETECTOR_SETTLE_HOURS, 3);
  assert.deepEqual(claimWindow(at(110), 'UTC'), [dayN(107), dayN(108), dayN(109)]);
  assert.deepEqual(claimWindow(new Date(`${dayN(110)}T02:00:00Z`), 'UTC'), [dayN(106), dayN(107), dayN(108)],
    'day 109 ended 2 h ago: not settled');
  assert.deepEqual(claimWindow(new Date(`${dayN(110)}T02:00:00Z`), 'Asia/Tokyo'), [dayN(107), dayN(108), dayN(109)],
    'in Tokyo it is 11:00 on day 110');
});

test('rebaselineDay: the latest material change that maps to the series', () => {
  const ch = (i, setting) => ({ changed_at: `${dayN(i)}T09:00:00+00:00`, day: dayN(i), kind: 'setting', setting, source: 'site_change_log' });
  const changes = [ch(40, 'tracking_mode'), ch(50, 'consent_cmp'), ch(55, 'anonymize_ip'), ch(70, 'tracking_mode')];
  assert.equal(rebaselineDay(changes, 'sessions', dayN(60)), dayN(50));
  assert.equal(rebaselineDay(changes, 'server_hits', dayN(60)), null);
  assert.equal(rebaselineDay(changes, 'sessions', dayN(80)), dayN(70));
});

test('an unknown goal is skipped and every day still applies', async () => {
  const store = new MemoryStore({ now: at(50), site: { id: 'site-1', timezone: 'UTC', goal_ids: ['g-gone'] }, unknownGoals: ['g-gone'] });
  const s = await runOnce(store);
  assert.equal(s.days, 3);
  assert.equal(s.skipped, 3);
  assert.deepEqual(store.runs.map((r) => [r.day, r.status]), [[dayN(47), 'ok'], [dayN(48), 'ok'], [dayN(49), 'ok']]);
});

test('form completions at 0 while starts hold: measurement fault, suspected without direct evidence', async () => {
  const store = formStore();
  const s = await runOnce(store);                                       // days 98, 99, 100
  assert.equal(s.days, 3);
  assert.equal(s.opened, 1);
  assert.equal(s.incidentsOpened, 1);
  const [a] = store.anomalies;
  assert.equal(a.series, 'form_completions');
  assert.deepEqual(a.subject, { form_id: 'f1' });
  assert.equal(a.detector_version, 'mi-detector-2');
  assert.equal(a.tests_in_family, 10, '6 site series + goal_conversions + 3 form series');
  assert.ok(a.p > 0 && a.p < 0.001);
  assert.equal(a.visible_to_owner, false);
  const [inc] = store.incidents;
  assert.equal(inc.headline_cause, 'measurement_fault');
  assert.equal(inc.visible_to_owner, false);
  assert.equal(store.diagnoses.length, 1);
  assert.equal(inc.current_diagnosis_id, store.diagnoses[0].id);
  assert.ok(store.diagnoses[0].evidence.some((e) => e.kind === 'sibling_signal_steady'));
  assert.deepEqual(store.quality.get(inc.id), [{ series: 'form_completions', subject: { form_id: 'f1' },
    day_from: dayN(100), day_to: dayN(100), status: 'suspected_fault', basis: 'diagnosis', incident_id: inc.id }]);

  await runTo(store, 102);                                              // day 101: still 0
  assert.equal(store.anomalies[0].day_to, dayN(101));
  assert.equal(store.quality.get(inc.id)[0].status, 'suspected_fault', 'two measured zeros are still statistics');
});

test('an uptime down alert confirms the fault and makes the incident immediate; immediate stays', async () => {
  const store = formStore({ alerts: [{ table: 'uptime_alerts', id: 'u1', kind: 'down', subject: null,
    opened_day: dayN(100), resolved_day: null }] });
  await runOnce(store);
  const [inc] = store.incidents;
  assert.equal(inc.immediate, true);
  assert.equal(store.quality.get(inc.id)[0].status, 'confirmed_fault');
  store.alertsList = [];
  await runTo(store, 102);
  assert.equal(store.incidents[0].immediate, true);
});

test('an ok rerun is a no-op: nothing claimed, nothing written', async () => {
  const store = formStore();
  await runOnce(store);
  const before = snapshot(store);
  const calls = store.seriesCalls;
  const s = await runOnce(store);
  assert.equal(s.days, 0);
  assert.equal(store.seriesCalls, calls);
  assert.equal(snapshot(store), before);
});

test('two ok days resolve the anomaly and the incident; quality rows stay', async () => {
  const store = formStore();
  for (const i of [101, 102, 103]) await runTo(store, i);
  assert.equal(store.anomalies[0].status, 'open', 'one ok day (102) is not enough');
  const s = await runTo(store, 104);                                    // day 103: second ok day
  assert.equal(s.resolved, 1);
  assert.equal(s.incidentsResolved, 1);
  assert.equal(store.anomalies[0].status, 'resolved');
  assert.equal(store.incidents[0].status, 'resolved');
  assert.equal(store.quality.get(store.incidents[0].id).length, 1);
});

test('a diagnosis is appended only when it changes, and on a rules change only for open incidents', async () => {
  const build = async () => { const s = formStore(); await runTo(s, 101); await runTo(s, 102); return s; };
  const plain = await build();
  assert.deepEqual(plain.diagnoses.map((d) => d.seq), [1, 2], 'day 101 extended the period');
  await runTo(plain, 103);                                              // day 102: one ok day, nothing touched
  assert.deepEqual(plain.diagnoses.map((d) => d.seq), [1, 2]);

  const bumped = await build();
  bumped.diagnoses[1].rules_version = 'mi-diagnosis-1';
  bumped.incidents.push({ id: 'old', day_from: dayN(10), day_to: dayN(12), status: 'resolved', headline_cause: 'unknown',
    headline_support: 'none', immediate: false, current_diagnosis_id: 'd-old', visible_to_owner: false, run_id: 'r-old' });
  bumped.diagnoses.push({ id: 'd-old', incident_id: 'old', seq: 1, detector_version: 'mi-detector-1',
    rules_version: 'mi-diagnosis-1', evidence_schema_version: 2, headline_cause: 'unknown', hypotheses: [], evidence: [] });
  await runTo(bumped, 103);
  const mine = bumped.diagnoses.filter((d) => d.incident_id === bumped.incidents[0].id);
  assert.deepEqual(mine.map((d) => [d.seq, d.rules_version]),
    [[1, 'mi-diagnosis-2'], [2, 'mi-diagnosis-1'], [3, 'mi-diagnosis-2']]);
  assert.equal(bumped.incidents[0].current_diagnosis_id, mine[2].id);
  assert.equal(bumped.diagnoses.filter((d) => d.incident_id === 'old').length, 1, 'resolved incident untouched');
});

test('MemoryStore refuses an apply from an old attempt', async () => {
  const store = new MemoryStore({ now: at(50) });
  const [c1] = await store.claimSiteDays(5);
  assert.equal(c1.attempts, 1);
  assert.deepEqual(await store.claimSiteDays(5), [], 'one running run per site');
  store.now = new Date(at(50).getTime() + 16 * 60_000);
  const [c2] = await store.claimSiteDays(5);
  assert.equal(c2.run_id, c1.run_id);
  assert.equal(c2.attempts, 2);
  const payload = await evaluateSiteDay(store, c1);
  const before = snapshot(store);
  await assert.rejects(store.applySiteDay(c1, payload), StaleRunError);
  assert.equal(snapshot(store), before, 'nothing written');
  await store.applySiteDay(c2, payload);
  assert.equal(store.runs[0].status, 'ok');
  await assert.rejects(store.applySiteDay(c2, payload), StaleRunError, 'an ok run takes no second apply');
});

test('recoverStaleRuns fails a run that went stale on its last attempt', async () => {
  const store = new MemoryStore({ now: at(50) });
  await store.claimSiteDays(1);
  store.runs[0].attempts = 3;
  store.now = new Date(at(50).getTime() + 16 * 60_000);
  assert.equal(await store.recoverStaleRuns(), 1);
  assert.equal(store.runs[0].status, 'failed');
  const [next] = await store.claimSiteDays(1);
  assert.equal(next.day, dayN(48), 'a failed day does not block the next one');
});

test('catch-up stops at 3 days and at today', async () => {
  const store = new MemoryStore({ now: at(110) });
  const s = await runOnce(store);
  assert.equal(s.days, 3);
  assert.deepEqual(store.runs.map((r) => r.day), [dayN(107), dayN(108), dayN(109)]);
});

test('an evaluation error is retried, then the day fails and the next day follows', async () => {
  class Broken extends MemoryStore { async series() { throw new Error('boom'); } }
  const store = new Broken({ now: at(50) });
  const s = await runOnce(store);
  assert.equal(s.failed, 9, '3 days × 3 attempts');
  assert.equal(s.days, 0);
  assert.deepEqual(store.runs.map((r) => [r.day, r.status, r.attempts, r.error]),
    [47, 48, 49].map((i) => [dayN(i), 'failed', 3, 'boom']));
  assert.equal(store.anomalies.length, 0, 'a failed day writes nothing');
});

test('a tracking mode change: configuration change inside the window, silent after', async () => {
  const store = new MemoryStore({
    now: at(101),
    series: { [targetKey('sessions')]: pts([...flat(100, 200), ...flat(30, 100)]) },
    changes: [{ changed_at: `${dayN(100)}T09:00:00+00:00`, day: dayN(100), kind: 'setting', setting: 'tracking_mode',
      source: 'site_change_log' }],
  });
  for (let i = 101; i <= 124; i++) await runTo(store, i);
  assert.equal(store.anomalies.length, 1, 'no second anomaly after the transition window');
  const [a] = store.anomalies;
  assert.deepEqual([a.series, a.day_from, a.day_to], ['sessions', dayN(100), dayN(106)]);
  assert.equal(a.status, 'resolved', 'two ok days once 14 new-method days exist');
  assert.equal(store.incidents[0].headline_cause, 'configuration_change');
  assert.deepEqual(store.quality.get(store.incidents[0].id).map((q) => [q.series, q.status, q.day_from]),
    [['all', 'partial', dayN(100)]], 'no fault row');
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/foundation/mi-run.test.mjs`
Expected: FAIL with `Cannot find module …/run.ts`.

- [ ] **Step 3: Write `run.ts`**

```ts
// One site day of the detector (spec §7.3, §7.4, §8.1, §9): per-target open/extend/resolve, grouping into incidents,
// an appended diagnosis when it changed, quality periods — returned as ONE payload that the store applies atomically
// under the run contract. All I/O goes through `Store`, so the Edge Function, the tests and the backtest run the same
// code. Shadow mode: nothing here sends, notifies or calls an AI.
import type { SeriesKey, SeriesPoint } from './series.ts';
import { MATERIAL_SETTINGS, SERIES, SERIES_KEYS, seriesForChange } from './series.ts';
import type { DiagnosticEvidence } from './evidence.ts';
import { EVIDENCE_SCHEMA_VERSION } from './evidence.ts';
import type { Verdict } from './baseline.ts';
import { stepSeries } from './detect.ts';
import type { Headline, Hypothesis, Support } from './diagnosis.ts';
import { diagnose, diagnosisKey, headlineSupport, isImmediate } from './diagnosis.ts';
import type { AlertRow, AnomalyRow, BotDay, ChangeRow, Subject } from './collect.ts';
import { collectEvidence, refKeys, targetKey } from './collect.ts';
import type { GroupContext, IncidentRow, QualityPeriodInput } from './incidents.ts';
import { chooseIncident, incidentResolved, qualityRows } from './incidents.ts';
import { DETECTOR_VERSION, DIAGNOSIS_RULES_VERSION, SETTLE_HOURS, THRESHOLDS as T } from './thresholds.ts';
import { addDays, todayInZone, zonedMidnightUtc } from '../site-time.ts';

export interface Claim { run_id: string; attempts: number; site_id: string; day: string; timezone: string; goal_ids: string[] }

export class SeriesError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'SeriesError';
    this.code = code;
  }
}

export class StaleRunError extends Error {
  constructor(runId: string) {
    super(`run ${runId} is no longer running with this attempt`);
    this.name = 'StaleRunError';
  }
}

export interface AnomalyWrite extends AnomalyRow { is_new: boolean; detector_version: string }
export interface IncidentWrite {
  id: string;
  is_new: boolean;
  day_from: string;
  day_to: string;
  status: 'open' | 'resolved';
  headline_cause: Headline;
  headline_support: Support;
  immediate: boolean;
  current_diagnosis_id: string | null;
}
export interface DiagnosisWrite {
  id: string;
  incident_id: string;
  seq: number;
  detector_version: string;
  rules_version: string;
  evidence_schema_version: number;
  headline_cause: Headline;
  hypotheses: Hypothesis[];
  evidence: DiagnosticEvidence[];
}
export interface QualityWrite extends QualityPeriodInput { incident_id: string }
export interface RunCounts {
  series: number;
  skipped: number;
  opened: number;
  extended: number;
  resolved: number;
  incidentsOpened: number;
  incidentsResolved: number;
  diagnoses: number;
}
export interface ApplyPayload {
  anomalies: AnomalyWrite[];
  incidents: IncidentWrite[];
  diagnoses: DiagnosisWrite[];
  quality: { incident_ids: string[]; rows: QualityWrite[] };
  counts: RunCounts;
}

export interface Store {
  recoverStaleRuns(): Promise<number>;
  claimSiteDays(limit: number): Promise<Claim[]>;
  applySiteDay(claim: Claim, payload: ApplyPayload): Promise<void>;
  failRun(claim: Claim, error: string): Promise<void>;
  series(siteId: string, key: SeriesKey, from: string, to: string, subject: Subject | null): Promise<SeriesPoint[]>;
  topForms(siteId: string, from: string, to: string, limit: number): Promise<string[]>;
  excludedDays(siteId: string, key: SeriesKey, subject: Subject, from: string, to: string): Promise<Set<string>>;
  openAnomalies(siteId: string): Promise<AnomalyRow[]>;
  openIncidents(siteId: string): Promise<IncidentRow[]>;
  incidentAnomalies(incidentIds: string[]): Promise<AnomalyRow[]>;
  changes(siteId: string, from: string, to: string, timezone: string): Promise<ChangeRow[]>;
  alerts(siteId: string, from: string, to: string, timezone: string): Promise<AlertRow[]>;
  botDays(siteId: string, from: string, to: string): Promise<BotDay[]>;
}

/** Hours after a local day ends before the detector may read it: the slowest collector it reads (§7.3 step 8). */
export const DETECTOR_SETTLE_HOURS = Math.max(...SERIES_KEYS.map((k) => SETTLE_HOURS[SERIES[k].collector]));

/** The latest catchUpDays settled site days, oldest first. Today is never settled. */
export function claimWindow(now: Date, timezone: string): string[] {
  const today = todayInZone(timezone, now);
  let last = addDays(today, -1);
  if (zonedMidnightUtc(today, timezone).getTime() + DETECTOR_SETTLE_HOURS * 3_600_000 > now.getTime()) last = addDays(today, -2);
  return Array.from({ length: T.catchUpDays }, (_, i) => addDays(last, i - T.catchUpDays + 1));
}

/** Day c of the latest MATERIAL_SETTINGS change on or before `day` that can move `series` (re-baseline, §7.3). */
export function rebaselineDay(changes: ChangeRow[], series: SeriesKey, day: string): string | null {
  let c: string | null = null;
  for (const ch of changes) {
    if (ch.day > day || !(MATERIAL_SETTINGS as readonly string[]).includes(ch.setting)) continue;
    if (!seriesForChange(ch.setting).includes(series)) continue;
    if (c === null || ch.day > c) c = ch.day;
  }
  return c;
}

const FORM_SERIES: SeriesKey[] = ['form_starts', 'form_completions', 'form_completion_rate'];
const SITE_SERIES: SeriesKey[] = SERIES_KEYS.filter((k) => SERIES[k].subject === null);
const hasSubject = (s: Subject) => !!(s.form_id || s.goal_id);
const zero = (): RunCounts =>
  ({ series: 0, skipped: 0, opened: 0, extended: 0, resolved: 0, incidentsOpened: 0, incidentsResolved: 0, diagnoses: 0 });

function band(v: Verdict) {
  const e = v.expected ?? { median: 0, low: 0, high: 0 };
  return { median: e.median, low: e.low, high: e.high };
}

function addDaysOf(from: string, to: string, into: Set<string>) {
  for (let d = from; d <= to; d = addDays(d, 1)) into.add(d);
}

export async function evaluateSiteDay(store: Store, claim: Claim,
  newId: () => string = () => crypto.randomUUID()): Promise<ApplyPayload> {
  const { site_id: site, day, timezone } = claim;
  const counts = zero();
  const from = addDays(day, -T.historyDays);

  const forms = await store.topForms(site, addDays(day, -(T.topFormsDays - 1)), day, T.maxSubjects);
  const targets: { series: SeriesKey; subject: Subject }[] = [
    ...SITE_SERIES.map((series) => ({ series, subject: {} })),
    { series: 'goal_conversions', subject: {} },
    ...forms.flatMap((form_id) => FORM_SERIES.map((series) => ({ series, subject: { form_id } }))),
    ...claim.goal_ids.slice(0, T.maxSubjects).map((goal_id) => ({ series: 'goal_conversions' as SeriesKey, subject: { goal_id } })),
  ];
  const series = new Map<string, SeriesPoint[]>();
  const loaded: typeof targets = [];
  for (const t of targets) {
    try {
      series.set(targetKey(t.series, t.subject), await store.series(site, t.series, from, day, hasSubject(t.subject) ? t.subject : null));
      loaded.push(t);
    } catch (e) {
      if (e instanceof SeriesError) { counts.skipped++; continue; }
      throw e;
    }
  }
  counts.series = loaded.length;
  const m = loaded.length;

  const [changes, alerts, botDays, openAnomalies, incidents] = await Promise.all([
    store.changes(site, from, day, timezone),
    store.alerts(site, from, day, timezone),
    store.botDays(site, from, day),
    store.openAnomalies(site),
    store.openIncidents(site),
  ]);

  // 1. Detector: one step per target.
  const writes = new Map<string, AnomalyWrite>();
  const openByKey = new Map(openAnomalies.map((a) => [targetKey(a.series, a.subject), a]));
  for (const t of loaded) {
    const key = targetKey(t.series, t.subject);
    const cur = openByKey.get(key) ?? null;
    const excluded = await store.excludedDays(site, t.series, t.subject, from, day);
    if (cur) addDaysOf(cur.day_from, cur.day_to, excluded);
    const { action, verdict } = stepSeries(series.get(key) ?? [], day, cur, excluded,
      { rate: SERIES[t.series].rate, testsInFamily: m, rebaselineFrom: rebaselineDay(changes, t.series, day) });
    if (action === 'open') {
      const row: AnomalyWrite = { id: newId(), is_new: true, series: t.series, subject: { ...t.subject },
        kind: verdict.kind ?? 'drop', method: verdict.method ?? 'daily',
        day_from: addDays(day, 1 - (verdict.windowDays ?? 1)), day_to: day, observed: verdict.observed ?? 0,
        expected: band(verdict), score: verdict.score ?? 0, p: verdict.p, tests_in_family: m,
        status: 'open', incident_id: null, detector_version: DETECTOR_VERSION };
      writes.set(row.id, row);
      counts.opened++;
    } else if (action === 'extend' && cur) {
      writes.set(cur.id, { ...cur, is_new: false, detector_version: DETECTOR_VERSION, day_to: day,
        observed: verdict.observed ?? 0, expected: band(verdict), score: verdict.score ?? 0, p: verdict.p,
        tests_in_family: m, kind: verdict.kind ?? cur.kind });
      counts.extended++;
    } else if (action === 'resolve' && cur) {
      writes.set(cur.id, { ...cur, is_new: false, detector_version: DETECTOR_VERSION, status: 'resolved' });
      counts.resolved++;
    }
  }

  // 2. Grouping (§9.1). Context = each open incident's anomalies and the evidence seen so far.
  const byId = new Map(incidents.map((i) => [i.id, i]));
  const ctx: GroupContext = { anomalies: new Map(), evidence: new Map() };
  for (const i of incidents) {
    ctx.anomalies.set(i.id, []);
    ctx.evidence.set(i.id, [...(i.current?.evidence ?? [])]);
  }
  for (const a of await store.incidentAnomalies(incidents.map((i) => i.id))) {
    if (a.incident_id) ctx.anomalies.get(a.incident_id)?.push(a);
  }
  const put = (a: AnomalyRow) => {
    const list = ctx.anomalies.get(a.incident_id!)!;
    const k = list.findIndex((x) => x.id === a.id);
    if (k >= 0) list[k] = a; else list.push(a);
  };
  const touched = new Set<string>();
  const created = new Set<string>();
  for (const i of incidents) if (i.current && i.current.rules_version !== DIAGNOSIS_RULES_VERSION) touched.add(i.id);
  for (const a of writes.values()) {
    if (a.incident_id) {
      if (byId.has(a.incident_id)) { put(a); touched.add(a.incident_id); }
      continue;
    }
    const own = collectEvidence({ anomalies: [a], series, changes, alerts, botDays });
    let inc = chooseIncident(incidents, a, own, ctx);
    if (!inc) {
      inc = { id: newId(), day_from: a.day_from, day_to: a.day_to, status: 'open', headline_cause: 'unknown',
        headline_support: 'none', immediate: false, current: null };
      incidents.push(inc);
      byId.set(inc.id, inc);
      ctx.anomalies.set(inc.id, []);
      ctx.evidence.set(inc.id, []);
      created.add(inc.id);
      counts.incidentsOpened++;
    }
    if (a.day_from < inc.day_from) inc.day_from = a.day_from;
    if (a.day_to > inc.day_to) inc.day_to = a.day_to;
    a.incident_id = inc.id;
    put(a);
    ctx.evidence.get(inc.id)!.push(...own);
    touched.add(inc.id);
  }

  // 3. Diagnosis history, incident state and quality rows for every touched incident.
  const incidentWrites: IncidentWrite[] = [];
  const diagnoses: DiagnosisWrite[] = [];
  const quality: QualityWrite[] = [];
  for (const id of touched) {
    const inc = byId.get(id)!;
    const anomalies = ctx.anomalies.get(id)!;
    if (!anomalies.length) continue;
    const evidence = collectEvidence({ anomalies, series, changes, alerts, botDays });
    const d = diagnose(evidence);
    const cur = inc.current;
    let currentId = cur?.id ?? null;
    const changed = !cur || diagnosisKey({ ...d, evidence }) !== diagnosisKey({ headline: cur.headline,
      hypotheses: cur.hypotheses, evidence: cur.evidence, rulesVersion: cur.rules_version });
    if (changed) {
      currentId = newId();
      diagnoses.push({ id: currentId, incident_id: id, seq: (cur?.seq ?? 0) + 1, detector_version: DETECTOR_VERSION,
        rules_version: d.rulesVersion, evidence_schema_version: EVIDENCE_SCHEMA_VERSION, headline_cause: d.headline,
        hypotheses: d.hypotheses, evidence });
      counts.diagnoses++;
    }
    const refs = refKeys(evidence);
    const attached = alerts.filter((al) => refs.has(`${al.table}:${al.id}`));
    const resolved = incidentResolved(anomalies, attached, day);
    incidentWrites.push({ id, is_new: created.has(id),
      day_from: anomalies.reduce((x, a) => (a.day_from < x ? a.day_from : x), anomalies[0].day_from),
      day_to: anomalies.reduce((x, a) => (a.day_to > x ? a.day_to : x), anomalies[0].day_to),
      status: resolved ? 'resolved' : 'open', headline_cause: d.headline, headline_support: headlineSupport(d),
      immediate: inc.immediate || isImmediate(d, evidence), current_diagnosis_id: currentId });
    for (const r of qualityRows(d, evidence, anomalies)) quality.push({ ...r, incident_id: id });
    if (resolved) counts.incidentsResolved++;
  }

  return { anomalies: [...writes.values()], incidents: incidentWrites, diagnoses,
    quality: { incident_ids: incidentWrites.map((i) => i.id), rows: quality }, counts };
}

export interface RunSummary extends RunCounts { days: number; failed: number; stale: number; recovered: number }

/** recover → (claim → evaluate → apply)* until nothing is claimable or the deadline passed. */
export async function runOnce(store: Store,
  { limit = 25, deadlineMs = Infinity, clock = () => Date.now() }: { limit?: number; deadlineMs?: number; clock?: () => number } = {},
): Promise<RunSummary> {
  const sum: RunSummary = { ...zero(), days: 0, failed: 0, stale: 0, recovered: 0 };
  sum.recovered = await store.recoverStaleRuns();
  while (clock() < deadlineMs) {
    const claims = await store.claimSiteDays(limit);
    if (!claims.length) break;
    for (const c of claims) {
      try {
        const payload = await evaluateSiteDay(store, c);
        await store.applySiteDay(c, payload);
        sum.days++;
        for (const k of Object.keys(payload.counts) as (keyof RunCounts)[]) sum[k] += payload.counts[k];
      } catch (e) {
        if (e instanceof StaleRunError) { sum.stale++; continue; }
        sum.failed++;
        await store.failRun(c, String((e as Error)?.message ?? e).slice(0, 200));
      }
    }
  }
  return sum;
}
```

- [ ] **Step 4: Write `memory-store.ts`**

```ts
// In-memory Store for the tests and the backtest: one site, rows in arrays, the same run contract as the SQL RPCs
// (spec §7.4): one running run per site, stale re-claim with attempts + 1, failed after maxAttempts, days oldest first,
// an apply from an old attempt raises and writes nothing. An unknown goal throws SeriesError 22023.
import type { SeriesKey, SeriesPoint } from './series.ts';
import type { AlertRow, AnomalyRow, BotDay, ChangeRow, Subject } from './collect.ts';
import { targetKey } from './collect.ts';
import type { IncidentRow } from './incidents.ts';
import type { ApplyPayload, Claim, DiagnosisWrite, IncidentWrite, QualityWrite, RunCounts, Store } from './run.ts';
import { SeriesError, StaleRunError, claimWindow } from './run.ts';
import { DETECTOR_VERSION, DIAGNOSIS_RULES_VERSION, THRESHOLDS as T } from './thresholds.ts';
import { addDays } from '../site-time.ts';

export interface RunRow {
  id: string;
  day: string;
  attempts: number;
  status: 'running' | 'ok' | 'failed' | 'superseded';
  claimed_at: number;
  detector_version: string;
  rules_version: string;
  error: string | null;
  counts: RunCounts | null;
}
export type StoredAnomaly = AnomalyRow & { detector_version: string; visible_to_owner: boolean; run_id: string };
export type StoredIncident = Omit<IncidentWrite, 'is_new'> & { visible_to_owner: boolean; run_id: string };
export interface MemoryStoreInit {
  site?: { id: string; timezone: string; goal_ids: string[] };
  now?: Date;
  series?: Record<string, SeriesPoint[]>;   // targetKey → points
  forms?: string[];
  changes?: ChangeRow[];
  alerts?: AlertRow[];
  botDays?: BotDay[];
  unknownGoals?: string[];
}

const sameSubject = (a: Subject, b: Subject) => (a.form_id ?? '') === (b.form_id ?? '') && (a.goal_id ?? '') === (b.goal_id ?? '');
const clone = <X>(x: X): X => structuredClone(x);
const STALE_MS = T.staleRunMinutes * 60_000;
const ANOMALY_MUTABLE = ['day_to', 'observed', 'expected', 'score', 'p', 'tests_in_family', 'kind', 'status', 'incident_id'] as const;

export class MemoryStore implements Store {
  site: { id: string; timezone: string; goal_ids: string[] };
  now: Date;
  seriesData: Map<string, SeriesPoint[]>;
  forms: string[];
  changesList: ChangeRow[];
  alertsList: AlertRow[];
  botList: BotDay[];
  unknownGoals: Set<string>;
  runs: RunRow[] = [];
  anomalies: StoredAnomaly[] = [];
  incidents: StoredIncident[] = [];
  diagnoses: DiagnosisWrite[] = [];
  quality = new Map<string, QualityWrite[]>();
  seriesCalls = 0;
  private seq = 0;

  constructor(init: MemoryStoreInit = {}) {
    this.site = init.site ?? { id: 'site-1', timezone: 'UTC', goal_ids: [] };
    this.now = init.now ?? new Date();
    this.seriesData = new Map(Object.entries(init.series ?? {}));
    this.forms = init.forms ?? [];
    this.changesList = init.changes ?? [];
    this.alertsList = init.alerts ?? [];
    this.botList = init.botDays ?? [];
    this.unknownGoals = new Set(init.unknownGoals ?? []);
  }

  private current(r: RunRow) { return r.detector_version === DETECTOR_VERSION && r.rules_version === DIAGNOSIS_RULES_VERSION; }
  private stale(r: RunRow) { return r.status === 'running' && r.claimed_at < this.now.getTime() - STALE_MS; }
  private claimOf(r: RunRow): Claim {
    return { run_id: r.id, attempts: r.attempts, site_id: this.site.id, day: r.day, timezone: this.site.timezone,
      goal_ids: [...this.site.goal_ids] };
  }

  async recoverStaleRuns() {
    let n = 0;
    for (const r of this.runs) {
      if (!this.stale(r)) continue;
      if (!this.current(r)) { r.status = 'superseded'; n++; }
      else if (r.attempts >= T.maxAttempts) { r.status = 'failed'; r.error = r.error ?? 'stale'; n++; }
    }
    return n;
  }

  async claimSiteDays(limit: number) {
    if (limit < 1) return [];
    const again = this.runs.find((r) => this.stale(r) && this.current(r) && r.attempts < T.maxAttempts);
    if (again) {
      again.attempts++;
      again.claimed_at = this.now.getTime();
      return [this.claimOf(again)];
    }
    if (this.runs.some((r) => r.status === 'running')) return [];
    for (const day of claimWindow(this.now, this.site.timezone)) {
      if (this.runs.some((r) => r.day === day && this.current(r) && (r.status === 'ok' || r.status === 'failed'))) continue;
      const r: RunRow = { id: `r-${++this.seq}`, day, attempts: 1, status: 'running', claimed_at: this.now.getTime(),
        detector_version: DETECTOR_VERSION, rules_version: DIAGNOSIS_RULES_VERSION, error: null, counts: null };
      this.runs.push(r);
      return [this.claimOf(r)];
    }
    return [];
  }

  async applySiteDay(claim: Claim, p: ApplyPayload) {
    const run = this.runs.find((r) => r.id === claim.run_id);
    if (!run || run.status !== 'running' || run.attempts !== claim.attempts) throw new StaleRunError(claim.run_id);
    const x = clone(p);
    for (const i of x.incidents) {
      const { is_new, ...row } = i;
      if (is_new) this.incidents.push({ ...row, current_diagnosis_id: null, visible_to_owner: false, run_id: run.id });
    }
    this.diagnoses.push(...x.diagnoses);
    for (const i of x.incidents) {
      const { is_new: _n, ...row } = i;
      Object.assign(this.incidents.find((s) => s.id === i.id)!, row);
    }
    for (const a of x.anomalies) {
      const { is_new, ...row } = a;
      if (is_new) { this.anomalies.push({ ...row, visible_to_owner: false, run_id: run.id }); continue; }
      const s = this.anomalies.find((y) => y.id === a.id)!;
      for (const k of ANOMALY_MUTABLE) (s as Record<string, unknown>)[k] = row[k];
    }
    for (const id of x.quality.incident_ids) this.quality.set(id, x.quality.rows.filter((q) => q.incident_id === id));
    run.status = 'ok';
    run.counts = x.counts;
  }

  async failRun(claim: Claim, error: string) {
    const run = this.runs.find((r) => r.id === claim.run_id);
    if (!run || run.status !== 'running' || run.attempts !== claim.attempts) return;
    run.error = error.slice(0, 200);
    if (run.attempts >= T.maxAttempts) run.status = 'failed';
    else run.claimed_at = this.now.getTime() - STALE_MS - 60_000;   // claimable again at once
  }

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

  private row(a: StoredAnomaly): AnomalyRow {
    const { detector_version: _d, visible_to_owner: _v, run_id: _r, ...rest } = clone(a);
    return rest;
  }

  async openAnomalies() { return this.anomalies.filter((a) => a.status === 'open').map((a) => this.row(a)); }

  async openIncidents(): Promise<IncidentRow[]> {
    return this.incidents.filter((i) => i.status === 'open').map((i) => {
      const d = this.diagnoses.find((x) => x.id === i.current_diagnosis_id);
      return { id: i.id, day_from: i.day_from, day_to: i.day_to, status: i.status, headline_cause: i.headline_cause,
        headline_support: i.headline_support, immediate: i.immediate,
        current: d ? clone({ id: d.id, seq: d.seq, rules_version: d.rules_version, headline: d.headline_cause,
          hypotheses: d.hypotheses, evidence: d.evidence }) : null };
    });
  }

  async incidentAnomalies(incidentIds: string[]) {
    const ids = new Set(incidentIds);
    return this.anomalies.filter((a) => a.incident_id !== null && ids.has(a.incident_id)).map((a) => this.row(a));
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
Expected: PASS (13 tests).

- [ ] **Step 6: Run Tasks 1–5 together**

Run: `node --test tests/foundation/mi-baseline.test.mjs tests/foundation/mi-detect.test.mjs tests/foundation/mi-diagnosis.test.mjs tests/foundation/mi-collect.test.mjs tests/foundation/mi-confirmed-fault.test.mjs tests/foundation/mi-run.test.mjs`
Expected: PASS (all six files).

- [ ] **Step 7: Commit**

```bash
git add supabase/functions/_shared/measurement-intel/run.ts supabase/functions/_shared/measurement-intel/memory-store.ts tests/foundation/mi-run.test.mjs
git commit -m "feat(mi): site-day evaluation with one apply payload, run contract in the memory store"
```

---

### Task 6: Migration — tables, shadow RLS, run-contract RPCs, cron, retention

**Files:**
- Create: `supabase/migrations/<version>_measurement_incidents.sql` (version from `node scripts/next-migration.mjs measurement_incidents`)
- Modify: `tests/foundation/measurement-intel-fixture.mjs` (role stub, `ADMIN`, the new migration appended)
- Test: `tests/foundation/measurement-incidents.test.mjs`

**Interfaces:**
- Consumes:
  - `SERIES_KEYS` (`series.ts`), `CAUSES`, `SUPPORT` (`diagnosis.ts`);
  - `DETECTOR_VERSION`, `DIAGNOSIS_RULES_VERSION`, `MI_RUN_CONTRACT`, `THRESHOLDS` (`thresholds.ts`);
  - `DETECTOR_SETTLE_HOURS`, `claimWindow(now, timezone)`, `ApplyPayload` shape (`run.ts`, Task 5).
- Produces (SQL, all `SECURITY DEFINER`, `search_path = ''`, service role only):
  - `mi_recover_stale_runs(p_detector_version text, p_rules_version text, p_stale_minutes int, p_max_attempts int, p_now timestamptz DEFAULT now()) → integer`
  - `mi_claim_site_days(p_limit int, p_detector_version text, p_rules_version text, p_contract_version int, p_catch_up_days int, p_settle_hours int, p_stale_minutes int, p_max_attempts int, p_now timestamptz DEFAULT now()) → TABLE(run_id uuid, attempts int, site_id uuid, day date, timezone text, goal_ids text[])`
  - `mi_apply_site_day(p_run_id uuid, p_attempt int, p_payload jsonb) → void`; raises SQLSTATE `55000` ("stale run") when the run is missing, not `running` or on another attempt; `22023` when a row belongs to another site.
  - `mi_fail_run(p_run_id uuid, p_attempt int, p_error text, p_stale_minutes int, p_max_attempts int, p_now timestamptz DEFAULT now()) → void`
  - `mi_top_forms(p_site_id uuid, p_from date, p_to date, p_limit int) → TABLE(form_id text)`
  - `measurement_intel_cron_secret_matches(p_secret text) → boolean`
  - `measurement_intel_retention() → jsonb` with the keys `external_conversions_daily`, `external_import_runs`, `runs_timed_out`, `site_change_log`, `measurement_quality_periods`, `measurement_anomalies`, `measurement_incidents`, `measurement_intel_runs`.
  - Tables `measurement_intel_runs`, `measurement_anomalies`, `measurement_incidents`, `measurement_incident_diagnoses`; new columns `run_id`, `rules_version`, `visible_to_owner` on `measurement_quality_periods`.
  - Fixture export `ADMIN` (a user with the `admin` role).

The thresholds travel as arguments, so `thresholds.ts` stays the only place a number lives. The SQL mirrors
`MemoryStore` step for step (Task 5): recover → re-claim a stale current run with `attempts + 1` → else nothing while
the site has a running run → else the first day of the claim window without a current `ok`/`failed` run.

- [ ] **Step 1: Create the migration file name and extend the fixture**

Run: `node scripts/next-migration.mjs measurement_incidents`
Expected: prints `supabase/migrations/<version>_measurement_incidents.sql`. Use exactly that path below.

In `tests/foundation/measurement-intel-fixture.mjs`:

1. Below the `S2` re-export, add:

```js
export const ADMIN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
```

2. Append the new migration to the list:

```js
export const INTEL_MIGRATIONS = ['_ga4_external_conversions.sql', '_site_change_log.sql', '_measurement_series.sql', '_ga4_run_contract.sql', '_measurement_series_collectors.sql', '_measurement_incidents.sql'];
```

3. At the very start of the template string passed to `pg.exec(` in `intelDb`, before `ALTER TABLE public.sites ADD COLUMN tracking_mode`, add the role stub (same signature as prod's `public.has_role`):

```sql
    CREATE TYPE public.app_role AS ENUM ('admin', 'moderator', 'user');
    CREATE TABLE public.user_roles (user_id uuid, role public.app_role);
    INSERT INTO public.user_roles VALUES ('${ADMIN}', 'admin');
    CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean LANGUAGE sql STABLE
      SECURITY DEFINER SET search_path = '' AS $$
      SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role) $$;
```

Also update the header comment's last words from "the PR 0 / PR 1 migrations." to "the PR 0 / PR 1 / PR 2 migrations."

- [ ] **Step 2: Write the failing test**

Create `tests/foundation/measurement-incidents.test.mjs`:

```js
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
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `node --test tests/foundation/measurement-incidents.test.mjs`
Expected: FAIL in every test with `migration *_measurement_incidents.sql missing` (thrown by `intelDb`).

- [ ] **Step 4: Write the migration**

Create `supabase/migrations/<version>_measurement_incidents.sql`:

```sql
-- Measurement Intelligence PR 2 (spec 2026-12-16-measurement-intelligence-design.md §7.4, §7.5, §9.2, §10, §14.2, §15):
-- the run contract, anomalies, incidents with versioned diagnoses, quality-period lineage, the hourly cron and
-- retention. Shadow mode: visible_to_owner stays false on everything this PR writes; admins read all of it, owners
-- none of it. Diagnoses are admin-only. Notify and investigation columns exist and stay NULL.

-- ── Runs (§7.4) ────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.measurement_intel_runs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id          uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  day              date NOT NULL,                         -- the site day evaluated
  contract_version integer NOT NULL,                      -- MI_RUN_CONTRACT
  detector_version text NOT NULL,
  rules_version    text NOT NULL,
  status           text NOT NULL CHECK (status IN ('running', 'ok', 'failed', 'superseded')),
  attempts         integer NOT NULL DEFAULT 1 CHECK (attempts >= 1),
  claimed_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  error            text CHECK (error IS NULL OR length(error) <= 200),
  counts           jsonb,
  created_at       timestamptz NOT NULL DEFAULT now()
);
-- A site day is evaluated once per (detector_version, rules_version); one running run per site.
CREATE UNIQUE INDEX IF NOT EXISTS measurement_intel_runs_one_ok
  ON public.measurement_intel_runs (site_id, day, detector_version, rules_version) WHERE status = 'ok';
CREATE UNIQUE INDEX IF NOT EXISTS measurement_intel_runs_one_running
  ON public.measurement_intel_runs (site_id) WHERE status = 'running';
CREATE INDEX IF NOT EXISTS measurement_intel_runs_site_day ON public.measurement_intel_runs (site_id, day);

-- ── Incidents (§9.2) ───────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.measurement_incidents (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id                     uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  day_from                    date NOT NULL,
  day_to                      date NOT NULL CHECK (day_to >= day_from),
  status                      text NOT NULL CHECK (status IN ('open', 'resolved')),
  current_diagnosis_id        uuid,                       -- FK added below, once the diagnoses table exists
  headline_cause              text NOT NULL CHECK (headline_cause IN ('measurement_fault', 'configuration_change',
                                'real_change', 'bot_traffic', 'external_event', 'mixed', 'unknown')),
  headline_support            text NOT NULL CHECK (headline_support IN ('none', 'weak', 'moderate', 'strong')),
  immediate                   boolean NOT NULL DEFAULT false,
  visible_to_owner            boolean NOT NULL DEFAULT false,
  investigation               jsonb,                      -- PR 3
  investigation_run_id        uuid,
  investigation_diagnosis_seq integer,
  run_id                      uuid REFERENCES public.measurement_intel_runs(id) ON DELETE SET NULL,
  opened_at                   timestamptz NOT NULL DEFAULT now(),
  resolved_at                 timestamptz,
  opened_notified_at          timestamptz,                -- PR 4
  resolved_notified_at        timestamptz,
  digest_notified_at          timestamptz,
  updated_at                  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS measurement_incidents_site ON public.measurement_incidents (site_id, status, opened_at);

-- ── Diagnoses (§8.1): append-only, one row per change of diagnosis ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.measurement_incident_diagnoses (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id             uuid NOT NULL REFERENCES public.measurement_incidents(id) ON DELETE CASCADE,
  seq                     integer NOT NULL CHECK (seq >= 1),
  run_id                  uuid REFERENCES public.measurement_intel_runs(id) ON DELETE SET NULL,
  detector_version        text NOT NULL,
  rules_version           text NOT NULL,
  evidence_schema_version integer NOT NULL,
  headline_cause          text NOT NULL CHECK (headline_cause IN ('measurement_fault', 'configuration_change',
                            'real_change', 'bot_traffic', 'external_event', 'mixed', 'unknown')),
  hypotheses              jsonb NOT NULL DEFAULT '[]'::jsonb,
  evidence                jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (incident_id, seq)
);
ALTER TABLE public.measurement_incidents DROP CONSTRAINT IF EXISTS measurement_incidents_current_diagnosis_fk;
ALTER TABLE public.measurement_incidents ADD CONSTRAINT measurement_incidents_current_diagnosis_fk
  FOREIGN KEY (current_diagnosis_id) REFERENCES public.measurement_incident_diagnoses(id) ON DELETE SET NULL;

-- ── Anomalies (§7.5) ───────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.measurement_anomalies (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id          uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  series           text NOT NULL CHECK (series IN ('sessions', 'page_views', 'aggregate_visits', 'consent_choices',
                     'analytics_accept_rate', 'form_starts', 'form_completions', 'form_completion_rate',
                     'goal_conversions', 'server_hits')),
  subject          jsonb NOT NULL DEFAULT '{}'::jsonb,    -- {} | {"form_id"} | {"goal_id"}
  kind             text NOT NULL CHECK (kind IN ('drop', 'spike', 'zero_while_active', 'rate_shift')),
  method           text NOT NULL CHECK (method IN ('daily', 'weekly_poisson', 'rate')),
  day_from         date NOT NULL,
  day_to           date NOT NULL CHECK (day_to >= day_from),
  observed         double precision NOT NULL,
  expected         jsonb NOT NULL,                        -- {median, low, high}
  score            double precision NOT NULL,
  p                double precision,
  tests_in_family  integer NOT NULL CHECK (tests_in_family >= 1),
  status           text NOT NULL CHECK (status IN ('open', 'resolved')),
  incident_id      uuid REFERENCES public.measurement_incidents(id) ON DELETE SET NULL,
  detector_version text NOT NULL,
  visible_to_owner boolean NOT NULL DEFAULT false,
  run_id           uuid REFERENCES public.measurement_intel_runs(id) ON DELETE SET NULL,
  opened_at        timestamptz NOT NULL DEFAULT now(),
  resolved_at      timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS measurement_anomalies_one_open
  ON public.measurement_anomalies (site_id, series, subject) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS measurement_anomalies_site ON public.measurement_anomalies (site_id, series, day_from, day_to);
CREATE INDEX IF NOT EXISTS measurement_anomalies_incident ON public.measurement_anomalies (incident_id);

-- resolved_at follows status; incidents also stamp updated_at.
CREATE OR REPLACE FUNCTION public.mi_stamp_status()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.status = 'resolved' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'resolved') THEN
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
DROP TRIGGER IF EXISTS mi_stamp_status ON public.measurement_anomalies;
CREATE TRIGGER mi_stamp_status BEFORE INSERT OR UPDATE ON public.measurement_anomalies
  FOR EACH ROW EXECUTE FUNCTION public.mi_stamp_status();
DROP TRIGGER IF EXISTS mi_stamp_status ON public.measurement_incidents;
CREATE TRIGGER mi_stamp_status BEFORE INSERT OR UPDATE ON public.measurement_incidents
  FOR EACH ROW EXECUTE FUNCTION public.mi_stamp_status();

-- ── Quality periods: lineage + shadow (§10, §14.2) ─────────────────────────────────────────────────────────────────
ALTER TABLE public.measurement_quality_periods
  ADD COLUMN IF NOT EXISTS run_id uuid REFERENCES public.measurement_intel_runs(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS rules_version text,
  ADD COLUMN IF NOT EXISTS visible_to_owner boolean NOT NULL DEFAULT false;
ALTER TABLE public.measurement_quality_periods DROP CONSTRAINT IF EXISTS measurement_quality_periods_incident_fk;
ALTER TABLE public.measurement_quality_periods ADD CONSTRAINT measurement_quality_periods_incident_fk
  FOREIGN KEY (incident_id) REFERENCES public.measurement_incidents(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS measurement_quality_periods_incident ON public.measurement_quality_periods (incident_id);

-- ── RLS ────────────────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.measurement_intel_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.measurement_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.measurement_incident_diagnoses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.measurement_anomalies ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins read MI runs" ON public.measurement_intel_runs;
CREATE POLICY "Admins read MI runs" ON public.measurement_intel_runs FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));
DROP POLICY IF EXISTS "Admins read incidents" ON public.measurement_incidents;
CREATE POLICY "Admins read incidents" ON public.measurement_incidents FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));
DROP POLICY IF EXISTS "Owners read visible incidents" ON public.measurement_incidents;
CREATE POLICY "Owners read visible incidents" ON public.measurement_incidents FOR SELECT TO authenticated
  USING (visible_to_owner AND site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));
DROP POLICY IF EXISTS "Admins read diagnoses" ON public.measurement_incident_diagnoses;
CREATE POLICY "Admins read diagnoses" ON public.measurement_incident_diagnoses FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));
DROP POLICY IF EXISTS "Admins read anomalies" ON public.measurement_anomalies;
CREATE POLICY "Admins read anomalies" ON public.measurement_anomalies FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));
DROP POLICY IF EXISTS "Owners read visible anomalies" ON public.measurement_anomalies;
CREATE POLICY "Owners read visible anomalies" ON public.measurement_anomalies FOR SELECT TO authenticated
  USING (visible_to_owner AND site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));

-- Owners keep seeing coverage and owner-reported rows without an incident; rows of a shadow incident stay hidden.
DROP POLICY IF EXISTS "Owners read their quality periods" ON public.measurement_quality_periods;
CREATE POLICY "Owners read their quality periods" ON public.measurement_quality_periods FOR SELECT TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid())
         AND (visible_to_owner OR (incident_id IS NULL AND basis <> 'diagnosis')));
DROP POLICY IF EXISTS "Admins read quality periods" ON public.measurement_quality_periods;
CREATE POLICY "Admins read quality periods" ON public.measurement_quality_periods FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

REVOKE ALL ON public.measurement_intel_runs, public.measurement_incidents, public.measurement_incident_diagnoses,
  public.measurement_anomalies FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.measurement_intel_runs, public.measurement_incidents, public.measurement_incident_diagnoses,
  public.measurement_anomalies TO authenticated;
GRANT ALL ON public.measurement_intel_runs, public.measurement_incidents, public.measurement_incident_diagnoses,
  public.measurement_anomalies TO service_role;

-- ── Run contract RPCs (§7.4); the numbers come from thresholds.ts as arguments ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.mi_recover_stale_runs(
  p_detector_version text, p_rules_version text, p_stale_minutes integer, p_max_attempts integer,
  p_now timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_n integer;
BEGIN
  -- An old version is superseded; a current run that used up its attempts is failed. Others stay re-claimable.
  UPDATE public.measurement_intel_runs r
     SET status = CASE WHEN r.detector_version <> p_detector_version OR r.rules_version <> p_rules_version
                       THEN 'superseded' ELSE 'failed' END,
         error = CASE WHEN r.detector_version <> p_detector_version OR r.rules_version <> p_rules_version
                      THEN r.error ELSE coalesce(r.error, 'stale') END,
         finished_at = p_now
   WHERE r.status = 'running'
     AND r.claimed_at < p_now - make_interval(mins => p_stale_minutes)
     AND (r.detector_version <> p_detector_version OR r.rules_version <> p_rules_version OR r.attempts >= p_max_attempts);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

CREATE OR REPLACE FUNCTION public.mi_claim_site_days(
  p_limit integer, p_detector_version text, p_rules_version text, p_contract_version integer,
  p_catch_up_days integer, p_settle_hours integer, p_stale_minutes integer, p_max_attempts integer,
  p_now timestamptz DEFAULT now())
RETURNS TABLE (run_id uuid, attempts integer, site_id uuid, day date, timezone text, goal_ids text[])
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  s       record;
  v_run   public.measurement_intel_runs;
  v_tz    text;
  v_today date;
  v_last  date;
  v_day   date;
  v_n     integer := 0;
BEGIN
  IF coalesce(p_limit, 0) < 1 THEN
    RETURN;
  END IF;
  FOR s IN SELECT si.id, si.conversion_goals FROM public.sites si WHERE si.is_active IS TRUE ORDER BY si.id
           FOR UPDATE SKIP LOCKED LOOP
    EXIT WHEN v_n >= p_limit;
    v_run := NULL;
    v_tz := public.site_tz(s.id);

    -- 1. A stale current run with attempts left is claimed again.
    UPDATE public.measurement_intel_runs m SET attempts = m.attempts + 1, claimed_at = p_now
     WHERE m.id = (SELECT x.id FROM public.measurement_intel_runs x
                    WHERE x.site_id = s.id AND x.status = 'running'
                      AND x.claimed_at < p_now - make_interval(mins => p_stale_minutes)
                      AND x.detector_version = p_detector_version AND x.rules_version = p_rules_version
                      AND x.attempts < p_max_attempts
                    LIMIT 1)
    RETURNING m.* INTO v_run;

    IF v_run.id IS NULL THEN
      -- 2. Days of one site apply in order: nothing new while one is running.
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.measurement_intel_runs x WHERE x.site_id = s.id AND x.status = 'running');
      -- 3. The first settled day of the window without a current ok/failed run. Today is never settled.
      v_today := (p_now AT TIME ZONE v_tz)::date;
      v_last := v_today - 1;
      IF p_now < (v_today::timestamp AT TIME ZONE v_tz) + make_interval(hours => p_settle_hours) THEN
        v_last := v_today - 2;
      END IF;
      FOR i IN 0 .. p_catch_up_days - 1 LOOP
        v_day := v_last - (p_catch_up_days - 1) + i;
        CONTINUE WHEN EXISTS (SELECT 1 FROM public.measurement_intel_runs x
                               WHERE x.site_id = s.id AND x.day = v_day AND x.status IN ('ok', 'failed')
                                 AND x.detector_version = p_detector_version AND x.rules_version = p_rules_version);
        INSERT INTO public.measurement_intel_runs (site_id, day, contract_version, detector_version, rules_version,
                                                   status, attempts, claimed_at)
        VALUES (s.id, v_day, p_contract_version, p_detector_version, p_rules_version, 'running', 1, p_now)
        RETURNING * INTO v_run;
        EXIT;
      END LOOP;
    END IF;

    IF v_run.id IS NOT NULL THEN
      run_id := v_run.id;
      attempts := v_run.attempts;
      site_id := s.id;
      day := v_run.day;
      timezone := v_tz;
      goal_ids := ARRAY(SELECT g.value->>'id'
                          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.conversion_goals) = 'array'
                                                         THEN s.conversion_goals ELSE '[]'::jsonb END) g
                         WHERE coalesce(g.value->>'id', '') <> '');
      RETURN NEXT;
      v_n := v_n + 1;
    END IF;
  END LOOP;
END;
$$;

-- Everything one site day writes, in one transaction (§7.4). Raises 55000 when the run is not this attempt's.
CREATE OR REPLACE FUNCTION public.mi_apply_site_day(p_run_id uuid, p_attempt integer, p_payload jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_run public.measurement_intel_runs;
  x     jsonb;
  v_ids uuid[];
BEGIN
  SELECT * INTO v_run FROM public.measurement_intel_runs r WHERE r.id = p_run_id FOR UPDATE;
  IF NOT FOUND OR v_run.status <> 'running' OR v_run.attempts <> p_attempt THEN
    RAISE EXCEPTION 'stale run %', p_run_id USING ERRCODE = '55000';
  END IF;

  -- 1. New incidents, without a current diagnosis yet (the diagnosis references the incident).
  FOR x IN SELECT e.value FROM jsonb_array_elements(coalesce(p_payload->'incidents', '[]'::jsonb)) e LOOP
    IF (x->>'is_new')::boolean THEN
      INSERT INTO public.measurement_incidents (id, site_id, day_from, day_to, status, headline_cause, headline_support,
                                                immediate, run_id, opened_at)
      VALUES ((x->>'id')::uuid, v_run.site_id, (x->>'day_from')::date, (x->>'day_to')::date, x->>'status',
              x->>'headline_cause', x->>'headline_support', (x->>'immediate')::boolean, v_run.id, clock_timestamp());
    END IF;
  END LOOP;

  -- 2. Diagnoses, appended (never updated).
  FOR x IN SELECT e.value FROM jsonb_array_elements(coalesce(p_payload->'diagnoses', '[]'::jsonb)) e LOOP
    IF NOT EXISTS (SELECT 1 FROM public.measurement_incidents i
                    WHERE i.id = (x->>'incident_id')::uuid AND i.site_id = v_run.site_id) THEN
      RAISE EXCEPTION 'diagnosis for an incident of another site' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.measurement_incident_diagnoses (id, incident_id, seq, run_id, detector_version, rules_version,
                                                       evidence_schema_version, headline_cause, hypotheses, evidence)
    VALUES ((x->>'id')::uuid, (x->>'incident_id')::uuid, (x->>'seq')::integer, v_run.id, x->>'detector_version',
            x->>'rules_version', (x->>'evidence_schema_version')::integer, x->>'headline_cause',
            coalesce(x->'hypotheses', '[]'::jsonb), coalesce(x->'evidence', '[]'::jsonb));
  END LOOP;

  -- 3. Incident fields, current diagnosis included (it must be one of the incident's own).
  FOR x IN SELECT e.value FROM jsonb_array_elements(coalesce(p_payload->'incidents', '[]'::jsonb)) e LOOP
    IF x->>'current_diagnosis_id' IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.measurement_incident_diagnoses d
          WHERE d.id = (x->>'current_diagnosis_id')::uuid AND d.incident_id = (x->>'id')::uuid) THEN
      RAISE EXCEPTION 'current diagnosis of another incident' USING ERRCODE = '22023';
    END IF;
    UPDATE public.measurement_incidents i
       SET day_from = (x->>'day_from')::date, day_to = (x->>'day_to')::date, status = x->>'status',
           headline_cause = x->>'headline_cause', headline_support = x->>'headline_support',
           immediate = (x->>'immediate')::boolean, current_diagnosis_id = (x->>'current_diagnosis_id')::uuid
     WHERE i.id = (x->>'id')::uuid AND i.site_id = v_run.site_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'incident % is not on this site', x->>'id' USING ERRCODE = '22023';
    END IF;
  END LOOP;

  -- 4. Anomalies: new rows in shadow; existing rows change only their mutable fields.
  FOR x IN SELECT e.value FROM jsonb_array_elements(coalesce(p_payload->'anomalies', '[]'::jsonb)) e LOOP
    IF (x->>'is_new')::boolean THEN
      INSERT INTO public.measurement_anomalies (id, site_id, series, subject, kind, method, day_from, day_to, observed,
                                                expected, score, p, tests_in_family, status, incident_id,
                                                detector_version, visible_to_owner, run_id)
      VALUES ((x->>'id')::uuid, v_run.site_id, x->>'series', coalesce(x->'subject', '{}'::jsonb), x->>'kind',
              x->>'method', (x->>'day_from')::date, (x->>'day_to')::date, (x->>'observed')::double precision,
              x->'expected', (x->>'score')::double precision, (x->>'p')::double precision,
              (x->>'tests_in_family')::integer, x->>'status', (x->>'incident_id')::uuid, x->>'detector_version',
              false, v_run.id);
    ELSE
      UPDATE public.measurement_anomalies a
         SET day_to = (x->>'day_to')::date, observed = (x->>'observed')::double precision, expected = x->'expected',
             score = (x->>'score')::double precision, p = (x->>'p')::double precision,
             tests_in_family = (x->>'tests_in_family')::integer, kind = x->>'kind', status = x->>'status',
             incident_id = (x->>'incident_id')::uuid
       WHERE a.id = (x->>'id')::uuid AND a.site_id = v_run.site_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'anomaly % is not on this site', x->>'id' USING ERRCODE = '22023';
      END IF;
    END IF;
  END LOOP;

  -- 5. Quality rows of every touched incident are replaced.
  v_ids := ARRAY(SELECT e.value::uuid FROM jsonb_array_elements_text(coalesce(p_payload->'quality'->'incident_ids', '[]'::jsonb)) e);
  IF EXISTS (SELECT 1 FROM unnest(v_ids) u(id)
              WHERE NOT EXISTS (SELECT 1 FROM public.measurement_incidents i WHERE i.id = u.id AND i.site_id = v_run.site_id)) THEN
    RAISE EXCEPTION 'quality rows for an incident of another site' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.measurement_quality_periods q WHERE q.site_id = v_run.site_id AND q.incident_id = ANY (v_ids);
  INSERT INTO public.measurement_quality_periods (site_id, series, subject, day_from, day_to, status, basis, incident_id,
                                                  run_id, rules_version, visible_to_owner)
  SELECT v_run.site_id, q.value->>'series', nullif(q.value->'subject', '{}'::jsonb), (q.value->>'day_from')::date,
         (q.value->>'day_to')::date, q.value->>'status', q.value->>'basis', (q.value->>'incident_id')::uuid,
         v_run.id, v_run.rules_version, false
    FROM jsonb_array_elements(coalesce(p_payload->'quality'->'rows', '[]'::jsonb)) q
   WHERE (q.value->>'incident_id')::uuid = ANY (v_ids);

  -- 6. The run is done.
  UPDATE public.measurement_intel_runs r SET status = 'ok', finished_at = clock_timestamp(), counts = p_payload->'counts'
   WHERE r.id = v_run.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.mi_fail_run(
  p_run_id uuid, p_attempt integer, p_error text, p_stale_minutes integer, p_max_attempts integer,
  p_now timestamptz DEFAULT now())
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- A stale attempt's failure is ignored. Below maxAttempts the run becomes claimable at once.
  UPDATE public.measurement_intel_runs r
     SET error = left(coalesce(p_error, ''), 200),
         status = CASE WHEN r.attempts >= p_max_attempts THEN 'failed' ELSE r.status END,
         finished_at = CASE WHEN r.attempts >= p_max_attempts THEN p_now ELSE r.finished_at END,
         claimed_at = CASE WHEN r.attempts >= p_max_attempts THEN r.claimed_at
                           ELSE p_now - make_interval(mins => p_stale_minutes + 1) END
   WHERE r.id = p_run_id AND r.status = 'running' AND r.attempts = p_attempt;
END;
$$;

-- Forms with the most starts in [p_from, p_to] site days (the detector evaluates at most p_limit, capped at 50).
CREATE OR REPLACE FUNCTION public.mi_top_forms(p_site_id uuid, p_from date, p_to date, p_limit integer)
RETURNS TABLE (form_id text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT f.form_id
    FROM public.form_sessions f
   WHERE f.site_id = p_site_id AND f.form_id IS NOT NULL
     AND f.started_at >= (p_from::timestamp AT TIME ZONE public.site_tz(p_site_id))
     AND f.started_at < ((p_to + 1)::timestamp AT TIME ZONE public.site_tz(p_site_id))
   GROUP BY f.form_id
   ORDER BY count(*) DESC, f.form_id
   LIMIT least(greatest(coalesce(p_limit, 10), 0), 50);
$$;

REVOKE ALL ON FUNCTION public.mi_recover_stale_runs(text, text, integer, integer, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mi_claim_site_days(integer, text, text, integer, integer, integer, integer, integer, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mi_apply_site_day(uuid, integer, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mi_fail_run(uuid, integer, text, integer, integer, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mi_top_forms(uuid, date, date, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mi_recover_stale_runs(text, text, integer, integer, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.mi_claim_site_days(integer, text, text, integer, integer, integer, integer, integer, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.mi_apply_site_day(uuid, integer, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.mi_fail_run(uuid, integer, text, integer, integer, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.mi_top_forms(uuid, date, date, integer) TO service_role;

-- ── Cron: secret in Vault, checked by the function (verify_jwt is off) ─────────────────────────────────────────────
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'supabase_vault')
     AND NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'measurement_intel_cron_secret') THEN
    PERFORM vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'measurement_intel_cron_secret',
      'x-cron-secret for the measurement-intel cron job → measurement-intel Edge Function');
  END IF;
END;
$$;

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

-- Hourly at :47. Needs pg_cron, pg_net and Vault (not in every environment).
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
END;
$$;

-- ── Retention (§15): MI rows at least(site cutoff, 400) days, runs at 400 days ────────────────────────────────────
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
  v_mi_runs   bigint;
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

  -- Incidents first: their diagnoses and quality rows go with them (ON DELETE CASCADE).
  DELETE FROM public.measurement_incidents i
   USING public.sites s LEFT JOIN public.gdpr_settings g ON g.site_id = s.id
   WHERE i.site_id = s.id
     AND i.day_to < (now() - make_interval(days => least(coalesce(g.data_retention_days, 365), 400)))::date;
  GET DIAGNOSTICS v_incidents = ROW_COUNT;

  DELETE FROM public.measurement_anomalies a
   USING public.sites s LEFT JOIN public.gdpr_settings g ON g.site_id = s.id
   WHERE a.site_id = s.id
     AND a.day_to < (now() - make_interval(days => least(coalesce(g.data_retention_days, 365), 400)))::date;
  GET DIAGNOSTICS v_anomalies = ROW_COUNT;

  DELETE FROM public.measurement_quality_periods q
   USING public.sites s LEFT JOIN public.gdpr_settings g ON g.site_id = s.id
   WHERE q.site_id = s.id
     AND q.day_to < (now() - make_interval(days => least(coalesce(g.data_retention_days, 365), 400)))::date;
  GET DIAGNOSTICS v_periods = ROW_COUNT;

  DELETE FROM public.measurement_intel_runs WHERE created_at < now() - interval '400 days';
  GET DIAGNOSTICS v_mi_runs = ROW_COUNT;

  RETURN jsonb_build_object('external_conversions_daily', v_daily, 'external_import_runs', v_runs,
                            'runs_timed_out', v_timed_out, 'site_change_log', v_changes,
                            'measurement_quality_periods', v_periods, 'measurement_anomalies', v_anomalies,
                            'measurement_incidents', v_incidents, 'measurement_intel_runs', v_mi_runs);
END;
$$;
REVOKE ALL ON FUNCTION public.measurement_intel_retention() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.measurement_intel_retention() TO service_role;

NOTIFY pgrst, 'reload schema';
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `node --test tests/foundation/measurement-incidents.test.mjs`
Expected: PASS (12 tests).

- [ ] **Step 6: Run the PR 0/1/1b suites and the migration guards**

Run: `node --test tests/foundation/measurement-series.test.mjs tests/foundation/site-change-log.test.mjs tests/foundation/measurement-intel-types.test.mjs tests/foundation/evidence-contract.test.mjs tests/foundation/migration-dates.test.mjs tests/foundation/reported-channel-boundaries.test.mjs tests/foundation/edge-function-tables.test.mjs`
Expected: PASS. If `site-change-log.test.mjs` checks the old retention key list exactly, the four old keys are still there; a test that asserts the full key set gets the three new keys added in this step.

- [ ] **Step 7: Commit**

```bash
git add supabase/migrations/<version>_measurement_incidents.sql tests/foundation/measurement-intel-fixture.mjs tests/foundation/measurement-incidents.test.mjs
git commit -m "feat(mi): run contract, anomalies, incidents and diagnoses in shadow, cron and retention"
```

---

### Task 7: SupabaseStore and the `measurement-intel` Edge Function

**Files:**
- Create: `supabase/functions/_shared/measurement-intel/supabase-store.ts`
- Create: `supabase/functions/measurement-intel/index.ts`
- Modify: `supabase/config.toml` (after the `[functions.pipeline-freshness]` block)
- Test: `tests/foundation/mi-supabase-store.test.mjs`, `tests/foundation/measurement-intel-edge.test.mjs`

**Interfaces:**
- Consumes:
  - from Task 5: `Store`, `Claim`, `ApplyPayload`, `SeriesError`, `StaleRunError`, `DETECTOR_SETTLE_HOURS`, `runOnce(store, { deadlineMs })`, `RunSummary`;
  - from Task 4: `AnomalyRow`, `AlertRow`, `AlertTable`, `BotDay`, `ChangeRow`, `Subject`, `IncidentRow`;
  - from Task 6: the RPC names and argument names above; tables `measurement_anomalies`, `measurement_incidents`, `measurement_incident_diagnoses`, `measurement_quality_periods`;
  - existing: `get_measurement_series(p_site_id, p_series, p_from, p_to, p_subject)` (22023 = unknown series or goal), `site_changes`, `uptime_alerts` (`kind`), `pipeline_alerts` (`pipeline`), `conversion_alerts` (`kind`, `subject`), `aggregate_filtered_daily` (`day`, `hits`), `measurement_intel_cron_secret_matches`.
- Produces:
  - `class SupabaseStore implements Store { constructor(db: Db) }`, where `Db` is the subset of the supabase-js client the store uses (`rpc`, `from`).
  - Edge Function `measurement-intel`: POST only (405 otherwise); wrong `x-cron-secret` → 401 and no other call; otherwise `runOnce` with a 45 s budget and the `RunSummary` as JSON (500 `{ "error": "run failed" }` when the run throws).

- [ ] **Step 1: Write the failing store test**

Create `tests/foundation/mi-supabase-store.test.mjs`:

```js
// SupabaseStore (spec §7.4): RPC arguments, error mapping, site-day bounds and row mapping, against the edge harness's
// recording mock client.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockDatabase } from './edge-harness.mjs';
import { SupabaseStore } from '../../supabase/functions/_shared/measurement-intel/supabase-store.ts';
import { DETECTOR_SETTLE_HOURS, SeriesError, StaleRunError } from '../../supabase/functions/_shared/measurement-intel/run.ts';
import { DETECTOR_VERSION, DIAGNOSIS_RULES_VERSION, MI_RUN_CONTRACT, THRESHOLDS as T }
  from '../../supabase/functions/_shared/measurement-intel/thresholds.ts';

const SITE = 'site-1';
const claim = { run_id: 'r1', attempts: 2, site_id: SITE, day: '2026-06-10', timezone: 'UTC', goal_ids: [] };

test('run contract: versions and thresholds as arguments, rows mapped, 55000 → StaleRunError', async () => {
  const { client, calls } = mockDatabase((op) => {
    if (op.rpc === 'mi_recover_stale_runs') return { data: 2, error: null };
    if (op.rpc === 'mi_claim_site_days') return { data: [{ run_id: 'r1', attempts: '1', site_id: SITE, day: '2026-06-10',
      timezone: 'Europe/Stockholm', goal_ids: null }], error: null };
    if (op.rpc === 'mi_apply_site_day') return op.args.p_attempt === 1
      ? { data: null, error: { code: '55000', message: 'stale run r1' } }
      : { data: null, error: { code: 'XX000', message: 'boom' } };
    if (op.rpc === 'mi_fail_run') return { data: null, error: null };
    return { data: null, error: null };
  });
  const store = new SupabaseStore(client);
  assert.equal(await store.recoverStaleRuns(), 2);
  assert.deepEqual(calls[0].args, { p_detector_version: DETECTOR_VERSION, p_rules_version: DIAGNOSIS_RULES_VERSION,
    p_stale_minutes: T.staleRunMinutes, p_max_attempts: T.maxAttempts });
  assert.deepEqual(await store.claimSiteDays(5), [{ run_id: 'r1', attempts: 1, site_id: SITE, day: '2026-06-10',
    timezone: 'Europe/Stockholm', goal_ids: [] }]);
  assert.deepEqual(calls[1].args, { p_limit: 5, p_detector_version: DETECTOR_VERSION, p_rules_version: DIAGNOSIS_RULES_VERSION,
    p_contract_version: MI_RUN_CONTRACT, p_catch_up_days: T.catchUpDays, p_settle_hours: DETECTOR_SETTLE_HOURS,
    p_stale_minutes: T.staleRunMinutes, p_max_attempts: T.maxAttempts });
  const payload = { anomalies: [], incidents: [], diagnoses: [], quality: { incident_ids: [], rows: [] }, counts: {} };
  await assert.rejects(store.applySiteDay({ ...claim, attempts: 1 }, payload), StaleRunError);
  await assert.rejects(store.applySiteDay(claim, payload), (e) => !(e instanceof StaleRunError) && /mi_apply_site_day: boom/.test(e.message));
  assert.deepEqual(calls.find((c) => c.rpc === 'mi_apply_site_day').args, { p_run_id: 'r1', p_attempt: 1, p_payload: payload });
  await store.failRun(claim, 'bad');
  assert.deepEqual(calls.at(-1).args, { p_run_id: 'r1', p_attempt: 2, p_error: 'bad', p_stale_minutes: T.staleRunMinutes,
    p_max_attempts: T.maxAttempts });
});

test('series: arguments, numeric strings to numbers, 22023 → SeriesError, other errors name the series', async () => {
  const { client, calls } = mockDatabase((op) => {
    if (op.args.p_series === 'sessions') return { data: [
      { day: '2026-06-01', value: '12', denominator: null, coverage: 'measured' },
      { day: '2026-06-02', value: null, denominator: null, coverage: 'not_measured' }], error: null };
    if (op.args.p_series === 'goal_conversions') return { data: null, error: { code: '22023', message: 'unknown goal g9' } };
    return { data: null, error: { code: '57014', message: 'timeout' } };
  });
  const store = new SupabaseStore(client);
  assert.deepEqual(await store.series(SITE, 'sessions', '2026-06-01', '2026-06-02', null), [
    { day: '2026-06-01', value: 12, denominator: null, coverage: 'measured' },
    { day: '2026-06-02', value: null, denominator: null, coverage: 'not_measured' }]);
  assert.deepEqual(calls[0].args, { p_site_id: SITE, p_series: 'sessions', p_from: '2026-06-01', p_to: '2026-06-02', p_subject: null });
  await assert.rejects(store.series(SITE, 'goal_conversions', '2026-06-01', '2026-06-02', { goal_id: 'g9' }),
    (e) => e instanceof SeriesError && e.code === '22023');
  await assert.rejects(store.series(SITE, 'page_views', '2026-06-01', '2026-06-02', null),
    (e) => !(e instanceof SeriesError) && /page_views: timeout/.test(e.message));
});

test('changes and alerts use site-day bounds and site days (Stockholm)', async () => {
  const { client, calls } = mockDatabase((op) => {
    if (op.table === 'site_changes') return { data: [
      { changed_at: '2026-06-10T22:30:00Z', kind: 'setting', setting: 'tracking_mode', source: 'site_change_log' }], error: null };
    if (op.table === 'uptime_alerts') return { data: [
      { id: 'u1', kind: 'down', opened_at: '2026-06-10T21:59:00Z', resolved_at: null }], error: null };
    if (op.table === 'pipeline_alerts') return { data: [
      { id: 'p1', pipeline: 'tracking', opened_at: '2026-06-09T08:00:00Z', resolved_at: '2026-06-11T23:00:00Z' }], error: null };
    if (op.table === 'conversion_alerts') return { data: [
      { id: 'c1', kind: 'goal_silent', subject: 'g1', opened_at: '2026-06-05T08:00:00Z', resolved_at: null }], error: null };
    return { data: [], error: null };
  });
  const store = new SupabaseStore(client);
  assert.deepEqual(await store.changes(SITE, '2026-06-01', '2026-06-11', 'Europe/Stockholm'), [
    { changed_at: '2026-06-10T22:30:00Z', day: '2026-06-11', kind: 'setting', setting: 'tracking_mode', source: 'site_change_log' }]);
  const ch = calls[0];
  assert.deepEqual(ch.conditions.filter((c) => c.column === 'changed_at').map((c) => [c.op, c.value]),
    [['gte', '2026-05-31T22:00:00.000Z'], ['lt', '2026-06-11T22:00:00.000Z']]);
  const alerts = await store.alerts(SITE, '2026-06-01', '2026-06-11', 'Europe/Stockholm');
  assert.deepEqual(alerts, [
    { table: 'uptime_alerts', id: 'u1', kind: 'down', subject: null, opened_day: '2026-06-10', resolved_day: null },
    { table: 'pipeline_alerts', id: 'p1', kind: 'tracking', subject: null, opened_day: '2026-06-09', resolved_day: '2026-06-12' },
    { table: 'conversion_alerts', id: 'c1', kind: 'goal_silent', subject: 'g1', opened_day: '2026-06-05', resolved_day: null }]);
  for (const op of calls.slice(1)) {
    assert.deepEqual(op.conditions.find((c) => c.column === 'opened_at'), { op: 'lt', column: 'opened_at', value: '2026-06-11T22:00:00.000Z' });
    assert.deepEqual(op.filters, [['site_id', SITE]]);
  }
  assert.match(calls.find((c) => c.table === 'pipeline_alerts').columns, /pipeline/);
  assert.match(calls.find((c) => c.table === 'conversion_alerts').columns, /subject/);
});

test('excludedDays: non-partial quality rows of the same target or site-wide, plus the target\'s anomalies, clipped', async () => {
  const { client } = mockDatabase((op) => {
    if (op.table === 'measurement_quality_periods') return { data: [
      { series: 'all', subject: null, day_from: '2026-05-30', day_to: '2026-06-01', status: 'missing' },
      { series: 'form_starts', subject: { form_id: 'a' }, day_from: '2026-06-03', day_to: '2026-06-03', status: 'suspected_fault' },
      { series: 'form_starts', subject: { form_id: 'b' }, day_from: '2026-06-04', day_to: '2026-06-04', status: 'suspected_fault' },
      { series: 'sessions', subject: null, day_from: '2026-06-05', day_to: '2026-06-05', status: 'confirmed_fault' }], error: null };
    if (op.table === 'measurement_anomalies') return { data: [
      { subject: { form_id: 'a' }, day_from: '2026-06-07', day_to: '2026-06-12' },
      { subject: { form_id: 'b' }, day_from: '2026-06-08', day_to: '2026-06-08' }], error: null };
    return { data: [], error: null };
  });
  const store = new SupabaseStore(client);
  const days = await store.excludedDays(SITE, 'form_starts', { form_id: 'a' }, '2026-06-01', '2026-06-10');
  assert.deepEqual([...days].sort(), ['2026-06-01', '2026-06-03', '2026-06-07', '2026-06-08', '2026-06-09', '2026-06-10']);
});

test('open incidents carry their current diagnosis, oldest first; anomalies map p and tests_in_family', async () => {
  const anomaly = { id: 'a1', series: 'sessions', subject: {}, kind: 'drop', method: 'daily', day_from: '2026-06-01',
    day_to: '2026-06-02', observed: '3', expected: { median: '100', low: 80, high: 120 }, score: '-9.5', p: '1e-12',
    tests_in_family: '4', status: 'open', incident_id: 'i1' };
  const { client, calls } = mockDatabase((op) => {
    if (op.table === 'measurement_incidents') return { data: [
      { id: 'i1', day_from: '2026-06-01', day_to: '2026-06-02', status: 'open', headline_cause: 'measurement_fault',
        headline_support: 'moderate', immediate: false, current_diagnosis_id: 'd1' },
      { id: 'i2', day_from: '2026-06-02', day_to: '2026-06-02', status: 'open', headline_cause: 'unknown',
        headline_support: 'none', immediate: false, current_diagnosis_id: null }], error: null };
    if (op.table === 'measurement_incident_diagnoses') return { data: [
      { id: 'd1', seq: 1, rules_version: DIAGNOSIS_RULES_VERSION, headline_cause: 'measurement_fault', hypotheses: [], evidence: [] }], error: null };
    if (op.table === 'measurement_anomalies') return { data: [anomaly], error: null };
    return { data: [], error: null };
  });
  const store = new SupabaseStore(client);
  const inc = await store.openIncidents(SITE);
  assert.deepEqual(inc.map((i) => [i.id, i.current?.id ?? null, i.current?.headline ?? null]),
    [['i1', 'd1', 'measurement_fault'], ['i2', null, null]]);
  assert.deepEqual(calls.find((c) => c.table === 'measurement_incident_diagnoses').conditions, [{ op: 'in', column: 'id', value: ['d1'] }]);
  const [a] = await store.openAnomalies(SITE);
  assert.deepEqual([a.observed, a.expected.median, a.score, a.p, a.tests_in_family], [3, 100, -9.5, 1e-12, 4]);
  const before = calls.length;
  assert.deepEqual(await store.incidentAnomalies([]), []);
  assert.equal(calls.length, before);   // no query for an empty list
  await store.incidentAnomalies(['i1']);
  assert.deepEqual(calls.at(-1).conditions, [{ op: 'in', column: 'incident_id', value: ['i1'] }]);
});

test('topForms and botDays', async () => {
  const { client, calls } = mockDatabase((op) => {
    if (op.rpc === 'mi_top_forms') return { data: [{ form_id: 'a' }, { form_id: 'b' }], error: null };
    if (op.table === 'aggregate_filtered_daily') return { data: [
      { day: '2026-06-02', hits: 5 }, { day: '2026-06-01', hits: 3 }, { day: '2026-06-02', hits: '7' }], error: null };
    return { data: [], error: null };
  });
  const store = new SupabaseStore(client);
  assert.deepEqual(await store.topForms(SITE, '2026-05-14', '2026-06-10', 10), ['a', 'b']);
  assert.deepEqual(calls[0].args, { p_site_id: SITE, p_from: '2026-05-14', p_to: '2026-06-10', p_limit: 10 });
  assert.deepEqual(await store.botDays(SITE, '2026-06-01', '2026-06-02'), [{ day: '2026-06-01', hits: 3 }, { day: '2026-06-02', hits: 12 }]);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test tests/foundation/mi-supabase-store.test.mjs`
Expected: FAIL with `Cannot find module` for `supabase-store.ts`.

- [ ] **Step 3: Write `supabase-store.ts`**

```ts
// Store over the service-role client (spec §7.4). The run contract goes through the mi_* RPCs (Task 6 migration);
// reads go through get_measurement_series, mi_top_forms, site_changes, the three alert tables and
// aggregate_filtered_daily. Instants are turned into site days with _shared/site-time.ts only.
import type { SeriesKey, SeriesPoint } from './series.ts';
import type { AlertRow, AlertTable, AnomalyRow, BotDay, ChangeRow, Subject } from './collect.ts';
import type { IncidentRow } from './incidents.ts';
import type { ApplyPayload, Claim, Store } from './run.ts';
import { DETECTOR_SETTLE_HOURS, SeriesError, StaleRunError } from './run.ts';
import { DETECTOR_VERSION, DIAGNOSIS_RULES_VERSION, MI_RUN_CONTRACT, THRESHOLDS as T } from './thresholds.ts';
import { addDays, dayInZone, rangeBoundsInZone } from '../site-time.ts';

interface DbError { code?: string; message: string }
// deno-lint-ignore no-explicit-any
interface Result { data: any; error: DbError | null }
/** The part of the supabase-js client the store uses. */
export interface Db {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<Result>;
  // deno-lint-ignore no-explicit-any
  from(table: string): any;
}
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

const ALERT_KIND: Record<AlertTable, string> = { uptime_alerts: 'kind', pipeline_alerts: 'pipeline', conversion_alerts: 'kind' };
const ANOMALY_COLS = 'id, series, subject, kind, method, day_from, day_to, observed, expected, score, p, tests_in_family, status, incident_id';
const VERSIONS = { p_detector_version: DETECTOR_VERSION, p_rules_version: DIAGNOSIS_RULES_VERSION };
const LIMITS = { p_stale_minutes: T.staleRunMinutes, p_max_attempts: T.maxAttempts };

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function rows(r: Result, what: string): Row[] {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return (r.data ?? []) as Row[];
}

function subjectOf(v: unknown): Subject {
  const s = (v && typeof v === 'object' ? v : {}) as Row;
  const out: Subject = {};
  if (typeof s.form_id === 'string') out.form_id = s.form_id;
  if (typeof s.goal_id === 'string') out.goal_id = s.goal_id;
  return out;
}

const sameSubject = (a: Subject, b: Subject) => (a.form_id ?? '') === (b.form_id ?? '') && (a.goal_id ?? '') === (b.goal_id ?? '');

function toAnomaly(r: Row): AnomalyRow {
  return {
    id: r.id, series: r.series, subject: subjectOf(r.subject), kind: r.kind, method: r.method,
    day_from: String(r.day_from), day_to: String(r.day_to), observed: Number(r.observed),
    expected: { median: Number(r.expected?.median), low: Number(r.expected?.low), high: Number(r.expected?.high) },
    score: Number(r.score), p: num(r.p), tests_in_family: Number(r.tests_in_family), status: r.status,
    incident_id: r.incident_id ?? null,
  };
}

export class SupabaseStore implements Store {
  db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  async recoverStaleRuns(): Promise<number> {
    const r = await this.db.rpc('mi_recover_stale_runs', { ...VERSIONS, ...LIMITS });
    if (r.error) throw new Error(`mi_recover_stale_runs: ${r.error.message}`);
    return Number(r.data ?? 0);
  }

  async claimSiteDays(limit: number): Promise<Claim[]> {
    const data = rows(await this.db.rpc('mi_claim_site_days', { p_limit: limit, ...VERSIONS,
      p_contract_version: MI_RUN_CONTRACT, p_catch_up_days: T.catchUpDays, p_settle_hours: DETECTOR_SETTLE_HOURS, ...LIMITS }),
    'mi_claim_site_days');
    return data.map((c) => ({ run_id: c.run_id, attempts: Number(c.attempts), site_id: c.site_id, day: String(c.day),
      timezone: c.timezone, goal_ids: c.goal_ids ?? [] }));
  }

  async applySiteDay(claim: Claim, payload: ApplyPayload): Promise<void> {
    const r = await this.db.rpc('mi_apply_site_day', { p_run_id: claim.run_id, p_attempt: claim.attempts, p_payload: payload });
    if (!r.error) return;
    if (r.error.code === '55000') throw new StaleRunError(claim.run_id);
    throw new Error(`mi_apply_site_day: ${r.error.message}`);
  }

  async failRun(claim: Claim, error: string): Promise<void> {
    const r = await this.db.rpc('mi_fail_run', { p_run_id: claim.run_id, p_attempt: claim.attempts, p_error: error, ...LIMITS });
    if (r.error) throw new Error(`mi_fail_run: ${r.error.message}`);
  }

  async series(siteId: string, key: SeriesKey, from: string, to: string, subject: Subject | null): Promise<SeriesPoint[]> {
    const r = await this.db.rpc('get_measurement_series',
      { p_site_id: siteId, p_series: key, p_from: from, p_to: to, p_subject: subject });
    if (r.error) {
      if (r.error.code === '22023') throw new SeriesError('22023', r.error.message);
      throw new Error(`series ${key}: ${r.error.message}`);
    }
    return ((r.data ?? []) as Row[]).map((p) => ({ day: String(p.day), value: num(p.value), denominator: num(p.denominator),
      coverage: p.coverage }));
  }

  async topForms(siteId: string, from: string, to: string, limit: number): Promise<string[]> {
    return rows(await this.db.rpc('mi_top_forms', { p_site_id: siteId, p_from: from, p_to: to, p_limit: limit }), 'mi_top_forms')
      .map((f) => f.form_id);
  }

  async excludedDays(siteId: string, key: SeriesKey, subject: Subject, from: string, to: string): Promise<Set<string>> {
    const out = new Set<string>();
    const add = (a: string, b: string) => {
      for (let d = a < from ? from : a; d <= (b > to ? to : b); d = addDays(d, 1)) out.add(d);
    };
    const quality = rows(await this.db.from('measurement_quality_periods').select('series, subject, day_from, day_to, status')
      .eq('site_id', siteId).neq('status', 'partial').lte('day_from', to).gte('day_to', from), 'measurement_quality_periods');
    for (const q of quality) {
      if (q.series === 'all' || (q.series === key && sameSubject(subjectOf(q.subject), subject))) add(String(q.day_from), String(q.day_to));
    }
    const anomalies = rows(await this.db.from('measurement_anomalies').select('subject, day_from, day_to')
      .eq('site_id', siteId).eq('series', key).lte('day_from', to).gte('day_to', from), 'measurement_anomalies');
    for (const a of anomalies) if (sameSubject(subjectOf(a.subject), subject)) add(String(a.day_from), String(a.day_to));
    return out;
  }

  async openAnomalies(siteId: string): Promise<AnomalyRow[]> {
    return rows(await this.db.from('measurement_anomalies').select(ANOMALY_COLS).eq('site_id', siteId).eq('status', 'open'),
      'measurement_anomalies').map(toAnomaly);
  }

  async openIncidents(siteId: string): Promise<IncidentRow[]> {
    const incidents = rows(await this.db.from('measurement_incidents')
      .select('id, day_from, day_to, status, headline_cause, headline_support, immediate, current_diagnosis_id')
      .eq('site_id', siteId).eq('status', 'open').order('opened_at', { ascending: true }).order('id', { ascending: true }),
    'measurement_incidents');
    const ids = incidents.map((i) => i.current_diagnosis_id).filter((id): id is string => typeof id === 'string');
    const diagnoses = ids.length
      ? rows(await this.db.from('measurement_incident_diagnoses').select('id, seq, rules_version, headline_cause, hypotheses, evidence')
        .in('id', ids), 'measurement_incident_diagnoses')
      : [];
    const byId = new Map(diagnoses.map((d) => [d.id, d]));
    return incidents.map((i) => {
      const d = byId.get(i.current_diagnosis_id);
      return { id: i.id, day_from: String(i.day_from), day_to: String(i.day_to), status: i.status,
        headline_cause: i.headline_cause, headline_support: i.headline_support, immediate: !!i.immediate,
        current: d ? { id: d.id, seq: Number(d.seq), rules_version: d.rules_version, headline: d.headline_cause,
          hypotheses: d.hypotheses ?? [], evidence: d.evidence ?? [] } : null };
    });
  }

  async incidentAnomalies(incidentIds: string[]): Promise<AnomalyRow[]> {
    if (!incidentIds.length) return [];
    return rows(await this.db.from('measurement_anomalies').select(ANOMALY_COLS).in('incident_id', incidentIds),
      'measurement_anomalies').map(toAnomaly);
  }

  async changes(siteId: string, from: string, to: string, timezone: string): Promise<ChangeRow[]> {
    const { start, end } = rangeBoundsInZone(from, to, timezone);
    return rows(await this.db.from('site_changes').select('changed_at, kind, setting, source')
      .eq('site_id', siteId).gte('changed_at', start).lt('changed_at', end), 'site_changes')
      .map((c) => ({ changed_at: c.changed_at, day: dayInZone(c.changed_at, timezone), kind: c.kind, setting: c.setting,
        source: c.source }));
  }

  async alerts(siteId: string, from: string, to: string, timezone: string): Promise<AlertRow[]> {
    const { start, end } = rangeBoundsInZone(from, to, timezone);
    const out: AlertRow[] = [];
    for (const table of Object.keys(ALERT_KIND) as AlertTable[]) {
      const col = ALERT_KIND[table];
      const cols = `id, ${col}, ${table === 'conversion_alerts' ? 'subject, ' : ''}opened_at, resolved_at`;
      const data = rows(await this.db.from(table).select(cols).eq('site_id', siteId).lt('opened_at', end)
        .or(`resolved_at.is.null,resolved_at.gte.${start}`), table);
      for (const a of data) {
        out.push({ table, id: a.id, kind: a[col], subject: a.subject ?? null, opened_day: dayInZone(a.opened_at, timezone),
          resolved_day: a.resolved_at ? dayInZone(a.resolved_at, timezone) : null });
      }
    }
    return out;
  }

  async botDays(siteId: string, from: string, to: string): Promise<BotDay[]> {
    const data = rows(await this.db.from('aggregate_filtered_daily').select('day, hits')
      .eq('site_id', siteId).gte('day', from).lte('day', to), 'aggregate_filtered_daily');
    const sum = new Map<string, number>();
    for (const r of data) sum.set(String(r.day), (sum.get(String(r.day)) ?? 0) + Number(r.hits ?? 0));
    return [...sum.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, hits]) => ({ day, hits }));
  }
}
```

- [ ] **Step 4: Run the store test**

Run: `node --test tests/foundation/mi-supabase-store.test.mjs`
Expected: PASS (6 tests).

- [ ] **Step 5: Write the failing edge test**

Create `tests/foundation/measurement-intel-edge.test.mjs`:

```js
// measurement-intel Edge Function (spec §7.4, §14.2): cron secret gate, one runOnce over SupabaseStore, no outbound
// fetch (loadEdge fails on any), verify_jwt off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadEdge, mockDatabase } from './edge-harness.mjs';

const SECRET = 's'.repeat(64);
const post = (secret, method = 'POST') => new Request('https://x.test/functions/v1/measurement-intel',
  { method, headers: secret ? { 'x-cron-secret': secret } : {} });

function db() {
  let claims = 0;
  return mockDatabase((op) => {
    if (op.rpc === 'measurement_intel_cron_secret_matches') return { data: op.args.p_secret === SECRET, error: null };
    if (op.rpc === 'mi_recover_stale_runs') return { data: 0, error: null };
    if (op.rpc === 'mi_claim_site_days') return claims++ === 0
      ? { data: [{ run_id: 'r1', attempts: 1, site_id: 'site-1', day: '2026-06-10', timezone: 'UTC', goal_ids: [] }], error: null }
      : { data: [], error: null };
    if (op.rpc === 'mi_top_forms') return { data: [], error: null };
    if (op.rpc === 'get_measurement_series') return { data: [], error: null };
    if (op.rpc === 'mi_apply_site_day') return { data: null, error: null };
    return { data: [], error: null };
  });
}

test('only POST with the cron secret runs; nothing else is called without it', async () => {
  for (const [secret, method, status] of [[SECRET, 'GET', 405], [null, 'POST', 401], ['x'.repeat(64), 'POST', 401]]) {
    const { client, calls } = db();
    const res = await loadEdge('measurement-intel', client)(post(secret, method));
    assert.equal(res.status, status);
    assert.ok(calls.every((c) => c.rpc === 'measurement_intel_cron_secret_matches'), JSON.stringify(calls.map((c) => c.rpc ?? c.table)));
  }
});

test('a claimed site day is evaluated and applied once; the summary is returned', async () => {
  const { client, calls } = db();
  const res = await loadEdge('measurement-intel', client)(post(SECRET));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.days, 1);
  assert.equal(body.failed, 0);
  const applies = calls.filter((c) => c.rpc === 'mi_apply_site_day');
  assert.equal(applies.length, 1);
  assert.equal(applies[0].args.p_run_id, 'r1');
  assert.equal(applies[0].args.p_attempt, 1);
  assert.deepEqual(applies[0].args.p_payload.anomalies, []);   // no history → no anomaly
  assert.equal(calls.filter((c) => c.rpc === 'mi_claim_site_days').length, 2);
  // Shadow mode: the function never touches a notify column or sends anything.
  assert.ok(calls.every((c) => c.type !== 'update'));
});

test('a failing run answers 500 without details', async () => {
  const { client } = mockDatabase((op) => {
    if (op.rpc === 'measurement_intel_cron_secret_matches') return { data: true, error: null };
    return { data: null, error: { code: 'XX000', message: 'database down' } };
  });
  const res = await loadEdge('measurement-intel', client)(post(SECRET));
  assert.equal(res.status, 500);
  assert.deepEqual(await res.json(), { error: 'run failed' });
});

test('config.toml turns verify_jwt off for the function', () => {
  const toml = readFileSync(new URL('../../supabase/config.toml', import.meta.url), 'utf8');
  assert.match(toml, /\[functions\.measurement-intel\]\s*\nverify_jwt = false/);
});
```

- [ ] **Step 6: Run it to verify it fails**

Run: `node --test tests/foundation/measurement-intel-edge.test.mjs`
Expected: FAIL: `ENOENT` for `supabase/functions/measurement-intel/index.ts`, and the config test fails on the missing block.

- [ ] **Step 7: Write the Edge Function and the config entry**

Create `supabase/functions/measurement-intel/index.ts`:

```ts
import { createClient } from '../_shared/supabase.ts';
import { runOnce } from '../_shared/measurement-intel/run.ts';
import { SupabaseStore } from '../_shared/measurement-intel/supabase-store.ts';

// Hourly from pg_cron (x-cron-secret, checked against a vault secret; verify_jwt is off in config.toml).
// Measurement Intelligence in shadow mode (spec 2026-12-16 §7.4, §14.2): claims settled site days, writes anomalies,
// incidents, diagnoses and quality periods with visible_to_owner = false. No email, no AI call.
const BUDGET_MS = 45_000;   // stop claiming before the cron's 60 s http timeout

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

  const { data: ok } = await supabase.rpc('measurement_intel_cron_secret_matches', { p_secret: req.headers.get('x-cron-secret') });
  if (ok !== true) return new Response('Unauthorized', { status: 401 });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  try {
    return json(await runOnce(new SupabaseStore(supabase), { deadlineMs: Date.now() + BUDGET_MS }));
  } catch (e) {
    console.error('measurement-intel run failed', (e as Error)?.message ?? e);
    return json({ error: 'run failed' }, 500);
  }
});
```

In `supabase/config.toml`, directly after the `[functions.pipeline-freshness]` block (`verify_jwt = false` and its blank line), add:

```toml
[functions.measurement-intel]
verify_jwt = false

```

- [ ] **Step 8: Run both Task 7 tests and the guard suites**

Run: `node --test tests/foundation/mi-supabase-store.test.mjs tests/foundation/measurement-intel-edge.test.mjs tests/foundation/edge-function-tables.test.mjs tests/foundation/site-day-static.test.mjs tests/foundation/supabase-js-pin.test.mjs tests/foundation/reported-channel-boundaries.test.mjs`
Expected: PASS. `site-day-static` passes because the store cuts days only with `dayInZone` / `rangeBoundsInZone`; `supabase-js-pin` passes because the function imports `createClient` from `../_shared/supabase.ts`.

- [ ] **Step 9: Commit**

```bash
git add supabase/functions/_shared/measurement-intel/supabase-store.ts supabase/functions/measurement-intel/index.ts supabase/config.toml tests/foundation/mi-supabase-store.test.mjs tests/foundation/measurement-intel-edge.test.mjs
git commit -m "feat(mi): SupabaseStore over the run-contract RPCs and the hourly measurement-intel function"
```

**Deploy (after merge, in this order):** `supabase db push --remote --yes`, then `supabase functions deploy measurement-intel`.
Check the first cron runs:

```sql
select * from cron.job_run_details
 where jobid = (select jobid from cron.job where jobname = 'measurement-intel')
 order by start_time desc limit 5;
select status, count(*) from measurement_intel_runs group by status;
```

---

### Task 8: Backtest with splits, scenarios and gate metrics; read-only export

**Files:**
- Create: `tests/measurement-intel/fixtures/synthetic.mjs`
- Create: `scripts/measurement-intel/backtest.mjs`
- Create: `scripts/measurement-intel/export-series.mjs`
- Test: `tests/foundation/measurement-intel-backtest.test.mjs`

**Interfaces:**
- Consumes:
  - `MemoryStore` (Task 5): constructor `new MemoryStore({ site, now, series, forms, changes, alerts, botDays })`; public `now`, `alertsList`, `runs: RunRow[]`, `anomalies`, `incidents` (`id`, `status`, `immediate`, `day_from`, `day_to`, `headline_cause`, `headline_support`), `quality: Map<incidentId, QualityWrite[]>`.
  - `RunRow` (Task 5): `{ id, day, attempts, status, claimed_at (ms), detector_version, rules_version, error, counts }`.
  - `runOnce(store, opts?) → RunSummary` (`days`, `failed`, …) and `DETECTOR_SETTLE_HOURS` (Task 5).
  - `THRESHOLDS.fallbackDays`, `.sameWeekdayMin`, `.catchUpDays`, `DETECTOR_VERSION`, `DIAGNOSIS_RULES_VERSION` (Task 1).
  - `SUPPORT` (Task 3), `targetKey` (Task 4).
  - `SERIES`, `SERIES_KEYS`, `seriesForChange` (PR 1 `series.ts`).
  - `addDays`, `dayInZone`, `rangeBoundsInZone`, `zonedMidnightUtc` (`_shared/site-time.ts`).
  - SQL: `get_measurement_series`, `mi_top_forms(p_site_id, p_from, p_to, p_limit)` (Task 6), `site_changes`, the three alert tables, `aggregate_filtered_daily`.
- Produces:
  - Dataset (JSON; the export's output and the backtest's input): `{ version: 1, from, to, site: { timezone, goal_ids }, forms: string[], series: Record<targetKey, SeriesPoint[]>, changes: ChangeRow[], alerts: AlertRow[], botDays: BotDay[] }`. It holds aggregate daily counts and configuration only.
  - `syntheticSite({ days = 200, start = '2026-01-05', seed = 7 } = {})` → dataset (fixture).
  - From `backtest.mjs`:
    - `SCENARIOS: Record<name, { cls: 'technical' | 'real' | 'bot' | 'config', len, span, expect?, factor?, sustained?, setting? }>`.
    - `rng(seed) → () => number`.
    - `injectFault(data, { kind, day })` → `{ data, label: { name, from, to } | null, skipped?: string }`.
    - `splitDays(data, seed = 0)` → `{ dev, validation, test }`, each `{ from, to, seed }`.
    - `resampleWeeks(data, seed)` → dataset.
    - `replay(data, { from?, to?, onDay? } = {})` → `{ from, to, evaluated, anomalies, incidents: ReplayIncident[] }`.
    - `summarize(result, labels = [])` → `Summary`.
    - `runBacktest(data, { split = 'dev', seed = 0, repeats = 1, labels = [] } = {})` → `Backtest`.
    - `gateMetrics(backtest)` → `Gate`.
    - A CLI.
  - `ReplayIncident = { id, opened, resolved, immediateOn, day_from, day_to, headline, support, confirmedFault }`. `opened`, `resolved` and `immediateOn` are evaluation days. `confirmedFault` is true once any quality row of the incident was `confirmed_fault`.
  - `Backtest = { split, range, versions: { detector, rules }, runs: [{ scenario, cls, day, label, result }], natural: ReplayResult[], base: Summary | null, skipped: string[] }`.
  - `Gate`:
    - metrics: `recallTechnical`, `technicalHeadlineOk`, `precision`, `falseConfirmedFault`, `realChangeAsFault`, `realChangeOk`, `botOk`, `configOk`, `ttd`, `ttr`, `immediatePer30Days`, `digestDaysPerWeek`, `falseAlarms`;
    - `pass: { recall, precision, noFalseConfirmed, realChange, emailBudget }`.
  - From `export-series.mjs`:
    - `checkArgs({ site, from, to, out }, repoRoot)` → an error message or `null`;
    - CLI `node scripts/measurement-intel/export-series.mjs <site-uuid> <from> <to> [outDir]`. `outDir` defaults to `MI_DATA_DIR`; bad arguments exit with code 2.

**How the replay maps to production.** Each day of history is evaluated once, in order, by the same `runOnce()` the Edge Function calls. It runs against a `MemoryStore` whose clock (`store.now`) is set to `DETECTOR_SETTLE_HOURS + 1` hours after the end of the evaluated site day. The days before the first replayed day are seeded as `ok` runs of the current versions, so the catch-up window (`catchUpDays`) claims only the replayed day.

An alert resolved after the evaluated day is seen as still open on that day, so there is no look-ahead. A failed run stops the replay with its error, because a backtest that skips days would hide a bug.

Emails are projected from incident events the way §12 will send them:
- one immediate email when an incident becomes `immediate`;
- a digest day for every evaluation day on which a non-immediate incident opened or any incident resolved.

**Splits (§14.1).** The measured days of a dataset are split by time into 60 % development, 20 % validation and 20 % test, and each split gets its own seed. A scenario's first day is drawn inside its split, at least `sameWeekdayMin` weeks plus one week after the first day. Its replay window `[day − 7, label end + 14]` may run past the split's last day so that recovery can be measured.

The test split is evaluated once per `DETECTOR_VERSION` + `DIAGNOSIS_RULES_VERSION`. The CLI prints both versions with the report. Re-tuning after looking at the test split needs a version bump.

**Scenarios (§14.1).** Each one mutates only `measured` points, so a `not_measured` day stays not measured. Rate series (`SERIES[k].rate`) scale numerator and denominator together.

| Class | Scenario | Mutation | Label | Expected |
|---|---|---|---|---|
| technical | `form_zero` | the first form's completions (and its completion rate's numerator) = 0 for 7 days | 7 days | detected; headline `measurement_fault` or `mixed` |
| technical | `consent_halved` | `consent_choices` and both parts of `analytics_accept_rate` halved for 7 days | 7 days | detected; headline `measurement_fault` or `mixed` |
| technical | `goal_double` | every `goal_conversions` target × 2 for 7 days | 7 days | detected (an upward fault is headlined `unknown` until PR 3 adds health evidence) |
| real | `traffic_up_30`, `traffic_up_80`, `traffic_down_40` | every series except `server_hits` × 1.3 / 1.8 / 0.6 from the day to the end | 14 days | no `measurement_fault`, `bot_traffic` or `mixed`; never `confirmed_fault` |
| real | `holiday_dip` | every series except `server_hits` × 0.5 for 4 days | 4 days | same |
| bot | `bot_burst` | one day with 3× the page views (or aggregate visits), the extra count in `botDays` | 1 day | `bot_traffic` or no incident |
| config | `tracking_mode` | a `tracking_mode` change on day c; `seriesForChange('tracking_mode')` halved from c to the end | 7 days | `configuration_change` or `mixed` inside; nothing opens in [c+7, c+13] |
| config | `goal_edited` | a `conversion_goals` change on day c; `goal_conversions` × 2 from c | 7 days | same |
| config | `timezone` | a `timezone` change on day c; every series except `server_hits` × 0.55 on day c only | 7 days | same |

Natural variation: `resampleWeeks` builds a block bootstrap of whole 7-day blocks from the first day, so weekdays are kept, and drops changes and alerts. Every incident it opens is a false alarm.

Deferred scenarios: they need data PR 2 does not have. They are listed in the self-review.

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

- [ ] **Step 2: Write the failing backtest test**

`tests/foundation/measurement-intel-backtest.test.mjs`:

```js
// Backtest smoke test on the synthetic fixture (spec §14.1, §17): splits, a clean history, every scenario class with
// its expected headline, the §14.3 gate metrics, natural variation, no look-ahead, and the export's refusals.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { syntheticSite } from '../measurement-intel/fixtures/synthetic.mjs';
import { SCENARIOS, gateMetrics, injectFault, replay, resampleWeeks, runBacktest, splitDays }
  from '../../scripts/measurement-intel/backtest.mjs';
import { addDays } from '../../supabase/functions/_shared/site-time.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const EXPORT = path.join(REPO, 'scripts/measurement-intel/export-series.mjs');
const SITE = '11111111-1111-4111-8111-111111111111';
const STABLE = '2026-02-16';   // fixture start + 6 weeks: the same-weekday baseline applies from here
const DEV = await runBacktest(syntheticSite(), { split: 'dev' });
const overlapping = (run) => run.result.incidents.filter((i) => i.day_from <= run.label.to && i.day_to >= run.label.from);
const ofClass = (cls) => DEV.runs.filter((r) => r.cls === cls);

test('the fixture is deterministic', () => {
  assert.deepEqual(syntheticSite(), syntheticSite());
  assert.equal(syntheticSite().series['sessions||'].length, 200);
});

test('splitDays: 60/20/20 of the measured days by time, one seed per split', () => {
  assert.deepEqual(splitDays(syntheticSite()), {
    dev: { from: '2026-01-05', to: '2026-05-04', seed: 1 },
    validation: { from: '2026-05-05', to: '2026-06-13', seed: 2 },
    test: { from: '2026-06-14', to: '2026-07-23', seed: 3 },
  });
  assert.equal(splitDays(syntheticSite(), 10).test.seed, 13);
});

test('a clean synthetic history opens nothing once the same-weekday baseline exists', async () => {
  const data = syntheticSite();
  const result = await replay(data, { from: STABLE });
  assert.equal(result.to, data.to);
  assert.equal(result.evaluated, 158, 'every day from STABLE to the last day, once');
  assert.equal(result.incidents.length, 0);
  assert.equal(result.anomalies, 0);
});

test('known limitation: the 28-day fallback may flag weekend days before six same-weekday weeks exist', async () => {
  // Pinned so a baseline change is a visible decision; the PR 4 gate reads it from real data (spec §7.3).
  const result = await replay(syntheticSite());
  assert.equal(result.from, '2026-02-02', 'the default starts after fallbackDays of history');
  assert.equal(result.evaluated, 172);
  for (const i of result.incidents) {
    assert.ok(i.day_to < STABLE, `${i.day_from} is inside the fallback period`);
    assert.ok([0, 6].includes(new Date(`${i.day_from}T00:00:00Z`).getUTCDay()), `${i.day_from} is a weekend day`);
  }
});

test('every scenario ran on the dev split', () => {
  assert.deepEqual(DEV.skipped, []);
  assert.deepEqual(DEV.runs.map((r) => r.scenario), Object.keys(SCENARIOS));
  for (const r of DEV.runs) {
    assert.ok(r.day >= '2026-02-23' && r.day <= DEV.range.to, `${r.scenario} on ${r.day} inside dev after the baseline`);
  }
  assert.deepEqual(DEV.versions, { detector: 'mi-detector-2', rules: 'mi-diagnosis-2' });
});

test('technical faults are detected; form_zero and consent_halved are headlined measurement_fault or mixed', () => {
  assert.deepEqual(ofClass('technical').map((r) => r.scenario), ['form_zero', 'consent_halved', 'goal_double']);
  for (const r of ofClass('technical')) {
    const hits = overlapping(r);
    assert.ok(hits.length > 0, `${r.scenario} on ${r.day} detected`);
    const expect = SCENARIOS[r.scenario].expect;
    if (expect) assert.ok(hits.some((i) => expect.includes(i.headline)), `${r.scenario}: ${hits.map((i) => i.headline)}`);
  }
});

test('real changes are never headlined a fault, a bot or mixed, and never confirm a fault', () => {
  assert.equal(ofClass('real').length, 4);
  for (const r of ofClass('real')) {
    for (const i of r.result.incidents) {
      assert.ok(!['measurement_fault', 'bot_traffic', 'mixed'].includes(i.headline), `${r.scenario}: ${i.headline} ${i.day_from}`);
      assert.equal(i.confirmedFault, false, `${r.scenario}: ${i.id}`);
    }
  }
});

test('a bot burst is headlined bot_traffic or opens nothing', () => {
  const [r] = ofClass('bot');
  for (const i of overlapping(r)) assert.equal(i.headline, 'bot_traffic', `${i.day_from}`);
});

test('a configuration change: configuration_change inside the window, no false alarm after it', () => {
  assert.deepEqual(ofClass('config').map((r) => r.scenario), ['tracking_mode', 'goal_edited', 'timezone']);
  for (const r of ofClass('config')) {
    const c = r.day;
    assert.ok(overlapping(r).some((i) => ['configuration_change', 'mixed'].includes(i.headline)),
      `${r.scenario}: ${overlapping(r).map((i) => i.headline)}`);
    for (const i of r.result.incidents) {
      assert.ok(!(i.day_from >= addDays(c, 7) && i.day_from <= addDays(c, 13)), `${r.scenario}: opened ${i.day_from}`);
      assert.ok(!(i.headline === 'measurement_fault' && i.day_from >= addDays(c, 7)), `${r.scenario}: fault ${i.day_from}`);
    }
  }
});

test('gate metrics on the dev split', () => {
  const m = gateMetrics(DEV);
  assert.equal(m.pass.recall, true, `recall ${m.recallTechnical}`);
  assert.equal(m.pass.noFalseConfirmed, true, `false confirmed ${m.falseConfirmedFault}`);
  assert.equal(m.pass.realChange, true, `real change as fault ${m.realChangeAsFault}`);
  for (const k of ['recallTechnical', 'realChangeAsFault', 'falseConfirmedFault', 'immediatePer30Days', 'digestDaysPerWeek', 'falseAlarms']) {
    assert.equal(typeof m[k], 'number', k);
  }
  assert.ok(m.precision === null || (m.precision >= 0 && m.precision <= 1));
  assert.deepEqual(Object.keys(m.ttd).sort(), Object.keys(SCENARIOS).sort());
  assert.deepEqual(Object.keys(m.pass).sort(), ['emailBudget', 'noFalseConfirmed', 'precision', 'realChange', 'recall']);
});

test('injections touch measured points only, never mutate the input, and skip what the site lacks', () => {
  const data = syntheticSite();
  const s = data.series['sessions||'];
  s[100] = { day: s[100].day, value: null, denominator: null, coverage: 'not_measured' };
  const day = s[100].day;
  const before = structuredClone(data);
  const { data: out, label } = injectFault(data, { kind: 'traffic_down_40', day });
  assert.equal(out.series['sessions||'][100].coverage, 'not_measured');
  assert.equal(out.series['sessions||'][100].value, null);
  assert.equal(out.series['sessions||'][101].value, Math.round(s[101].value * 0.6));
  assert.equal(out.series['sessions||'][150].value, Math.round(s[150].value * 0.6), 'sustained to the end');
  assert.equal(out.series['server_hits||'][101].value, data.series['server_hits||'][101].value, 'server hits are not traffic');
  assert.equal(out.series['analytics_accept_rate||'][101].denominator,
    Math.round(data.series['analytics_accept_rate||'][101].denominator * 0.6), 'a rate scales both parts');
  assert.deepEqual(label, { name: 'inject:traffic_down_40', from: day, to: addDays(day, 13) });
  assert.deepEqual(data, before, 'the input is not mutated');
  const cfg = injectFault(syntheticSite(), { kind: 'tracking_mode', day });
  assert.deepEqual(cfg.data.changes.map((c) => [c.day, c.setting, c.kind, c.source]), [[day, 'tracking_mode', 'setting', 'site_change_log']]);
  assert.equal(injectFault({ ...syntheticSite(), forms: [] }, { kind: 'form_zero', day }).skipped, 'no form');
  assert.throws(() => injectFault(syntheticSite(), { kind: 'nope', day }), /unknown scenario/);
});

test('resampleWeeks keeps whole weeks on their weekdays, is deterministic and drops changes and alerts', () => {
  const data = { ...syntheticSite(),
    changes: [{ changed_at: '2026-03-02T09:00:00.000Z', day: '2026-03-02', kind: 'setting', setting: 'timezone', source: 'site_change_log' }],
    alerts: [{ table: 'uptime_alerts', id: 'u1', kind: 'down', subject: null, opened_day: '2026-03-02', resolved_day: null }] };
  const a = resampleWeeks(data, 5);
  assert.deepEqual(a, resampleWeeks(data, 5));
  assert.equal(a.series['sessions||'].length, 196);
  assert.equal(a.series['sessions||'][0].day, data.from);
  assert.equal(a.to, addDays(data.from, 195));
  const week = (pts, w) => pts.slice(w * 7, w * 7 + 7).map((p) => p.value).join(',');
  const input = new Set(Array.from({ length: 28 }, (_, w) => week(data.series['sessions||'], w)));
  for (let w = 0; w < 28; w++) assert.ok(input.has(week(a.series['sessions||'], w)), `week ${w}`);
  assert.notDeepEqual(a.series['sessions||'], data.series['sessions||'].slice(0, 196));
  assert.deepEqual([a.changes, a.alerts], [[], []]);
});

test('an alert resolved later is still open on the evaluated day (no look-ahead)', async () => {
  const data = syntheticSite({ days: 60 });
  data.alerts = [{ table: 'uptime_alerts', id: 'u1', kind: 'down', subject: null, opened_day: '2026-02-20', resolved_day: '2026-02-25' }];
  const seen = [];
  await replay(data, { from: '2026-02-21', to: '2026-02-22', onDay: (day, store) => seen.push([day, store.alertsList[0]?.resolved_day ?? null]) });
  assert.deepEqual(seen, [['2026-02-21', null], ['2026-02-22', null]]);
});

test('export-series refuses an output directory inside the repo, a bad site id, a bad range and no directory', () => {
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
Expected: PASS (14 tests).

If a scenario test fails, read its message before touching anything. It names the scenario, the day and the headline. A failure there is a finding about the detector or the diagnosis (Tasks 1–5), not about the test. Fix the rule, bump `DETECTOR_VERSION` or `DIAGNOSIS_RULES_VERSION` if a shipped rule changes, and never loosen the expectation, which comes from spec §14.1.

- [ ] **Step 7: Run the backtest by hand**

Run: `node scripts/measurement-intel/backtest.mjs --synthetic --inject`

Expected: JSON with:
- `versions: { detector: 'mi-detector-2', rules: 'mi-diagnosis-2' }`;
- `sites.synthetic.backtest.skipped: []`;
- `sites.synthetic.backtest.metrics.pass` with `recall`, `noFalseConfirmed` and `realChange` true;
- `ttd`/`ttr` for every scenario;
- `sites.synthetic.falseAlarms` listing at most weekend days in February (the fallback limitation below).

Then run `--split validation` and `--split test --repeats 5` once each, and note the numbers in the PR description.

Known limitation: until a series has six same-weekday weeks, the baseline is the last 28 days (spec §7.3), which mixes weekdays and weekends. On a site with a strong weekly pattern, a weekend day in weeks 5–6 can open an incident. The test pins this instead of changing the baseline in this PR:
- incidents stay in shadow until the gate;
- the gate decides whether the fallback needs a weekday/weekend split, using `falseAlarms` and `digestDaysPerWeek` on real exports.

With real data (after merge, outside CI):
1. `MI_DATA_DIR=<dir outside the repo> node scripts/measurement-intel/export-series.mjs <site-uuid> <from> <to>`
2. `node scripts/measurement-intel/backtest.mjs "$MI_DATA_DIR"/*.json --inject --split dev`, with `MI_LABELS` set to the labels file.

Never commit the dataset, the labels or a report that names a site.

- [ ] **Step 8: Commit**

```bash
git add tests/measurement-intel/fixtures/synthetic.mjs scripts/measurement-intel/backtest.mjs scripts/measurement-intel/export-series.mjs tests/foundation/measurement-intel-backtest.test.mjs
git commit -m "feat(mi): backtest with time splits, §14.1 scenarios and gate metrics; read-only series export"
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
  `measurement_intel_cron_secret_matches`). `runOnce()` (`_shared/measurement-intel/run.ts`): recover → claim →
  `evaluateSiteDay()` → apply, over a `Store` (`supabase-store.ts`; tests and the backtest use `memory-store.ts`).
- **Run contract (§7.4):** `measurement_intel_runs`, one row per site day and version. RPCs `mi_recover_stale_runs`,
  `mi_claim_site_days`, `mi_apply_site_day` (one transaction; raises when the attempt is not the current one),
  `mi_fail_run`. One running run per site, stale after 15 min, failed after 3 attempts, at most 3 days of catch-up,
  oldest first, never today or a day before its collectors' settle hours.
- **Baseline:** every number is in `thresholds.ts` (`DETECTOR_VERSION`). Bonferroni cut over the site's family of tests;
  after a `MATERIAL_SETTINGS` change on day c, [c, c+6] is scored on the old baseline and from c+7 only new-method
  days count (`insufficient_history` until there are enough). `not_measured`/`unknown` days never count.
- **Diagnosis:** `diagnosis.ts` is deterministic (`DIAGNOSIS_RULES_VERSION`); the §8 guards each have a test.
  History is append-only (`measurement_incident_diagnoses`, `current_diagnosis_id`). Time overlap alone never groups.
  `confirmed_fault` needs evidence with `direct: true` (`mi-confirmed-fault.test.mjs`).
- **Shadow until the gate:** `visible_to_owner` is false; owners see no anomaly, incident, diagnosis or incident quality
  row; admins (`has_role`) see all. No email, AI call or notify column. Bump a version on any rule change.
- **Backtest:** `node scripts/measurement-intel/backtest.mjs --synthetic --inject [--split dev|validation|test]`
  (CI fixture in `tests/measurement-intel/fixtures/`). Splits 60/20/20 by time; the test split once per version.
  Real data: `export-series.mjs <site> <from> <to>` writes to `MI_DATA_DIR`, which must be outside the repo; real
  exports, labels and reports are never committed. Known limitation: the 28-day fallback (before six same-weekday
  weeks) can flag weekend days on sites with a strong weekly pattern.
- Retention: `measurement_intel_retention()` (cron `25 4 * * *`): change log site cutoff but ≥ 400 days; external
  conversions at the site cutoff; anomalies, incidents (with their diagnoses and quality rows) and other quality
  periods when `day_to` is older than `least(site cutoff, 400)` days; runs after 400 days.
```

- [ ] **Step 2: Run the guard tests**

Run: `node --test tests/foundation/reported-channel-boundaries.test.mjs tests/foundation/site-day-static.test.mjs tests/foundation/edge-function-tables.test.mjs tests/foundation/migration-dates.test.mjs`
Expected: PASS. A failure names the new file that breaks the rule; fix that file, not the test.

- [ ] **Step 3: Run the full foundation suite and the build**

Run: `node --test tests/foundation/*.test.mjs`
Expected: PASS, no failures.

Then run `npm run build`. Expected: success. It starts with the ontology `--check` and the tracker pin, and neither changes in this PR.

- [ ] **Step 4: Update the index row**

In `docs/superpowers/plans/2026-12-16-measurement-intelligence-index.md`, row 2's status becomes:
- `implemented, PR #<n> open` when the PR opens;
- `merged #<n>, db pushed + deployed <date>, shadow` once it is merged and deployed.

- [ ] **Step 5: Commit**

```bash
git add CLAUDE.md docs/superpowers/plans/2026-12-16-measurement-intelligence-index.md
git commit -m "docs: Measurement Intelligence detector conventions (run contract, shadow, backtest)"
```

After merge:
1. `supabase db push --remote --yes`
2. `supabase functions deploy measurement-intel`
3. Check the first cron run (Task 7, deploy notes).

Nothing reaches the dashboard, so no dist FTP is needed.

---

## Self-review

**1. Spec coverage (rev 2)**

| Spec | Where |
|---|---|
| §7.1–§7.2 series, coverage per collector | PR 1/1b; read through `Store.series` (Task 5), `SupabaseStore` (Task 7) |
| §7.3 baseline: daily robust, weekly Poisson, rate, MAD = 0, overdispersion, insufficient history | Task 1 |
| §7.3 Bonferroni family | Task 1 (`testsInFamily`), Task 5 (family size per site day) |
| §7.3 transition window and re-baseline | Task 1 (`rebaselineFrom`), Task 5 (`rebaselineDay`), Task 8 (config scenarios) |
| §7.3 settle hours | Task 1 (`SETTLE_HOURS`), Task 5 (`DETECTOR_SETTLE_HOURS`, `claimWindow`), Task 6 (SQL claim uses the same number) |
| §7.3 open / extend / resolve; unmeasured days skipped | Task 2 |
| §7.4 run contract (claim, stale recover, attempts, apply guard, order) | Task 5 (`MemoryStore`), Task 6 (RPCs, PGlite tests), Task 7 (`SupabaseStore`) |
| §7.5 cron, secret, deadline | Task 6 (cron :47, Vault secret), Task 7 (Edge Function) |
| §8 diagnosis rules and hard guards | Task 3 |
| §8.1 diagnosis history | Task 4 (`decideIncident`), Task 6 (`measurement_incident_diagnoses`, `current_diagnosis_id`) |
| §9.1 grouping by relation | Task 4 |
| §9.2 incidents, immediate flag | Task 4, Task 6 |
| §10 quality rows, direct-evidence confirm | Task 4 (`qualityRows`, `mi-confirmed-fault`), Task 6 (FK cascade) |
| §14.1 export, replay, splits, scenarios, natural variation, report | Task 8 |
| §14.2 shadow (MI tables) | Task 6 (RLS, `mi-shadow` PGlite tests) |
| §14.3 metrics 1–4, 7, 8 | Task 8 (`gateMetrics`) |
| §15 retention | Task 6 |
| §17 unit, PGlite and boundary tests in this PR's scope; backtest smoke test with one real change per class | Tasks 1–8 |

Outside PR 2, by design (§19):
- §11 tool layer, the `data_quality` field and the MCP/Ask AI/Insights shadow → PR 4;
- §12 notifications and §14.3 metric 5 → PR 5;
- §16 UI → PR 3.

The shadow-boundaries test for tools and hooks (§14.2) lands with those consumers in PR 3/4. PR 2 pins the table-level part.

Deferred §14.1 scenarios, with the reason; each is added to `SCENARIOS` with the PR that brings its data:
- **One collector silent; snippet missing on all pages.** They need the PR 3 coverage rows from `get_data_quality`. In PR 2 a silent collector shows only as `not_measured` days, which the detector skips by design (§7.3).
- **Campaign: +100 % on one source while sibling rates hold; burst on one page or one country.** They need breakdown series (source, page, country), which PR 3 adds.
- **Aggregate burst filtered.** The synthetic site is not aggregate-only. It is covered on real exports of an aggregate site via `botDays`.

Known headline gap: `goal_double` is detected but headlined `unknown`, because an upward fault has no health evidence until PR 3. The test asserts detection only; the spec's expected `measurement_fault` or `mixed` applies from PR 3.

**2. Placeholder scan.** Each `<version>` stands for the output of `node scripts/next-migration.mjs measurement_incidents` (Global Constraints), never a typed date. `<n>`, `<date>`, `<site-uuid>`, `<from>`, `<to>` and `<dir outside the repo>` appear only in post-merge and hand-run instructions. There is no TBD, TODO or "similar to Task N".

**3. Type consistency.**
- Names: `targetKey` is `${series}|${form_id ?? ''}|${goal_id ?? ''}` in Task 4, the fixture keys, `MemoryStore.series` and `export-series.mjs`.
- `RunRow` fields in the Task 8 seed rows match Task 5.
- `ReplayIncident.support` takes `SUPPORT` values (Task 3).
- The headlines tested in Task 8 are members of `CAUSES` or are `mixed` or `unknown` (Task 3).
- `mi_top_forms(p_site_id, p_from, p_to, p_limit)` has the same argument order in Task 6, Task 7 and `export-series.mjs`.
- `DETECTOR_SETTLE_HOURS`, `claimWindow` and `runOnce` are used with Task 5's signatures.
- `THRESHOLDS.catchUpDays`, `.maxAttempts`, `.staleRunMinutes`, `.fallbackDays`, `.sameWeekdayMin` and `.transitionDays` are all defined in Task 1.

**4. Review Focus.** Each of the five lines has a named test in its owning task:
- 1 → Task 5 and Task 6;
- 2 → Task 4;
- 3 → Task 1 and Task 5, and also exercised end to end by the Task 8 config scenarios;
- 4 → Task 6;
- 5 → Task 2.
