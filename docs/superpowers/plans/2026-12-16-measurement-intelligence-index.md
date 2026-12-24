# Measurement Intelligence — plan index

Spec: `docs/superpowers/specs/2026-12-16-measurement-intelligence-design.md` (rev 1 approved 2026-12-16; rev 2 the
same day after review — production safety, run contract, statistics, UI, privacy; §20 maps each review point).

The spec ships as independent PRs (§19). Each PR gets its own plan, written just before it is built so file and
line facts are current. A PR starts only after the previous one is merged and deployed.

| PR | Plan | Status |
|---|---|---|
| 0 | GA4 import fix (§4.1) — `2026-12-16-measurement-intelligence-pr0-ga4-import.md` | merged #282, db pushed + deployed 2026-12-16 |
| 1 | Data model (§5, §6, §7.1–7.2, §10) — `2026-12-16-measurement-intelligence-pr1-data-model.md` | merged #283, db pushed 2026-12-16 |
| 1b | P0 hardening: GA4 run contract (§4.2), coverage per collector (§7.2), `validate_api_key` ownership (§11.2), evidence v2 + contract test (§6), `MATERIAL_SETTINGS` (§5.4) — `2026-12-16-measurement-intelligence-pr1b-p0-hardening.md` | merged #285, db pushed + deployed 2026-12-16 |
| 2 | Detector with run contract, diagnosis + history, grouping, incidents in shadow, backtest (§7.3–§10, §14) — `2026-12-16-measurement-intelligence-pr2-detector.md` | built 2026-12-24 in shadow mode (migration `20261231200051`). Synthetic gate: dev and test pass; validation precision 0.79 (< 0.80). Sibling rule tightened during the build |
| 3 | UI: MI block, `IncidentCard`, `QualityMarkers` + `get_data_quality` (§16) | written after PR 2 merges |
| 4 | Shared tool layer: access + data classes + shadow filter, response contract, MI tools, Ask AI + Insights on the catalog, causal validator, investigation (§11) | written after PR 3 merges |
| 5 | Notifications (existing alerts keep their path), sender fixes, feedback, gate (§12, §13, §14.3) | written after PR 4 merges |

## Decisions made while planning (not in the spec)

- **Retention lives in `measurement_intel_retention()`**, its own daily cron (`'25 4 * * *'`), and not inside
  `run_data_retention()`. That function is 170 lines, and each PR would have to copy all of it to add one table. The
  new function uses the same site cutoff (`coalesce(gdpr_settings.data_retention_days, 365)`). Each PR that adds a
  table redefines this short function. The rules in spec §15 are unchanged.
- **Coverage uses uptime alert intervals.** `site_uptime` keeps only the latest check, so "snippet seen by uptime
  that day" (§7.2) cannot be read for past days. A day counts as `measured` when the site sent any signal that day
  and no `down`/`snippet_missing` alert covers the whole day. PR 2 may tighten this once the backtest shows the effect.
- **Owners get a column grant on `ga_property_changes (site_id, changed_at)`** and an owner select policy. The
  SECURITY INVOKER `site_changes` view needs these to show *when* the GA property changed. Property IDs stay readable
  by the service role only. The alternative, a SECURITY DEFINER view, would bypass RLS for every source in the union.
- **`measurement_quality_periods.series` also accepts `'all'`** for site-wide gaps (site down, snippet gone), so a gap
  is one row, not ten.
- **Today is `unknown` until it has its own data.** The day is not over, so a zero today is never a measured zero.
  The detector (PR 2) reads closed days only.
- **The GA4 import requests only `eventCount` + `conversions`**, filtered to `conversions > 0`. Sessions summed over
  rows that carry an `eventName` dimension were never additive, so the old `sessions`/`events` totals in the UI toast
  are dropped.

### PR 1b

- **Three migrations, one per concern** (run contract, series collectors, key ownership): each PGlite fixture loads
  different tables, so one combined file would force every test to stub all of them.
- **`get_import_coverage` has no consumer in PR 1b.** PR 2 triangulation reads it; it ships now so the run contract and
  its read side are tested together.
- **`DIRECT_EVIDENCE_RULES` v1:** `uptime.down`, `uptime.snippet_missing`, `import.failed`,
  `tracking_check.tags.expected`. Only `tags.expected` observes the CortIQ collector itself among Tracking Check keys;
  PR 2 adds keys as it maps them. Health checks are never direct.
- **`replaceThrough` fixes a live bug:** `completeThrough([], true)` returns null, so a truncated import with no
  complete day replaced (deleted) the whole range. A truncated run now always passes a limit, the day before the range
  when nothing is complete, and the RPC refuses a truncated run without one.
- **`superseded` is effectively unreachable** while the one-running index holds; it guards an out-of-order commit
  (e.g. a run row inserted by hand). ga4-import's response keeps the requested status.
- **Banner and server-hit zero days are always `unknown`:** their only signal is the series itself.
- ~~The PR 2 plan must be revised against rev 2~~ — done 2026-12-17 (plan rev 2).

### PR 2 (plan rev 2, 2026-12-17)

Rev 1 of the plan is superseded. What changed against rev 1:

- **Run contract instead of a site state row.** `measurement_intel_site_state` is dropped. `measurement_intel_runs`
  holds one row per site day and detector + rules version; `mi_recover_stale_runs` → `mi_claim_site_days` →
  `mi_apply_site_day` (one transaction, refuses a stale attempt) / `mi_fail_run`. One running run per site, stale after
  15 min, failed after 3 attempts, catch-up at most 3 settled days oldest first, never today. `runOnce()` is the same
  loop over `MemoryStore` (tests, backtest) and `SupabaseStore` (Edge Function).
- **Diagnosis history is append-only** (`measurement_incident_diagnoses`, `current_diagnosis_id` on the incident); a
  new row only when `diagnosisKey` changes. `mi_replace_incident_quality` is gone: quality rows are written by the
  apply RPC in the same transaction.
- **Grouping by relation, never by time overlap alone** (same collector, sibling series, shared change or alert).
- **`confirmed_fault` needs evidence with `direct: true`** (PR 1b `DIRECT_EVIDENCE_RULES`); the rev 1 "steady sibling
  + zeros" confirm is dropped.
- **Statistics:** Bonferroni over the site day's family of tests; after a `MATERIAL_SETTINGS` change on day c the
  window [c, c+6] is scored on the old baseline and from c+7 only new-method days count; settle hours per collector.
- **Shadow:** `visible_to_owner` false on every MI row; owners see none of it, admins via `has_role`.
- **Retention:** anomalies, incidents, diagnoses and their quality rows at `least(site cutoff, 400 days)`; runs 400 days.
- **Backtest:** time splits 60/20/20 with one seed each (the test split once per version); §14.1 scenarios per class
  (technical, real change, bot, configuration) plus a week-block bootstrap for natural variation; `gateMetrics()` for
  §14.3 metrics 1–4, 7, 8. Kept from rev 1: forms from `mi_top_forms`, goals from `sites.conversion_goals`, exact counts
  in evidence while in shadow, the 28-day fallback limitation pinned in a test (the PR 4 gate decides on real exports).
- **Deferred scenarios:** collector silent / snippet missing (PR 3 coverage rows), campaign on one source and page or
  country bursts (breakdown series, PR 3), aggregate burst filtered (real exports of an aggregate site). `goal_double`
  is detected but headlined `unknown` until PR 3 adds health evidence.
