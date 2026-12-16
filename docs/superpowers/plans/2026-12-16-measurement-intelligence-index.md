# Measurement Intelligence — plan index

Spec: `docs/superpowers/specs/2026-12-16-measurement-intelligence-design.md` (approved 2026-12-16).

The spec ships as five independent PRs (§18). Each PR gets its own plan, written just before it is built so file and
line facts are current. A PR starts only after the previous one is merged and deployed.

| PR | Plan | Status |
|---|---|---|
| 0 | GA4 import fix (§4) — `2026-12-16-measurement-intelligence-pr0-ga4-import.md` | merged #282, db pushed + deployed 2026-12-16 |
| 1 | Data model (§5, §6, §7.1–7.2, §10) — `2026-12-16-measurement-intelligence-pr1-data-model.md` | merged #283, db pushed 2026-12-16 |
| 2 | Detector, diagnosis, incidents in shadow, backtest + export scripts (§7.3–§9, §14) | written after PR 1 merges |
| 3 | Shared tool layer: access policy, response contract, new tools, Ask AI + Insights on the catalog (§11) | written after PR 2 merges |
| 4 | Notifications, incident card, feedback (§12, §13) | written after PR 3 merges |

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
