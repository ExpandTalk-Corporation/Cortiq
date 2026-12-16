# Measurement Intelligence — plan index

Spec: `docs/superpowers/specs/2026-12-16-measurement-intelligence-design.md` (rev 1 approved 2026-12-16; rev 2 the
same day after review — production safety, run contract, statistics, UI, privacy; §20 maps each review point).

The spec ships as independent PRs (§19). Each PR gets its own plan, written just before it is built so file and
line facts are current. A PR starts only after the previous one is merged and deployed.

| PR | Plan | Status |
|---|---|---|
| 0 | GA4 import fix (§4.1) — `2026-12-16-measurement-intelligence-pr0-ga4-import.md` | merged #282, db pushed + deployed 2026-12-16 |
| 1 | Data model (§5, §6, §7.1–7.2, §10) — `2026-12-16-measurement-intelligence-pr1-data-model.md` | merged #283, db pushed 2026-12-16 |
| 1b | P0 hardening: GA4 run contract (§4.2), coverage per collector (§7.2), `validate_api_key` ownership (§11.2), evidence v2 + contract test (§6), `MATERIAL_SETTINGS` (§5.4) — `2026-12-16-measurement-intelligence-pr1b-p0-hardening.md` | plan written |
| 2 | Detector with run contract, diagnosis + history, grouping, incidents in shadow, backtest (§7.3–§10, §14) — `2026-12-16-measurement-intelligence-pr2-detector.md` | plan written against rev 1; **revise against rev 2 before implementation** |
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
- **The PR 2 plan must be revised against rev 2** (collectors, evidence v2, direct-evidence confirm) before it is built.

### PR 2

- **Anomalies and incidents are kept 400 days after `day_to`** (spec §15), in `measurement_intel_retention()`. An
  incident's quality rows go with it (FK `ON DELETE CASCADE`).
- **Evidence keeps exact counts.** Rows are admin-only while in shadow; the owner view (PR 4) decides what to round.
- **Deferred to PR 3:** breakdown series (source, page), the health and tracking-check collectors, external collectors,
  `missing` coverage rows, any AI, and the engaged-visits contradiction check. No notify columns until PR 4.
- **One run state row per site** (`measurement_intel_site_state.last_evaluated_day`): the first run evaluates yesterday,
  later runs catch up at most 3 closed days and never evaluate today or the same day twice. About 50 series calls per
  site and day. Alerts are read at run time, not copied.
- **Forms come from `mi_top_forms`** (top 10 by starts over the last 28 days); goals from `sites.conversion_goals`.
- **Detector rules:** a weekly-Poisson or rate anomaly can span 7 days; resolution skips `not_measured` days; p is
  stored in `expected`; `immediate` is sticky once set.
- **Diagnosis rules:** the fault score is a sum of weights; `aggregate_never` has fault weight 0; `server_hits` has no
  siblings; conversion alerts match an anomaly by subject; a change's ref key is `source:setting:changed_at`;
  `import_run` counts as a configuration change, and GA4 import runs map to no series; bot evidence comes only from
  `aggregate_filtered_daily`; a time zone change gives a `partial` quality row with basis `coverage`.
- **Quality rows of a shadow incident are hidden from owners** by the policy on `measurement_quality_periods`; rows
  without an incident stay visible.
- **Backtest:** `source_zero` is simulated as a drop of its share in the site totals until PR 3 adds the breakdown.
  The synthetic backtest showed that the 28-day fallback (before six same-weekday weeks) flags weekend days on a site
  with a strong weekly pattern; PR 2 pins it in a test and the PR 4 gate decides on real exports whether the fallback
  needs a weekday/weekend split.
