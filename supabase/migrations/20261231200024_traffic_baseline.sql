-- supabase/migrations/20261231200024_traffic_baseline.sql
-- Adaptive traffic baseline, shadow mode (docs/superpowers/specs/2026-12-07-adaptive-traffic-baseline-design.md).
-- 1. traffic_segment(): SQL twin of trafficSegment() in _shared/traffic-baseline/model.ts (test keeps the lists equal).
-- 2. aggregate_shape_daily: counts per site, day, stream and segment, rolled up before aggregate_visitors is deleted
--    (stream 'aggregate') or from tracking_sessions (stream 'sessions'). No hashes, no paths, no referrers.
--    Pilot sites only while the model runs in shadow mode.
-- 3. aggregate_filtered_daily also counts verified bots per ontology class, as reason 'bot:<class>'. The reason
--    stays in the primary key, so ingest_aggregate_hit's ON CONFLICT (site_id, day, reason) is unchanged.
-- 4. traffic_baseline_pilot_sites + traffic_baseline_daily (model output, versioned) + the nightly cron.
-- Nothing here changes an existing customer number. GPC is not read: an objection is not a traffic signal.

-- 1. Segment ---------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.traffic_segment(p_referrer_domain text, p_utm_source text, p_utm_medium text)
RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT CASE
    WHEN lower(coalesce(p_utm_medium, '')) IN ('email', 'e-mail', 'newsletter') THEN 'email'
    WHEN coalesce(p_utm_source, '') <> '' THEN 'campaign'
    WHEN coalesce(p_referrer_domain, '') = '' THEN 'direct'
    WHEN p_referrer_domain ~* '(^|\.)(google|bing|duckduckgo|yahoo|ecosia|yandex|baidu|startpage|qwant|brave|kagi)\.' THEN 'search'
    ELSE 'referral'
  END
$$;

-- Host of a stored referrer (URL or bare domain), lower case, without www. Empty when there is none.
CREATE OR REPLACE FUNCTION public.traffic_referrer_host(p_referrer text)
RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
  SELECT regexp_replace(lower(coalesce(substring(coalesce(p_referrer, '') FROM '^(?:[a-zA-Z][a-zA-Z0-9+.-]*://)?([^/:?#@]+)'), '')), '^www\.', '')
$$;

-- 2. Pilot sites ------------------------------------------------------------------------------------------------
-- Admin table. Rows are inserted by hand (SQL editor) after deploy; site ids never go into the repository.
CREATE TABLE IF NOT EXISTS public.traffic_baseline_pilot_sites (
  site_id  uuid PRIMARY KEY REFERENCES public.sites(id) ON DELETE CASCADE,
  added_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.traffic_baseline_pilot_sites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.traffic_baseline_pilot_sites FROM PUBLIC, anon, authenticated;

-- 3. Daily shape ------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.aggregate_shape_daily (
  site_id                    uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  day                        date NOT NULL,
  stream                     text NOT NULL CHECK (stream IN ('aggregate', 'sessions')),
  segment                    text NOT NULL CHECK (segment IN ('direct', 'referral', 'search', 'campaign', 'email')),
  visits                     integer NOT NULL,
  single_pageview_visits     integer NOT NULL,
  pv2plus_visits             integer NOT NULL,
  -- null = not measured on this stream (tracking_sessions has no entry path), never 0.
  top_entry_share            real,
  entry_paths                integer,
  hour_counts                integer[] NOT NULL CHECK (cardinality(hour_counts) = 24),
  engaged_visits             integer NOT NULL,
  engagement_measured_visits integer NOT NULL,
  engagement_ms              bigint NOT NULL,
  zero_duration_visits       integer NOT NULL,
  device_counts              jsonb NOT NULL DEFAULT '{}',
  computed_at                timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, day, stream, segment)
);
ALTER TABLE public.aggregate_shape_daily ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.aggregate_shape_daily FROM PUBLIC, anon, authenticated;

-- Rolls one UTC day up into aggregate_shape_daily for the pilot sites (or one of them). Upserts, so a re-run
-- replaces the day. aggregate_visitors keeps one row per visitor and day (its latest visit), so the aggregate
-- shape is a sample of the day's visits; observed visits always come from aggregate_sources_daily.
CREATE OR REPLACE FUNCTION public.rollup_shape(p_stream text, p_day date, p_site_id uuid DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_rows integer;
BEGIN
  IF p_stream NOT IN ('aggregate', 'sessions') OR p_day IS NULL THEN RETURN 0; END IF;

  WITH v AS (
    SELECT v.site_id, public.traffic_segment(v.referrer_domain, v.utm_source, v.utm_medium) AS segment,
           v.entry_path, v.visit_pageviews AS pageviews, v.visit_engaged AS engaged,
           v.visit_engagement_ms > 0 AS measured,
           v.last_seen_at = v.visit_started_at AND v.visit_engagement_ms = 0 AS zero,
           v.visit_engagement_ms AS engagement_ms,
           extract(hour FROM v.visit_started_at AT TIME ZONE vs.timezone)::int AS hr,
           coalesce(nullif(v.device, ''), 'unknown') AS device
    FROM public.aggregate_visitors v
    JOIN public.traffic_baseline_pilot_sites p ON p.site_id = v.site_id
    JOIN public.sites vs ON vs.id = v.site_id
    WHERE p_stream = 'aggregate' AND v.day = p_day AND (p_site_id IS NULL OR v.site_id = p_site_id)
    UNION ALL
    SELECT t.site_id,
           public.traffic_segment(
             CASE WHEN public.traffic_referrer_host(t.referrer) IN ('', public.traffic_referrer_host(s.domain)) THEN ''
                  ELSE public.traffic_referrer_host(t.referrer) END,
             t.utm_source, t.utm_medium),
           NULL, coalesce(t.page_views, 1),
           coalesce(t.duration_seconds, 0) >= 10 OR coalesce(t.page_views, 1) >= 2,
           t.duration_seconds IS NOT NULL,
           t.duration_seconds = 0 AND coalesce(t.page_views, 1) <= 1,
           coalesce(t.duration_seconds, 0)::bigint * 1000,
           extract(hour FROM t.started_at AT TIME ZONE s.timezone)::int, coalesce(nullif(t.device_type, ''), 'unknown')
    FROM public.tracking_sessions t
    JOIN public.traffic_baseline_pilot_sites p ON p.site_id = t.site_id
    JOIN public.sites s ON s.id = t.site_id
    WHERE p_stream = 'sessions'
      AND t.started_at >= p_day::timestamp AT TIME ZONE s.timezone
      AND t.started_at < (p_day + 1)::timestamp AT TIME ZONE s.timezone
      AND (p_site_id IS NULL OR t.site_id = p_site_id)
  )
  INSERT INTO public.aggregate_shape_daily AS a (
    site_id, day, stream, segment, visits, single_pageview_visits, pv2plus_visits, top_entry_share, entry_paths,
    hour_counts, engaged_visits, engagement_measured_visits, engagement_ms, zero_duration_visits, device_counts, computed_at)
  SELECT g.site_id, p_day, p_stream, g.segment, g.visits, g.single, g.pv2, e.top_share, e.paths,
         h.hours, g.engaged, g.measured, g.ms, g.zero, d.devices, now()
  FROM (
    SELECT site_id, segment, count(*)::int AS visits,
           count(*) FILTER (WHERE pageviews <= 1)::int AS single,
           count(*) FILTER (WHERE pageviews >= 2)::int AS pv2,
           count(*) FILTER (WHERE engaged)::int AS engaged,
           count(*) FILTER (WHERE measured)::int AS measured,
           coalesce(sum(engagement_ms), 0)::bigint AS ms,
           count(*) FILTER (WHERE zero)::int AS zero
    FROM v GROUP BY site_id, segment
  ) g
  LEFT JOIN (
    SELECT site_id, segment, (max(c)::real / sum(c)::real) AS top_share, count(*)::int AS paths
    FROM (SELECT site_id, segment, entry_path, count(*) AS c FROM v
          WHERE entry_path IS NOT NULL GROUP BY 1, 2, 3) x
    GROUP BY site_id, segment
  ) e USING (site_id, segment)
  JOIN (
    SELECT k.site_id, k.segment, array_agg(k.c ORDER BY k.hr) AS hours
    FROM (SELECT g2.site_id, g2.segment, hr.hr, count(v.hr)::int AS c
          FROM (SELECT DISTINCT site_id, segment FROM v) g2
          CROSS JOIN generate_series(0, 23) AS hr(hr)
          LEFT JOIN v v ON v.site_id = g2.site_id AND v.segment = g2.segment AND v.hr = hr.hr
          GROUP BY 1, 2, 3) k
    GROUP BY k.site_id, k.segment
  ) h USING (site_id, segment)
  JOIN (
    SELECT site_id, segment, jsonb_object_agg(device, c) AS devices
    FROM (SELECT site_id, segment, device, count(*)::int AS c FROM v GROUP BY 1, 2, 3) x
    GROUP BY site_id, segment
  ) d USING (site_id, segment)
  ON CONFLICT (site_id, day, stream, segment) DO UPDATE SET
    visits = EXCLUDED.visits, single_pageview_visits = EXCLUDED.single_pageview_visits,
    pv2plus_visits = EXCLUDED.pv2plus_visits, top_entry_share = EXCLUDED.top_entry_share,
    entry_paths = EXCLUDED.entry_paths, hour_counts = EXCLUDED.hour_counts, engaged_visits = EXCLUDED.engaged_visits,
    engagement_measured_visits = EXCLUDED.engagement_measured_visits, engagement_ms = EXCLUDED.engagement_ms,
    zero_duration_visits = EXCLUDED.zero_duration_visits, device_counts = EXCLUDED.device_counts,
    computed_at = EXCLUDED.computed_at;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END;
$$;
REVOKE ALL ON FUNCTION public.rollup_shape(text, date, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rollup_shape(text, date, uuid) TO service_role;

-- Sessions are kept by retention, so their shape can be filled in for past days. Days that already have rows
-- are skipped except the last two (sessions still closing).
CREATE OR REPLACE FUNCTION public.rollup_sessions_shape_range(p_site_id uuid, p_from date, p_to date)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_day date;
  v_rows integer := 0;
BEGIN
  IF p_site_id IS NULL OR p_from IS NULL OR p_to IS NULL OR p_to - p_from > 400 THEN RETURN 0; END IF;
  FOR v_day IN SELECT generate_series(p_from, p_to, interval '1 day')::date LOOP
    IF v_day >= p_to - 1 OR NOT EXISTS (
      SELECT 1 FROM public.aggregate_shape_daily a
      WHERE a.site_id = p_site_id AND a.stream = 'sessions' AND a.day = v_day) THEN
      v_rows := v_rows + public.rollup_shape('sessions', v_day, p_site_id);
    END IF;
  END LOOP;
  RETURN v_rows;
END;
$$;
REVOKE ALL ON FUNCTION public.rollup_sessions_shape_range(uuid, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rollup_sessions_shape_range(uuid, date, date) TO service_role;

-- The retention job rolls each ended site day up before deleting the visitor map. A failed rollup is logged and
-- never keeps the hashes: deleting them on time matters more than the shape. The deletes are the ones from
-- 20261231200014 (site days, legacy UTC salts) unchanged.
CREATE OR REPLACE FUNCTION public.aggregate_retention(p_now timestamptz DEFAULT now())
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT DISTINCT v.site_id, v.day
      FROM public.aggregate_visitors v
      JOIN public.traffic_baseline_pilot_sites p ON p.site_id = v.site_id
      JOIN public.sites s ON s.id = v.site_id
     WHERE (v.utc_salt AND v.day < (p_now AT TIME ZONE 'UTC')::date)
        OR v.day < (p_now AT TIME ZONE s.timezone)::date
  LOOP
    BEGIN
      PERFORM public.rollup_shape('aggregate', r.day, r.site_id);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'aggregate_retention: shape rollup failed for %: %', r.day, SQLERRM;
    END;
  END LOOP;

  DELETE FROM public.aggregate_salts WHERE day < (p_now AT TIME ZONE 'UTC')::date;
  -- Hashes made with a legacy UTC salt go with that salt, whatever the site's zone.
  DELETE FROM public.aggregate_visitors v WHERE v.utc_salt AND v.day < (p_now AT TIME ZONE 'UTC')::date;

  DELETE FROM public.aggregate_site_salts ss
   WHERE NOT EXISTS (SELECT 1 FROM public.sites s
                      WHERE s.id = ss.site_id AND s.timezone = ss.tz AND ss.day >= (p_now AT TIME ZONE s.timezone)::date);

  DELETE FROM public.aggregate_visitors v
   USING public.sites s
   WHERE s.id = v.site_id AND v.day < (p_now AT TIME ZONE s.timezone)::date;

  DELETE FROM public.aggregate_visitors v
   WHERE NOT EXISTS (SELECT 1 FROM public.aggregate_site_salts ss WHERE ss.site_id = v.site_id AND ss.day = v.day)
     AND NOT EXISTS (SELECT 1 FROM public.aggregate_salts l WHERE l.day = v.day);

  DELETE FROM public.aggregate_shape_daily WHERE day < (p_now AT TIME ZONE 'UTC')::date - 400;
END;
$$;
REVOKE ALL ON FUNCTION public.aggregate_retention(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aggregate_retention(timestamptz) TO service_role;

-- 4. Verified bots per class ------------------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'aggregate_filtered_daily_reason_check') THEN
    ALTER TABLE public.aggregate_filtered_daily ADD CONSTRAINT aggregate_filtered_daily_reason_check
      CHECK (reason = 'burst' OR reason ~ '^bot:[a-z_]{1,40}$');
  END IF;
END $$;

-- Called by aggregate-hit when it skips a verified bot. The class is an ontology class id (classifyAgent()).
CREATE OR REPLACE FUNCTION public.count_aggregate_bot(p_site_id uuid, p_class text, p_now timestamptz DEFAULT now())
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF p_site_id IS NULL OR coalesce(p_class, '') !~ '^[a-z_]{1,40}$' THEN RETURN false; END IF;
  INSERT INTO public.aggregate_filtered_daily AS f (site_id, day, reason, hits)
  VALUES (p_site_id, public.site_day(p_site_id, p_now), 'bot:' || p_class, 1)
  ON CONFLICT (site_id, day, reason) DO UPDATE SET hits = f.hits + 1;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.count_aggregate_bot(uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.count_aggregate_bot(uuid, text, timestamptz) TO service_role;

-- 5. Model output -----------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.traffic_baseline_daily (
  site_id        uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  day            date NOT NULL,
  stream         text NOT NULL CHECK (stream IN ('aggregate', 'sessions')),
  segment        text NOT NULL CHECK (segment IN ('direct', 'referral', 'search', 'campaign', 'email')),
  method_version text NOT NULL,
  observed       integer NOT NULL,
  expected       numeric,
  band_low       numeric,
  band_high      numeric,
  excess_low     numeric,
  excess_high    numeric,
  label          text CHECK (label IN ('normal', 'explained_peak', 'suspected_automated', 'unexplained_anomaly')),
  rules          text[] NOT NULL DEFAULT '{}',
  support        text[] NOT NULL DEFAULT '{}',
  missing        text[] NOT NULL DEFAULT '{}',
  status         text NOT NULL CHECK (status IN ('ok', 'learning')),
  computed_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, day, stream, segment, method_version)
);
ALTER TABLE public.traffic_baseline_daily ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.traffic_baseline_daily FROM PUBLIC, anon, authenticated;

-- Model input for one stream: per day and segment the observed visits, referrer counts (referral, top 20)
-- and the shape row when one exists. Service role only (the traffic-baseline function).
CREATE OR REPLACE FUNCTION public.traffic_baseline_inputs(p_site_id uuid, p_stream text, p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_host text;
  v_out jsonb;
  v_tz text;
BEGIN
  IF p_stream NOT IN ('aggregate', 'sessions') THEN RETURN '[]'::jsonb; END IF;
  -- Site days, like aggregate_sources_daily (20261231200014).
  SELECT public.traffic_referrer_host(domain), coalesce(timezone, 'UTC') INTO v_host, v_tz FROM public.sites WHERE id = p_site_id;

  WITH src AS (
    SELECT s.day, public.traffic_segment(s.referrer_domain, s.utm_source, s.utm_medium) AS segment,
           s.referrer_domain AS ref, s.visits
    FROM public.aggregate_sources_daily s
    WHERE p_stream = 'aggregate' AND s.site_id = p_site_id AND s.day BETWEEN p_from AND p_to
    UNION ALL
    SELECT x.day, public.traffic_segment(x.ref, x.utm_source, x.utm_medium), x.ref, 1
    FROM (SELECT (t.started_at AT TIME ZONE v_tz)::date AS day,
                 CASE WHEN public.traffic_referrer_host(t.referrer) IN ('', v_host) THEN ''
                      ELSE public.traffic_referrer_host(t.referrer) END AS ref,
                 t.utm_source, t.utm_medium
          FROM public.tracking_sessions t
          WHERE p_stream = 'sessions' AND t.site_id = p_site_id
            AND t.started_at >= p_from::timestamp AT TIME ZONE v_tz
            AND t.started_at < (p_to + 1)::timestamp AT TIME ZONE v_tz) x
  ),
  seg AS (SELECT day, segment, sum(visits)::int AS visits FROM src GROUP BY 1, 2),
  refs AS (
    SELECT day, segment, jsonb_object_agg(ref, v) AS referrers
    FROM (SELECT day, segment, ref, sum(visits)::int AS v,
                 row_number() OVER (PARTITION BY day, segment ORDER BY sum(visits) DESC, ref) AS rn
          FROM src WHERE segment = 'referral' GROUP BY 1, 2, 3) r
    WHERE rn <= 20 GROUP BY 1, 2
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'day', seg.day, 'segment', seg.segment, 'visits', seg.visits, 'referrers', refs.referrers,
    'shape', CASE WHEN a.site_id IS NULL THEN NULL ELSE jsonb_build_object(
      'visits', a.visits, 'single', a.single_pageview_visits, 'topEntryShare', a.top_entry_share,
      'hours', to_jsonb(a.hour_counts), 'engaged', a.engaged_visits, 'measured', a.engagement_measured_visits,
      'zero', a.zero_duration_visits, 'devices', a.device_counts) END
  ) ORDER BY seg.day, seg.segment), '[]'::jsonb) INTO v_out
  FROM seg
  LEFT JOIN refs USING (day, segment)
  LEFT JOIN public.aggregate_shape_daily a
    ON a.site_id = p_site_id AND a.stream = p_stream AND a.day = seg.day AND a.segment = seg.segment;
  RETURN v_out;
END;
$$;
REVOKE ALL ON FUNCTION public.traffic_baseline_inputs(uuid, text, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.traffic_baseline_inputs(uuid, text, date, date) TO service_role;

-- Independent support per day (§3.6). gsc_rise: the GSC period covering the day has ≥ 25 % more clicks than the
-- same-length period right before it; null when no such pair covers the day (missing, not "no rise").
-- server_log_hits: server-log bot hits that day; null for every day when the site has never sent server logs.
CREATE OR REPLACE FUNCTION public.traffic_baseline_support(p_site_id uuid, p_from date, p_to date)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_logs boolean;
  v_out jsonb;
  v_tz text;
BEGIN
  SELECT coalesce(timezone, 'UTC') INTO v_tz FROM public.sites WHERE id = p_site_id;
  SELECT EXISTS (SELECT 1 FROM public.ai_bot_traffic WHERE site_id = p_site_id AND source = 'server_log') INTO v_logs;
  WITH per AS (
    SELECT period_start, period_end, sum(clicks)::bigint AS clicks
    FROM public.gsc_data WHERE site_id = p_site_id AND dimension = 'page'
    GROUP BY 1, 2
  ),
  pairs AS (
    SELECT c.period_start, c.period_end, (c.clicks >= 1.25 * pr.clicks AND pr.clicks > 0) AS rise
    FROM per c JOIN per pr
      ON pr.period_end = c.period_start - 1 AND pr.period_end - pr.period_start = c.period_end - c.period_start
  ),
  logs AS (
    SELECT (detected_at AT TIME ZONE v_tz)::date AS day, count(*)::int AS hits
    FROM public.ai_bot_traffic
    WHERE v_logs AND site_id = p_site_id AND source = 'server_log'
      AND detected_at >= (p_from - 28)::timestamp AT TIME ZONE v_tz
      AND detected_at < (p_to + 1)::timestamp AT TIME ZONE v_tz
    GROUP BY 1
  )
  SELECT jsonb_agg(jsonb_build_object(
    'day', d.day,
    'gsc_rise', (SELECT bool_or(p.rise) FROM pairs p WHERE d.day BETWEEN p.period_start AND p.period_end),
    'server_log_hits', CASE WHEN v_logs THEN coalesce(l.hits, 0) END
  ) ORDER BY d.day) INTO v_out
  FROM (SELECT generate_series(p_from - 28, p_to, interval '1 day')::date AS day) d
  LEFT JOIN logs l USING (day);
  RETURN coalesce(v_out, '[]'::jsonb);
END;
$$;
REVOKE ALL ON FUNCTION public.traffic_baseline_support(uuid, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.traffic_baseline_support(uuid, date, date) TO service_role;

-- 6. Nightly run --------------------------------------------------------------------------------------------------
-- 02:30 UTC, after the hourly aggregate_retention has rolled up the ended day. Same cron secret as site-uptime.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net')
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'supabase_vault') THEN
    PERFORM cron.schedule(
      'traffic-baseline',
      '30 2 * * *',
      $job$
      SELECT net.http_post(
        url := 'https://cxmkdtgfocgbfizawlwa.supabase.co/functions/v1/traffic-baseline',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'site_uptime_cron_secret')
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 120000
      );
      $job$
    );
  END IF;
END $$;
