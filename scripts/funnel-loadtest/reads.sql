-- Hourly job, the saved report (90 days, p95 of 20) and exploration (31 days, as the owner, 8 s like authenticated).
SET statement_timeout = 0;
-- refresh_funnels_hourly catches errors per funnel (WARNING only) and returns the number of funnel_daily rows it
-- wrote, so a fast run can be a run that did nothing. Untimed: clear the load-test funnels' rows for yesterday and
-- today first. Afterwards every load-test funnel must have rows again for that window, unless funnel_counts finds
-- nothing to count for it; otherwise its refresh failed. 0 rows in total is a failure too (yesterday is seeded).
DELETE FROM public.funnel_daily
 WHERE site_id = (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid')
   AND day >= (now() AT TIME ZONE 'UTC')::date - 1;
DO $$
DECLARE
  t timestamptz := clock_timestamp();
  n integer;
  v_today date := (now() AT TIME ZONE 'UTC')::date;
  v_missing text;
BEGIN
  n := public.refresh_funnels_hourly();
  INSERT INTO loadtest.results VALUES ('reads', 'hourly_job', extract(epoch FROM clock_timestamp() - t) * 1000, t, clock_timestamp());
  IF coalesce(n, 0) = 0 THEN
    RAISE EXCEPTION 'hourly_job failed: refreshed 0 funnel_daily rows';
  END IF;
  SELECT string_agg(f.funnel_name, ', ') INTO v_missing
    FROM public.funnels f
   WHERE f.site_id = (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid')
     AND NOT EXISTS (SELECT 1 FROM public.funnel_daily d WHERE d.funnel_id = f.id AND d.day >= v_today - 1)
     AND EXISTS (SELECT 1 FROM public.funnel_counts(f.site_id, f.steps, v_today - 1, v_today));
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'hourly_job failed for funnel(s): % (see the WARNINGs above)', v_missing;
  END IF;
END $$;

DO $$
DECLARE
  v_site uuid := (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid');
  v_funnel uuid := (SELECT id FROM public.funnels WHERE site_id = v_site AND funnel_name = 'Shop');
  t timestamptz;
BEGIN
  FOR i IN 1..20 LOOP
    t := clock_timestamp();
    PERFORM public.funnel_report_core(v_site, v_funnel, current_date - 90, current_date - 1);
    INSERT INTO loadtest.timings (label, ms) VALUES ('report', extract(epoch FROM clock_timestamp() - t) * 1000);
  END LOOP;
END $$;

SELECT set_config('request.jwt.claim.sub', :'owner', false),
       set_config('request.jwt.claims', json_build_object('sub', :'owner'::text, 'role', 'authenticated')::text, false);
SET ROLE authenticated;
-- Supabase's statement timeout for authenticated. A timeout counts as a failure even though the spec target is 15 s.
SET statement_timeout = '8s';
DO $$
DECLARE
  v_site uuid := (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid');
  t timestamptz := clock_timestamp();
  ok boolean := true;
BEGIN
  BEGIN
    PERFORM public.explore_funnel(v_site,
      '[{"name":"Product","match":{"page_path":"/products/","path_match":"prefix"}},{"name":"Cart","match":{"event_name":"add_to_cart"}},{"name":"Purchase","match":{"event_name":"purchase"}}]'::jsonb,
      current_date - 31, current_date - 1);
  EXCEPTION WHEN query_canceled THEN
    ok := false;
  END;
  INSERT INTO loadtest.timings (label, ms, failed) VALUES ('explore', extract(epoch FROM clock_timestamp() - t) * 1000, NOT ok);
END $$;
RESET ROLE;
