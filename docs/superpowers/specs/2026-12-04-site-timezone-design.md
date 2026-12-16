# Site time zone for report days

Date: 2026-12-04 · Branch: `feat/site-timezone` · Status: phase 1 built, phase 2 open

## Goal

Each site has a report time zone (`sites.timezone`, IANA name). Report days start and end at local midnight
in that zone, as a GA4 property time zone does. Until now every day was a UTC day.

## Decisions

- **Column:** `sites.timezone text NOT NULL DEFAULT 'UTC'`. A shape CHECK (`sites_timezone_shape`) plus the
  trigger `sites_validate_timezone`, which calls `is_valid_timezone()` (`pg_timezone_names`, full `Area/City`
  names or `UTC`; abbreviations such as `CET`, offsets and `posix/` names are rejected with 22023). Existing
  sites keep UTC, so nothing changes for them until the owner picks a zone.
- **SQL helpers** (`20261231200012_site_timezone.sql`): `site_tz(site)`, `site_day(site, ts)` and
  `use_site_timezone(site)`, which runs `set_config('TimeZone', tz, true)`.
- **Read RPC pattern** (`20261231200013_site_timezone_read_rpcs.sql`): the header has `SET "TimeZone" = 'UTC'`,
  and the first DECLARE initialiser is `v_site_tz text := public.use_site_timezone(p_site_id);`. Inside the
  function, `p_from::timestamptz`, `ts::date` and `date_trunc('day', ts)` all use local days. The caller's zone
  is restored when the function returns, which the PGlite test proves. A test fails if a later migration
  redefines one of these RPCs without the switch.
- **TS helpers:** `supabase/functions/_shared/site-time.ts` (`dayInZone`, `todayInZone`, `zonedMidnightUtc`,
  `rangeBoundsInZone`, `windowInZone`, `siteTimeZone` with a 60 s cache and UTC fallback). The frontend uses
  the same module through `src/lib/siteTime.ts`, which adds browser-only helpers. There is one copy of the
  date logic.
- **Range bounds:** an inclusive day range `from..to` becomes `[local midnight of from, local midnight of
  to + 1)` in UTC instants. DST days are 23 or 25 hours long; tests cover the Europe/Stockholm change days
  (29 Mar and 25 Oct 2026).
- **UI:** Setup → Site settings → "Report time zone" (`SiteTimeZoneSetting.tsx`): a select with UTC first,
  then every zone the browser supports, plus "Use my time zone (X)". New sites (AddSiteForm,
  OnboardingWizard) get the browser zone; if the database rejects it, the insert retries with UTC.

## Survey

### (a) Read-time grouping of raw timestamps (phase 1, done)

| Where | Change |
|---|---|
| 29 RPCs: `get_overview_metrics`, `get_analytics_summary`, `get_realtime_stats`, `get_top_pages`, `get_top_paths`, `get_content_pages`, `get_content_performance`, `get_heatmap_pages`, `get_key_page_visits`, `get_navigation_flow`, `get_page_funnel`, `get_source_breakdown`, `get_campaign_breakdown`, `get_geo_breakdown`, `get_social_daily`, `get_social_overview`, `get_segment_stats`, `get_custom_dimension_breakdown`, `get_event_property_keys`, `get_cookiefree_summary`, `get_attribution_gap`, `get_form_stats`, `get_kpi_monthly`, `get_paid_ads_summary`, `get_data_coverage`, `get_ai_influence`, `get_ai_bot_tracking`, `get_reported_channel`, `consent_acceptance_by_country_lang` | Switch to the site zone (pattern above). Bodies are copied from their latest definitions. |
| Dashboard filters (`src/lib/dashboard/filters.ts`, `DashboardFiltersContext`) | "Today", presets, the future-date clamp and `rangeBounds()` use the site zone. The context exposes `timeZone` and `bounds`. |
| Hooks `useAIAgentJourney`, `useAISearchTraffic`, `useZeroClickRisk`; tabs AIBot, AI, ZeroClickRiskIndex, Ecommerce | Timestamp bounds come from `rangeBounds(from, to, tz)`; tz is part of the query key. |
| `ai-assistant` | A bare `since`/`until` date means local midnight; the default window is the last 7 local days; `cortiq_daily_visitors` buckets by local day. |
| `mcp-server` (`_shared/mcp/`, phase 2) | Same semantics as ai-assistant. The pipeline reads `siteTimeZone()` for tools that take `since`/`until` and passes `ctx.timeZone`; `windowOf()` turns a bare date into local midnight, defaults to the last 7 local days through today, and returns the day labels for date-keyed tables (`link_click_counts.day`, `funnel_analytics.date`). `cortiq_daily_visitors` buckets by local day and also returns `time_zone`. Field names are unchanged; `window.since`/`until` are UTC instants of local midnights. |

### (b) Write-time daily rollups

Converted in phase 1, using a simple key at ingest: `dayInZone(now or event time, siteTimeZone(site))`.

| Function | Table / RPC |
|---|---|
| content-tracking | `content_heatmap_points.date`, `scroll_depth.session_date` |
| funnel-analyzer | `funnel_analytics.date` |
| track-navigation | navigation counter `p_date` |
| pixel-tracking | `increment_heatmap_grid_intensity` `p_date` |
| import-server-logs | server log daily rows, keyed by the log line's own timestamp |
| ab-test-calculator | daily test result row |

**Cut-over:** rows written before this deploy, or before a site changes its zone, keep the day they were
written under. For sites on UTC, which is every existing site, nothing changes. After a zone change,
counters keyed per day will have one day around the change that mixes UTC and local hours. The settings
copy says so: event-based reports follow the change for past days, while daily counters keep their day.
Nothing is backfilled.

Phase 2:

| Rollup | Status |
|---|---|
| `aggregate_*_daily` (sources, pages, countries, conversions, goal countries, filtered) via `ingest_aggregate_hit` | **Built** (`20261231200014`): day key, salt day and visitor-hash day are all `site_day(site, at)`; see (c). Before: tied to the daily salt and `aggregate_visitors` (see (c)). The day key, the salt day and the visitor-hash day must stay the same day, or a visitor straddling midnight is counted twice or the burst filter mismatches. |
| `link_click_counts` (`link-click-counter`) | **Built** (`20261231200014`): `dayInZone(now, siteTimeZone(site))`. Rows from before are UTC days and are not shifted. |
| `analytics_summary` | Dead (checked 2026-12-11). No reader: `generate-dashboard-insights` calls the `get_analytics_summary` RPC (site zone since phase 1), not the table, and nothing in `src` or other functions selects it. The only writer, `aggregate_tracking_events()`, has no caller or cron, and `analytics-content` was deleted (db7ac712). Nothing to convert; drop the table and function in a later cleanup migration. |
| `cloudflare_analytics.day` | The Cloudflare GraphQL API returns UTC days. Left as is; ConsentImpact labels it "Days in UTC (Cloudflare)" (`VendorDaysNote`). |
| GA4, Search Console, Bing, Google Ads imports | Days come from the vendor (property or account zone). Not CortIQ's to shift. Labelled with `VendorDaysNote` where shown: GA4 (TrafficSourcesAnalysis, AITab GA4 fallback, SegmentsTab GA path, GoogleAnalyticsIntegration), Search Console (GSCVisibilitySection, HighImpressionLowCTR, GSCAIPerformanceSection), Bing (BingWebmasterDashboard), Google Ads (ClickFraudTab when connected). |
| `jurisdiction_decisions_daily`, `gtm_audit_stats_daily`, `csp_reports` | Operational and privacy logs, not site reports. Stay UTC. |
| `ai-bot-tracker`, `server-hit`, `cloudflare-ingest` | They store raw timestamps (`ai_bot_traffic`), and the reads already use local days through `get_ai_bot_tracking`. No change needed; they were left alone because another branch edits their dedup. |

### (c) Daily salts (privacy-bound)

- `aggregate-hit` hashes `salt|site|IP|UA` with a salt for the UTC day. `aggregate_retention()` (hourly)
  deletes `aggregate_salts` and `aggregate_visitors` for every day before the current UTC day.
- **Property that must hold:** a salt and its visitor hashes are deleted when the day they belong to ends,
  so no hash can be linked across days. Phase 1 did not touch this: the salt stayed on UTC days.
- **Built in phase 2** (`20261231200014`), as the option below: `aggregate_site_salts(site_id, day, tz, salt)` from
  `aggregate_site_salt(site, now)` (service role only), which returns the salt, its local day and the instant `at`;
  `aggregate-hit` hashes with that salt and passes `p_now = at` to the ingest RPCs, so the row day is the salt day.
  A UTC site's first site salt of a day is the legacy UTC salt, so its hashes do not change at the cut-over.
  Ingest calls without `p_now` (the previous function version) keep the UTC day and the legacy salt day.
  `aggregate_retention()` runs every 15 minutes and deletes legacy salts before the UTC day, site salts before
  the site's local day (or made for another zone), `aggregate_visitors` before the site's local day and any visitor
  row whose day has no salt left; visitor rows hashed with a legacy UTC salt (`aggregate_visitors.utc_salt`: rows
  from before the migration and from the old function during the deploy window) go when the UTC day ends, so on a
  site west of UTC no hash outlives its salt. A timezone change deletes that site's salts and visitor rows at once.
  `tests/foundation/site-timezone-aggregate.test.mjs` covers midnight, DST, retention, UTC sites and readers.
  Follow-up: drop `aggregate_daily_salt()` and the legacy `aggregate_salts` rows once no caller is left.
- **Phase 2 option (as designed):** a salt per site and local day, deleted by a retention run that compares against each
  site's local date (`site_day(site, now())`). The deletion delay stays under one hour, which is the same as
  today. The longest any salt lives is still about 25 hours (on a DST day). Per-site salts multiply salt rows
  by the number of aggregate sites, which is fine at current scale. A jurist check is needed if the copy says
  "deleted at midnight" in a local sense. The current copy says "when the day ends" and stays true either way.

## Unique visitors

A sum of daily distinct visitors over a range overcounts: someone who returns on two days counts twice.

- The aggregate Overview card said "Visitors". It now says "Daily visitors (sum)" (card and Sources table).
  The "How this is counted" note already explains it. Social and AI referral tables already used that label.
- The Cookie-free tab's "Unique Visitors" was `count(DISTINCT session_id)`. `tracking_sessions` has no
  visitor ID, so it is now labelled "Distinct session IDs", with a note that visitors are not counted.
- Server-log analytics summed `unique_visitors` per page and day under "Unique Visitors (est.)". It now
  says "Daily visitors (sum, est.)". ConsentImpact's Cloudflare figure now reads "daily uniques (sum)".
- `tests/foundation/visitor-labels.test.mjs` guards these labels. True range uniques for aggregate mode
  are impossible by design (the hashes are deleted daily).
- Not changed: the ai-assistant `cortiq_sessions_summary` returns `unique_visitors` = session count. That is
  an API field name; renaming it is a breaking change for MCP clients. Document or version it separately.

## Tests

- `tests/foundation/site-time.test.mjs`: TS helpers, the DST offsets and day lengths for Stockholm and
  Santiago, range bounds, tool windows, the cache and fallback, and the browser helpers.
- `tests/foundation/site-timezone.test.mjs` (PGlite): the column default and IANA rejection, `site_day`
  across DST, the switch being scoped to the RPC, every RPC following the pattern, the guard against later
  redefinitions, and a local-day count in `consent_acceptance_by_country_lang`.
- `tests/foundation/dashboard-filters.test.mjs`: today, presets and bounds in the site zone.
- `tests/foundation/site-day-static.test.mjs`: fails on a new `toISOString()` cut to a day
  (`split('T')[0]`, `slice(0,10)`, `substring(0,10)`) in `supabase/functions` outside an allow-list with
  reasons. It also checks that the converted rollups use the helpers.
- `tests/foundation/site-day-frontend.test.mjs` (phase 2): the converted dashboard files take site days, and
  DashboardTabs passes no browser `dateRange` to them. MCP windows are covered by `mcp-handler-logic` and
  `mcp-pipeline` (local midnight, default window, `time_zone` on daily visitors).

## Frontend follow-ups (phase 2, done)

Components that built instants from browser-local `dateRange` Dates or cut UTC days from `new Date()` now take
their days from the site zone:

| Where | Change |
|---|---|
| AnalyticsTab, TrafficSourcesAnalysis, TopPagesData | Day strings from `useDashboardFilters().filters` (the RPCs count them in the site zone); tz in query keys/effect deps. GA4 gets the same day labels and reads them in the property zone. |
| AgentOpsTab (`useAgentTelemetry`) | `bounds.start`/`bounds.end` (end exclusive, `.lt`); the cost trend buckets by `dayInZone(hour, tz)`. Company-level data, cut by the selected site's zone. |
| ContentTrackingAdvanced | `bounds` with `.lt(end)`; element and form day labels via `dayInZone`/`todayInZone`. |
| ServerLogAnalytics (`useServerLogAnalytics`) | Report days from `filters` (import-server-logs keys rows by the site zone). |
| UserLTVTab | Its own picker's calendar days → `rangeBounds(from, to, tz)`. `user-lifetime-value` validates but ignores the dates today. |
| ExportButton | Filename date = today in the site zone (`useOptionalDashboardFilters`, viewer zone outside the dashboard). |
| `useNavigationAnalytics` (Navigation page, outside the filters provider) | Takes `sites.timezone`; last N days through today in that zone. |
| `useCoverageByCountry`, `usePixelReadiness` | Consent answers and aggregate goal/summary days through today in the site zone; `coverage_by_country` (jurisdiction log) keeps UTC days. |
| `useAITraffic` (GA4) | Numeric "last N days" counts back from the viewer's today, not a UTC day. |

`tests/foundation/site-day-frontend.test.mjs` fails on `dateRange.from.toISOString()`, a `toISOString()` day cut or a
stored timestamp cut to 10 characters in these files, and checks that each takes the site's days. ExportExample no
longer exists. Dead components (not imported anywhere, not converted): `AITrafficSummaryWidget`,
`GoogleSearchConsoleWidget`, `SearchTermsAnalytics`, and the hook `useGoogleAdsData`. GA4 hooks (`useGA4SearchTerms`,
`useGASegmentAnalytics`, GoogleAnalyticsIntegration) pass GA4 dates and stay as they are.

## Deploy order

1. The future-dated migrations already on main (20261205… to 20261230…) keep their versions and sort before
   `20261231200012`, so `20261231200013` replaces their latest RPC bodies. A migration added later that sorts
   before `20261231200013` and redefines one of these RPCs must be folded into it (the test fails otherwise).
2. `supabase db push --remote` for `20261231200012` and `20261231200013`.
3. Functions: ai-assistant, content-tracking, pixel-tracking, import-server-logs (funnel-analyzer,
   track-navigation and ab-test-calculator were deleted by fix/security-debt).
4. dist FTP (settings UI, filters, labels).
5. Phase 2 clients (no migration): mcp-server (shared `_shared/mcp/` windows), then dist FTP for the converted
   dashboard files and the vendor-day labels.
