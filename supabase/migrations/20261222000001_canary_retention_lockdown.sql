-- run_canary_retention() (SECURITY DEFINER, deletes canary_hits older than 365 days) was left out of
-- 20260923000003_lock_down_security_definer_rpcs.sql, so PUBLIC and therefore anon could call it over the REST API.
-- Only the daily-canary-retention cron job (runs as the owner) and service_role need it.
REVOKE EXECUTE ON FUNCTION public.run_canary_retention() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_canary_retention() TO service_role;
