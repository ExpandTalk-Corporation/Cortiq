-- Measurement Intelligence PR 1b (spec 2026-12-16-measurement-intelligence-design.md §4.2): GA4 import run contract.
-- * One running import per site and source (unique partial index); ga4-import answers 409 import_running.
-- * A truncated run must say how far it is complete (p_through); complete_through records it, so coverage can tell
--   a day GA4 returned in full from one it never returned.
-- * An older run that commits after a newer one never overwrites the newer run's days: those days are skipped and
--   counted in skipped_days; a run whose every day is skipped is 'superseded'.
-- * get_import_coverage(): which vendor days an import covers. Consumer: triangulation (PR 2).
-- Idempotent.

ALTER TABLE public.external_import_runs
  ADD COLUMN IF NOT EXISTS skipped_days integer NOT NULL DEFAULT 0 CHECK (skipped_days >= 0),
  ADD COLUMN IF NOT EXISTS complete_through date;

-- Runs finished before this migration: an ok run covered its whole range. A truncated run's limit was not stored,
-- so it stays null (= covers nothing).
UPDATE public.external_import_runs SET complete_through = date_to
 WHERE status = 'ok' AND complete_through IS NULL;

ALTER TABLE public.external_import_runs DROP CONSTRAINT IF EXISTS external_import_runs_status_check;
ALTER TABLE public.external_import_runs ADD CONSTRAINT external_import_runs_status_check
  CHECK (status IN ('running', 'ok', 'truncated', 'superseded', 'failed'));

CREATE UNIQUE INDEX IF NOT EXISTS external_import_runs_one_running
  ON public.external_import_runs (site_id, source) WHERE status = 'running';

-- Replaces the run's site/source/day range with p_rows and closes the run. Rows outside the range are ignored;
-- rows that share a key after path masking are summed. A run can be finished once.
-- p_through (required for a truncated run): the last day GA4 returned completely. Days after it are neither deleted
-- nor written. Days a newer finished run covers (its date_from..complete_through) are skipped as well.
CREATE OR REPLACE FUNCTION public.replace_external_conversions(p_run_id uuid, p_rows jsonb, p_status text,
                                                               p_through date DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_run  public.external_import_runs%ROWTYPE;
  v_n    integer;
  v_to   date;
  v_skip date[];
  v_days integer;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('ok', 'truncated') THEN
    RAISE EXCEPTION 'invalid status %', p_status;
  END IF;
  IF p_status = 'truncated' AND p_through IS NULL THEN
    RAISE EXCEPTION 'a truncated run needs p_through';
  END IF;
  SELECT * INTO v_run FROM public.external_import_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND OR v_run.status <> 'running' THEN
    RAISE EXCEPTION 'run % is not running', p_run_id;
  END IF;
  -- Two imports of the same site and source commit one after the other.
  PERFORM pg_advisory_xact_lock(hashtextextended('external_conversions:' || v_run.site_id::text || ':' || v_run.source, 0));
  v_to := least(v_run.date_to, coalesce(p_through, v_run.date_to));
  v_days := greatest(v_to - v_run.date_from + 1, 0);

  SELECT coalesce(array_agg(g.d::date), '{}') INTO v_skip
    FROM generate_series(v_run.date_from, v_to, interval '1 day') AS g(d)
   WHERE EXISTS (SELECT 1 FROM public.external_import_runs r
                  WHERE r.site_id = v_run.site_id AND r.source = v_run.source AND r.id <> v_run.id
                    AND r.status IN ('ok', 'truncated') AND r.started_at > v_run.started_at
                    AND g.d::date BETWEEN r.date_from AND r.complete_through);

  DELETE FROM public.external_conversions_daily
   WHERE site_id = v_run.site_id AND source = v_run.source AND day BETWEEN v_run.date_from AND v_to
     AND NOT (day = ANY (v_skip));

  INSERT INTO public.external_conversions_daily
    (site_id, source, day, event_name, source_medium, device, page_path, conversions, event_count, run_id)
  SELECT v_run.site_id, v_run.source, x.day, x.event_name, coalesce(x.source_medium, ''), coalesce(x.device, ''),
         coalesce(nullif(x.page_path, ''), '/'), sum(x.conversions), sum(coalesce(x.event_count, 0)), v_run.id
    FROM jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb))
         AS x(day date, event_name text, source_medium text, device text, page_path text, conversions numeric, event_count bigint)
   WHERE x.day BETWEEN v_run.date_from AND v_to AND NOT (x.day = ANY (v_skip))
     AND coalesce(x.event_name, '') <> '' AND x.conversions > 0
   GROUP BY x.day, x.event_name, coalesce(x.source_medium, ''), coalesce(x.device, ''), coalesce(nullif(x.page_path, ''), '/');
  GET DIAGNOSTICS v_n = ROW_COUNT;

  UPDATE public.external_import_runs
     SET status = CASE WHEN v_days > 0 AND cardinality(v_skip) = v_days THEN 'superseded' ELSE p_status END,
         rows = v_n, skipped_days = cardinality(v_skip),
         complete_through = CASE WHEN v_to >= v_run.date_from THEN v_to END,
         finished_at = now()
   WHERE id = v_run.id;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.replace_external_conversions(uuid, jsonb, text, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_external_conversions(uuid, jsonb, text, date) TO service_role;

-- Which vendor days (GA4 property days, never shifted to the site zone) an import covers: measured when an ok or
-- truncated run returned the day in full, else unknown. RLS on external_import_runs: another user sees only unknown.
CREATE OR REPLACE FUNCTION public.get_import_coverage(p_site_id uuid, p_source text, p_from date, p_to date)
RETURNS TABLE(day date, coverage text)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = ''
AS $$
#variable_conflict use_column
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to OR p_to - p_from > 400 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT g.d::date,
         CASE WHEN EXISTS (SELECT 1 FROM public.external_import_runs r
                            WHERE r.site_id = p_site_id AND r.source = p_source AND r.status IN ('ok', 'truncated')
                              AND g.d::date BETWEEN r.date_from AND r.complete_through)
              THEN 'measured' ELSE 'unknown' END
    FROM generate_series(p_from, p_to, interval '1 day') AS g(d)
   ORDER BY 1;
END;
$$;
REVOKE ALL ON FUNCTION public.get_import_coverage(uuid, text, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_import_coverage(uuid, text, date, date) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
