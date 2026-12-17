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

- **`idx_ecommerce_events_site_created`** (`20261231200032_ecommerce_summary.sql`) is created **without**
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
select j.jobname, d.status, d.start_time, d.end_time - d.start_time as duration, d.return_message
  from cron.job_run_details d join cron.job j using (jobid)
 where j.jobname like 'funnels-%' order by d.start_time desc limit 10;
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

- The funnel migrations (`20261231200028..32`) pushed, on the same compute size as production (the numbers mean
  nothing on a smaller one). A fresh branch, not one seeded from production data: the nightly and hourly jobs loop over
  every active funnel on the database, so production funnels on the branch would be timed too.
- About 10 GB of free disk: ~3M `tracking_sessions` and ~30M `session_events` rows plus four indexes.
- A connection as `postgres` (the owner: `run_funnels_nightly()` is owner-only) over a **direct or session-mode**
  connection, port 5432. Not the transaction pooler (6543): the scripts use session settings, `SET ROLE` and
  `COMMIT` inside `DO`.
- `psql` on PATH. The password in `LOADTEST_DB_URL` must be URL-encoded: `run.mjs` refuses a URL it cannot parse, a
  URL with the production ref anywhere in it (any case, encoded or not, including the pooler user `postgres.<ref>`)
  and the production host.

Steps:

1. Create a Supabase branch and push the migrations to it (`supabase db push --db-url "$LOADTEST_DB_URL"`).
2. Unschedule **every** pg_cron job on the branch, so nothing runs next to the timed jobs. The branch is thrown away
   afterwards, so nothing needs rescheduling:
   ```sql
   select jobname, schedule from cron.job order by 1;   -- note what was there
   select cron.unschedule(jobid) from cron.job;
   select count(*) from cron.job;                        -- 0
   ```
   Most important: `funnels-hourly` (minute 7) and `funnels-nightly` (02:20 UTC) run the same jobs that are being
   timed, and `daily-data-retention` (`run_data_retention()`) deletes from `session_events`. The others would only be
   noise on the branch: `site-uptime` (every 5 min), `pipeline-freshness` (hourly), `aggregate-retention` and the
   other `*-retention` jobs, `gdpr-data-cleanup`, `cleanup-recordings`, `gsc-daily-sync` and `tracking-check-schedules`.
3. Create a user on the branch (Auth → Users) and copy its id.
4. Smoke run first with little data (minutes, checks the scripts): `LOADTEST_SESSIONS_PER_DAY=100`, then `cleanup.sql`.
5. Full run: `LOADTEST_DB_URL=… LOADTEST_OWNER_ID=… node scripts/funnel-loadtest/run.mjs`. Seeding ~30M rows takes a
   while; seed time is not a target. Run seed and test on the same UTC day, or run `cleanup.sql` before a rerun (the
   seed skips days it already has by their offset from today).
6. Paste the summary table below, with the date, the branch compute size and the Postgres version.
7. Delete the branch. That is the real cleanup. `psql "$LOADTEST_DB_URL" -f scripts/funnel-loadtest/cleanup.sql`
   removes the load-test site, its rows and the `loadtest` schema, but leaves behind the empty monthly
   `session_events` partitions it created, and one `security_audit_log` row for the deleted site.

`run.mjs` stops at the first error and prints `FAIL: …`; a run without errors ends with `PASS: every target met.`
The jobs catch errors per funnel and carry on, so each script checks the outcome itself and fails the run:

- `nightly.sql`: the function run must report 0 failed and at least 5 backfilled funnels; after the `CALL`, no
  load-test funnel may still be `backfill_pending` (a failed funnel only shows up as a WARNING in the output).
- `reads.sql`: the hourly job must write rows, and every load-test funnel must have rows for yesterday and today
  unless there is nothing to count for it.
- `ingest.sql`: a `record_session_event` call that returns NULL inserted nothing, so it counts as failed
  (`null_returns`).
- `summary.sql`: prints the table, then fails when any row is not PASS.

What is measured:

| Metric | Target | How |
|---|---|---|
| `ingest_p95` | ≤ 5 ms, 0 failed, 0 NULL returns | 2,000 single `record_session_event` calls, each committed on its own |
| `hourly_job` | < 60 s | `refresh_funnels_hourly()` with the 5 load-test funnels |
| `nightly_job` | < 10 min | `refresh_funnels_nightly()` (one transaction) backfilling 5 pending funnels over the site retention (365 days by default) |
| `nightly_procedure` | < 10 min | `CALL run_funnels_nightly()` (the production cron path, commits per funnel), 5 pending funnels, same backfill |
| `report_p95` | < 500 ms | `funnel_report_core` over 90 days, p95 of 20 calls |
| `explore` | < 15 s and < 8 s, no timeout | `explore_funnel` over 31 days as the owner with `statement_timeout = 8s` |
| `ingest_p95_during_backfill` | ≤ 5 ms, 0 failed, 0 NULL returns, overlapping | the ingest loop with `lock_timeout = 1s` while the nightly backfill runs again |

`ingest_p95` is the time spent in the database (execution only; the per-call COMMIT is not in the number).
track-event runs the write in the background, so the visitor's response does not wait for it. A metric that was not
measured shows as `MISSING` and counts as a failure.

The backfill runs over the site retention (365 days by default; the load-test site has no `gdpr_settings` row), in 12
chunks of 31 days, but the seeded data covers only the last 90 days, so 9 chunks are cheap. A site with a full 12
months of data backfills about 4× the 90-day volume: scale the nightly numbers by that before calling the < 10 min
target safe for large sites.

`explore` is a single call, so its "p95" is one sample, warm or cold. Its first step (`/products/` prefix) has no
`event_name`, so it cannot use the event index and scans every event of the site in the 31-day window (~10M rows at
full volume). The same holds for the "Blog to product" and "Ten steps" funnels. An 8 s timeout there is a real product
signal (customers would see the same timeout), not noise in the harness.

### Results

| Date | Compute | Metric | ms | Target | Result |
|---|---|---|---|---|---|
| 2026-12-17 | — | (all) | — | — | SKIPPED — Daniel's decision, released without the load test |

**2026-12-17: the load test was skipped and #291 released on Daniel's decision.** The targets were not
measured in production-sized data; watch `explore_funnel` timeouts and the nightly/hourly job durations in
`cron.job_run_details` instead, and run the load test before a large site turns funnels on.

Release gate (spec §6F): no deploy until every row is PASS. If a target fails, record it here with the fix and run the test again. Never relax the target.

## Release

Each step needs Daniel's go. Spec §6F: nothing is enabled for customers until the gate is met.

Gate:
- [ ] `npm run test:foundation` green on the branch.
- [ ] Load-test table above is all PASS. **Skipped 2026-12-17 on Daniel's decision** (see Results).
- [ ] `docs/legal/2026-12-funnel-engine-review.md` is on file and its changes are applied.

Order:
1. Merge the PR to main.
2. `supabase db push --remote --yes` (migrations `20261231200028`–`20261231200033`).
3. `supabase functions deploy track-event ecommerce-tracking mcp-server`.
4. `supabase functions delete funnel-analyzer`.
5. `npm run build`, then FTP `dist/`. The tracker is 5.5.28 and the Funnels tab ships in the same dist.
6. GitHub release v5.5.28 (WordPress plugin zip).
7. Changelog note (and a short email to existing customers) that DPA 1.9 adds funnel steps; not a material change, but the jurist review recommends the notice.
8. Run the "Checks after deploy" queries above after one hour (hourly job) and the next morning (nightly job).

Rollback: the tab reads only the RPCs. To stop ingest without a deploy, unschedule nothing; instead redeploy
`track-event` and `ecommerce-tracking` from the previous commit. The tables stay, and retention cleans them.
