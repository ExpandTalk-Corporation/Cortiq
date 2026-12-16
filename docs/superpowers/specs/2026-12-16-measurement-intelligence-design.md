# Measurement Intelligence

Status: rev 2 — 2026-12-16 · owner: Daniel. Rev 1 (scope) approved 2026-12-16; rev 2 answers the review of the same day:
production safety, run contract, statistics, UI, privacy and backtest metrics, each point checked against the code on
`main` (5c739817). §20 lists what the review asked for and where it was already solved, changed or deferred.
Builds on Measurement health (`2026-11-19-measurement-health-design.md`), the MCP architecture
(`2026-12-06-mcp-architecture-design.md`) and the jurisdiction shadow pattern (`docs/runbooks/jurisdiction-enforcement.md`).

Copy rule for everything below: CortIQ states *what the data shows* and *which causes the evidence supports*, with a
support level. Never "your leads dropped because of X" as a fact, never a campaign or season as the cause unless an
external source in the evidence supports it. Statistics alone never *confirm* a fault (§10).

---

## 1. Problem and goal

Anomalies in measurement data are usually found late, and often wrongly explained. When someone asks an AI assistant
(GA4's MCP, CortIQ's MCP, SentriSK's MCP) why leads rose or fell, the answer tends to be campaigns or seasons, while
the real cause is often a broken form, a renamed button that a goal depended on, a changed consent banner or a missing
snippet. CortIQ already has separate checks (uptime + snippet every 5 min, pipeline freshness and conversion alerts
hourly, measurement health), but nothing that:

- watches the main series of each site for unusual changes against a robust baseline;
- separates *missing data* from *zero*, per collector;
- groups related signals into one incident and weighs the possible causes against each other;
- remembers which periods of which metrics were measured badly, after the alert closes;
- gives Ask AI, MCP clients and Dashboard Insights the same facts, the same data-quality caveats and the same rules.

Goal: one shared **Measurement Intelligence layer** — detection, diagnosis, evidence, change history, data quality
and investigation tools — used by Ask AI, MCP and Dashboard Insights alike, with customer notifications only after
backtesting and shadow mode.

### Product frame

| Layer | Question | Owner |
|---|---|---|
| Analytics | What happens? | existing tabs, reports, MCP tools |
| Measurement Intelligence | Can we trust the numbers? | this spec |
| Website Intelligence | Does the site work? | phase 2 (uptime, Tracking Check today; WCAG, links, JS errors, CWV, content later) |
| Ask AI | Explain it, with the evidence | one panel on top of the shared tool layer (§11) |

```
Ask AI · MCP · Dashboard Insights
        │
Shared tool and permission layer  (authorize · validate · small counts · shadow filter · audit)   §11
        │
Measurement Intelligence  (detector · diagnosis · incidents · evidence · change history · data quality)   §5–§10
        │
Sources: CortIQ collectors · GA4 · GSC · Tracking Check · uptime · consent · server logs
```

No parallel systems: existing alerts, health checks, change logs, the MCP pipeline, `insight-facts`, the Ask AI panel
and the Alerts tab are reused and extended. Where a second copy exists today (Ask AI's own tool list), it is removed.

### Non-goals (v1)

- Statistical lead anomalies as a selling point. Prod has almost no conversion data (§2); the detector reports
  `insufficient_data` for those series and that is a correct answer.
- Tracker version per hit (phase 2, decided 2026-12-16).
- WCAG, broken links, JS errors, Core Web Vitals and site-content changes as evidence (phase 2; the evidence contract
  is fixed now, §6.2).
- Org members' access to site data (phase 2, §11.2).
- Intraday detection. The daily detector closes a day; intraday faults are already caught by the existing 5-minute
  and hourly checks, which keep their own path (§12) and feed incidents as evidence.

## 2. Data reality (prod, read-only, 2026-12-16)

| Source | Volume | Span |
|---|---|---|
| `conversion_events` | 2 rows (0 GA4-imported) | one day |
| `aggregate_conversions_daily` | 0 rows | — |
| `form_sessions` | ~220 rows, 4 sites | 7 months |
| `tracking_sessions` | ~16 k, 7 sites | 12 months |
| `page_views` | ~43 k, 7 sites | 8 months |
| `cookie_consents` | ~5 k, 3 sites | 5 months |
| `aggregate_sources_daily` | 2 sites | 6 weeks |

Consequences for the design:

- Most series are low-volume. The statistics must work on counts of single digits per day without false alarms (§7.3).
- Aggregates only have ~6 weeks of history; raw tables keep up to the site's retention (default 365 days).
- The backtest (§14) has real history for traffic, page views, consent and forms, and must use injected faults for
  conversions. Seven sites are too few to split by site; the splits are by time (§14.1).

## 3. Concepts

| Term | Meaning | Stored |
|---|---|---|
| **Collector** | One way data reaches CortIQ: `tracker`, `aggregate_beacon`, `banner`, `server_adapter`, `import` | `series.ts` (§7.2) |
| **Observation** | One value of one series for one site day (or one breakdown value), with its coverage state | No — computed from source tables on demand |
| **Anomaly** | An observation (or run of days) outside the expected band of its series | `measurement_anomalies` |
| **Incident** | One or more related anomalies and existing alerts with one current diagnosis | `measurement_incidents` |
| **Diagnosis** | One versioned evaluation of an incident's evidence | `measurement_incident_diagnoses` (append-only) |
| **Evidence** | A typed fact supporting or contradicting a cause | `DiagnosticEvidence` (§6), stored with the diagnosis |
| **Data quality period** | A metric + period that was missing, partial or suspected/confirmed faulty | `measurement_quality_periods` |
| **Change** | A real change to a setting, the tracker on the site or an import | `site_change_log` + existing logs (§5) |
| **Run** | One evaluation of one site day by one contract version | `measurement_intel_runs` (§7.4) |
| **Feedback** | What the site owner says about an incident | `incident_feedback` — never a fact, never a rule input |

## 4. GA4 import

### 4.1 PR 0 (shipped, #282)

`external_conversions_daily` + `external_import_runs` (`20261231200018_ga4_external_conversions.sql`),
`replace_external_conversions(p_run_id, p_rows, p_status, p_through)`, `ga4-import/daily.ts` (`fetchAllPages`,
`completeThrough`). What already holds (tests in `tests/foundation/ga4-external-conversions.test.mjs`,
`ga4-import-daily.test.mjs`, `ga4-import-target.test.mjs`):

- re-importing a range replaces it, never adds; an overlapping range replaces only its own days;
- a **failed** run never deletes or writes: the RPC accepts only `ok`/`truncated`, and the function's catch only marks
  the run `failed`;
- a **truncated** run replaces only the days it read completely (`p_through = completeThrough(...)`, the day before
  the last day read); no complete day = nothing changes;
- a run can finish once (`FOR UPDATE` + `status = 'running'`); runs stuck `running` > 1 h are timed out by
  `measurement_intel_retention()`;
- `conversion_events` refuses `ga4_import` rows.

### 4.2 PR 1b: run contract for imports (P0)

Gaps found on `main`:

1. `replace_external_conversions` with `p_status = 'truncated'` and `p_through = NULL` replaces the whole range (the
   test "rows outside the run range are ignored…" does exactly that).
2. **An older run can overwrite a newer one.** The advisory lock (`hashtext`, per site + source) covers only the
   replace transaction, not the GA4 fetch; whichever run commits last wins. `external_conversions_daily.run_id` is
   never compared.
3. **No guard against parallel runs**: no index on `status = 'running'`, plain insert of the run row.

Fix (one migration, the RPC is redefined):

- `truncated` requires `p_through`; a null raises.
- Partial unique index `external_import_runs_one_running (site_id, source) WHERE status = 'running'`. `ga4-import`
  answers 409 "an import is already running" on the unique violation. Stuck runs still time out after 1 h.
- **Newest start wins, per day.** Inside the replace transaction, a day in the range is skipped when a row for it
  already carries a `run_id` whose run `started_at` is later than this run's. Skipped days are counted in the run
  (`skipped_days`), and a run where every day was skipped ends `superseded` (new status value). Combined with the
  one-running index this is belt and braces: the index stops the race, the day check stops an old run that was
  timed out and still commits.
- The lock key moves to `hashtextextended(...)` like the other locks in the repo.
- Tests (PGlite): truncated without `p_through` raises; a second `running` insert fails; an older run finishing
  after a newer one leaves the newer rows and ends `superseded`; a partially overlapping older run writes only the
  days no newer run covers.

Same finding, outside MI (§19): `gsc-sync` `syncMonth` deletes and inserts through two PostgREST calls, so a failed
insert leaves the month empty.

`external_conversions_daily` is the GA4 source for triangulation (§8). Vendor days are labelled with `VendorDaysNote`.

## 5. Change log (PR 1, shipped)

### 5.1 Existing logs (reused, not copied)

`ga_property_changes` (trigger), `site_legal_profile_log`, `policy_confirmations`, `server_log_imports`,
`external_import_runs` (§4), `sites.aggregate_enabled_at`, `sites.reported_channel_enabled_at`.

### 5.2 `site_change_log`

`20261231200019_site_change_log.sql`: `log_site_setting_changes()` on `sites` (`conversion_goals` as a diff via
`goal_changes()`, never selectors; `tracking_mode`, `aggregate_measurement`, `consent_setup`, `consent_cmp`,
`banner_language`, `timezone`, `session_timeout_minutes`, `is_active`), `gdpr_settings` (insert + update),
`site_uptime.snippet_version`, and `log_jurisdiction_tighten_change()` on `site_jurisdiction_tighten`. Tests:
`tests/foundation/site-change-log.test.mjs`.

### 5.3 One read path

View `site_changes` (security invoker) → `(site_id, changed_at, kind, setting, summary, source)`. The diagnosis, the
re-baseline rule (§7.3) and the `cortiq_change_log` tool read only this view.

### 5.4 Material changes (rev 2)

`series.ts` `CHANGE_SERIES` already maps each setting to the series it can move (`[]` = recorded, never a cause; test
"every setting the change log can emit maps to series"). Rev 2 adds `MATERIAL_SETTINGS`: the subset that changes
*how* a series is measured, not only its level — `tracking_mode`, `aggregate_measurement`, `consent_setup`,
`consent_cmp`, `cookie_consent_enabled`, `cookiefree_mode`, `cookiefree_method`, `timezone`, `session_timeout_minutes`,
and a goal's own entry in `conversion_goals` (added, removed or match fields changed) for that goal only. A material
change re-baselines its mapped series (§7.3 step 7). A test keeps `MATERIAL_SETTINGS ⊆ keys(CHANGE_SERIES)` with a
non-empty mapping.

## 6. Evidence

### 6.1 Format

One type in `supabase/functions/_shared/measurement-intel/evidence.ts` (PR 1, shipped; no imports; the dashboard,
functions and tests import it):

```ts
export interface DiagnosticEvidence {
  id: string;                    // stable within a diagnosis: e1, e2, …
  kind: EvidenceKind;
  source: string;                // table, check key or external source ('ga4', 'gsc', 'tracking_check', …)
  subject: { metric?: string; dimension?: string; value?: string; goalId?: string; formId?: string;
             collector?: Collector; page?: string; checkKey?: string };   // rev 2 adds the last three
  period: { from: string; to: string };          // site days
  observed?: number | null;      // null = not measured, never 0
  expected?: { median: number; low: number; high: number } | null;
  level: 'observed' | 'configuration' | 'inferred';
  confidence: 'confirmed' | 'suspected' | 'possible';
  direct?: boolean;              // rev 2: a technical observation of the fault itself (§10), never statistics
  ruleId: string;
  rulesVersion: string;          // DIAGNOSIS_RULES_VERSION (or the producing engine's own version, §6.2)
  refs?: { table: string; id: string }[];
}
export const EVIDENCE_SCHEMA_VERSION = 2;        // rev 2; stored with every diagnosis
```

`isDiagnosticEvidence()` already rejects `inferred` + `confirmed`; rev 2 adds: `direct: true` requires
`level = 'observed'`, `confidence = 'confirmed'` and a `ruleId` in `DIRECT_EVIDENCE_RULES` (§10). `subject.page` is a
masked path (`_shared/aggregate.js`), never a URL with a query string.

`EvidenceKind` v1: `series_anomaly`, `sibling_signal_steady`, `sibling_signal_moved`, `breakdown_concentration`,
`breakdown_spread`, `existing_alert`, `health_check`, `setting_change`, `snippet_version_change`, `import_run`,
`external_source_moved`, `external_source_steady`, `bot_signal`, `coverage_gap`, `tracking_check_finding`.

Alignment with existing formats (no second format):

- Tracking Check `Finding` (`_shared/tracking-check/types.ts`, `checkKey`, no version) → `tracking_check_finding`,
  `ruleId = 'tracking_check.' + checkKey`, `rulesVersion` = the worker's engine version, run id in `refs`;
- `RiskAssessment` (`privacy-intel/risk.ts`, `ruleId` + `version`) → same idea; MI names the field `rulesVersion`;
- `HealthCheck` (`_shared/measurement-health.ts`, closed `CheckKey`) → `health_check`, `ruleId = 'health.' + key`;
- privacy-intel `compareFacts` → `external_source_*` uses the same "different context is not a conflict" rule (GA4
  vendor days vs site days = `not_comparable` below 7-day windows);
- insight facts → every evidence item becomes a `{{mN}}` fact and every hypothesis a `{{hN}}` fact
  (`_shared/insight-facts.ts`, §11.6).

### 6.2 Contract for Website Intelligence (phase 2, fixed now)

Future checks (WCAG, broken links, JS errors, Core Web Vitals, content changes) are **check results, not series**: they
do not enter `SERIES` or the `get_measurement_series` / `measurement_quality_periods.series` CHECKs. Each check engine
produces `DiagnosticEvidence` through an adapter with:

- `kind`: `wcag_issue`, `broken_link`, `js_error`, `web_vital`, `content_change` (added to `EVIDENCE_KINDS`, shape
  unchanged);
- `subject.page` (masked) and `subject.checkKey`; `source` = the engine; `rulesVersion` = the engine's version;
- `level = 'observed'` for something the engine saw, `confidence` from the engine; `direct: true` only for a ruleId
  listed in `DIRECT_EVIDENCE_RULES` (e.g. "the form's submit handler throws" can be direct for `form_completions`;
  a Core Web Vitals regression never is);
- a `CHECK_SERIES` map next to `CHANGE_SERIES` saying which series a check kind can affect, used by the same
  diagnosis rules as changes.

Test (in PR 1b): `evidence-contract.test.mjs` round-trips one fixture per existing adapter (Tracking Check finding,
health check, alert) through `isDiagnosticEvidence`.

## 7. Detector

### 7.1 Series catalogue v1 (PR 1, shipped)

`_shared/measurement-intel/series.ts` (`SERIES`, closed `SeriesKey` union of 10; the SQL `IN` list in
`get_measurement_series` and the quality-period CHECK are kept equal by test):

| Series | Source | Collector | Mode |
|---|---|---|---|
| `sessions` | `tracking_sessions.started_at` | tracker | full, cookieless |
| `page_views` | `page_views.viewed_at` | tracker | full, cookieless |
| `aggregate_visits` | `aggregate_sources_daily.visits` | aggregate_beacon | aggregate |
| `consent_choices`, `analytics_accept_rate` | `cookie_consents` | banner | banner sites |
| `form_starts`, `form_completions`, `form_completion_rate` (per `form_id`) | `form_sessions` | tracker | full |
| `goal_conversions` (per goal) | `conversion_events` | tracker | full |
| `server_hits` | `ai_bot_traffic` where `source = 'server_log'` | server_adapter | adapter sites |

Rates are binomial series (numerator + denominator). Rev 2 adds the `collector` field to `SeriesDef`.

### 7.2 Coverage: missing vs zero, per collector (rev 2)

**On `main`** (`20261231200020_measurement_series.sql`): a day is `measured` when the series itself has a count > 0, or
when the *site* sent any signal (page views ∪ aggregate visits ∪ consent choices ∪ server hits) and no
`snippet_missing` alert covered the whole day; `not_measured` before the series' own `measured_since`, outside its
mode, before the retention cutoff, site inactive, or inside a whole-day `down` alert; `unknown` otherwise. That is
per series for `measured_since` but **site-wide for the zero/unknown decision**: page views from the tracker make a
zero in `server_hits` (another collector) count as a measured zero.

Rev 2 (PR 1b, `get_measurement_series` redefined): the fallback reads only **the series' own collector**:

| Collector | Signal that it was running that day |
|---|---|
| `tracker` | any `page_views` or `tracking_sessions` row |
| `aggregate_beacon` | any `aggregate_sources_daily.visits > 0` or a counted row in `aggregate_filtered_daily` |
| `banner` | any `cookie_consents` row |
| `server_adapter` | any `ai_bot_traffic` `server_log` row |
| `import` (external sources) | a finished `ok`/`truncated` run covering the day (`external_import_runs`, through `p_through`) |

- `measured` = the series has a count > 0, or its collector sent a signal that day and no `snippet_missing` alert
  covered the whole day (tracker, beacon and banner run from the snippet; the adapter and imports do not depend on it).
- A day where the collector is silent while **another** collector of the site is active is `unknown` for the series
  and produces one `coverage_gap` evidence item *per collector* — a collector that stopped is one finding, not ten
  series anomalies.
- Every site-wide silent day stays a `coverage_gap` (and usually an uptime or pipeline alert).
- A series that falls to zero while its collector keeps sending (form starts steady, completions 0) is still the
  strongest single *statistical* sign of a measurement fault (§8) — but never confirms one (§10).
- Coverage is reported per series and period in every tool answer (§11.3), never as one site-wide flag.

Tests extend `measurement-series.test.mjs`: tracker silent + beacon active → tracker series `unknown`, beacon series
`measured`; adapter series not affected by `snippet_missing`; import coverage follows `p_through`.

### 7.3 Baseline and score

In `_shared/measurement-intel/baseline.ts`, pure functions, every number in `thresholds.ts`:

1. **Reference days**: the same weekday over the previous 12 weeks, keeping only `measured` days outside
   `suspected_fault`/`confirmed_fault` quality periods (§10) and after the series' last re-baseline (step 7). If fewer
   than 6 remain: all `measured` days of the previous 28 (needs ≥ 14). Otherwise `insufficient_history`.
   Known limitation (found by the PR 2 backtest): the 28-day fallback mixes weekdays and weekends; the backtest gate
   decides whether it needs a weekday/weekend split.
2. **Robust centre and spread**: median; spread = max(1.4826 · MAD, √median, 1).
3. **Small volumes and overdispersion**: below `minDailyExpected` (start 20) the series is evaluated on 7-day sums
   against the 7-day windows ending on the same weekday 1…12 weeks back (non-overlapping by construction), with a
   quasi-Poisson tail: φ = max(1, variance/mean of the reference sums), counts scaled by 1/φ. Below
   `minWeeklyExpected` (start 10) the result is `insufficient_data`.
4. **Rates**: pooled two-proportion z of the last 7 days against the reference windows, with the denominator minimums
   used by conversion alerts (`CONVERSION_ALERT_THRESHOLDS`).
5. **Multiple testing (rev 2)**: all series × subjects evaluated for one site day are one family of `m` tests. A
   result is an anomaly only when its p-value (the tail for Poisson/binomial; the normal tail of z for the daily
   method) is ≤ `familyAlpha / m` (Bonferroni, `familyAlpha` start 0.01), **and** it passes the floors `zThreshold`
   (4) / `pThreshold` (0.001), **and** the relative change ≥ `minRelativeChange` (40 %). `m` is stored on the anomaly.
   Bonferroni over Benjamini–Hochberg because the cost here is a false alarm to a customer, not a missed discovery,
   and `m` is small (10–40).
6. **Overlapping windows (rev 2, explicit)**: a weekly evaluation on day *d* shares six days with day *d−1*. This is
   not counted as a new test or a new anomaly: one open anomaly per `(site, series, subject)` (partial unique index)
   is extended, never re-opened; it resolves after `resolveDays` (2) `measured` days whose evaluation is inside the
   band — for a weekly series that means the 7-day window no longer contains the anomalous days, so resolution
   naturally waits for the window to clear. `not_measured`/`unknown` days neither resolve nor extend.
7. **Re-baseline after a material change (rev 2)**: a `MATERIAL_SETTINGS` change on day *c* (§5.4) for a mapped series
   opens a **transition window** `[c, c + 6]`. Inside it the series is still scored against the old baseline, so a
   drop caused by the change is detected and diagnosed as `configuration_change`. From `c + 7` the reference days are
   only days ≥ *c*; until enough exist the result is `insufficient_history` (never a false alarm from mixing two
   measurement methods). The change day is a `partial` quality period when it moves day boundaries (time zone) or the
   method (tracking mode, aggregate). Tool answers carry the caveat `baseline_reset` with the change date.
8. **Late data (rev 2)**: a day is evaluated only after its collector has settled: `settleHours` per collector in
   `thresholds.ts` — tracker, beacon, banner 3 h after the local day ends (sessions close after the timeout; ingest is
   live); `server_adapter` 3 h (live adapters) unless the site's server hits come only from `server_log_imports`, then
   the day must be covered by a finished import; `import` (GA4) only days ≤ the last run's `p_through`, at least 72 h
   after the vendor day. A day is evaluated once per `DETECTOR_VERSION` (§7.4); data that arrives later is not
   re-scored, but the next evaluation's reference windows see it.

Anomaly kinds: `drop`, `spike`, `zero_while_active`, `rate_shift`. Start values are tuned by the backtest (§14) on the
development split only and frozen per `DETECTOR_VERSION`, which every anomaly row stores.

### 7.4 Run contract (rev 2, P0)

New Edge Function `measurement-intel`, pg_cron hourly (`'47 * * * *'`, `x-cron-secret` from Vault,
`verify_jwt = false`). None of the existing cron functions (`site-uptime`, `pipeline-freshness`, `gsc-sync`) has a
run table or lock; MI follows the claim pattern that already works in `tracking_check_claim_tasks` (`FOR UPDATE SKIP
LOCKED`, `attempts`, stale recovery) and the GA4 run contract (§4.2):

- **Table** `measurement_intel_runs(id, site_id, day, contract_version, detector_version, rules_version, status
  'running'|'ok'|'failed'|'superseded', attempts, claimed_at, finished_at, error ≤ 200, counts jsonb)`.
  `contract_version` = `MI_RUN_CONTRACT` (start 1): bumped when the shape of what a run writes changes.
- **Idempotency**: unique `(site_id, day, detector_version, rules_version) WHERE status = 'ok'` — a site day is
  evaluated once per rule set. A new `DETECTOR_VERSION` does **not** re-evaluate history automatically (that is the
  backtest's job); it applies from the next closed day.
- **One run per site at a time**: partial unique `(site_id) WHERE status = 'running'`. `mi_claim_site_days(p_limit)`
  (service role) selects due site days — local day ended + settled (§7.3 step 8), not yet `ok`, at most 3 days of
  catch-up, never today — locks the site rows `FOR UPDATE SKIP LOCKED` and inserts the `running` rows. A second
  invocation in the same hour gets nothing to claim.
- **Atomic apply**: the function computes in memory and writes everything for one site day through one RPC,
  `mi_apply_site_day(p_run_id, p_payload jsonb)`, which in one transaction checks the run is still `running` and
  claimed by this attempt, upserts anomalies, incidents, the new diagnosis row and quality rows, and marks the run
  `ok`. A crash before the apply leaves nothing half-written.
- **Stale recovery**: runs `running` > 15 min go back to claimable (attempts + 1), `failed` after 3 attempts
  (`mi_recover_stale_runs()`, called at the start of each invocation).
- **Order**: days of one site are applied in day order; a day is not claimed while an earlier day of the same site is
  neither `ok` nor `failed`.
- **Traceability**: anomalies, diagnoses and quality rows carry `run_id`; the run carries the versions. The PR 2
  plan's `measurement_intel_site_state.last_evaluated_day` is replaced by this table (last evaluated day =
  max `day` with `ok`).

Tests: two concurrent claims never return the same site; an apply on a run that was recovered by another attempt
raises; a re-run of an `ok` day is a no-op; catch-up stops at 3 days and at today; days apply in order.

### 7.5 `measurement_anomalies`

`(id, site_id, series, subject jsonb, kind, day_from, day_to, observed, expected jsonb, score, p, tests_in_family,
method 'daily'|'weekly_poisson'|'rate', detector_version, run_id, status 'open'|'resolved', incident_id,
visible_to_owner bool, opened_at, resolved_at)`. Partial unique index on `(site_id, series, subject) WHERE status =
'open'`.

## 8. Diagnosis

Deterministic rules in `_shared/measurement-intel/diagnosis.ts`, versioned by `DIAGNOSIS_RULES_VERSION` (defined in
`thresholds.ts`; evidence.ts has carried the field since PR 1). Input: an incident's anomalies + collected evidence.
Output: ranked hypotheses `{ id: 'h1'…, cause, support: 'strong'|'moderate'|'weak', for: evidenceId[], against:
evidenceId[] }`.

| Cause | Typical supporting evidence | Typical contradicting evidence |
|---|---|---|
| `measurement_fault` | series to zero while its collector keeps sending (form starts steady, completions 0); `snippet_missing` / pipeline / `goal_silent` / `form_zero_completions` alert; GA4 steady for the same goal while CortIQ dropped; Tracking Check failure | siblings moved in proportion; GA4 moved the same way |
| `real_change` | change spread in proportion across dimensions and collectors, or concentrated in one source/campaign while other sources and sibling rates hold; GA4/GSC moved the same way | sibling signal to zero; change only in one collector |
| `bot_traffic` | spike concentrated in one country/device/browser or one page; `aggregate_filtered_daily` rising; server/AI hits rising; engagement per visit falling sharply | engaged visits rising with visits |
| `configuration_change` | a `site_changes` row in `[day_from − 7, day_to]` mapped to the series (§5.4) | no mapped change |
| `external_event` | GA4 and GSC move the same direction and size, no internal change | internal change or sibling-signal fault |
| `unknown` / `mixed` | default when no cause reaches `moderate`, or two causes are `strong` | — |

Hard guards (each has a test):

- A change concentrated on **one page** or a **tracker version change** alone caps a cause at `weak`.
- A **time zone change** is always `configuration_change` (`strong`) for every daily series on the change day, and the
  change day becomes a `partial` quality period.
- `configuration_change` and `measurement_fault` can both be `strong`; the headline is then `mixed` with both named.
- `external_event` is never inferred from the calendar in v1; only from external sources in the evidence.
- No cause is ever `strong` from `inferred` evidence alone.
- `measurement_fault` can be `strong` on statistical evidence (that is what the mock's "strong support for a suspected
  measurement fault" means), but the quality status is `confirmed_fault` only with direct evidence (§10).

### 8.1 Versioned diagnoses (rev 2)

Every evaluation that changes an incident's anomalies, evidence or headline appends a row to
`measurement_incident_diagnoses(id, incident_id, seq, run_id, detector_version, rules_version, evidence_schema_version,
headline_cause, hypotheses jsonb, evidence jsonb, created_at)` — never an in-place update. The incident keeps
`current_diagnosis_id`. The UI shows the current one and "diagnosis changed on …" when `seq > 1`; the AI
investigation (§9.3) names the `seq` it explained. A rule change (new `DIAGNOSIS_RULES_VERSION`) re-diagnoses only
open incidents, as a new row.

## 9. Incidents

### 9.1 Grouping (rev 2)

Rev 1 joined any anomalies whose periods overlapped within ±1 day. That merges unrelated simultaneous events (a bot
spike on page views and a broken form on the same day). Rev 2: a new anomaly joins an open incident of the same site
only when the periods overlap within ±1 day **and** at least one relation holds:

- same series and subject (a re-open after a gap);
- **related series**: the anomaly's series and one of the incident's are in the same `SIBLINGS` group (same form, same
  goal, or the tracker's traffic series) or share a collector with a `coverage_gap`;
- **shared cause**: both cite the same `site_changes` row, existing alert or Tracking Check run;
- **same direction and concentration**: both are spikes concentrated on the same breakdown value (one page, one
  country) — the bot pattern.

Time overlap alone never groups. If an anomaly relates to two open incidents, they are not merged in v1; it joins the
older one and the other is referenced as evidence. Existing open alerts (`uptime_alerts`, `pipeline_alerts`,
`conversion_alerts`) in the incident period whose subject matches (site-wide alerts match every incident; a
`form_zero_completions` alert only the incident of that form) are attached as `existing_alert` evidence; they are not
re-implemented. An incident resolves when all its anomalies and attached alerts are resolved.

Tests: page-view spike + unrelated form drop on the same day → two incidents; form starts + completions of one form →
one; two series citing one change → one; site-wide `snippet_missing` attaches to both.

Cross-site grouping (one tracker release hitting many sites) is phase 2.

### 9.2 `measurement_incidents`

`(id, site_id, day_from, day_to, status 'open'|'resolved', current_diagnosis_id, headline_cause, headline_support,
immediate bool, visible_to_owner bool, investigation jsonb null, investigation_run_id null (agent_runs),
investigation_diagnosis_seq, opened_at, resolved_at, opened_notified_at, resolved_notified_at, digest_notified_at)`.
`headline_cause`/`headline_support` are copies of the current diagnosis for indexing and RLS-cheap lists.

`immediate` = headline `measurement_fault` with `strong` support, or an attached `existing_alert` of kind
`snippet_missing`, `down`, pipeline stopped, `goal_silent` or `form_zero_completions`.

### 9.3 One AI investigation per incident

On open and on a new diagnosis row with a changed headline, the investigation runs once through the shared tool layer
(§11) with the diagnosis' evidence as `{{mN}}` and hypotheses as `{{hN}}` facts. Output: a short summary, the
hypotheses in the deterministic order, what to check next. `validateInsight` and the causal validator (§11.6) apply
(one retry, then dropped and logged in `agent_runs`). The AI may phrase and explain; it may **not** change
`headline_cause` or support levels. AI budget: `checkAiBudget`/`recordAiUsage`, BYOK via `loadAnthropicKey`. Without
budget the incident still exists, without an investigation. Shadow incidents get investigations only when
`MEASUREMENT_INTEL_AI = admin` (default off), so shadow mode costs no customer budget.

## 10. Data quality periods

`measurement_quality_periods` (PR 1: `series`, `subject`, `day_from`, `day_to`, `status`, `basis`, `incident_id`;
owner-reported rows can never be `confirmed_fault` by CHECK). Rev 2 adds `run_id`, `rules_version`,
`visible_to_owner bool` and the FK `incident_id → measurement_incidents ON DELETE CASCADE` (PR 2).

- `status`:
  - `missing` — coverage `not_measured`/`unknown` inside an otherwise measured span (basis `coverage`);
  - `partial` — time zone or method change day, truncated import day;
  - `suspected_fault` — incident headline `measurement_fault` ≥ `moderate`, or any statistical evidence of a fault;
  - `confirmed_fault` — **only with at least one `direct` evidence item** (rev 2). `DIRECT_EVIDENCE_RULES` v1:
    - an `uptime_alerts` row of kind `down` or `snippet_missing` (opened after two checks in a row) covering the
      period, for every snippet-run collector;
    - a Tracking Check `fail` finding on the affected collector, form or goal, from a run inside the period;
    - an `import_run` that ended `failed`, for the external series of that period.
    Statistical evidence — a sibling steady while the series is zero, a `goal_silent` or `form_zero_completions`
    alert, a pipeline-freshness alert (all probability rules), GA4 disagreeing — can make support `strong` but never
    `confirmed_fault`. Rev 1 and the PR 2 plan allowed "steady sibling + ≥ 2 measured zeros"; that is removed.
- `basis`: `diagnosis` | `coverage` | `owner_reported`. Owner feedback (§13) may add an `owner_reported` row; shown as
  "the owner reports …" and never upgrades `status`.

Test `mi-confirmed-fault.test.mjs`: no combination of statistical evidence produces `confirmed_fault`;
`isDiagnosticEvidence` rejects `direct: true` outside `DIRECT_EVIDENCE_RULES`.

Rows stay after the incident resolves; retention §15. Every tool answer covering a period returns the intersecting
visible rows (§11.3), and the baseline excludes `suspected_fault`/`confirmed_fault` days (§7.3).

Coverage-based quality (`missing`, coverage `partial`) is computed live from `get_measurement_series` and is factual,
so it is visible to owners from the start (§16, markers). Diagnosis-based rows follow shadow mode (§14.2).

## 11. Shared tool layer

### 11.1 One layer, three callers

- **MCP**: unchanged entry (`_shared/mcp/pipeline.ts` `callTool`: rate limit → lookup → authorize → validate → handler
  with `scopedDb` → `suppressSmallCounts` → audit to `mcp_tool_calls`), new tools below.
- **Ask AI**: `ai-assistant` has its own `TOOLS` array (16 tools) and `executeTool` switch on a service-role client
  with **no small-count suppression** (e.g. rage clicks with `visitor_count`, raw session rows in the
  `ai_agent_journey` fallback). It drops both and calls the catalog's handlers in-process through the same pipeline
  steps. System prompt, `FREE_TEXT_GROUNDING_RULES`, `groundAnswer`, rate limit and budget stay.
- **Dashboard Insights**: `generate-dashboard-insights` builds its facts from the same handlers instead of its own
  queries (its `buildFacts` emits per-form and per-event counts of any size today). Touching it also fixes the AI
  budget check and the `insight_type` values outside the table CHECK.

`tests/foundation/single-tool-layer.test.mjs` fails if `ai-assistant` or `generate-dashboard-insights` define their own
tool list or query `conversion_events`/`page_views` directly.

### 11.2 Access policy from verified identity

Verified on `main`: `api_keys.permissions` (`read`, `analytics:read`, `records:read`, `ga4:read`) is the only grant;
`principal.ts` `PERMISSION_MAP` filters tools; `scopedDb` adds `.eq('site_id', …)` and limits tables per tool;
`MCP_SITE_ALLOWLIST` is fail-closed. Gaps: `validate_api_key` never re-checks that `created_by` still owns
`site_id`; `ToolMeta.dataClasses` is metadata only (shown by `cortiq_describe_schema`, enforced nowhere); the account
key (`companies.api_key_hash`) is ingest-only and never reaches tools (correct, stays so).

New `_shared/measurement-intel/access.ts` → `resolveAccess(principal)`:

```ts
interface Access {
  subject: { kind: 'user'; userId: string } | { kind: 'key'; keyId: string; createdBy: string | null }
         | { kind: 'admin'; userId: string };
  siteIds: string[];
  role: Record<string, 'owner'>;          // v1: owner only
  dataClasses: DataClass[];
  smallCountMin: number;                   // 5 for every subject in v1
  shadow: 'hidden' | 'visible';            // 'visible' only for platform admins
}
```

- **User** (dashboard, Ask AI): JWT verified with `auth.getUser`; sites = those the user owns.
- **Key** (MCP): `validate_api_key` now joins `sites` and returns nothing when `sites.user_id <> api_keys.created_by`
  (PR 1b, P0: a transferred site stops answering for the old owner's key). Test in `mcp-principal.test.mjs` and the
  e2e isolation suite.
- **Data classes enforced** (PR 3): the pipeline refuses a tool whose `dataClasses` are not all in
  `Access.dataClasses`. Mapping: `read`/`analytics:read` → `aggregate`, `paths`, `bot_traffic`, `schema`,
  `measurement_quality`; new permission `measurement:read` → `incident`, `configuration`. Existing keys keep exactly
  what they can do today plus `measurement_quality` (the `data_quality` caveats every answer carries); incidents and
  the change log need the new permission, which `create_api_key` accepts as an option.
- Small-count suppression is read from `Access.smallCountMin`, not from the calling surface.
- `shadow`: every MI read (tools, `data_quality` in the response contract, dashboard hooks) filters
  `visible_to_owner = true` unless `shadow = 'visible'`. RLS enforces the same for direct table reads.

Phase 2: org members' data access (owner-only RLS on ~35 tables and read RPCs), finer data classes per key.

### 11.3 Response contract (additive)

```json
{ "data_quality": [{ "series": "form_completions", "subject": {"formId": "…"}, "from": "…", "to": "…",
                     "status": "suspected_fault", "basis": "diagnosis", "incident_id": "…" }],
  "coverage": [{ "series": "form_completions", "measured_days": 26, "expected_days": 28 }],
  "caveats": ["vendor_days", "insufficient_history", "baseline_reset"] }
```

Additive; computed per series and period the tool answered, never site-wide; shadow-filtered (§11.2).

### 11.4 New tools (group `Measurement Quality`)

| Tool | Data class | Returns |
|---|---|---|
| `cortiq_measurement_health` | measurement_quality | `get_measurement_health` with sentences from `checkSentence` |
| `cortiq_incidents` | incident | open/recent incidents, or one incident with its current diagnosis, evidence and data quality |
| `cortiq_breakdown_change` | aggregate, paths | for `series`, `dimension`, `period` (≥ 7 days), `baseline`: per value observed vs expected and its share of the change, top values + `other` |
| `cortiq_data_quality` | measurement_quality | quality periods and coverage for a series and period |
| `cortiq_change_log` | configuration | `site_changes` rows in a period |

Each needs a `SMALL_COUNT_RULES` entry (existing test). `group` union in `_shared/mcp/types.ts` gains
`'Measurement Quality'`; `DataClass` gains `measurement_quality`, `incident`, `configuration`.

### 11.5 Ask AI investigation

`AIAssistantAction` (`src/contexts/AIAssistantContext.tsx`, today only `'insights'`) gains `'investigate'` with an
incident id; the incident card's "Investigate with Ask AI" opens the existing single panel. Procedure: read
`cortiq_incidents` → `cortiq_breakdown_change` → `cortiq_change_log` and `cortiq_data_quality` → answer with the
deterministic hypotheses, each claim citing a fact; must name intersecting data-quality periods. `ai-panel-merge.test.mjs`
keeps the single panel.

### 11.6 Causal claims (rev 2)

Verified: `validateInsight` (`_shared/insight-facts.ts`) rejects bare digits, unknown fact ids and text without a fact;
nothing in code stops causal language, and `kpi-facts.ts` even offers a `Seasonal` insight type. A correct fact can
still be wrapped in an unfounded cause ("leads fell {{m1}} because of the holidays").

New `validateClaims(text, facts)` next to `validateInsight`, used by the MI investigation, Ask AI on MI tools and
Dashboard Insights:

- causal connectives (en: because, due to, caused by, led to, result of, drove, driven by, thanks to, as a result;
  sv: på grund av, eftersom, orsakade, ledde till, beror på, till följd av, tack vare) are allowed only in a sentence
  that cites a hypothesis fact `{{hN}}`, and the sentence must carry that hypothesis' support word (strong/moderate/
  weak support, "may", "suggests") — never a bare assertion;
- a hypothesis cited with `weak` support may not use a connective at all;
- campaign, season, holiday, Black Friday, Christmas, summer, weather (en + sv list) are rejected unless the sentence
  cites an `external_source_*` evidence fact;
- one retry, then the text is dropped and logged (`agent_runs.data_snapshot.rejected`), as today.
- `kpi-facts.ts` loses the `Seasonal` type (becomes `trend`).

Literal whole-word matching like `policy-terms.ts`; other languages fall back to rejection of connectives. Test
`insight-claims.test.mjs` with pass/fail pairs per rule.

## 12. Notifications

Hybrid, decided 2026-12-16:

- **Immediate** email when an `immediate` incident (§9.2) opens or resolves; at most one per site per 6 h.
- **Daily digest** at 07:00 in the site's time zone listing other incidents opened or resolved since the last digest.
- Recipient: the site owner only (`auth.admin.getUserById`).
- Sender: `ALERT_EMAIL_FROM` default `CortIQ <noreply@expandtalk.se>`; `ALERT_EMAIL_REPLY_TO` (default
  `info@expandtalk.se`) passed as Resend `reply_to` by `sendAlertEmail` (`_shared/resend.ts`). `EMAIL_SETUP_STEPS`
  shrinks to: create a Sending-access API key, then `supabase secrets set RESEND_API_KEY=…`.
- Flag `MEASUREMENT_INTEL_NOTIFY` = `off` (default) | `admin` | `owners`, read like `JURISDICTION_ENFORCE`
  (`Deno.env.get` in the function, parsed by a shared helper).

**Existing alerts keep their own path, permanently (rev 2, P0).** `site-uptime` (every 5 min, alert after two checks),
`pipeline-freshness` and `check_conversion_alerts` (hourly) keep sending their own emails at their own cadence; they
never wait for the daily detector. Rev 1 said those alerts would be emailed "only through their incident" once the
flag is `owners` — that would delay an uptime email by up to a day and is dropped. Instead:

- an incident whose only `immediate` trigger is an existing alert already emailed (`opened_notified_at` set) sends no
  immediate email; it appears in the next digest with the alert linked;
- an incident email names attached alerts as "already reported on …" instead of repeating them;
- "0 duplicate notifications" (§14.3) is measured as: no alert or incident reaches the owner twice for the same event.

Reliability fixes to the existing senders, found in the review (PR 5, small): stamp a `notify_claimed_at` before the
send so overlapping `site-uptime` runs cannot both email (a run can exceed 5 min with many sites × 15 s ÷ 8); a 10 s
timeout on the Resend `fetch` and on `getUserById` so one slow call does not hold up later sites.

Email content: sentences from `_shared/measurement-intel/copy.ts` and the deterministic headline; never the AI text;
no counts below 5 and no percentage computed from a count below 5 (§15); a link to the incident.

Nothing is sent while `RESEND_API_KEY` is unset.

## 13. Feedback

`incident_feedback(id, incident_id, site_id, user_id, verdict 'measurement_fault'|'real_change'|'false_alarm'|'unsure',
note text ≤ 500, created_at)`. RLS: the site owner inserts and reads rows of own sites; `user_id` stamped by trigger.

No detector, diagnosis or quality code reads this table (test by name). Shown as "You marked this as …", may add an
`owner_reported` quality row, and is used offline by the backtest as a human label. Changing rules because of feedback
is a reviewed code change with a new `DIAGNOSIS_RULES_VERSION`, never automatic.

## 14. Backtest and shadow mode

### 14.1 Backtest (rev 2)

- `scripts/measurement-intel/export-series.mjs`: read-only export of daily series (with coverage) per site as aggregate
  counts to `MI_DATA_DIR` **outside the repo**.
- `scripts/measurement-intel/backtest.mjs`: replays every day through the same `series`/`baseline`/`diagnosis`/
  grouping/run code (`memory-store.ts`).

**Splits** (by time, since seven sites are too few to split by site): per site, the first 60 % of measured history is
**development** (tuning thresholds), the next 20 % **validation** (choosing between candidate threshold sets), the last
20 % **test**. The test split is evaluated once per `DETECTOR_VERSION` + `DIAGNOSIS_RULES_VERSION`; its result is
stored with the version in the backtest report, and re-tuning after looking at it requires a new version and is noted
in the report. Injection seeds differ per split. Labels in `MI_LABELS` (outside the repo) are assigned to the split
their dates fall in.

**Scenarios** (each injected many times at random days, deterministic seeds):

| Class | Scenarios | Expected |
|---|---|---|
| Technical faults | a form's completions to 0; one collector silent (tracker / beacon / banner); consent choices halved by a broken banner; goal double-counting; snippet missing on all pages | detected; headline `measurement_fault` or `mixed` |
| Real changes, no fault | sustained +30 % / +80 % traffic in proportion across all tracker series and siblings; campaign: +100 % on one source while sibling rates hold; sustained −40 % traffic in proportion; a site-wide dip of 3–5 days (holiday-like) | no `measurement_fault` ≥ `moderate`; `real_change` or no incident |
| Bots | burst on one page / one country; aggregate burst filtered | `bot_traffic` or no incident |
| Natural variation | resampled history (block bootstrap by week) with no injection | false alarm rate |
| Configuration | goal edited, tracking mode changed, time zone changed | `configuration_change`; no false alarm after the transition window (§7.3 step 7) |

Known real incidents, where the history reaches them: referrer storage blackout (2026-07-16 → 2026-10-16), mobile
Safari logged as AI bots (2026-11-05), analytics opt-ins stopping on one site (from 2026-11-05), crawler bursts in
aggregate counts (2026-11-07), JS-crawler direct spike (2026-11-12 → 14), pipeline gaps found by pipeline freshness.

**Report** per site, per split and in total: anomalies, incidents, immediate and digest emails per week, recall per
scenario class, incident precision, cause class per label, false `confirmed_fault` count, time to detection (days from
fault start to incident open) and time to recovery detection (days from fault end to resolve) per scenario type,
projected email volume against the Resend budget, and candidate false alarms for manual review.

CI fixture: synthetic series only (`tests/measurement-intel/fixtures/`); never real customer data.

### 14.2 Shadow mode

With `MEASUREMENT_INTEL_NOTIFY = off`, everything runs and is stored with `visible_to_owner = false`. Shadow covers
**every consumer**, not only the incident UI: anomalies, incidents, diagnoses, diagnosis-based quality rows, the
`data_quality` field of every tool answer (MCP, Ask AI, Dashboard Insights), the MI tools, AI investigations and
emails. Only platform admins (`Access.shadow = 'visible'`) see them. Coverage-based quality (§10) is not shadowed.

Test `mi-shadow-boundaries.test.mjs`: with shadow rows present, an owner principal gets nothing from them through each
catalog tool, the response contract, a direct table read (RLS), the dashboard hooks and the Insights fact builder.

### 14.3 Gate to `owners` (metrics to calibrate, decided by Daniel)

| # | Metric | Target | Where measured |
|---|---|---|---|
| 1 | Recall, technical-fault scenarios | ≥ 95 % | test split |
| 2 | Incident precision (incidents matching a label or injection, or confirmed real by admin review) | ≥ 80 % | test split + shadow |
| 3 | False `confirmed_fault` | 0 | all splits, all real-change and natural-variation scenarios |
| 4 | Real-change scenarios headlined `measurement_fault` ≥ moderate | ≤ 5 % | test split |
| 5 | Duplicate notifications (§12) | 0 | shadow (admin flag) |
| 6 | Unauthorized disclosure: shadow, tenant and small-count boundary tests | 0 failures | CI |
| 7 | Time to detection / recovery | reported per scenario type; no target in v1 | test split |
| 8 | Email volume | ≤ 1 immediate per site per 30 days, ≤ 2 digest days per site per week, within Resend budget | backtest + shadow |

Two stages:

1. **Pilot** (Daniel's own sites): metrics 1–6 and 8 met, ≥ 2 weeks shadow with every incident reviewed by the admin.
2. **Broad**: ≥ 8 weeks shadow across all sites **or** ≥ 20 reviewed incidents, whichever comes later. Two weeks is
   not enough for rare incidents; those are covered by the labelled history and injections, not by waiting.

Then `visible_to_owner` turns on per site, then the flag goes to `owners`.

## 15. Privacy and security boundaries

- Anomalies, incidents, diagnoses, evidence and quality periods hold aggregate counts, masked paths and configuration
  only — never visitor-level data, IPs, user agents, raw URLs with query strings, form values or selector values.
- **Exact counts are stored, never shown below 5** (rev 2, indirect disclosure):
  - an observed or expected value 1–4 is shown as "<5" everywhere (tools, UI, email, AI facts);
  - a relative change or difference is shown only when both observed and expected are ≥ 5; otherwise the sentence
    names direction only ("fell to fewer than 5 from about 20");
  - `cortiq_breakdown_change` applies complementary suppression like `get_reported_channel` (one hidden value in a
    breakdown hides the next smallest; totals next to a list are rounded to 5 when anything is hidden) and needs a
    window of ≥ 7 days;
  - AI facts are built **after** suppression: the model never receives a count below 5, so it cannot repeat one.
- Cross-tool differencing in the existing MCP tools (e.g. `cortiq_sessions_summary` total minus
  `cortiq_pageviews_by_device` rows; 1-day windows) is a known gap outside MI, listed in §19 for the MCP P0 track.
- RLS on every new table: owner select only when `visible_to_owner`, service role writes; `incident_feedback` owner
  insert.
- New functions: `measurement-intel` (cron, `verify_jwt = false`, `x-cron-secret`); no new public endpoint.
- **Retention (rev 2)** in `measurement_intel_retention()`: anomalies, incidents, diagnoses (with their evidence
  copies), feedback and quality periods are deleted when `day_to` is older than the site cutoff (`data_retention_days`,
  default 365) **or** 400 days, whichever is shorter — copied evidence never outlives the data it describes. Runs:
  400 days. `site_change_log`: at least 400 days (configuration, no visitor data; unchanged). AI investigations:
  `agent_runs` rows of the MI investigation kind are deleted with their incident (FK `ON DELETE CASCADE` from the
  incident) — verified on `main`: `agent_runs` is trimmed by nothing today, not even for Dashboard Insights whose
  `dashboard_insights` rows go after 90 days; §19 proposes the general fix.

## 16. UI (rev 2)

The Alerts tab (value `alerts`, label "Measurement health", `DashboardTabs.tsx`) is the home. Today it renders
`HealthSummary` (status strip + checks list), `PipelineAlerts` (uptime/pipeline/conversion boxes), `SignalTable` and
the legacy `BehavioralAlertsTab`. Rev 2 puts a compact **Measurement Intelligence** block at the top and keeps the
rest; nothing is duplicated.

**Summary row** — three cards (grid pattern of `AttributionTab.tsx`, shadcn `Card`):

| Card | Value | Source |
|---|---|---|
| Measurement health | Good / Needs attention / Broken | `get_measurement_health` overall status (same as `HealthSummary`) |
| Open incidents | count, with the immediate ones marked | `measurement_incidents` (visible) |
| Data coverage | measured days ÷ expected days, last 28 days, over the site's main series (sessions or aggregate visits, page views, consent) | `get_measurement_series` coverage |

**Incident card** (`src/components/dashboard/health/IncidentCard.tsx`, reusable; the inline alert rows and the legacy
behavioural card are not reused):

- cause label from the headline: "Suspected measurement fault", "Likely real traffic change", "Configuration change",
  "Bot traffic", "Mixed causes", "Unknown cause";
- headline sentence from `copy.ts` ("Form completions fell 82 %", subject to §15: no percentage from counts below 5);
- chart: observed values (line) against the expected band (area low–high) for the incident period with 28 days
  before it; the incident period as a `ReferenceArea`; not-measured days as gaps, never zero (Recharts; no
  annotation layer exists yet, this adds the first);
- evidence list: supporting items with a check icon, contradicting items and caveats with a warning icon, one
  sentence each from `copy.ts`;
- "Recommended action": a deterministic sentence per cause and rule (e.g. "Check that the form's success event
  still fires — Tracking Check can test it"), with a link to the fixing tab like `HealthSummary`'s Fix button;
- support line: "Strong support for a suspected measurement fault" (or moderate/weak); "Confirmed measurement fault"
  only with `confirmed_fault` (§10);
- "Investigate with Ask AI" (§11.5), hidden until PR 4; "diagnosis changed on …" when `seq > 1`; the owner's feedback
  buttons (PR 5).

**Compact row** for non-immediate incidents: cause label + headline + period on one line, expands into the card
(e.g. "Organic search traffic rose — Likely real traffic change").

`PipelineAlerts` rows that are attached to an incident show "Part of incident …" instead of a second explanation.

**Data quality markers in ordinary charts and reports** (earlier than notifications): `QualityMarkers` — a shared
overlay for Recharts (`ReferenceArea` per quality period, hatched for `missing`/`partial`, amber for
`suspected_fault`, red for `confirmed_fault`) and a one-line caveat for tables and KPI tiles, reusing the
`KpiRow` "Not measured" pattern. Source: `get_data_quality(site, from, to, series[])` (security invoker) returning live
coverage gaps plus visible stored periods. First consumers: Overview trend + `KpiRow`, Analytics traffic chart, Forms,
Consent → Impact. Coverage markers are visible to owners from the PR that ships them; diagnosis markers follow shadow.

UI copy in English (repo rule); the Swedish mock wording maps to the labels above. During shadow the block renders
only for platform admins; owners see the summary row without the incidents card count until the gate.

Tests: `IncidentCard` renders "<5" and no percentage for small counts; not-measured days are gaps; the confirmed label
appears only for `confirmed_fault`; `QualityMarkers` hides diagnosis markers for a shadow incident.

## 17. Testing

- Unit (`node:test`): baseline (flat history, MAD = 0, small volumes, overdispersion, insufficient history, Bonferroni
  family, transition window and re-baseline, settle times), coverage per collector, every diagnosis rule and hard
  guard, direct-evidence rule, grouping relations, diagnosis history, run contract (claim, apply, recover, order),
  notification routing, rate limit and existing-alert precedence, response contract, causal validator.
- PGlite foundation: GA4 run contract (§4.2), `get_measurement_series` per collector, `validate_api_key` ownership,
  RLS (shadow invisible to owners in every MI table, feedback isolation), retention by site cutoff.
- Boundaries: `ga4-import-target`, `single-tool-layer`, feedback-never-read, `mi-shadow-boundaries`,
  `mi-confirmed-fault`, new tools in `SMALL_COUNT_RULES`, data classes enforced, email sender defaults, no real data in
  fixtures.
- Backtest smoke test on the synthetic fixture, including one real-change scenario per class.

## 18. Phase 2

Tracker version per hit (payload field, version bump + SRI pin + WP release) and as a breakdown dimension; Website
Intelligence check engines on the §6.2 contract (WCAG, broken links, JS errors, Core Web Vitals, content changes);
calendar/holiday and owner annotations for `external_event`; seasonality and changepoint detection; cross-site
incidents; merging incidents; org members' data access; finer data classes per key; cross-tool differencing defences
in the existing MCP tools; intraday detection.

## 19. Delivery order (rev 2)

| PR | Content | Status |
|---|---|---|
| 0 | GA4 import fix (§4.1) | shipped #282 |
| 1 | Data model: `site_change_log` + `site_changes`, `measurement_quality_periods`, `DiagnosticEvidence`, `get_measurement_series` | shipped #283 |
| 1b | **P0 hardening before the detector**: GA4 run contract (§4.2); coverage per collector (§7.2); `validate_api_key` ownership check (§11.2); evidence `collector`/`page`/`checkKey`/`direct` + `EVIDENCE_SCHEMA_VERSION` + `evidence-contract` test (§6); `MATERIAL_SETTINGS` + `collector` in `series.ts` | next |
| 2 | Detector with run contract (§7.4), Bonferroni family, settle, re-baseline; diagnosis with direct-evidence rule and diagnosis history; grouping by relation; incidents + quality rows in shadow; backtest with splits, real-change scenarios and the §14.3 metrics. The written PR 2 plan is revised against rev 2 before implementation | plan to revise |
| 3 | UI: Measurement Intelligence block (admin-only in shadow), `IncidentCard`, `QualityMarkers` + `get_data_quality` in ordinary charts (coverage markers live for owners) | — |
| 4 | Shared tool layer: access policy with enforced data classes and shadow filter, response contract, MI tools with complementary suppression, Ask AI + Insights on the catalog (closes their missing suppression), causal validator, investigation + Ask AI button, MI `agent_runs` retention | — |
| 5 | Notifications (hybrid, existing alerts keep their own path, sender/reply-to, flag), sender reliability fixes, feedback, gate | — |

Each migration version from `node scripts/next-migration.mjs`.

## 20. Review 2026-12-16: where each point landed

| Point | On `main` already | Changed in rev 2 | Phase 2 |
|---|---|---|---|
| Truncated/failed/older GA4 imports | failed never writes; truncated only to `p_through`; one finish per run; stuck runs time out (§4.1) | truncated requires `p_through`; one running per site+source; newest start wins per day, `superseded` (§4.2) | — |
| Run contract | claim pattern exists in Tracking Check; no cron function has one | `measurement_intel_runs`, claim/apply/recover, versions, `run_id` everywhere (§7.4) | — |
| Coverage per collector | per-series `measured_since`, site-wide signal fallback | collector-scoped fallback, `coverage_gap` per collector, coverage in every answer (§7.2, §11.3) | — |
| `confirmed_fault` only from direct evidence | owner reports can never confirm (CHECK) | `direct` evidence + `DIRECT_EVIDENCE_RULES`; sibling rule removed (§10) | — |
| Shadow for all consumers | — | `visible_to_owner` on every MI table, `Access.shadow`, boundary test (§11.2, §14.2) | — |
| Existing alerts not delayed | own senders, own cadence | stay on their own path permanently; incident defers to them; claim-before-send + timeouts (§12) | — |
| Key permissions, data classes, tenant isolation | `permissions`, `scopedDb`, allowlist, isolation e2e | ownership re-check (1b), data classes enforced, `measurement:read` (§11.2) | finer classes, org access |
| Multiple testing, overdispersion, small data | quasi-Poisson φ, √median floor, `insufficient_data` (PR 2 plan) | Bonferroni per site-day family (§7.3) | — |
| Late data, overlapping windows | non-overlapping reference windows, one open anomaly (PR 2 plan) | settle per collector; overlap rule explicit (§7.3) | — |
| Re-baseline after material change | `CHANGE_SERIES` | `MATERIAL_SETTINGS`, transition window, `baseline_reset` caveat (§5.4, §7.3) | changepoint detection |
| Incident grouping | ±1 day or shared ref | relation required, time alone never groups (§9.1) | cross-site, merging |
| Versioned diagnoses and evidence | `ruleId`/`rulesVersion` on evidence | diagnosis history table, `EVIDENCE_SCHEMA_VERSION` (§6, §8.1) | — |
| Backtest splits, real changes | injection of faults only (PR 2 plan) | time splits, real-change/natural-variation scenarios, metrics table (§14) | — |
| AI causal claims | `{{mN}}` facts, `validateInsight` (digits only) | `validateClaims`, `{{hN}}` hypotheses, `Seasonal` removed (§11.6) | — |
| Compact UI per mock | checks list, alert boxes | summary cards, `IncidentCard`, chart with band, evidence, action (§16) | — |
| Quality markers in charts earlier | text notes only (`VendorDaysNote`, "Not measured") | `QualityMarkers` in PR 3 (§16) | — |
| One Ask AI, shared catalog | single panel (`ai-panel-merge`) | unchanged plan; finding: Ask AI/Insights lack suppression (§11.1) | — |
| Evidence contract for website checks | generic `kind`/`source`/`refs` | `page`/`checkKey`/`direct`, check-not-series rule, `CHECK_SERIES` (§6.2) | engines |
| Indirect small-value disclosure | MCP `<5`, reported-channel complementary suppression | percentages only ≥ 5, complementary suppression in breakdowns, AI facts after suppression (§15) | MCP cross-tool |
| Retention of evidence and AI | quality periods follow site cutoff | MI rows ≤ min(site cutoff, 400 d), MI investigations cascade (§15) | — |

## 21. Found during review, outside this spec

- `google-ads-quality-upload/index.ts:260-273` inserts into `security_audit_log` with a non-existent `site_id` column
  and without the NOT NULL `resource_type`; the error is returned, not thrown, so it fails silently on every call.
- `gsc-sync` `syncMonth` deletes then inserts `gsc_data`/`gsc_ai_data` through separate PostgREST calls with no lock; a
  failed insert leaves the month empty. Fix: one replace RPC like `replace_external_conversions`.
- `agent_runs` (including `data_snapshot.facts`) is trimmed by no retention job; `dashboard_insights` goes after 90
  days but the runs behind them stay until the site is deleted. Proposal: `agent_runs` 90 days except MI
  investigations (§15).
- Existing MCP tools allow 1-day windows and cross-tool differencing (totals vs suppressed breakdowns); for the MCP P0
  security track.
- `site-uptime` and `pipeline-freshness` stamp `*_notified_at` only after the send, with no claim or timeout (§12).
