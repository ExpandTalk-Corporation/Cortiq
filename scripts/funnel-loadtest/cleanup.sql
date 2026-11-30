-- Removes the load-test site, its rows and the loadtest schema from the branch. It leaves behind the empty monthly
-- session_events partitions that seed.sql created, and one security_audit_log row for the deleted site.
-- Deleting the branch is the real cleanup.
SET statement_timeout = 0;
DELETE FROM public.session_events WHERE site_id = (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid');
DELETE FROM public.funnel_daily WHERE site_id = (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid');
DELETE FROM public.tracking_sessions WHERE site_id = (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid');
DELETE FROM public.sites WHERE domain = 'funnel-loadtest.invalid';
DROP SCHEMA IF EXISTS loadtest CASCADE;
