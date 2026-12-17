-- 2,000 record_session_event calls, each committed on its own like a real track-event request. lock_timeout 1 s:
-- a call blocked by the backfill fails and is counted instead of hiding in the average. A call that returns NULL
-- inserted nothing (no matching visit), so it measured no write: it counts as failed too (null_return), and
-- summary.sql fails ingest on any failed call. The time is execution time; the per-call COMMIT is not included.
-- statement_timeout applies to the whole DO statement (its COMMITs do not restart the timer), so it is only a
-- safety net here; the per-call limit is lock_timeout, and a slow call shows up in the p95.
SET statement_timeout = '10min';
SET lock_timeout = '1s';
SELECT set_config('loadtest.label', :'label', false);
UPDATE public.tracking_sessions SET started_at = now() - interval '1 minute', last_activity = now()
 WHERE site_id = (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid') AND session_id LIKE 'lt-live-%';

DO $$
DECLARE
  v_site uuid := (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid');
  v_label text := current_setting('loadtest.label');
  v_start timestamptz := clock_timestamp();
  t timestamptz;
  ok boolean;
  v_id bigint;
BEGIN
  FOR i IN 1..2000 LOOP
    t := clock_timestamp();
    ok := true;
    v_id := NULL;
    BEGIN
      v_id := public.record_session_event(v_site, 'lt-live-' || (i % 500), now(), 'add_to_cart',
        '/products/' || (i % 200), jsonb_build_object('item_id', 'live-' || i), 'tab');
    EXCEPTION WHEN others THEN
      ok := false;
    END;
    INSERT INTO loadtest.timings (label, ms, failed, null_return)
    VALUES (v_label, extract(epoch FROM clock_timestamp() - t) * 1000, NOT ok OR v_id IS NULL, ok AND v_id IS NULL);
    COMMIT;
  END LOOP;
  INSERT INTO loadtest.results VALUES (v_label, 'ingest_window', extract(epoch FROM clock_timestamp() - v_start) * 1000,
    v_start, clock_timestamp());
END $$;
