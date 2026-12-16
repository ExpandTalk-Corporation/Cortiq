-- get_gsc_aggregated summed every synced month (up to 16), so the Google Search tab
-- ignored the dashboard date range. Add optional p_from / p_to: when set, only months
-- that overlap the range are summed (Search Console data is stored per month, so the
-- range is rounded outward to whole months). NULL = no bound, so the old 3-argument
-- call keeps its old result.
--
-- A new overload next to the old one would make the 3-argument call ambiguous, so
-- the old signature is dropped and the grants from 20260923000003 are re-applied to
-- the new one. Ownership guard, SECURITY DEFINER and search_path are unchanged.

DROP FUNCTION IF EXISTS public.get_gsc_aggregated(uuid, text, integer);

CREATE FUNCTION public.get_gsc_aggregated(
  p_site_id uuid,
  p_dimension text,
  p_limit integer DEFAULT 200,
  p_from date DEFAULT NULL,
  p_to date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'value',       value,
        'clicks',      total_clicks,
        'impressions', total_impressions,
        'ctr',         CASE WHEN total_impressions > 0 THEN total_clicks::float / total_impressions ELSE 0 END,
        'position',    avg_position
      )
      ORDER BY total_clicks DESC, total_impressions DESC
    ),
    '[]'::jsonb
  )
  FROM (
    SELECT
      value,
      SUM(clicks)::int                                                            AS total_clicks,
      SUM(impressions)::int                                                       AS total_impressions,
      ROUND((SUM(position * impressions) / NULLIF(SUM(impressions), 0))::numeric, 1)::float AS avg_position
    FROM public.gsc_data
    WHERE site_id = p_site_id
      AND dimension = p_dimension
      AND (p_to   IS NULL OR period_start <= p_to)
      AND (p_from IS NULL OR period_end   >= p_from)
      AND EXISTS (SELECT 1 FROM public.sites o WHERE o.id = p_site_id AND o.user_id = auth.uid())
    GROUP BY value
    ORDER BY SUM(clicks) DESC, SUM(impressions) DESC
    LIMIT p_limit
  ) sub;
$$;

REVOKE EXECUTE ON FUNCTION public.get_gsc_aggregated(uuid, text, integer, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_gsc_aggregated(uuid, text, integer, date, date) TO authenticated, service_role;
