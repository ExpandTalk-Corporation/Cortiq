-- Measurement Intelligence change log (spec 2026-12-16-measurement-intelligence-design.md §5, §10).
-- site_change_log is written by triggers on the table that owns each setting, so every code path is covered.
-- site_changes is the one read path: it unions this log with the logs that already existed. It never exposes GA
-- property IDs, legal-profile answers, policy URLs or log file names. No backfill.

CREATE TABLE IF NOT EXISTS public.site_change_log (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  site_id      uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  changed_at   timestamptz NOT NULL DEFAULT now(),
  actor        uuid,
  actor_kind   text NOT NULL CHECK (actor_kind IN ('user', 'service')),
  source_table text NOT NULL,
  setting      text NOT NULL,
  old_value    jsonb,
  new_value    jsonb
);
CREATE INDEX IF NOT EXISTS site_change_log_site ON public.site_change_log (site_id, changed_at DESC);
ALTER TABLE public.site_change_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Owners read their change log" ON public.site_change_log;
CREATE POLICY "Owners read their change log" ON public.site_change_log FOR SELECT TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));
REVOKE ALL ON public.site_change_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.site_change_log TO authenticated;
GRANT ALL ON public.site_change_log TO service_role;

-- Goal list diff, matched by goal id: added/removed {id, name, type}; changed {id, name, fields, is_primary?}.
-- Never selector or value contents. NULL when nothing changed (a reorder, or saving the same list).
CREATE OR REPLACE FUNCTION public.goal_changes(p_old jsonb, p_new jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  WITH o AS (
    SELECT g.goal ->> 'id' AS id, g.goal
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_old) = 'array' THEN p_old ELSE '[]'::jsonb END) AS g(goal)
  ), n AS (
    SELECT g.goal ->> 'id' AS id, g.goal
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_new) = 'array' THEN p_new ELSE '[]'::jsonb END) AS g(goal)
  ), added AS (
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'name', n.goal -> 'name', 'type', n.goal -> 'type') ORDER BY n.id), '[]'::jsonb) AS a
      FROM n WHERE NOT EXISTS (SELECT 1 FROM o WHERE o.id = n.id)
  ), removed AS (
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'name', o.goal -> 'name', 'type', o.goal -> 'type') ORDER BY o.id), '[]'::jsonb) AS r
      FROM o WHERE NOT EXISTS (SELECT 1 FROM n WHERE n.id = o.id)
  ), changed AS (
    SELECT coalesce(jsonb_agg(
             jsonb_build_object('id', n.id, 'name', n.goal -> 'name',
               'fields', (SELECT jsonb_agg(k ORDER BY k) FROM jsonb_object_keys(o.goal || n.goal) AS k
                           WHERE k <> 'id' AND (o.goal -> k) IS DISTINCT FROM (n.goal -> k)))
             || CASE WHEN (coalesce(o.goal -> 'is_primary', 'false'::jsonb) = 'true'::jsonb)
                          <> (coalesce(n.goal -> 'is_primary', 'false'::jsonb) = 'true'::jsonb)
                     THEN jsonb_build_object('is_primary', jsonb_build_object(
                            'old', coalesce(o.goal -> 'is_primary', 'false'::jsonb) = 'true'::jsonb,
                            'new', coalesce(n.goal -> 'is_primary', 'false'::jsonb) = 'true'::jsonb))
                     ELSE '{}'::jsonb END
             ORDER BY n.id), '[]'::jsonb) AS c
      FROM o JOIN n ON o.id = n.id
     WHERE o.goal IS DISTINCT FROM n.goal
  )
  SELECT CASE WHEN a = '[]'::jsonb AND r = '[]'::jsonb AND c = '[]'::jsonb THEN NULL
              ELSE jsonb_build_object('added', a, 'removed', r, 'changed', c) END
    FROM added, removed, changed;
$$;
REVOKE ALL ON FUNCTION public.goal_changes(jsonb, jsonb) FROM PUBLIC, anon, authenticated;

-- One trigger function for sites, gdpr_settings and site_uptime: the logged columns come in as trigger arguments.
-- SECURITY DEFINER because the log has no client write grant (same as log_ga_property_change).
CREATE OR REPLACE FUNCTION public.log_site_setting_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_old   jsonb := CASE WHEN TG_OP = 'INSERT' THEN '{}'::jsonb ELSE to_jsonb(OLD) END;
  v_new   jsonb := to_jsonb(NEW);
  v_site  uuid  := (v_new ->> CASE WHEN TG_TABLE_NAME = 'sites' THEN 'id' ELSE 'site_id' END)::uuid;
  v_actor uuid  := auth.uid();
  v_col   text;
  v_o     jsonb;
  v_n     jsonb;
BEGIN
  FOR i IN 0 .. TG_NARGS - 1 LOOP
    v_col := TG_ARGV[i];
    v_o := nullif(v_old -> v_col, 'null'::jsonb);
    v_n := nullif(v_new -> v_col, 'null'::jsonb);
    CONTINUE WHEN v_o IS NOT DISTINCT FROM v_n;
    IF v_col = 'conversion_goals' THEN
      v_n := public.goal_changes(v_o, v_n);
      CONTINUE WHEN v_n IS NULL;
      v_o := NULL;
    ELSIF v_col = 'snippet_version' AND v_n IS NULL THEN
      CONTINUE;  -- record_uptime_check keeps the last version; a null is "not read", not a change
    END IF;
    INSERT INTO public.site_change_log (site_id, actor, actor_kind, source_table, setting, old_value, new_value)
    VALUES (v_site, v_actor, CASE WHEN v_actor IS NULL THEN 'service' ELSE 'user' END, TG_TABLE_NAME, v_col, v_o, v_n);
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.log_site_setting_changes() FROM PUBLIC, anon, authenticated;

-- snippet_version: when it is null, the old value from v_old would be logged as "changed to nothing". The function
-- skips it, and the next real version is logged with old_value = null.
DROP TRIGGER IF EXISTS log_site_changes ON public.sites;
CREATE TRIGGER log_site_changes
  AFTER UPDATE OF conversion_goals, tracking_mode, aggregate_measurement, consent_setup, consent_cmp, banner_language,
    timezone, session_timeout_minutes, is_active ON public.sites
  FOR EACH ROW EXECUTE FUNCTION public.log_site_setting_changes('conversion_goals', 'tracking_mode',
    'aggregate_measurement', 'consent_setup', 'consent_cmp', 'banner_language', 'timezone', 'session_timeout_minutes',
    'is_active');

DROP TRIGGER IF EXISTS log_gdpr_settings_changes ON public.gdpr_settings;
CREATE TRIGGER log_gdpr_settings_changes
  AFTER INSERT OR UPDATE ON public.gdpr_settings
  FOR EACH ROW EXECUTE FUNCTION public.log_site_setting_changes('cookie_consent_enabled', 'support_gpc',
    'cookiefree_mode', 'cookiefree_method', 'anonymize_ip', 'data_retention_days', 'heatmap_tracking_enabled',
    'click_to_load_enabled');

DROP TRIGGER IF EXISTS log_snippet_version_changes ON public.site_uptime;
CREATE TRIGGER log_snippet_version_changes
  AFTER INSERT OR UPDATE OF snippet_version ON public.site_uptime
  FOR EACH ROW EXECUTE FUNCTION public.log_site_setting_changes('snippet_version');

CREATE OR REPLACE FUNCTION public.log_jurisdiction_tighten_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_site  uuid;
  v_o     jsonb;
  v_n     jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_site := OLD.site_id;
    -- A site deletion cascades here after the site row is gone: nothing to log, and the log row would fail its FK.
    IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = v_site) THEN
      RETURN NULL;
    END IF;
    v_o := jsonb_build_object('purpose', OLD.purpose, 'setting', OLD.setting);
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.purpose IS NOT DISTINCT FROM OLD.purpose AND NEW.setting IS NOT DISTINCT FROM OLD.setting THEN
      RETURN NULL;
    END IF;
    v_site := NEW.site_id;
    v_o := jsonb_build_object('purpose', OLD.purpose, 'setting', OLD.setting);
    v_n := jsonb_build_object('purpose', NEW.purpose, 'setting', NEW.setting);
  ELSE
    v_site := NEW.site_id;
    v_n := jsonb_build_object('purpose', NEW.purpose, 'setting', NEW.setting);
  END IF;
  INSERT INTO public.site_change_log (site_id, actor, actor_kind, source_table, setting, old_value, new_value)
  VALUES (v_site, v_actor, CASE WHEN v_actor IS NULL THEN 'service' ELSE 'user' END, 'site_jurisdiction_tighten',
          'jurisdiction_tighten', v_o, v_n);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.log_jurisdiction_tighten_change() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS log_jurisdiction_tighten_changes ON public.site_jurisdiction_tighten;
CREATE TRIGGER log_jurisdiction_tighten_changes
  AFTER INSERT OR UPDATE OR DELETE ON public.site_jurisdiction_tighten
  FOR EACH ROW EXECUTE FUNCTION public.log_jurisdiction_tighten_change();

-- The view runs as the caller. ga_property_changes is service role only; the view needs only when a change
-- happened, so owners get those two columns of their own rows. Property IDs stay service role only.
GRANT SELECT (site_id, changed_at) ON public.ga_property_changes TO authenticated;
DROP POLICY IF EXISTS "Owners see when their GA property changed" ON public.ga_property_changes;
CREATE POLICY "Owners see when their GA property changed" ON public.ga_property_changes FOR SELECT TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));

CREATE OR REPLACE VIEW public.site_changes WITH (security_invoker = true) AS
  SELECT l.site_id, l.changed_at,
         CASE WHEN l.setting = 'snippet_version' THEN 'snippet_version' ELSE 'setting' END AS kind,
         l.setting,
         jsonb_build_object('old', l.old_value, 'new', l.new_value, 'actor_kind', l.actor_kind) AS summary,
         'site_change_log'::text AS source
    FROM public.site_change_log l
  UNION ALL
  SELECT g.site_id, g.changed_at, 'setting', 'ga_property_id', '{}'::jsonb, 'ga_property_changes'
    FROM public.ga_property_changes g
  UNION ALL
  SELECT p.site_id, p.changed_at, 'setting', 'legal_profile',
         jsonb_build_object('establishment_country', p.establishment_country, 'markets', to_jsonb(p.markets)),
         'site_legal_profile_log'
    FROM public.site_legal_profile_log p
  UNION ALL
  SELECT c.site_id, c.confirmed_at, 'setting', 'policy_confirmation',
         jsonb_build_object('tracking_mode', c.tracking_mode, 'consent_setup', c.consent_setup, 'marketing', c.marketing,
                            'checklist_version', c.checklist_version),
         'policy_confirmations'
    FROM public.policy_confirmations c
  UNION ALL
  SELECT i.site_id, i.created_at, 'import_run', 'server_logs',
         jsonb_build_object('status', i.status, 'processed_lines', i.processed_lines, 'failed_lines', i.failed_lines,
                            'log_format', i.log_format),
         'server_log_imports'
    FROM public.server_log_imports i
  UNION ALL
  SELECT r.site_id, r.started_at, 'import_run', r.source,
         jsonb_build_object('status', r.status, 'rows', r.rows, 'date_from', r.date_from, 'date_to', r.date_to),
         'external_import_runs'
    FROM public.external_import_runs r
  UNION ALL
  -- Enabled before the change log existed (or by a path that set only the timestamp): skip when the trigger logged it.
  SELECT s.id, s.aggregate_enabled_at, 'setting', 'aggregate_measurement', jsonb_build_object('new', true),
         'sites.aggregate_enabled_at'
    FROM public.sites s
   WHERE s.aggregate_enabled_at IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.site_change_log l
                      WHERE l.site_id = s.id AND l.setting = 'aggregate_measurement'
                        AND abs(extract(epoch FROM l.changed_at - s.aggregate_enabled_at)) <= 60)
  UNION ALL
  SELECT s.id, s.reported_channel_enabled_at, 'setting', 'reported_channel', jsonb_build_object('new', true),
         'sites.reported_channel_enabled_at'
    FROM public.sites s
   WHERE s.reported_channel_enabled_at IS NOT NULL;

REVOKE ALL ON public.site_changes FROM PUBLIC, anon;
GRANT SELECT ON public.site_changes TO authenticated, service_role;

-- Data quality periods (§10). Written by the service role (PR 2); PR 2 adds the incident_id FK with its table.
CREATE TABLE IF NOT EXISTS public.measurement_quality_periods (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id     uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  -- A series key from _shared/measurement-intel/series.ts, or 'all' for a site-wide gap.
  series      text NOT NULL CHECK (series IN ('all', 'sessions', 'page_views', 'aggregate_visits', 'consent_choices',
                'analytics_accept_rate', 'form_starts', 'form_completions', 'form_completion_rate', 'goal_conversions',
                'server_hits')),
  subject     jsonb,
  day_from    date NOT NULL,
  day_to      date NOT NULL CHECK (day_to >= day_from),
  status      text NOT NULL CHECK (status IN ('missing', 'partial', 'suspected_fault', 'confirmed_fault')),
  basis       text NOT NULL CHECK (basis IN ('diagnosis', 'coverage', 'owner_reported')),
  incident_id uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  -- "The owner reports …" never upgrades the data to a confirmed fault.
  CONSTRAINT measurement_quality_owner_not_confirmed CHECK (NOT (basis = 'owner_reported' AND status = 'confirmed_fault'))
);
CREATE INDEX IF NOT EXISTS measurement_quality_periods_site ON public.measurement_quality_periods (site_id, day_from, day_to);
ALTER TABLE public.measurement_quality_periods ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Owners read their quality periods" ON public.measurement_quality_periods;
CREATE POLICY "Owners read their quality periods" ON public.measurement_quality_periods FOR SELECT TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));
REVOKE ALL ON public.measurement_quality_periods FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.measurement_quality_periods TO authenticated;
GRANT ALL ON public.measurement_quality_periods TO service_role;

-- Retention (§15): PR 0's parts unchanged, plus the change log (site cutoff, at least 400 days) and quality periods
-- (site cutoff: they describe data that is gone after it).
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

  DELETE FROM public.measurement_quality_periods q
   USING public.sites s LEFT JOIN public.gdpr_settings g ON g.site_id = s.id
   WHERE q.site_id = s.id AND q.day_to < (now() - make_interval(days => coalesce(g.data_retention_days, 365)))::date;
  GET DIAGNOSTICS v_periods = ROW_COUNT;

  RETURN jsonb_build_object('external_conversions_daily', v_daily, 'external_import_runs', v_runs,
                            'runs_timed_out', v_timed_out, 'site_change_log', v_changes,
                            'measurement_quality_periods', v_periods);
END;
$$;
REVOKE ALL ON FUNCTION public.measurement_intel_retention() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.measurement_intel_retention() TO service_role;

NOTIFY pgrst, 'reload schema';
