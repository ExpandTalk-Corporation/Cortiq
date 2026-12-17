-- Run only in an EMPTY, disposable database. All fixtures roll back.
-- get_form_funnel (20261231200031) and get_ecommerce_summary (20261231200032). Spec 2026-11-29-funnel-engine-design.md §5.
BEGIN;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
GRANT USAGE ON SCHEMA auth TO authenticated, anon;
GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated, anon;
CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid NOT NULL);
-- Same as 20261231200012_site_timezone.sql.
ALTER TABLE public.sites ADD COLUMN timezone text NOT NULL DEFAULT 'UTC';
CREATE FUNCTION public.site_tz(p_site_id uuid) RETURNS text LANGUAGE sql STABLE SET search_path = '' AS $tz$
  SELECT coalesce((SELECT s.timezone FROM public.sites s WHERE s.id = p_site_id), 'UTC')
$tz$;
GRANT SELECT ON public.sites TO authenticated;
CREATE TABLE public.form_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL, session_id text NOT NULL, form_id text NOT NULL,
  form_type text NOT NULL DEFAULT 'custom', started_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz,
  abandoned_at timestamptz, completion_time integer, fields_completed integer DEFAULT 0, total_fields integer DEFAULT 0
);
\ir ../../supabase/migrations/20261231200031_form_funnel.sql

INSERT INTO sites VALUES
 ('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
 ('22222222-2222-4222-8222-222222222222', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

-- ---------- get_form_funnel ----------
INSERT INTO form_sessions (site_id, session_id, form_id, started_at, completed_at, abandoned_at, fields_completed, total_fields) VALUES
 ('11111111-1111-4111-8111-111111111111', 's1', 'contact', '2026-12-10 10:00Z', '2026-12-10 10:02Z', NULL, 3, 3),
 ('11111111-1111-4111-8111-111111111111', 's2', 'contact', '2026-12-10 11:00Z', NULL, '2026-12-10 11:01Z', 2, 3),
 ('11111111-1111-4111-8111-111111111111', 's3', 'contact', '2026-12-11 09:00Z', NULL, '2026-12-11 09:01Z', 1, 3),
 ('11111111-1111-4111-8111-111111111111', 's4', 'contact', '2026-12-11 23:59Z', NULL, '2026-12-12 00:01Z', 0, 3),
 -- outside the range, another form, another site
 ('11111111-1111-4111-8111-111111111111', 's5', 'contact', '2026-11-01 10:00Z', '2026-11-01 10:02Z', NULL, 3, 3),
 ('11111111-1111-4111-8111-111111111111', 's6', 'newsletter', '2026-12-10 10:00Z', '2026-12-10 10:01Z', NULL, 1, 1),
 ('22222222-2222-4222-8222-222222222222', 's7', 'contact', '2026-12-10 10:00Z', '2026-12-10 10:01Z', NULL, 5, 5);

SET LOCAL request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
SET LOCAL ROLE authenticated;
DO $$
DECLARE r jsonb;
BEGIN
  r := public.get_form_funnel('11111111-1111-4111-8111-111111111111', 'contact', '2026-12-01', '2026-12-11');
  ASSERT (r ->> 'starts')::int = 4, format('starts %s', r);
  ASSERT r -> 'steps' = '[{"fields":1,"sessions":3},{"fields":2,"sessions":2},{"fields":3,"sessions":1}]'::jsonb, format('steps %s', r -> 'steps');
  ASSERT (r ->> 'submitted')::int = 1, format('submitted %s', r);
  ASSERT r ->> 'form_id' = 'contact' AND r ->> 'from' = '2026-12-01' AND r ->> 'to' = '2026-12-11', format('echo %s', r);

  -- An empty range gives zeros, not an error.
  r := public.get_form_funnel('11111111-1111-4111-8111-111111111111', 'contact', '2026-10-01', '2026-10-02');
  ASSERT r -> 'steps' = '[]'::jsonb AND (r ->> 'starts')::int = 0 AND (r ->> 'submitted')::int = 0, format('empty %s', r);

  -- Another owner's site is refused.
  BEGIN
    PERFORM public.get_form_funnel('22222222-2222-4222-8222-222222222222', 'contact', '2026-12-01', '2026-12-11');
    ASSERT false, 'non-owner must be refused';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- Ranges over 366 days and reversed ranges are refused.
  BEGIN
    PERFORM public.get_form_funnel('11111111-1111-4111-8111-111111111111', 'contact', '2025-01-01', '2026-12-11');
    ASSERT false, 'range > 366 days must be refused';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
END $$;
RESET ROLE;
DO $$
BEGIN
  ASSERT NOT has_function_privilege('anon', 'public.get_form_funnel(uuid, text, date, date)', 'EXECUTE'), 'anon may not call get_form_funnel';
END $$;

-- ---------- get_ecommerce_summary ----------
CREATE TABLE public.ecommerce_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL, session_id text NOT NULL, event_type text NOT NULL,
  product_id text, product_name text, product_category text, revenue numeric(10,2),
  consent_granted boolean DEFAULT false, created_at timestamptz DEFAULT now()
);
ALTER TABLE public.ecommerce_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view their site ecommerce events" ON public.ecommerce_events FOR SELECT
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));
GRANT SELECT ON public.ecommerce_events TO authenticated;
\ir ../../supabase/migrations/20261231200032_ecommerce_summary.sql

-- More than 1000 rows: the old client fetch stopped at 1000.
INSERT INTO ecommerce_events (site_id, session_id, event_type, product_id, product_name, product_category, revenue, consent_granted, created_at)
SELECT '11111111-1111-4111-8111-111111111111', 'v' || g, 'view_item', 'p1', 'Boot', 'Shoes', NULL, true, '2026-12-10 10:00Z'
  FROM generate_series(1, 1500) g;
INSERT INTO ecommerce_events (site_id, session_id, event_type, product_id, product_name, product_category, revenue, consent_granted, created_at)
SELECT '11111111-1111-4111-8111-111111111111', 'b' || g, 'purchase', 'p1', 'Boot', 'Shoes', 10, true, '2026-12-11 10:00Z'
  FROM generate_series(1, 1200) g;
INSERT INTO ecommerce_events (site_id, session_id, event_type, product_id, product_name, product_category, revenue, consent_granted, created_at) VALUES
 ('11111111-1111-4111-8111-111111111111', 'x1', 'view_item', 'p2', 'Sock', 'Socks', NULL, true, '2026-12-10 10:00Z'),
 ('11111111-1111-4111-8111-111111111111', 'x2', 'view_item', 'p2', 'Sock', 'Socks', NULL, true, '2026-12-10 10:00Z'),
 ('11111111-1111-4111-8111-111111111111', 'x2', 'add_to_cart', 'p2', 'Sock', 'Socks', NULL, true, '2026-12-10 10:01Z'),
 ('11111111-1111-4111-8111-111111111111', 'x2', 'begin_checkout', NULL, NULL, NULL, NULL, true, '2026-12-10 10:02Z'),
 -- not counted: no consent, outside the range, another site
 ('11111111-1111-4111-8111-111111111111', 'n1', 'purchase', 'p1', 'Boot', 'Shoes', 999, false, '2026-12-10 10:00Z'),
 ('11111111-1111-4111-8111-111111111111', 'o1', 'purchase', 'p1', 'Boot', 'Shoes', 999, true, '2026-11-01 10:00Z'),
 ('22222222-2222-4222-8222-222222222222', 'z1', 'purchase', 'p9', 'Hat', 'Hats', 999, true, '2026-12-10 10:00Z');

SET LOCAL request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
SET LOCAL ROLE authenticated;
DO $$
DECLARE r jsonb;
BEGIN
  r := public.get_ecommerce_summary('11111111-1111-4111-8111-111111111111', '2026-12-01', '2026-12-11');
  ASSERT (r ->> 'product_views')::int = 1502, format('views %s', r ->> 'product_views');
  ASSERT (r ->> 'add_to_carts')::int = 1 AND (r ->> 'checkouts')::int = 1, format('cart/checkout %s', r);
  ASSERT (r ->> 'purchases')::int = 1200, format('purchases %s', r ->> 'purchases');
  ASSERT (r ->> 'revenue')::numeric = 12000, format('revenue %s', r ->> 'revenue');
  ASSERT (r ->> 'avg_order_value')::numeric = 10, format('aov %s', r ->> 'avg_order_value');
  ASSERT (r ->> 'conversion_rate')::numeric = 79.89, format('conversion %s', r ->> 'conversion_rate');
  ASSERT jsonb_array_length(r -> 'top_products') = 2, format('top %s', r -> 'top_products');
  ASSERT r -> 'top_products' -> 0 @> '{"id":"p1","name":"Boot","views":1500,"purchases":1200,"revenue":12000}', format('p1 %s', r -> 'top_products' -> 0);
  ASSERT r -> 'top_products' -> 1 @> '{"id":"p2","views":2,"add_to_carts":1,"purchases":0,"revenue":0}', format('p2 %s', r -> 'top_products' -> 1);

  r := public.get_ecommerce_summary('11111111-1111-4111-8111-111111111111', '2026-10-01', '2026-10-02');
  ASSERT (r ->> 'purchases')::int = 0 AND (r ->> 'conversion_rate')::numeric = 0 AND r -> 'top_products' = '[]'::jsonb,
    format('empty %s', r);

  BEGIN
    PERFORM public.get_ecommerce_summary('22222222-2222-4222-8222-222222222222', '2026-12-01', '2026-12-11');
    ASSERT false, 'non-owner must be refused';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
DO $$
BEGIN
  ASSERT NOT has_function_privilege('anon', 'public.get_ecommerce_summary(uuid, date, date)', 'EXECUTE'), 'anon may not call get_ecommerce_summary';
  ASSERT (SELECT NOT prosecdef FROM pg_proc WHERE proname = 'get_ecommerce_summary'), 'get_ecommerce_summary is SECURITY INVOKER';
END $$;

ROLLBACK;
