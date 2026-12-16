-- AI tab: AI-assistant referrals from aggregate measurement (daily totals, no cookies or visitor IDs).
-- The tab's other numbers come from consented visits only, so a site with low banner acceptance or
-- aggregate-only measurement showed 0 while aggregate_sources_daily had the visits.
-- Same predicate as get_ai_influence (public.is_ai_assistant_referral, kept in sync with src/ontology/traffic.ts).

-- Platform per referral; NULL when not an AI assistant referral.
CREATE OR REPLACE FUNCTION public.ai_assistant_platform(p_host text, p_utm_source text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN NOT public.is_ai_assistant_referral(p_host, p_utm_source) THEN NULL
    WHEN lower(coalesce(p_host, '')) ~ '(^|\.)(chat\.openai\.com|chatgpt\.com)$' OR lower(coalesce(p_utm_source, '')) IN ('chatgpt', 'chatgpt.com') THEN 'chatgpt'
    WHEN lower(coalesce(p_host, '')) ~ '(^|\.)perplexity\.ai$' OR lower(coalesce(p_utm_source, '')) = 'perplexity' THEN 'perplexity'
    WHEN lower(coalesce(p_host, '')) ~ '(^|\.)claude\.ai$' OR lower(coalesce(p_utm_source, '')) = 'claude' THEN 'claude'
    WHEN lower(coalesce(p_host, '')) ~ '(^|\.)(gemini\.google\.com|bard\.google\.com)$' OR lower(coalesce(p_utm_source, '')) IN ('gemini', 'bard') THEN 'gemini'
    ELSE 'other'
  END;
$$;

CREATE OR REPLACE FUNCTION public.get_ai_referrals_aggregate(p_site_id uuid, p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_aggregate boolean;
  v_platforms jsonb;
  v_daily     jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(s.aggregate_measurement, false) INTO v_aggregate FROM public.sites s WHERE s.id = p_site_id;
  IF NOT v_aggregate THEN
    RETURN jsonb_build_object('enabled', false, 'platforms', '[]'::jsonb, 'daily', '[]'::jsonb);
  END IF;

  WITH a AS (
    SELECT asd.day, public.ai_assistant_platform(asd.referrer_domain, asd.utm_source) AS platform,
           asd.visits, asd.visitors, asd.engaged_visits
    FROM public.aggregate_sources_daily asd
    WHERE asd.site_id = p_site_id AND asd.day BETWEEN p_from AND p_to
  ),
  ap AS (
    SELECT platform, sum(visits)::bigint AS visits, sum(visitors)::bigint AS visitors,
           sum(engaged_visits)::bigint AS engaged_visits
    FROM a WHERE platform IS NOT NULL GROUP BY platform
  ),
  ac AS (
    SELECT public.ai_assistant_platform(acd.referrer_domain, acd.utm_source) AS platform,
           sum(acd.conversions)::bigint AS conversions
    FROM public.aggregate_conversions_daily acd
    WHERE acd.site_id = p_site_id AND acd.day BETWEEN p_from AND p_to
      AND public.ai_assistant_platform(acd.referrer_domain, acd.utm_source) IS NOT NULL
    GROUP BY 1
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'platform', coalesce(ap.platform, ac.platform),
           'visits', coalesce(ap.visits, 0), 'visitors', coalesce(ap.visitors, 0),
           'engaged_visits', coalesce(ap.engaged_visits, 0), 'conversions', coalesce(ac.conversions, 0))
         ORDER BY coalesce(ap.visits, 0) DESC, coalesce(ap.platform, ac.platform)), '[]'::jsonb)
    INTO v_platforms
  FROM ap FULL JOIN ac ON ac.platform = ap.platform;

  SELECT coalesce(jsonb_agg(jsonb_build_object('day', d.day, 'visits', d.visits) ORDER BY d.day), '[]'::jsonb)
    INTO v_daily
  FROM (
    SELECT asd.day, sum(asd.visits)::bigint AS visits
    FROM public.aggregate_sources_daily asd
    WHERE asd.site_id = p_site_id AND asd.day BETWEEN p_from AND p_to
      AND public.is_ai_assistant_referral(asd.referrer_domain, asd.utm_source)
    GROUP BY asd.day
  ) d;

  RETURN jsonb_build_object('enabled', true, 'platforms', v_platforms, 'daily', v_daily);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_ai_referrals_aggregate(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_ai_referrals_aggregate(uuid, date, date) TO authenticated;
