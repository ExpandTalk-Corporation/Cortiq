-- Run only in an EMPTY, disposable database. All fixtures roll back.
-- 20261231200038: conversions know their page; the page funnel reads real signals and says null when nothing is measured.
BEGIN;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid NOT NULL, aggregate_measurement boolean DEFAULT false, timezone text NOT NULL DEFAULT 'UTC');
CREATE FUNCTION public.site_tz(p_site_id uuid) RETURNS text LANGUAGE sql STABLE AS $$ SELECT timezone FROM public.sites WHERE id = p_site_id $$;
CREATE FUNCTION public.use_site_timezone(p_site_id uuid) RETURNS text LANGUAGE plpgsql AS $$
  BEGIN PERFORM set_config('TimeZone', public.site_tz(p_site_id), true); RETURN public.site_tz(p_site_id); END $$;
CREATE TABLE public.ai_bot_traffic (site_id uuid, url text, bot_type text, request_type text, detected_at timestamptz);
CREATE TABLE public.tracking_sessions (id uuid PRIMARY KEY, site_id uuid, session_id text, started_at timestamptz, referrer text, utm_source text);
CREATE TABLE public.aggregate_sources_daily (site_id uuid, day date, referrer_domain text, utm_source text, visits integer);
CREATE TABLE public.page_views (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid, session_id uuid, url text, viewed_at timestamptz);
CREATE TABLE public.conversion_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid, session_id uuid, page_view_id uuid,
  event_name text, created_at timestamptz DEFAULT now());
CREATE TABLE public.heatmap_data (site_id uuid, url text, interaction_type text, element_text text, created_at timestamptz);
CREATE TABLE public.form_sessions (site_id uuid, session_id text, started_at timestamptz, completed_at timestamptz);
CREATE TABLE public.user_interactions (page_view_id uuid, element_href text, created_at timestamptz);
CREATE TABLE public.site_google_credentials (site_id uuid, is_active boolean, brand_keywords text);
CREATE TABLE public.gsc_data (site_id uuid, period_start date, period_end date, dimension text, value text, clicks integer, impressions integer);
\ir ../../supabase/migrations/20261127000001_ai_influence.sql

INSERT INTO sites (id, user_id) VALUES ('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
                                       ('22222222-2222-4222-8222-222222222222', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
INSERT INTO tracking_sessions (id, site_id, session_id, started_at) VALUES
  ('55555555-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'sess-1', '2026-11-05 10:00Z');
INSERT INTO page_views (id, site_id, session_id, url, viewed_at) VALUES
  ('99999999-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', '55555555-0000-4000-8000-000000000001', 'https://a.se/pricing?utm_source=x', '2026-11-05 10:00Z'),
  ('99999999-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', '55555555-0000-4000-8000-000000000001', 'https://a.se/contact', '2026-11-05 10:05Z');
INSERT INTO ai_bot_traffic VALUES ('11111111-1111-4111-8111-111111111111', 'https://a.se/pricing', 'chatgpt', 'agentic', '2026-11-05 09:00Z');
-- An old row, written before the migration without a page.
INSERT INTO conversion_events (site_id, session_id, event_name, created_at) VALUES
  ('11111111-1111-4111-8111-111111111111', '55555555-0000-4000-8000-000000000001', 'old', '2026-11-05 10:02Z');

\ir ../../supabase/migrations/20261231200038_conversion_page_and_page_funnel.sql

INSERT INTO conversion_events (site_id, session_id, event_name, created_at) VALUES
  ('11111111-1111-4111-8111-111111111111', '55555555-0000-4000-8000-000000000001', 'new', '2026-11-05 10:06Z'),
  ('11111111-1111-4111-8111-111111111111', NULL, 'no visit', '2026-11-05 10:07Z');

SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
DO $$
DECLARE a uuid := '11111111-1111-4111-8111-111111111111'; b uuid := '22222222-2222-4222-8222-222222222222'; r jsonb;
BEGIN
  ASSERT (SELECT page_view_id FROM conversion_events WHERE event_name = 'old') = '99999999-0000-4000-8000-000000000001', 'old rows are filled in';
  ASSERT (SELECT page_view_id FROM conversion_events WHERE event_name = 'new') = '99999999-0000-4000-8000-000000000002', 'the trigger sets the page';
  ASSERT (SELECT page_view_id FROM conversion_events WHERE event_name = 'no visit') IS NULL, 'no visit, no page';

  r := public.get_ai_influence(a, '2026-11-01', '2026-11-30')->'conversions';
  ASSERT r = '{"total": 3, "withPage": 2, "onAiReadPages": 1}'::jsonb, 'influence: ' || r::text;

  r := public.get_page_funnel(a, 'https://a.se/pricing', '2026-11-01', '2026-11-30');
  ASSERT (r->>'page_visits')::int = 1, 'the query string does not split a page: ' || r::text;
  ASSERT r->>'form_starts' IS NULL AND r->>'total_clicks' IS NULL AND r->>'phone_clicks' IS NULL, 'nothing measured is null, not 0: ' || r::text;

  INSERT INTO heatmap_data VALUES (a, 'https://a.se/contact', 'click', 'Skicka', '2026-11-05 10:06Z'), (a, 'https://a.se/contact', 'scroll', NULL, '2026-11-05 10:06Z');
  INSERT INTO form_sessions VALUES (a, 'sess-1', '2026-11-05 10:05:30Z', '2026-11-05 10:06Z'), (a, 'sess-1', '2026-11-05 10:05:40Z', NULL);
  INSERT INTO user_interactions VALUES ('99999999-0000-4000-8000-000000000002', 'tel:', '2026-11-05 10:06Z');
  r := public.get_page_funnel(a, 'https://a.se/contact', '2026-11-01', '2026-11-30');
  ASSERT r = '{"page_visits": 1, "total_clicks": 1, "form_starts": 2, "form_submissions": 1, "phone_clicks": 1, "email_clicks": 0}'::jsonb, 'contact: ' || r::text;
  r := public.get_page_funnel(a, 'https://a.se/pricing', '2026-11-01', '2026-11-30');
  ASSERT (r->>'form_starts')::int = 0 AND (r->>'total_clicks')::int = 0, 'measured on the site, none here = a real 0: ' || r::text;
  r := public.get_page_funnel(b, 'https://b.se/', '2026-11-01', '2026-11-30');
  ASSERT (r->>'page_visits')::int = 0 AND r->>'form_starts' IS NULL, 'another site''s data does not count: ' || r::text;

  PERFORM set_config('request.jwt.claim.sub', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', true);
  BEGIN
    PERFORM public.get_page_funnel(a, 'https://a.se/', '2026-11-01', '2026-11-30');
    ASSERT false, 'non-owner must be refused';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  ASSERT NOT has_function_privilege('anon', 'public.get_page_funnel(uuid,text,date,date)', 'EXECUTE'), 'anon funnel';
  ASSERT NOT has_function_privilege('authenticated', 'public.page_view_at(uuid,timestamptz)', 'EXECUTE'), 'helper is internal';
END $$;
ROLLBACK;
