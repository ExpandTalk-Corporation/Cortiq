-- Visitor erasure (GDPR art. 17): the site owner deletes every row CortIQ holds for one visitor.
--
-- erase_visitor(site, session_ids, visitor_id, hashed_email) resolves all keys that belong to
-- the visitor and deletes their rows in every table holding visitor-level data. The table list is
-- ERASURE_TARGETS below; tests/foundation/visitor-erasure.test.mjs fails when a migration adds a
-- table with a visitor key column (visitor_id, session_id, visitor_hash, hashed_email, …) that is
-- neither listed here nor exempted in the test with a reason.
--
-- Key resolution (one pass, site-scoped):
--   1. given session ids, + sessions of the given unified visitor (first_session_id, visitor_events,
--      visitor_session_links), + sessions of conversions with the given hashed email;
--   2. + the row ids of tracking_sessions / ai_agent_sessions for those sessions (several tables
--      store tracking_sessions.id or ai_agent_sessions.id in their session_id column) and back;
--   3. + visitor_hash values seen on those sessions, and every session carrying such a hash;
--   4. visitor ids = the given one + unified_visitors whose first session is in the set + visitor ids
--      on visitor_events / visitor_session_links rows of those sessions.
--
-- Audit: visitor_erasures stores who ran it (the account), when, which KINDS of identifier were
-- given and row counts per table. Never the identifiers themselves.

-- ── 1. Audit table ──────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.visitor_erasures (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id          uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  erased_by        uuid NOT NULL,
  erased_at        timestamptz NOT NULL DEFAULT now(),
  identifier_kinds text[] NOT NULL,
  rows_deleted     jsonb NOT NULL DEFAULT '{}'::jsonb,
  total_rows       integer NOT NULL DEFAULT 0,
  CONSTRAINT visitor_erasures_kinds_check
    CHECK (identifier_kinds <@ ARRAY['session_id', 'visitor_id', 'hashed_email']::text[])
);

CREATE INDEX IF NOT EXISTS idx_visitor_erasures_site ON public.visitor_erasures (site_id, erased_at DESC);

ALTER TABLE public.visitor_erasures ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Owners read their erasure log" ON public.visitor_erasures;
CREATE POLICY "Owners read their erasure log" ON public.visitor_erasures
  FOR SELECT TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));

REVOKE ALL ON public.visitor_erasures FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.visitor_erasures FROM authenticated;
GRANT SELECT ON public.visitor_erasures TO authenticated;

COMMENT ON TABLE public.visitor_erasures IS
  'One row per erase_visitor() call: account, time, identifier kinds and row counts. Never visitor identifiers.';

-- ── 2. Erasure ──────────────────────────────────────────────────────────────────────────────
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
  -- session_array = text[] overlapping v_keys.
  c_targets CONSTANT text[][] := ARRAY[
    ARRAY['conversion_reported_channel', 'conversion_id', 'conversion', 'none'],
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
    ARRAY['ecommerce_events',       'session_id',          'session',       'site'],
    ARRAY['tracking_events',        'session_id',          'session',       'site'],
    ARRAY['event_debug_log',        'session_id',          'session',       'site'],
    ARRAY['ab_test_assignments',    'session_id',          'session',       'site'],
    ARRAY['consent_validations',    'session_id',          'session',       'site'],
    ARRAY['cookie_consents',        'session_id',          'session',       'site'],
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
  v_conv     uuid[];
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

  -- Conversions to erase (their reported channel cascades; counted first).
  v_conv := ARRAY(SELECT id FROM public.conversion_events
                  WHERE site_id = p_site_id
                    AND (session_id::text = ANY (v_keys) OR (v_email IS NOT NULL AND hashed_email = v_email)));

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
      WHEN 'conversion'    THEN format('%I = ANY ($6)', c_targets[i][2])
    END;

    EXECUTE format('DELETE FROM public.%I WHERE %s AND %s', c_targets[i][1], v_scope, v_match)
      USING p_site_id, v_keys, v_visitors, v_hashes, v_email, v_conv;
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
