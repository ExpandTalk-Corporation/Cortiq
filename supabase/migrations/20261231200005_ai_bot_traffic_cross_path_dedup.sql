-- One AI-bot request = one ai_bot_traffic row, whatever number of ingest paths saw it.
--
-- Three paths write ai_bot_traffic:
--   js_tag      ai-bot-tracker (browser layer, after analytics consent)
--   server_hit  server-hit (cortiq-server.mjs, PHP adapter, WP plugin)
--   cloudflare  cloudflare-ingest (Cloudflare Worker)
-- A site running a server adapter AND the Worker (or the browser layer and a server adapter)
-- reported one request twice. None of the adapters sends a request id, so the same request is
-- recognised by: same site, same bot name, same path (no scheme/host/query/fragment/trailing
-- slash) within 30 seconds, reported by a channel that has not reported for that row yet.
-- Each channel reports a request at most once, so a second report from ANOTHER channel inside
-- the window is the same request; a second report from the SAME channel is a new request.
--
-- The BEFORE INSERT trigger merges such a report into the existing row and skips the insert
-- (RETURN NULL). A per-(site, bot, path) advisory lock serialises concurrent reports, so two
-- paths arriving at the same moment cannot both insert. Precedence: server/edge evidence wins
-- (source becomes 'server_log' if any server channel saw it); the browser layer adds what only
-- it knows (js_executed, probe_triggered, session_id). seen_by lists the channels.
--
-- Every reader (get_ai_bot_tracking, overview, source breakdown, coverage, health, MCP) counts
-- rows, so nothing downstream needs a change.

-- ── 1. Helpers ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ai_bot_path_key(p_url text)
RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = ''
AS $$
  SELECT coalesce(nullif(rtrim(lower(
    regexp_replace(split_part(split_part(coalesce(p_url, ''), '#', 1), '?', 1), '^[a-z][a-z0-9+.-]*://[^/]*', '', 'i')
  ), '/'), ''), '/');
$$;

-- Channel of a row written before seen_by existed (or by a function version that does not set it):
-- server-hit stores origin + path, cloudflare-ingest stores the path only.
CREATE OR REPLACE FUNCTION public.ai_bot_channel(p_source text, p_url text)
RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = ''
AS $$
  SELECT CASE
    WHEN coalesce(p_source, 'js_tag') <> 'server_log' THEN 'js_tag'
    WHEN p_url ~* '^https?://' THEN 'server_hit'
    ELSE 'cloudflare'
  END;
$$;

REVOKE ALL ON FUNCTION public.ai_bot_path_key(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_bot_channel(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_bot_path_key(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_bot_channel(text, text) TO service_role;

ALTER TABLE public.ai_bot_traffic ADD COLUMN IF NOT EXISTS seen_by text[];

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_bot_traffic_seen_by_check') THEN
    ALTER TABLE public.ai_bot_traffic ADD CONSTRAINT ai_bot_traffic_seen_by_check
      CHECK (seen_by IS NULL OR seen_by <@ ARRAY['js_tag', 'server_hit', 'cloudflare']::text[]);
  END IF;
END$$;

COMMENT ON COLUMN public.ai_bot_traffic.seen_by IS
  'Ingest channels that reported this request (js_tag, server_hit, cloudflare). NULL on rows from before 20261231200005: use ai_bot_channel(source, url).';

-- ── 2. Merge trigger ───────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ai_bot_traffic_merge_cross_path()
RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
  v_channel text;
  v_path text := public.ai_bot_path_key(NEW.url);
  v_at timestamptz := coalesce(NEW.detected_at, now());
  v_id uuid;
BEGIN
  v_channel := CASE
    WHEN NEW.seen_by IS NOT NULL AND cardinality(NEW.seen_by) = 1 THEN NEW.seen_by[1]
    ELSE public.ai_bot_channel(NEW.source, NEW.url)
  END;
  NEW.seen_by := ARRAY[v_channel];

  PERFORM pg_advisory_xact_lock(hashtextextended(
    'ai_bot_traffic|' || NEW.site_id::text || '|' || coalesce(NEW.bot_name, '') || '|' || v_path, 0));

  SELECT t.id INTO v_id
  FROM public.ai_bot_traffic t
  WHERE t.site_id = NEW.site_id
    AND t.bot_name IS NOT DISTINCT FROM NEW.bot_name
    AND t.detected_at BETWEEN v_at - interval '30 seconds' AND v_at + interval '30 seconds'
    AND public.ai_bot_path_key(t.url) = v_path
    AND NOT (v_channel = ANY (coalesce(t.seen_by, ARRAY[public.ai_bot_channel(t.source, t.url)])))
  ORDER BY abs(extract(epoch FROM t.detected_at - v_at)), t.detected_at
  LIMIT 1;

  IF v_id IS NULL THEN
    RETURN NEW;
  END IF;

  UPDATE public.ai_bot_traffic t SET
    seen_by         = coalesce(t.seen_by, ARRAY[public.ai_bot_channel(t.source, t.url)]) || v_channel,
    source          = CASE WHEN NEW.source = 'server_log' THEN 'server_log' ELSE t.source END,
    js_executed     = coalesce(t.js_executed, false) OR coalesce(NEW.js_executed, false),
    probe_triggered = coalesce(t.probe_triggered, false) OR coalesce(NEW.probe_triggered, false),
    session_id      = coalesce(t.session_id, NEW.session_id),
    server_signal   = coalesce(t.server_signal, NEW.server_signal),
    request_type    = CASE WHEN coalesce(t.request_type, 'unknown') = 'unknown' THEN NEW.request_type ELSE t.request_type END,
    referrer        = coalesce(nullif(t.referrer, ''), NEW.referrer),
    country_code    = coalesce(t.country_code, NEW.country_code),
    region_code     = coalesce(t.region_code, NEW.region_code)
  WHERE t.id = v_id;

  RETURN NULL;  -- the request is already counted
END;
$$;

REVOKE ALL ON FUNCTION public.ai_bot_traffic_merge_cross_path() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trigger_zz_ai_bot_traffic_merge ON public.ai_bot_traffic;
-- zz: runs after trigger_anonymize_ip_ai_bot_traffic (triggers fire in name order).
CREATE TRIGGER trigger_zz_ai_bot_traffic_merge
  BEFORE INSERT ON public.ai_bot_traffic
  FOR EACH ROW EXECUTE FUNCTION public.ai_bot_traffic_merge_cross_path();

-- ── 3. One-off cleanup of provable duplicates ──────────────────────────────────────────────
-- Only server_hit + cloudflare pairs: the same request seen by both server paths, identical in
-- site, bot, user agent, anonymised IP and path, at most 5 seconds apart, and each row in exactly
-- one such pair (no ambiguous chains). The earlier row is kept and marked as seen by both.
-- Browser/server pairs are not touched: the browser layer can lag (consent), so a historical
-- match is not provably the same request.
CREATE TEMP TABLE _abt_srv AS
  SELECT id, site_id, bot_name, user_agent, ip_address, detected_at,
         public.ai_bot_path_key(url) AS path_key, public.ai_bot_channel(source, url) AS ch
  FROM public.ai_bot_traffic
  WHERE source = 'server_log' AND seen_by IS NULL;

CREATE TEMP TABLE _abt_pairs AS
  SELECT a.id AS keep_id, b.id AS drop_id, a.ch AS keep_ch, b.ch AS drop_ch
  FROM _abt_srv a
  JOIN _abt_srv b
    ON  b.site_id = a.site_id
    AND b.bot_name IS NOT DISTINCT FROM a.bot_name
    AND b.path_key = a.path_key
    AND b.user_agent IS NOT DISTINCT FROM a.user_agent
    AND b.ip_address IS NOT DISTINCT FROM a.ip_address
    AND b.ch <> a.ch
    AND b.detected_at >= a.detected_at
    AND b.detected_at <= a.detected_at + interval '5 seconds'
    AND (b.detected_at > a.detected_at OR b.id > a.id);

DELETE FROM _abt_pairs p
WHERE (SELECT count(*) FROM _abt_pairs q WHERE q.keep_id = p.keep_id) > 1
   OR (SELECT count(*) FROM _abt_pairs q WHERE q.drop_id = p.drop_id) > 1
   OR EXISTS (SELECT 1 FROM _abt_pairs q WHERE q.drop_id = p.keep_id)
   OR EXISTS (SELECT 1 FROM _abt_pairs q WHERE q.keep_id = p.drop_id);

UPDATE public.ai_bot_traffic t SET seen_by = ARRAY[p.keep_ch, p.drop_ch]
FROM _abt_pairs p WHERE t.id = p.keep_id;

DELETE FROM public.ai_bot_traffic t USING _abt_pairs p WHERE t.id = p.drop_id;

DROP TABLE _abt_pairs;
DROP TABLE _abt_srv;
