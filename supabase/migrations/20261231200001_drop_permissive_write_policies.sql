-- Drop write policies that say `true` without being limited to service_role.
--
-- A policy with no `TO` clause applies to PUBLIC, so `WITH CHECK (true)` / `USING (true)` on INSERT,
-- UPDATE, DELETE or ALL let any anon or signed-in caller write (and for ALL, read) every tenant's rows.
-- The service role bypasses RLS and SECURITY DEFINER writers run as the owner, so none of the real
-- writers need these policies:
--
--   bot_hourly_stats   bot_hourly_stats_service_insert / _update   (20260403000003)
--                      writer: upsert_bot_hourly_stats (SECURITY DEFINER, locked down in 20260923000003);
--                      the dashboard only SELECTs.
--   agent_spans        agent_spans_service_insert                  (20260403000004)
--   agent_hourly_stats agent_hourly_stats_service_upsert (ALL)     (20260403000004)
--   canary_hits        canary_hits_service_insert                  (20260403000006)
--                      those three files never ran in prod (see 20261030000002), so the drops are IF EXISTS;
--                      a database built from the files would still have them.
--   ai_conversion_goals "Service role full access to ai_conversion_goals" (ALL, 20251216062912)
--                      cross-tenant read and write; no app code reads or writes the table.
--   user_identities    "System can manage user identities" (ALL, 20251029030803)
--                      cross-tenant read and write of identity rows; writers are user-lifetime-value
--                      (service role) and upsert_user_identity (SECURITY DEFINER).
--   security_audit_log "System can insert audit logs" (INSERT TO authenticated, 20250806194534)
--                      any signed-in user could forge audit rows; writers are log_security_event
--                      (SECURITY DEFINER) and google-ads-quality-upload (service role).
--
-- Kept on purpose (public forms and consent, 20260706000002): cookie_consents, consent_validations,
-- data_requests, leads, waitlist, ab_test_assignments, ab_test_results; organizations (a signed-in user
-- creates their own organization).
--
-- Owner SELECT policies stay. Direct table writes are also revoked from anon and authenticated.

DO $$
DECLARE
  t text;
BEGIN
  -- bot_hourly_stats
  IF to_regclass('public.bot_hourly_stats') IS NOT NULL THEN
    DROP POLICY IF EXISTS "bot_hourly_stats_service_insert" ON public.bot_hourly_stats;
    DROP POLICY IF EXISTS "bot_hourly_stats_service_update" ON public.bot_hourly_stats;
  END IF;

  IF to_regclass('public.agent_spans') IS NOT NULL THEN
    DROP POLICY IF EXISTS "agent_spans_service_insert" ON public.agent_spans;
  END IF;
  IF to_regclass('public.agent_hourly_stats') IS NOT NULL THEN
    DROP POLICY IF EXISTS "agent_hourly_stats_service_upsert" ON public.agent_hourly_stats;
  END IF;
  IF to_regclass('public.canary_hits') IS NOT NULL THEN
    DROP POLICY IF EXISTS "canary_hits_service_insert" ON public.canary_hits;
  END IF;

  IF to_regclass('public.ai_conversion_goals') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Service role full access to ai_conversion_goals" ON public.ai_conversion_goals;
    -- It had no other policy: give the site owner read access so the table is not silently empty to them.
    DROP POLICY IF EXISTS "ai_conversion_goals_owner_read" ON public.ai_conversion_goals;
    CREATE POLICY "ai_conversion_goals_owner_read" ON public.ai_conversion_goals
      FOR SELECT TO authenticated
      USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));
  END IF;

  IF to_regclass('public.user_identities') IS NOT NULL THEN
    DROP POLICY IF EXISTS "System can manage user identities" ON public.user_identities;
  END IF;

  IF to_regclass('public.security_audit_log') IS NOT NULL THEN
    DROP POLICY IF EXISTS "System can insert audit logs" ON public.security_audit_log;
  END IF;

  FOREACH t IN ARRAY ARRAY[
    'bot_hourly_stats', 'agent_spans', 'agent_hourly_stats', 'canary_hits',
    'ai_conversion_goals', 'user_identities', 'security_audit_log'
  ] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.%I FROM anon, authenticated', t);
    END IF;
  END LOOP;
END $$;
