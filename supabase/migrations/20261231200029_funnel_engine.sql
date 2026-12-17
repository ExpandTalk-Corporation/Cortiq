-- Funnel engine, part 2: step format, matching, daily aggregates, jobs and report RPCs.
-- Spec: docs/superpowers/specs/2026-11-29-funnel-engine-design.md §2, §4.

-- ---------- Step format ----------
CREATE OR REPLACE FUNCTION public.funnel_steps_valid(p_steps jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  s jsonb;
  m jsonb;
  p record;
BEGIN
  IF p_steps IS NULL OR jsonb_typeof(p_steps) <> 'array' THEN RETURN false; END IF;
  IF jsonb_array_length(p_steps) NOT BETWEEN 2 AND 10 THEN RETURN false; END IF;
  FOR s IN SELECT value FROM jsonb_array_elements(p_steps) LOOP
    IF jsonb_typeof(s) <> 'object' OR jsonb_typeof(s -> 'name') IS DISTINCT FROM 'string'
       OR length(btrim(s ->> 'name')) NOT BETWEEN 1 AND 80 THEN RETURN false; END IF;
    m := s -> 'match';
    IF jsonb_typeof(m) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
    IF NOT (m ? 'event_name' OR m ? 'page_path') THEN RETURN false; END IF;
    IF m ? 'event_name' AND (jsonb_typeof(m -> 'event_name') <> 'string'
       OR (m ->> 'event_name') !~ '^[a-z0-9_]{1,40}$') THEN RETURN false; END IF;
    IF m ? 'page_path' AND (jsonb_typeof(m -> 'page_path') <> 'string' OR left(m ->> 'page_path', 1) <> '/'
       OR length(m ->> 'page_path') > 512) THEN RETURN false; END IF;
    IF coalesce(m ->> 'path_match', 'exact') NOT IN ('exact', 'prefix') THEN RETURN false; END IF;
    IF m ? 'props' THEN
      IF jsonb_typeof(m -> 'props') <> 'object' THEN RETURN false; END IF;
      FOR p IN SELECT key, value FROM jsonb_each(m -> 'props') LOOP
        IF p.key !~ '^[a-z0-9_]{1,40}$' OR jsonb_typeof(p.value) NOT IN ('string', 'number', 'boolean') THEN
          RETURN false;
        END IF;
      END LOOP;
    END IF;
  END LOOP;
  RETURN true;
END $$;

-- Controller ruling F5 (path normalization): a step's match.page_path is cleaned the same way a
-- stored event's page_path is cleaned by cleanPath() in supabase/functions/_shared/aggregate.js —
-- drop a ?query string and a #fragment, and drop a trailing slash unless the path is exactly "/".
-- Case is preserved and segments are never masked to ':id': the customer typed the literal pattern
-- they mean, not a URL we observed. Mirror this rule in the client validateSteps (Task 10).
CREATE OR REPLACE FUNCTION public.funnel_clean_path(p_path text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = '' AS $$
  SELECT CASE
           WHEN p_path IS NULL THEN NULL
           WHEN length(s) > 1 THEN coalesce(nullif(regexp_replace(s, '/+$', ''), ''), '/')
           ELSE s
         END
    FROM (SELECT split_part(split_part(p_path, '#', 1), '?', 1) AS s) t
$$;

-- Applies funnel_clean_path to every step's match.page_path, used on insert/update (funnels_guard)
-- and by the one-time migration of old-format rows below. Steps whose match.page_path is not a
-- string (missing, or malformed) are left untouched — funnel_steps_valid rejects those on its own.
CREATE OR REPLACE FUNCTION public.funnel_steps_normalize(p_steps jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE
           WHEN jsonb_typeof(p_steps) <> 'array' OR jsonb_array_length(p_steps) = 0 THEN p_steps
           ELSE coalesce(
             (SELECT jsonb_agg(
                       CASE WHEN jsonb_typeof(t.st -> 'match' -> 'page_path') = 'string'
                            THEN jsonb_set(t.st, '{match,page_path}',
                                   to_jsonb(public.funnel_clean_path(t.st #>> '{match,page_path}')))
                            ELSE t.st END
                       ORDER BY t.o)
                FROM jsonb_array_elements(p_steps) WITH ORDINALITY AS t(st, o)),
             p_steps)
         END
$$;

-- One-time migration of the old format [{name, url, event}] → {name, match{event_name, page_path, path_match: prefix}}.
UPDATE public.funnels f
   SET steps = public.funnel_steps_normalize((
     SELECT jsonb_agg(jsonb_build_object(
              'name', coalesce(nullif(btrim(t.s ->> 'name'), ''), 'Step ' || t.o),
              'match', jsonb_strip_nulls(jsonb_build_object(
                'event_name', coalesce(nullif(lower(btrim(t.s ->> 'event')), ''), 'page_view'),
                'page_path', nullif(coalesce(nullif(regexp_replace(t.s ->> 'url', '^https?://[^/]+', ''), ''), '/'), '/'),
                'path_match', 'prefix'))) ORDER BY t.o)
       FROM jsonb_array_elements(f.steps) WITH ORDINALITY AS t(s, o)))
 WHERE jsonb_typeof(f.steps) = 'array' AND jsonb_array_length(f.steps) > 0
   AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(f.steps) e WHERE jsonb_typeof(e) = 'object' AND e ? 'match');
-- A path of "/" (or none) means "any page", so page_path is left out and path_match is kept harmlessly.
-- funnel_steps_normalize strips the extracted path's query/fragment/trailing-slash before that check,
-- so e.g. {url:'https://x.se/cart/?q'} becomes page_path '/cart', not '/cart/?q'.
UPDATE public.funnels SET is_active = false WHERE coalesce(is_active, true) AND NOT public.funnel_steps_valid(steps);

ALTER TABLE public.funnels
  ADD COLUMN IF NOT EXISTS steps_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS backfill_pending boolean NOT NULL DEFAULT true,
  ADD CONSTRAINT funnels_steps_valid CHECK (NOT coalesce(is_active, true) OR public.funnel_steps_valid(steps));

-- New or edited funnels get a new version and wait for the nightly backfill. Only the service (the nightly job)
-- may clear backfill_pending; a customer's UPDATE keeps it. Runs as the customer (no SECURITY DEFINER), so it
-- also normalizes match.page_path on every insert/update (controller ruling F5) before the CHECK constraint runs.
CREATE OR REPLACE FUNCTION public.funnels_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.steps := public.funnel_steps_normalize(NEW.steps);

  IF TG_OP = 'INSERT' THEN
    NEW.steps_version := 1;
    NEW.backfill_pending := true;
  ELSIF NEW.steps IS DISTINCT FROM OLD.steps OR NEW.site_id IS DISTINCT FROM OLD.site_id
        OR (coalesce(NEW.is_active, true) AND NOT coalesce(OLD.is_active, true)) THEN
    NEW.steps_version := OLD.steps_version + 1;
    NEW.backfill_pending := true;
  ELSE
    NEW.steps_version := OLD.steps_version;
    IF current_user IN ('anon', 'authenticated') THEN NEW.backfill_pending := OLD.backfill_pending; END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS funnels_guard ON public.funnels;
CREATE TRIGGER funnels_guard BEFORE INSERT OR UPDATE ON public.funnels
  FOR EACH ROW EXECUTE FUNCTION public.funnels_guard();

-- ---------- Daily aggregates ----------
CREATE TABLE IF NOT EXISTS public.funnel_daily (
  funnel_id uuid NOT NULL REFERENCES public.funnels(id) ON DELETE CASCADE,
  site_id uuid NOT NULL,
  steps_version integer NOT NULL,
  day date NOT NULL,
  step_index smallint NOT NULL CHECK (step_index BETWEEN 1 AND 10),
  visits integer NOT NULL CHECK (visits >= 0),
  PRIMARY KEY (funnel_id, steps_version, day, step_index)
);
CREATE INDEX IF NOT EXISTS funnel_daily_site_day_idx ON public.funnel_daily (site_id, day);
ALTER TABLE public.funnel_daily ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.funnel_daily FROM PUBLIC, anon, authenticated;

-- ---------- Matching ----------
-- Literal prefix: LIKE special characters in the customer's path are escaped.
-- No SET search_path: this is a pure SQL function with no table/schema-qualified references other
-- than built-ins (always resolved via pg_catalog regardless of search_path), so there is no per-call
-- GUC save/restore (controller ruling, fix round 1). It still cannot be inlined — the NOT EXISTS
-- sublink over p_match's props disqualifies it from Postgres's single-statement-SQL-function inlining
-- (fix round 2 correction: do not claim it inlines). funnel_counts's new v_events predicate (below) is
-- what makes event_name filtering index-friendly regardless.
CREATE OR REPLACE FUNCTION public.funnel_step_match(p_event_name text, p_page_path text, p_props jsonb, p_match jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT (NOT (p_match ? 'event_name') OR p_event_name = p_match ->> 'event_name')
     AND (NOT (p_match ? 'page_path') OR CASE coalesce(p_match ->> 'path_match', 'exact')
            WHEN 'prefix' THEN p_page_path LIKE
              replace(replace(replace(p_match ->> 'page_path', '\', '\\'), '%', '\%'), '_', '\_') || '%'
            ELSE p_page_path = p_match ->> 'page_path' END)
     AND (NOT (p_match ? 'props') OR NOT EXISTS (
            SELECT 1 FROM jsonb_each_text(p_match -> 'props') m
             WHERE (p_props ->> m.key) IS DISTINCT FROM m.value))
$$;

-- Visits per (site-local day of step 1, step; sites.timezone, like every report day). A visit reaches step k when steps 1..k happen in order, (occurred_at, id) strictly
-- increasing. Step 1 is the visit's earliest match (looked up from the day before, so a visit that crossed midnight is never
-- counted on two days). Later steps may fall until the end of p_to + 1 day. Page-scope visits are excluded.
CREATE OR REPLACE FUNCTION public.funnel_counts(p_site_id uuid, p_steps jsonb, p_from date, p_to date)
RETURNS TABLE(day date, step_index integer, visits bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_tz text := public.site_tz(p_site_id);
  v_from timestamptz := (p_from::timestamp AT TIME ZONE v_tz);
  v_to1 timestamptz := ((p_to + 1)::timestamp AT TIME ZONE v_tz);
  v_to2 timestamptz := ((p_to + 2)::timestamp AT TIME ZONE v_tz);
  v_n integer := jsonb_array_length(p_steps);
  -- Per-step event_name (NULL where a step has no event_name constraint), 1-based like p_steps's
  -- positions. A sargable, redundant copy of what funnel_step_match already checks inside the jsonb,
  -- added so the planner can use (site_id, event_name, occurred_at) instead of scanning every event
  -- in the window (controller ruling, fix round 1 — results are unchanged, just filtered earlier).
  v_events text[];
BEGIN
  SELECT array_agg(t.st -> 'match' ->> 'event_name' ORDER BY t.o)
    INTO v_events
    FROM jsonb_array_elements(p_steps) WITH ORDINALITY AS t(st, o);
  RETURN QUERY
  WITH RECURSIVE walk(session_id, step_index, at, id, day) AS (
    SELECT f.session_id, 1, f.occurred_at, f.id, (f.occurred_at AT TIME ZONE v_tz)::date
      FROM (
        SELECT DISTINCT ON (e.session_id) e.session_id, e.occurred_at, e.id
          FROM public.session_events e
          JOIN public.tracking_sessions t ON t.id = e.session_id
         WHERE e.site_id = p_site_id
           AND e.occurred_at >= v_from - interval '1 day' AND e.occurred_at < v_to1
           AND (v_events[1] IS NULL OR e.event_name = v_events[1])
           AND t.session_scope IS DISTINCT FROM 'page'
           AND public.funnel_step_match(e.event_name, e.page_path, e.props, p_steps -> 0 -> 'match')
         ORDER BY e.session_id, e.occurred_at, e.id
      ) f
     WHERE f.occurred_at >= v_from
    UNION ALL
    SELECT w.session_id, w.step_index + 1, n.occurred_at, n.id, w.day
      FROM walk w
      CROSS JOIN LATERAL (
        SELECT e.occurred_at, e.id
          FROM public.session_events e
         WHERE e.session_id = w.session_id
           AND e.occurred_at >= w.at AND e.occurred_at < v_to2
           AND (e.occurred_at, e.id) > (w.at, w.id)
           AND (v_events[w.step_index + 1] IS NULL OR e.event_name = v_events[w.step_index + 1])
           AND public.funnel_step_match(e.event_name, e.page_path, e.props, p_steps -> w.step_index -> 'match')
         ORDER BY e.occurred_at, e.id
         LIMIT 1
      ) n
     WHERE w.step_index < v_n
  )
  SELECT w.day, w.step_index, count(*)::bigint FROM walk w GROUP BY w.day, w.step_index;
END $$;

-- ---------- Jobs ----------
CREATE OR REPLACE FUNCTION public.compute_funnel_daily(p_funnel_id uuid, p_from date, p_to date)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  f record;
  n integer;
BEGIN
  -- Serializes the hourly and nightly jobs per funnel instead of letting them collide on the same
  -- funnel_daily rows (controller ruling, fix round 1). Held only for this transaction; it is not the
  -- row lock on public.funnels that was blocking a customer's save.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_funnel_id::text, 0));
  SELECT id, site_id, steps, steps_version INTO f FROM public.funnels WHERE id = p_funnel_id;
  IF NOT FOUND OR NOT public.funnel_steps_valid(f.steps) THEN RETURN 0; END IF;
  DELETE FROM public.funnel_daily WHERE funnel_id = f.id AND day BETWEEN p_from AND p_to;
  INSERT INTO public.funnel_daily (funnel_id, site_id, steps_version, day, step_index, visits)
  SELECT f.id, f.site_id, f.steps_version, c.day, c.step_index, c.visits
    FROM public.funnel_counts(f.site_id, f.steps, p_from, p_to) c;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- Yesterday + today (the site's local days) for every active funnel. One failing funnel never stops the others.
-- The nightly job keeps a UTC "today": it recomputes the three days before it, which with this job's local
-- yesterday + today covers every site zone (UTC-12..UTC+14).
CREATE OR REPLACE FUNCTION public.refresh_funnels_hourly(p_now timestamptz DEFAULT now())
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_today date;
  r record;
  total integer := 0;
BEGIN
  FOR r IN SELECT id, site_id FROM public.funnels WHERE coalesce(is_active, true) LOOP
    BEGIN
      v_today := (p_now AT TIME ZONE public.site_tz(r.site_id))::date;
      total := total + public.compute_funnel_daily(r.id, v_today - 1, v_today);
    EXCEPTION WHEN others THEN
      RAISE WARNING 'refresh_funnels_hourly: funnel % failed: %', r.id, SQLERRM;
    END;
  END LOOP;
  RETURN total;
END $$;

-- One funnel's nightly recompute/backfill and its guarded pending-clear (controller ruling, fix round 1,
-- extracted out of refresh_funnels_nightly so the per-funnel row lock on public.funnels — taken only by
-- the UPDATE below, and only for a pending funnel — never has to be held across every other funnel's
-- work too). Returns 'backfilled', 'recent' or 'skipped' (funnel gone or inactive by the time this runs).
CREATE OR REPLACE FUNCTION public.refresh_funnel_nightly(p_funnel_id uuid, p_today date)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  f record;
  d date;
BEGIN
  SELECT ff.steps_version, ff.backfill_pending, coalesce(g.data_retention_days, 365) AS retention
    INTO f
    FROM public.funnels ff
    LEFT JOIN public.gdpr_settings g ON g.site_id = ff.site_id
   WHERE ff.id = p_funnel_id AND coalesce(ff.is_active, true);
  IF NOT FOUND THEN RETURN 'skipped'; END IF;
  IF f.backfill_pending THEN
    d := p_today - f.retention;
    WHILE d <= p_today LOOP
      PERFORM public.compute_funnel_daily(p_funnel_id, d, least(d + 30, p_today));
      d := d + 31;
    END LOOP;
    UPDATE public.funnels SET backfill_pending = false WHERE id = p_funnel_id AND steps_version = f.steps_version;
    RETURN 'backfilled';
  ELSE
    PERFORM public.compute_funnel_daily(p_funnel_id, p_today - 3, p_today - 1);
    RETURN 'recent';
  END IF;
END $$;

-- Partitions 3 months ahead; last 3 days for every active funnel; pending funnels backfilled over the site's retention
-- in 31-day chunks, then marked done — only if the definition did not change meanwhile. Kept as one function (tests
-- and the Task 12 load test call it by this signature) but now a thin loop over refresh_funnel_nightly per funnel.
-- It still runs as one transaction: production's lock-avoidance is public.run_funnels_nightly() below, which commits
-- after each funnel; this function only has to stay in PGlite's single BEGIN...ROLLBACK fixture transaction.
CREATE OR REPLACE FUNCTION public.refresh_funnels_nightly(p_today date DEFAULT (now() AT TIME ZONE 'UTC')::date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r record;
  v_result text;
  recent integer := 0;
  backfilled integer := 0;
  failed integer := 0;
BEGIN
  PERFORM public.ensure_session_event_partitions(p_today, 4);
  FOR r IN SELECT id FROM public.funnels WHERE coalesce(is_active, true) LOOP
    BEGIN
      v_result := public.refresh_funnel_nightly(r.id, p_today);
      IF v_result = 'backfilled' THEN backfilled := backfilled + 1;
      ELSIF v_result = 'recent' THEN recent := recent + 1; END IF;
    EXCEPTION WHEN others THEN
      failed := failed + 1;
      RAISE WARNING 'refresh_funnels_nightly: funnel % failed: %', r.id, SQLERRM;
    END;
  END LOOP;
  RETURN jsonb_build_object('recent', recent, 'backfilled', backfilled, 'failed', failed);
END $$;

-- Production entry point for cron (controller ruling, fix round 1): commits after each funnel, so no lock on
-- public.funnels is ever held across more than one funnel's work, and a customer's save of a different (or the
-- same, once its own funnel's COMMIT has run) funnel is never blocked by the whole nightly run.
-- No SET clause and not SECURITY DEFINER (fix round 2 — both forbid transaction control statements:
-- Postgres raises "invalid transaction termination" on the first COMMIT inside a procedure that has
-- either one, because both are implemented as an implicit SAVEPOINT around the call). Every name in
-- the body below is already schema-qualified (public.ensure_session_event_partitions, public.funnels,
-- public.refresh_funnel_nightly), so the lack of SET search_path costs nothing. Relies on grants alone
-- (owner only, like the other job functions) for the privilege separation SECURITY DEFINER would
-- otherwise have given it. PGlite runs its fixture inside one BEGIN...ROLLBACK block, so this
-- procedure cannot be CALLed there; (a) refresh_funnel_nightly and (b) refresh_funnels_nightly above
-- are what the fixture exercises, and this procedure's shape — and that it actually runs under CALL —
-- is checked in tests/foundation/funnel-engine.test.mjs instead (static header check + a behavioural
-- test on a separate, non-rolled-back PGlite instance).
CREATE OR REPLACE PROCEDURE public.run_funnels_nightly()
LANGUAGE plpgsql AS $$
DECLARE
  r record;
  v_today date := (now() AT TIME ZONE 'UTC')::date;
BEGIN
  PERFORM public.ensure_session_event_partitions(v_today, 4);
  -- Creating a month partition takes an ACCESS EXCLUSIVE lock on public.session_events. Commit it at once
  -- (Task 12 review, M8) so ingest is not blocked until the first funnel's COMMIT.
  COMMIT;
  FOR r IN SELECT id FROM public.funnels WHERE coalesce(is_active, true) LOOP
    BEGIN
      PERFORM public.refresh_funnel_nightly(r.id, v_today);
    EXCEPTION WHEN others THEN
      RAISE WARNING 'run_funnels_nightly: funnel % failed: %', r.id, SQLERRM;
    END;
    COMMIT;
  END LOOP;
END $$;

-- ---------- Report ----------
CREATE OR REPLACE FUNCTION public.funnel_step_rows(p_steps jsonb, p_counts jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  WITH s AS (
    SELECT t.o::integer AS idx, t.st ->> 'name' AS name, coalesce((p_counts ->> t.o::text)::bigint, 0) AS visits
      FROM jsonb_array_elements(p_steps) WITH ORDINALITY AS t(st, o)
  ), w AS (
    SELECT idx, name, visits,
           first_value(visits) OVER (ORDER BY idx) AS first_v,
           lag(visits) OVER (ORDER BY idx) AS prev_v
      FROM s
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'index', idx, 'name', name, 'visits', visits,
           'conversion_from_previous', CASE WHEN prev_v IS NULL THEN NULL WHEN prev_v = 0 THEN 0
                                            ELSE round(visits::numeric / prev_v, 4) END,
           'conversion_from_first', CASE WHEN first_v = 0 THEN 0 ELSE round(visits::numeric / first_v, 4) END,
           'drop_off', CASE WHEN prev_v IS NULL THEN NULL ELSE prev_v - visits END) ORDER BY idx), '[]'::jsonb)
    FROM w
$$;

CREATE OR REPLACE FUNCTION public.funnel_page_scope_visits(p_site_id uuid, p_from date, p_to date)
RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT count(*)::bigint FROM public.tracking_sessions
   WHERE site_id = p_site_id AND session_scope = 'page'
     AND started_at >= (p_from::timestamp AT TIME ZONE public.site_tz(p_site_id)) AND started_at < ((p_to + 1)::timestamp AT TIME ZONE public.site_tz(p_site_id))
$$;

-- Exact when aggregate measurement is on (consented visits / all visits); otherwise the banner's analytics acceptance
-- rate, labelled estimate. Null rate when there is nothing to divide by.
CREATE OR REPLACE FUNCTION public.funnel_coverage(p_site_id uuid, p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_tz text := public.site_tz(p_site_id);
  v_from timestamptz := (p_from::timestamp AT TIME ZONE v_tz);
  v_to1 timestamptz := ((p_to + 1)::timestamp AT TIME ZONE v_tz);
  v_agg boolean;
  v_consented bigint;
  v_total bigint;
  v_answers bigint;
  v_accepted bigint;
BEGIN
  SELECT aggregate_measurement INTO v_agg FROM public.sites WHERE id = p_site_id;
  IF coalesce(v_agg, false) THEN
    SELECT count(*) INTO v_consented FROM public.tracking_sessions
     WHERE site_id = p_site_id AND started_at >= v_from AND started_at < v_to1;
    SELECT coalesce(sum(visits), 0) INTO v_total FROM public.aggregate_sources_daily
     WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to;
    RETURN jsonb_build_object('kind', 'exact', 'consented_visits', v_consented, 'all_visits', v_total,
      'rate', CASE WHEN v_total = 0 THEN NULL ELSE least(1, round(v_consented::numeric / v_total, 4)) END);
  END IF;
  SELECT count(*), count(*) FILTER (WHERE consent_types -> 'analytics' = 'true'::jsonb)
    INTO v_answers, v_accepted
    FROM public.cookie_consents WHERE site_id = p_site_id AND created_at >= v_from AND created_at < v_to1;
  RETURN jsonb_build_object('kind', 'estimate', 'answers', v_answers,
    'rate', CASE WHEN v_answers = 0 THEN NULL ELSE round(v_accepted::numeric / v_answers, 4) END);
END $$;

CREATE OR REPLACE FUNCTION public.funnel_report_core(p_site_id uuid, p_funnel_id uuid, p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  f record;
  v_counts jsonb;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN
    RAISE EXCEPTION 'invalid date range' USING ERRCODE = '22023';
  END IF;
  SELECT id, funnel_name, steps, steps_version, backfill_pending INTO f
    FROM public.funnels WHERE id = p_funnel_id AND site_id = p_site_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'funnel not found' USING ERRCODE = 'P0002'; END IF;
  SELECT jsonb_object_agg(d.step_index::text, d.v) INTO v_counts
    FROM (SELECT step_index, sum(visits)::bigint AS v FROM public.funnel_daily
           WHERE funnel_id = f.id AND steps_version = f.steps_version AND day BETWEEN p_from AND p_to
           GROUP BY step_index) d;
  RETURN jsonb_build_object(
    'funnel_id', f.id, 'name', f.funnel_name, 'from', p_from, 'to', p_to,
    'steps', public.funnel_step_rows(f.steps, coalesce(v_counts, '{}'::jsonb)),
    'page_scope_visits', public.funnel_page_scope_visits(p_site_id, p_from, p_to),
    'coverage', public.funnel_coverage(p_site_id, p_from, p_to),
    'backfill_pending', f.backfill_pending,
    'exploration', false);
END $$;

CREATE OR REPLACE FUNCTION public.get_funnel_report(p_site_id uuid, p_funnel_id uuid, p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN public.funnel_report_core(p_site_id, p_funnel_id, p_from, p_to);
END $$;

-- Unsaved definition straight from session_events. ≤ 31 days; runs under the caller's statement timeout.
CREATE OR REPLACE FUNCTION public.explore_funnel(p_site_id uuid, p_steps jsonb, p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_counts jsonb;
  v_steps jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 30 THEN
    RAISE EXCEPTION 'exploration range must be 1–31 days' USING ERRCODE = '22023';
  END IF;
  -- F5 consistency (controller ruling, fix round 1): the same normalization funnels_guard applies on
  -- save, so exploring a dirty path (e.g. "/checkout/?a") matches the same events a saved funnel would.
  v_steps := public.funnel_steps_normalize(p_steps);
  IF NOT public.funnel_steps_valid(v_steps) THEN
    RAISE EXCEPTION 'invalid funnel steps' USING ERRCODE = '22023';
  END IF;
  SELECT jsonb_object_agg(c.step_index::text, c.v) INTO v_counts
    FROM (SELECT step_index, sum(visits)::bigint AS v
            FROM public.funnel_counts(p_site_id, v_steps, p_from, p_to) GROUP BY step_index) c;
  RETURN jsonb_build_object(
    'funnel_id', NULL, 'name', NULL, 'from', p_from, 'to', p_to,
    'steps', public.funnel_step_rows(v_steps, coalesce(v_counts, '{}'::jsonb)),
    'page_scope_visits', public.funnel_page_scope_visits(p_site_id, p_from, p_to),
    'coverage', public.funnel_coverage(p_site_id, p_from, p_to),
    'backfill_pending', false,
    'exploration', true);
END $$;

-- ---------- Grants ----------
REVOKE ALL ON FUNCTION public.funnel_counts(uuid, jsonb, date, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.compute_funnel_daily(uuid, date, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.refresh_funnels_hourly(timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.refresh_funnel_nightly(uuid, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.refresh_funnels_nightly(date) FROM PUBLIC, anon, authenticated;
-- Owner only (unlike the other job functions, which stay callable by service_role): nothing in the
-- running system is meant to CALL this procedure except cron, which runs as the owner (fix round 2).
REVOKE ALL ON PROCEDURE public.run_funnels_nightly() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.funnel_page_scope_visits(uuid, date, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.funnel_coverage(uuid, date, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.funnel_report_core(uuid, uuid, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.funnel_report_core(uuid, uuid, date, date) TO service_role;
REVOKE ALL ON FUNCTION public.get_funnel_report(uuid, uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_funnel_report(uuid, uuid, date, date) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.explore_funnel(uuid, jsonb, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.explore_funnel(uuid, jsonb, date, date) TO authenticated;
-- funnel_steps_valid, funnel_clean_path, funnel_steps_normalize, funnel_step_match, funnel_step_rows and
-- funnels_guard stay executable: the CHECK constraint and the trigger run as the customer, and none of them read data.

-- ---------- Schedules (pg_cron is absent in PGlite) ----------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('funnels-hourly', '7 * * * *', 'SELECT public.refresh_funnels_hourly()');
    -- CALLs the procedure, not the function: it commits after each funnel (controller ruling, fix round 1),
    -- so no lock on public.funnels is held for the whole run.
    PERFORM cron.schedule('funnels-nightly', '20 2 * * *', 'CALL public.run_funnels_nightly()');
  END IF;
END $$;
