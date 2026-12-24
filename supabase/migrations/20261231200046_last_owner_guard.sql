-- An organization always keeps at least one owner. The last owner could leave, or be demoted or removed, and leave
-- an organization nobody can manage (gap after 20261231000001).
-- Allowed on purpose: deleting the whole organization, and deleting the user account (GDPR erasure must never be
-- blocked by a membership). In both cases the parent row is already gone when the cascade reaches this trigger.

CREATE OR REPLACE FUNCTION public.keep_an_organization_owner()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.role = 'owner' AND NEW.organization_id = OLD.organization_id AND NEW.user_id = OLD.user_id THEN
    RETURN NEW;
  END IF;

  -- The lock makes two owners leaving at the same moment wait for each other, so the second one sees the first.
  PERFORM 1 FROM public.organizations WHERE id = OLD.organization_id FOR UPDATE;
  IF FOUND
     AND EXISTS (SELECT 1 FROM auth.users WHERE id = OLD.user_id)
     AND NOT EXISTS (
       SELECT 1 FROM public.organization_members
        WHERE organization_id = OLD.organization_id AND role = 'owner' AND id <> OLD.id)
  THEN
    RAISE EXCEPTION 'An organization needs at least one owner. Make another member owner first.'
      USING ERRCODE = '23514', CONSTRAINT = 'organization_members_last_owner';
  END IF;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
REVOKE ALL ON FUNCTION public.keep_an_organization_owner() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS keep_an_organization_owner ON public.organization_members;
CREATE TRIGGER keep_an_organization_owner
  BEFORE DELETE OR UPDATE ON public.organization_members
  FOR EACH ROW WHEN (OLD.role = 'owner')
  EXECUTE FUNCTION public.keep_an_organization_owner();
