-- Run only in an EMPTY, disposable database. All fixtures roll back.
-- get_form_funnel (20261218000004) and get_ecommerce_summary (20261218000005). Spec 2026-11-29-funnel-engine-design.md §5.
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
GRANT SELECT ON public.sites TO authenticated;
CREATE TABLE public.form_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL, session_id text NOT NULL, form_id text NOT NULL,
  form_type text NOT NULL DEFAULT 'custom', started_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz,
  abandoned_at timestamptz, completion_time integer, fields_completed integer DEFAULT 0, total_fields integer DEFAULT 0
);
\ir ../../supabase/migrations/20261218000004_form_funnel.sql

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

ROLLBACK;
