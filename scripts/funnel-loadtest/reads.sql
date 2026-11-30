-- Hourly job, the saved report (90 days, p95 of 20) and exploration (31 days, as the owner, 8 s like authenticated).
SET statement_timeout = 0;
DO $$
DECLARE t timestamptz := clock_timestamp();
BEGIN
  PERFORM public.refresh_funnels_hourly();
  INSERT INTO loadtest.results VALUES ('reads', 'hourly_job', extract(epoch FROM clock_timestamp() - t) * 1000, t, clock_timestamp());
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
