-- Replace the broken `gdpr-data-cleanup` cron with a database-only retention job.
--
-- 20250806095953 scheduled `gdpr-data-cleanup` to POST to the Edge Function with the literal header
-- `Bearer YOUR_SUPABASE_ANON_KEY`, so every run was rejected and none of its deletes ever happened.
-- run_data_retention() (daily-data-retention, 03:00 UTC) already covers tracking_sessions, heatmap_data
-- and page_views per site. It does not cover the rest of what the function was meant to delete:
--
--   cookie_consents      older than 2 years (Privacy policy promises 2 years)
--   data_requests        older than 3 years, or completed and processed more than 1 year ago
--   consent_validations  older than 30 days
--   dashboard_insights   expired, or older than 90 days
--   form_sessions        older than the site's retention (gdpr_settings.data_retention_days, default 365)
--
-- That work needs no HTTP call or secret, so instead of rescheduling the Edge Function with a vault-backed
-- key, it moves into run_gdpr_log_retention() and runs from pg_cron. The Edge Function is deleted.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'gdpr-data-cleanup') THEN
    PERFORM cron.unschedule('gdpr-data-cleanup');
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.run_gdpr_log_retention()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  results   jsonb := '{}';
  del_count bigint;
  site_rec  record;
  cutoff    timestamptz;
begin
  begin
    delete from cookie_consents where created_at < now() - interval '2 years';
    get diagnostics del_count = row_count;
    results := results || jsonb_build_object('cookie_consents', del_count);
  exception when others then raise warning 'gdpr retention cookie_consents failed: %', sqlerrm; end;

  begin
    delete from data_requests
    where created_at < now() - interval '3 years'
       or (status = 'completed' and processed_at < now() - interval '1 year');
    get diagnostics del_count = row_count;
    results := results || jsonb_build_object('data_requests', del_count);
  exception when others then raise warning 'gdpr retention data_requests failed: %', sqlerrm; end;

  begin
    delete from consent_validations where created_at < now() - interval '30 days';
    get diagnostics del_count = row_count;
    results := results || jsonb_build_object('consent_validations', del_count);
  exception when others then raise warning 'gdpr retention consent_validations failed: %', sqlerrm; end;

  begin
    delete from dashboard_insights
    where expires_at < now() or created_at < now() - interval '90 days';
    get diagnostics del_count = row_count;
    results := results || jsonb_build_object('dashboard_insights', del_count);
  exception when others then raise warning 'gdpr retention dashboard_insights failed: %', sqlerrm; end;

  for site_rec in
    select s.id as site_id, coalesce(g.data_retention_days, 365) as retention_days
    from sites s
    left join gdpr_settings g on g.site_id = s.id
  loop
    cutoff := now() - (site_rec.retention_days || ' days')::interval;
    begin
      delete from form_sessions where site_id = site_rec.site_id and created_at < cutoff;
      get diagnostics del_count = row_count;
      results := results || jsonb_build_object('form_sessions', coalesce((results->>'form_sessions')::int, 0) + del_count);
    exception when others then raise warning 'gdpr retention form_sessions failed for %: %', site_rec.site_id, sqlerrm; end;
  end loop;

  return results;
end;
$function$;

REVOKE ALL ON FUNCTION public.run_gdpr_log_retention() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_gdpr_log_retention() TO service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'gdpr-log-retention') THEN
      PERFORM cron.unschedule('gdpr-log-retention');
    END IF;
    PERFORM cron.schedule('gdpr-log-retention', '15 3 * * *', 'select public.run_gdpr_log_retention()');
  END IF;
END $$;
