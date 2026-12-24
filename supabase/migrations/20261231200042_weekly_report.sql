-- Weekly report by email: opt-in per site, to the site owner only. The weekly-report function reads the numbers with
-- get_measurement_series, so a day without a signal is "not measured" and never 0. Nothing is sent until Resend is set up.
CREATE TABLE IF NOT EXISTS public.weekly_report_settings (
  site_id uuid PRIMARY KEY REFERENCES public.sites(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  enabled_at timestamptz,
  last_week date,              -- Monday of the last reported week; claimed before the email is sent
  last_sent_at timestamptz
);
ALTER TABLE public.weekly_report_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.weekly_report_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT (site_id, enabled), UPDATE (site_id, enabled) ON public.weekly_report_settings TO authenticated;
GRANT ALL ON public.weekly_report_settings TO service_role;
DROP POLICY IF EXISTS "Owners manage their weekly report" ON public.weekly_report_settings;
CREATE POLICY "Owners manage their weekly report" ON public.weekly_report_settings FOR ALL TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = (SELECT auth.uid())))
  WITH CHECK (site_id IN (SELECT id FROM public.sites WHERE user_id = (SELECT auth.uid())));

CREATE OR REPLACE FUNCTION public.weekly_report_enabled_at() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.enabled AND (TG_OP = 'INSERT' OR NOT OLD.enabled) THEN NEW.enabled_at := now(); END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS weekly_report_enabled_at ON public.weekly_report_settings;
CREATE TRIGGER weekly_report_enabled_at BEFORE INSERT OR UPDATE ON public.weekly_report_settings
  FOR EACH ROW EXECUTE FUNCTION public.weekly_report_enabled_at();

-- Sites whose report is due: Monday 07:00 to Tuesday 24:00 in the site's time zone, once per week, and only
-- weeks that ended after the owner turned the report on.
CREATE OR REPLACE FUNCTION public.weekly_reports_due(p_now timestamptz DEFAULT now())
RETURNS TABLE (site_id uuid, domain text, user_id uuid, week_start date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.id, s.domain, s.user_id, m.monday - 7
    FROM public.weekly_report_settings w
    JOIN public.sites s ON s.id = w.site_id
    CROSS JOIN LATERAL (SELECT p_now AT TIME ZONE public.site_tz(s.id) AS local_now) t
    CROSS JOIN LATERAL (SELECT date_trunc('week', t.local_now)::date AS monday) m
   WHERE w.enabled AND s.is_active
     AND t.local_now >= m.monday + time '07:00' AND t.local_now < m.monday + 2
     AND (w.enabled_at AT TIME ZONE public.site_tz(s.id)) < m.monday
     AND (w.last_week IS NULL OR w.last_week < m.monday - 7)
$$;
REVOKE ALL ON FUNCTION public.weekly_reports_due(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.weekly_reports_due(timestamptz) TO service_role;

-- True for one caller per site and week, so two overlapping runs cannot send the same report twice.
CREATE OR REPLACE FUNCTION public.claim_weekly_report(p_site_id uuid, p_week date) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  WITH claimed AS (
    UPDATE public.weekly_report_settings SET last_week = p_week
     WHERE site_id = p_site_id AND enabled AND (last_week IS NULL OR last_week < p_week) RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM claimed)
$$;
REVOKE ALL ON FUNCTION public.claim_weekly_report(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_weekly_report(uuid, date) TO service_role;

-- Cron auth as for site-uptime: a random secret in Vault, sent in x-cron-secret.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'supabase_vault') THEN
    IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'weekly_report_cron_secret') THEN
      PERFORM vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'weekly_report_cron_secret',
        'x-cron-secret for the weekly-report cron job → weekly-report Edge Function');
    END IF;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.weekly_report_cron_secret_matches(p_secret text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_secret IS NULL OR length(p_secret) < 32 THEN RETURN false; END IF;
  RETURN EXISTS (SELECT 1 FROM vault.decrypted_secrets
                  WHERE name = 'weekly_report_cron_secret' AND decrypted_secret = p_secret);
EXCEPTION WHEN undefined_table OR invalid_schema_name THEN RETURN false;
END $$;
REVOKE ALL ON FUNCTION public.weekly_report_cron_secret_matches(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.weekly_report_cron_secret_matches(text) TO service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net')
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'supabase_vault') THEN
    PERFORM cron.schedule('weekly-report', '20 * * * *', $job$
      SELECT net.http_post(
        url := 'https://cxmkdtgfocgbfizawlwa.supabase.co/functions/v1/weekly-report',
        headers := jsonb_build_object('Content-Type', 'application/json',
          'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'weekly_report_cron_secret')),
        body := '{}'::jsonb, timeout_milliseconds := 120000);
      $job$);
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
