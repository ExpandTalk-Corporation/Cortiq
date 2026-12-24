-- One rule for "social": public.social_network() on the referrer's host, or a social utm_medium.
-- The segment and get_social_daily matched '%x.com%' and '%t.co/%' anywhere in the referrer, so netflix.com and
-- yandex.com counted as X. get_social_overview (the Social tab) already used social_network().
-- social_network() now also knows the Android apps (android-app://com.linkedin.android/), which the old patterns
-- happened to catch and the Social tab missed. Mirrors src/lib/socialNetworks.ts.

CREATE OR REPLACE FUNCTION public.social_network(p_host text, p_utm_source text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  WITH n AS (
    SELECT lower(btrim(coalesce(p_utm_source, ''))) AS src,
           regexp_replace(split_part(split_part(split_part(regexp_replace(lower(btrim(coalesce(p_host, ''))), '^[a-z][a-z0-9+.-]*://', ''), '/', 1), '?', 1), ':', 1), '^(www|m|mobile|l|lm)\.', '') AS host
  )
  SELECT CASE
    WHEN src IN ('facebook', 'facebook.com', 'fb', 'meta') THEN 'facebook'
    WHEN src IN ('instagram', 'instagram.com', 'ig') THEN 'instagram'
    WHEN src IN ('linkedin', 'linkedin.com', 'lnkd', 'lnkd.in', 'li') THEN 'linkedin'
    WHEN src IN ('twitter', 'twitter.com', 'x', 'x.com', 't.co', 'tw') THEN 'x'
    WHEN src IN ('tiktok', 'tiktok.com', 'tt') THEN 'tiktok'
    WHEN src IN ('youtube', 'youtube.com', 'yt') THEN 'youtube'
    WHEN src IN ('pinterest', 'pinterest.com', 'pin') THEN 'pinterest'
    WHEN src IN ('reddit', 'reddit.com') THEN 'reddit'
    WHEN src IN ('threads', 'threads.net', 'threads.com') THEN 'threads'
    WHEN src IN ('bluesky', 'bsky', 'bsky.app') THEN 'bluesky'
    WHEN src IN ('mastodon') THEN 'mastodon'
    WHEN src IN ('snapchat', 'snapchat.com', 'snap') THEN 'snapchat'
    WHEN host ~ '(^|\.)(facebook\.com|fb\.com|fb\.me|com\.facebook\.(katana|lite))$' THEN 'facebook'
    WHEN host ~ '(^|\.)(instagram\.com|com\.instagram\.android)$' THEN 'instagram'
    WHEN host ~ '(^|\.)(linkedin\.com|lnkd\.in|com\.linkedin\.android)$' THEN 'linkedin'
    WHEN host ~ '(^|\.)(twitter\.com|x\.com|t\.co|com\.twitter\.android)$' THEN 'x'
    WHEN host ~ '(^|\.)(tiktok\.com|com\.zhiliaoapp\.musically)$' THEN 'tiktok'
    WHEN host ~ '(^|\.)(youtube\.com|youtu\.be|com\.google\.android\.youtube)$' THEN 'youtube'
    WHEN host ~ '(^|\.)(pinterest\.[a-z.]+|pin\.it|com\.pinterest)$' THEN 'pinterest'
    WHEN host ~ '(^|\.)(reddit\.com|redd\.it|com\.reddit\.frontpage)$' THEN 'reddit'
    WHEN host ~ '(^|\.)(threads\.net|threads\.com|com\.instagram\.barcelona)$' THEN 'threads'
    WHEN host ~ '(^|\.)(bsky\.app|bsky\.social)$' THEN 'bluesky'
    WHEN host ~ '(^|\.)(mastodon\.[a-z.]+|mstdn\.[a-z.]+|mas\.to)$' THEN 'mastodon'
    WHEN host ~ '(^|\.)(snapchat\.com|com\.snapchat\.android)$' THEN 'snapchat'
  END
  FROM n
$$;

-- From 20261231200044; only the social rule is changed.
CREATE OR REPLACE FUNCTION public.builtin_segment_match(
  p_key text, p_device text, p_referrer text, p_utm_source text, p_utm_medium text
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  WITH v AS (
    SELECT lower(split_part(regexp_replace(coalesce(p_referrer, ''), '^[a-zA-Z-]+://', ''), '/', 1)) AS host,
           coalesce(p_referrer, '')                       AS ref,
           lower(coalesce(p_utm_source, ''))              AS src,
           lower(coalesce(p_utm_medium, ''))              AS med
  ), c AS (
    SELECT v.*,
      v.med IN ('cpc', 'ppc', 'paid', 'paid-social', 'paid_social', 'paidsocial', 'paid-search', 'paid_search', 'paidsearch', 'display') AS is_paid,
      (v.host ~ '(^|\.)(chat\.openai\.com|chatgpt\.com|perplexity\.ai|claude\.ai|gemini\.google\.com|bard\.google\.com|copilot\.microsoft\.com|you\.com|phind\.com)$'
        OR v.src ~ '^(chatgpt|openai|perplexity|claude|gemini|bard|copilot|phind)') AS is_ai
    FROM v
  )
  SELECT CASE p_key
    WHEN 'mobile'  THEN p_device = 'mobile'
    WHEN 'desktop' THEN p_device = 'desktop'
    WHEN 'tablet'  THEN p_device = 'tablet'
    WHEN 'paid'    THEN c.is_paid
    WHEN 'ai'      THEN c.is_ai
    WHEN 'social'  THEN public.social_network(p_referrer, p_utm_source) IS NOT NULL OR public.is_social_medium(p_utm_medium)
    WHEN 'organic' THEN NOT c.is_paid AND NOT c.is_ai AND c.host NOT LIKE 'mail.%'
      AND c.host ~ '(^|\.)(google|bing|duckduckgo|ecosia|yandex|baidu|qwant|startpage|brave)\.|(^|\.)search\.yahoo\.'
    WHEN 'direct'  THEN c.ref = '' AND c.src = '' AND c.med = ''
    ELSE false END
  FROM c
$$;

-- From 20261231200013; only the social rule is changed.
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
      AND (public.social_network(ts.referrer, ts.utm_source) IS NOT NULL OR public.is_social_medium(ts.utm_medium))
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

NOTIFY pgrst, 'reload schema';
