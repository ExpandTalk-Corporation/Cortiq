-- Run only in an EMPTY, disposable database. All fixtures roll back.
-- Funnel engine (docs/superpowers/plans/2026-11-29-funnel-engine.md).
BEGIN;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid NOT NULL, domain text,
  aggregate_measurement boolean NOT NULL DEFAULT false, session_timeout_minutes integer);
-- Same as 20261231200012_site_timezone.sql.
ALTER TABLE public.sites ADD COLUMN timezone text NOT NULL DEFAULT 'UTC';
CREATE FUNCTION public.site_tz(p_site_id uuid) RETURNS text LANGUAGE sql STABLE SET search_path = '' AS $tz$
  SELECT coalesce((SELECT s.timezone FROM public.sites s WHERE s.id = p_site_id), 'UTC')
$tz$;
CREATE TABLE public.tracking_sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid, session_id text,
  started_at timestamptz DEFAULT now(), last_activity timestamptz, page_views integer DEFAULT 1);

-- Emulate Supabase's default privileges: every new table/sequence in public is granted ALL to
-- anon/authenticated (and service_role) unless something explicitly revokes it. Without this, the
-- "no grant" assertions below would pass trivially even if every REVOKE in the migration were
-- deleted, because this fixture's freshly-created anon/authenticated roles start with no privileges
-- of their own.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;

\ir ../../supabase/migrations/20261231200028_session_events.sql

INSERT INTO public.sites (id, user_id, domain) VALUES
  ('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'shop.example'),
  ('22222222-2222-4222-8222-222222222222', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'other.example');

-- Partitions for the fixture months (the nightly job does this in production).
SELECT public.ensure_session_event_partitions(date '2026-10-01', 3);

DO $$
DECLARE
  a constant uuid := '11111111-1111-4111-8111-111111111111';
  s1 uuid; s2 uuid; id1 bigint; id2 bigint; n integer;
BEGIN
  -- Grants: nothing for anon/authenticated on the parent or any partition.
  -- (Default privileges above grant ALL to anon/authenticated on every new public table and
  -- sequence, same as Supabase; these assertions only pass because the migration's REVOKEs undo it.)
  ASSERT NOT has_table_privilege('authenticated', 'public.session_events', 'SELECT'), 'no authenticated select';
  ASSERT NOT has_table_privilege('anon', 'public.session_events', 'INSERT'), 'no anon insert';
  ASSERT NOT has_table_privilege('authenticated', 'public.session_events_y2026m11', 'SELECT'), 'no grant on partition';
  ASSERT NOT has_sequence_privilege('anon', 'public.session_events_id_seq', 'USAGE'), 'no anon sequence usage';
  ASSERT NOT has_function_privilege('authenticated', 'public.record_session_event(uuid, text, timestamptz, text, text, jsonb, text)', 'EXECUTE'),
    'write RPC is service role only';
  ASSERT has_function_privilege('service_role', 'public.record_session_event(uuid, text, timestamptz, text, text, jsonb, text)', 'EXECUTE'),
    'service role can write';

  -- Idempotent partition creation.
  ASSERT public.ensure_session_event_partitions(date '2026-10-01', 3) = 0, 'second call creates nothing';

  -- No session row → null, nothing written.
  ASSERT public.record_session_event(a, 's-x', '2026-11-10 10:00Z', 'page_view', '/', '{}', 'tab') IS NULL, 'unknown session';

  -- Session split by timeout: two rows for the same text id; events attach to the row active at event time.
  INSERT INTO public.tracking_sessions (site_id, session_id, started_at, last_activity)
    VALUES (a, 's-1', '2026-11-10 10:00Z', '2026-11-10 10:10Z') RETURNING id INTO s1;
  INSERT INTO public.tracking_sessions (site_id, session_id, started_at, last_activity)
    VALUES (a, 's-1', '2026-11-10 12:00Z', '2026-11-10 12:05Z') RETURNING id INTO s2;
  id1 := public.record_session_event(a, 's-1', '2026-11-10 10:05Z', 'page_view', '/a', '{}', 'tab');
  id2 := public.record_session_event(a, 's-1', '2026-11-10 12:03Z', 'page_view', '/b', '{}', 'tab');
  ASSERT (SELECT session_id FROM public.session_events WHERE id = id1) = s1, 'first visit row';
  ASSERT (SELECT session_id FROM public.session_events WHERE id = id2) = s2, 'second visit row';

  -- Routed to the November partition.
  ASSERT (SELECT count(*) FROM public.session_events_y2026m11) = 2, 'routed to month partition';

  -- session_scope is set once from the first event and never overwritten.
  ASSERT (SELECT session_scope FROM public.tracking_sessions WHERE id = s1) = 'tab', 'scope set';
  PERFORM public.record_session_event(a, 's-1', '2026-11-10 10:06Z', 'click', '/a', '{}', 'page');
  ASSERT (SELECT session_scope FROM public.tracking_sessions WHERE id = s1) = 'tab', 'scope not overwritten';
  PERFORM public.record_session_event(a, 's-1', '2026-11-10 10:06Z', 'click', '/a', '{}', 'bogus');
  ASSERT (SELECT count(*) FROM public.session_events WHERE session_id = s1 AND event_name = 'click') = 2,
    'bad scope value is ignored, the event is kept';

  -- Dedup: same session + event + item_id within 2 s → null; at 3 s → written.
  ASSERT public.record_session_event(a, 's-1', '2026-11-10 10:07:00Z', 'add_to_cart', '/p', '{"item_id":"sku-1"}', 'tab') IS NOT NULL, 'first add';
  ASSERT public.record_session_event(a, 's-1', '2026-11-10 10:07:02Z', 'add_to_cart', '/p', '{"item_id":"sku-1"}', 'tab') IS NULL, 'dup within 2 s';
  ASSERT public.record_session_event(a, 's-1', '2026-11-10 10:07:01Z', 'add_to_cart', '/p', '{"item_id":"sku-2"}', 'tab') IS NOT NULL, 'other item';
  ASSERT public.record_session_event(a, 's-1', '2026-11-10 10:07:03Z', 'add_to_cart', '/p', '{"item_id":"sku-1"}', 'tab') IS NOT NULL, 'at 3 s kept';

  -- Constraints: bad event names and oversized props are refused.
  BEGIN
    PERFORM public.record_session_event(a, 's-1', '2026-11-10 10:08Z', 'Page View', '/', '{}', 'tab');
    ASSERT false, 'bad event name must fail';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM public.record_session_event(a, 's-1', '2026-11-10 10:08Z', 'x', '/', jsonb_build_object('k', repeat('v', 1100)), 'tab');
    ASSERT false, 'props over 1 kB must fail';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- A missing partition fails loudly; the row is never silently dropped.
  INSERT INTO public.tracking_sessions (site_id, session_id, started_at, last_activity)
    VALUES (a, 's-old', '2020-01-01 10:00Z', '2020-01-01 10:01Z');
  BEGIN
    PERFORM public.record_session_event(a, 's-old', '2020-01-01 10:00:30Z', 'page_view', '/', '{}', 'tab');
    ASSERT false, 'missing partition must raise';
  EXCEPTION WHEN others THEN
    ASSERT SQLERRM LIKE '%no partition%', 'expected the missing-partition error, got: ' || SQLERRM;
  END;
  ASSERT NOT EXISTS (SELECT 1 FROM public.session_events WHERE occurred_at < '2021-01-01'), 'nothing stored';

  -- Partition drop: upper bound ≤ p_before.
  ASSERT public.drop_old_session_event_partitions(date '2026-11-01') = 1, 'October dropped';
  ASSERT to_regclass('public.session_events_y2026m10') IS NULL AND to_regclass('public.session_events_y2026m11') IS NOT NULL,
    'only partitions fully before the cutoff';
END $$;

-- Partition month parsing across a year boundary (controller ruling: the plan's
-- to_date(substring(...), 'YYYYMM') only captures the year and reads every partition as
-- January; drop_old_session_event_partitions must use regexp_match + make_date instead).
-- Remaining before this block: session_events_y2026m11, session_events_y2026m12.
SELECT public.ensure_session_event_partitions(date '2027-01-01', 2);

DO $$
BEGIN
  ASSERT to_regclass('public.session_events_y2026m11') IS NOT NULL
     AND to_regclass('public.session_events_y2026m12') IS NOT NULL
     AND to_regclass('public.session_events_y2027m01') IS NOT NULL
     AND to_regclass('public.session_events_y2027m02') IS NOT NULL,
    'partitions spanning Nov 2026 .. Feb 2027 all exist';

  -- Drop everything with an upper bound on or before 2027-01-01: Nov and Dec 2026 only.
  -- A buggy parse that only reads the year, or defaults the month to January, cannot tell
  -- Dec 2026 (upper bound 2027-01-01, dropped) apart from Jan 2027 (upper bound 2027-02-01, kept).
  ASSERT public.drop_old_session_event_partitions(date '2027-01-01') = 2,
    'exactly Nov and Dec 2026 dropped across the year boundary';
  ASSERT to_regclass('public.session_events_y2026m11') IS NULL, 'Nov 2026 dropped';
  ASSERT to_regclass('public.session_events_y2026m12') IS NULL, 'Dec 2026 dropped';
  ASSERT to_regclass('public.session_events_y2027m01') IS NOT NULL, 'Jan 2027 retained';
  ASSERT to_regclass('public.session_events_y2027m02') IS NOT NULL, 'Feb 2027 retained';
END $$;

-- ---------- Task 2: funnels, counting, daily aggregates, reports ----------
CREATE TABLE public.funnels (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE, funnel_name text NOT NULL, steps jsonb NOT NULL,
  is_active boolean DEFAULT true, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
CREATE TABLE public.gdpr_settings (site_id uuid PRIMARY KEY, data_retention_days integer);
CREATE TABLE public.aggregate_sources_daily (site_id uuid, day date, visits integer NOT NULL DEFAULT 0);
CREATE TABLE public.cookie_consents (site_id uuid, consent_types jsonb, created_at timestamptz DEFAULT now());

-- Old-format rows, migrated by the migration below.
INSERT INTO public.funnels (id, site_id, funnel_name, steps) VALUES
  ('f0000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'Old',
   '[{"name":"Products","url":"https://shop.example/products","event":"page_view"},{"name":"Checkout","url":"/checkout","event":""}]'),
  ('f0000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'Broken', '[{"name":"Only one","url":"/x"}]'),
  ('f0000000-0000-4000-8000-000000000003', '11111111-1111-4111-8111-111111111111', 'OldQuery',
   '[{"name":"Products","url":"/products","event":"page_view"},{"name":"Cart","url":"https://x.se/cart/?q","event":"add_to_cart"}]');

\ir ../../supabase/migrations/20261231200029_funnel_engine.sql

-- Task 1's own fixture (year-boundary partition-drop test) drops the Nov/Dec 2026 partitions it
-- created, leaving only Jan/Feb 2027. Task 2's fixture needs Nov 2026 session_events, so recreate
-- Oct..Dec 2026 here (same call as the top-of-file preamble).
SELECT public.ensure_session_event_partitions(date '2026-10-01', 3);

DO $$
DECLARE
  a constant uuid := '11111111-1111-4111-8111-111111111111';
  b constant uuid := '22222222-2222-4222-8222-222222222222';
  stepsA constant jsonb := '[
    {"name":"View product","match":{"event_name":"page_view","page_path":"/products","path_match":"prefix"}},
    {"name":"Add to cart","match":{"event_name":"add_to_cart"}},
    {"name":"Purchase","match":{"event_name":"purchase"}}]';
  stepsB constant jsonb := '[
    {"name":"View product","match":{"event_name":"page_view","page_path":"/products","path_match":"prefix"}},
    {"name":"Shoes in cart","match":{"event_name":"add_to_cart","props":{"item_category":"shoes"}}}]';
  fa uuid; fb uuid; fo uuid; fn uuid; v1 uuid; v2 uuid; v3 uuid; v4 uuid; v5 uuid; v6 uuid; r jsonb; n integer;
BEGIN
  -- Old-format migration.
  ASSERT (SELECT steps -> 0 -> 'match' FROM public.funnels WHERE id = 'f0000000-0000-4000-8000-000000000001')
       = '{"event_name":"page_view","page_path":"/products","path_match":"prefix"}'::jsonb, 'url → path prefix';
  ASSERT (SELECT steps -> 1 -> 'match' ->> 'event_name' FROM public.funnels WHERE id = 'f0000000-0000-4000-8000-000000000001')
       = 'page_view', 'empty event → page_view';
  ASSERT (SELECT is_active FROM public.funnels WHERE id = 'f0000000-0000-4000-8000-000000000001'), 'valid old row stays active';
  ASSERT NOT (SELECT is_active FROM public.funnels WHERE id = 'f0000000-0000-4000-8000-000000000002'), 'invalid old row deactivated';
  -- F5: migrated url path is cleaned the same way a stored event's page_path is cleaned — query
  -- string and trailing slash stripped. 'https://x.se/cart/?q' becomes '/cart', not '/cart/?q'.
  ASSERT (SELECT steps -> 1 -> 'match' ->> 'page_path' FROM public.funnels WHERE id = 'f0000000-0000-4000-8000-000000000003')
       = '/cart', 'migrated url path cleaned: query stripped, trailing slash removed';
  DELETE FROM public.funnels;

  -- Validation.
  ASSERT public.funnel_steps_valid(stepsA), 'valid steps';
  ASSERT NOT public.funnel_steps_valid('[{"name":"x","match":{"event_name":"a"}}]'), 'one step';
  ASSERT NOT public.funnel_steps_valid('[{"name":"x","match":{}},{"name":"y","match":{"event_name":"b"}}]'), 'empty match';
  ASSERT NOT public.funnel_steps_valid('[{"name":"x","match":{"page_path":"products"}},{"name":"y","match":{"event_name":"b"}}]'), 'path without /';
  ASSERT NOT public.funnel_steps_valid('[{"name":"x","match":{"event_name":"a","props":{"k":{"n":1}}}},{"name":"y","match":{"event_name":"b"}}]'), 'nested prop';
  ASSERT NOT public.funnel_steps_valid('"nope"'), 'not an array';
  BEGIN
    INSERT INTO public.funnels (site_id, funnel_name, steps) VALUES (a, 'bad', '[{"name":"x"}]');
    ASSERT false, 'active invalid funnel must fail';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- Path normalization on save (controller ruling F5): mirrors cleanPath() in
  -- supabase/functions/_shared/aggregate.js — ?query and #fragment stripped, trailing slash
  -- removed unless the path is exactly "/"; case preserved; no ':id' masking (the customer typed
  -- the literal pattern they mean).
  INSERT INTO public.funnels (site_id, funnel_name, steps) VALUES (a, 'PathNorm',
    '[{"name":"x","match":{"page_path":"/checkout/?a=1#x","path_match":"prefix"}},
      {"name":"y","match":{"page_path":"/","path_match":"prefix"}}]') RETURNING id INTO fn;
  ASSERT (SELECT steps -> 0 -> 'match' ->> 'page_path' FROM public.funnels WHERE id = fn) = '/checkout',
    'hand-typed step path cleaned on insert (query + fragment + trailing slash)';
  ASSERT (SELECT steps -> 1 -> 'match' ->> 'page_path' FROM public.funnels WHERE id = fn) = '/',
    'root path "/" stays "/"';
  UPDATE public.funnels SET steps = '[{"name":"x","match":{"page_path":"/a/?b=2"}},{"name":"y","match":{"event_name":"c"}}]'
   WHERE id = fn;
  ASSERT (SELECT steps -> 0 -> 'match' ->> 'page_path' FROM public.funnels WHERE id = fn) = '/a',
    'path cleaned on update too';
  DELETE FROM public.funnels WHERE id = fn;

  -- Literal prefix matching (Review Focus 4).
  ASSERT public.funnel_step_match('page_view', '/50%off/x', '{}', '{"page_path":"/50%off","path_match":"prefix"}'), 'literal %';
  ASSERT NOT public.funnel_step_match('page_view', '/50xoff', '{}', '{"page_path":"/50%","path_match":"prefix"}'), '% is not a wildcard';
  ASSERT NOT public.funnel_step_match('page_view', '/axb', '{}', '{"page_path":"/a_b","path_match":"prefix"}'), '_ is not a wildcard';
  ASSERT NOT public.funnel_step_match('page_view', '/products/x', '{}', '{"page_path":"/products"}'), 'exact is the default';
  ASSERT public.funnel_step_match('add_to_cart', '/p', '{"price":10}', '{"event_name":"add_to_cart","props":{"price":10}}'), 'numeric prop';

  -- Visits (session rows) and events. Start from a clean event table.
  DELETE FROM public.session_events;
  INSERT INTO public.tracking_sessions (site_id, session_id, started_at, session_scope)
    VALUES (a, 'v1', '2026-11-10 10:00Z', 'tab') RETURNING id INTO v1;
  INSERT INTO public.tracking_sessions (site_id, session_id, started_at, session_scope)
    VALUES (a, 'v2', '2026-11-10 09:00Z', NULL) RETURNING id INTO v2;
  INSERT INTO public.tracking_sessions (site_id, session_id, started_at, session_scope)
    VALUES (a, 'v3', '2026-11-10 11:00Z', 'tab') RETURNING id INTO v3;
  INSERT INTO public.tracking_sessions (site_id, session_id, started_at, session_scope)
    VALUES (a, 'v4', '2026-11-10 12:00Z', 'page') RETURNING id INTO v4;
  INSERT INTO public.tracking_sessions (site_id, session_id, started_at, session_scope)
    VALUES (b, 'v5', '2026-11-10 12:00Z', 'tab') RETURNING id INTO v5;
  INSERT INTO public.tracking_sessions (site_id, session_id, started_at, session_scope)
    VALUES (a, 'v6', '2026-11-10 23:50Z', 'tab') RETURNING id INTO v6;
  INSERT INTO public.session_events (site_id, session_id, occurred_at, event_name, page_path, props) VALUES
    -- v1: full funnel, shoes.
    (a, v1, '2026-11-10 10:00Z', 'page_view', '/products/1', '{}'),
    (a, v1, '2026-11-10 10:01Z', 'add_to_cart', '/products/1', '{"item_category":"shoes"}'),
    (a, v1, '2026-11-10 10:02Z', 'purchase', '/thanks', '{}'),
    -- v2: add_to_cart BEFORE step 1 → step 1 only.
    (a, v2, '2026-11-10 09:00Z', 'add_to_cart', '/x', '{}'),
    (a, v2, '2026-11-10 09:01Z', 'page_view', '/products', '{}'),
    -- v3: repeated step 1, hats → step 2 once.
    (a, v3, '2026-11-10 11:00Z', 'page_view', '/products/1', '{}'),
    (a, v3, '2026-11-10 11:01Z', 'page_view', '/products/2', '{}'),
    (a, v3, '2026-11-10 11:02Z', 'page_view', '/products/3', '{}'),
    (a, v3, '2026-11-10 11:03Z', 'add_to_cart', '/products/3', '{"item_category":"hats"}'),
    -- v4: page scope → excluded.
    (a, v4, '2026-11-10 12:00Z', 'page_view', '/products/1', '{}'),
    (a, v4, '2026-11-10 12:01Z', 'add_to_cart', '/products/1', '{}'),
    (a, v4, '2026-11-10 12:02Z', 'purchase', '/thanks', '{}'),
    -- v5: other site.
    (b, v5, '2026-11-10 12:00Z', 'page_view', '/products/1', '{}'),
    (b, v5, '2026-11-10 12:01Z', 'add_to_cart', '/products/1', '{}'),
    -- v6: step 1 at 23:59 on the 10th, step 2 after midnight (Review Focus 1), step 1 again on the 11th.
    (a, v6, '2026-11-10 23:59:59Z', 'page_view', '/products/9', '{}'),
    (a, v6, '2026-11-11 00:00:30Z', 'add_to_cart', '/products/9', '{}'),
    (a, v6, '2026-11-11 00:01:00Z', 'page_view', '/products/9', '{}');

  INSERT INTO public.funnels (site_id, funnel_name, steps) VALUES (a, 'A', stepsA) RETURNING id INTO fa;
  INSERT INTO public.funnels (site_id, funnel_name, steps) VALUES (a, 'B', stepsB) RETURNING id INTO fb;
  INSERT INTO public.funnels (site_id, funnel_name, steps) VALUES (b, 'Other', stepsA) RETURNING id INTO fo;
  ASSERT (SELECT backfill_pending AND steps_version = 1 FROM public.funnels WHERE id = fa), 'new funnel pending, version 1';

  -- Raw counts: day = UTC day of step 1; later steps may fall on the next day.
  ASSERT (SELECT jsonb_object_agg(step_index, visits) FROM public.funnel_counts(a, stepsA, '2026-11-10', '2026-11-10'))
       = '{"1": 4, "2": 3, "3": 1}'::jsonb, 'A raw counts';
  ASSERT (SELECT jsonb_object_agg(step_index, visits) FROM public.funnel_counts(a, stepsB, '2026-11-10', '2026-11-10'))
       = '{"1": 4, "2": 1}'::jsonb, 'prop filter';
  -- v6 reached step 1 on the 10th: computing the 11th alone does not count it again.
  ASSERT NOT EXISTS (SELECT 1 FROM public.funnel_counts(a, stepsA, '2026-11-11', '2026-11-11')), 'no double count across days';
  ASSERT NOT EXISTS (SELECT 1 FROM public.funnel_counts(a, stepsA, '2026-11-20', '2026-11-21')), 'empty range → no rows';

  -- Hourly job == raw query (drift test).
  n := public.refresh_funnels_hourly('2026-11-11 05:00Z');
  ASSERT n >= 1, 'hourly job wrote rows';
  ASSERT (SELECT jsonb_object_agg(step_index, s) FROM (SELECT step_index, sum(visits) s FROM public.funnel_daily
            WHERE funnel_id = fa GROUP BY 1) x)
       = (SELECT jsonb_object_agg(step_index, s) FROM (SELECT step_index, sum(visits) s
            FROM public.funnel_counts(a, stepsA, '2026-11-10', '2026-11-11') GROUP BY 1) y), 'daily == raw';
  ASSERT NOT EXISTS (SELECT 1 FROM public.funnel_daily WHERE funnel_id = fo AND site_id <> b), 'site isolation in aggregates';

  -- Grants. The ALTER DEFAULT PRIVILEGES ... ON FUNCTIONS line in the preamble emulates Supabase
  -- granting EXECUTE to anon/authenticated/service_role on every new function by default, same as it
  -- already does for tables/sequences, so these assertions only pass because the migration's REVOKEs
  -- undo it (controller ruling, fix round 1 — item 5; without that preamble line this whole block is
  -- vacuous, since the fixture's freshly-created anon/authenticated roles start with no privileges of
  -- their own and every ASSERT NOT ... would pass even with every REVOKE deleted).
  ASSERT NOT has_table_privilege('authenticated', 'public.funnel_daily', 'SELECT'), 'no grant on funnel_daily';
  ASSERT NOT has_function_privilege('authenticated', 'public.funnel_report_core(uuid, uuid, date, date)', 'EXECUTE'), 'core is service only';
  ASSERT has_function_privilege('service_role', 'public.funnel_report_core(uuid, uuid, date, date)', 'EXECUTE'), 'service can read core';
  ASSERT has_function_privilege('authenticated', 'public.get_funnel_report(uuid, uuid, date, date)', 'EXECUTE'), 'authenticated report';
  ASSERT NOT has_function_privilege('anon', 'public.get_funnel_report(uuid, uuid, date, date)', 'EXECUTE'), 'anon cannot get report';
  ASSERT NOT has_function_privilege('anon', 'public.explore_funnel(uuid, jsonb, date, date)', 'EXECUTE'), 'anon cannot explore';
  ASSERT NOT has_function_privilege('authenticated', 'public.funnel_counts(uuid, jsonb, date, date)', 'EXECUTE'), 'matcher is not callable';
  ASSERT NOT has_function_privilege('authenticated', 'public.compute_funnel_daily(uuid, date, date)', 'EXECUTE'), 'jobs are not callable';
  ASSERT NOT has_function_privilege('authenticated', 'public.refresh_funnels_hourly(timestamptz)', 'EXECUTE'), 'hourly job is not callable';
  ASSERT NOT has_function_privilege('authenticated', 'public.refresh_funnels_nightly(date)', 'EXECUTE'), 'nightly job is not callable';
  ASSERT NOT has_function_privilege('authenticated', 'public.refresh_funnel_nightly(uuid, date)', 'EXECUTE'), 'per-funnel nightly job is not callable';
  ASSERT NOT has_function_privilege('authenticated', 'public.record_session_event(uuid, text, timestamptz, text, text, jsonb, text)', 'EXECUTE'),
    'record_session_event stays service-role only';
  -- run_funnels_nightly is owner-only, like the other job functions (fix round 2, item 2c).
  ASSERT NOT has_function_privilege('anon', 'public.run_funnels_nightly()', 'EXECUTE'), 'anon cannot run the nightly procedure';
  ASSERT NOT has_function_privilege('authenticated', 'public.run_funnels_nightly()', 'EXECUTE'), 'authenticated cannot run the nightly procedure';
  ASSERT NOT has_function_privilege('service_role', 'public.run_funnels_nightly()', 'EXECUTE'), 'service_role cannot run the nightly procedure either (owner only)';

  -- Report as the owner.
  INSERT INTO public.cookie_consents (site_id, consent_types, created_at) VALUES
    (a, '{"analytics":true}', '2026-11-10 10:00Z'), (a, '{"analytics":true}', '2026-11-10 10:00Z'),
    (a, '{"analytics":true}', '2026-11-10 10:00Z'), (a, '{"analytics":false}', '2026-11-10 10:00Z');
  PERFORM set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
  r := public.get_funnel_report(a, fa, '2026-11-10', '2026-11-11');
  ASSERT jsonb_array_length(r -> 'steps') = 3, 'three steps';
  ASSERT (r #>> '{steps,0,visits}')::int = 4 AND (r #>> '{steps,1,visits}')::int = 3 AND (r #>> '{steps,2,visits}')::int = 1, 'report counts';
  ASSERT (r #>> '{steps,1,conversion_from_previous}')::numeric = 0.75 AND (r #>> '{steps,1,drop_off}')::int = 1, 'conversion + drop-off';
  ASSERT (r #>> '{steps,0,conversion_from_previous}') IS NULL, 'step 1 has no previous';
  ASSERT (r ->> 'page_scope_visits')::int = 1, 'page-scope line';
  ASSERT r #>> '{coverage,kind}' = 'estimate' AND (r #>> '{coverage,rate}')::numeric = 0.75, 'estimate from banner';
  ASSERT (r ->> 'backfill_pending')::boolean, 'not backfilled yet';
  -- Empty range: zeros, not an error.
  r := public.get_funnel_report(a, fa, '2026-11-20', '2026-11-21');
  ASSERT (r #>> '{steps,0,visits}')::int = 0 AND (r #>> '{steps,1,conversion_from_previous}')::numeric = 0, 'zeros';
  -- Exploration == report for the same range.
  r := public.explore_funnel(a, stepsA, '2026-11-10', '2026-11-11');
  ASSERT (r #>> '{steps,2,visits}')::int = 1 AND (r ->> 'exploration')::boolean, 'explore counts';
  -- F5 consistency (controller ruling, fix round 1, item 4): exploring a dirty, unnormalized path
  -- must match the same events as the saved funnel's normalized step 1 ("/products"), because
  -- explore_funnel now runs funnel_steps_normalize before counting.
  r := public.explore_funnel(a,
         '[{"name":"x","match":{"page_path":"/products/?x=1","path_match":"prefix"}},
           {"name":"y","match":{"event_name":"add_to_cart"}}]'::jsonb,
         '2026-11-10', '2026-11-11');
  ASSERT (r #>> '{steps,0,visits}')::int = 4, 'explore normalizes a dirty path to the same count as the saved funnel';
  BEGIN
    PERFORM public.explore_funnel(a, stepsA, '2026-10-01', '2026-11-11');
    ASSERT false, 'more than 31 days must fail';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.get_funnel_report(a, fo, '2026-11-10', '2026-11-11');
    ASSERT false, 'funnel of another site must fail';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;

  -- Exact coverage with aggregate measurement on and zero consented visits (Review Focus 5).
  UPDATE public.sites SET aggregate_measurement = true WHERE id = a;
  INSERT INTO public.aggregate_sources_daily (site_id, day, visits) VALUES (a, '2026-11-25', 40);
  r := public.get_funnel_report(a, fa, '2026-11-25', '2026-11-25');
  ASSERT r #>> '{coverage,kind}' = 'exact' AND (r #>> '{coverage,rate}')::numeric = 0, 'exact coverage 0';
  r := public.get_funnel_report(a, fa, '2026-11-26', '2026-11-26');
  ASSERT r #> '{coverage,rate}' = 'null'::jsonb, 'no aggregate visits → null rate, no error';

  -- Nightly backfill over retention, after which the funnel is no longer pending.
  -- Drop a partition refresh_funnels_nightly's own ensure call would recreate, so the 'keeps 3 months
  -- ahead' assertion below is not vacuously true from Task 1's fixture setup already having it
  -- (controller ruling, fix round 1, item 3 — this partition exists from the earlier year-boundary
  -- setup, not from anything the nightly job itself did yet).
  DROP TABLE public.session_events_y2027m02;
  ASSERT to_regclass('public.session_events_y2027m02') IS NULL, 'partition dropped before the nightly run';
  INSERT INTO public.gdpr_settings (site_id, data_retention_days) VALUES (a, 30);
  r := public.refresh_funnels_nightly('2026-11-12');
  ASSERT NOT (SELECT backfill_pending FROM public.funnels WHERE id = fa), 'backfilled';
  ASSERT (SELECT sum(visits) FROM public.funnel_daily WHERE funnel_id = fa AND step_index = 1) = 4, 'backfill counts';
  ASSERT to_regclass('public.session_events_y2027m02') IS NOT NULL, 'nightly keeps 3 months of partitions ahead';

  -- Editing steps: new version, pending again, old rows invisible (Review Focus 2).
  UPDATE public.funnels SET steps = stepsB WHERE id = fa;
  ASSERT (SELECT steps_version = 2 AND backfill_pending FROM public.funnels WHERE id = fa), 'version bump';
  r := public.get_funnel_report(a, fa, '2026-11-10', '2026-11-11');
  ASSERT (r #>> '{steps,0,visits}')::int = 0 AND jsonb_array_length(r -> 'steps') = 2, 'old version ignored';
  -- The customer cannot clear the pending flag (trigger keeps it for anon/authenticated).
  GRANT SELECT, UPDATE ON public.funnels TO authenticated;
  SET LOCAL ROLE authenticated;
  UPDATE public.funnels SET backfill_pending = false WHERE id = fa;
  RESET ROLE;
  REVOKE SELECT, UPDATE ON public.funnels FROM authenticated;
  ASSERT (SELECT backfill_pending FROM public.funnels WHERE id = fa), 'still pending';
  PERFORM public.compute_funnel_daily(fa, '2026-11-10', '2026-11-11');
  ASSERT NOT EXISTS (SELECT 1 FROM public.funnel_daily WHERE funnel_id = fa AND steps_version = 1
                      AND day BETWEEN '2026-11-10' AND '2026-11-11'), 'recompute removes old-version rows';
END $$;

SELECT set_config('request.jwt.claim.sub', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', true);
DO $$
BEGIN
  PERFORM public.get_funnel_report('11111111-1111-4111-8111-111111111111',
    (SELECT id FROM public.funnels WHERE funnel_name = 'A'), '2026-11-10', '2026-11-11');
  ASSERT false, 'non-owner must be refused';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
DO $$
BEGIN
  PERFORM public.explore_funnel('11111111-1111-4111-8111-111111111111',
    '[{"name":"a","match":{"event_name":"page_view"}},{"name":"b","match":{"event_name":"purchase"}}]', '2026-11-10', '2026-11-11');
  ASSERT false, 'non-owner explore must be refused';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;

ROLLBACK;
