-- 20261231200042: due once per week in the site's own time zone, only for sites that turned it on, claimed once.
BEGIN;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
GRANT USAGE ON SCHEMA auth, public TO authenticated;
CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid NOT NULL, domain text, is_active boolean DEFAULT true, timezone text NOT NULL);
GRANT SELECT ON public.sites TO authenticated;
CREATE FUNCTION public.site_tz(p_site_id uuid) RETURNS text LANGUAGE sql STABLE AS $$ SELECT timezone FROM public.sites WHERE id = p_site_id $$;
\ir ../../supabase/migrations/20261231200042_weekly_report.sql
INSERT INTO sites VALUES ('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'a.test', true, 'Europe/Stockholm'),
                         ('22222222-2222-4222-8222-222222222222', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'b.test', true, 'America/New_York');

SELECT set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SET LOCAL ROLE authenticated;
INSERT INTO weekly_report_settings (site_id, enabled) VALUES ('11111111-1111-4111-8111-111111111111', true)
  ON CONFLICT (site_id) DO UPDATE SET enabled = EXCLUDED.enabled;
DO $$ BEGIN
  BEGIN INSERT INTO weekly_report_settings (site_id, enabled) VALUES ('22222222-2222-4222-8222-222222222222', true);
    RAISE EXCEPTION 'another owner''s site was accepted';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN UPDATE weekly_report_settings SET last_week = NULL; RAISE EXCEPTION 'last_week is writable';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
RESET ROLE;
INSERT INTO weekly_report_settings (site_id, enabled) VALUES ('22222222-2222-4222-8222-222222222222', true);

DO $$
DECLARE a uuid := '11111111-1111-4111-8111-111111111111'; b uuid := '22222222-2222-4222-8222-222222222222';
BEGIN
  ASSERT (SELECT bool_and(enabled_at IS NOT NULL) FROM weekly_report_settings), 'enabled_at is stamped';
  UPDATE weekly_report_settings SET enabled_at = '2027-01-06 12:00Z';
  -- Monday 11 January 2027, 07:30 in Stockholm = 01:30 in New York.
  ASSERT (SELECT array_agg(site_id) FROM weekly_reports_due('2027-01-11 06:30Z')) = ARRAY[a], 'only the site where it is 07:00';
  ASSERT (SELECT week_start FROM weekly_reports_due('2027-01-11 06:30Z')) = '2027-01-04', 'the week that just ended';
  ASSERT (SELECT count(*) FROM weekly_reports_due('2027-01-11 12:30Z')) = 2, 'New York from 07:00 local';
  ASSERT NOT EXISTS (SELECT 1 FROM weekly_reports_due('2027-01-14 12:00Z')), 'never in the middle of a week';
  UPDATE weekly_report_settings SET enabled_at = '2027-01-11 04:30Z' WHERE site_id = b;
  ASSERT EXISTS (SELECT 1 FROM weekly_reports_due('2027-01-11 12:30Z') WHERE site_id = b), 'turned on Sunday evening local time';
  UPDATE weekly_report_settings SET enabled_at = '2027-01-11 12:15Z' WHERE site_id = b;
  ASSERT NOT EXISTS (SELECT 1 FROM weekly_reports_due('2027-01-11 12:30Z') WHERE site_id = b), 'turned on after the week ended';
  ASSERT claim_weekly_report(a, '2027-01-04') AND NOT claim_weekly_report(a, '2027-01-04'), 'one claim per week';
  ASSERT NOT EXISTS (SELECT 1 FROM weekly_reports_due('2027-01-11 07:30Z') WHERE site_id = a), 'claimed = not due';
  ASSERT EXISTS (SELECT 1 FROM weekly_reports_due('2027-01-18 07:30Z') WHERE site_id = a), 'due again next week';
  UPDATE weekly_report_settings SET enabled = false WHERE site_id = a;
  ASSERT NOT EXISTS (SELECT 1 FROM weekly_reports_due('2027-01-18 07:30Z') WHERE site_id = a), 'off = nothing';
END $$;
ROLLBACK;
