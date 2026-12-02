-- Compliance Center (platform admins only, read-only): shadow outcome of the jurisdiction engine across all sites
-- and the list of test sites. Totals per function x purpose x country over the last p_days; no site ids in the
-- shadow totals. No write path: approving a rule stays a reviewed commit with a jurist review.

-- Lets the dashboard decide whether to show the view; the data RPC checks again on its own.
CREATE OR REPLACE FUNCTION public.is_platform_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL AND public.has_role(auth.uid(), 'admin'::public.app_role);
$$;
REVOKE ALL ON FUNCTION public.is_platform_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_platform_admin() TO authenticated;

-- would_stop: shadow rows (enforced = false) whose reason would drop the data if enforcement were on.
-- enforced_drops: rows already dropped today (the customer's own Off, or a function in JURISDICTION_ENFORCE).
CREATE OR REPLACE FUNCTION public.get_jurisdiction_admin_overview(p_days integer DEFAULT 30)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_from   date;
  v_shadow jsonb;
  v_tests  jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_days IS NULL OR p_days < 1 OR p_days > 400 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;
  v_from := (now() AT TIME ZONE 'UTC')::date - (p_days - 1);

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'fn', t.fn, 'purpose', t.purpose, 'country', t.country, 'decisions', t.decisions,
           'would_stop', t.would_stop, 'enforced_drops', t.enforced_drops, 'sites', t.sites)
         ORDER BY t.would_stop DESC, t.decisions DESC, t.fn, t.purpose, t.country), '[]'::jsonb)
    INTO v_shadow
  FROM (
    SELECT d.fn, d.purpose, d.country,
           sum(d.count)::bigint AS decisions,
           coalesce(sum(d.count) FILTER (WHERE NOT d.enforced AND d.reason <> 'allowed'), 0)::bigint AS would_stop,
           coalesce(sum(d.count) FILTER (WHERE d.enforced AND d.reason <> 'allowed'), 0)::bigint AS enforced_drops,
           count(DISTINCT d.site_id)::bigint AS sites
      FROM public.jurisdiction_decisions_daily d
     WHERE d.day >= v_from
     GROUP BY d.fn, d.purpose, d.country
  ) t;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'site_id', ts.site_id, 'domain', s.domain, 'flagged_at', ts.flagged_at, 'note', ts.note)
         ORDER BY s.domain), '[]'::jsonb)
    INTO v_tests
  FROM public.jurisdiction_test_sites ts
  JOIN public.sites s ON s.id = ts.site_id;

  RETURN jsonb_build_object('from', v_from, 'days', p_days, 'shadow', v_shadow, 'test_sites', v_tests);
END;
$$;
REVOKE ALL ON FUNCTION public.get_jurisdiction_admin_overview(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_jurisdiction_admin_overview(integer) TO authenticated;
