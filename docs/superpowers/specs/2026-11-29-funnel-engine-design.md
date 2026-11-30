# Funnel engine (spec 1): session-based funnels in Postgres

Date: 2026-11-29 · Status: design approved section by section (1–6), spec awaiting review

## Goal

Give customers funnels they can trust: "of the visits with consent that did step 1, how many went on to step 2, 3 … within
the same visit". Today `funnels` has a config table but `funnel_analytics` has no reliable writer, the form funnel reads a
table without a writer (`form_field_analytics`), and the ecommerce view counts rows in the browser (capped at 1000 rows).

Scale target: ~1M sessions per month per site, ~10 events per session. Approach B: one event table in Postgres with
daily aggregates per saved funnel, plus a bounded exploration query on raw events. No external analytics store.

Out of scope (later specs): cross-visit / user-level funnels, time-to-convert distributions, segment comparison,
funnel suggestions.

## 1. Data model

- **`session_events`**: one row per funnel-relevant event in a consented visit. It is partitioned by month on
  `occurred_at` (`PARTITION BY RANGE`), and the monthly job creates partitions ahead of time.
  - Columns: `site_id`, `session_id` (→ `tracking_sessions`), `occurred_at`, `event_name`, `page_path`,
    `props jsonb` (flat, see §4).
  - Index: `(site_id, occurred_at)` and `(site_id, event_name, occurred_at)` per partition.
- **`tracking_sessions.session_scope`**: `'tab' | 'page' | null`. It is sent by the tracker (§4).
- The old `funnel_analytics` table is replaced by `funnel_daily` and is no longer read anywhere.

## 2. Funnels and aggregates

- **`funnels.steps` new format:** an ordered array of 2–10 steps. Each step is
  `{ "name", "match": { "event_name"?, "page_path"?, "path_match": "exact"|"prefix", "props"?: { key: value } } }`.
  Rows in the old format (`{name,url,event}`) are migrated once to the new format.
- **Semantics:** a visit reaches step N when steps 1..N happen in order in the same visit. Repeats count once per visit.
  Only sessions with `session_scope` `tab` or `null` take part (§4).
- **`funnel_daily`** `(funnel_id, site_id, day, step_index, visits)`:
  - An hourly job recomputes today and yesterday for active funnels.
  - A nightly job recomputes the last 3 days and fills funnels that are new or edited (backfill over the site's retention).
  - Editing `steps` invalidates the funnel's days.
- **`get_funnel_report(p_site_id, p_funnel_id, p_from, p_to)`**: reads `funnel_daily`, returns per step visits,
  step conversion and drop-off, the number of excluded page-scope visits and measurement coverage (§4).
  - Exploration mode (an unsaved definition) runs the same matching against `session_events` and is limited to
    ≤ 31 days and a statement timeout.

## 3. UI: Funnels tab

- A new tab `FunnelsTab.tsx` with the hook `useFunnelReport.ts`, registered in `DashboardTabs.tsx`.
- **Contents:**
  - A list of saved funnels and a step editor (event / page / prop filters).
  - A bar chart with conversion per step and drop-off between steps.
  - An explore button for unsaved definitions.
- **States:**
  - Empty: no funnels.
  - No data: no consented visits in the range.
  - Loading.
  - The page-scope line (§4).
- Global date filter; site switching follows the existing tab pattern.

## 4. Privacy and data boundaries

- **What is written:**
  - `session_events` is written only from consented paths (track-event, ecommerce-tracking, form tracking).
  - When the customer sets the purpose to Off, nothing is written (same read as other wired collectors).
- **What is never stored:** click IDs, email, transaction IDs.
- **Ecommerce allowlist:** `item_id`, `item_name`, `item_category`, `price`, `quantity`, `currency`, `value`.
- **`props` rules:**
  - Flat only.
  - Keys must match `^[a-z0-9_]{1,40}$`; other keys are dropped.
  - Total size ≤ 1 kB.
  - Values are masked like `_shared/aggregate.js` (emails/IDs/tokens).
- **Access:**
  - No grants to anon/authenticated on `session_events` or `funnel_daily`.
  - Reads go only through RPCs with an explicit owner check.
- **Retention:**
  - Follows `run_data_retention()`: rows are deleted per site according to its retention, and whole partitions are
    dropped once they are older than the longest retention of any site.
  - `funnel_daily` follows the same retention.
- **Small numbers:** small cells are not suppressed. This is the customer's own consented first-party data and the
  report has no per-person view.
- **Measurement coverage:**
  - Exact only when aggregate measurement is on: consented visits / aggregate visits.
  - Otherwise the banner's acceptance rate is shown, labelled "estimate".
- **`session_scope`:**
  - The tracker sends `'tab'` (sessionStorage) or `'page'` (memory only), and the value is stored in
    `tracking_sessions`.
  - Page-scope sessions are excluded from all funnels and the report shows "N visits were measured per page view and
    are not included".
  - A missing flag means `tab`. A one-time backfill leaves old rows `null`, and they are included.
- **Copy:** "visits with consent", "within the same visit".
- **Legal texts:** Privacy policy §5 and one DPA sentence. The jurist agent reviews them before release.

## 5. Existing funnels, ecommerce and MCP

- **Form funnel:**
  - Rebuilt on `form_sessions` via `get_form_funnel(p_site_id, p_form_id, p_from, p_to)`: the funnel is "number of
    fields filled" 1..N + submitted.
  - `form_field_analytics` has no writer: check `count(*)` in prod and drop the column if it is empty. The cleanup is a
    separate change.
- **Ecommerce:**
  - `get_ecommerce_summary(p_site_id, p_from, p_to)` (SECURITY INVOKER) replaces the client-side fetch and its
    1000-row cap.
  - `ecommerce-tracking` also writes `session_events` and deduplicates on (session, event, item_id) within 2 s.
- **MCP:**
  - `cortiq_funnel_completion` → `get_funnel_report` (takes `funnel_id`; without one it lists saved funnels).
  - `funnel_analytics` is removed from the table description.
- **Load test** on a Supabase branch: 1M sessions/month × ~10 events × 3 months.

  | What | Target |
  |---|---|
  | Extra ingest latency | ≤ 5 ms p95 |
  | Hourly job | < 60 s |
  | Nightly job | < 10 min |
  | Report | < 500 ms |
  | Exploration | < 15 s |

  The backfill must not lock ingest. Results go in `docs/runbooks/funnel-engine.md`.

## 6. Tests

**A. Database (PGlite, `tests/foundation/funnel-engine.sql` + `.test.mjs`, migrations included via `\ir`)**
- **Partitions:**
  - A row is routed to the right monthly partition.
  - A missing partition fails explicitly; it never drops the row silently.
- **Funnel semantics:**
  - Steps count in order within one visit; step 2 before step 1 does not count.
  - Repeats count once.
  - Prop filters match.
  - An empty range returns zeros, not an error.
- **`funnel_daily` vs raw:** the hourly job gives the same numbers as a direct query on `session_events` for the
  same range. This is the main drift test.
- **`session_scope`:**
  - `page` is excluded everywhere and counted in the page-scope line.
  - A missing value means `tab`, and backfilled `null` rows are included.
- **Privacy:**
  - No anon/authenticated grants.
  - The RPCs refuse a non-owner.
  - No data leaks to another site.
- **Retention:**
  - Rows are deleted per site.
  - A partition is dropped only after the longest retention.
  - `funnel_daily` is cleaned the same way.
- **Forms and ecommerce:**
  - `get_form_funnel` returns 1..N + submitted.
  - `get_ecommerce_summary` is correct above 1000 rows.
  - Dedup applies within 2 s, not at 3 s.

**B. Ingest (`edge-harness.mjs`)**
- No consent, or the customer's Off, → no `session_events` row from track-event, ecommerce-tracking or form tracking.
- **`props`:**
  - Bad keys are dropped.
  - Values over 1 kB are rejected.
  - Nested objects are rejected.
  - Emails/IDs are masked.
  - Click IDs, email and transaction IDs never pass.
- The ecommerce allowlist holds.
- The tracker sends `session_scope`, and it reaches `tracking_sessions`.

**C. Boundaries (static)**
- `funnel-boundaries.test.mjs`:
  - No frontend code reads `session_events` or `funnel_daily` directly.
  - The MCP tool calls `get_funnel_report`.
  - `funnel_analytics` is gone from the MCP description.
- **Copy test:**
  - The Funnels tab uses "visits with consent" and "within the same visit".
  - "estimate" appears when coverage comes from the acceptance rate.

**D. UI**
- The Funnels tab shows the empty, loading and page-scope states.
- The form funnel and the ecommerce summary read from their RPCs.
- A test fails if the client-side ecommerce fetch remains.

**E. Load (manual, Supabase branch, not CI)**
- A seed script in `scripts/funnel-loadtest/` measures the §5 targets, including the backfill run alongside an
  ingest loop.
- The results are recorded in the runbook. All targets must be met before launch.

**F. Release gate:** no funnel tab or RPC is enabled for customers until A–D are green and E is documented.
