-- Measurement Intelligence series (spec 2026-12-16-measurement-intelligence-design.md §7.1, §7.2).
-- PR 1b: coverage per collector (spec §7.2). Redefines 20261231200020's function.
-- One row per site day for one series. coverage:
--   measured     — the series had data that day, or the series' own collector sent another signal that day and no
--                  snippet_missing alert covered the whole day (the server adapter ignores snippet_missing): value is
--                  real, zero included. Collectors (series.ts SERIES[k].collector):
--                    tracker          page_views, tracking_sessions
--                    aggregate_beacon aggregate_sources_daily (visits > 0), aggregate_filtered_daily (hits > 0)
--                    banner           cookie_consents (= the series itself: a zero day is always unknown)
--                    server_adapter   ai_bot_traffic source server_log (= the series itself: zero days are unknown);
--   not_measured — outside the site's mode, before the series' first data (or aggregate_enabled_at), before the
--                  retention cutoff, site inactive, a future day, or a down alert covering the whole local day;
--   unknown      — neither can be shown (today counts as unknown until it has data; it is not closed).
-- value/denominator are null unless measured. Rates: value = numerator, denominator = denominator.
-- Uptime alert intervals stand in for per-day uptime checks (site_uptime keeps only the latest check): see
-- docs/superpowers/plans/2026-12-16-measurement-intelligence-index.md. The keys are SERIES_KEYS in
-- supabase/functions/_shared/measurement-intel/series.ts (measurement-series.test.mjs keeps them equal).

CREATE OR REPLACE FUNCTION public.get_measurement_series(
  p_site_id uuid, p_series text, p_from date, p_to date, p_subject jsonb DEFAULT NULL)
RETURNS TABLE(day date, value numeric, denominator numeric, coverage text)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = '' SET "TimeZone" = 'UTC'
AS $$
#variable_conflict use_column
DECLARE
  v_site_tz text := public.use_site_timezone(p_site_id);
  v_site    record;
  v_today   date;
  v_cutoff  date;
  v_since   date;
  v_mode_ok boolean := true;
  v_rate    boolean := p_series IN ('analytics_accept_rate', 'form_completion_rate');
  v_collector text := CASE
    WHEN p_series IN ('aggregate_visits') THEN 'aggregate_beacon'
    WHEN p_series IN ('consent_choices', 'analytics_accept_rate') THEN 'banner'
    WHEN p_series = 'server_hits' THEN 'server_adapter'
    ELSE 'tracker' END;
  v_counts  jsonb := '{}'::jsonb;   -- 'YYYY-MM-DD' -> [numerator] or [numerator, denominator]
  v_signal  jsonb := '{}'::jsonb;   -- 'YYYY-MM-DD' -> true when the series' collector sent a signal that day
  v_start   timestamptz;
  v_end     timestamptz;
  v_form    text := nullif(p_subject ->> 'form_id', '');
  v_goal    text := nullif(p_subject ->> 'goal_id', '');
  v_goals   jsonb;
BEGIN
  IF p_series IS NULL OR p_series NOT IN ('sessions', 'page_views', 'aggregate_visits', 'consent_choices', 'analytics_accept_rate', 'form_starts', 'form_completions', 'form_completion_rate', 'goal_conversions', 'server_hits') THEN
    RAISE EXCEPTION 'unknown series %', p_series USING ERRCODE = '22023';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 400 THEN
    RAISE EXCEPTION 'invalid range % to %', p_from, p_to USING ERRCODE = '22023';
  END IF;

  SELECT s.is_active, s.tracking_mode, s.aggregate_measurement, s.aggregate_enabled_at, s.conversion_goals
    INTO v_site FROM public.sites s WHERE s.id = p_site_id;
  IF NOT FOUND THEN
    RETURN;   -- not the caller's site (RLS) or no such site: no rows, nothing revealed
  END IF;

  v_today  := now()::date;          -- local: use_site_timezone set the zone
  v_cutoff := v_today - coalesce((SELECT g.data_retention_days FROM public.gdpr_settings g WHERE g.site_id = p_site_id LIMIT 1), 365);
  v_start  := p_from::timestamptz;
  v_end    := (p_to + 1)::timestamptz;

  IF p_series IN ('form_starts', 'form_completions', 'form_completion_rate', 'goal_conversions') THEN
    v_mode_ok := v_site.tracking_mode = 'full';
  ELSIF p_series = 'aggregate_visits' THEN
    v_mode_ok := coalesce(v_site.aggregate_measurement, false);
  END IF;

  CASE p_series
  WHEN 'sessions' THEN
    SELECT min(t.started_at)::date INTO v_since FROM public.tracking_sessions t WHERE t.site_id = p_site_id;
    SELECT coalesce(jsonb_object_agg(x.d::text, jsonb_build_array(x.n)), '{}'::jsonb) INTO v_counts
      FROM (SELECT t.started_at::date AS d, count(*) AS n FROM public.tracking_sessions t
             WHERE t.site_id = p_site_id AND t.started_at >= v_start AND t.started_at < v_end GROUP BY 1) x;
  WHEN 'page_views' THEN
    SELECT min(p.viewed_at)::date INTO v_since FROM public.page_views p WHERE p.site_id = p_site_id;
    SELECT coalesce(jsonb_object_agg(x.d::text, jsonb_build_array(x.n)), '{}'::jsonb) INTO v_counts
      FROM (SELECT p.viewed_at::date AS d, count(*) AS n FROM public.page_views p
             WHERE p.site_id = p_site_id AND p.viewed_at >= v_start AND p.viewed_at < v_end GROUP BY 1) x;
  WHEN 'aggregate_visits' THEN
    -- greatest() ignores nulls: the enable date when there is no data yet, the first day when enabled_at is unknown.
    SELECT greatest(min(a.day), v_site.aggregate_enabled_at::date) INTO v_since
      FROM public.aggregate_sources_daily a WHERE a.site_id = p_site_id;
    SELECT coalesce(jsonb_object_agg(x.d::text, jsonb_build_array(x.n)), '{}'::jsonb) INTO v_counts
      FROM (SELECT a.day AS d, sum(a.visits) AS n FROM public.aggregate_sources_daily a
             WHERE a.site_id = p_site_id AND a.day BETWEEN p_from AND p_to GROUP BY 1) x;
  WHEN 'consent_choices', 'analytics_accept_rate' THEN
    SELECT min(c.created_at)::date INTO v_since FROM public.cookie_consents c WHERE c.site_id = p_site_id;
    SELECT coalesce(jsonb_object_agg(x.d::text,
             CASE WHEN v_rate THEN jsonb_build_array(x.acc, x.n) ELSE jsonb_build_array(x.n) END), '{}'::jsonb) INTO v_counts
      FROM (SELECT c.created_at::date AS d, count(*) AS n,
                   count(*) FILTER (WHERE c.consent_types ->> 'analytics' = 'true') AS acc
              FROM public.cookie_consents c
             WHERE c.site_id = p_site_id AND c.created_at >= v_start AND c.created_at < v_end GROUP BY 1) x;
  WHEN 'form_starts', 'form_completion_rate' THEN
    SELECT min(f.started_at)::date INTO v_since FROM public.form_sessions f
     WHERE f.site_id = p_site_id AND (v_form IS NULL OR f.form_id = v_form);
    -- The rate counts completions of the sessions started that day, so numerator ≤ denominator.
    SELECT coalesce(jsonb_object_agg(x.d::text,
             CASE WHEN v_rate THEN jsonb_build_array(x.done, x.n) ELSE jsonb_build_array(x.n) END), '{}'::jsonb) INTO v_counts
      FROM (SELECT f.started_at::date AS d, count(*) AS n, count(*) FILTER (WHERE f.completed_at IS NOT NULL) AS done
              FROM public.form_sessions f
             WHERE f.site_id = p_site_id AND (v_form IS NULL OR f.form_id = v_form)
               AND f.started_at >= v_start AND f.started_at < v_end GROUP BY 1) x;
  WHEN 'form_completions' THEN
    SELECT min(f.started_at)::date INTO v_since FROM public.form_sessions f
     WHERE f.site_id = p_site_id AND (v_form IS NULL OR f.form_id = v_form);
    SELECT coalesce(jsonb_object_agg(x.d::text, jsonb_build_array(x.n)), '{}'::jsonb) INTO v_counts
      FROM (SELECT f.completed_at::date AS d, count(*) AS n FROM public.form_sessions f
             WHERE f.site_id = p_site_id AND (v_form IS NULL OR f.form_id = v_form)
               AND f.completed_at >= v_start AND f.completed_at < v_end GROUP BY 1) x;
  WHEN 'goal_conversions' THEN
    v_goals := CASE WHEN jsonb_typeof(v_site.conversion_goals) = 'array' THEN v_site.conversion_goals ELSE '[]'::jsonb END;
    IF v_goal IS NOT NULL THEN
      v_goals := coalesce((SELECT jsonb_agg(g.goal) FROM jsonb_array_elements(v_goals) AS g(goal)
                            WHERE g.goal ->> 'id' = v_goal), '[]'::jsonb);
      IF v_goals = '[]'::jsonb THEN
        RAISE EXCEPTION 'unknown goal %', v_goal USING ERRCODE = '22023';
      END IF;
    END IF;
    IF v_goals = '[]'::jsonb THEN
      v_mode_ok := false;   -- no goals set up: nothing is measured
    END IF;
    -- Same goal match as get_measurement_health(): event name = goal name, or the first selector part in the selector.
    SELECT min(e.created_at)::date INTO v_since FROM public.conversion_events e
     WHERE e.site_id = p_site_id
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_goals) AS g(goal)
                    WHERE e.event_name = g.goal ->> 'name'
                       OR (nullif(btrim(split_part(coalesce(g.goal ->> 'selector', ''), ',', 1)), '') IS NOT NULL
                           AND strpos(coalesce(e.element_selector, ''), btrim(split_part(g.goal ->> 'selector', ',', 1))) > 0));
    SELECT coalesce(jsonb_object_agg(x.d::text, jsonb_build_array(x.n)), '{}'::jsonb) INTO v_counts
      FROM (SELECT e.created_at::date AS d, count(*) AS n FROM public.conversion_events e
             WHERE e.site_id = p_site_id AND e.created_at >= v_start AND e.created_at < v_end
               AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_goals) AS g(goal)
                            WHERE e.event_name = g.goal ->> 'name'
                               OR (nullif(btrim(split_part(coalesce(g.goal ->> 'selector', ''), ',', 1)), '') IS NOT NULL
                                   AND strpos(coalesce(e.element_selector, ''), btrim(split_part(g.goal ->> 'selector', ',', 1))) > 0))
             GROUP BY 1) x;
  WHEN 'server_hits' THEN
    SELECT min(b.detected_at)::date INTO v_since FROM public.ai_bot_traffic b
     WHERE b.site_id = p_site_id AND b.source = 'server_log';
    SELECT coalesce(jsonb_object_agg(x.d::text, jsonb_build_array(x.n)), '{}'::jsonb) INTO v_counts
      FROM (SELECT b.detected_at::date AS d, count(*) AS n FROM public.ai_bot_traffic b
             WHERE b.site_id = p_site_id AND b.source = 'server_log'
               AND b.detected_at >= v_start AND b.detected_at < v_end GROUP BY 1) x;
  END CASE;

  SELECT coalesce(jsonb_object_agg(x.d::text, true), '{}'::jsonb) INTO v_signal FROM (
    SELECT p.viewed_at::date AS d FROM public.page_views p
     WHERE v_collector = 'tracker' AND p.site_id = p_site_id AND p.viewed_at >= v_start AND p.viewed_at < v_end GROUP BY 1
    UNION
    SELECT t.started_at::date FROM public.tracking_sessions t
     WHERE v_collector = 'tracker' AND t.site_id = p_site_id AND t.started_at >= v_start AND t.started_at < v_end GROUP BY 1
    UNION
    SELECT a.day FROM public.aggregate_sources_daily a
     WHERE v_collector = 'aggregate_beacon' AND a.site_id = p_site_id AND a.day BETWEEN p_from AND p_to AND a.visits > 0 GROUP BY 1
    UNION
    SELECT f.day FROM public.aggregate_filtered_daily f
     WHERE v_collector = 'aggregate_beacon' AND f.site_id = p_site_id AND f.day BETWEEN p_from AND p_to AND f.hits > 0 GROUP BY 1
    UNION
    SELECT c.created_at::date FROM public.cookie_consents c
     WHERE v_collector = 'banner' AND c.site_id = p_site_id AND c.created_at >= v_start AND c.created_at < v_end GROUP BY 1
    UNION
    SELECT b.detected_at::date FROM public.ai_bot_traffic b
     WHERE v_collector = 'server_adapter' AND b.site_id = p_site_id AND b.source = 'server_log'
       AND b.detected_at >= v_start AND b.detected_at < v_end GROUP BY 1
  ) x;

  RETURN QUERY
  WITH days AS (
    SELECT g.d::date AS d, v_counts -> (g.d::date)::text AS c
      FROM generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') AS g(d)
  ), graded AS (
    SELECT days.d, days.c,
      CASE
        WHEN coalesce((days.c ->> 0)::numeric, 0) > 0 OR coalesce((days.c ->> 1)::numeric, 0) > 0 THEN 'measured'
        WHEN NOT v_mode_ok OR v_since IS NULL OR days.d < v_since OR days.d < v_cutoff
          OR NOT coalesce(v_site.is_active, true) OR days.d > v_today
          OR EXISTS (SELECT 1 FROM public.uptime_alerts u
                      WHERE u.site_id = p_site_id AND u.kind = 'down' AND u.opened_at <= days.d::timestamptz
                        AND coalesce(u.resolved_at, 'infinity'::timestamptz) >= (days.d + 1)::timestamptz)
          THEN 'not_measured'
        WHEN days.d = v_today THEN 'unknown'
        WHEN v_signal ? days.d::text
          AND (v_collector = 'server_adapter'
               OR NOT EXISTS (SELECT 1 FROM public.uptime_alerts u
                               WHERE u.site_id = p_site_id AND u.kind = 'snippet_missing' AND u.opened_at <= days.d::timestamptz
                                 AND coalesce(u.resolved_at, 'infinity'::timestamptz) >= (days.d + 1)::timestamptz))
          THEN 'measured'
        ELSE 'unknown'
      END AS cov
    FROM days
  )
  SELECT graded.d,
         CASE WHEN graded.cov = 'measured' THEN coalesce((graded.c ->> 0)::numeric, 0) END,
         CASE WHEN graded.cov = 'measured' AND v_rate THEN coalesce((graded.c ->> 1)::numeric, 0) END,
         graded.cov
    FROM graded
   ORDER BY graded.d;
END;
$$;

REVOKE ALL ON FUNCTION public.get_measurement_series(uuid, text, date, date, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_measurement_series(uuid, text, date, date, jsonb) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
