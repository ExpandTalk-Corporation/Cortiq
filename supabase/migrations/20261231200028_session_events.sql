-- Funnel engine, part 1: consented session events, partitioned by month.
-- Spec: docs/superpowers/specs/2026-11-29-funnel-engine-design.md §1, §4.

ALTER TABLE public.tracking_sessions
  ADD COLUMN IF NOT EXISTS session_scope text CHECK (session_scope IN ('tab', 'page'));
COMMENT ON COLUMN public.tracking_sessions.session_scope IS
  'tab = id kept in sessionStorage; page = memory only (each full page load is a new visit, excluded from funnels); null = before 5.5.25 (included).';

CREATE SEQUENCE IF NOT EXISTS public.session_events_id_seq;

CREATE TABLE IF NOT EXISTS public.session_events (
  id bigint NOT NULL DEFAULT nextval('public.session_events_id_seq'),
  site_id uuid NOT NULL,
  session_id uuid NOT NULL,           -- tracking_sessions.id (no FK: partitioned + retention deletes)
  occurred_at timestamptz NOT NULL,
  event_name text NOT NULL CHECK (event_name ~ '^[a-z0-9_]{1,40}$'),
  page_path text CHECK (page_path IS NULL OR length(page_path) <= 512),
  props jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(props) = 'object' AND octet_length(props::text) <= 1024),
  PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);

CREATE INDEX IF NOT EXISTS session_events_site_time_idx ON public.session_events (site_id, occurred_at);
CREATE INDEX IF NOT EXISTS session_events_site_event_time_idx ON public.session_events (site_id, event_name, occurred_at);
CREATE INDEX IF NOT EXISTS session_events_session_time_idx ON public.session_events (session_id, occurred_at);

ALTER TABLE public.session_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.session_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.session_events_id_seq FROM PUBLIC, anon, authenticated;

-- Create monthly partitions session_events_yYYYYmMM from p_from's month, p_months ahead. Returns how many were new.
CREATE OR REPLACE FUNCTION public.ensure_session_event_partitions(p_from date, p_months integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  m date := date_trunc('month', p_from)::date;
  name text;
  created integer := 0;
BEGIN
  FOR i IN 0 .. greatest(p_months, 1) - 1 LOOP
    name := format('session_events_y%sm%s', to_char(m, 'YYYY'), to_char(m, 'MM'));
    IF to_regclass('public.' || name) IS NULL THEN
      -- Bounds are explicit UTC literals so the session time zone never shifts a month boundary.
      EXECUTE format('CREATE TABLE public.%I PARTITION OF public.session_events FOR VALUES FROM (%L) TO (%L)',
        name, to_char(m, 'YYYY-MM-DD') || ' 00:00:00+00',
        to_char((m + interval '1 month')::date, 'YYYY-MM-DD') || ' 00:00:00+00');
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', name);
      EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', name);
      created := created + 1;
    END IF;
    m := (m + interval '1 month')::date;
  END LOOP;
  RETURN created;
END $$;

-- Drop monthly partitions whose upper bound is on or before p_before. Returns how many were dropped.
-- Note: relname parsing uses regexp_match (not substring(... from pattern)) + make_date, because
-- substring() with two parenthesized subexpressions returns only the FIRST one (the year), which
-- would read every partition's month as January and silently drop or keep the wrong partitions
-- across a year boundary.
CREATE OR REPLACE FUNCTION public.drop_old_session_event_partitions(p_before date)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r record;
  dropped integer := 0;
BEGIN
  FOR r IN
    SELECT c.relname,
           (regexp_match(c.relname, 'y(\d{4})m(\d{2})$')) AS m
      FROM pg_catalog.pg_inherits i
      JOIN pg_catalog.pg_class c ON c.oid = i.inhrelid
     WHERE i.inhparent = 'public.session_events'::regclass
  LOOP
    IF r.m IS NOT NULL
       AND (make_date(r.m[1]::int, r.m[2]::int, 1) + interval '1 month')::date <= p_before THEN
      EXECUTE format('DROP TABLE public.%I', r.relname);
      dropped := dropped + 1;
    END IF;
  END LOOP;
  RETURN dropped;
END $$;

-- Write one event for the visit active at p_at. Null when there is no such visit or the event is a duplicate
-- (same visit, event and item_id within 2 s). Scope is stored once, from the first event that carries one.
CREATE OR REPLACE FUNCTION public.record_session_event(
  p_site_id uuid, p_session text, p_at timestamptz, p_event_name text, p_page_path text, p_props jsonb, p_session_scope text)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_timeout integer;
  v_row uuid;
  v_item text := p_props ->> 'item_id';
  v_id bigint;
BEGIN
  IF p_site_id IS NULL OR p_session IS NULL OR p_at IS NULL THEN RETURN NULL; END IF;
  SELECT coalesce(s.session_timeout_minutes, 30) INTO v_timeout FROM public.sites s WHERE s.id = p_site_id;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT t.id INTO v_row
    FROM public.tracking_sessions t
   WHERE t.site_id = p_site_id AND t.session_id = p_session
     AND t.started_at <= p_at + interval '5 seconds'
     AND coalesce(t.last_activity, t.started_at) > p_at - make_interval(mins => v_timeout)
   ORDER BY t.started_at DESC
   LIMIT 1;
  IF v_row IS NULL THEN RETURN NULL; END IF;

  IF p_session_scope IN ('tab', 'page') THEN
    UPDATE public.tracking_sessions SET session_scope = p_session_scope WHERE id = v_row AND session_scope IS NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.session_events e
     WHERE e.session_id = v_row AND e.event_name = p_event_name
       AND e.occurred_at BETWEEN p_at - interval '2 seconds' AND p_at + interval '2 seconds'
       AND (e.props ->> 'item_id') IS NOT DISTINCT FROM v_item
       AND v_item IS NOT NULL
  ) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.session_events (site_id, session_id, occurred_at, event_name, page_path, props)
  VALUES (p_site_id, v_row, p_at, p_event_name, left(p_page_path, 512), coalesce(p_props, '{}'::jsonb))
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

REVOKE ALL ON FUNCTION public.ensure_session_event_partitions(date, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.drop_old_session_event_partitions(date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_session_event(uuid, text, timestamptz, text, text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_session_event(uuid, text, timestamptz, text, text, jsonb, text) TO service_role;

-- Current month + 3 ahead at deploy; the nightly funnel job keeps 3 months ahead after that.
SELECT public.ensure_session_event_partitions(current_date, 4);
