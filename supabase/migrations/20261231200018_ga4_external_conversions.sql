-- GA4 import target (spec 2026-12-16-measurement-intelligence-design.md §4).
-- GA4 conversions are stored per GA4 day (the property's own time zone: a vendor day, never a site day) in
-- external_conversions_daily, not in conversion_events. A re-import replaces the run's day range in one transaction,
-- so running any range again refreshes it instead of adding to it. Prod had 0 ga4_import rows when this was written.

CREATE TABLE IF NOT EXISTS public.external_import_runs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id     uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  source      text NOT NULL CHECK (source IN ('ga4')),
  date_from   date NOT NULL,
  date_to     date NOT NULL CHECK (date_to >= date_from),
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  status      text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'ok', 'truncated', 'failed')),
  rows        integer NOT NULL DEFAULT 0 CHECK (rows >= 0),
  error       text CHECK (error IS NULL OR length(error) <= 100)
);
CREATE INDEX IF NOT EXISTS external_import_runs_site ON public.external_import_runs (site_id, started_at DESC);

CREATE TABLE IF NOT EXISTS public.external_conversions_daily (
  site_id       uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  source        text NOT NULL CHECK (source IN ('ga4')),
  day           date NOT NULL,
  event_name    text NOT NULL CHECK (length(event_name) BETWEEN 1 AND 200),
  source_medium text NOT NULL DEFAULT '' CHECK (length(source_medium) <= 200),
  device        text NOT NULL DEFAULT '' CHECK (length(device) <= 50),
  page_path     text NOT NULL DEFAULT '/' CHECK (length(page_path) BETWEEN 1 AND 512),
  conversions   numeric NOT NULL CHECK (conversions >= 0),
  event_count   bigint NOT NULL DEFAULT 0 CHECK (event_count >= 0),
  -- SET NULL: runs are kept 400 days, daily rows as long as the site's retention.
  run_id        uuid REFERENCES public.external_import_runs(id) ON DELETE SET NULL,
  imported_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, source, day, event_name, source_medium, device, page_path)
);

ALTER TABLE public.external_import_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.external_conversions_daily ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Owners read import runs" ON public.external_import_runs;
CREATE POLICY "Owners read import runs" ON public.external_import_runs FOR SELECT TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));
DROP POLICY IF EXISTS "Owners read external conversions" ON public.external_conversions_daily;
CREATE POLICY "Owners read external conversions" ON public.external_conversions_daily FOR SELECT TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));
REVOKE ALL ON public.external_import_runs, public.external_conversions_daily FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.external_import_runs, public.external_conversions_daily TO authenticated;
GRANT ALL ON public.external_import_runs, public.external_conversions_daily TO service_role;

-- Replaces the run's site/source/day range with p_rows and closes the run. Rows outside the range are ignored;
-- rows that share a key after path masking are summed. A run can be finished once.
-- p_through (a truncated run): the last day GA4 returned completely. Days after it are neither deleted nor written,
-- so a cut-off import never wipes days an earlier import stored in full.
CREATE OR REPLACE FUNCTION public.replace_external_conversions(p_run_id uuid, p_rows jsonb, p_status text,
                                                               p_through date DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_run public.external_import_runs%ROWTYPE;
  v_n   integer;
  v_to  date;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('ok', 'truncated') THEN
    RAISE EXCEPTION 'invalid status %', p_status;
  END IF;
  SELECT * INTO v_run FROM public.external_import_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND OR v_run.status <> 'running' THEN
    RAISE EXCEPTION 'run % is not running', p_run_id;
  END IF;
  -- Two imports of the same site and source run one after the other.
  PERFORM pg_advisory_xact_lock(hashtext('external_conversions:' || v_run.site_id::text || ':' || v_run.source));
  v_to := least(v_run.date_to, coalesce(p_through, v_run.date_to));

  DELETE FROM public.external_conversions_daily
   WHERE site_id = v_run.site_id AND source = v_run.source AND day BETWEEN v_run.date_from AND v_to;

  INSERT INTO public.external_conversions_daily
    (site_id, source, day, event_name, source_medium, device, page_path, conversions, event_count, run_id)
  SELECT v_run.site_id, v_run.source, x.day, x.event_name, coalesce(x.source_medium, ''), coalesce(x.device, ''),
         coalesce(nullif(x.page_path, ''), '/'), sum(x.conversions), sum(coalesce(x.event_count, 0)), v_run.id
    FROM jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb))
         AS x(day date, event_name text, source_medium text, device text, page_path text, conversions numeric, event_count bigint)
   WHERE x.day BETWEEN v_run.date_from AND v_to
     AND coalesce(x.event_name, '') <> '' AND x.conversions > 0
   GROUP BY x.day, x.event_name, coalesce(x.source_medium, ''), coalesce(x.device, ''), coalesce(nullif(x.page_path, ''), '/');
  GET DIAGNOSTICS v_n = ROW_COUNT;

  UPDATE public.external_import_runs SET status = p_status, rows = v_n, finished_at = now() WHERE id = v_run.id;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.replace_external_conversions(uuid, jsonb, text, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_external_conversions(uuid, jsonb, text, date) TO service_role;

-- First-party conversion counts never mix in imported rows again (every reader of conversion_events counts rows).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversion_events_not_ga4_import') THEN
    ALTER TABLE public.conversion_events
      ADD CONSTRAINT conversion_events_not_ga4_import CHECK (event_type <> 'ga4_import');
  END IF;
END $$;

-- Retention for Measurement Intelligence tables (later PRs redefine this function to add theirs). Same site cutoff
-- as run_data_retention(): gdpr_settings.data_retention_days, default 365.
CREATE OR REPLACE FUNCTION public.measurement_intel_retention()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_timed_out bigint;
  v_daily     bigint;
  v_runs      bigint;
BEGIN
  -- A function that died mid-import leaves its run 'running'; close it so it can never be finished later.
  UPDATE public.external_import_runs SET status = 'failed', error = 'timeout', finished_at = now()
   WHERE status = 'running' AND started_at < now() - interval '1 hour';
  GET DIAGNOSTICS v_timed_out = ROW_COUNT;

  DELETE FROM public.external_conversions_daily e
   USING public.sites s LEFT JOIN public.gdpr_settings g ON g.site_id = s.id
   WHERE e.site_id = s.id AND e.day < (now() - make_interval(days => coalesce(g.data_retention_days, 365)))::date;
  GET DIAGNOSTICS v_daily = ROW_COUNT;

  DELETE FROM public.external_import_runs WHERE started_at < now() - interval '400 days';
  GET DIAGNOSTICS v_runs = ROW_COUNT;

  RETURN jsonb_build_object('external_conversions_daily', v_daily, 'external_import_runs', v_runs,
                            'runs_timed_out', v_timed_out);
END;
$$;
REVOKE ALL ON FUNCTION public.measurement_intel_retention() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.measurement_intel_retention() TO service_role;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('measurement-intel-retention', '25 4 * * *', 'SELECT public.measurement_intel_retention()');
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
