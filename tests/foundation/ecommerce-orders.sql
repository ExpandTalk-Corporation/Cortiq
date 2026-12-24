-- Run only in an EMPTY, disposable database. All fixtures roll back.
BEGIN;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid NOT NULL);
CREATE FUNCTION public.site_tz(p uuid) RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'UTC'::text $$;
CREATE TABLE public.ecommerce_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid, session_id text, event_type text,
  product_id text, product_name text, product_category text, quantity integer DEFAULT 1, price numeric(10,2), currency text DEFAULT 'SEK',
  transaction_id text, revenue numeric(10,2), consent_granted boolean, created_at timestamptz DEFAULT now());
INSERT INTO sites VALUES ('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
-- The same order twice, before the migration.
INSERT INTO ecommerce_events (site_id, session_id, event_type, product_id, quantity, price, currency, transaction_id, revenue, consent_granted, created_at)
SELECT '11111111-1111-4111-8111-111111111111', 's1', 'purchase', 'p1', 2, 100, 'SEK', 'A1', 250, true, t::timestamptz
  FROM unnest(ARRAY['2026-11-05 10:00Z', '2026-11-05 10:01Z']) t;
\ir ../../supabase/migrations/20261231200039_ecommerce_orders.sql
SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
DO $$
DECLARE a uuid := '11111111-1111-4111-8111-111111111111'; r jsonb;
BEGIN
  ASSERT (SELECT count(*) FROM ecommerce_events) = 2, 'nothing is deleted';
  r := public.get_ecommerce_summary(a, '2026-11-01', '2026-11-30');
  ASSERT (r->>'purchases')::int = 1 AND (r->>'revenue')::numeric = 250 AND (r->>'avg_order_value')::numeric = 250, 'the order counts once: ' || r::text;
  ASSERT r->'by_currency'->0->>'currency' = 'SEK', 'currency: ' || r::text;
  ASSERT (r->'top_products'->0->'by_currency'->0->>'revenue')::numeric = 200, 'the product''s own amount: ' || r::text;
  ASSERT r->>'conversion_rate' IS NULL, 'no product views = not measured, not 0: ' || r::text;

  BEGIN
    INSERT INTO ecommerce_events (site_id, session_id, event_type, transaction_id, revenue, consent_granted) VALUES (a, 's1', 'purchase', 'A1', 250, true);
    ASSERT false, 'the same order must be refused';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  INSERT INTO ecommerce_events (site_id, session_id, event_type, product_id, currency, transaction_id, revenue, consent_granted, created_at) VALUES
    (a, 's2', 'view_item', 'p2', NULL, NULL, NULL, true, '2026-11-06 10:00Z'),
    (a, 's2', 'view_item', 'p2', NULL, NULL, NULL, true, '2026-11-06 10:01Z'),
    (a, 's3', 'view_item', 'p2', NULL, NULL, NULL, true, '2026-11-06 10:00Z'),
    (a, 's2', 'purchase', 'p2', 'eur', 'B1', 40, true, '2026-11-06 10:02Z'),
    (a, 's4', 'purchase', 'p2', NULL, 'C1', 7, true, '2026-11-06 10:02Z');
  r := public.get_ecommerce_summary(a, '2026-11-01', '2026-11-30');
  ASSERT r->>'revenue' IS NULL AND r->>'avg_order_value' IS NULL, 'SEK and EUR are never added: ' || r::text;
  ASSERT jsonb_array_length(r->'by_currency') = 3 AND (r->>'purchases')::int = 3, 'per currency, unknown on its own: ' || r::text;
  ASSERT (r->>'conversion_rate')::numeric = 50, 'one of two viewing visits bought: ' || r::text;
END $$;
ROLLBACK;
