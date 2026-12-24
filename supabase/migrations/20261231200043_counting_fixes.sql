-- Counting fixes.
-- get_paid_ads_summary: also counts paid_social, paid_search and their spellings (src/lib/paidMediums.ts).
-- get_cookiefree_summary: a source is matched on the referrer's host. '%x.com%' counted netflix.com as Twitter/X.
-- weekly_report_settings.alert_emails: alert emails are the owner's choice, off by default.
-- replace_gsc_data: one transaction, so a failed insert no longer leaves the period empty.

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
      AND lower(ts.utm_medium) IN ('cpc', 'ppc', 'paid', 'paid-social', 'paid_social', 'paidsocial', 'paid-search', 'paid_search', 'paidsearch', 'display')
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
             WHEN coalesce(ts.referrer, '') = ''                  THEN 'Direct'
             WHEN r.host ~ '(^|\.)google\.'                       THEN 'Google'
             WHEN r.host ~ '(^|\.)bing\.com$'                     THEN 'Bing'
             WHEN r.host ~ '(^|\.)(facebook\.|fb\.(com|me)$)'     THEN 'Facebook'
             WHEN r.host ~ '(^|\.)(linkedin\.|lnkd\.in$)'         THEN 'LinkedIn'
             WHEN r.host ~ '(^|\.)(twitter\.|x\.com$|t\.co$)'     THEN 'Twitter/X'
             ELSE 'Other'
           END AS source
    FROM public.tracking_sessions ts
    CROSS JOIN LATERAL (SELECT lower(substring(ts.referrer FROM '^(?:[A-Za-z][A-Za-z0-9+.-]*://)?([^/:?#]+)')) AS host) r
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

CREATE OR REPLACE FUNCTION public.replace_gsc_data(p_site_id uuid, p_from date, p_to date, p_rows jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  -- Two syncs of the same site and period wait for each other instead of storing the rows twice.
  PERFORM pg_advisory_xact_lock(hashtextextended('gsc:' || p_site_id || p_from || p_to, 0));
  DELETE FROM public.gsc_data WHERE site_id = p_site_id AND period_start = p_from AND period_end = p_to;
  INSERT INTO public.gsc_data (site_id, period_start, period_end, dimension, value, clicks, impressions, ctr, position)
  SELECT p_site_id, p_from, p_to, r.dimension, r.value, r.clicks, r.impressions, r.ctr, r.position
  FROM jsonb_to_recordset(p_rows) AS r(dimension text, value text, clicks integer, impressions integer, ctr numeric, position numeric);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.replace_gsc_data(uuid, date, date, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_gsc_data(uuid, date, date, jsonb) TO service_role;

ALTER TABLE public.weekly_report_settings ADD COLUMN IF NOT EXISTS alert_emails boolean NOT NULL DEFAULT false;
GRANT INSERT (alert_emails), UPDATE (alert_emails) ON public.weekly_report_settings TO authenticated;
