-- Local-replay ordering fix (see CLAUDE.md / MCP foundation task 1): both policies below were already
-- created, with the same effective USING clause, by the earlier migration
-- 20250708081922_c3c98e14-7050-4436-8d38-c3fa51400a64.sql ("Site owners can view tracking sessions" /
-- "Site owners can view page views"). Postgres has no CREATE POLICY IF NOT EXISTS, so a fresh
-- `supabase start`/`db reset` replay hit "policy ... already exists" (SQLSTATE 42710) here. Guarding
-- each CREATE POLICY with an existence check makes this migration idempotent without changing what it
-- does to an existing prod schema: on prod these policies already exist from the earlier migration, so
-- the guard simply skips re-creating them, same as a no-op CREATE POLICY would have been.

-- Add RLS policies for tracking_sessions to allow site owners to view their data
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'tracking_sessions'
      AND policyname = 'Site owners can view tracking sessions'
  ) THEN
    CREATE POLICY "Site owners can view tracking sessions"
    ON public.tracking_sessions
    FOR SELECT
    USING (EXISTS (
      SELECT 1
      FROM sites
      WHERE sites.id = tracking_sessions.site_id
      AND sites.user_id = auth.uid()
    ));
  END IF;
END $$;

-- Add similar policies for page_views to ensure complete analytics
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'page_views'
      AND policyname = 'Site owners can view page views'
  ) THEN
    CREATE POLICY "Site owners can view page views"
    ON public.page_views
    FOR SELECT
    USING (EXISTS (
      SELECT 1
      FROM sites
      WHERE sites.id = page_views.site_id
      AND sites.user_id = auth.uid()
    ));
  END IF;
END $$;
