-- HTTP status per AI-bot request, as reported by the server-side paths (server-hit adapters and
-- cloudflare-ingest). The AI Visibility tab shows it next to the UA probe: the probe imitates a bot's
-- user agent from CortIQ servers, this column is what the site actually answered the bot.
-- Only requests that reached the origin or the Worker are seen: a request blocked earlier by a CDN/WAF
-- never reaches an adapter, so the copy says "responses that reached your server/Worker".
-- The browser layer has no status (NULL).

ALTER TABLE public.ai_bot_traffic ADD COLUMN IF NOT EXISTS status_code smallint;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_bot_traffic_status_code_check') THEN
    ALTER TABLE public.ai_bot_traffic ADD CONSTRAINT ai_bot_traffic_status_code_check
      CHECK (status_code IS NULL OR status_code BETWEEN 100 AND 599);
  END IF;
END$$;

COMMENT ON COLUMN public.ai_bot_traffic.status_code IS
  'HTTP status the site answered, from server-hit or cloudflare-ingest. NULL for the browser layer and older rows.';

-- Merge trigger from 20261231200005, plus status_code (first server channel that reported one wins).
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
    region_code     = coalesce(t.region_code, NEW.region_code),
    status_code     = coalesce(t.status_code, NEW.status_code)
  WHERE t.id = v_id;

  RETURN NULL;  -- the request is already counted
END;
$$;

REVOKE ALL ON FUNCTION public.ai_bot_traffic_merge_cross_path() FROM PUBLIC, anon, authenticated;

-- Observed answers per bot over the last p_days (a rolling window, not report days). SECURITY INVOKER:
-- the ai_bot_traffic RLS policy limits rows to the caller's sites. Honeypot hits are left out (the trap
-- answers 404 by design). Rows without a status (browser layer, older adapters) are counted apart.
CREATE OR REPLACE FUNCTION public.get_ai_bot_observed_status(p_site_id uuid, p_days integer DEFAULT 30)
RETURNS TABLE (
  bot_name text, with_status bigint, s2xx bigint, s3xx bigint, s4xx bigint, s429 bigint, s5xx bigint,
  without_status bigint, last_seen timestamptz
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT t.bot_name,
         count(t.status_code),
         count(*) FILTER (WHERE t.status_code BETWEEN 200 AND 299),
         count(*) FILTER (WHERE t.status_code BETWEEN 300 AND 399),
         count(*) FILTER (WHERE t.status_code BETWEEN 400 AND 499 AND t.status_code <> 429),
         count(*) FILTER (WHERE t.status_code = 429),
         count(*) FILTER (WHERE t.status_code >= 500),
         count(*) FILTER (WHERE t.status_code IS NULL),
         max(t.detected_at)
  FROM public.ai_bot_traffic t
  WHERE t.site_id = p_site_id
    AND t.detected_at >= now() - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 90))
    AND t.bot_name IS NOT NULL
    AND coalesce(t.server_signal, '') <> 'honeypot'
  GROUP BY t.bot_name;
$$;

REVOKE ALL ON FUNCTION public.get_ai_bot_observed_status(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_ai_bot_observed_status(uuid, integer) TO authenticated, service_role;
