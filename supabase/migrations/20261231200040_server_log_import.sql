-- Server log import: the file is counted in the Edge Function and stored in one transaction, so an import is all or
-- nothing and the same file cannot be counted twice. The old path called an RPC per line, counted every request as a
-- new visitor and guessed countries from the first IP octet.

ALTER TABLE public.server_log_imports ADD COLUMN IF NOT EXISTS content_hash text;
CREATE UNIQUE INDEX IF NOT EXISTS server_log_imports_once ON public.server_log_imports (site_id, content_hash)
  WHERE status = 'completed' AND content_hash IS NOT NULL;

ALTER TABLE public.server_log_analytics ADD COLUMN IF NOT EXISTS load_time_samples integer NOT NULL DEFAULT 0;
COMMENT ON COLUMN public.server_log_analytics.load_time_samples IS 'Page views with a load time; 0 = avg_load_time_ms is not measured.';
UPDATE public.server_log_analytics SET avg_load_time_ms = NULL WHERE avg_load_time_ms = 0;
UPDATE public.server_log_analytics SET load_time_samples = page_views WHERE avg_load_time_ms IS NOT NULL AND load_time_samples = 0;

CREATE OR REPLACE FUNCTION public.apply_server_log_import(p_import_id uuid, p_rows jsonb, p_total integer, p_processed integer, p_failed integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_site uuid;
BEGIN
  UPDATE public.server_log_imports
     SET status = 'completed', total_lines = p_total, processed_lines = p_processed, failed_lines = p_failed, completed_at = now()
   WHERE id = p_import_id AND status = 'processing'
  RETURNING site_id INTO v_site;   -- unique_violation here = the same content is already counted
  IF v_site IS NULL THEN RAISE EXCEPTION 'import is not open' USING ERRCODE = '55000'; END IF;

  -- '' and 'XX' instead of null: the unique key treats nulls as different rows.
  INSERT INTO public.server_log_analytics AS a (site_id, date, url, device_type, browser, country_code, referrer_domain,
      page_views, unique_visitors, avg_load_time_ms, load_time_samples, status_2xx, status_3xx, status_4xx, status_5xx)
  SELECT v_site, r.date, r.url, r.device_type, r.browser, 'XX', r.referrer_domain, r.page_views, r.unique_visitors,
         round(r.load_time_sum / nullif(r.load_time_samples, 0))::integer, r.load_time_samples,
         r.status_2xx, r.status_3xx, r.status_4xx, r.status_5xx
    FROM jsonb_to_recordset(p_rows) AS r(date date, url text, device_type text, browser text, referrer_domain text,
         page_views integer, unique_visitors integer, load_time_sum numeric, load_time_samples integer,
         status_2xx integer, status_3xx integer, status_4xx integer, status_5xx integer)
  ON CONFLICT (site_id, date, url, device_type, browser, country_code, referrer_domain) DO UPDATE SET
    page_views = a.page_views + EXCLUDED.page_views,
    unique_visitors = a.unique_visitors + EXCLUDED.unique_visitors,
    avg_load_time_ms = round((coalesce(a.avg_load_time_ms, 0)::numeric * a.load_time_samples
                              + coalesce(EXCLUDED.avg_load_time_ms, 0)::numeric * EXCLUDED.load_time_samples)
                             / nullif(a.load_time_samples + EXCLUDED.load_time_samples, 0))::integer,
    load_time_samples = a.load_time_samples + EXCLUDED.load_time_samples,
    status_2xx = a.status_2xx + EXCLUDED.status_2xx, status_3xx = a.status_3xx + EXCLUDED.status_3xx,
    status_4xx = a.status_4xx + EXCLUDED.status_4xx, status_5xx = a.status_5xx + EXCLUDED.status_5xx,
    updated_at = now();
END $$;
REVOKE ALL ON FUNCTION public.apply_server_log_import(uuid, jsonb, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_server_log_import(uuid, jsonb, integer, integer, integer) TO service_role;

DROP FUNCTION IF EXISTS public.increment_server_log_analytics(uuid, date, text, text, text, text, text, integer, integer);
-- Imports that never finished.
UPDATE public.server_log_imports SET status = 'failed', error_message = coalesce(error_message, 'The import was interrupted')
 WHERE status = 'processing' AND created_at < now() - interval '1 hour';
