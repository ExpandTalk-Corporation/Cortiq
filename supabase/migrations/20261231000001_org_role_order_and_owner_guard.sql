-- Organization roles: fix the inverted role check and stop admins from touching ownership.
--
-- 1. is_org_member(org, min_role) compared `role >= min_role`, but org_role is declared
--    owner < admin < member < viewer, so the default (viewer) let only viewers through and
--    'member' let members and viewers through, never owners or admins. Organization SELECT
--    policies and the org path of the sites policies were therefore closed to owners/admins.
--    The rank is now explicit, so a reordered or extended enum cannot invert it again.
-- 2. The member policies only asked for is_org_admin(), so an admin could add a member as
--    owner, promote anyone (themselves included) to owner, or demote or remove an owner.
--    Rows with role 'owner', before or after the change, now need an owner.

CREATE OR REPLACE FUNCTION public.org_role_rank(r public.org_role)
RETURNS int
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE r WHEN 'owner' THEN 4 WHEN 'admin' THEN 3 WHEN 'member' THEN 2 WHEN 'viewer' THEN 1 END
$$;

CREATE OR REPLACE FUNCTION public.is_org_member(org_id uuid, min_role public.org_role DEFAULT 'viewer')
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.organization_members
    WHERE organization_id = org_id
    AND user_id = auth.uid()
    AND public.org_role_rank(role) >= public.org_role_rank(min_role)
  )
$$;

DROP POLICY IF EXISTS "Admins can add members" ON public.organization_members;
CREATE POLICY "Admins can add members"
ON public.organization_members FOR INSERT
TO authenticated
WITH CHECK (
  public.is_org_admin(organization_id)
  AND (role <> 'owner' OR public.is_org_member(organization_id, 'owner'))
);

DROP POLICY IF EXISTS "Admins can update members" ON public.organization_members;
CREATE POLICY "Admins can update members"
ON public.organization_members FOR UPDATE
TO authenticated
USING (
  public.is_org_admin(organization_id)
  AND (role <> 'owner' OR public.is_org_member(organization_id, 'owner'))
)
WITH CHECK (
  public.is_org_admin(organization_id)
  AND (role <> 'owner' OR public.is_org_member(organization_id, 'owner'))
);

DROP POLICY IF EXISTS "Admins can remove members" ON public.organization_members;
CREATE POLICY "Admins can remove members"
ON public.organization_members FOR DELETE
TO authenticated
USING (
  user_id = auth.uid()
  OR (
    public.is_org_admin(organization_id)
    AND (role <> 'owner' OR public.is_org_member(organization_id, 'owner'))
  )
);
