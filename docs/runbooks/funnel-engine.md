# Runbook: funnel engine (spec 1)

Spec: `docs/superpowers/specs/2026-11-29-funnel-engine-design.md`. Plan: `docs/superpowers/plans/2026-11-29-funnel-engine.md`.

## What runs

| Part | Where | When |
|---|---|---|
| `record_session_event` | `track-event`, `ecommerce-tracking` (background, service role) | every consented event the parent write accepted |
| `refresh_funnels_hourly()` | pg_cron `funnels-hourly`, `7 * * * *` | yesterday + today for every active funnel |
| `run_funnels_nightly()` | pg_cron `funnels-nightly`, `20 2 * * *`, `CALL public.run_funnels_nightly()` | partitions 3 months ahead, last 3 days, backfill of pending funnels; commits after each funnel |
| `refresh_funnels_nightly()` | manual / tests only | the same work as one transaction (holds its locks for the whole run) |
| `run_data_retention()` | existing cron | `session_events` + `funnel_daily` per site; whole partitions after the longest retention |
| Reads | `get_funnel_report`, `explore_funnel` (owner check), `funnel_report_core` (MCP, service role) | dashboard, MCP |

Both nightly entry points loop over **every** active funnel on the database, and a pending funnel is backfilled
over its site's retention (`gdpr_settings.data_retention_days`, 365 days when the site has no row) in 31-day chunks.

`explore_funnel` runs under the caller's statement timeout. Supabase gives `authenticated` **8 s**, which is stricter
than the spec's 15 s target: an exploration that takes 8–15 s meets the spec but fails in the product. The load test
applies 8 s and counts a timeout as a failure.

## Before `db push`

- **`idx_ecommerce_events_site_created`** (`20261218000005_ecommerce_summary.sql`) is created **without**
  `CONCURRENTLY` (migrations run in a transaction), so `ecommerce_events` is locked against writes while it builds and
  `ecommerce-tracking` inserts wait. Check the table size first:
  ```sql
  select pg_size_pretty(pg_total_relation_size('public.ecommerce_events')), count(*) from public.ecommerce_events;
  ```
  If it is large (say more than a few hundred MB or a few million rows), build the index by hand first, outside a
  transaction, so the migration's `IF NOT EXISTS` becomes a no-op:
  ```sql
  create index concurrently if not exists idx_ecommerce_events_site_created on public.ecommerce_events (site_id, created_at);
  ```
  If a concurrent build fails it leaves an INVALID index with that name; drop it and build again, or the migration skips it.
- Release gate (spec §6F): the load-test results below must all be PASS.

## Sending properties from a site (`metadata.props`)

Clicks, conversions and page views can carry flat properties that funnel steps can filter on. Completed and
abandoned forms are written as `form_submit` / `form_abandon` with `form_id` only. Other event types are not written
to `session_events`.

```js
CortIQ.trackClick('pricing-cta', { props: { plan: 'pro' } });
CortIQ.trackConversion('/signup', { conversion_type: 'signup', props: { plan: 'pro', step: 2 } });
```

- Keys: lower-case letters, digits and `_`, 1–40 characters. Other keys are dropped.
- Values: strings (trimmed, cut to 100 characters), finite numbers or booleans. Other scalar values are dropped.
- A nested object or array, or a total over 1 kB, rejects the whole `props`. The event is still written, with `{}`.
- Values that look like an email, ID or token become `:id` (`looksIdentifying`, `_shared/aggregate.js`). `item_id` and
  `form_id` are masked only when they look like an email; `price`, `quantity` and `value` numbers are kept as they are.
- Never stored, whatever the key: click IDs, email, phone, transaction/order/user/visitor IDs, IP.
- A conversion's `conversion_type` is kept as a property. Ecommerce events keep only `item_id`, `item_name`,
  `item_category`, `price`, `quantity`, `currency`, `value`.

## Checks after deploy

```sql
-- Events are arriving (only consented sites with traffic):
select site_id, count(*), max(occurred_at) from session_events where occurred_at > now() - interval '1 hour' group by 1;
-- Jobs ran and nothing failed (look for WARNING refresh_funnels_* / run_funnels_nightly in the Postgres logs):
select jobname, status, start_time, end_time from cron.job_run_details
 where jobname like 'funnels-%' order by start_time desc limit 10;
-- Partitions exist three months ahead:
select inhrelid::regclass from pg_inherits where inhparent = 'public.session_events'::regclass order by 1;
-- Funnels still waiting for their backfill:
select id, site_id, steps_version from funnels where backfill_pending and coalesce(is_active, true);
```

## Problems

- **"Missing partition" error in ingest:** the nightly job did not run. Run `select public.ensure_session_event_partitions(current_date, 4);`, then check `cron.job_run_details`.
- **A funnel stays "Calculating history":** `backfill_pending` stays true until a nightly run finishes it with an unchanged `steps_version`. If the customer keeps editing, the backfill restarts. To run it now, as the owner (`postgres`): `call public.run_funnels_nightly();` (top level, not inside a transaction block; it commits per funnel). `select public.refresh_funnels_nightly();` does the same in one transaction.
- **Report numbers look low:** check the coverage line (consent) and the page-scope line (memory-only installs are left out by design).

## Load test (spec §6E)

Branch only. Never production; `run.mjs` refuses any URL containing the production ref from `supabase/config.toml`.

What the branch needs:

- The funnel migrations (`20261218000001..05`) pushed, on the same compute size as production (the numbers mean
  nothing on a smaller one). A fresh branch, not one seeded from production data: the nightly and hourly jobs loop over
  every active funnel on the database, so production funnels on the branch would be timed too.
- About 10 GB of free disk: ~3M `tracking_sessions` and ~30M `session_events` rows plus four indexes.
- A connection as `postgres` (the owner: `run_funnels_nightly()` is owner-only) over a **direct or session-mode**
  connection, port 5432. Not the transaction pooler (6543): the scripts use session settings, `SET ROLE` and
  `COMMIT` inside `DO`.
- pg_cron on the branch runs `funnels-hourly` at minute 7 and `funnels-nightly` at 02:20 UTC. Unschedule both on the
  branch before the run so they do not overlap the timed jobs: `select cron.unschedule('funnels-hourly'); select cron.unschedule('funnels-nightly');`
- `psql` on PATH.

Steps:

1. Create a Supabase branch and push the migrations to it.
2. Create a user on the branch (Auth → Users) and copy its id.
3. Smoke run first with little data (minutes, checks the scripts): `LOADTEST_SESSIONS_PER_DAY=100`, then `cleanup.sql`.
4. Full run: `LOADTEST_DB_URL=… LOADTEST_OWNER_ID=… node scripts/funnel-loadtest/run.mjs`. Seeding ~30M rows takes a
   while; seed time is not a target. Run seed and test on the same UTC day, or run `cleanup.sql` before a rerun (the
   seed skips days it already has by their offset from today).
5. Paste the summary table below, with the date, the branch compute size and the Postgres version.
6. `psql "$LOADTEST_DB_URL" -f scripts/funnel-loadtest/cleanup.sql`, or delete the branch.

What is measured:

| Metric | Target | How |
|---|---|---|
| `ingest_p95` | ≤ 5 ms, 0 failed | 2,000 single `record_session_event` calls, each committed on its own |
| `hourly_job` | < 60 s | `refresh_funnels_hourly()` with the 5 load-test funnels |
| `nightly_job` | < 10 min | `refresh_funnels_nightly()` (one transaction) backfilling 5 pending funnels |
| `nightly_procedure` | < 10 min | `CALL run_funnels_nightly()` (the production cron path, commits per funnel), 5 pending funnels |
| `report_p95` | < 500 ms | `funnel_report_core` over 90 days, p95 of 20 calls |
| `explore` | < 15 s and < 8 s, no timeout | `explore_funnel` over 31 days as the owner with `statement_timeout = 8s` |
| `ingest_p95_during_backfill` | ≤ 5 ms, 0 failed, overlapping | the ingest loop with `lock_timeout = 1s` while the nightly backfill runs again |

`ingest_p95` is the time spent in the database. track-event runs the write in the background, so the visitor's
response does not wait for it. A metric that was not measured shows as `MISSING` and counts as a failure.

### Results

| Date | Compute | Metric | ms | Target | Result |
|---|---|---|---|---|---|
| (not run yet) | | | | | |

Release gate (spec §6F): no deploy until every row is PASS. If a target fails, record it here with the fix and run the test again. Never relax the target.
