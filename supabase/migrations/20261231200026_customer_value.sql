-- Customer value tab (dashboard tab `user-ltv`).
-- The old tab read the user-lifetime-value Edge Function, which reads user_identities: that table
-- has no writer, so the tab was always empty, and the function ignored the date range.
-- The tab now reads conversion_events for the global date range and multiplies conversions by an
-- average customer value the site owner enters by hand. The result is an estimate, labelled as such.

-- 1. Per-site manual setting. Optional; amount and currency are set or cleared together.
ALTER TABLE public.sites
  ADD COLUMN IF NOT EXISTS avg_customer_value numeric(12, 2),
  ADD COLUMN IF NOT EXISTS avg_customer_value_currency text;

ALTER TABLE public.sites DROP CONSTRAINT IF EXISTS sites_avg_customer_value_check;
-- coalesce: a NULL in one half must fail the check, not make it NULL (which CHECK accepts).
ALTER TABLE public.sites ADD CONSTRAINT sites_avg_customer_value_check CHECK (
  (avg_customer_value IS NULL AND avg_customer_value_currency IS NULL)
  OR coalesce(avg_customer_value >= 0 AND avg_customer_value < 1000000000
              AND avg_customer_value_currency ~ '^[A-Z]{3}$', false)
);

COMMENT ON COLUMN public.sites.avg_customer_value IS
  'Average customer value entered by the site owner (Customer value tab). Used only for an estimate.';
COMMENT ON COLUMN public.sites.avg_customer_value_currency IS
  'ISO 4217 code for avg_customer_value.';

-- Writes go through the existing sites UPDATE policy (owner or org admin); no new policy.

-- 2. Read: conversions in the range, grouped per event so the dashboard can match them to the
--    configured goals (src/lib/goalMatching.ts). SECURITY INVOKER: conversion_events RLS applies.
CREATE OR REPLACE FUNCTION public.get_customer_value(p_site_id uuid, p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
SET "TimeZone" = 'UTC'
AS $$
DECLARE
  -- Report days are the site's local days: p_from/p_to below are read in its zone.
  v_site_tz text := public.use_site_timezone(p_site_id);
  v_totals jsonb;
  v_events jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  SELECT jsonb_build_object(
           'conversions', count(*),
           'converting_sessions', count(DISTINCT ce.session_id),
           'without_session', count(*) FILTER (WHERE ce.session_id IS NULL),
           'valued_conversions', count(*) FILTER (WHERE ce.event_value IS NOT NULL),
           'own_value_sum', coalesce(sum(ce.event_value), 0))
    INTO v_totals
  FROM public.conversion_events ce
  WHERE ce.site_id = p_site_id AND ce.created_at >= p_from AND ce.created_at < p_to + 1;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'event_name', g.event_name, 'element_selector', g.element_selector,
           'conversions', g.conversions, 'valued_conversions', g.valued_conversions,
           'own_value_sum', g.own_value_sum)
         ORDER BY g.conversions DESC, g.event_name), '[]'::jsonb)
    INTO v_events
  FROM (
    SELECT ce.event_name, ce.element_selector, count(*) AS conversions,
           count(*) FILTER (WHERE ce.event_value IS NOT NULL) AS valued_conversions,
           coalesce(sum(ce.event_value), 0) AS own_value_sum
    FROM public.conversion_events ce
    WHERE ce.site_id = p_site_id AND ce.created_at >= p_from AND ce.created_at < p_to + 1
    GROUP BY ce.event_name, ce.element_selector
    ORDER BY count(*) DESC, ce.event_name
    LIMIT 200
  ) g;

  RETURN v_totals || jsonb_build_object('events', v_events);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_customer_value(uuid, date, date) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.get_customer_value(uuid, date, date) TO authenticated;
