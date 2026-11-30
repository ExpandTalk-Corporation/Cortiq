-- Removes the load-test site and its data from the branch. Deleting the branch does the same.
SET statement_timeout = 0;
DELETE FROM public.session_events WHERE site_id = (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid');
DELETE FROM public.funnel_daily WHERE site_id = (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid');
DELETE FROM public.tracking_sessions WHERE site_id = (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid');
DELETE FROM public.sites WHERE domain = 'funnel-loadtest.invalid';
DROP SCHEMA IF EXISTS loadtest CASCADE;
