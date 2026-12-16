-- Ecommerce tab totals counted in the database. Replaces the client-side count, which PostgREST capped at 1000 rows.
-- SECURITY INVOKER: the SELECT policy on ecommerce_events applies; the owner check gives a clear error for other sites.
-- Product revenue = the purchase row's revenue on its product_id (first item), the rule the client code used.
-- Spec: docs/superpowers/specs/2026-11-29-funnel-engine-design.md §5.
CREATE INDEX IF NOT EXISTS idx_ecommerce_events_site_created ON public.ecommerce_events (site_id, created_at);

CREATE OR REPLACE FUNCTION public.get_ecommerce_summary(p_site_id uuid, p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_start timestamptz;
  v_end timestamptz;
  v_views bigint;
  v_carts bigint;
  v_checkouts bigint;
  v_purchases bigint;
  v_revenue numeric;
  v_top jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;
  -- Report days are the site's local days (sites.timezone).
  v_start := p_from::timestamp AT TIME ZONE public.site_tz(p_site_id);
  v_end := (p_to + 1)::timestamp AT TIME ZONE public.site_tz(p_site_id);

  SELECT count(*) FILTER (WHERE event_type = 'view_item'),
         count(*) FILTER (WHERE event_type = 'add_to_cart'),
         count(*) FILTER (WHERE event_type = 'begin_checkout'),
         count(*) FILTER (WHERE event_type = 'purchase'),
         coalesce(sum(revenue) FILTER (WHERE event_type = 'purchase'), 0)
    INTO v_views, v_carts, v_checkouts, v_purchases, v_revenue
    FROM public.ecommerce_events
   WHERE site_id = p_site_id AND consent_granted AND created_at >= v_start AND created_at < v_end;

  SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.revenue DESC, t.views DESC, t.id), '[]'::jsonb) INTO v_top
    FROM (SELECT product_id AS id, max(product_name) AS name, max(product_category) AS category,
                 count(*) FILTER (WHERE event_type = 'view_item') AS views,
                 count(*) FILTER (WHERE event_type = 'add_to_cart') AS add_to_carts,
                 count(*) FILTER (WHERE event_type = 'purchase') AS purchases,
                 coalesce(sum(revenue) FILTER (WHERE event_type = 'purchase'), 0) AS revenue
            FROM public.ecommerce_events
           WHERE site_id = p_site_id AND consent_granted AND created_at >= v_start AND created_at < v_end
             AND product_id IS NOT NULL
           GROUP BY product_id
           ORDER BY 7 DESC, 4 DESC, 1
           LIMIT 10) t;

  RETURN jsonb_build_object(
    'from', p_from, 'to', p_to,
    'product_views', v_views, 'add_to_carts', v_carts, 'checkouts', v_checkouts,
    'purchases', v_purchases, 'revenue', v_revenue,
    'avg_order_value', CASE WHEN v_purchases = 0 THEN 0 ELSE round(v_revenue / v_purchases, 2) END,
    'conversion_rate', CASE WHEN v_views = 0 THEN 0 ELSE round(v_purchases * 100.0 / v_views, 2) END,
    'top_products', v_top);
END $$;

REVOKE ALL ON FUNCTION public.get_ecommerce_summary(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_ecommerce_summary(uuid, date, date) TO authenticated;
