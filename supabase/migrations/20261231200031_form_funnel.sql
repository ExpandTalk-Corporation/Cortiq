-- Form funnel from form_sessions: number of fields filled 1..N, plus submitted.
-- Replaces the read from form_field_analytics, which has no writer.
-- Spec: docs/superpowers/specs/2026-11-29-funnel-engine-design.md §5.
-- form_sessions rows are only written on completion or abandonment, so starts = both (as in get_form_stats).

CREATE OR REPLACE FUNCTION public.get_form_funnel(p_site_id uuid, p_form_id text, p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  -- Report days are the site's local days (sites.timezone).
  v_tz text := public.site_tz(p_site_id);
  v_from timestamptz := (p_from::timestamp AT TIME ZONE v_tz);
  v_to1 timestamptz := ((p_to + 1)::timestamp AT TIME ZONE v_tz);
  v_starts bigint;
  v_submitted bigint;
  v_n integer;
  v_steps jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_form_id IS NULL OR p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid form or range' USING ERRCODE = '22023';
  END IF;

  SELECT count(*), count(*) FILTER (WHERE completed_at IS NOT NULL),
         least(coalesce(max(greatest(coalesce(total_fields, 0), coalesce(fields_completed, 0))), 0), 50)
    INTO v_starts, v_submitted, v_n
    FROM public.form_sessions
   WHERE site_id = p_site_id AND form_id = p_form_id AND started_at >= v_from AND started_at < v_to1;

  SELECT coalesce(jsonb_agg(jsonb_build_object('fields', g.k, 'sessions', g.c) ORDER BY g.k), '[]'::jsonb)
    INTO v_steps
    FROM (SELECT k.k, count(*) FILTER (WHERE coalesce(f.fields_completed, 0) >= k.k) AS c
            FROM generate_series(1, v_n) AS k(k)
            LEFT JOIN public.form_sessions f
              ON f.site_id = p_site_id AND f.form_id = p_form_id AND f.started_at >= v_from AND f.started_at < v_to1
           GROUP BY k.k) g;

  RETURN jsonb_build_object('form_id', p_form_id, 'from', p_from, 'to', p_to,
    'starts', v_starts, 'steps', v_steps, 'submitted', v_submitted);
END $$;

REVOKE ALL ON FUNCTION public.get_form_funnel(uuid, text, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_form_funnel(uuid, text, date, date) TO authenticated;
