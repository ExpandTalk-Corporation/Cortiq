# Measurement Intelligence

Status: rev 1 — scope approved in brainstorming 2026-12-16 · owner: Daniel
Builds on Measurement health (`2026-11-19-measurement-health-design.md`), the MCP architecture
(`2026-12-06-mcp-architecture-design.md`) and the jurisdiction shadow pattern (`docs/runbooks/jurisdiction-enforcement.md`).

Copy rule for everything below: CortIQ states *what the data shows* and *which causes the evidence supports*, with a
support level. Never "your leads dropped because of X" as a fact, never a campaign or season as the cause unless an
external source in the evidence supports it.

---

## 1. Problem and goal

Anomalies in measurement data are usually found late, and often wrongly explained. When someone asks an AI assistant
(GA4's MCP, CortIQ's MCP, SentriSK's MCP) why leads rose or fell, the answer tends to be campaigns or seasons, while
the real cause is often a broken form, a renamed button that a goal depended on, a changed consent banner or a missing
snippet. CortIQ already has separate checks (uptime + snippet every 5 min, pipeline freshness and conversion alerts
hourly, measurement health), but nothing that:

- watches the main series of each site for unusual changes against a robust baseline;
- separates *missing data* from *zero*;
- groups related signals into one incident and weighs the possible causes against each other;
- remembers which periods of which metrics were measured badly, after the alert closes;
- gives Ask AI, MCP clients and Dashboard Insights the same facts, the same data-quality caveats and the same rules.

Goal: one shared **Measurement Intelligence layer** — detection, diagnosis, evidence, change history, data quality
and investigation tools — used by Ask AI, MCP and Dashboard Insights alike, with customer notifications only after
backtesting and shadow mode.

### Non-goals (v1)

- Statistical lead anomalies as a selling point. Prod has almost no conversion data (§2); the detector reports
  `insufficient_data` for those series and that is a correct answer.
- Tracker version per hit (phase 2, decided 2026-12-16).
- WCAG, broken links, JS errors, Core Web Vitals and site-content changes as evidence (phase 2; the evidence format
  is ready for them, §6).
- Org members' access to site data (phase 2, §11.2).
- Intraday detection. The daily detector closes a day; intraday faults are already caught by the existing 5-minute
  and hourly checks, which feed incidents as evidence.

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
  conversions.

## 3. Concepts

| Term | Meaning | Stored |
|---|---|---|
| **Observation** | One value of one series for one site day (or one breakdown value), with its coverage state | No — computed from source tables on demand |
| **Anomaly** | An observation (or run of days) outside the expected band of its series | `measurement_anomalies` |
| **Incident** | One or more related anomalies and existing alerts with one diagnosis, one AI investigation and one notification | `measurement_incidents` |
| **Evidence** | A typed fact supporting or contradicting a cause | `DiagnosticEvidence` (§6), stored with the incident |
| **Data quality period** | A metric + period that was missing, partial or suspected faulty | `measurement_quality_periods` |
| **Change** | A real change to a setting, the tracker on the site or an import | `site_change_log` + existing logs (§5) |
| **Feedback** | What the site owner says about an incident | `incident_feedback` — never a fact, never a rule input |

## 4. PR 0 — GA4 import fix (first)

### 4.1 Findings

`ga4-import` (`supabase/functions/ga4-import/index.ts`) writes one `conversion_events` row per aggregated GA4 row:

- no date dimension: one row covers the whole range; `created_at` = import time, not event time;
- the dashboard test button always imports today−7d..today, so a click on a new day duplicates overlapping days
  (dedup key includes the range); a re-run of the same range never refreshes stale counts;
- readers disagree: totals (`get_overview_metrics`, `get_attribution_gap`, `get_measurement_health`,
  `conversion_alert_stats`, Insights, hooks) count the rows; breakdowns that join real sessions drop them.

Prod has **0** `ga4_import` rows, so no historical data is polluted and no cleanup or backfill is needed.

### 4.2 Fix

- New table `external_conversions_daily(site_id, source, day, event_name, source_medium, device, page_path,
  conversions, event_count, run_id, imported_at)`. `source` CHECK `('ga4')`. `day` = the GA4 `date` dimension in the
  property's own time zone (vendor day, labelled with `VendorDaysNote` wherever shown). `page_path` goes through the
  existing path masker (`_shared/aggregate.js`). Unique on `(site_id, source, day, event_name, source_medium, device,
  page_path)`.
- New table `external_import_runs(id, site_id, source, date_from, date_to, started_at, finished_at, status, rows,
  error)`.
- Re-import = replace: an RPC deletes the site's rows for `source` and `day` in `[from, to]` and inserts the new rows in
  one transaction (same idea as `gsc-sync`'s month replace). Re-running any range never adds, it refreshes.
- GA4 request: add `date`, page through results (`limit` 10 000, at most 5 pages; a truncated run is recorded as
  `status = 'truncated'`).
- `conversion_events` gets `CHECK (event_type <> 'ga4_import')`. Existing readers stay as they are; first-party
  conversion counts can never again mix in imported rows.
- RLS: owner select on both tables (`site_id IN (SELECT id FROM sites WHERE user_id = auth.uid())`); writes service role.
- Retention: `run_data_retention()` trims `external_conversions_daily` by the site cutoff and runs by 400 days.
- Test: `tests/foundation/ga4-import-target.test.mjs` fails if any function inserts `event_type: 'ga4_import'`.

`external_conversions_daily` is the GA4 source for triangulation (§8).

## 5. Change log

### 5.1 Existing logs (reused, not copied)

`ga_property_changes` (trigger), `site_legal_profile_log`, `policy_confirmations`, `server_log_imports`,
`external_import_runs` (§4), `sites.aggregate_enabled_at`, `sites.reported_channel_enabled_at`.

### 5.2 New: `site_change_log`

`(id, site_id, changed_at, actor uuid null, actor_kind 'user'|'service', source_table, setting, old_value jsonb,
new_value jsonb)`. Written by `AFTER UPDATE` (and `INSERT` where noted) triggers on the table that owns each setting,
so it is independent of which code path writes:

| Owner table | Settings logged |
|---|---|
| `sites` | `conversion_goals` (as a diff: goals added/removed by `{id, name, type}`, changed goal ids with the names of the changed fields, `is_primary` old/new; never selector values), `tracking_mode`, `aggregate_measurement`, `consent_setup`, `consent_cmp`, `banner_language`, `timezone`, `session_timeout_minutes`, `is_active` |
| `gdpr_settings` (insert + update) | `cookie_consent_enabled`, `support_gpc`, `cookiefree_mode`, `cookiefree_method`, `anonymize_ip`, `data_retention_days`, `heatmap_tracking_enabled`, `click_to_load_enabled` (never contact emails or URLs) |
| `site_jurisdiction_tighten` (insert, update, delete) | `purpose` → `setting` |
| `site_uptime` | `snippet_version` when it changes (the only version history CortIQ has until phase 2) |

`actor` = `auth.uid()` when set, else `actor_kind = 'service'`. No backfill.

### 5.3 One read path

View `site_changes` (SECURITY INVOKER) unions `site_change_log` with the existing logs in §5.1 into
`(site_id, changed_at, kind, setting, summary jsonb, source)`. The diagnosis and the `cortiq_change_log` tool read only
this view.

Retention: site data cutoff, at least 400 days (`run_data_retention()`). RLS owner select; no client writes.

## 6. Evidence format

One type in `supabase/functions/_shared/measurement-intel/evidence.ts` (no imports; the dashboard, functions and
tests import it):

```ts
export interface DiagnosticEvidence {
  id: string;                    // stable within an incident: e1, e2, …
  kind: EvidenceKind;            // see below
  source: string;                // table, check key or external source ('ga4', 'gsc', 'tracking_check', …)
  subject: { metric?: string; dimension?: string; value?: string; goalId?: string; formId?: string };
  period: { from: string; to: string };          // site days
  observed?: number | null;      // null = not measured, never 0
  expected?: { median: number; low: number; high: number } | null;
  level: 'observed' | 'configuration' | 'inferred';
  confidence: 'confirmed' | 'suspected' | 'possible';
  ruleId: string;                // which rule produced it
  rulesVersion: string;          // DIAGNOSIS_RULES_VERSION
  refs?: { table: string; id: string }[];        // alert row, change row, tracking check run
}
```

`EvidenceKind` v1: `series_anomaly`, `sibling_signal_steady`, `sibling_signal_moved`, `breakdown_concentration`,
`breakdown_spread`, `existing_alert` (uptime, pipeline, conversion alert), `health_check` (from
`get_measurement_health`), `setting_change`, `snippet_version_change`, `import_run`, `external_source_moved`,
`external_source_steady`, `bot_signal` (`aggregate_filtered_daily`, server/AI hits), `coverage_gap`,
`tracking_check_finding`.

It aligns with the existing formats instead of replacing them:

- Tracking Check `Finding` → adapter to `tracking_check_finding` (latest run linked to the site, `site-match.ts`);
- `RiskAssessment` → same `ruleId` + version idea;
- privacy-intel `compareFacts` classes → `external_source_*` uses the same "different context is not a conflict" rule
  (GA4 vendor days vs site days = `not_comparable` below 7-day windows);
- insight facts → every evidence item becomes a `{{mN}}` fact (`_shared/insight-facts.ts`), so AI text can cite only
  evidence.

Phase 2 adds kinds (`wcag_issue`, `broken_link`, `js_error`, `web_vital`, `content_change`) without changing the shape.

## 7. Detector

### 7.1 Series catalogue v1

Daily per site day (`use_site_timezone` pattern), defined in `_shared/measurement-intel/series.ts`:

| Series | Source | Mode |
|---|---|---|
| `sessions` | `tracking_sessions.started_at` | full, cookieless |
| `page_views` | `page_views.viewed_at` | full, cookieless |
| `aggregate_visits` | `aggregate_sources_daily.visits` | aggregate |
| `consent_choices`, `analytics_accept_rate` | `cookie_consents` | banner sites |
| `form_starts`, `form_completions`, `form_completion_rate` (per `form_id`) | `form_sessions` | full |
| `goal_conversions` (per goal) | `conversion_events` | full |
| `server_hits` | `ai_bot_traffic` where `source = 'server_log'` | adapter sites |

Rates are binomial series (numerator + denominator), not plain counts.

Read RPC: `get_measurement_series(p_site_id, p_series, p_from, p_to, p_subject default null)` (SECURITY INVOKER, site
time zone header + first initialiser, per `site-timezone.test.mjs`) → `(day, value, denominator, coverage)`.

### 7.2 Coverage: missing vs zero

Every day of every series gets `coverage`:

- `not_measured` — before the series' `measured_since` (method change, `aggregate_enabled_at`, first data), outside
  the site's tracking mode, trimmed by retention, site inactive, or inside an open uptime `down` alert;
- `measured` — the collector was expected and the site sent any other signal that day (page view, aggregate hit,
  consent choice or server hit) and the snippet was seen by uptime that day;
- `unknown` — neither can be shown.

Only `measured` days count as zero. A day where *every* signal of a site is silent is not a per-series zero: it is a
`coverage_gap` (and usually already an uptime or pipeline alert). A series that falls to zero while sibling signals
continue is the strongest single sign of a measurement fault (§8).

### 7.3 Baseline and score

In `_shared/measurement-intel/baseline.ts`, pure functions, thresholds in `thresholds.ts`:

1. **Reference days**: the same weekday over the previous 12 weeks, keeping only `measured` days outside open or
   past `suspected_fault`/`confirmed_fault` quality periods (§10). If fewer than 6 remain: all `measured` days of the
   previous 28 (needs ≥ 14). Otherwise `insufficient_history`.
2. **Robust centre and spread**: median; spread = max(1.4826 · MAD, √median, 1). The √median floor keeps a flat
   history (MAD = 0) from flagging small wobbles.
3. **Small volumes**: when the median is below `minDailyExpected` (start 20), the series is evaluated on rolling 7-day
   sums against the same 7-day windows of earlier weeks, with a Poisson tail probability and an overdispersion factor
   φ = max(1, variance/mean of the reference sums). Below `minWeeklyExpected` (start 10) the result is
   `insufficient_data`.
4. **Rates**: two-proportion comparison of the last 7 days against the reference windows; requires the denominator
   minimums already used by conversion alerts (`spikeMinStarts` etc.).
5. **Anomaly** when the score passes `zThreshold` (start 4) or the tail probability passes `pThreshold` (start 0.001),
   **and** the relative change is at least `minRelativeChange` (start 40 %). Kinds: `drop`, `spike`,
   `zero_while_active`, `rate_shift`.
6. **Resolve** after `resolveDays` (start 2) consecutive `measured` days inside the band.

Start values are tuned by the backtest (§14) and frozen per `DETECTOR_VERSION`, which every anomaly row stores.

### 7.4 Run

New Edge Function `measurement-intel`, pg_cron hourly (`'47 * * * *'`, `x-cron-secret`, `verify_jwt = false`):
for each active site whose local day ended within the last hour, or whose last closed day is not yet evaluated
(catch-up at most 3 days), evaluate the closed day for every series, write anomalies, update incidents (§9), run the
diagnosis (§8), queue the AI investigation (§9.3) and notifications (§12).

### 7.5 `measurement_anomalies`

`(id, site_id, series, subject jsonb, kind, day_from, day_to, observed, expected jsonb, score, method
'daily'|'weekly_poisson'|'rate', detector_version, status 'open'|'resolved', incident_id, visible_to_owner bool,
opened_at, resolved_at)`. Partial unique index on `(site_id, series, subject) WHERE status = 'open'`.

## 8. Diagnosis

Deterministic rules in `_shared/measurement-intel/diagnosis.ts`, versioned by `DIAGNOSIS_RULES_VERSION`. Input: an
incident's anomalies + collected evidence. Output: ranked hypotheses
`{ cause, support: 'strong'|'moderate'|'weak', for: evidenceId[], against: evidenceId[] }`.

| Cause | Typical supporting evidence | Typical contradicting evidence |
|---|---|---|
| `measurement_fault` | series to zero while siblings steady (form starts steady, completions 0; page views steady, consent choices 0); `snippet_missing` / pipeline / `goal_silent` / `form_zero_completions` alert; GA4 steady for the same goal while CortIQ dropped; Tracking Check failure | siblings moved in proportion; GA4 moved the same way |
| `real_change` | change spread in proportion across dimensions, or concentrated in one source/campaign while other sources and sibling rates hold; GA4/GSC moved the same way | sibling signal to zero; change only in one collector |
| `bot_traffic` | spike concentrated in one country/device/browser or one page; `aggregate_filtered_daily` rising; server/AI hits rising; engagement per visit falling sharply | engaged visits rising with visits |
| `configuration_change` | a `site_changes` row in `[day_from − 7, day_to]` mapped to the series (§8.1) | no mapped change |
| `external_event` | GA4 and GSC move the same direction and size, no internal change | internal change or sibling-signal fault |
| `unknown` / `mixed` | default when no cause reaches `moderate`, or two causes are `strong` | — |

Hard guards (each has a test):

- A change concentrated on **one page** or a **tracker version change** alone caps a cause at `weak`. Either one needs
  a second independent piece of evidence to reach `moderate`.
- A **time zone change** is always `configuration_change` (`strong`) for every daily series on the change day, and the
  change day becomes a `partial` quality period (day boundaries moved).
- `configuration_change` and `measurement_fault` can both be `strong` ("a setting changed and measurement broke");
  the headline is then `mixed` with both named.
- `external_event` is never inferred from the calendar in v1; only from external sources in the evidence.
- No cause is ever `strong` from `inferred` evidence alone.

### 8.1 Setting → series map

`conversion_goals` → `goal_conversions`; `tracking_mode`, `consent_*`, `banner_language`, `gdpr_settings` consent
fields, `site_jurisdiction_tighten` → `consent_*`, `sessions`, `page_views`, `form_*`; `aggregate_measurement` →
`aggregate_visits`; `timezone`, `snippet_version`, `is_active` → all series; `import_run` → `server_hits` and external
sources. The map lives in `series.ts` next to the series catalogue.

## 9. Incidents

### 9.1 Grouping

A new anomaly joins an open incident of the same site when the periods overlap within ±1 day **or** both cite the same
`site_changes` row or existing alert. Otherwise it opens a new incident. Existing open alerts (`uptime_alerts`,
pipeline freshness, `conversion_alerts`) of the site in the incident period are attached as `existing_alert`
evidence; they are not re-implemented. An incident resolves when all its anomalies and attached alerts are resolved.

Cross-site grouping (one tracker release hitting many sites) is phase 2.

### 9.2 `measurement_incidents`

`(id, site_id, day_from, day_to, status 'open'|'resolved', headline_cause, hypotheses jsonb, evidence jsonb
(DiagnosticEvidence[]), rules_version, investigation jsonb null, investigation_run_id null (agent_runs),
visible_to_owner bool, immediate bool, opened_at, resolved_at, opened_notified_at, resolved_notified_at,
digest_notified_at)`.

`immediate` = headline `measurement_fault` with `strong` support, or an attached `existing_alert` of kind
`snippet_missing`, `down`, pipeline stopped, `goal_silent` or `form_zero_completions`.

### 9.3 One AI investigation per incident

On open and on a material change (a new anomaly or a changed headline), the investigation runs once through the
shared tool layer (§11) with the incident's evidence as `{{mN}}` facts. Output: a short summary, the hypotheses in the
order of the deterministic diagnosis, what to check next. `validateInsight` applies (one retry, then dropped and
logged in `agent_runs`). The AI may phrase and explain; it may **not** change `headline_cause` or support levels.
AI budget: `checkAiBudget`/`recordAiUsage`, BYOK via `loadAnthropicKey`. Without budget the incident still exists,
without an investigation.

## 10. Data quality periods

`measurement_quality_periods(id, site_id, series, subject jsonb, day_from, day_to, status, basis, incident_id null,
created_at)`:

- `status`: `missing` (coverage `not_measured`/`unknown` inside an otherwise measured span), `partial` (e.g. time zone
  change day, truncated import), `suspected_fault` (incident headline `measurement_fault` ≥ `moderate`),
  `confirmed_fault` (only from `confirmed` observed evidence: an existing alert confirmed by two checks, or a sibling
  signal at zero for ≥ 2 measured days);
- `basis`: `diagnosis` | `coverage` | `owner_reported`. Owner feedback (§13) may add a row with
  `basis = 'owner_reported'`; it is shown as "the owner reports …" and never upgrades `status`.

Rows stay after the incident resolves; they are part of the history of the data, retained as long as the data they
describe (site cutoff). Every tool answer covering a period returns the intersecting rows (§11.3), and the baseline
excludes `suspected_fault`/`confirmed_fault` days (§7.3).

## 11. Shared tool layer

### 11.1 One layer, three callers

- **MCP**: unchanged entry (`_shared/mcp/pipeline.ts`), new tools below.
- **Ask AI**: `ai-assistant` drops its own `TOOLS` array and `executeTool` switch (14 re-implemented tools) and calls
  the catalog's handlers in-process through the same pipeline steps (authorize → validate → handler → small counts →
  audit). System prompt, `FREE_TEXT_GROUNDING_RULES`, `groundAnswer`, rate limit and budget stay.
- **Dashboard Insights**: `generate-dashboard-insights` builds its facts from the same handlers instead of its own
  queries. Touching it also fixes its two known faults: the AI budget check (`checkAiBudget`) and the `insight_type`
  values outside the table CHECK (`opportunity|warning|trend|optimization`).

`tests/foundation/single-tool-layer.test.mjs` fails if `ai-assistant` or `generate-dashboard-insights` define their own
tool list or query `conversion_events`/`page_views` directly.

### 11.2 Access policy from verified identity

New `_shared/measurement-intel/access.ts` → `resolveAccess(principal)`:

```ts
interface Access {
  subject: { kind: 'user'; userId: string } | { kind: 'key'; keyId: string; createdBy: string | null };
  siteIds: string[];
  role: Record<string, 'owner'>;          // v1: owner only
  dataClasses: DataClass[];
  smallCountMin: number;                   // 5 for every subject in v1
}
```

- **User** (dashboard, Ask AI): JWT verified with `auth.getUser`; sites = those the user owns (data RLS is owner-only
  today; org members get no partial view).
- **Key** (MCP): `validate_api_key`; sites = the key's sites **and** only while `api_keys.created_by` still owns the
  site (new check: a transferred site stops answering for the old owner's key).
- The pipeline enforces each tool's `dataClasses` against `Access.dataClasses` (today metadata only). v1 classes:
  `aggregate_metrics`, `configuration`, `measurement_quality`, `incident`.
- Small-count suppression is read from `Access.smallCountMin`, not from which surface called. In v1 it is 5 for
  everyone; the point is that a later change is a policy change, not a surface check.

Phase 2: org members' data access (owner-only RLS on ~35 tables and read RPCs), finer data classes per key.

### 11.3 Response contract (additive)

Every tool result gains, alongside its current fields:

```json
{ "data_quality": [{ "series": "form_completions", "subject": {"formId": "…"}, "from": "…", "to": "…",
                     "status": "suspected_fault", "basis": "diagnosis", "incident_id": "…" }],
  "caveats": ["vendor_days", "insufficient_history"] }
```

Additive, so existing MCP clients keep working. `data_quality` is computed per series and period the tool answered,
never site-wide.

### 11.4 New tools (group `Measurement Quality`)

| Tool | Returns |
|---|---|
| `cortiq_measurement_health` | `get_measurement_health` with sentences from `checkSentence` |
| `cortiq_incidents` | open/recent incidents, or one incident with hypotheses, evidence and data quality |
| `cortiq_breakdown_change` | for `series`, `dimension`, `period`, `baseline`: per value observed vs expected and its share of the total change, top values + `other`; dimensions `page`, `source`, `country`, `device`, `browser`, `form`, `goal`; unavailable combinations (e.g. `browser` on aggregate-only sites) return `not_available` with a reason |
| `cortiq_data_quality` | quality periods for a series and period |
| `cortiq_change_log` | `site_changes` rows in a period |

Each needs a `SMALL_COUNT_RULES` entry (existing test). Breakdown values below 5 are hidden; paths are masked.
`group` union in `_shared/mcp/types.ts` gains `'Measurement Quality'`.

### 11.5 Ask AI investigation

`AIAssistantAction` gains `'investigate'` with an incident id; the incident card's "Investigate with Ask AI" opens the
existing single panel (`openPanel('investigate', incidentId)`). Prompt procedure: read `cortiq_incidents` → break the
change down with `cortiq_breakdown_change` → check `cortiq_change_log` and `cortiq_data_quality` → answer with the
deterministic hypotheses, each claim citing a fact; must name intersecting data-quality periods; must not name a
campaign or season as a cause without external-source evidence. `ai-panel-merge.test.mjs` keeps the single panel.

## 12. Notifications

Hybrid, decided 2026-12-16:

- **Immediate** email when an `immediate` incident (§9.2) opens or resolves; at most one immediate email per site per 6 h
  (further ones wait for the digest).
- **Daily digest** at 07:00 in the site's time zone listing other incidents opened or resolved since the last digest.
  No incidents, no email.
- Recipient: the site owner only (`auth.admin.getUserById`), as today.
- Sender: `ALERT_EMAIL_FROM` default changes to `CortIQ <noreply@expandtalk.se>`; new `ALERT_EMAIL_REPLY_TO`
  (default `info@expandtalk.se`) passed as Resend `reply_to` by `sendAlertEmail`. expandtalk.se is already verified in
  the shared Resend account (SentriSK sends from it), so `EMAIL_SETUP_STEPS` in `_shared/uptime.ts` shrinks to: create a
  Sending-access API key, then `supabase secrets set RESEND_API_KEY=…`. Free plan: 100 emails/day shared with
  SentriSK — the backtest reports projected volume against it.
- Flag `MEASUREMENT_INTEL_NOTIFY` = `off` (default) | `admin` (all emails go to `ALERT_ADMIN_EMAIL` only) | `owners`.
- Dedup with existing emails: while the flag is `off`/`admin`, uptime, pipeline and conversion alert emails work as
  today. When it is `owners`, those alerts are emailed only through their incident.
- Email content: sentences from `_shared/measurement-intel/copy.ts` and the deterministic headline; never the AI text;
  no counts below 5; a link to the incident in the dashboard.

Nothing is sent while `RESEND_API_KEY` is unset (status as of 2026-11-17).

## 13. Feedback

`incident_feedback(id, incident_id, site_id, user_id, verdict 'measurement_fault'|'real_change'|'false_alarm'|'unsure',
note text ≤ 500, created_at)`. RLS: the site owner inserts and reads rows of own sites; `user_id` stamped by trigger.

Rules (test-enforced by name): no detector, diagnosis or quality code reads this table. It is shown on the incident
card as "You marked this as …", may add an `owner_reported` quality row (§10), and is used offline by the backtest as
a human label when measuring precision. Changing rules because of feedback is a reviewed code change with a new
`DIAGNOSIS_RULES_VERSION`, never automatic.

## 14. Backtest and shadow mode

### 14.1 Backtest

- `scripts/measurement-intel/export-series.mjs`: read-only (`supabase db query --remote --read-only`) export of daily
  series per site as aggregate counts to a path **outside the repo** (`MI_DATA_DIR`).
- `scripts/measurement-intel/backtest.mjs`: replays every day of history through the same `series`/`baseline`/
  `diagnosis`/grouping code, plus synthetic fault injection (a form's completions to zero, one source to zero, consent
  choices halved, goal double-counting, a bot burst on one page).
- Labels: a JSON file outside the repo (`MI_LABELS`), since real labels name sites. Known incidents to cover, where the
  history reaches them: referrer storage blackout (2026-07-16 → 2026-10-16), mobile Safari logged as AI bots
  (2026-11-05), analytics opt-ins stopping on one site (from 2026-11-05), crawler bursts in aggregate counts
  (2026-11-07), JS-crawler direct spike (2026-11-12 → 14), and pipeline gaps found by pipeline freshness.
- Output: per site and in total — anomalies, incidents, immediate and digest emails per week, recall on labels and
  injections, cause class per label, and candidate false alarms (incidents overlapping no label) for manual review.
- CI fixture: synthetic series only (`tests/measurement-intel/fixtures/`); never real customer data.

### 14.2 Shadow mode

With `MEASUREMENT_INTEL_NOTIFY = off`, everything runs and is stored with `visible_to_owner = false` (RLS hides it
from owners; platform admins read it). `admin` adds the emails to the admin address.

### 14.3 Gate to `owners`

All of the following, decided by Daniel:

1. Backtest: every labelled incident inside the history is detected and none is headlined `real_change`; every
   injected fault is detected.
2. Backtest + ≥ 2 weeks shadow: ≤ 1 immediate email per site per 30 days, ≤ 2 digest days per site per week, total
   volume within the Resend budget.
3. Shadow: every incident reviewed by the admin; ≤ 30 % false alarms.

Then `visible_to_owner` turns on per site (first the owner's own sites), then the flag goes to `owners`.

## 15. Privacy and security boundaries

- Anomalies, incidents, evidence and quality periods hold aggregate counts, masked paths and configuration only —
  never visitor-level data, IPs, user agents, raw URLs with query strings, form values or selector values.
- Evidence and tool output pass the small-count rule (5); an email never shows a count below 5.
- RLS on every new table, owner select, service role writes; `incident_feedback` owner insert.
- New functions: `measurement-intel` (cron, `verify_jwt = false`, `x-cron-secret`); no new public endpoint.
- Retention in `run_data_retention()`: anomalies, incidents, feedback 400 days; quality periods and
  `external_conversions_daily` follow the site cutoff; `site_change_log` site cutoff, at least 400 days.

## 16. Testing

- Unit (`node:test`): baseline (flat history, MAD = 0, small volumes, overdispersion, insufficient history), coverage
  (missing vs zero, site-wide silence), every diagnosis rule and hard guard, grouping, notification routing and rate
  limit, response contract.
- PGlite foundation: change-log triggers per owner table (diff shape, no selector values, no emails), `site_changes`
  view, `get_measurement_series` time-zone pattern, the `conversion_events` CHECK, RLS (shadow invisible to owners,
  feedback isolation, key whose creator no longer owns the site).
- Boundaries: `ga4-import-target`, `single-tool-layer`, feedback-never-read, new tools in `SMALL_COUNT_RULES`, email
  sender defaults, no real data in fixtures.
- Backtest smoke test on the synthetic fixture.

## 17. Phase 2

Tracker version per hit (payload field, version bump + SRI pin + WP release) and as a breakdown dimension; WCAG,
broken links, JS errors, Core Web Vitals and content-change evidence; calendar/holiday and owner annotations for
`external_event`; seasonality and changepoint detection; cross-site incidents; org members' data access; data-quality
badges on dashboard charts; intraday detection.

## 18. Delivery order

| PR | Content |
|---|---|
| 0 | GA4 import fix (§4) |
| 1 | Data model: `site_change_log` + triggers + `site_changes`, `measurement_quality_periods`, `DiagnosticEvidence`, `get_measurement_series` |
| 2 | Detector, diagnosis, incidents, `measurement-intel` cron in shadow; backtest + export scripts |
| 3 | Shared tool layer: access policy, response contract, new tools, Ask AI + Insights on the catalog, investigation |
| 4 | Notifications (hybrid, Resend sender/reply-to, flag), incident card + feedback in Measurement health |

Each migration version from `node scripts/next-migration.mjs`.

## 19. Found during review, outside this spec

- `google-ads-quality-upload/index.ts:260-273` inserts into `security_audit_log` with a non-existent `site_id` column
  and without the NOT NULL `resource_type`; the error is returned, not thrown, so it fails silently on every call.
