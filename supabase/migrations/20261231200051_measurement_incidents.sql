-- Measurement Intelligence PR 2 (spec 2026-12-16-measurement-intelligence-design.md §7.4, §7.5, §9.2, §10, §14.2, §15):
-- the run contract, anomalies, incidents with versioned diagnoses, quality-period lineage, the hourly cron and
-- retention. Shadow mode: visible_to_owner stays false on everything this PR writes; admins read all of it, owners
-- none of it. Diagnoses are admin-only. Notify and investigation columns exist and stay NULL.

-- ── Runs (§7.4) ────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.measurement_intel_runs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id          uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  day              date NOT NULL,                         -- the site day evaluated
  contract_version integer NOT NULL,                      -- MI_RUN_CONTRACT
  detector_version text NOT NULL,
  rules_version    text NOT NULL,
  status           text NOT NULL CHECK (status IN ('running', 'ok', 'failed', 'superseded')),
  attempts         integer NOT NULL DEFAULT 1 CHECK (attempts >= 1),
  claimed_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  error            text CHECK (error IS NULL OR length(error) <= 200),
  counts           jsonb,
  created_at       timestamptz NOT NULL DEFAULT now()
);
-- A site day is evaluated once per (detector_version, rules_version); one running run per site.
CREATE UNIQUE INDEX IF NOT EXISTS measurement_intel_runs_one_ok
  ON public.measurement_intel_runs (site_id, day, detector_version, rules_version) WHERE status = 'ok';
CREATE UNIQUE INDEX IF NOT EXISTS measurement_intel_runs_one_running
  ON public.measurement_intel_runs (site_id) WHERE status = 'running';
CREATE INDEX IF NOT EXISTS measurement_intel_runs_site_day ON public.measurement_intel_runs (site_id, day);

-- ── Incidents (§9.2) ───────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.measurement_incidents (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id                     uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  day_from                    date NOT NULL,
  day_to                      date NOT NULL CHECK (day_to >= day_from),
  status                      text NOT NULL CHECK (status IN ('open', 'resolved')),
  current_diagnosis_id        uuid,                       -- FK added below, once the diagnoses table exists
  headline_cause              text NOT NULL CHECK (headline_cause IN ('measurement_fault', 'configuration_change',
                                'real_change', 'bot_traffic', 'external_event', 'mixed', 'unknown')),
  headline_support            text NOT NULL CHECK (headline_support IN ('none', 'weak', 'moderate', 'strong')),
  immediate                   boolean NOT NULL DEFAULT false,
  visible_to_owner            boolean NOT NULL DEFAULT false,
  investigation               jsonb,                      -- PR 3
  investigation_run_id        uuid,
  investigation_diagnosis_seq integer,
  run_id                      uuid REFERENCES public.measurement_intel_runs(id) ON DELETE SET NULL,
  opened_at                   timestamptz NOT NULL DEFAULT now(),
  resolved_at                 timestamptz,
  opened_notified_at          timestamptz,                -- PR 4
  resolved_notified_at        timestamptz,
  digest_notified_at          timestamptz,
  updated_at                  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS measurement_incidents_site ON public.measurement_incidents (site_id, status, opened_at);

-- ── Diagnoses (§8.1): append-only, one row per change of diagnosis ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.measurement_incident_diagnoses (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id             uuid NOT NULL REFERENCES public.measurement_incidents(id) ON DELETE CASCADE,
  seq                     integer NOT NULL CHECK (seq >= 1),
  run_id                  uuid REFERENCES public.measurement_intel_runs(id) ON DELETE SET NULL,
  detector_version        text NOT NULL,
  rules_version           text NOT NULL,
  evidence_schema_version integer NOT NULL,
  headline_cause          text NOT NULL CHECK (headline_cause IN ('measurement_fault', 'configuration_change',
                            'real_change', 'bot_traffic', 'external_event', 'mixed', 'unknown')),
  hypotheses              jsonb NOT NULL DEFAULT '[]'::jsonb,
  evidence                jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (incident_id, seq)
);
ALTER TABLE public.measurement_incidents DROP CONSTRAINT IF EXISTS measurement_incidents_current_diagnosis_fk;
ALTER TABLE public.measurement_incidents ADD CONSTRAINT measurement_incidents_current_diagnosis_fk
  FOREIGN KEY (current_diagnosis_id) REFERENCES public.measurement_incident_diagnoses(id) ON DELETE SET NULL;

-- ── Anomalies (§7.5) ───────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.measurement_anomalies (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id          uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  series           text NOT NULL CHECK (series IN ('sessions', 'page_views', 'aggregate_visits', 'consent_choices',
                     'analytics_accept_rate', 'form_starts', 'form_completions', 'form_completion_rate',
                     'goal_conversions', 'server_hits')),
  subject          jsonb NOT NULL DEFAULT '{}'::jsonb,    -- {} | {"form_id"} | {"goal_id"}
  kind             text NOT NULL CHECK (kind IN ('drop', 'spike', 'zero_while_active', 'rate_shift')),
  method           text NOT NULL CHECK (method IN ('daily', 'weekly_poisson', 'rate')),
  day_from         date NOT NULL,
  day_to           date NOT NULL CHECK (day_to >= day_from),
  observed         double precision NOT NULL,
  expected         jsonb NOT NULL,                        -- {median, low, high}
  score            double precision NOT NULL,
  p                double precision,
  tests_in_family  integer NOT NULL CHECK (tests_in_family >= 1),
  status           text NOT NULL CHECK (status IN ('open', 'resolved')),
  incident_id      uuid REFERENCES public.measurement_incidents(id) ON DELETE SET NULL,
  detector_version text NOT NULL,
  visible_to_owner boolean NOT NULL DEFAULT false,
  run_id           uuid REFERENCES public.measurement_intel_runs(id) ON DELETE SET NULL,
  opened_at        timestamptz NOT NULL DEFAULT now(),
  resolved_at      timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS measurement_anomalies_one_open
  ON public.measurement_anomalies (site_id, series, subject) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS measurement_anomalies_site ON public.measurement_anomalies (site_id, series, day_from, day_to);
CREATE INDEX IF NOT EXISTS measurement_anomalies_incident ON public.measurement_anomalies (incident_id);

-- resolved_at follows status; incidents also stamp updated_at.
CREATE OR REPLACE FUNCTION public.mi_stamp_status()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.status = 'resolved' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'resolved') THEN
    NEW.resolved_at := now();
  ELSIF NEW.status = 'open' THEN
    NEW.resolved_at := NULL;
  END IF;
  IF TG_TABLE_NAME = 'measurement_incidents' THEN
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.mi_stamp_status() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS mi_stamp_status ON public.measurement_anomalies;
CREATE TRIGGER mi_stamp_status BEFORE INSERT OR UPDATE ON public.measurement_anomalies
  FOR EACH ROW EXECUTE FUNCTION public.mi_stamp_status();
DROP TRIGGER IF EXISTS mi_stamp_status ON public.measurement_incidents;
CREATE TRIGGER mi_stamp_status BEFORE INSERT OR UPDATE ON public.measurement_incidents
  FOR EACH ROW EXECUTE FUNCTION public.mi_stamp_status();

-- ── Quality periods: lineage + shadow (§10, §14.2) ─────────────────────────────────────────────────────────────────
ALTER TABLE public.measurement_quality_periods
  ADD COLUMN IF NOT EXISTS run_id uuid REFERENCES public.measurement_intel_runs(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS rules_version text,
  ADD COLUMN IF NOT EXISTS visible_to_owner boolean NOT NULL DEFAULT false;
ALTER TABLE public.measurement_quality_periods DROP CONSTRAINT IF EXISTS measurement_quality_periods_incident_fk;
ALTER TABLE public.measurement_quality_periods ADD CONSTRAINT measurement_quality_periods_incident_fk
  FOREIGN KEY (incident_id) REFERENCES public.measurement_incidents(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS measurement_quality_periods_incident ON public.measurement_quality_periods (incident_id);

-- ── RLS ────────────────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.measurement_intel_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.measurement_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.measurement_incident_diagnoses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.measurement_anomalies ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admins read MI runs" ON public.measurement_intel_runs;
CREATE POLICY "Admins read MI runs" ON public.measurement_intel_runs FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));
DROP POLICY IF EXISTS "Admins read incidents" ON public.measurement_incidents;
CREATE POLICY "Admins read incidents" ON public.measurement_incidents FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));
DROP POLICY IF EXISTS "Owners read visible incidents" ON public.measurement_incidents;
CREATE POLICY "Owners read visible incidents" ON public.measurement_incidents FOR SELECT TO authenticated
  USING (visible_to_owner AND site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));
DROP POLICY IF EXISTS "Admins read diagnoses" ON public.measurement_incident_diagnoses;
CREATE POLICY "Admins read diagnoses" ON public.measurement_incident_diagnoses FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));
DROP POLICY IF EXISTS "Admins read anomalies" ON public.measurement_anomalies;
CREATE POLICY "Admins read anomalies" ON public.measurement_anomalies FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));
DROP POLICY IF EXISTS "Owners read visible anomalies" ON public.measurement_anomalies;
CREATE POLICY "Owners read visible anomalies" ON public.measurement_anomalies FOR SELECT TO authenticated
  USING (visible_to_owner AND site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));

-- Owners keep seeing coverage and owner-reported rows without an incident; rows of a shadow incident stay hidden.
DROP POLICY IF EXISTS "Owners read their quality periods" ON public.measurement_quality_periods;
CREATE POLICY "Owners read their quality periods" ON public.measurement_quality_periods FOR SELECT TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid())
         AND (visible_to_owner OR (incident_id IS NULL AND basis <> 'diagnosis')));
DROP POLICY IF EXISTS "Admins read quality periods" ON public.measurement_quality_periods;
CREATE POLICY "Admins read quality periods" ON public.measurement_quality_periods FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

REVOKE ALL ON public.measurement_intel_runs, public.measurement_incidents, public.measurement_incident_diagnoses,
  public.measurement_anomalies FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.measurement_intel_runs, public.measurement_incidents, public.measurement_incident_diagnoses,
  public.measurement_anomalies TO authenticated;
GRANT ALL ON public.measurement_intel_runs, public.measurement_incidents, public.measurement_incident_diagnoses,
  public.measurement_anomalies TO service_role;

-- ── Run contract RPCs (§7.4); the numbers come from thresholds.ts as arguments ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.mi_recover_stale_runs(
  p_detector_version text, p_rules_version text, p_stale_minutes integer, p_max_attempts integer,
  p_now timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_n integer;
BEGIN
  -- An old version is superseded; a current run that used up its attempts is failed. Others stay re-claimable.
  UPDATE public.measurement_intel_runs r
     SET status = CASE WHEN r.detector_version <> p_detector_version OR r.rules_version <> p_rules_version
                       THEN 'superseded' ELSE 'failed' END,
         error = CASE WHEN r.detector_version <> p_detector_version OR r.rules_version <> p_rules_version
                      THEN r.error ELSE coalesce(r.error, 'stale') END,
         finished_at = p_now
   WHERE r.status = 'running'
     AND r.claimed_at < p_now - make_interval(mins => p_stale_minutes)
     AND (r.detector_version <> p_detector_version OR r.rules_version <> p_rules_version OR r.attempts >= p_max_attempts);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;

CREATE OR REPLACE FUNCTION public.mi_claim_site_days(
  p_limit integer, p_detector_version text, p_rules_version text, p_contract_version integer,
  p_catch_up_days integer, p_settle_hours integer, p_stale_minutes integer, p_max_attempts integer,
  p_now timestamptz DEFAULT now())
RETURNS TABLE (run_id uuid, attempts integer, site_id uuid, day date, timezone text, goal_ids text[])
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  s       record;
  v_run   public.measurement_intel_runs;
  v_tz    text;
  v_today date;
  v_last  date;
  v_day   date;
  v_n     integer := 0;
BEGIN
  IF coalesce(p_limit, 0) < 1 THEN
    RETURN;
  END IF;
  FOR s IN SELECT si.id, si.conversion_goals FROM public.sites si WHERE si.is_active IS TRUE ORDER BY si.id
           FOR UPDATE SKIP LOCKED LOOP
    EXIT WHEN v_n >= p_limit;
    v_run := NULL;
    v_tz := public.site_tz(s.id);

    -- 1. A stale current run with attempts left is claimed again.
    UPDATE public.measurement_intel_runs m SET attempts = m.attempts + 1, claimed_at = p_now
     WHERE m.id = (SELECT x.id FROM public.measurement_intel_runs x
                    WHERE x.site_id = s.id AND x.status = 'running'
                      AND x.claimed_at < p_now - make_interval(mins => p_stale_minutes)
                      AND x.detector_version = p_detector_version AND x.rules_version = p_rules_version
                      AND x.attempts < p_max_attempts
                    LIMIT 1)
    RETURNING m.* INTO v_run;

    IF v_run.id IS NULL THEN
      -- 2. Days of one site apply in order: nothing new while one is running.
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.measurement_intel_runs x WHERE x.site_id = s.id AND x.status = 'running');
      -- 3. The first settled day of the window without a current ok/failed run. Today is never settled.
      v_today := (p_now AT TIME ZONE v_tz)::date;
      v_last := v_today - 1;
      IF p_now < (v_today::timestamp AT TIME ZONE v_tz) + make_interval(hours => p_settle_hours) THEN
        v_last := v_today - 2;
      END IF;
      FOR i IN 0 .. p_catch_up_days - 1 LOOP
        v_day := v_last - (p_catch_up_days - 1) + i;
        CONTINUE WHEN EXISTS (SELECT 1 FROM public.measurement_intel_runs x
                               WHERE x.site_id = s.id AND x.day = v_day AND x.status IN ('ok', 'failed')
                                 AND x.detector_version = p_detector_version AND x.rules_version = p_rules_version);
        INSERT INTO public.measurement_intel_runs (site_id, day, contract_version, detector_version, rules_version,
                                                   status, attempts, claimed_at)
        VALUES (s.id, v_day, p_contract_version, p_detector_version, p_rules_version, 'running', 1, p_now)
        RETURNING * INTO v_run;
        EXIT;
      END LOOP;
    END IF;

    IF v_run.id IS NOT NULL THEN
      run_id := v_run.id;
      attempts := v_run.attempts;
      site_id := s.id;
      day := v_run.day;
      timezone := v_tz;
      goal_ids := ARRAY(SELECT g.value->>'id'
                          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.conversion_goals) = 'array'
                                                         THEN s.conversion_goals ELSE '[]'::jsonb END) g
                         WHERE coalesce(g.value->>'id', '') <> '');
      RETURN NEXT;
      v_n := v_n + 1;
    END IF;
  END LOOP;
END;
$$;

-- Everything one site day writes, in one transaction (§7.4). Raises 55000 when the run is not this attempt's.
CREATE OR REPLACE FUNCTION public.mi_apply_site_day(p_run_id uuid, p_attempt integer, p_payload jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_run public.measurement_intel_runs;
  x     jsonb;
  v_ids uuid[];
BEGIN
  SELECT * INTO v_run FROM public.measurement_intel_runs r WHERE r.id = p_run_id FOR UPDATE;
  IF NOT FOUND OR v_run.status <> 'running' OR v_run.attempts <> p_attempt THEN
    RAISE EXCEPTION 'stale run %', p_run_id USING ERRCODE = '55000';
  END IF;

  -- 1. New incidents, without a current diagnosis yet (the diagnosis references the incident).
  FOR x IN SELECT e.value FROM jsonb_array_elements(coalesce(p_payload->'incidents', '[]'::jsonb)) e LOOP
    IF (x->>'is_new')::boolean THEN
      INSERT INTO public.measurement_incidents (id, site_id, day_from, day_to, status, headline_cause, headline_support,
                                                immediate, run_id, opened_at)
      VALUES ((x->>'id')::uuid, v_run.site_id, (x->>'day_from')::date, (x->>'day_to')::date, x->>'status',
              x->>'headline_cause', x->>'headline_support', (x->>'immediate')::boolean, v_run.id, clock_timestamp());
    END IF;
  END LOOP;

  -- 2. Diagnoses, appended (never updated).
  FOR x IN SELECT e.value FROM jsonb_array_elements(coalesce(p_payload->'diagnoses', '[]'::jsonb)) e LOOP
    IF NOT EXISTS (SELECT 1 FROM public.measurement_incidents i
                    WHERE i.id = (x->>'incident_id')::uuid AND i.site_id = v_run.site_id) THEN
      RAISE EXCEPTION 'diagnosis for an incident of another site' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.measurement_incident_diagnoses (id, incident_id, seq, run_id, detector_version, rules_version,
                                                       evidence_schema_version, headline_cause, hypotheses, evidence)
    VALUES ((x->>'id')::uuid, (x->>'incident_id')::uuid, (x->>'seq')::integer, v_run.id, x->>'detector_version',
            x->>'rules_version', (x->>'evidence_schema_version')::integer, x->>'headline_cause',
            coalesce(x->'hypotheses', '[]'::jsonb), coalesce(x->'evidence', '[]'::jsonb));
  END LOOP;

  -- 3. Incident fields, current diagnosis included (it must be one of the incident's own).
  FOR x IN SELECT e.value FROM jsonb_array_elements(coalesce(p_payload->'incidents', '[]'::jsonb)) e LOOP
    IF x->>'current_diagnosis_id' IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.measurement_incident_diagnoses d
          WHERE d.id = (x->>'current_diagnosis_id')::uuid AND d.incident_id = (x->>'id')::uuid) THEN
      RAISE EXCEPTION 'current diagnosis of another incident' USING ERRCODE = '22023';
    END IF;
    UPDATE public.measurement_incidents i
       SET day_from = (x->>'day_from')::date, day_to = (x->>'day_to')::date, status = x->>'status',
           headline_cause = x->>'headline_cause', headline_support = x->>'headline_support',
           immediate = (x->>'immediate')::boolean, current_diagnosis_id = (x->>'current_diagnosis_id')::uuid
     WHERE i.id = (x->>'id')::uuid AND i.site_id = v_run.site_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'incident % is not on this site', x->>'id' USING ERRCODE = '22023';
    END IF;
  END LOOP;

  -- 4. Anomalies: new rows in shadow; existing rows change only their mutable fields.
  FOR x IN SELECT e.value FROM jsonb_array_elements(coalesce(p_payload->'anomalies', '[]'::jsonb)) e LOOP
    IF (x->>'is_new')::boolean THEN
      INSERT INTO public.measurement_anomalies (id, site_id, series, subject, kind, method, day_from, day_to, observed,
                                                expected, score, p, tests_in_family, status, incident_id,
                                                detector_version, visible_to_owner, run_id)
      VALUES ((x->>'id')::uuid, v_run.site_id, x->>'series', coalesce(x->'subject', '{}'::jsonb), x->>'kind',
              x->>'method', (x->>'day_from')::date, (x->>'day_to')::date, (x->>'observed')::double precision,
              x->'expected', (x->>'score')::double precision, (x->>'p')::double precision,
              (x->>'tests_in_family')::integer, x->>'status', (x->>'incident_id')::uuid, x->>'detector_version',
              false, v_run.id);
    ELSE
      UPDATE public.measurement_anomalies a
         SET day_to = (x->>'day_to')::date, observed = (x->>'observed')::double precision, expected = x->'expected',
             score = (x->>'score')::double precision, p = (x->>'p')::double precision,
             tests_in_family = (x->>'tests_in_family')::integer, kind = x->>'kind', status = x->>'status',
             incident_id = (x->>'incident_id')::uuid
       WHERE a.id = (x->>'id')::uuid AND a.site_id = v_run.site_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'anomaly % is not on this site', x->>'id' USING ERRCODE = '22023';
      END IF;
    END IF;
  END LOOP;

  -- 5. Quality rows of every touched incident are replaced.
  v_ids := ARRAY(SELECT e.value::uuid FROM jsonb_array_elements_text(coalesce(p_payload->'quality'->'incident_ids', '[]'::jsonb)) e);
  IF EXISTS (SELECT 1 FROM unnest(v_ids) u(id)
              WHERE NOT EXISTS (SELECT 1 FROM public.measurement_incidents i WHERE i.id = u.id AND i.site_id = v_run.site_id)) THEN
    RAISE EXCEPTION 'quality rows for an incident of another site' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.measurement_quality_periods q WHERE q.site_id = v_run.site_id AND q.incident_id = ANY (v_ids);
  INSERT INTO public.measurement_quality_periods (site_id, series, subject, day_from, day_to, status, basis, incident_id,
                                                  run_id, rules_version, visible_to_owner)
  SELECT v_run.site_id, q.value->>'series', nullif(q.value->'subject', '{}'::jsonb), (q.value->>'day_from')::date,
         (q.value->>'day_to')::date, q.value->>'status', q.value->>'basis', (q.value->>'incident_id')::uuid,
         v_run.id, v_run.rules_version, false
    FROM jsonb_array_elements(coalesce(p_payload->'quality'->'rows', '[]'::jsonb)) q
   WHERE (q.value->>'incident_id')::uuid = ANY (v_ids);

  -- 6. The run is done.
  UPDATE public.measurement_intel_runs r SET status = 'ok', finished_at = clock_timestamp(), counts = p_payload->'counts'
   WHERE r.id = v_run.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.mi_fail_run(
  p_run_id uuid, p_attempt integer, p_error text, p_stale_minutes integer, p_max_attempts integer,
  p_now timestamptz DEFAULT now())
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  -- A stale attempt's failure is ignored. Below maxAttempts the run becomes claimable at once.
  UPDATE public.measurement_intel_runs r
     SET error = left(coalesce(p_error, ''), 200),
         status = CASE WHEN r.attempts >= p_max_attempts THEN 'failed' ELSE r.status END,
         finished_at = CASE WHEN r.attempts >= p_max_attempts THEN p_now ELSE r.finished_at END,
         claimed_at = CASE WHEN r.attempts >= p_max_attempts THEN r.claimed_at
                           ELSE p_now - make_interval(mins => p_stale_minutes + 1) END
   WHERE r.id = p_run_id AND r.status = 'running' AND r.attempts = p_attempt;
END;
$$;

-- Forms with the most starts in [p_from, p_to] site days (the detector evaluates at most p_limit, capped at 50).
CREATE OR REPLACE FUNCTION public.mi_top_forms(p_site_id uuid, p_from date, p_to date, p_limit integer)
RETURNS TABLE (form_id text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT f.form_id
    FROM public.form_sessions f
   WHERE f.site_id = p_site_id AND f.form_id IS NOT NULL
     AND f.started_at >= (p_from::timestamp AT TIME ZONE public.site_tz(p_site_id))
     AND f.started_at < ((p_to + 1)::timestamp AT TIME ZONE public.site_tz(p_site_id))
   GROUP BY f.form_id
   ORDER BY count(*) DESC, f.form_id
   LIMIT least(greatest(coalesce(p_limit, 10), 0), 50);
$$;

REVOKE ALL ON FUNCTION public.mi_recover_stale_runs(text, text, integer, integer, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mi_claim_site_days(integer, text, text, integer, integer, integer, integer, integer, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mi_apply_site_day(uuid, integer, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mi_fail_run(uuid, integer, text, integer, integer, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mi_top_forms(uuid, date, date, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mi_recover_stale_runs(text, text, integer, integer, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.mi_claim_site_days(integer, text, text, integer, integer, integer, integer, integer, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.mi_apply_site_day(uuid, integer, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.mi_fail_run(uuid, integer, text, integer, integer, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.mi_top_forms(uuid, date, date, integer) TO service_role;

-- ── Cron: secret in Vault, checked by the function (verify_jwt is off) ─────────────────────────────────────────────
DO $$
BEGIN
  -- Nested: without the extension, vault.secrets does not exist and must not be named in the same condition.
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'supabase_vault') THEN
    IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'measurement_intel_cron_secret') THEN
      PERFORM vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'measurement_intel_cron_secret',
        'x-cron-secret for the measurement-intel cron job → measurement-intel Edge Function');
    END IF;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.measurement_intel_cron_secret_matches(p_secret text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_secret IS NULL OR length(p_secret) < 32 THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM vault.decrypted_secrets
    WHERE name = 'measurement_intel_cron_secret' AND decrypted_secret = p_secret
  );
EXCEPTION WHEN undefined_table OR invalid_schema_name THEN
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION public.measurement_intel_cron_secret_matches(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.measurement_intel_cron_secret_matches(text) TO service_role;

-- Hourly at :47. Needs pg_cron, pg_net and Vault (not in every environment).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net')
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'supabase_vault') THEN
    PERFORM cron.schedule(
      'measurement-intel',
      '47 * * * *',
      $job$
      SELECT net.http_post(
        url := 'https://cxmkdtgfocgbfizawlwa.supabase.co/functions/v1/measurement-intel',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'measurement_intel_cron_secret')
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 60000
      );
      $job$
    );
  END IF;
END;
$$;

-- ── Retention (§15): MI rows at least(site cutoff, 400) days, runs at 400 days ────────────────────────────────────
CREATE OR REPLACE FUNCTION public.measurement_intel_retention()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_timed_out bigint;
  v_daily     bigint;
  v_runs      bigint;
  v_changes   bigint;
  v_periods   bigint;
  v_anomalies bigint;
  v_incidents bigint;
  v_mi_runs   bigint;
BEGIN
  UPDATE public.external_import_runs SET status = 'failed', error = 'timeout', finished_at = now()
   WHERE status = 'running' AND started_at < now() - interval '1 hour';
  GET DIAGNOSTICS v_timed_out = ROW_COUNT;

  DELETE FROM public.external_conversions_daily e
   USING public.sites s LEFT JOIN public.gdpr_settings g ON g.site_id = s.id
   WHERE e.site_id = s.id AND e.day < (now() - make_interval(days => coalesce(g.data_retention_days, 365)))::date;
  GET DIAGNOSTICS v_daily = ROW_COUNT;

  DELETE FROM public.external_import_runs WHERE started_at < now() - interval '400 days';
  GET DIAGNOSTICS v_runs = ROW_COUNT;

  DELETE FROM public.site_change_log l
   USING public.sites s LEFT JOIN public.gdpr_settings g ON g.site_id = s.id
   WHERE l.site_id = s.id
     AND l.changed_at < now() - make_interval(days => greatest(coalesce(g.data_retention_days, 365), 400));
  GET DIAGNOSTICS v_changes = ROW_COUNT;

  -- Incidents first: their diagnoses and quality rows go with them (ON DELETE CASCADE).
  DELETE FROM public.measurement_incidents i
   USING public.sites s LEFT JOIN public.gdpr_settings g ON g.site_id = s.id
   WHERE i.site_id = s.id
     AND i.day_to < (now() - make_interval(days => least(coalesce(g.data_retention_days, 365), 400)))::date;
  GET DIAGNOSTICS v_incidents = ROW_COUNT;

  DELETE FROM public.measurement_anomalies a
   USING public.sites s LEFT JOIN public.gdpr_settings g ON g.site_id = s.id
   WHERE a.site_id = s.id
     AND a.day_to < (now() - make_interval(days => least(coalesce(g.data_retention_days, 365), 400)))::date;
  GET DIAGNOSTICS v_anomalies = ROW_COUNT;

  DELETE FROM public.measurement_quality_periods q
   USING public.sites s LEFT JOIN public.gdpr_settings g ON g.site_id = s.id
   WHERE q.site_id = s.id
     AND q.day_to < (now() - make_interval(days => least(coalesce(g.data_retention_days, 365), 400)))::date;
  GET DIAGNOSTICS v_periods = ROW_COUNT;

  DELETE FROM public.measurement_intel_runs WHERE created_at < now() - interval '400 days';
  GET DIAGNOSTICS v_mi_runs = ROW_COUNT;

  RETURN jsonb_build_object('external_conversions_daily', v_daily, 'external_import_runs', v_runs,
                            'runs_timed_out', v_timed_out, 'site_change_log', v_changes,
                            'measurement_quality_periods', v_periods, 'measurement_anomalies', v_anomalies,
                            'measurement_incidents', v_incidents, 'measurement_intel_runs', v_mi_runs);
END;
$$;
REVOKE ALL ON FUNCTION public.measurement_intel_retention() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.measurement_intel_retention() TO service_role;

NOTIFY pgrst, 'reload schema';
