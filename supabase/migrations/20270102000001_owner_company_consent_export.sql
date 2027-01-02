-- Four faults found in the persona test 2027-01-02.
-- 1. A new account had no companies row, so track-event refused its own tracking key (401).
-- 2. Anyone with the public key could insert rows in cookie_consents and consent_validations.
-- 3. The GDPR export stopped at 1,000 rows per table and could not read tracking_events at all.
-- 4. Conversions were refused on sites with their own consent tool: only CortIQ's banner left a record.

-- 1. companies.id = sites.user_id in this data model. Created with the site, whoever creates it.
CREATE OR REPLACE FUNCTION public.ensure_owner_company()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.user_id IS NOT NULL THEN
    INSERT INTO public.companies (id, name)
    VALUES (NEW.user_id, coalesce(nullif(btrim(NEW.site_name), ''), 'Account'))
    ON CONFLICT (id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.ensure_owner_company() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS sites_ensure_owner_company ON public.sites;
CREATE TRIGGER sites_ensure_owner_company
  AFTER INSERT OR UPDATE OF user_id ON public.sites
  FOR EACH ROW EXECUTE FUNCTION public.ensure_owner_company();

INSERT INTO public.companies (id, name)
SELECT DISTINCT ON (s.user_id) s.user_id, coalesce(nullif(btrim(s.site_name), ''), 'Account')
  FROM public.sites s
 WHERE s.user_id IS NOT NULL
 ORDER BY s.user_id, s.created_at
ON CONFLICT (id) DO NOTHING;

-- 2. store-consent and consent-check write with the service role; no browser code writes here.
DROP POLICY IF EXISTS "Anyone can create cookie consents" ON public.cookie_consents;
DROP POLICY IF EXISTS "Anyone can create consent validations" ON public.consent_validations;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.cookie_consents, public.consent_validations FROM PUBLIC, anon, authenticated;

-- 4. The visitor's choice as another consent tool reported it. Kept apart from cookie_consents: these rows
--    exist only for some visits, so they must never count in acceptance statistics. No IP, UA or country.
CREATE TABLE IF NOT EXISTS public.session_consent_signals (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id     uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  session_id  text NOT NULL CHECK (length(session_id) BETWEEN 1 AND 255),
  analytics   boolean NOT NULL,
  marketing   boolean NOT NULL,
  gpc_signal  boolean NOT NULL DEFAULT false,
  source      text NOT NULL CHECK (source IN ('cookiebot', 'google_consent_mode')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL DEFAULT now() + interval '90 days',
  UNIQUE (site_id, session_id),
  CHECK (NOT (gpc_signal AND marketing))
);
CREATE INDEX IF NOT EXISTS session_consent_signals_expires_idx ON public.session_consent_signals (expires_at);
ALTER TABLE public.session_consent_signals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.session_consent_signals FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.session_consent_signals TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.session_consent_signals TO service_role;
DROP POLICY IF EXISTS "Site owners can view consent signals" ON public.session_consent_signals;
CREATE POLICY "Site owners can view consent signals" ON public.session_consent_signals
  FOR SELECT TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = (SELECT auth.uid())));

-- GPC is sticky, as in store-consent. A change or withdrawal (p_update_only) never creates a row.
CREATE OR REPLACE FUNCTION public.record_session_consent_signal(
  p_site_id uuid, p_session_id text, p_analytics boolean, p_marketing boolean,
  p_source text, p_gpc boolean, p_update_only boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.session_consent_signals s
     SET analytics  = p_analytics,
         gpc_signal = s.gpc_signal OR p_gpc,
         marketing  = p_analytics AND p_marketing AND NOT (s.gpc_signal OR p_gpc),
         source     = p_source,
         updated_at = now(),
         -- 90 days from the latest change of the choice, not from every repeated signal.
         expires_at = CASE WHEN (s.analytics, s.marketing) IS DISTINCT FROM
                                (p_analytics, p_analytics AND p_marketing AND NOT (s.gpc_signal OR p_gpc))
                           THEN now() + interval '90 days' ELSE s.expires_at END
   WHERE s.site_id = p_site_id AND s.session_id = p_session_id;
  IF FOUND THEN RETURN; END IF;
  IF p_update_only OR NOT p_analytics THEN
    -- A refusal must still stop a visit whose grant came from CortIQ's own banner.
    IF NOT (p_analytics AND p_marketing) AND EXISTS (
      SELECT 1 FROM public.cookie_consents c WHERE c.site_id = p_site_id AND c.session_id = p_session_id AND c.consent_given
    ) THEN
      INSERT INTO public.session_consent_signals (site_id, session_id, analytics, marketing, source, gpc_signal)
      VALUES (p_site_id, p_session_id, p_analytics, false, p_source, p_gpc)
      ON CONFLICT (site_id, session_id) DO NOTHING;
    END IF;
    RETURN;
  END IF;
  INSERT INTO public.session_consent_signals (site_id, session_id, analytics, marketing, source, gpc_signal)
  VALUES (p_site_id, p_session_id, true, p_marketing AND NOT p_gpc, p_source, p_gpc)
  ON CONFLICT (site_id, session_id) DO UPDATE
     SET gpc_signal = public.session_consent_signals.gpc_signal OR excluded.gpc_signal,
         analytics  = excluded.analytics,
         marketing  = excluded.marketing AND NOT (public.session_consent_signals.gpc_signal OR excluded.gpc_signal),
         source     = excluded.source,
         updated_at = now();
END;
$$;
REVOKE ALL ON FUNCTION public.record_session_consent_signal(uuid, text, boolean, boolean, text, boolean, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_session_consent_signal(uuid, text, boolean, boolean, text, boolean, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.session_consent_signal_retention()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE v_n bigint;
BEGIN
  DELETE FROM public.session_consent_signals s
   WHERE s.expires_at <= now()
      OR s.updated_at < now() - make_interval(days => coalesce(
           (SELECT g.data_retention_days FROM public.gdpr_settings g WHERE g.site_id = s.site_id LIMIT 1), 365));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.session_consent_signal_retention() FROM PUBLIC, anon, authenticated;

DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('session-consent-signal-retention', '20 3 * * *', 'SELECT public.session_consent_signal_retention()');
  END IF;
END
$cron$;

-- 3. One page of a site's visitor-level rows, in id order, for the owner's own export. Keyset, so the caller
--    knows it has everything when a page is short. The self-reported source stays aggregate only.
CREATE OR REPLACE FUNCTION public.export_site_rows(
  p_site_id uuid, p_table text, p_after text DEFAULT NULL, p_limit integer DEFAULT 1000
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer := least(greatest(coalesce(p_limit, 1000), 1), 2000);
  v_type  text;
  v_scope text := 'x.site_id = $1';
  v_rows  jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'site not found or not owned by caller' USING ERRCODE = '42501';
  END IF;
  -- EXPORT_TABLES: same list as src/lib/siteExport.ts (test).
  IF p_table IS NULL OR p_table <> ALL (ARRAY[
    'tracking_sessions', 'page_views', 'user_interactions', 'heatmap_data', 'tracking_events', 'session_events',
    'form_sessions', 'form_field_interactions', 'ecommerce_events', 'conversion_events', 'unified_visitors',
    'visitor_events', 'visitor_session_links', 'user_identities', 'cookie_consents', 'consent_validations',
    'session_consent_signals', 'ai_search_traffic', 'ai_bot_traffic', 'ai_agent_sessions', 'ai_agent_journey_steps',
    'web_vitals', 'scroll_depth', 'content_interactions', 'session_recordings', 'media_events',
    'media_progress_points', 'ab_test_assignments', 'event_debug_log', 'detected_cookies'
  ]) THEN
    RAISE EXCEPTION 'table is not part of the export' USING ERRCODE = '22023';
  END IF;
  SELECT format_type(a.atttypid, a.atttypmod) INTO v_type
    FROM pg_catalog.pg_attribute a
   WHERE a.attrelid = to_regclass('public.' || p_table) AND a.attname = 'id' AND NOT a.attisdropped;
  IF v_type IS NULL THEN  -- the table does not exist in this database
    RETURN jsonb_build_object('rows', '[]'::jsonb, 'last', NULL, 'exists', false);
  END IF;
  IF p_table = 'user_interactions' THEN
    v_scope := 'x.session_id IN (SELECT t.id FROM public.tracking_sessions t WHERE t.site_id = $1)';
  END IF;
  EXECUTE format(
    'SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.id), ''[]''::jsonb) FROM (
       SELECT x.* FROM public.%I x WHERE %s AND ($2 IS NULL OR x.id > $2::%s) ORDER BY x.id LIMIT $3) p',
    p_table, v_scope, v_type)
    INTO v_rows USING p_site_id, p_after, v_limit;
  RETURN jsonb_build_object('rows', v_rows, 'last', v_rows -> -1 ->> 'id', 'exists', true);
END;
$$;
REVOKE ALL ON FUNCTION public.export_site_rows(uuid, text, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.export_site_rows(uuid, text, text, integer) TO authenticated;

-- 4b. erase_visitor() also deletes the consent signals of the visitor's sessions. Same as 20261231200033 otherwise.
CREATE OR REPLACE FUNCTION public.erase_visitor(
  p_site_id      uuid,
  p_session_ids  text[] DEFAULT NULL,
  p_visitor_id   uuid   DEFAULT NULL,
  p_hashed_email text   DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid      uuid := auth.uid();
  v_email    text := lower(nullif(btrim(coalesce(p_hashed_email, '')), ''));
  v_given    text[];
  v_keys     text[] := ARRAY[]::text[];
  v_hashes   text[] := ARRAY[]::text[];
  v_visitors uuid[] := ARRAY[]::uuid[];
  v_kinds    text[] := ARRAY[]::text[];
  v_counts   jsonb := '{}'::jsonb;
  v_total    integer := 0;
  v_n        integer;
  -- ERASURE_TARGETS: (table, column, key kind, scope). Children before parents so each count is
  -- the table's own rows. scope: 'site' = site_id = $1; 'company' = company_id = $1 (agent
  -- telemetry stores the site id there); 'cohort' / 'segment' = via the parent table's site_id;
  -- 'tracking_session' = session_id is a tracking_sessions.id of this site.
  -- key kind: session = v_keys, visitor = v_visitors, hash = v_hashes, email = hashed email,
  -- session_array = text[] overlapping v_keys. A conversion's self-reported category goes with it
  -- (ON DELETE CASCADE from conversion_events); that table is only touched by its own migration.
  c_targets CONSTANT text[][] := ARRAY[
    ARRAY['conversion_events',      'session_id',          'session',       'site'],
    ARRAY['conversion_events',      'hashed_email',        'email',         'site'],
    ARRAY['user_interactions',      'session_id',          'session',       'tracking_session'],
    ARRAY['page_views',             'session_id',          'session',       'site'],
    ARRAY['form_field_interactions','session_id',          'session',       'site'],
    ARRAY['form_field_interactions','form_session_id',     'session',       'site'],
    ARRAY['form_sessions',          'session_id',          'session',       'site'],
    ARRAY['session_recordings',     'session_id',          'session',       'site'],
    ARRAY['session_recordings',     'visitor_hash',        'hash',          'site'],
    ARRAY['content_interactions',   'session_id',          'session',       'site'],
    ARRAY['content_interactions',   'visitor_hash',        'hash',          'site'],
    ARRAY['scroll_depth',           'session_id',          'session',       'site'],
    ARRAY['scroll_depth',           'visitor_hash',        'hash',          'site'],
    ARRAY['media_progress_points',  'session_id',          'session',       'site'],
    ARRAY['media_progress_points',  'visitor_hash',        'hash',          'site'],
    ARRAY['media_events',           'session_id',          'session',       'site'],
    ARRAY['cohort_members',         'visitor_hash',        'hash',          'cohort'],
    ARRAY['segment_members',        'visitor_hash',        'hash',          'segment'],
    ARRAY['web_vitals',             'session_id',          'session',       'site'],
    ARRAY['session_events',         'session_id',          'session',       'site'],
    ARRAY['ecommerce_events',       'session_id',          'session',       'site'],
    ARRAY['tracking_events',        'session_id',          'session',       'site'],
    ARRAY['event_debug_log',        'session_id',          'session',       'site'],
    ARRAY['ab_test_assignments',    'session_id',          'session',       'site'],
    ARRAY['consent_validations',    'session_id',          'session',       'site'],
    ARRAY['cookie_consents',        'session_id',          'session',       'site'],
    ARRAY['session_consent_signals','session_id',          'session',       'site'],
    ARRAY['ai_search_traffic',      'session_id',          'session',       'site'],
    ARRAY['ai_bot_traffic',         'session_id',          'session',       'site'],
    ARRAY['ai_agent_journey_steps', 'session_id',          'session',       'site'],
    ARRAY['agent_spans',            'web_session_id',      'session',       'company'],
    ARRAY['user_identities',        'session_ids',         'session_array', 'site'],
    ARRAY['visitor_events',         'visitor_id',          'visitor',       'site'],
    ARRAY['visitor_events',         'session_id',          'session',       'site'],
    ARRAY['visitor_session_links',  'visitor_id',          'visitor',       'site'],
    ARRAY['visitor_session_links',  'human_session_id',    'session',       'site'],
    ARRAY['visitor_session_links',  'ai_agent_session_id', 'session',       'site'],
    ARRAY['unified_visitors',       'id',                  'visitor',       'site'],
    ARRAY['unified_visitors',       'first_session_id',    'session',       'site'],
    ARRAY['ai_agent_sessions',      'session_id',          'session',       'site'],
    ARRAY['ai_agent_sessions',      'id',                  'session',       'site'],
    ARRAY['tracking_sessions',      'session_id',          'session',       'site'],
    ARRAY['tracking_sessions',      'id',                  'session',       'site']
  ];
  v_scope    text;
  v_match    text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '42501';
  END IF;
  IF p_site_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = v_uid
  ) THEN
    RAISE EXCEPTION 'site not found or not owned by caller' USING ERRCODE = '42501';
  END IF;

  SELECT coalesce(array_agg(DISTINCT s), ARRAY[]::text[]) INTO v_given
  FROM unnest(coalesce(p_session_ids, ARRAY[]::text[])) AS u(raw), btrim(raw) AS s
  WHERE s <> '';
  IF cardinality(v_given) > 50 OR EXISTS (SELECT 1 FROM unnest(v_given) s WHERE length(s) > 200) THEN
    RAISE EXCEPTION 'at most 50 session ids of at most 200 characters' USING ERRCODE = '22023';
  END IF;
  IF v_email IS NOT NULL AND v_email !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'hashed_email must be a SHA-256 hex digest' USING ERRCODE = '22023';
  END IF;
  IF cardinality(v_given) = 0 AND p_visitor_id IS NULL AND v_email IS NULL THEN
    RAISE EXCEPTION 'give at least one session id, visitor id or hashed email' USING ERRCODE = '22023';
  END IF;

  IF cardinality(v_given) > 0 THEN v_kinds := v_kinds || 'session_id'::text; END IF;
  IF p_visitor_id IS NOT NULL THEN v_kinds := v_kinds || 'visitor_id'::text; END IF;
  IF v_email IS NOT NULL THEN v_kinds := v_kinds || 'hashed_email'::text; END IF;

  -- 1. Sessions from the given identifiers.
  v_keys := v_given;
  IF p_visitor_id IS NOT NULL THEN
    v_visitors := ARRAY[p_visitor_id];
    v_keys := v_keys
      || ARRAY(SELECT first_session_id FROM public.unified_visitors
               WHERE site_id = p_site_id AND id = p_visitor_id AND first_session_id IS NOT NULL)
      || ARRAY(SELECT session_id::text FROM public.visitor_events
               WHERE site_id = p_site_id AND visitor_id = p_visitor_id AND session_id IS NOT NULL)
      || ARRAY(SELECT x::text FROM public.visitor_session_links l,
                 LATERAL unnest(ARRAY[l.human_session_id, l.ai_agent_session_id]) AS x
               WHERE l.site_id = p_site_id AND l.visitor_id = p_visitor_id AND x IS NOT NULL);
  END IF;
  IF v_email IS NOT NULL THEN
    v_keys := v_keys || ARRAY(SELECT session_id::text FROM public.conversion_events
                              WHERE site_id = p_site_id AND hashed_email = v_email AND session_id IS NOT NULL);
  END IF;

  -- 2. Session row ids <-> client session ids.
  v_keys := v_keys
    || ARRAY(SELECT unnest(ARRAY[id::text, session_id::text]) FROM public.tracking_sessions
             WHERE site_id = p_site_id AND (session_id::text = ANY (v_keys) OR id::text = ANY (v_keys)))
    || ARRAY(SELECT unnest(ARRAY[id::text, session_id::text]) FROM public.ai_agent_sessions
             WHERE site_id = p_site_id AND (session_id::text = ANY (v_keys) OR id::text = ANY (v_keys)));

  -- 3. visitor_hash values on those sessions, and every session carrying them.
  v_hashes := ARRAY(
    SELECT visitor_hash FROM public.session_recordings
      WHERE site_id = p_site_id AND session_id::text = ANY (v_keys) AND visitor_hash IS NOT NULL
    UNION SELECT visitor_hash FROM public.scroll_depth
      WHERE site_id = p_site_id AND session_id::text = ANY (v_keys) AND visitor_hash IS NOT NULL
    UNION SELECT visitor_hash FROM public.content_interactions
      WHERE site_id = p_site_id AND session_id::text = ANY (v_keys) AND visitor_hash IS NOT NULL);
  IF cardinality(v_hashes) > 0 THEN
    v_keys := v_keys || ARRAY(
      SELECT session_id::text FROM public.session_recordings
        WHERE site_id = p_site_id AND visitor_hash = ANY (v_hashes) AND session_id IS NOT NULL
      UNION SELECT session_id::text FROM public.scroll_depth
        WHERE site_id = p_site_id AND visitor_hash = ANY (v_hashes) AND session_id IS NOT NULL
      UNION SELECT session_id::text FROM public.content_interactions
        WHERE site_id = p_site_id AND visitor_hash = ANY (v_hashes) AND session_id IS NOT NULL);
  END IF;

  -- 4. Unified visitors of those sessions.
  v_visitors := v_visitors
    || ARRAY(SELECT id FROM public.unified_visitors
             WHERE site_id = p_site_id AND first_session_id = ANY (v_keys))
    || ARRAY(SELECT visitor_id FROM public.visitor_events
             WHERE site_id = p_site_id AND session_id::text = ANY (v_keys))
    || ARRAY(SELECT visitor_id FROM public.visitor_session_links
             WHERE site_id = p_site_id AND (human_session_id::text = ANY (v_keys) OR ai_agent_session_id::text = ANY (v_keys)));

  SELECT coalesce(array_agg(DISTINCT k), ARRAY[]::text[]) INTO v_keys FROM unnest(v_keys) k WHERE k IS NOT NULL AND k <> '';
  SELECT coalesce(array_agg(DISTINCT k), ARRAY[]::uuid[]) INTO v_visitors FROM unnest(v_visitors) k WHERE k IS NOT NULL;

  -- 5. Delete. A table missing in this database is skipped.
  FOR i IN 1 .. array_length(c_targets, 1) LOOP
    IF to_regclass('public.' || c_targets[i][1]) IS NULL OR NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = c_targets[i][1] AND column_name = c_targets[i][2]
    ) THEN
      CONTINUE;
    END IF;

    v_scope := CASE c_targets[i][4]
      WHEN 'site'             THEN 'site_id = $1'
      WHEN 'company'          THEN 'company_id = $1'
      WHEN 'cohort'           THEN 'cohort_id IN (SELECT id FROM public.cohorts WHERE site_id = $1)'
      WHEN 'segment'          THEN 'segment_id IN (SELECT id FROM public.segments WHERE site_id = $1)'
      WHEN 'tracking_session' THEN 'session_id::text IN (SELECT id::text FROM public.tracking_sessions WHERE site_id = $1)'
      ELSE 'true'
    END;
    v_match := CASE c_targets[i][3]
      WHEN 'session'       THEN format('%I::text = ANY ($2)', c_targets[i][2])
      WHEN 'session_array' THEN format('%I::text[] && $2', c_targets[i][2])
      WHEN 'visitor'       THEN format('%I = ANY ($3)', c_targets[i][2])
      WHEN 'hash'          THEN format('%I = ANY ($4)', c_targets[i][2])
      WHEN 'email'         THEN format('$5 IS NOT NULL AND %I = $5', c_targets[i][2])
    END;

    EXECUTE format('DELETE FROM public.%I WHERE %s AND %s', c_targets[i][1], v_scope, v_match)
      USING p_site_id, v_keys, v_visitors, v_hashes, v_email;
    GET DIAGNOSTICS v_n = ROW_COUNT;

    IF v_n > 0 THEN
      v_counts := jsonb_set(v_counts, ARRAY[c_targets[i][1]],
                            to_jsonb(coalesce((v_counts ->> c_targets[i][1])::int, 0) + v_n));
      v_total := v_total + v_n;
    END IF;
  END LOOP;

  INSERT INTO public.visitor_erasures (site_id, erased_by, identifier_kinds, rows_deleted, total_rows)
  VALUES (p_site_id, v_uid, v_kinds, v_counts, v_total);

  RETURN jsonb_build_object('total_rows', v_total, 'rows_deleted', v_counts);
END;
$$;

REVOKE ALL ON FUNCTION public.erase_visitor(uuid, text[], uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.erase_visitor(uuid, text[], uuid, text) TO authenticated;

COMMENT ON FUNCTION public.erase_visitor(uuid, text[], uuid, text) IS
  'Site owner erases one visitor: all rows keyed by its sessions, visitor id, visitor hash or hashed email. Audit in visitor_erasures (counts only).';
