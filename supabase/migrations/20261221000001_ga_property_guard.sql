-- GA4 property guard.
-- Every GA4 Edge Function reads sites.ga_property_id with one shared Google service account. Site owners could
-- set any property ID, so a site could point at another customer's property that was shared with that account
-- and read its GA4 data. Until per-customer Google sign-in proves ownership of a property, only platform admins
-- (user_roles 'admin') and server-side roles (service_role, SQL editor) may set or change the column.
-- Every change is logged to ga_property_changes (service role only).

CREATE TABLE IF NOT EXISTS public.ga_property_changes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  site_id uuid NOT NULL,
  old_property_id text,
  new_property_id text,
  changed_by uuid,
  changed_role text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ga_property_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ga_property_changes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ga_property_changes TO service_role;

-- SECURITY INVOKER: current_user is the caller's role (anon/authenticated through the API).
CREATE OR REPLACE FUNCTION public.guard_ga_property_id()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.ga_property_id IS NOT DISTINCT FROM OLD.ga_property_id THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.ga_property_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF current_user IN ('anon', 'authenticated') AND NOT coalesce(public.has_role(auth.uid(), 'admin'), false) THEN
    RAISE EXCEPTION 'ga_property_id_locked'
      USING ERRCODE = 'insufficient_privilege',
            HINT = 'The GA4 property is set by CortIQ support until Google sign-in is available.';
  END IF;
  RETURN NEW;
END;
$$;

-- SECURITY DEFINER so an admin's change can be logged; the log table has no client grants.
CREATE OR REPLACE FUNCTION public.log_ga_property_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.ga_property_id IS NOT DISTINCT FROM OLD.ga_property_id THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.ga_property_id IS NULL THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.ga_property_changes (site_id, old_property_id, new_property_id, changed_by, changed_role)
  VALUES (NEW.id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.ga_property_id END, NEW.ga_property_id,
          auth.uid(), coalesce(nullif(current_setting('role', true), 'none'), session_user));
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_ga_property_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.log_ga_property_change() FROM PUBLIC;

DROP TRIGGER IF EXISTS sites_guard_ga_property_id ON public.sites;
CREATE TRIGGER sites_guard_ga_property_id
  BEFORE INSERT OR UPDATE OF ga_property_id ON public.sites
  FOR EACH ROW EXECUTE FUNCTION public.guard_ga_property_id();

DROP TRIGGER IF EXISTS sites_log_ga_property_change ON public.sites;
CREATE TRIGGER sites_log_ga_property_change
  AFTER INSERT OR UPDATE OF ga_property_id ON public.sites
  FOR EACH ROW EXECUTE FUNCTION public.log_ga_property_change();
