-- Site timezone (spec docs/superpowers/specs/2026-12-04-site-timezone-design.md).
-- Each site has an IANA timezone; report days follow it, like a GA4 property timezone.
-- Default 'UTC' keeps every existing site exactly as before.

ALTER TABLE public.sites
  ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'UTC'
  -- Cheap shape check on every write; the name itself is checked by the trigger below.
  CONSTRAINT sites_timezone_shape CHECK (
    char_length(timezone) BETWEEN 3 AND 64
    AND timezone ~ '^(UTC|[A-Za-z]+(/[A-Za-z0-9_+-]+){1,2})$'
    AND timezone !~ '^(posix|right)/'
  );

COMMENT ON COLUMN public.sites.timezone IS
  'IANA timezone (e.g. Europe/Stockholm). Report days and date ranges are local days in this zone. '
  'Changing it affects reads at once and daily rollups only from the change on; stored rows are never rewritten.';

-- True when Postgres knows the name as a full IANA zone. Abbreviations (CET), POSIX strings
-- (UTC+3, whose sign is inverted) and posix/ or right/ copies are rejected.
CREATE OR REPLACE FUNCTION public.is_valid_timezone(p_tz text)
RETURNS boolean
LANGUAGE sql STABLE
SET search_path = ''
AS $$
  SELECT p_tz IS NOT NULL
     AND p_tz ~ '^(UTC|[A-Za-z]+(/[A-Za-z0-9_+-]+){1,2})$'
     AND p_tz !~ '^(posix|right)/'
     AND (p_tz = 'UTC' OR EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = p_tz));
$$;

-- pg_timezone_names reads the tz database, so it cannot sit in a CHECK. The trigger runs only
-- when the timezone column is written, not on every update of a sites row.
CREATE OR REPLACE FUNCTION public.sites_validate_timezone()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NOT public.is_valid_timezone(NEW.timezone) THEN
    RAISE EXCEPTION 'invalid time zone: %', NEW.timezone USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sites_validate_timezone ON public.sites;
CREATE TRIGGER sites_validate_timezone
  BEFORE INSERT OR UPDATE OF timezone ON public.sites
  FOR EACH ROW EXECUTE FUNCTION public.sites_validate_timezone();

-- The site's timezone, 'UTC' when the site is unknown or not visible to the caller.
-- SECURITY INVOKER: inside SECURITY DEFINER RPCs it reads as the owner; called directly it
-- goes through RLS on sites, so it reveals nothing new.
CREATE OR REPLACE FUNCTION public.site_tz(p_site_id uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT coalesce((SELECT s.timezone FROM public.sites s WHERE s.id = p_site_id), 'UTC');
$$;

-- The site-local calendar day of an instant.
CREATE OR REPLACE FUNCTION public.site_day(p_site_id uuid, p_ts timestamptz)
RETURNS date
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT (p_ts AT TIME ZONE public.site_tz(p_site_id))::date;
$$;

-- Switches the current function's TimeZone to the site's zone and returns it.
-- Read RPCs call it as their first DECLARE initialiser and carry `SET "TimeZone" = 'UTC'`
-- in their header, so the switch ends when the RPC returns. Inside, every date <-> timestamptz
-- conversion (`ts::date`, `col >= p_from`, `p_to + 1`, `current_date`, `extract(hour ...)`)
-- then follows site-local days, with DST handled by Postgres.
CREATE OR REPLACE FUNCTION public.use_site_timezone(p_site_id uuid)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tz text := public.site_tz(p_site_id);
BEGIN
  PERFORM pg_catalog.set_config('TimeZone', v_tz, true);
  RETURN v_tz;
END;
$$;

REVOKE ALL ON FUNCTION public.sites_validate_timezone() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.is_valid_timezone(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.site_tz(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.site_day(uuid, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.use_site_timezone(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_valid_timezone(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.site_tz(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.site_day(uuid, timestamptz) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.use_site_timezone(uuid) TO authenticated, service_role;
