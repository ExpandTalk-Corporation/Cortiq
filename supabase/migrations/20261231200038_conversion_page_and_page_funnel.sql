-- Conversions know which page they happened on, and the page funnel counts real signals.
-- 1. conversion_events.page_view_id was never written, so AI influence always said 0 conversions on AI-read pages.
-- 2. get_page_funnel looked for words such as 'form' and 'send' in click texts; it now reads form_sessions, tel:/mailto:
--    clicks and heatmap clicks. null = not measured on this site in the period, never a stand-in 0.

-- The page a session was on at a moment: its latest page view at or before then. Clocks may differ by a few seconds
-- between the two inserts, so a page view just after the event is accepted when there is no earlier one.
CREATE OR REPLACE FUNCTION public.page_view_at(p_session uuid, p_at timestamptz)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT pv.id FROM public.page_views pv
   WHERE pv.session_id = p_session AND pv.viewed_at <= p_at + interval '5 seconds'
   ORDER BY (pv.viewed_at <= p_at) DESC, pv.viewed_at DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.page_view_at(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.page_view_at(uuid, timestamptz) TO service_role;

CREATE INDEX IF NOT EXISTS idx_page_views_session_viewed ON public.page_views (session_id, viewed_at DESC);

CREATE OR REPLACE FUNCTION public.set_conversion_page_view()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  NEW.page_view_id := public.page_view_at(NEW.session_id, coalesce(NEW.created_at, now()));
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.set_conversion_page_view() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS conversion_page_view ON public.conversion_events;
CREATE TRIGGER conversion_page_view BEFORE INSERT ON public.conversion_events
  FOR EACH ROW WHEN (NEW.page_view_id IS NULL AND NEW.session_id IS NOT NULL)
  EXECUTE FUNCTION public.set_conversion_page_view();

UPDATE public.conversion_events ce SET page_view_id = x.pv
  FROM (SELECT id, public.page_view_at(session_id, created_at) AS pv FROM public.conversion_events
         WHERE page_view_id IS NULL AND session_id IS NOT NULL) x
 WHERE x.id = ce.id AND x.pv IS NOT NULL;

CREATE OR REPLACE FUNCTION public.get_ai_influence(
  p_site_id uuid, p_from date, p_to date,
  p_window_days integer DEFAULT 14
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET "TimeZone" = 'UTC'
AS $$
DECLARE
  v_site_tz text := public.use_site_timezone(p_site_id);
  v_aggregate boolean;
  v_brand     text[];
  v_result    jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;
  IF p_window_days IS NULL OR p_window_days < 1 OR p_window_days > 90 THEN
    RAISE EXCEPTION 'invalid window' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(s.aggregate_measurement, false) INTO v_aggregate FROM public.sites s WHERE s.id = p_site_id;

  -- Same brand terms as GSCVisibilitySection: the active Search Console credential's brand_keywords.
  SELECT array_remove(array_agg(DISTINCT lower(btrim(t))), '') INTO v_brand
  FROM public.site_google_credentials c, unnest(string_to_array(c.brand_keywords, ',')) t
  WHERE c.site_id = p_site_id AND c.is_active AND c.brand_keywords IS NOT NULL;
  IF v_brand = '{}' THEN v_brand := NULL; END IF;

  WITH fetches AS (
    -- Training crawlers are left out: they have no referral value.
    SELECT b.detected_at, (b.detected_at AT TIME ZONE v_site_tz)::date AS day, b.request_type, coalesce(b.bot_type, 'other') AS bot_type,
           public.url_path_key(b.url) AS path
    FROM public.ai_bot_traffic b
    WHERE b.site_id = p_site_id AND b.request_type IN ('agentic', 'citation')
      AND b.detected_at >= p_from - p_window_days AND b.detected_at < p_to + 1
  ),
  in_range AS (SELECT * FROM fetches WHERE day BETWEEN p_from AND p_to),
  referrals AS (
    -- aggregate_sources_daily counts every visit when aggregate measurement is on; never add sessions on top of it.
    SELECT a.day, sum(a.visits)::bigint AS visits
    FROM public.aggregate_sources_daily a
    WHERE v_aggregate AND a.site_id = p_site_id AND a.day BETWEEN p_from AND p_to
      AND public.is_ai_assistant_referral(a.referrer_domain, a.utm_source)
    GROUP BY a.day
    UNION ALL
    SELECT (t.started_at AT TIME ZONE v_site_tz)::date, count(*)::bigint
    FROM public.tracking_sessions t
    WHERE NOT v_aggregate AND t.site_id = p_site_id AND t.started_at >= p_from AND t.started_at < p_to + 1
      AND public.is_ai_assistant_referral(substring(t.referrer from '^[a-z]+://([^/:?#]+)'), t.utm_source)
    GROUP BY 1
  ),
  conversions AS (
    -- path is null when the conversion has no known page (no session, or its page views are past retention).
    SELECT ce.created_at, public.url_path_key(pv.url) AS path
    FROM public.conversion_events ce
    LEFT JOIN public.page_views pv ON pv.id = coalesce(ce.page_view_id, public.page_view_at(ce.session_id, ce.created_at))
    WHERE ce.site_id = p_site_id AND ce.created_at >= p_from AND ce.created_at < p_to + 1
  ),
  days AS (SELECT d::date AS day FROM generate_series(p_from, p_to, interval '1 day') d)
  SELECT jsonb_build_object(
    'aggregate', v_aggregate,
    'windowDays', p_window_days,
    'daily', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'day', d.day,
        'agentic', (SELECT count(*) FROM in_range f WHERE f.day = d.day AND f.request_type = 'agentic'),
        'citation', (SELECT count(*) FROM in_range f WHERE f.day = d.day AND f.request_type = 'citation'),
        'referrals', coalesce((SELECT sum(r.visits) FROM referrals r WHERE r.day = d.day), 0)
      ) ORDER BY d.day), '[]'::jsonb)
      FROM days d),
    'assistants', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('botType', x.bot_type, 'agentic', x.agentic, 'citation', x.citation)
        ORDER BY x.agentic + x.citation DESC, x.bot_type), '[]'::jsonb)
      FROM (SELECT bot_type, count(*) FILTER (WHERE request_type = 'agentic') AS agentic,
                   count(*) FILTER (WHERE request_type = 'citation') AS citation
            FROM in_range GROUP BY bot_type) x),
    'pages', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('path', x.path, 'agentic', x.agentic, 'citation', x.citation,
        'conversions', (SELECT count(*) FROM conversions c WHERE c.path = x.path))
        ORDER BY x.agentic + x.citation DESC, x.path), '[]'::jsonb)
      FROM (SELECT path, count(*) FILTER (WHERE request_type = 'agentic') AS agentic,
                   count(*) FILTER (WHERE request_type = 'citation') AS citation
            FROM in_range GROUP BY path ORDER BY count(*) DESC, path LIMIT 20) x),
    'conversions', jsonb_build_object(
      'total', (SELECT count(*) FROM conversions),
      'withPage', (SELECT count(*) FROM conversions WHERE path IS NOT NULL),
      'onAiReadPages', (SELECT count(*) FROM conversions c WHERE EXISTS (
        SELECT 1 FROM fetches f WHERE f.path = c.path
          AND f.detected_at <= c.created_at AND f.detected_at > c.created_at - make_interval(days => p_window_days)))),
    'brand', CASE WHEN v_brand IS NULL THEN NULL ELSE (
      SELECT coalesce(jsonb_agg(jsonb_build_object('periodStart', x.period_start, 'periodEnd', x.period_end,
        'brandClicks', x.brand_clicks, 'brandImpressions', x.brand_impr,
        'otherClicks', x.other_clicks, 'otherImpressions', x.other_impr) ORDER BY x.period_start), '[]'::jsonb)
      FROM (
        SELECT g.period_start, g.period_end,
          coalesce(sum(g.clicks) FILTER (WHERE m.is_brand), 0) AS brand_clicks, coalesce(sum(g.impressions) FILTER (WHERE m.is_brand), 0) AS brand_impr,
          coalesce(sum(g.clicks) FILTER (WHERE NOT m.is_brand), 0) AS other_clicks, coalesce(sum(g.impressions) FILTER (WHERE NOT m.is_brand), 0) AS other_impr
        FROM public.gsc_data g
        CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM unnest(v_brand) t WHERE strpos(lower(g.value), t) > 0) AS is_brand) m
        WHERE g.site_id = p_site_id AND g.dimension = 'query' AND g.period_end >= p_from AND g.period_start <= p_to
        GROUP BY g.period_start, g.period_end) x)
    END
  ) INTO v_result;

  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_page_funnel(p_site_id uuid, p_url text, p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET "TimeZone" = 'UTC'
AS $$
DECLARE
  v_site_tz text := public.use_site_timezone(p_site_id);
  v_path   text := public.url_path_key(p_url);
  v_visits bigint;
  v_clicks bigint;
  v_forms  record;
  v_taps   record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  SELECT count(*) INTO v_visits FROM public.page_views pv
   WHERE pv.site_id = p_site_id AND pv.viewed_at >= p_from AND pv.viewed_at < p_to + 1
     AND public.url_path_key(pv.url) = v_path;

  -- Each source below: site_rows = anything measured on the site in the period; without it the answer is null.
  SELECT CASE WHEN count(*) > 0 THEN count(*) FILTER (WHERE public.url_path_key(h.url) = v_path) END INTO v_clicks
    FROM public.heatmap_data h
   WHERE h.site_id = p_site_id AND h.interaction_type = 'click' AND h.created_at >= p_from AND h.created_at < p_to + 1;

  -- A form_sessions row is a started form; its page is the one the visit was on when the form was started.
  SELECT count(*) AS site_rows,
         count(*) FILTER (WHERE x.path = v_path) AS starts,
         count(*) FILTER (WHERE x.path = v_path AND x.completed_at IS NOT NULL) AS submissions
    INTO v_forms
    FROM (
      SELECT fs.completed_at, public.url_path_key(pv.url) AS path
        FROM public.form_sessions fs
        LEFT JOIN LATERAL (SELECT ts.id FROM public.tracking_sessions ts
                            WHERE ts.site_id = p_site_id AND ts.session_id = fs.session_id
                            ORDER BY ts.started_at DESC LIMIT 1) t ON true
        LEFT JOIN public.page_views pv ON pv.id = public.page_view_at(t.id, fs.started_at)
       WHERE fs.site_id = p_site_id AND fs.started_at >= p_from AND fs.started_at < p_to + 1
    ) x;

  SELECT count(*) AS site_rows,
         count(*) FILTER (WHERE public.url_path_key(pv.url) = v_path AND ui.element_href LIKE 'tel:%') AS phone,
         count(*) FILTER (WHERE public.url_path_key(pv.url) = v_path AND ui.element_href LIKE 'mailto:%') AS email
    INTO v_taps
    FROM public.user_interactions ui
    JOIN public.page_views pv ON pv.id = ui.page_view_id
   WHERE pv.site_id = p_site_id AND ui.created_at >= p_from AND ui.created_at < p_to + 1;

  RETURN jsonb_build_object(
    'page_visits', v_visits,
    'total_clicks', v_clicks,
    'form_starts', CASE WHEN v_forms.site_rows > 0 THEN v_forms.starts END,
    'form_submissions', CASE WHEN v_forms.site_rows > 0 THEN v_forms.submissions END,
    'phone_clicks', CASE WHEN v_taps.site_rows > 0 THEN v_taps.phone END,
    'email_clicks', CASE WHEN v_taps.site_rows > 0 THEN v_taps.email END);
END;
$$;

REVOKE ALL ON FUNCTION public.get_ai_influence(uuid, date, date, integer), public.get_page_funnel(uuid, text, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_ai_influence(uuid, date, date, integer), public.get_page_funnel(uuid, text, date, date) TO authenticated;
