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
CREATE TABLE public.tracking_sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid, session_id text,
  started_at timestamptz DEFAULT now(), last_activity timestamptz, page_views integer DEFAULT 1);

-- Emulate Supabase's default privileges: every new table/sequence in public is granted ALL to
-- anon/authenticated (and service_role) unless something explicitly revokes it. Without this, the
-- "no grant" assertions below would pass trivially even if every REVOKE in the migration were
-- deleted, because this fixture's freshly-created anon/authenticated roles start with no privileges
-- of their own.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;

\ir ../../supabase/migrations/20261216000001_session_events.sql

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

ROLLBACK;
