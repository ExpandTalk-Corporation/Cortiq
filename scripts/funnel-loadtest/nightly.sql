-- Marks the load-test funnels pending and times the nightly job (partitions, recent days, backfill over the site
-- retention, 365 days by default; the load-test site has no gdpr_settings row and its seeded data covers the last 90).
-- Two runs, both over every active funnel on the database:
--   nightly_job       refresh_funnels_nightly(), the single-transaction function the brief and the tests call.
--   nightly_procedure CALL run_funnels_nightly(), the path production cron takes (commits after each funnel).
-- Both jobs catch errors per funnel and carry on, so a fast run can be a run that did nothing. Each run is checked
-- afterwards and RAISEs (psql runs with ON_ERROR_STOP=1, so run.mjs stops and reports FAIL) when a funnel failed or
-- a load-test funnel was not backfilled.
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
  -- 5 load-test funnels were marked pending above; on a fresh branch they are the only active funnels.
  IF coalesce((r->>'failed')::int, 0) > 0 OR coalesce((r->>'backfilled')::int, 0) < 5 THEN
    RAISE EXCEPTION 'nightly_job failed: % (expected 0 failed and at least 5 backfilled)', r;
  END IF;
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
-- The procedure only logs a WARNING for a failed funnel, and a failed backfill leaves backfill_pending = true.
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM public.funnels
   WHERE site_id = (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid') AND backfill_pending;
  IF n > 0 THEN
    RAISE EXCEPTION 'nightly_procedure failed: % load-test funnel(s) still backfill_pending (see the WARNINGs above)', n;
  END IF;
END $$;
