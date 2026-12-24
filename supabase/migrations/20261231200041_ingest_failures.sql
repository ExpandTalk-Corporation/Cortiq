-- A page view that could not be stored is counted, so a gap in the numbers is visible to the site's owner.
CREATE TABLE IF NOT EXISTS public.ingest_failures_daily (
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  day date NOT NULL,                       -- the site's local day
  kind text NOT NULL CHECK (kind IN ('page_view')),
  failures integer NOT NULL DEFAULT 0,
  last_failed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, day, kind)
);
ALTER TABLE public.ingest_failures_daily ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ingest_failures_daily FROM anon, authenticated;
GRANT SELECT ON public.ingest_failures_daily TO authenticated;
GRANT ALL ON public.ingest_failures_daily TO service_role;
DROP POLICY IF EXISTS "Owners read ingest failures" ON public.ingest_failures_daily;
CREATE POLICY "Owners read ingest failures" ON public.ingest_failures_daily FOR SELECT TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = (SELECT auth.uid())));

CREATE OR REPLACE FUNCTION public.record_ingest_failure(p_site_id uuid, p_kind text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.ingest_failures_daily AS f (site_id, day, kind, failures)
  VALUES (p_site_id, (now() AT TIME ZONE public.site_tz(p_site_id))::date, p_kind, 1)
  ON CONFLICT (site_id, day, kind) DO UPDATE SET failures = f.failures + 1, last_failed_at = now();
  -- Same length as the change log: long enough to explain a gap in a year-on-year comparison.
  DELETE FROM public.ingest_failures_daily WHERE site_id = p_site_id AND day < current_date - 400;
$$;
REVOKE ALL ON FUNCTION public.record_ingest_failure(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_ingest_failure(uuid, text) TO service_role;
