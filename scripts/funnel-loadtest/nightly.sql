-- Marks the load-test funnels pending and times the nightly job (partitions, recent days, backfill over the site's
-- retention: 365 days when the site has no gdpr_settings row; the seeded data covers the last 90).
-- Two runs, both over every active funnel on the database:
--   nightly_job       refresh_funnels_nightly(), the single-transaction function the brief and the tests call.
--   nightly_procedure CALL run_funnels_nightly(), the path production cron takes (commits after each funnel).
SET statement_timeout = 0;
SELECT set_config('loadtest.label', :'label', false);
UPDATE public.funnels SET backfill_pending = true
 WHERE site_id = (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid');

DO $$
DECLARE
  t timestamptz := clock_timestamp();
  r jsonb;
BEGIN
  r := public.refresh_funnels_nightly();
  INSERT INTO loadtest.results VALUES (current_setting('loadtest.label'), 'nightly_job',
    extract(epoch FROM clock_timestamp() - t) * 1000, t, clock_timestamp());
  RAISE NOTICE 'nightly: %', r;
END $$;

-- Production path. The procedure COMMITs, so it cannot run inside DO or a function: the CALL is a top-level
-- statement, with the start time kept in a session setting before it and the result row written after it.
UPDATE public.funnels SET backfill_pending = true
 WHERE site_id = (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid');
SELECT set_config('loadtest.proc_started_at', clock_timestamp()::text, false);
CALL public.run_funnels_nightly();
INSERT INTO loadtest.results
SELECT current_setting('loadtest.label'), 'nightly_procedure',
       extract(epoch FROM clock_timestamp() - s) * 1000, s, clock_timestamp()
  FROM (SELECT current_setting('loadtest.proc_started_at')::timestamptz AS s) x;
SELECT count(*) AS still_pending FROM public.funnels
 WHERE site_id = (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid') AND backfill_pending;
