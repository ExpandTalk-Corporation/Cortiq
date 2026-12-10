-- Run only in an EMPTY, disposable database. All fixtures roll back.
-- Customer value tab: get_customer_value + sites.avg_customer_value (20261225000002_customer_value.sql).
BEGIN;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid NOT NULL);
CREATE TABLE public.conversion_events (
  site_id uuid, session_id uuid, event_name text, element_selector text, event_value numeric, created_at timestamptz);

\ir ../../supabase/migrations/20261225000002_customer_value.sql

INSERT INTO public.sites VALUES
  ('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  ('22222222-2222-4222-8222-222222222222', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

INSERT INTO public.conversion_events VALUES
  ('11111111-1111-4111-8111-111111111111', 'cccccccc-0000-4000-8000-000000000001', 'Contact form', NULL, NULL, '2026-11-01 00:00Z'),
  ('11111111-1111-4111-8111-111111111111', 'cccccccc-0000-4000-8000-000000000001', 'Booking', NULL, 250, '2026-11-10 10:00Z'),
  ('11111111-1111-4111-8111-111111111111', 'cccccccc-0000-4000-8000-000000000002', 'Contact form', NULL, NULL, '2026-11-30 23:59Z'),
  ('11111111-1111-4111-8111-111111111111', NULL, 'Contact form', NULL, NULL, '2026-11-15 10:00Z'),
  -- Outside the range.
  ('11111111-1111-4111-8111-111111111111', 'cccccccc-0000-4000-8000-000000000003', 'Contact form', NULL, NULL, '2026-10-31 23:59Z'),
  ('11111111-1111-4111-8111-111111111111', 'cccccccc-0000-4000-8000-000000000004', 'Contact form', NULL, NULL, '2026-12-01 00:00Z'),
  -- Another site.
  ('22222222-2222-4222-8222-222222222222', 'cccccccc-0000-4000-8000-000000000005', 'Contact form', NULL, NULL, '2026-11-10 10:00Z');

DO $$
BEGIN
  -- Setting: optional, amount and currency together, three-letter code, non-negative.
  UPDATE public.sites SET avg_customer_value = 5000, avg_customer_value_currency = 'SEK'
    WHERE id = '11111111-1111-4111-8111-111111111111';
  UPDATE public.sites SET avg_customer_value = NULL, avg_customer_value_currency = NULL
    WHERE id = '11111111-1111-4111-8111-111111111111';
  BEGIN
    UPDATE public.sites SET avg_customer_value = 10 WHERE id = '11111111-1111-4111-8111-111111111111';
    ASSERT false, 'amount without currency must fail';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.sites SET avg_customer_value = -1, avg_customer_value_currency = 'SEK' WHERE id = '11111111-1111-4111-8111-111111111111';
    ASSERT false, 'negative amount must fail';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.sites SET avg_customer_value = 10, avg_customer_value_currency = 'kr' WHERE id = '11111111-1111-4111-8111-111111111111';
    ASSERT false, 'bad currency must fail';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;

SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
DO $$
DECLARE
  a constant uuid := '11111111-1111-4111-8111-111111111111';
  r jsonb; d jsonb;
BEGIN
  r := public.get_customer_value(a, '2026-11-01', '2026-11-30');
  ASSERT (r->>'conversions')::int = 4, 'range is inclusive on both days: ' || r::text;
  ASSERT (r->>'converting_sessions')::int = 2, 'distinct visits, NULL not counted: ' || r::text;
  ASSERT (r->>'without_session')::int = 1, 'without session: ' || r::text;
  ASSERT (r->>'valued_conversions')::int = 1 AND (r->>'own_value_sum')::numeric = 250, 'own values: ' || r::text;
  ASSERT jsonb_array_length(r->'events') = 2, 'one row per event: ' || (r->'events')::text;
  d := r->'events'->0;
  ASSERT d->>'event_name' = 'Contact form' AND (d->>'conversions')::int = 3 AND (d->>'valued_conversions')::int = 0,
    'largest first: ' || d::text;

  r := public.get_customer_value(a, '2026-01-01', '2026-01-31');
  ASSERT (r->>'conversions')::int = 0 AND r->'events' = '[]'::jsonb AND (r->>'own_value_sum')::numeric = 0, 'empty: ' || r::text;

  BEGIN
    PERFORM public.get_customer_value(a, '2026-11-30', '2026-11-01');
    ASSERT false, 'reversed range must fail';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.get_customer_value(a, '2025-01-01', '2026-11-30');
    ASSERT false, 'over 366 days must fail';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.get_customer_value('22222222-2222-4222-8222-222222222222', '2026-11-01', '2026-11-30');
    ASSERT false, 'another owner''s site must be refused';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;

DO $$
BEGIN
  ASSERT has_function_privilege('authenticated', 'public.get_customer_value(uuid, date, date)', 'EXECUTE'), 'authenticated can execute';
  ASSERT NOT has_function_privilege('anon', 'public.get_customer_value(uuid, date, date)', 'EXECUTE'), 'anon cannot execute';
  ASSERT NOT (SELECT p.prosecdef FROM pg_proc p WHERE p.proname = 'get_customer_value'), 'SECURITY INVOKER';
END $$;

ROLLBACK;
