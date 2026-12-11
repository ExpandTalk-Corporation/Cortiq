-- Site timezone, phase 1 (spec docs/superpowers/specs/2026-12-04-site-timezone-design.md).
-- Read RPCs that bucket raw timestamps into days now use the site's timezone. Each body is the
-- latest definition (source migration named above it) with three mechanical edits:
--   1. header: SET "TimeZone" = 'UTC', so the switch below ends when the function returns;
--   2. first DECLARE initialiser: v_site_tz text := public.use_site_timezone(p_site_id), which sets
--      TimeZone to the site's zone, so p_from/p_to (dates) become local midnights and ts::date,
--      current_date and extract(hour ...) give local values;
--   3. AT TIME ZONE 'UTC' -> AT TIME ZONE v_site_tz.
-- Parts that read write-time daily tables (aggregate_*_daily, link_click_counts) still compare
-- their UTC-keyed day column with p_from/p_to: phase 2 in the spec. Sites on 'UTC' see no change.
-- consent_acceptance_by_country_lang (LANGUAGE sql) is at the end, edited by hand.
-- tests/foundation/site-timezone.test.mjs fails if a later migration redefines one of these
-- functions without the switch.

-- get_overview_metrics: from 20261122000001_ai_visits_classified.sql
CREATE OR REPLACE FUNCTION public.get_overview_metrics(
  p_site_id uuid, p_from date, p_to date, p_path text DEFAULT NULL, p_segment jsonb DEFAULT NULL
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
  v_days     int := p_to - p_from + 1;
  v_prev     date := p_from - (p_to - p_from + 1);
  v_like     text;
  v_result   jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR v_days > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;
  -- Literal prefix match: escape LIKE metacharacters.
  v_like := CASE WHEN p_path IS NULL THEN NULL
            ELSE replace(replace(replace(p_path, '\', '\\'), '%', '\%'), '_', '\_') || '%' END;

  WITH
  sess AS (
    SELECT ts.id, ts.started_at::date AS d
    FROM public.tracking_sessions ts
    WHERE ts.site_id = p_site_id
      AND ts.started_at >= v_prev AND ts.started_at < p_to + 1
      AND ((p_path IS NULL AND p_segment IS NULL) OR public.session_matches_filters(ts, p_path, p_segment))
  ),
  pvs AS (
    SELECT pv.viewed_at::date AS d
    FROM public.page_views pv
    WHERE pv.site_id = p_site_id
      AND pv.viewed_at >= v_prev AND pv.viewed_at < p_to + 1
      AND pv.url NOT LIKE '%wp-admin%' AND pv.url NOT LIKE '%wp-login%'
      AND pv.url NOT LIKE '%elementor-preview%' AND pv.url NOT LIKE '%elementor=%'
      AND pv.url NOT LIKE '%preview=true%'
      AND (v_like IS NULL OR regexp_replace(pv.url, '^https?://[^/]+', '') LIKE v_like)
      AND (p_segment IS NULL OR pv.session_id IN (SELECT id FROM sess))
  ),
  conv AS (
    SELECT ce.created_at::date AS d
    FROM public.conversion_events ce
    WHERE ce.site_id = p_site_id
      AND ce.created_at >= v_prev AND ce.created_at < p_to + 1
      AND ((p_segment IS NULL AND v_like IS NULL) OR ce.session_id IN (SELECT id FROM sess))
  ),
  ai AS (
    SELECT a.detected_at::date AS d,
           -- 'unknown' and unclassified rows (mostly headless automation) are reported apart from AI.
           CASE WHEN a.request_type IN ('training', 'agentic', 'citation') THEN a.request_type ELSE 'other' END AS cat
    FROM public.ai_bot_traffic a
    WHERE a.site_id = p_site_id
      AND a.detected_at >= v_prev AND a.detected_at < p_to + 1
      AND (v_like IS NULL OR regexp_replace(a.url, '^https?://[^/]+', '') LIKE v_like)
  ),
  -- One aggregate per source and day (at most 2 x 366 rows each); totals and the daily
  -- series read these small sets instead of rescanning the raw rows per day.
  per_day AS (
    SELECT d, sum(visits) AS visits, sum(page_views) AS page_views, sum(conversions) AS conversions,
           sum(ai) AS ai, sum(training) AS training, sum(agentic) AS agentic, sum(citation) AS citation,
           sum(unclassified) AS unclassified
    FROM (
      SELECT d, count(*) AS visits, 0 AS page_views, 0 AS conversions, 0 AS ai, 0 AS training, 0 AS agentic, 0 AS citation,
             0 AS unclassified
        FROM sess GROUP BY d
      UNION ALL SELECT d, 0, count(*), 0, 0, 0, 0, 0, 0 FROM pvs  GROUP BY d
      UNION ALL SELECT d, 0, 0, count(*), 0, 0, 0, 0, 0 FROM conv GROUP BY d
      UNION ALL SELECT d, 0, 0, 0, count(*) FILTER (WHERE cat <> 'other'),
                       count(*) FILTER (WHERE cat = 'training'),
                       count(*) FILTER (WHERE cat = 'agentic'),
                       count(*) FILTER (WHERE cat = 'citation'),
                       count(*) FILTER (WHERE cat = 'other')
        FROM ai GROUP BY d
    ) u
    GROUP BY d
  ),
  totals AS (
    SELECT p.period,
      jsonb_build_object(
        'visits',      COALESCE(sum(pd.visits), 0),
        'pageViews',   COALESCE(sum(pd.page_views), 0),
        'conversions', COALESCE(sum(pd.conversions), 0),
        'ai', jsonb_build_object(
          'total',    COALESCE(sum(pd.ai), 0),
          'training', COALESCE(sum(pd.training), 0),
          'agentic',  COALESCE(sum(pd.agentic), 0),
          'citation', COALESCE(sum(pd.citation), 0),
          'unclassified', COALESCE(sum(pd.unclassified), 0))
      ) AS obj
    FROM (VALUES ('current', p_from, p_to), ('previous', v_prev, p_from - 1)) AS p(period, lo, hi)
    LEFT JOIN per_day pd ON pd.d BETWEEN p.lo AND p.hi
    GROUP BY p.period
  ),
  days AS (SELECT g::date AS d FROM generate_series(p_from, p_to, interval '1 day') g)
  SELECT jsonb_build_object(
    'current',  (SELECT obj FROM totals WHERE period = 'current'),
    'previous', (SELECT obj FROM totals WHERE period = 'previous'),
    'daily', (SELECT jsonb_agg(jsonb_build_object(
                'date',        to_char(days.d, 'YYYY-MM-DD'),
                'visits',      COALESCE(pd.visits, 0),
                'pageViews',   COALESCE(pd.page_views, 0),
                'conversions', COALESCE(pd.conversions, 0),
                'ai',          COALESCE(pd.ai, 0)) ORDER BY days.d)
              FROM days LEFT JOIN per_day pd ON pd.d = days.d),
    'lastPageViewAt',  (SELECT max(viewed_at) FROM public.page_views WHERE site_id = p_site_id),
    'lastServerHitAt', (SELECT max(detected_at) FROM public.ai_bot_traffic
                        WHERE site_id = p_site_id AND source = 'server_log'),
    'serverHits',      (SELECT count(*) FROM public.ai_bot_traffic
                        WHERE site_id = p_site_id AND source = 'server_log'
                          AND detected_at >= p_from AND detected_at < p_to + 1)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

-- get_analytics_summary: from 20261109000004_tab_filters.sql
CREATE OR REPLACE FUNCTION public.get_analytics_summary(
  p_site_id  uuid,
  p_from     timestamptz,
  p_to       timestamptz,
  p_path     text DEFAULT NULL,
  p_segment  jsonb DEFAULT NULL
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
  v_result jsonb;
BEGIN
  -- Ownership guard: caller must own the site (same check as the sites RLS policies).
  IF NOT EXISTS (
    SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()
  ) THEN
    RETURN '{}'::jsonb;
  END IF;

  SELECT jsonb_build_object(
    'total_page_views',       pv.total,
    'total_sessions',         s.total,
    'engaged_sessions',       s.engaged,
    'avg_session_duration',   COALESCE(s.avg_duration, 0),
    'avg_engagement_time',    COALESCE(s.avg_engaged_duration, 0),
    'top_pages',              pv.top_pages,
    'device_breakdown',       s.device_breakdown
  )
  INTO v_result
  FROM (
    SELECT
      COALESCE(SUM(cnt), 0)                                              AS total,
      jsonb_agg(
        jsonb_build_object('url', url, 'views', cnt) ORDER BY cnt DESC
      ) FILTER (WHERE rn <= 10)                                        AS top_pages
    FROM (
      SELECT
        url,
        COUNT(*) AS cnt,
        ROW_NUMBER() OVER (ORDER BY COUNT(*) DESC) AS rn
      FROM public.page_views
      WHERE site_id = p_site_id
        AND viewed_at BETWEEN p_from AND p_to
        AND url NOT LIKE '%wp-admin%'
        AND url NOT LIKE '%wp-login%'
        AND url NOT LIKE '%elementor-preview%'
        AND url NOT LIKE '%elementor=%'
        AND url NOT LIKE '%preview=true%'
        AND (p_path IS NULL OR regexp_replace(url, '^https?://[^/]+', '') LIKE public.path_like_prefix(p_path))
        AND (p_segment IS NULL OR EXISTS (
          SELECT 1 FROM public.tracking_sessions ts
          WHERE ts.id = page_views.session_id AND public.session_matches_filters(ts, NULL, p_segment)))
      GROUP BY url
    ) sub
  ) pv,
  (
    SELECT
      COUNT(*)                                                                       AS total,
      COUNT(*) FILTER (
        WHERE duration_seconds > 10 OR page_views > 1
      )                                                                              AS engaged,
      AVG(duration_seconds)                                                          AS avg_duration,
      AVG(duration_seconds) FILTER (
        WHERE duration_seconds > 10 OR page_views > 1
      )                                                                              AS avg_engaged_duration,
      jsonb_object_agg(
        COALESCE(device_type, 'unknown'),
        cnt
      )                                                                              AS device_breakdown
    FROM (
      SELECT device_type, duration_seconds, page_views,
             COUNT(*) OVER (PARTITION BY COALESCE(device_type, 'unknown')) AS cnt
      FROM public.tracking_sessions ts
      WHERE ts.site_id = p_site_id
        AND ts.started_at BETWEEN p_from AND p_to
        AND ((p_path IS NULL AND p_segment IS NULL) OR public.session_matches_filters(ts, p_path, p_segment))
    ) sub
  ) s;

  RETURN COALESCE(v_result, '{}'::jsonb);
END;
$$;

-- get_realtime_stats: from 20260821000001_analytics_rpc_ownership_and_index.sql
CREATE OR REPLACE FUNCTION public.get_realtime_stats(
  p_site_id uuid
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
  v_today_start  timestamptz := date_trunc('day', now() AT TIME ZONE v_site_tz);
  v_active_since timestamptz := now() - interval '5 minutes';
  v_result       jsonb;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()
  ) THEN
    RETURN '{}'::jsonb;
  END IF;

  SELECT jsonb_build_object(
    'active_visitors',   act.cnt,
    'page_views_today',  pv.cnt,
    'top_page',          pv.top_page,
    'device_breakdown',  s.device_breakdown
  )
  INTO v_result
  FROM (
    SELECT COUNT(*) AS cnt
    FROM public.tracking_sessions
    WHERE site_id = p_site_id
      AND last_activity >= v_active_since
  ) act,
  (
    SELECT
      COUNT(*)                                                       AS cnt,
      (SELECT jsonb_build_object('url', url, 'views', COUNT(*))
       FROM public.page_views
       WHERE site_id = p_site_id AND viewed_at >= v_today_start
       GROUP BY url ORDER BY COUNT(*) DESC LIMIT 1)                 AS top_page
    FROM public.page_views
    WHERE site_id = p_site_id
      AND viewed_at >= v_today_start
  ) pv,
  (
    SELECT jsonb_object_agg(device, cnt) AS device_breakdown
    FROM (
      SELECT COALESCE(lower(device_type), 'desktop') AS device, COUNT(*) AS cnt
      FROM public.tracking_sessions
      WHERE site_id = p_site_id
        AND started_at >= v_today_start
      GROUP BY COALESCE(lower(device_type), 'desktop')
    ) sub
  ) s;

  RETURN COALESCE(v_result, '{}'::jsonb);
END;
$$;

-- get_top_pages: from 20261119000001_filters_key_tabs.sql
CREATE OR REPLACE FUNCTION public.get_top_pages(
  p_site_id uuid, p_from date, p_to date, p_limit int DEFAULT 10,
  p_path    text DEFAULT NULL,
  p_segment jsonb DEFAULT NULL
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
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH pv AS (
    SELECT pv.url, pv.title
    FROM public.page_views pv
    WHERE pv.site_id = p_site_id
      AND pv.viewed_at >= p_from AND pv.viewed_at < p_to + 1
      AND pv.url NOT LIKE '%wp-admin%' AND pv.url NOT LIKE '%wp-login%'
      AND pv.url NOT LIKE '%elementor-preview%' AND pv.url NOT LIKE '%elementor=%'
      AND pv.url NOT LIKE '%preview=true%'
      AND (p_path IS NULL OR regexp_replace(pv.url, '^https?://[^/]+', '') LIKE public.path_like_prefix(p_path))
      AND (p_segment IS NULL OR EXISTS (
        SELECT 1 FROM public.tracking_sessions ts
        WHERE ts.id = pv.session_id AND public.session_matches_filters(ts, NULL, p_segment)))
  ),
  grouped AS (
    SELECT url, max(title) FILTER (WHERE title IS NOT NULL AND title <> '') AS title, count(*) AS views
    FROM pv
    GROUP BY url
    ORDER BY views DESC, url
    LIMIT greatest(1, least(coalesce(p_limit, 10), 500))
  )
  SELECT jsonb_build_object(
    'total_views', (SELECT count(*) FROM pv),
    'pages', coalesce((SELECT jsonb_agg(jsonb_build_object('url', url, 'title', title, 'views', views)
                                        ORDER BY views DESC, url) FROM grouped), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

-- get_top_paths: from 20261109000002_top_paths.sql
CREATE OR REPLACE FUNCTION public.get_top_paths(
  p_site_id uuid, p_from date, p_to date, p_limit int DEFAULT 30
)
RETURNS TABLE (path text, views bigint)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET "TimeZone" = 'UTC'
AS $$
DECLARE
  v_site_tz text := public.use_site_timezone(p_site_id);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT p.path, count(*) AS views
  FROM (
    SELECT COALESCE(NULLIF(regexp_replace(regexp_replace(pv.url, '^https?://[^/]+', ''), '[?#].*$', ''), ''), '/') AS path
    FROM public.page_views pv
    WHERE pv.site_id = p_site_id
      AND pv.viewed_at >= p_from AND pv.viewed_at < p_to + 1
      AND pv.url NOT LIKE '%wp-admin%' AND pv.url NOT LIKE '%wp-login%'
      AND pv.url NOT LIKE '%elementor-preview%' AND pv.url NOT LIKE '%elementor=%'
      AND pv.url NOT LIKE '%preview=true%'
  ) p
  GROUP BY p.path
  ORDER BY views DESC, p.path
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 30), 1), 100);
END;
$$;

-- get_content_pages: from 20261119000001_filters_key_tabs.sql
CREATE OR REPLACE FUNCTION public.get_content_pages(
  p_site_id uuid, p_from date, p_to date, p_limit int DEFAULT 100,
  p_path    text DEFAULT NULL,
  p_segment jsonb DEFAULT NULL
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
  v_result jsonb;
  v_like   text := CASE WHEN p_path IS NULL THEN NULL ELSE public.path_like_prefix(p_path) END;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH pv AS (
    SELECT v.session_id, v.viewed_at, v.title,
           COALESCE(NULLIF(regexp_replace(regexp_replace(v.url, '^https?://[^/]+', ''), '[?#].*$', ''), ''), '/') AS path,
           (v_like IS NULL OR regexp_replace(v.url, '^https?://[^/]+', '') LIKE v_like) AS in_path
    FROM public.page_views v
    WHERE v.site_id = p_site_id
      AND v.session_id IS NOT NULL
      AND v.viewed_at >= p_from AND v.viewed_at < p_to + 1
      AND v.url NOT LIKE '%wp-admin%' AND v.url NOT LIKE '%wp-login%'
      AND v.url NOT LIKE '%elementor-preview%' AND v.url NOT LIKE '%elementor=%'
      AND v.url NOT LIKE '%preview=true%'
      AND (p_segment IS NULL OR EXISTS (
        SELECT 1 FROM public.tracking_sessions ts
        WHERE ts.id = v.session_id AND public.session_matches_filters(ts, NULL, p_segment)))
  ),
  seq AS (
    SELECT pv.*,
           row_number() OVER w AS n,
           count(*)     OVER (PARTITION BY pv.session_id) AS total,
           extract(epoch FROM lead(pv.viewed_at) OVER w - pv.viewed_at) AS gap
    FROM pv
    WINDOW w AS (PARTITION BY pv.session_id ORDER BY pv.viewed_at)
  ),
  pages AS (
    SELECT s.path,
           count(*)                            AS views,
           count(DISTINCT s.session_id)        AS visits,
           count(*) FILTER (WHERE s.n = 1)     AS entries,
           count(*) FILTER (WHERE s.n = s.total) AS exits,
           (array_agg(s.title ORDER BY s.viewed_at DESC) FILTER (WHERE coalesce(s.title, '') <> ''))[1] AS title,
           count(*) FILTER (WHERE s.gap > 0 AND s.gap <= 1800) AS time_samples,
           round(avg(s.gap) FILTER (WHERE s.gap > 0 AND s.gap <= 1800))::int AS avg_time_seconds
    FROM seq s
    WHERE s.in_path
    GROUP BY s.path
    ORDER BY views DESC, s.path
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500)
  ),
  scroll AS (
    SELECT COALESCE(NULLIF(regexp_replace(regexp_replace(h.url, '^https?://[^/]+', ''), '[?#].*$', ''), ''), '/') AS path,
           count(*) FILTER (WHERE h.y_coordinate = 25)  AS s25,
           count(*) FILTER (WHERE h.y_coordinate = 50)  AS s50,
           count(*) FILTER (WHERE h.y_coordinate = 75)  AS s75,
           count(*) FILTER (WHERE h.y_coordinate = 100) AS s100
    FROM public.heatmap_data h
    WHERE p_segment IS NULL
      AND h.site_id = p_site_id
      AND h.interaction_type = 'scroll'
      AND h.created_at >= p_from AND h.created_at < p_to + 1
      AND (v_like IS NULL OR regexp_replace(h.url, '^https?://[^/]+', '') LIKE v_like)
    GROUP BY 1
  )
  SELECT jsonb_build_object(
    'visits',      (SELECT count(DISTINCT session_id) FROM pv WHERE in_path),
    'page_views',  (SELECT count(*) FROM pv WHERE in_path),
    'has_scroll',  EXISTS (SELECT 1 FROM scroll),
    'pages', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'path', p.path, 'title', p.title, 'views', p.views, 'visits', p.visits,
               'entries', p.entries, 'exits', p.exits,
               'time_samples', p.time_samples, 'avg_time_seconds', p.avg_time_seconds,
               'scroll_25', coalesce(sc.s25, 0), 'scroll_50', coalesce(sc.s50, 0),
               'scroll_75', coalesce(sc.s75, 0), 'scroll_100', coalesce(sc.s100, 0))
             ORDER BY p.views DESC, p.path)
      FROM pages p LEFT JOIN scroll sc ON sc.path = p.path), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END;
$$;

-- get_content_performance: from 20261016110000_navigation_flow_content.sql
CREATE OR REPLACE FUNCTION public.get_content_performance(p_site_id uuid, p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
SET "TimeZone" = 'UTC'
AS $$
DECLARE
  v_site_tz text := public.use_site_timezone(p_site_id);
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(jsonb_agg(row_to_json(r) ORDER BY r.impressions DESC, r.content_id), '[]'::jsonb) INTO v_result
  FROM (
    SELECT content_id,
           max(content_name) AS content_name,
           max(content_type) AS content_type,
           sum(coalesce(impressions, 0))::int AS impressions,
           sum(coalesce(clicks, 0))::int AS clicks,
           CASE WHEN sum(coalesce(impressions, 0)) > 0
                THEN round(100.0 * sum(coalesce(clicks, 0)) / sum(coalesce(impressions, 0)), 2) ELSE 0 END AS ctr
    FROM public.content_performance
    WHERE site_id = p_site_id AND date BETWEEN p_from AND p_to
    GROUP BY content_id
  ) r;
  RETURN v_result;
END;
$$;

-- get_heatmap_pages: from 20261119000001_filters_key_tabs.sql
CREATE OR REPLACE FUNCTION public.get_heatmap_pages(
  p_site_id uuid, p_from date, p_to date, p_limit int DEFAULT 50,
  p_path    text DEFAULT NULL
)
RETURNS TABLE (url text, clicks bigint, scrolls bigint)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET "TimeZone" = 'UTC'
AS $$
DECLARE
  v_site_tz text := public.use_site_timezone(p_site_id);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT h.url,
         count(*) FILTER (WHERE h.interaction_type = 'click' OR h.interaction_type LIKE 'click\_%')::bigint AS clicks,
         count(*) FILTER (WHERE h.interaction_type = 'scroll')::bigint AS scrolls
  FROM public.heatmap_data h
  WHERE h.site_id = p_site_id
    AND h.created_at >= p_from AND h.created_at < p_to + 1
    -- Member-only and editor pages: the heatmap screenshot is taken logged out.
    AND regexp_replace(h.url, '^https?://[^/]+', '') !~* '^/(wp-admin|wp-login|admin|login|logga-in|signin|sign-in|auth|account|my-account|mitt-konto|konto|min-sida|profile|profil|members|medlem)(/|\?|$)'
    AND h.url NOT LIKE '%elementor-preview%' AND h.url NOT LIKE '%preview=true%'
    AND (p_path IS NULL OR regexp_replace(h.url, '^https?://[^/]+', '') LIKE public.path_like_prefix(p_path))
  GROUP BY h.url
  ORDER BY clicks DESC, scrolls DESC, h.url
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
END;
$$;

-- get_key_page_visits: from 20261116000001_key_pages_and_heatmap_pages.sql
CREATE OR REPLACE FUNCTION public.get_key_page_visits(p_site_id uuid, p_from date, p_to date)
RETURNS TABLE (category text, path text, views bigint, visits bigint)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET "TimeZone" = 'UTC'
AS $$
DECLARE
  v_site_tz text := public.use_site_timezone(p_site_id);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH pv AS (
    SELECT COALESCE(NULLIF(regexp_replace(regexp_replace(v.url, '^https?://[^/]+', ''), '[?#].*$', ''), ''), '/') AS path,
           v.session_id
    FROM public.page_views v
    WHERE v.site_id = p_site_id
      AND v.viewed_at >= p_from AND v.viewed_at < p_to + 1
  )
  SELECT c.category, c.path, count(*)::bigint AS views, count(DISTINCT c.session_id)::bigint AS visits
  FROM (SELECT public.key_page_category(pv.path) AS category, pv.path, pv.session_id FROM pv) c
  WHERE c.category IS NOT NULL
  GROUP BY c.category, c.path
  ORDER BY views DESC, c.path
  LIMIT 50;
END;
$$;

-- get_navigation_flow: from 20261109000004_tab_filters.sql
CREATE OR REPLACE FUNCTION public.get_navigation_flow(p_site_id uuid, p_from date, p_to date, p_path text DEFAULT NULL, p_segment jsonb DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
SET "TimeZone" = 'UTC'
AS $$
DECLARE
  v_site_tz text := public.use_site_timezone(p_site_id);
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH pv AS (
    SELECT pv.session_id, pv.viewed_at,
           coalesce(nullif(regexp_replace(split_part(split_part(pv.url, '#', 1), '?', 1), '^https?://[^/]+', ''), ''), '/') AS path
    FROM public.page_views pv
    WHERE pv.site_id = p_site_id
      AND pv.session_id IS NOT NULL
      AND pv.viewed_at >= p_from AND pv.viewed_at < p_to + 1
      AND pv.url NOT LIKE '%wp-admin%' AND pv.url NOT LIKE '%wp-login%'
      AND pv.url NOT LIKE '%elementor-preview%' AND pv.url NOT LIKE '%preview=true%'
      AND ((p_path IS NULL AND p_segment IS NULL) OR EXISTS (
        SELECT 1 FROM public.tracking_sessions ts
        WHERE ts.id = pv.session_id AND public.session_matches_filters(ts, p_path, p_segment)))
  ),
  ordered AS (
    SELECT session_id, path, viewed_at,
           lag(path) OVER (PARTITION BY session_id ORDER BY viewed_at) AS prev_path
    FROM pv
  ),
  steps AS (   -- drop reloads of the same path
    SELECT session_id, path, viewed_at FROM ordered WHERE prev_path IS DISTINCT FROM path
  ),
  seq AS (
    SELECT session_id, path,
           lag(path)  OVER w AS from_path,
           row_number() OVER w AS n,
           count(*)   OVER (PARTITION BY session_id) AS total
    FROM steps
    WINDOW w AS (PARTITION BY session_id ORDER BY viewed_at)
  ),
  transitions AS (
    SELECT from_path, path AS to_path, count(*) AS cnt
    FROM seq WHERE from_path IS NOT NULL
    GROUP BY from_path, path ORDER BY cnt DESC, from_path, path LIMIT 50
  ),
  entries AS (
    SELECT path, count(*) AS cnt FROM seq WHERE n = 1 GROUP BY path ORDER BY cnt DESC, path LIMIT 20
  ),
  exits AS (
    SELECT path, count(*) AS cnt FROM seq WHERE n = total AND total > 1 GROUP BY path ORDER BY cnt DESC, path LIMIT 20
  )
  SELECT jsonb_build_object(
    'sessions',            (SELECT count(DISTINCT session_id) FROM seq),
    'multi_page_sessions', (SELECT count(DISTINCT session_id) FROM seq WHERE total > 1),
    'transitions', coalesce((SELECT jsonb_agg(jsonb_build_object('from', from_path, 'to', to_path, 'count', cnt)) FROM transitions), '[]'::jsonb),
    'entries',     coalesce((SELECT jsonb_agg(jsonb_build_object('path', path, 'sessions', cnt)) FROM entries), '[]'::jsonb),
    'exits',       coalesce((SELECT jsonb_agg(jsonb_build_object('path', path, 'sessions', cnt)) FROM exits), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END;
$$;

-- get_page_funnel: from 20261114000001_report_rpcs.sql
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
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH clicks AS (
    SELECT lower(coalesce(h.interaction_type, '')) AS it, lower(coalesce(h.element_text, '')) AS txt
    FROM public.heatmap_data h
    WHERE h.site_id = p_site_id AND h.url = p_url
      AND h.created_at >= p_from AND h.created_at < p_to + 1
  )
  SELECT jsonb_build_object(
    'page_visits', (SELECT count(*) FROM public.page_views pv
                    WHERE pv.site_id = p_site_id AND pv.url = p_url
                      AND pv.viewed_at >= p_from AND pv.viewed_at < p_to + 1),
    'total_clicks',     count(*),
    'form_starts',      count(*) FILTER (WHERE it LIKE '%form%' OR it LIKE '%input%'
                                            OR txt LIKE '%input%' OR txt LIKE '%textarea%'),
    'form_submissions', count(*) FILTER (WHERE it LIKE '%submit%' OR txt LIKE '%skicka%'
                                            OR txt LIKE '%send%' OR txt LIKE '%submit%'),
    'phone_clicks',     count(*) FILTER (WHERE it LIKE '%phone%' OR txt LIKE '%ring%'
                                            OR txt LIKE '%telefon%' OR txt LIKE '%call%'),
    'email_clicks',     count(*) FILTER (WHERE txt LIKE '%email%' OR txt LIKE '%mejl%' OR txt LIKE '%@%')
  ) INTO v_result
  FROM clicks;

  RETURN v_result;
END;
$$;

-- get_source_breakdown: from 20261202000001_source_self_referral_utm.sql
CREATE OR REPLACE FUNCTION public.get_source_breakdown(
  p_site_id uuid, p_from date, p_to date,
  p_path    text DEFAULT NULL,
  p_segment jsonb DEFAULT NULL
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
  v_result jsonb;
  v_host   text;
BEGIN
  SELECT public._norm_host(s.domain) INTO v_host FROM public.sites s
   WHERE s.id = p_site_id AND s.user_id = auth.uid();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH sess AS (
    SELECT ts.id, rs.source, rs.medium,
           coalesce(ts.page_views, 0) AS pv, coalesce(ts.duration_seconds, 0) AS dur
    FROM public.tracking_sessions ts
    CROSS JOIN LATERAL public.session_source_medium(ts.referrer, ts.utm_source, ts.utm_medium, v_host) rs
    WHERE ts.site_id = p_site_id
      AND ts.started_at >= p_from AND ts.started_at < p_to + 1
      AND ((p_path IS NULL AND p_segment IS NULL) OR public.session_matches_filters(ts, p_path, p_segment))
  ),
  conv AS (
    SELECT DISTINCT ce.session_id
    FROM public.conversion_events ce
    WHERE ce.site_id = p_site_id
      AND ce.created_at >= p_from AND ce.created_at < p_to + 1
  ),
  agg AS (
    SELECT s.source, s.medium,
           count(*)                          AS sessions,
           sum(s.pv)                         AS page_views,
           count(*) FILTER (WHERE s.pv <= 1) AS bounces,
           sum(s.dur)                        AS duration_seconds,
           count(c.session_id)               AS conversions
    FROM sess s
    LEFT JOIN conv c ON c.session_id = s.id
    GROUP BY s.source, s.medium
  )
  SELECT jsonb_build_object(
    'total_sessions', (SELECT count(*) FROM sess),
    'sources', coalesce((SELECT jsonb_agg(jsonb_build_object(
                 'source', source, 'medium', medium, 'sessions', sessions, 'page_views', page_views,
                 'bounces', bounces, 'duration_seconds', duration_seconds, 'conversions', conversions
               ) ORDER BY sessions DESC, source, medium) FROM agg), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

-- get_campaign_breakdown: from 20261109000004_tab_filters.sql
CREATE OR REPLACE FUNCTION public.get_campaign_breakdown(p_site_id uuid, p_from date, p_to date, p_path text DEFAULT NULL, p_segment jsonb DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET "TimeZone" = 'UTC'
AS $$
DECLARE
  v_site_tz text := public.use_site_timezone(p_site_id);
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH sess AS (
    SELECT ts.id, lower(ts.utm_source) AS src, lower(ts.utm_medium) AS med, ts.utm_campaign AS camp,
           coalesce(ts.page_views, 0) AS pv
    FROM public.tracking_sessions ts
    WHERE ts.site_id = p_site_id
      AND ts.started_at >= p_from AND ts.started_at < p_to + 1
      AND ((p_path IS NULL AND p_segment IS NULL) OR public.session_matches_filters(ts, p_path, p_segment))
  ),
  conv AS (
    SELECT DISTINCT ce.session_id
    FROM public.conversion_events ce
    WHERE ce.site_id = p_site_id
      AND ce.created_at >= p_from AND ce.created_at < p_to + 1
  ),
  agg AS (
    SELECT s.src, s.med, s.camp, count(*) AS sessions, sum(s.pv) AS page_views, count(c.session_id) AS conversions
    FROM sess s
    LEFT JOIN conv c ON c.session_id = s.id
    WHERE s.src IS NOT NULL OR s.med IS NOT NULL OR s.camp IS NOT NULL
    GROUP BY s.src, s.med, s.camp
  )
  SELECT jsonb_build_object(
    'total_sessions',  (SELECT count(*) FROM sess),
    'tagged_sessions', (SELECT coalesce(sum(sessions), 0) FROM agg),
    'campaigns', coalesce((SELECT jsonb_agg(jsonb_build_object(
                   'utm_source',   src,
                   'utm_medium',   med,
                   'utm_campaign', camp,
                   'sessions',     sessions,
                   'page_views',   page_views,
                   'conversions',  conversions
                 ) ORDER BY sessions DESC, src, med, camp) FROM agg), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

-- get_geo_breakdown: from 20261109000004_tab_filters.sql
CREATE OR REPLACE FUNCTION public.get_geo_breakdown(p_site_id uuid, p_from date, p_to date, p_path text DEFAULT NULL, p_segment jsonb DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET "TimeZone" = 'UTC'
AS $$
DECLARE
  v_site_tz text := public.use_site_timezone(p_site_id);
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH sess AS (
    SELECT ts.id, ts.country_code, coalesce(ts.page_views, 0) AS pv, coalesce(ts.duration_seconds, 0) AS dur
    FROM public.tracking_sessions ts
    WHERE ts.site_id = p_site_id
      AND ts.started_at >= p_from AND ts.started_at < p_to + 1
      AND ((p_path IS NULL AND p_segment IS NULL) OR public.session_matches_filters(ts, p_path, p_segment))
  ),
  conv AS (
    SELECT DISTINCT ce.session_id
    FROM public.conversion_events ce
    WHERE ce.site_id = p_site_id
      AND ce.created_at >= p_from AND ce.created_at < p_to + 1
  ),
  agg AS (
    SELECT s.country_code,
           count(*)                                                  AS sessions,
           sum(s.pv)                                                 AS page_views,
           round(100.0 * count(*) FILTER (WHERE s.pv <= 1) / count(*), 1) AS bounce_rate,
           round(avg(s.dur))                                         AS avg_duration,
           count(c.session_id)                                       AS conversions
    FROM sess s
    LEFT JOIN conv c ON c.session_id = s.id
    GROUP BY s.country_code
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'country_code', country_code,
           'sessions',     sessions,
           'page_views',   page_views,
           'bounce_rate',  bounce_rate,
           'avg_duration', avg_duration,
           'conversions',  conversions
         ) ORDER BY country_code IS NULL, sessions DESC, country_code), '[]'::jsonb)
  INTO v_result
  FROM agg;

  RETURN v_result;
END;
$$;

-- get_social_daily: from 20261109000004_tab_filters.sql
CREATE OR REPLACE FUNCTION public.get_social_daily(p_site_id uuid, p_from date, p_to date, p_path text DEFAULT NULL, p_segment jsonb DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET "TimeZone" = 'UTC'
AS $$
DECLARE
  v_site_tz text := public.use_site_timezone(p_site_id);
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH social AS (
    SELECT
      to_char(ts.started_at AT TIME ZONE v_site_tz, 'YYYY-MM-DD')                              AS day,
      lower(split_part(regexp_replace(coalesce(ts.referrer, ''), '^[a-zA-Z]+://', ''), '/', 1)) AS referrer,
      coalesce(ts.utm_source, '')   AS utm_source,
      coalesce(ts.utm_medium, '')   AS utm_medium,
      coalesce(ts.utm_campaign, '') AS utm_campaign,
      ts.session_id,
      coalesce(ts.page_views, 0)       AS pv,
      coalesce(ts.duration_seconds, 0) AS dur
    FROM public.tracking_sessions ts
    WHERE ts.site_id = p_site_id
      AND ts.started_at >= p_from::timestamp AT TIME ZONE v_site_tz
      AND ts.started_at <  (p_to + 1)::timestamp AT TIME ZONE v_site_tz
      AND ((p_path IS NULL AND p_segment IS NULL) OR public.session_matches_filters(ts, p_path, p_segment))
      AND (
        ts.referrer   ILIKE '%facebook%'  OR ts.referrer   ILIKE '%instagram%' OR
        ts.referrer   ILIKE '%linkedin%'  OR ts.referrer   ILIKE '%twitter%'   OR
        ts.referrer   ILIKE '%tiktok%'    OR ts.referrer   ILIKE '%youtube%'   OR
        ts.referrer   ILIKE '%pinterest%' OR ts.referrer   ILIKE '%reddit%'    OR
        ts.referrer   ILIKE '%lnkd.in%'   OR ts.referrer   ILIKE '%t.co/%'     OR
        ts.referrer   ILIKE '%x.com%'     OR ts.referrer   ILIKE '%youtu.be%'  OR
        ts.referrer   ILIKE '%fb.com%'    OR ts.referrer   ILIKE '%redd.it%'   OR
        ts.referrer   ILIKE '%pin.it%'    OR
        ts.utm_source ILIKE '%facebook%'  OR ts.utm_source ILIKE '%instagram%' OR
        ts.utm_source ILIKE '%linkedin%'  OR ts.utm_source ILIKE '%twitter%'   OR
        ts.utm_source ILIKE '%tiktok%'    OR ts.utm_source ILIKE '%youtube%'   OR
        ts.utm_source ILIKE '%pinterest%' OR ts.utm_source ILIKE '%reddit%'    OR
        ts.utm_source ILIKE '%fb'         OR ts.utm_source ILIKE '%ig'         OR
        ts.utm_source = 'x'
      )
  ),
  agg AS (
    SELECT day, referrer, utm_source, utm_medium, utm_campaign,
           count(*)                            AS sessions,
           count(DISTINCT session_id)          AS unique_users,
           sum(pv)                             AS page_views,
           round(avg(dur), 1)                  AS avg_duration,
           count(*) FILTER (WHERE pv <= 1)     AS bounces
    FROM social
    GROUP BY day, referrer, utm_source, utm_medium, utm_campaign
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'day', day, 'referrer', referrer, 'utm_source', utm_source,
           'utm_medium', utm_medium, 'utm_campaign', utm_campaign,
           'sessions', sessions, 'unique_users', unique_users, 'page_views', page_views,
           'avg_duration', avg_duration, 'bounces', bounces
         ) ORDER BY day, sessions DESC), '[]'::jsonb)
  INTO v_result
  FROM agg;

  RETURN v_result;
END;
$$;

-- get_social_overview: from 20261117000002_social_overview.sql
CREATE OR REPLACE FUNCTION public.get_social_overview(
  p_site_id uuid,
  p_from    date,
  p_to      date,
  p_path    text DEFAULT NULL,
  p_segment jsonb DEFAULT NULL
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
  v_result jsonb;
  v_aggregate boolean;
  v_agg jsonb := NULL;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH s AS (
    SELECT ts.id, ts.session_id, ts.started_at,
           COALESCE(ts.page_views, 0) AS page_views,
           COALESCE(ts.duration_seconds, 0) AS duration_seconds,
           lower(nullif(btrim(ts.utm_source), '')) AS src,
           lower(nullif(btrim(ts.utm_medium), '')) AS medium,
           nullif(btrim(ts.utm_campaign), '') AS campaign,
           COALESCE(public.social_network(COALESCE(nullif(ts.referrer, ''), ts.referrer_url), ts.utm_source),
                    CASE WHEN public.is_social_medium(ts.utm_medium) THEN 'other' END) AS network
    FROM public.tracking_sessions ts
    WHERE ts.site_id = p_site_id
      AND ts.started_at >= p_from AND ts.started_at < p_to + 1
      AND ((p_path IS NULL AND p_segment IS NULL) OR public.session_matches_filters(ts, p_path, p_segment))
  ),
  social AS (
    SELECT * FROM s WHERE s.network IS NOT NULL
  ),
  conv AS (
    SELECT DISTINCT ce.session_id
    FROM public.conversion_events ce
    WHERE ce.site_id = p_site_id
      AND ce.created_at >= p_from AND ce.created_at < p_to + 2
      AND ce.session_id IN (SELECT id FROM social)
  ),
  pv AS (
    SELECT v.session_id, v.viewed_at,
           COALESCE(NULLIF(regexp_replace(regexp_replace(v.url, '^https?://[^/]+', ''), '[?#].*$', ''), ''), '/') AS path
    FROM public.page_views v
    WHERE v.site_id = p_site_id
      AND v.viewed_at >= p_from AND v.viewed_at < p_to + 2
      AND v.session_id IN (SELECT id FROM social)
  ),
  keyp AS (
    SELECT DISTINCT pv.session_id FROM pv WHERE public.key_page_category(pv.path) IS NOT NULL
  ),
  landing AS (
    SELECT DISTINCT ON (pv.session_id) pv.session_id, pv.path
    FROM pv
    ORDER BY pv.session_id, pv.viewed_at
  ),
  clickid AS (
    SELECT DISTINCT so.id
    FROM social so
    WHERE EXISTS (
      SELECT 1 FROM public.unified_visitors uv
      WHERE uv.site_id = p_site_id AND uv.first_session_id = so.session_id
        AND (uv.fbclid IS NOT NULL OR uv.ttclid IS NOT NULL OR uv.li_fat_id IS NOT NULL)
    ) OR EXISTS (
      SELECT 1 FROM public.visitor_session_links l
      JOIN public.unified_visitors uv ON uv.id = l.visitor_id
      WHERE l.site_id = p_site_id AND l.human_session_id = so.id
        AND (uv.fbclid IS NOT NULL OR uv.ttclid IS NOT NULL OR uv.li_fat_id IS NOT NULL)
    )
  ),
  enriched AS (
    SELECT so.*,
           (c.session_id IS NOT NULL) AS converted,
           (k.session_id IS NOT NULL) AS key_page,
           (ci.id IS NOT NULL) AS click_id,
           (so.duration_seconds >= 10 OR so.page_views >= 2 OR c.session_id IS NOT NULL) AS engaged,
           (public.is_paid_social_medium(so.medium) OR ci.id IS NOT NULL) AS paid,
           lp.path AS landing_path
    FROM social so
    LEFT JOIN conv c ON c.session_id = so.id
    LEFT JOIN keyp k ON k.session_id = so.id
    LEFT JOIN clickid ci ON ci.id = so.id
    LEFT JOIN landing lp ON lp.session_id = so.id
  ),
  net AS (
    SELECT e.network,
           count(*)::int AS sessions,
           sum(e.page_views)::int AS page_views,
           count(*) FILTER (WHERE e.engaged)::int AS engaged,
           count(*) FILTER (WHERE e.converted)::int AS conversions,
           count(*) FILTER (WHERE e.key_page)::int AS key_page_visits,
           count(*) FILTER (WHERE e.page_views <= 1)::int AS bounces,
           sum(e.duration_seconds)::bigint AS duration_sum,
           count(*) FILTER (WHERE e.paid)::int AS paid_sessions,
           count(*) FILTER (WHERE e.click_id)::int AS click_id_sessions,
           count(*) FILTER (WHERE e.src IS NOT NULL OR e.medium IS NOT NULL)::int AS tagged_sessions
    FROM enriched e
    GROUP BY e.network
  ),
  daily AS (
    SELECT (e.started_at AT TIME ZONE v_site_tz)::date AS day, e.network, count(*)::int AS sessions
    FROM enriched e
    GROUP BY 1, 2
  ),
  lp_ranked AS (
    SELECT x.network, x.path, x.sessions, x.engaged, x.conversions,
           row_number() OVER (PARTITION BY x.network ORDER BY x.sessions DESC, x.path) AS rn
    FROM (
      SELECT e.network, e.landing_path AS path, count(*)::int AS sessions,
             count(*) FILTER (WHERE e.engaged)::int AS engaged,
             count(*) FILTER (WHERE e.converted)::int AS conversions
      FROM enriched e
      WHERE e.landing_path IS NOT NULL
      GROUP BY e.network, e.landing_path
    ) x
  ),
  camp AS (
    SELECT e.network, e.src, e.medium, e.campaign,
           count(*)::int AS sessions,
           count(*) FILTER (WHERE e.engaged)::int AS engaged,
           count(*) FILTER (WHERE e.converted)::int AS conversions,
           bool_or(public.is_paid_social_medium(e.medium)) AS paid
    FROM enriched e
    WHERE e.campaign IS NOT NULL OR public.is_social_medium(e.medium) OR public.is_paid_social_medium(e.medium)
    GROUP BY e.network, e.src, e.medium, e.campaign
    ORDER BY sessions DESC, e.campaign NULLS LAST
    LIMIT 50
  )
  SELECT jsonb_build_object(
    'total_sessions', (SELECT count(*) FROM s),
    'social_sessions', (SELECT count(*) FROM social),
    'networks', COALESCE((SELECT jsonb_agg(to_jsonb(n) ORDER BY n.sessions DESC, n.network) FROM net n), '[]'::jsonb),
    'daily', COALESCE((SELECT jsonb_agg(jsonb_build_object('day', d.day, 'network', d.network, 'sessions', d.sessions) ORDER BY d.day, d.network) FROM daily d), '[]'::jsonb),
    'landing_pages', COALESCE((SELECT jsonb_agg(jsonb_build_object('network', l.network, 'path', l.path, 'sessions', l.sessions, 'engaged', l.engaged, 'conversions', l.conversions) ORDER BY l.network, l.rn) FROM lp_ranked l WHERE l.rn <= 5), '[]'::jsonb),
    'campaigns', COALESCE((SELECT jsonb_agg(jsonb_build_object('network', c.network, 'utm_source', c.src, 'utm_medium', c.medium, 'utm_campaign', c.campaign, 'sessions', c.sessions, 'engaged', c.engaged, 'conversions', c.conversions, 'paid', c.paid) ORDER BY c.sessions DESC) FROM camp c), '[]'::jsonb)
  ) INTO v_result;

  -- Consent-free aggregate counts (no per-visitor data). Not filterable by URL/segment.
  SELECT COALESCE(st.aggregate_measurement, false) INTO v_aggregate FROM public.sites st WHERE st.id = p_site_id;
  IF v_aggregate THEN
    WITH a AS (
      SELECT public.social_network(asd.referrer_domain, asd.utm_source) AS network,
             asd.utm_medium, asd.visits, asd.visitors, asd.engaged_visits
      FROM public.aggregate_sources_daily asd
      WHERE asd.site_id = p_site_id AND asd.day BETWEEN p_from AND p_to
    ),
    an AS (
      SELECT COALESCE(a.network, 'other') AS network,
             sum(a.visits)::bigint AS visits, sum(a.visitors)::bigint AS visitors,
             sum(a.engaged_visits)::bigint AS engaged_visits
      FROM a
      WHERE a.network IS NOT NULL OR public.is_social_medium(a.utm_medium)
      GROUP BY 1
    ),
    ac AS (
      SELECT COALESCE(public.social_network(acd.referrer_domain, acd.utm_source), 'other') AS network,
             sum(acd.conversions)::bigint AS conversions
      FROM public.aggregate_conversions_daily acd
      WHERE acd.site_id = p_site_id AND acd.day BETWEEN p_from AND p_to
        AND (public.social_network(acd.referrer_domain, acd.utm_source) IS NOT NULL OR public.is_social_medium(acd.utm_medium))
      GROUP BY 1
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'network', COALESCE(an.network, ac.network),
             'visits', COALESCE(an.visits, 0), 'visitors', COALESCE(an.visitors, 0),
             'engaged_visits', COALESCE(an.engaged_visits, 0), 'conversions', COALESCE(ac.conversions, 0))
           ORDER BY COALESCE(an.visits, 0) DESC, COALESCE(an.network, ac.network)), '[]'::jsonb)
      INTO v_agg
    FROM an FULL JOIN ac ON ac.network = an.network;
  END IF;

  RETURN v_result || jsonb_build_object('aggregate', jsonb_build_object('enabled', COALESCE(v_aggregate, false), 'networks', COALESCE(v_agg, '[]'::jsonb)));
END;
$$;

-- get_segment_stats: from 20261114000001_report_rpcs.sql
CREATE OR REPLACE FUNCTION public.get_segment_stats(
  p_site_id uuid, p_from date, p_to date,
  p_path    text DEFAULT NULL,
  p_segment jsonb DEFAULT NULL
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
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH sess AS (
    SELECT ts.id, coalesce(ts.device_type, 'unknown') AS device,
           CASE WHEN ts.referrer IS NULL OR ts.referrer IN ('', '(direct)') THEN 'direct' ELSE 'referred' END AS arrival,
           coalesce(ts.duration_seconds, 0) AS dur
    FROM public.tracking_sessions ts
    WHERE ts.site_id = p_site_id
      AND ts.started_at >= p_from AND ts.started_at < p_to + 1
      AND ((p_path IS NULL AND p_segment IS NULL) OR public.session_matches_filters(ts, p_path, p_segment))
  ),
  conv AS (
    SELECT ce.session_id, sum(coalesce(ce.event_value, 0)) AS value
    FROM public.conversion_events ce
    WHERE ce.site_id = p_site_id
      AND ce.created_at >= p_from AND ce.created_at < p_to + 1
      AND ce.session_id IS NOT NULL
    GROUP BY ce.session_id
  ),
  joined AS (
    SELECT s.*, c.session_id IS NOT NULL AS converted, coalesce(c.value, 0) AS value
    FROM sess s LEFT JOIN conv c ON c.session_id = s.id
  )
  SELECT jsonb_build_object(
    'total_sessions', (SELECT count(*) FROM joined),
    'devices', coalesce((SELECT jsonb_agg(row_to_json(d)::jsonb ORDER BY d.sessions DESC, d.key) FROM (
                 SELECT device AS key, count(*) AS sessions, count(*) FILTER (WHERE converted) AS converting_sessions,
                        sum(dur) AS duration_seconds, sum(value) AS conversion_value
                 FROM joined GROUP BY device) d), '[]'::jsonb),
    'arrivals', coalesce((SELECT jsonb_agg(row_to_json(a)::jsonb ORDER BY a.sessions DESC, a.key) FROM (
                 SELECT arrival AS key, count(*) AS sessions, count(*) FILTER (WHERE converted) AS converting_sessions,
                        sum(dur) AS duration_seconds, sum(value) AS conversion_value
                 FROM joined GROUP BY arrival) a), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

-- get_custom_dimension_breakdown: from 20261111000001_custom_dimensions.sql
CREATE OR REPLACE FUNCTION public.get_custom_dimension_breakdown(
  p_site_id uuid, p_key text, p_from date, p_to date, p_limit int DEFAULT 25
)
RETURNS TABLE (value text, events bigint, sessions bigint, is_other boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET "TimeZone" = 'UTC'
AS $$
DECLARE
  v_site_tz text := public.use_site_timezone(p_site_id);
  lim int := LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.custom_dimensions WHERE site_id = p_site_id AND key = p_key) THEN
    RAISE EXCEPTION 'dimension not registered' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH v AS (
    SELECT COALESCE(NULLIF(left(te.metadata->>p_key, 100), ''), '(empty)') AS val, te.session_id
    FROM public.tracking_events te
    WHERE te.site_id = p_site_id
      AND te.timestamp >= p_from AND te.timestamp < p_to + 1
      AND jsonb_typeof(te.metadata->p_key) IN ('string', 'number', 'boolean')
  ),
  g AS (
    SELECT v.val, count(*) AS ev, count(DISTINCT v.session_id) AS se FROM v GROUP BY v.val
  ),
  r AS (
    SELECT g.*, row_number() OVER (ORDER BY g.ev DESC, g.val) AS rn FROM g
  )
  SELECT r.val, r.ev, r.se, false FROM r WHERE r.rn <= lim
  UNION ALL
  SELECT '(other)', sum(r.ev)::bigint,
         (SELECT count(DISTINCT v.session_id) FROM v JOIN r r2 ON r2.val = v.val WHERE r2.rn > lim),
         true
  FROM r WHERE r.rn > lim
  HAVING count(*) > 0
  ORDER BY 4, 2 DESC, 1;
END;
$$;

-- get_event_property_keys: from 20261111000001_custom_dimensions.sql
CREATE OR REPLACE FUNCTION public.get_event_property_keys(p_site_id uuid, p_from date, p_to date)
RETURNS TABLE (key text, events bigint, registered boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET "TimeZone" = 'UTC'
AS $$
DECLARE
  v_site_tz text := public.use_site_timezone(p_site_id);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT kv.key, count(*) AS events,
         EXISTS (SELECT 1 FROM public.custom_dimensions cd WHERE cd.site_id = p_site_id AND cd.key = kv.key)
  FROM public.tracking_events te,
       LATERAL jsonb_each(CASE WHEN jsonb_typeof(te.metadata) = 'object' THEN te.metadata ELSE '{}'::jsonb END) kv
  WHERE te.site_id = p_site_id
    AND te.timestamp >= p_from AND te.timestamp < p_to + 1
    AND jsonb_typeof(kv.value) IN ('string', 'number', 'boolean')
    AND kv.key ~ '^[A-Za-z_][A-Za-z0-9_]{0,39}$'
    AND NOT public._is_reserved_event_key(kv.key)
  GROUP BY kv.key
  ORDER BY events DESC, kv.key
  LIMIT 50;
END;
$$;

-- get_cookiefree_summary: from 20261117000001_cookiefree_summary.sql
CREATE OR REPLACE FUNCTION public.get_cookiefree_summary(p_site_id uuid, p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET "TimeZone" = 'UTC'
AS $$
DECLARE
  v_site_tz text := public.use_site_timezone(p_site_id);
  v_sessions jsonb;
  v_pages    jsonb;
  v_banner   jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  -- Sessions: totals, duration (capped at 2 h like get_analytics_summary), bounce,
  -- device/browser/OS and referral source buckets.
  WITH s AS (
    SELECT ts.session_id, ts.duration_seconds, ts.page_views,
           coalesce(nullif(ts.device_type, ''), 'unknown') AS device,
           coalesce(nullif(ts.browser, ''), 'unknown')     AS browser,
           coalesce(nullif(ts.os, ''), 'unknown')          AS os,
           CASE
             WHEN coalesce(ts.referrer, '') = ''       THEN 'Direct'
             WHEN ts.referrer LIKE '%google%'          THEN 'Google'
             WHEN ts.referrer LIKE '%bing%'            THEN 'Bing'
             WHEN ts.referrer LIKE '%facebook%'        THEN 'Facebook'
             WHEN ts.referrer LIKE '%linkedin%'        THEN 'LinkedIn'
             WHEN ts.referrer LIKE '%twitter%' OR ts.referrer LIKE '%x.com%' THEN 'Twitter/X'
             ELSE 'Other'
           END AS source
    FROM public.tracking_sessions ts
    WHERE ts.site_id = p_site_id
      AND ts.started_at >= p_from AND ts.started_at < p_to + 1
  )
  SELECT jsonb_build_object(
    'sessions',           (SELECT count(*) FROM s),
    'unique_visitors',    (SELECT count(DISTINCT session_id) FROM s),
    'bounces',            (SELECT count(*) FROM s WHERE page_views = 1),
    'duration_sessions',  (SELECT count(*) FROM s WHERE duration_seconds > 0),
    'duration_sum',       (SELECT coalesce(sum(least(duration_seconds, 7200)), 0) FROM s WHERE duration_seconds > 0),
    'devices',  coalesce((SELECT jsonb_object_agg(device, n)  FROM (SELECT device,  count(*) AS n FROM s GROUP BY device)  d), '{}'::jsonb),
    'browsers', coalesce((SELECT jsonb_object_agg(browser, n) FROM (SELECT browser, count(*) AS n FROM s GROUP BY browser) b), '{}'::jsonb),
    'os',       coalesce((SELECT jsonb_object_agg(os, n)      FROM (SELECT os,      count(*) AS n FROM s GROUP BY os)      o), '{}'::jsonb),
    'sources',  coalesce((SELECT jsonb_object_agg(source, n)  FROM (SELECT source,  count(*) AS n FROM s GROUP BY source)  r), '{}'::jsonb)
  ) INTO v_sessions;

  -- Page views: total and top 10 pages. URLs are grouped without query string or fragment
  -- (utm variants are one page). Time on page is derived from the next view in the same
  -- session (page_views.time_on_page is not written by the current ingest), capped at 30 min;
  -- the last view of a session has no successor and gives no sample.
  WITH pv AS (
    SELECT v.session_id, v.viewed_at, v.title,
           regexp_replace(v.url, '[?#].*$', '') AS url
    FROM public.page_views v
    WHERE v.site_id = p_site_id
      AND v.viewed_at >= p_from AND v.viewed_at < p_to + 1
  ),
  timed AS (
    SELECT pv.*,
           extract(epoch FROM lead(pv.viewed_at) OVER (PARTITION BY pv.session_id ORDER BY pv.viewed_at) - pv.viewed_at) AS gap
    FROM pv
  ),
  pages AS (
    SELECT t.url,
           count(*) AS views,
           (array_agg(t.title ORDER BY t.viewed_at) FILTER (WHERE coalesce(t.title, '') <> ''))[1] AS title,
           round(avg(t.gap) FILTER (WHERE t.gap > 0 AND t.gap <= 1800))::int AS avg_time
    FROM timed t
    GROUP BY t.url
    ORDER BY views DESC, t.url
    LIMIT 10
  )
  SELECT jsonb_build_object(
    'page_views', (SELECT count(*) FROM pv),
    'top_pages',  coalesce((SELECT jsonb_agg(jsonb_build_object('url', url, 'views', views, 'title', title, 'avgTime', coalesce(avg_time, 0))
                                             ORDER BY views DESC, url) FROM pages), '[]'::jsonb)
  ) INTO v_pages;

  -- Banner answers. "Accepted all" / "rejected all" follow the JS truthiness the Edge
  -- Function used; analytics_granted is strictly analytics = true (src/lib/consentAcceptance.ts).
  WITH c AS (
    SELECT coalesce(cc.consent_types->'analytics'   NOT IN ('false'::jsonb, '0'::jsonb, '""'::jsonb, 'null'::jsonb), false) AS a,
           coalesce(cc.consent_types->'marketing'   NOT IN ('false'::jsonb, '0'::jsonb, '""'::jsonb, 'null'::jsonb), false) AS m,
           coalesce(cc.consent_types->'preferences' NOT IN ('false'::jsonb, '0'::jsonb, '""'::jsonb, 'null'::jsonb), false) AS p,
           coalesce(cc.consent_types->'analytics' = 'true'::jsonb, false) AS analytics_true
    FROM public.cookie_consents cc
    WHERE cc.site_id = p_site_id
      AND cc.created_at >= p_from AND cc.created_at < p_to + 1
  )
  SELECT jsonb_build_object(
    'banner_views',      count(*),
    'accepted_all',      count(*) FILTER (WHERE a AND m AND p),
    'rejected_all',      count(*) FILTER (WHERE NOT a AND NOT m AND NOT p),
    'selective',         count(*) FILTER (WHERE (a OR m OR p) AND NOT (a AND m AND p)),
    'analytics_granted', count(*) FILTER (WHERE analytics_true)
  ) INTO v_banner
  FROM c;

  RETURN v_sessions || v_pages || v_banner;
END;
$$;

-- get_attribution_gap: from 20261119000001_filters_key_tabs.sql
CREATE OR REPLACE FUNCTION public.get_attribution_gap(
  p_site_id uuid, p_from date, p_to date,
  p_path    text DEFAULT NULL,
  p_segment jsonb DEFAULT NULL
)
RETURNS TABLE (
  cortiq_conversions bigint,
  hubspot_mqls       bigint,
  pending_upload     bigint,
  uploaded           bigint,
  classified_count   bigint,
  unclassified_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET "TimeZone" = 'UTC'
AS $$
DECLARE
  v_site_tz text := public.use_site_timezone(p_site_id);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT
    count(*)::bigint,
    count(*) FILTER (WHERE ce.lead_quality IN ('Priority', 'Qualified'))::bigint,
    count(*) FILTER (WHERE ce.upload_status = 'pending')::bigint,
    count(*) FILTER (WHERE ce.upload_status = 'uploaded')::bigint,
    count(*) FILTER (WHERE ce.lead_quality IS NOT NULL)::bigint,
    count(*) FILTER (WHERE ce.lead_quality IS NULL)::bigint
  FROM public.conversion_events ce
  WHERE ce.site_id = p_site_id
    AND ce.created_at >= p_from AND ce.created_at < p_to + 1
    AND ((p_path IS NULL AND p_segment IS NULL) OR EXISTS (
      SELECT 1 FROM public.tracking_sessions ts
      WHERE ts.id = ce.session_id AND public.session_matches_filters(ts, p_path, p_segment)));
END;
$$;

-- get_form_stats: from 20261123000001_filters_remaining_tabs.sql
CREATE OR REPLACE FUNCTION public.get_form_stats(
  p_site_id uuid, p_from date, p_to date,
  p_path    text DEFAULT NULL,
  p_segment jsonb DEFAULT NULL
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
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH fs AS (
    SELECT f.form_id, f.form_type, f.completed_at, f.abandoned_at, f.completion_time
    FROM public.form_sessions f
    WHERE f.site_id = p_site_id
      AND f.started_at >= p_from AND f.started_at < p_to + 1
      AND ((p_path IS NULL AND p_segment IS NULL) OR EXISTS (
        SELECT 1 FROM public.tracking_sessions ts
        WHERE ts.id = (
            SELECT v.id FROM public.tracking_sessions v
            WHERE v.site_id = p_site_id AND v.session_id = f.session_id
              AND v.started_at <= coalesce(f.completed_at, f.abandoned_at, f.started_at)
            ORDER BY v.started_at DESC
            LIMIT 1)
          AND public.session_matches_filters(ts, p_path, p_segment)))
  ),
  per_form AS (
    SELECT fs.form_id,
           max(fs.form_type) AS form_type,
           count(*) AS starts,
           count(*) FILTER (WHERE fs.completed_at IS NOT NULL) AS completions,
           count(*) FILTER (WHERE fs.abandoned_at IS NOT NULL AND fs.completed_at IS NULL) AS abandons,
           coalesce(round(avg(fs.completion_time) FILTER (WHERE fs.completed_at IS NOT NULL)), 0)::int AS avg_time
    FROM fs
    GROUP BY fs.form_id
  )
  SELECT jsonb_build_object(
    'total_starts',        (SELECT count(*) FROM fs),
    'total_completions',   (SELECT count(*) FILTER (WHERE completed_at IS NOT NULL) FROM fs),
    'total_abandons',      (SELECT count(*) FILTER (WHERE abandoned_at IS NOT NULL AND completed_at IS NULL) FROM fs),
    'avg_completion_time', (SELECT coalesce(round(avg(completion_time) FILTER (WHERE completed_at IS NOT NULL)), 0)::int FROM fs),
    'forms', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'form_id', p.form_id,
               'form_name', fa.form_name,
               'form_type', coalesce(fa.form_type, p.form_type),
               'starts', p.starts,
               'completions', p.completions,
               'abandons', p.abandons,
               'avg_completion_time', p.avg_time,
               'conversion_rate', CASE WHEN p.starts > 0 THEN round(p.completions * 100.0 / p.starts, 1) ELSE 0 END)
             ORDER BY p.starts DESC, p.form_id)
      FROM per_form p
      LEFT JOIN LATERAL (
        SELECT a.form_name, a.form_type FROM public.form_analytics a
        WHERE a.site_id = p_site_id AND a.form_id = p.form_id
        ORDER BY a.updated_at DESC
        LIMIT 1
      ) fa ON true), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

-- get_kpi_monthly: from 20261123000001_filters_remaining_tabs.sql
CREATE OR REPLACE FUNCTION public.get_kpi_monthly(
  p_site_id uuid, p_from date, p_to date,
  p_path    text DEFAULT NULL,
  p_segment jsonb DEFAULT NULL
)
RETURNS TABLE (
  month        text,
  sessions     bigint,
  unique_users bigint,
  page_views   bigint,
  avg_duration numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET "TimeZone" = 'UTC'
AS $$
DECLARE
  v_site_tz text := public.use_site_timezone(p_site_id);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT
    to_char(ts.started_at AT TIME ZONE v_site_tz, 'YYYY-MM') AS month,
    count(*)                                            AS sessions,
    count(DISTINCT ts.session_id)                       AS unique_users,
    coalesce(sum(ts.page_views), 0)::bigint             AS page_views,
    coalesce(avg(ts.duration_seconds), 0)::numeric      AS avg_duration
  FROM public.tracking_sessions ts
  WHERE ts.site_id = p_site_id
    AND ts.started_at >= p_from::timestamp AT TIME ZONE v_site_tz
    AND ts.started_at <  (p_to + 1)::timestamp AT TIME ZONE v_site_tz
    AND ((p_path IS NULL AND p_segment IS NULL) OR public.session_matches_filters(ts, p_path, p_segment))
  GROUP BY 1
  ORDER BY 1;
END;
$$;

-- get_paid_ads_summary: from 20261123000001_filters_remaining_tabs.sql
CREATE OR REPLACE FUNCTION public.get_paid_ads_summary(
  p_site_id uuid, p_from date, p_to date,
  p_path    text DEFAULT NULL,
  p_segment jsonb DEFAULT NULL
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
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH s AS (
    SELECT ts.id,
           coalesce(NULLIF(ts.utm_campaign, ''), 'Unknown Campaign') AS campaign,
           coalesce(NULLIF(ts.utm_source, ''), 'Unknown') AS source,
           lower(ts.utm_medium) AS medium,
           ts.started_at,
           coalesce(ts.duration_seconds, 0) AS dur,
           coalesce(ts.page_views, 0) AS pv,
           CASE WHEN ts.device_type IN ('mobile', 'tablet') THEN ts.device_type ELSE 'desktop' END AS device
    FROM public.tracking_sessions ts
    WHERE ts.site_id = p_site_id
      AND ts.started_at >= p_from AND ts.started_at < p_to + 1
      AND lower(ts.utm_medium) IN ('cpc', 'ppc', 'paid-social', 'display', 'paid')
      AND ((p_path IS NULL AND p_segment IS NULL) OR public.session_matches_filters(ts, p_path, p_segment))
  ),
  conv AS (
    SELECT ce.session_id, count(*) AS n, coalesce(sum(ce.event_value), 0) AS value
    FROM public.conversion_events ce
    WHERE ce.site_id = p_site_id AND ce.session_id IN (SELECT id FROM s)
    GROUP BY ce.session_id
  ),
  j AS (
    SELECT s.*, coalesce(c.n, 0) AS conversions, coalesce(c.value, 0) AS revenue
    FROM s LEFT JOIN conv c ON c.session_id = s.id
  ),
  camp AS (
    SELECT campaign,
           (array_agg(source ORDER BY started_at))[1] AS source,
           (array_agg(medium ORDER BY started_at))[1] AS medium,
           count(*) AS sessions, sum(pv) AS page_views, sum(conversions) AS conversions,
           sum(revenue) AS revenue, sum(dur) AS dur,
           count(*) FILTER (WHERE device = 'desktop') AS desktop,
           count(*) FILTER (WHERE device = 'mobile') AS mobile,
           count(*) FILTER (WHERE device = 'tablet') AS tablet
    FROM j GROUP BY campaign
  )
  SELECT jsonb_build_object(
    'summary', (SELECT jsonb_build_object(
        'totalSessions', count(*),
        'totalPageViews', coalesce(sum(pv), 0),
        'totalConversions', coalesce(sum(conversions), 0),
        'totalRevenue', coalesce(sum(revenue), 0),
        'avgDuration', CASE WHEN count(*) > 0 THEN sum(dur)::numeric / count(*) ELSE 0 END,
        'conversionRate', CASE WHEN count(*) > 0 THEN sum(conversions) * 100.0 / count(*) ELSE 0 END)
      FROM j),
    'campaigns', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'campaign', campaign, 'source', source, 'medium', medium,
        'sessions', sessions, 'pageViews', page_views, 'conversions', conversions, 'revenue', revenue,
        'avgDuration', dur::numeric / sessions,
        'conversionRate', conversions * 100.0 / sessions,
        'revenuePerSession', revenue / sessions,
        'devices', jsonb_build_object('desktop', desktop, 'mobile', mobile, 'tablet', tablet))
      ORDER BY sessions DESC, campaign) FROM camp), '[]'::jsonb),
    'sources', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'source', key, 'sessions', sessions, 'conversions', conversions, 'revenue', revenue)
      ORDER BY sessions DESC, key) FROM (
        SELECT source || '/' || medium AS key, count(*) AS sessions,
               sum(conversions) AS conversions, sum(revenue) AS revenue
        FROM j GROUP BY 1) x), '[]'::jsonb),
    'monthly', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'month', month, 'sessions', sessions, 'conversions', conversions, 'revenue', revenue)
      ORDER BY month) FROM (
        SELECT to_char(started_at AT TIME ZONE v_site_tz, 'YYYY-MM') AS month, count(*) AS sessions,
               sum(conversions) AS conversions, sum(revenue) AS revenue
        FROM j GROUP BY 1) m), '[]'::jsonb),
    'rawSessions', (SELECT count(*) FROM j)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

-- get_data_coverage: from 20261124000002_data_coverage.sql
CREATE OR REPLACE FUNCTION public.get_data_coverage(p_site_id uuid, p_from date, p_to date, p_min_gap int DEFAULT 3)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET "TimeZone" = 'UTC'
AS $$
DECLARE
  v_site_tz text := public.use_site_timezone(p_site_id);
  v_min_gap int := LEAST(GREATEST(COALESCE(p_min_gap, 3), 1), 366);
  v_before  boolean;
  v_after   boolean;
  v_result  jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  v_before := EXISTS (SELECT 1 FROM public.page_views v
                      WHERE v.site_id = p_site_id AND v.viewed_at < p_from::timestamp AT TIME ZONE v_site_tz);
  v_after  := EXISTS (SELECT 1 FROM public.page_views v
                      WHERE v.site_id = p_site_id AND v.viewed_at >= (p_to + 1)::timestamp AT TIME ZONE v_site_tz);

  WITH days AS (
    SELECT d::date AS day FROM generate_series(p_from, p_to, interval '1 day') AS d
  ),
  counts AS (
    SELECT (v.viewed_at AT TIME ZONE v_site_tz)::date AS day, count(*)::bigint AS n
    FROM public.page_views v
    WHERE v.site_id = p_site_id
      AND v.viewed_at >= p_from::timestamp AT TIME ZONE v_site_tz
      AND v.viewed_at <  (p_to + 1)::timestamp AT TIME ZONE v_site_tz
    GROUP BY 1
  ),
  series AS (
    SELECT d.day, COALESCE(c.n, 0) AS n FROM days d LEFT JOIN counts c USING (day)
  ),
  bounds AS (
    SELECT min(day) FILTER (WHERE n > 0) AS first_day,
           max(day) FILTER (WHERE n > 0) AS last_day,
           count(*) FILTER (WHERE n > 0) AS days_with_data
    FROM series
  ),
  -- Islands of empty days: consecutive dates share day - row_number.
  empty_runs AS (
    SELECT min(day) AS gap_from, max(day) AS gap_to, count(*)::int AS days
    FROM (SELECT day, day - (row_number() OVER (ORDER BY day))::int AS grp FROM series WHERE n = 0) e
    GROUP BY grp
  ),
  gaps AS (
    SELECT r.* FROM empty_runs r, bounds b
    WHERE r.days >= v_min_gap
      AND (
        -- Between two days with data inside the range.
        (r.gap_from > b.first_day AND r.gap_to < b.last_day)
        -- At the start of the range, with page views before it.
        OR (r.gap_from = p_from AND v_before AND (b.last_day IS NOT NULL OR v_after))
        -- At the end of the range, with page views after it.
        OR (r.gap_to = p_to AND v_after AND (b.first_day IS NOT NULL OR v_before))
      )
  )
  SELECT jsonb_build_object(
    'first_day',      b.first_day,
    'last_day',       b.last_day,
    'days_with_data', b.days_with_data,
    'days_in_range',  p_to - p_from + 1,
    'data_before',    v_before,
    'data_after',     v_after,
    'gaps', COALESCE((SELECT jsonb_agg(jsonb_build_object('from', g.gap_from, 'to', g.gap_to, 'days', g.days)
                                       ORDER BY g.gap_from) FROM gaps g), '[]'::jsonb)
  ) INTO v_result
  FROM bounds b;

  RETURN v_result;
END;
$$;

-- get_ai_influence: from 20261127000001_ai_influence.sql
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
    SELECT ce.created_at, public.url_path_key(pv.url) AS path
    FROM public.conversion_events ce
    LEFT JOIN public.page_views pv ON pv.id = ce.page_view_id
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

-- get_ai_bot_tracking: from 20261212000001_ai_bot_citation_crawlers.sql
CREATE OR REPLACE FUNCTION public.get_ai_bot_tracking(p_site_id uuid, p_from date, p_to date, p_path text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET "TimeZone" = 'UTC'
AS $$
DECLARE
  v_site_tz text := public.use_site_timezone(p_site_id);
  v_start           timestamptz;
  v_end             timestamptz;
  v_like            text := CASE WHEN p_path IS NULL THEN NULL ELSE public.path_like_prefix(p_path) END;
  total             bigint;
  citation_requests bigint;
  training          bigint;
  bot_breakdown     jsonb;
  daily             jsonb;
  top_urls          jsonb;
  -- mirrors ASSET_URL_RE in useAIBotTracking.tsx
  asset_re constant text := '(?i)\.(css|js|mjs|png|jpg|jpeg|gif|webp|svg|ico|woff2?|ttf|eot|otf|json|xml|txt|pdf|map)(\?|$)';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;
  v_start := p_from::timestamp AT TIME ZONE v_site_tz;
  v_end   := (p_to + 1)::timestamp AT TIME ZONE v_site_tz;

  SELECT count(*),
         count(*) FILTER (WHERE t.request_type = 'training'),
         count(*) FILTER (WHERE t.request_type = 'citation' AND t.bot_category = 'citation')
    INTO total, training, citation_requests
    FROM public.ai_bot_traffic t
    WHERE t.site_id = p_site_id AND t.detected_at >= v_start AND t.detected_at < v_end
      AND (v_like IS NULL OR regexp_replace(coalesce(t.url, ''), '^https?://[^/]+', '') LIKE v_like);

  SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY b.count DESC), '[]'::jsonb) INTO bot_breakdown
  FROM (
    SELECT
      coalesce(t.bot_name, t.bot_type) AS name,
      count(*)                         AS count,
      (array_agg(t.request_type ORDER BY t.detected_at DESC))[1] AS category,
      CASE WHEN total > 0 THEN count(*)::float * 100 / total ELSE 0 END AS percentage
    FROM public.ai_bot_traffic t
    WHERE t.site_id = p_site_id AND t.detected_at >= v_start AND t.detected_at < v_end
      AND (v_like IS NULL OR regexp_replace(coalesce(t.url, ''), '^https?://[^/]+', '') LIKE v_like)
    GROUP BY coalesce(t.bot_name, t.bot_type)
  ) b;

  SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.date), '[]'::jsonb) INTO daily
  FROM (
    SELECT to_char(t.detected_at AT TIME ZONE v_site_tz, 'YYYY-MM-DD') AS date, count(*) AS traffic
    FROM public.ai_bot_traffic t
    WHERE t.site_id = p_site_id AND t.detected_at >= v_start AND t.detected_at < v_end
      AND (v_like IS NULL OR regexp_replace(coalesce(t.url, ''), '^https?://[^/]+', '') LIKE v_like)
    GROUP BY 1
  ) d;

  SELECT coalesce(jsonb_agg(to_jsonb(u) ORDER BY u.visits DESC), '[]'::jsonb) INTO top_urls
  FROM (
    SELECT t.url, count(*) AS visits
    FROM public.ai_bot_traffic t
    WHERE t.site_id = p_site_id AND t.detected_at >= v_start AND t.detected_at < v_end
      AND t.url IS NOT NULL AND t.url !~ asset_re
      AND (v_like IS NULL OR regexp_replace(t.url, '^https?://[^/]+', '') LIKE v_like)
    GROUP BY t.url
    ORDER BY count(*) DESC
    LIMIT 10
  ) u;

  RETURN jsonb_build_object(
    'totalTraffic',     total,
    'citationRequests', citation_requests,
    'trainingCrawlers', training,
    'botBreakdown',     bot_breakdown,
    'dailyTrend',       daily,
    'topUrls',          top_urls
  );
END;
$$;

-- get_reported_channel: from 20261210000001_reported_channel.sql
CREATE OR REPLACE FUNCTION public.get_reported_channel(p_site_id uuid, p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET "TimeZone" = 'UTC'
AS $$
DECLARE
  v_site_tz text := public.use_site_timezone(p_site_id);
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;
  IF p_to - p_from < 6 THEN
    RAISE EXCEPTION 'range must be at least 7 days' USING ERRCODE = '22023';
  END IF;

  WITH conv AS (
    SELECT coalesce(ce.session_id::text, r.conversion_id::text) AS answer_key,
           r.channel AS reported,
           CASE WHEN t.id IS NULL THEN 'unknown'
                ELSE public.observed_channel(coalesce(nullif(t.referrer, ''), t.referrer_url), t.utm_source, t.utm_medium,
                                             (SELECT domain FROM public.sites WHERE id = p_site_id)) END AS observed
    FROM public.conversion_events ce
    LEFT JOIN public.conversion_reported_channel r ON r.conversion_id = ce.id
    LEFT JOIN public.tracking_sessions t ON t.id = ce.session_id AND t.site_id = ce.site_id
    WHERE ce.site_id = p_site_id
      AND ce.created_at >= p_from AND ce.created_at < p_to + 1
  ),
  answers AS (
    SELECT reported, min(observed) AS observed FROM conv WHERE reported IS NOT NULL GROUP BY answer_key, reported
  ),
  cell_counts AS (
    SELECT reported, observed, n,
           count(*) FILTER (WHERE n BETWEEN 1 AND 4) OVER (PARTITION BY reported) AS small_in_group,
           row_number() OVER (PARTITION BY reported, n BETWEEN 1 AND 4 ORDER BY n, observed) AS rank_in_part
    FROM (SELECT reported, observed, count(*) AS n FROM answers GROUP BY 1, 2) c
  ),
  cells AS (
    SELECT reported, observed, n, small_in_group = 1 AND n > 4 AND rank_in_part = 1 AS hidden FROM cell_counts
  ),
  rep_counts AS (
    SELECT reported, n,
           count(*) FILTER (WHERE n BETWEEN 1 AND 4) OVER () AS small_in_group,
           row_number() OVER (PARTITION BY n BETWEEN 1 AND 4 ORDER BY n, reported) AS rank_in_part
    FROM (SELECT reported, count(*) AS n FROM answers GROUP BY 1) c
  ),
  rep AS (
    SELECT reported, n, small_in_group = 1 AND n > 4 AND rank_in_part = 1 AS hidden FROM rep_counts
  )
  SELECT jsonb_build_object(
    'conversions', public.reported_channel_total((SELECT count(*) FROM conv)),
    'answered', public.reported_channel_total((SELECT count(*) FROM answers)),
    'matched', public.reported_channel_total((SELECT count(*) FROM answers WHERE reported = observed)),
    -- Shown counts first (largest first), then hidden ones by name: the order never ranks a hidden count.
    'reported', coalesce((SELECT jsonb_agg(jsonb_build_object('channel', reported) || public.reported_channel_count(n, hidden)
                                           ORDER BY CASE WHEN hidden OR n < 5 THEN 0 ELSE n END DESC, reported) FROM rep), '[]'::jsonb),
    'cells', coalesce((SELECT jsonb_agg(jsonb_build_object('reported', reported, 'observed', observed)
                                        || public.reported_channel_count(n, hidden)
                                        ORDER BY CASE WHEN hidden OR n < 5 THEN 0 ELSE n END DESC, reported, observed)
                       FROM cells), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

-- consent_acceptance_by_country_lang: from 20261207000005_coverage_by_country.sql. LANGUAGE sql, so
-- written by hand: the date bounds become the site's local midnights.
CREATE OR REPLACE FUNCTION public.consent_acceptance_by_country_lang(p_site_id uuid, p_from date, p_to date)
RETURNS TABLE(country text, banner_lang text, answers bigint, analytics_accepted bigint, marketing_accepted bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH z AS (SELECT public.site_tz(p_site_id) AS tz)
  SELECT CASE WHEN c.geo_source = 'ip' AND c.geo_country ~ '^[A-Z]{2}$' THEN c.geo_country ELSE '' END AS country,
         coalesce(c.banner_lang, '') AS banner_lang,
         count(*)::bigint,
         count(*) FILTER (WHERE c.consent_types -> 'analytics' = 'true'::jsonb)::bigint,
         count(*) FILTER (WHERE c.consent_types -> 'marketing' = 'true'::jsonb)::bigint
    FROM public.cookie_consents c, z
   WHERE c.site_id = p_site_id
     AND c.created_at >= (p_from::timestamp AT TIME ZONE z.tz)
     AND c.created_at <  ((p_to + 1)::timestamp AT TIME ZONE z.tz)
   GROUP BY 1, 2;
$$;
