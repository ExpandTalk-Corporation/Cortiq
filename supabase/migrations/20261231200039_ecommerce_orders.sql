-- An order counts once, and amounts in different currencies are never added together.

ALTER TABLE public.ecommerce_events ADD COLUMN IF NOT EXISTS is_duplicate boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.ecommerce_events.is_duplicate IS
  'A later purchase row with the same site and order id (thank-you page reloaded). Kept, never counted.';
-- A missing currency is unknown, not Swedish kronor.
ALTER TABLE public.ecommerce_events ALTER COLUMN currency DROP DEFAULT;

UPDATE public.ecommerce_events e SET is_duplicate = true
  FROM (SELECT id, row_number() OVER (PARTITION BY site_id, transaction_id ORDER BY created_at, id) AS n
          FROM public.ecommerce_events
         WHERE event_type = 'purchase' AND transaction_id IS NOT NULL AND transaction_id <> '') x
 WHERE x.id = e.id AND x.n > 1;

CREATE UNIQUE INDEX IF NOT EXISTS ecommerce_events_one_order ON public.ecommerce_events (site_id, transaction_id)
  WHERE event_type = 'purchase' AND transaction_id IS NOT NULL AND transaction_id <> '' AND NOT is_duplicate;

CREATE OR REPLACE FUNCTION public.get_ecommerce_summary(p_site_id uuid, p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_start timestamptz;
  v_end timestamptz;
  v_result jsonb;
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

  WITH ev AS (
    SELECT e.event_type, e.session_id, e.product_id, e.product_name, e.product_category, e.revenue,
           nullif(upper(btrim(e.currency)), '') AS currency,
           -- The row holds the order's first product; its own amount, not the whole order's.
           CASE WHEN e.price > 0 THEN e.price * greatest(coalesce(e.quantity, 1), 1) ELSE e.revenue END AS product_revenue
      FROM public.ecommerce_events e
     WHERE e.site_id = p_site_id AND e.consent_granted AND NOT e.is_duplicate
       AND e.created_at >= v_start AND e.created_at < v_end
  ),
  per_currency AS (
    SELECT currency, count(*) AS purchases, coalesce(sum(revenue), 0) AS revenue,
           CASE WHEN count(revenue) > 0 THEN round(sum(revenue) / count(revenue), 2) END AS avg_order_value
      FROM ev WHERE event_type = 'purchase' GROUP BY currency
  ),
  n AS (SELECT count(*) AS currencies FROM per_currency),
  visits AS (
    SELECT session_id, bool_or(event_type = 'view_item') AS viewed, bool_or(event_type = 'purchase') AS bought
      FROM ev GROUP BY session_id
  ),
  products AS (
    SELECT product_id AS id, max(product_name) AS name, max(product_category) AS category,
           count(*) FILTER (WHERE event_type = 'view_item') AS views,
           count(*) FILTER (WHERE event_type = 'add_to_cart') AS add_to_carts,
           count(*) FILTER (WHERE event_type = 'purchase') AS purchases,
           coalesce(sum(product_revenue) FILTER (WHERE event_type = 'purchase'), 0) AS mixed_revenue
      FROM ev WHERE product_id IS NOT NULL GROUP BY product_id
  ),
  top AS (
    -- Ranked by revenue only when there is one currency to rank in.
    SELECT p.*, row_number() OVER (ORDER BY CASE WHEN (SELECT currencies FROM n) <= 1 THEN p.mixed_revenue END DESC NULLS LAST,
                                            p.purchases DESC, p.views DESC, p.id) AS rank
      FROM products p
  )
  SELECT jsonb_build_object(
    'from', p_from, 'to', p_to,
    'product_views', (SELECT count(*) FROM ev WHERE event_type = 'view_item'),
    'add_to_carts', (SELECT count(*) FROM ev WHERE event_type = 'add_to_cart'),
    'checkouts', (SELECT count(*) FROM ev WHERE event_type = 'begin_checkout'),
    'purchases', (SELECT count(*) FROM ev WHERE event_type = 'purchase'),
    'by_currency', (SELECT coalesce(jsonb_agg(jsonb_build_object('currency', c.currency, 'purchases', c.purchases,
        'revenue', c.revenue, 'avg_order_value', c.avg_order_value) ORDER BY c.purchases DESC, c.currency), '[]'::jsonb) FROM per_currency c),
    -- One currency: its totals. More than one: null, see by_currency.
    'revenue', CASE WHEN (SELECT currencies FROM n) = 1 THEN (SELECT revenue FROM per_currency) END,
    'avg_order_value', CASE WHEN (SELECT currencies FROM n) = 1 THEN (SELECT avg_order_value FROM per_currency) END,
    -- Of the visits that viewed a product, how many also bought. null without product views.
    'conversion_rate', (SELECT round(count(*) FILTER (WHERE bought) * 100.0 / nullif(count(*), 0), 2) FROM visits WHERE viewed),
    'top_products', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'category', t.category,
        'views', t.views, 'add_to_carts', t.add_to_carts, 'purchases', t.purchases,
        'by_currency', (SELECT coalesce(jsonb_agg(jsonb_build_object('currency', r.currency, 'revenue', r.revenue) ORDER BY r.currency), '[]'::jsonb)
                          FROM (SELECT ev.currency, coalesce(sum(ev.product_revenue), 0) AS revenue FROM ev
                                 WHERE ev.event_type = 'purchase' AND ev.product_id = t.id GROUP BY ev.currency) r)
      ) ORDER BY t.rank), '[]'::jsonb) FROM top t WHERE t.rank <= 10)
  ) INTO v_result;
  RETURN v_result;
END $$;

REVOKE ALL ON FUNCTION public.get_ecommerce_summary(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_ecommerce_summary(uuid, date, date) TO authenticated;
