-- Tighten organization membership inserts.
--
-- Before: the INSERT policy on organization_members also accepted a row where the caller
-- added themselves with role 'owner', without checking which organization it was for.
-- After: only an existing owner/admin of the organization can add members. A new
-- organization and its first owner row are created together by create_organization()
-- (SECURITY DEFINER) or by the signup trigger handle_new_user_organization().
--
-- The open INSERT policy on organizations is dropped as well: with the membership policy
-- tightened, a directly inserted organization could never get an owner, and both real
-- creation paths run as SECURITY DEFINER.

DROP POLICY IF EXISTS "Admins can add members" ON public.organization_members;

CREATE POLICY "Admins can add members"
ON public.organization_members FOR INSERT
TO authenticated
WITH CHECK (public.is_org_admin(organization_id));

DROP POLICY IF EXISTS "Authenticated users can create organizations" ON public.organizations;

CREATE OR REPLACE FUNCTION public.create_organization(p_name text, p_slug text)
RETURNS public.organizations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_name text := btrim(coalesce(p_name, ''));
  v_slug text := lower(btrim(coalesce(p_slug, '')));
  v_email text;
  v_org public.organizations;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '42501';
  END IF;
  IF length(v_name) < 1 OR length(v_name) > 100 THEN
    RAISE EXCEPTION 'invalid organization name' USING ERRCODE = '22023';
  END IF;
  IF v_slug !~ '^[a-z0-9][a-z0-9-]{0,62}$' THEN
    RAISE EXCEPTION 'invalid organization slug' USING ERRCODE = '22023';
  END IF;

  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = v_uid;

  INSERT INTO public.organizations (name, slug, billing_email)
  VALUES (v_name, v_slug, v_email)
  RETURNING * INTO v_org;

  INSERT INTO public.organization_members (organization_id, user_id, role)
  VALUES (v_org.id, v_uid, 'owner');

  RETURN v_org;
END;
$$;

REVOKE ALL ON FUNCTION public.create_organization(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_organization(text, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.create_organization(text, text) TO authenticated;
