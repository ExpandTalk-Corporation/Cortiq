-- Run only in an EMPTY, disposable database. All fixtures roll back.
BEGIN;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid NOT NULL);
CREATE FUNCTION public.site_tz(p uuid) RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'Europe/Stockholm'::text $$;
CREATE TABLE public.server_log_imports (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid, filename text, log_format text,
  total_lines integer, processed_lines integer, failed_lines integer, status text DEFAULT 'processing', error_message text,
  created_at timestamptz DEFAULT now(), completed_at timestamptz);
CREATE TABLE public.server_log_analytics (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid, date date, url text,
  page_views integer DEFAULT 0, unique_visitors integer DEFAULT 0, device_type text, browser text, country_code text, referrer_domain text,
  avg_load_time_ms integer, status_2xx integer DEFAULT 0, status_3xx integer DEFAULT 0, status_4xx integer DEFAULT 0, status_5xx integer DEFAULT 0,
  updated_at timestamptz DEFAULT now(), UNIQUE (site_id, date, url, device_type, browser, country_code, referrer_domain));
INSERT INTO sites VALUES ('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
\ir ../../supabase/migrations/20261231200040_server_log_import.sql
\ir ../../supabase/migrations/20261231200041_ingest_failures.sql
DO $$
DECLARE
  a uuid := '11111111-1111-4111-8111-111111111111'; i1 uuid; i2 uuid; i3 uuid; r public.server_log_analytics;
  rows jsonb := '[{"date":"2026-01-10","url":"/","device_type":"desktop","browser":"Chrome","referrer_domain":"","page_views":3,"unique_visitors":2,
                   "load_time_sum":300,"load_time_samples":1,"status_2xx":3,"status_3xx":0,"status_4xx":0,"status_5xx":0}]';
BEGIN
  INSERT INTO server_log_imports (site_id, content_hash) VALUES (a, 'h1') RETURNING id INTO i1;
  PERFORM public.apply_server_log_import(i1, rows, 3, 3, 0);
  INSERT INTO server_log_imports (site_id, content_hash) VALUES (a, 'h1') RETURNING id INTO i2;
  BEGIN
    PERFORM public.apply_server_log_import(i2, rows, 3, 3, 0);
    ASSERT false, 'the same content must be refused';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  INSERT INTO server_log_imports (site_id, content_hash) VALUES (a, 'h2') RETURNING id INTO i3;
  PERFORM public.apply_server_log_import(i3, jsonb_set(jsonb_set(rows, '{0,load_time_sum}', '300'), '{0,load_time_samples}', '3'), 3, 3, 0);
  SELECT * INTO r FROM server_log_analytics;
  ASSERT r.page_views = 6 AND r.unique_visitors = 4, 'one row, two files: ' || r::text;
  ASSERT r.avg_load_time_ms = 150 AND r.load_time_samples = 4, 'weighted by samples: ' || r::text;

  PERFORM public.record_ingest_failure(a, 'page_view');
  PERFORM public.record_ingest_failure(a, 'page_view');
  ASSERT (SELECT failures FROM ingest_failures_daily) = 2, 'failures are counted';
  ASSERT NOT has_function_privilege('authenticated', 'public.record_ingest_failure(uuid,text)', 'EXECUTE'), 'service only';
  ASSERT NOT has_function_privilege('authenticated', 'public.apply_server_log_import(uuid,jsonb,integer,integer,integer)', 'EXECUTE'), 'service only';
END $$;
ROLLBACK;
