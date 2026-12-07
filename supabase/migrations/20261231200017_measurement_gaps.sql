-- Measurement gaps (2026-12-07): say when a figure is not measured instead of showing a zero.
-- 1. get_measurement_health gets an aggregate_engagement check (aggregate sites only): no engagement time
--    across >= 50 visits in 7 days is a suspected measurement fault, confirmed only when the home page shows
--    a tracker older than 5.5.9. Fewer visits = unknown. Evidence carries measured_since (method change date).
-- 2. get_aggregate_summary returns source_days and engagement_days.
-- Both are otherwise unchanged copies of 20261231200014 (site local days) and 20261107000001.

CREATE OR REPLACE FUNCTION public.get_measurement_health(p_site_id uuid, p_now timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  c_goal_fire_rate      CONSTANT numeric := 0.30;  -- same as useConversionGoalHealth
  c_consent_drop_pp     CONSTANT numeric := 15;
  c_consent_min_choices CONSTANT integer := 30;
  v_site_tz text := public.site_tz(p_site_id);
  v_7d  timestamptz := p_now - interval '7 days';
  v_28d timestamptz := p_now - interval '28 days';
  v_30d timestamptz := p_now - interval '30 days';
  v_35d timestamptz := p_now - interval '35 days';
  v_day_7d  date := ((p_now - interval '7 days') AT TIME ZONE v_site_tz)::date;
  v_day_28d date := ((p_now - interval '28 days') AT TIME ZONE v_site_tz)::date;
  v_today   date := (p_now AT TIME ZONE v_site_tz)::date;
  v_goals jsonb;
  v_checks jsonb := '[]'::jsonb;
  v_tmp jsonb;
  v_checked_at timestamptz;
  v_version text;
  v_seen timestamptz;
  v_sessions bigint;
  v_primary bigint;
  v_cr bigint; v_cr_yes bigint; v_cp bigint; v_cp_yes bigint;
  v_rate_r numeric; v_rate_p numeric;
  v_signals jsonb;
  c_engagement_min_visits CONSTANT integer := 50;
  v_aggregate boolean;
  v_av7 bigint; v_ms7 bigint; v_ms_since date; v_ms_last date; v_old_tracker boolean;
BEGIN
  SELECT CASE WHEN jsonb_typeof(s.conversion_goals) = 'array' THEN s.conversion_goals ELSE '[]'::jsonb END,
         coalesce(s.aggregate_measurement, false)
    INTO v_goals, v_aggregate FROM public.sites s WHERE s.id = p_site_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;

  -- uptime
  SELECT u.checked_at, u.snippet_version, u.snippet_seen_at INTO v_checked_at, v_version, v_seen
    FROM public.site_uptime u WHERE u.site_id = p_site_id;
  SELECT coalesce(jsonb_agg(jsonb_build_object('kind', a.kind, 'detail', a.detail, 'opened_at', a.opened_at) ORDER BY a.opened_at), '[]'::jsonb)
    INTO v_tmp FROM public.uptime_alerts a WHERE a.site_id = p_site_id AND a.resolved_at IS NULL;
  v_checks := v_checks || jsonb_build_object('key', 'uptime', 'status',
      CASE WHEN v_tmp @> '[{"kind":"down"}]' THEN 'broken'
           WHEN v_tmp @> '[{"kind":"snippet_missing"}]' THEN 'warning'
           WHEN v_checked_at IS NULL THEN 'unknown' ELSE 'ok' END,
      'evidence', jsonb_build_object('open', v_tmp, 'checked_at', v_checked_at, 'snippet_version', v_version, 'snippet_seen_at', v_seen));

  -- pipelines
  SELECT coalesce(jsonb_agg(jsonb_build_object('pipeline', a.pipeline, 'last_seen_at', a.last_seen_at, 'opened_at', a.opened_at) ORDER BY a.opened_at), '[]'::jsonb)
    INTO v_tmp FROM public.pipeline_alerts a WHERE a.site_id = p_site_id AND a.resolved_at IS NULL;
  v_checks := v_checks || jsonb_build_object('key', 'pipelines',
      'status', CASE WHEN jsonb_array_length(v_tmp) > 0 THEN 'warning' ELSE 'ok' END,
      'evidence', jsonb_build_object('open', v_tmp));

  -- goals_configured
  v_checks := v_checks || jsonb_build_object('key', 'goals_configured',
      'status', CASE WHEN jsonb_array_length(v_goals) = 0 THEN 'warning' ELSE 'ok' END,
      'evidence', jsonb_build_object('goals', jsonb_array_length(v_goals)));

  -- goal_health. Matching = matchesGoal (src/lib/goalMatching.ts) and conversion_alert_stats().
  SELECT count(*) INTO v_sessions FROM public.tracking_sessions t
   WHERE t.site_id = p_site_id AND t.started_at >= v_30d AND t.started_at < p_now;
  SELECT count(*) INTO v_primary FROM jsonb_array_elements(v_goals) g WHERE g->'is_primary' = 'true'::jsonb;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.goal_id, 'name', x.goal_name, 'hits_30d', x.hits, 'issue',
           CASE WHEN x.hits = 0 THEN 'silent'
                WHEN v_sessions > 0 AND x.hits::numeric / v_sessions > c_goal_fire_rate THEN 'fires_too_often' END)
           ORDER BY x.ord), '[]'::jsonb)
    INTO v_tmp
    FROM (SELECT g.ord, g.value->>'id' AS goal_id, g.value->>'name' AS goal_name,
                 (SELECT count(*) FROM public.conversion_events e
                   WHERE e.site_id = p_site_id AND e.created_at >= v_30d AND e.created_at < p_now
                     AND (e.event_name = g.value->>'name'
                          OR (nullif(btrim(split_part(coalesce(g.value->>'selector', ''), ',', 1)), '') IS NOT NULL
                              AND strpos(coalesce(e.element_selector, ''), btrim(split_part(g.value->>'selector', ',', 1))) > 0))) AS hits
            FROM jsonb_array_elements(v_goals) WITH ORDINALITY AS g(value, ord)) x;
  v_checks := v_checks || jsonb_build_object('key', 'goal_health',
      'status', CASE WHEN jsonb_array_length(v_goals) = 0 THEN 'unknown'
                     WHEN v_primary > 1 OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_tmp) e WHERE e->>'issue' IS NOT NULL) THEN 'warning'
                     ELSE 'ok' END,
      'evidence', jsonb_build_object('sessions_30d', v_sessions, 'primary_goals', v_primary, 'goals', v_tmp));

  -- consent_rate: analytics acceptance, last 7 d vs the 28 d before.
  SELECT count(*) FILTER (WHERE c.created_at >= v_7d),
         count(*) FILTER (WHERE c.created_at >= v_7d AND c.consent_types->>'analytics' = 'true'),
         count(*) FILTER (WHERE c.created_at < v_7d),
         count(*) FILTER (WHERE c.created_at < v_7d AND c.consent_types->>'analytics' = 'true')
    INTO v_cr, v_cr_yes, v_cp, v_cp_yes
    FROM public.cookie_consents c
   WHERE c.site_id = p_site_id AND c.created_at >= v_35d AND c.created_at < p_now;
  v_rate_r := CASE WHEN v_cr > 0 THEN round(100.0 * v_cr_yes / v_cr, 1) END;
  v_rate_p := CASE WHEN v_cp > 0 THEN round(100.0 * v_cp_yes / v_cp, 1) END;
  v_checks := v_checks || jsonb_build_object('key', 'consent_rate',
      'status', CASE WHEN v_cr < c_consent_min_choices OR v_cp < c_consent_min_choices THEN 'unknown'
                     WHEN v_rate_p - v_rate_r >= c_consent_drop_pp THEN 'warning' ELSE 'ok' END,
      'evidence', jsonb_build_object('choices_7d', v_cr, 'choices_prior_28d', v_cp, 'rate_7d', v_rate_r, 'rate_prior_28d', v_rate_p));

  -- conversions
  SELECT coalesce(jsonb_agg(jsonb_build_object('kind', a.kind, 'subject', a.subject, 'detail', a.detail, 'opened_at', a.opened_at) ORDER BY a.opened_at), '[]'::jsonb)
    INTO v_tmp FROM public.conversion_alerts a WHERE a.site_id = p_site_id AND a.resolved_at IS NULL;
  v_checks := v_checks || jsonb_build_object('key', 'conversions',
      'status', CASE WHEN jsonb_array_length(v_tmp) > 0 THEN 'warning' ELSE 'ok' END,
      'evidence', jsonb_build_object('open', v_tmp));

  -- aggregate_engagement: engagement time (beacon 5.5.9+) must arrive once there is enough traffic to judge.
  -- Zero time with visits is missing data, not an observed zero: suspected unless the home page shows an
  -- older tracker. measured_since = first day with time, i.e. when the measurement method changed.
  -- 7 days = today and the 6 before, in the site's local days (day > v_day_7d).
  IF v_aggregate THEN
    SELECT coalesce(sum(a.visits) FILTER (WHERE a.day > v_day_7d), 0),
           coalesce(sum(a.engagement_ms) FILTER (WHERE a.day > v_day_7d), 0),
           min(a.day) FILTER (WHERE a.engagement_ms > 0),
           max(a.day) FILTER (WHERE a.engagement_ms > 0)
      INTO v_av7, v_ms7, v_ms_since, v_ms_last
      FROM public.aggregate_sources_daily a
     WHERE a.site_id = p_site_id AND a.day <= v_today;
    v_old_tracker := coalesce(v_version ~ '^\d+\.\d+\.\d+$'
      AND string_to_array(v_version, '.')::int[] < ARRAY[5, 5, 9], false);
    v_checks := v_checks || jsonb_build_object('key', 'aggregate_engagement',
        'status', CASE WHEN v_av7 < c_engagement_min_visits THEN 'unknown'
                       WHEN v_ms7 > 0 THEN 'ok' ELSE 'warning' END,
        'evidence', jsonb_build_object(
          'visits_7d', v_av7, 'engagement_ms_7d', v_ms7, 'min_visits', c_engagement_min_visits,
          'measured_since', v_ms_since, 'last_measured', v_ms_last, 'snippet_version', v_version,
          'reason', CASE WHEN v_av7 < c_engagement_min_visits OR v_ms7 > 0 THEN NULL
                         WHEN v_ms_last IS NOT NULL THEN 'stopped' ELSE 'never_measured' END,
          'confidence', CASE WHEN v_av7 < c_engagement_min_visits OR v_ms7 > 0 THEN NULL
                             WHEN v_ms_last IS NULL AND v_old_tracker THEN 'confirmed' ELSE 'suspected' END));
  END IF;

  -- signals: every count bounded to 28 days on its time column (local days for the daily tables).
  SELECT jsonb_agg(x.j ORDER BY x.ord) INTO v_signals FROM (
    SELECT 1 AS ord, jsonb_build_object('signal', 'page_views', 'count_7d', count(*) FILTER (WHERE pv.viewed_at >= v_7d),
             'count_28d', count(*), 'last_seen', max(pv.viewed_at)) AS j
      FROM public.page_views pv WHERE pv.site_id = p_site_id AND pv.viewed_at >= v_28d AND pv.viewed_at < p_now
    UNION ALL
    SELECT 1 + k.n, jsonb_build_object('signal', k.signal,
             'count_7d', count(ui.created_at) FILTER (WHERE ui.created_at >= v_7d),
             'count_28d', count(ui.created_at), 'last_seen', max(ui.created_at))
      FROM (VALUES (1, 'clicks_button', 'button_click'), (2, 'clicks_link', 'link_click'), (3, 'clicks_nav', 'nav_navigation')) AS k(n, signal, itype)
      LEFT JOIN (public.user_interactions ui JOIN public.tracking_sessions t ON t.id = ui.session_id AND t.site_id = p_site_id)
        ON ui.interaction_type = k.itype AND ui.created_at >= v_28d AND ui.created_at < p_now
     GROUP BY k.n, k.signal
    UNION ALL
    SELECT 5, jsonb_build_object('signal', 'form_sessions', 'count_7d', count(*) FILTER (WHERE f.started_at >= v_7d),
             'count_28d', count(*), 'last_seen', max(f.started_at))
      FROM public.form_sessions f WHERE f.site_id = p_site_id AND f.started_at >= v_28d AND f.started_at < p_now
    UNION ALL
    SELECT 6, jsonb_build_object('signal', 'consent_choices', 'count_7d', count(*) FILTER (WHERE c.created_at >= v_7d),
             'count_28d', count(*), 'last_seen', max(c.created_at))
      FROM public.cookie_consents c WHERE c.site_id = p_site_id AND c.created_at >= v_28d AND c.created_at < p_now
    UNION ALL
    SELECT 7, jsonb_build_object('signal', 'aggregate_hits',
             'count_7d', coalesce(sum(ap.pageviews) FILTER (WHERE ap.day >= v_day_7d), 0),
             'count_28d', coalesce(sum(ap.pageviews), 0), 'last_seen', max(ap.day)::timestamp AT TIME ZONE v_site_tz)
      FROM public.aggregate_pages_daily ap WHERE ap.site_id = p_site_id AND ap.day >= v_day_28d AND ap.day <= v_today
    UNION ALL
    SELECT 8, jsonb_build_object('signal', 'server_hits', 'count_7d', count(*) FILTER (WHERE b.detected_at >= v_7d),
             'count_28d', count(*), 'last_seen', max(b.detected_at))
      FROM public.ai_bot_traffic b WHERE b.site_id = p_site_id AND b.source <> 'js_tag' AND b.detected_at >= v_28d AND b.detected_at < p_now
    UNION ALL
    SELECT 9, jsonb_build_object('signal', 'link_clicks',
             'count_7d', coalesce(sum(l.click_count) FILTER (WHERE l.day >= v_day_7d), 0),
             'count_28d', coalesce(sum(l.click_count), 0), 'last_seen', max(l.updated_at))
      FROM public.link_click_counts l WHERE l.site_id = p_site_id AND l.day >= v_day_28d AND l.day <= v_today
    UNION ALL
    SELECT 10, jsonb_build_object('signal', 'conversions', 'count_7d', count(*) FILTER (WHERE e.created_at >= v_7d),
             'count_28d', count(*), 'last_seen', max(e.created_at))
      FROM public.conversion_events e WHERE e.site_id = p_site_id AND e.created_at >= v_28d AND e.created_at < p_now
  ) x;

  RETURN jsonb_build_object(
    'status', CASE WHEN v_checks @> '[{"status":"broken"}]' THEN 'broken'
                   WHEN v_checks @> '[{"status":"warning"}]' THEN 'warning' ELSE 'ok' END,
    'checked_at', p_now,
    'checks', v_checks,
    'signals', v_signals);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_aggregate_summary(p_site_id uuid, p_from date, p_to date)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'visitors', coalesce((SELECT sum(visitors) FROM public.aggregate_sources_daily
                          WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to), 0),
    'visits', coalesce((SELECT sum(visits) FROM public.aggregate_sources_daily
                        WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to), 0),
    'engaged_visits', coalesce((SELECT sum(engaged_visits) FROM public.aggregate_sources_daily
                                WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to), 0),
    'engagement_ms', coalesce((SELECT sum(engagement_ms) FROM public.aggregate_sources_daily
                               WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to), 0),
    'pageviews', coalesce((SELECT sum(pageviews) FROM public.aggregate_pages_daily
                           WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to), 0),
    -- Burst drops only: bot rows ('bot:<class>', 20261224000001) were never visits and stay out of this number.
    'filtered_hits', coalesce((SELECT sum(hits) FROM public.aggregate_filtered_daily
                               WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to AND reason = 'burst'), 0),
    -- Days with visits vs days that carry engagement time: the dashboard says "Not measured" or
    -- "partly measured" instead of an average diluted by days without the 5.5.9 beacon.
    'source_days', (SELECT count(DISTINCT day) FROM public.aggregate_sources_daily
                    WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to AND visits > 0),
    'engagement_days', (SELECT count(DISTINCT day) FROM public.aggregate_sources_daily
                        WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to AND engagement_ms > 0),
    'days_with_data', (SELECT count(DISTINCT day) FROM public.aggregate_pages_daily
                       WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to),
    'top_sources', coalesce((SELECT jsonb_agg(s ORDER BY s.visits DESC) FROM (
        SELECT referrer_domain, utm_source, utm_medium, sum(visits)::int AS visits, sum(visitors)::int AS visitors,
               sum(engaged_visits)::int AS engaged_visits
        FROM public.aggregate_sources_daily
        WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to
        GROUP BY referrer_domain, utm_source, utm_medium ORDER BY 4 DESC LIMIT 10) s), '[]'::jsonb),
    'top_pages', coalesce((SELECT jsonb_agg(p ORDER BY p.pageviews DESC) FROM (
        SELECT path, sum(pageviews)::int AS pageviews, sum(entries)::int AS entries
        FROM public.aggregate_pages_daily
        WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to
        GROUP BY path ORDER BY 2 DESC LIMIT 10) p), '[]'::jsonb),
    'conversions', coalesce((SELECT jsonb_agg(c ORDER BY c.conversions DESC) FROM (
        SELECT goal_id, max(goal_name) AS goal_name, referrer_domain, utm_source, utm_medium,
               sum(conversions)::int AS conversions, sum(value) AS value
        FROM public.aggregate_conversions_daily
        WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to
        GROUP BY goal_id, referrer_domain, utm_source, utm_medium ORDER BY 6 DESC LIMIT 50) c), '[]'::jsonb),
    'conversions_by_goal', coalesce((SELECT jsonb_agg(g ORDER BY g.conversions DESC) FROM (
        SELECT goal_id, max(goal_name) AS goal_name, sum(conversions)::int AS conversions
        FROM public.aggregate_conversions_daily
        WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to
        GROUP BY goal_id) g), '[]'::jsonb)
  );
$$;

REVOKE ALL ON FUNCTION public.get_measurement_health(uuid, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_measurement_health(uuid, timestamptz) TO authenticated;
REVOKE ALL ON FUNCTION public.get_aggregate_summary(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_aggregate_summary(uuid, date, date) TO authenticated;
