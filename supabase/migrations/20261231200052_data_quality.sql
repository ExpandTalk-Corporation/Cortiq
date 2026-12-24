-- get_data_quality(): the periods whose numbers are incomplete, per series (spec 2026-12-16 §10, §16).
-- Coverage gaps are computed live from get_measurement_series; stored periods come through RLS, so a shadow incident's
-- rows reach platform admins only. Today is left out: the day has not ended.
-- coverage: 'not_measured' (nothing could be measured) or 'unknown' (no signal: zero and missing look the same).
CREATE OR REPLACE FUNCTION public.get_data_quality(p_site_id uuid, p_from date, p_to date, p_series text[])
RETURNS TABLE(series text, day_from date, day_to date, days integer, status text, basis text, coverage text)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = '' SET "TimeZone" = 'UTC'
AS $$
#variable_conflict use_column
DECLARE
  v_site_tz text := public.use_site_timezone(p_site_id);
  v_to      date := least(p_to, now()::date - 1);   -- local: use_site_timezone set the zone
BEGIN
  -- 800 days = a 400-day report and the period before it.
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from >= 800 THEN
    RAISE EXCEPTION 'invalid range % to %', p_from, p_to USING ERRCODE = '22023';
  END IF;
  IF coalesce(cardinality(p_series), 0) NOT BETWEEN 1 AND 6 THEN
    RAISE EXCEPTION 'between 1 and 6 series' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH wanted AS (
    SELECT DISTINCT u.k FROM unnest(p_series) AS u(k)
  ), parts AS (   -- get_measurement_series takes at most 401 days a call
    SELECT g.d::date AS lo, least(g.d::date + 399, v_to) AS hi
      FROM generate_series(p_from::timestamp, v_to::timestamp, interval '400 days') AS g(d)
  ), gaps AS (
    SELECT w.k, m.day AS d, m.coverage AS cov
      FROM wanted w CROSS JOIN parts p
     CROSS JOIN LATERAL public.get_measurement_series(p_site_id, w.k, p.lo, p.hi) m
     WHERE m.coverage <> 'measured'
  ), islands AS (
    SELECT g.k, g.d, g.cov, g.d - (row_number() OVER (PARTITION BY g.k, g.cov ORDER BY g.d))::int AS grp FROM gaps g
  )
  SELECT i.k, min(i.d), max(i.d), count(*)::int, 'missing'::text, 'coverage'::text, i.cov
    FROM islands i GROUP BY i.k, i.cov, i.grp
  UNION ALL
  SELECT q.series, greatest(q.day_from, p_from), least(q.day_to, p_to),
         least(q.day_to, p_to) - greatest(q.day_from, p_from) + 1, q.status, q.basis, NULL::text
    FROM public.measurement_quality_periods q
   WHERE q.site_id = p_site_id AND q.day_from <= p_to AND q.day_to >= p_from AND q.basis <> 'coverage'
     AND (q.series = 'all' OR q.series IN (SELECT w.k FROM wanted w))
   ORDER BY 1, 2;
END;
$$;

REVOKE ALL ON FUNCTION public.get_data_quality(uuid, date, date, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_data_quality(uuid, date, date, text[]) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
