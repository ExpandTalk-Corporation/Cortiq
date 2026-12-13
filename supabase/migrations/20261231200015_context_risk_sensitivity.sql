-- Context privacy risk, phase 3 (spec docs/superpowers/specs/2026-12-12-context-privacy-risk-design.md §3.2, §3.3, §5).
-- Owner-only sensitivity data. Until lawyer questions L14/L15 are answered, everything here is readable only for sites
-- an admin has put in privacy_risk_test_sites; the worker writes only for those sites.

-- Re-runnable (scripts/mcp-test/apply-fixtures.sh re-applies it on the test stack).

-- Gate: admin-flagged test sites (same shape as jurisdiction_test_sites).
CREATE TABLE IF NOT EXISTS public.privacy_risk_test_sites (
  site_id uuid PRIMARY KEY REFERENCES public.sites(id) ON DELETE CASCADE,
  flagged_by uuid DEFAULT auth.uid(),
  flagged_at timestamptz NOT NULL DEFAULT now(),
  note text CHECK (note IS NULL OR length(note) <= 200)
);
ALTER TABLE public.privacy_risk_test_sites ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS privacy_risk_test_sites_admin ON public.privacy_risk_test_sites;
CREATE POLICY privacy_risk_test_sites_admin ON public.privacy_risk_test_sites FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin')) WITH CHECK (public.has_role(auth.uid(), 'admin'));
REVOKE ALL ON public.privacy_risk_test_sites FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.privacy_risk_test_sites TO authenticated;

-- True only when the site is in the test programme and the caller owns it (or is an admin).
CREATE OR REPLACE FUNCTION public.privacy_risk_enabled(p_site uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.privacy_risk_test_sites t JOIN public.sites s ON s.id = t.site_id
    WHERE t.site_id = p_site AND (s.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))
  );
$$;
REVOKE ALL ON FUNCTION public.privacy_risk_enabled(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.privacy_risk_enabled(uuid) TO authenticated, service_role;

-- §3.2 industry preset: confirms every page of the site for one art. 9 category.
ALTER TABLE public.sites ADD COLUMN IF NOT EXISTS sensitive_industry text
  CHECK (sensitive_industry IS NULL OR sensitive_industry IN ('racial_ethnic_origin', 'political_opinions', 'religious_beliefs',
    'trade_union', 'genetic_data', 'biometric_data', 'health', 'sex_life_orientation'));

-- §3.3 the customer's decisions and CortIQ's suggestions per path pattern.
CREATE TABLE IF NOT EXISTS public.site_sensitive_paths (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  path_pattern text NOT NULL CHECK (path_pattern ~ '^/' AND length(path_pattern) <= 200 AND path_pattern !~ '\s'),
  category text NOT NULL CHECK (category IN ('racial_ethnic_origin', 'political_opinions', 'religious_beliefs',
    'trade_union', 'genetic_data', 'biometric_data', 'health', 'sex_life_orientation')),
  status text NOT NULL CHECK (status IN ('suggested', 'confirmed', 'rejected')),
  source text NOT NULL DEFAULT 'customer' CHECK (source IN ('term', 'customer')),
  matched_term text CHECK (matched_term IS NULL OR length(matched_term) <= 60),
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (site_id, path_pattern, category)
);
CREATE INDEX IF NOT EXISTS site_sensitive_paths_site_idx ON public.site_sensitive_paths (site_id);
ALTER TABLE public.site_sensitive_paths ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS site_sensitive_paths_owner ON public.site_sensitive_paths;
CREATE POLICY site_sensitive_paths_owner ON public.site_sensitive_paths FOR ALL TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()) AND public.privacy_risk_enabled(site_id))
  WITH CHECK (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()) AND public.privacy_risk_enabled(site_id));
REVOKE ALL ON public.site_sensitive_paths FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.site_sensitive_paths TO authenticated;

-- A signed-in user's insert is always the customer's own decision; only the service role (no auth.uid()) writes
-- term suggestions. Identity columns never change; a status change is stamped.
CREATE OR REPLACE FUNCTION public.site_sensitive_paths_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.status = 'suggested' THEN RAISE EXCEPTION 'customers decide (confirmed or rejected); suggestions come from CortIQ'; END IF;
      NEW.source := 'customer'; NEW.matched_term := NULL; NEW.decided_by := auth.uid(); NEW.decided_at := now();
    ELSE
      IF NEW.site_id <> OLD.site_id OR NEW.path_pattern <> OLD.path_pattern OR NEW.category <> OLD.category
         OR NEW.source <> OLD.source OR NEW.matched_term IS DISTINCT FROM OLD.matched_term THEN
        RAISE EXCEPTION 'only status can change';
      END IF;
      IF NEW.status <> OLD.status THEN NEW.decided_by := auth.uid(); NEW.decided_at := now(); END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS site_sensitive_paths_guard ON public.site_sensitive_paths;
CREATE TRIGGER site_sensitive_paths_guard BEFORE INSERT OR UPDATE ON public.site_sensitive_paths
  FOR EACH ROW EXECUTE FUNCTION public.site_sensitive_paths_guard();

-- §5 owner-only risk section per run. Written by the worker (service role); never part of tracking_check_runs.summary,
-- so the shared report cannot reach it. Deleted with its run.
CREATE TABLE IF NOT EXISTS public.tracking_check_owner_risk (
  run_id uuid PRIMARY KEY REFERENCES public.tracking_check_runs(id) ON DELETE CASCADE,
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  version text NOT NULL,
  data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.tracking_check_owner_risk ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tracking_check_owner_risk_owner ON public.tracking_check_owner_risk;
CREATE POLICY tracking_check_owner_risk_owner ON public.tracking_check_owner_risk FOR SELECT TO authenticated
  USING (
    run_id IN (SELECT id FROM public.tracking_check_runs WHERE user_id = auth.uid())
    AND site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid())
    AND public.privacy_risk_enabled(site_id)
  );
REVOKE ALL ON public.tracking_check_owner_risk FROM anon;
GRANT SELECT ON public.tracking_check_owner_risk TO authenticated;
