-- supabase/migrations/20261231200014_site_timezone_aggregate.sql
-- Site timezone phase 2 (spec docs/superpowers/specs/2026-12-04-site-timezone-design.md §(c)):
-- consent-free aggregate measurement moves to the site's local day. The day key of every
-- aggregate_*_daily write, the daily salt and the aggregate_visitors rows move TOGETHER, so for
-- every hit: day key = salt day = visitor-hash day = site_day(site, now()).
--
-- * Salt per site and local day: aggregate_site_salts, handed out by aggregate_site_salt(site),
--   which also returns the instant it used. aggregate-hit passes that instant as p_now to
--   ingest_aggregate_hit / ingest_aggregate_country / ingest_aggregate_goal_country, which key the
--   row on site_day(site, p_now): the same day the salt belongs to.
-- * Cut-over: the old aggregate-hit (deployed until the new one replaces it) calls
--   aggregate_daily_salt() (UTC day) and the ingest functions without p_now. p_now now defaults to
--   NULL, and NULL keeps the UTC day, so old calls stay consistent (UTC salt, UTC key) during the
--   deploy window. A UTC site's first site salt copies that day's legacy salt, so its hashes match
--   across the switch and UTC sites behave exactly as before.
-- * aggregate_retention(), every 15 minutes: per-site salts and visitor rows go once the site's local
--   day has ended; legacy UTC salts once the UTC day has ended (as before); a visitor row never
--   outlives every salt of its day, and a row hashed with a legacy UTC salt (utc_salt) goes when
--   the UTC day ends, even on a site west of UTC whose local day is still running. Longest life of a salt or hash: one local day (25 h on a DST
--   day) plus at most ~15 minutes.
-- * A change of sites.timezone deletes the site's salts and visitor rows at once (trigger), and a
--   salt records the zone it was made for, so one made under the old zone never lingers.
-- * Readers that turned a timestamp into a day for comparison with stored aggregate days
--   (pipeline_activity, check_pipeline_freshness, get_aggregate_install_status,
--   get_measurement_health) now use the site's local day. Stored days are never shifted.
-- Re-runnable: migrations from 20261224 are re-applied by the MCP CI stack.

-- 1. Salt per site and local day ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.aggregate_site_salts (
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  day     date NOT NULL,
  tz      text NOT NULL,
  salt    text NOT NULL,
  PRIMARY KEY (site_id, day)
);
COMMENT ON TABLE public.aggregate_site_salts IS
  'Daily salt for the aggregate visitor hash, per site and local day (tz = the zone it was made for). Deleted by aggregate_retention() once the day has ended. Service role only.';
ALTER TABLE public.aggregate_site_salts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.aggregate_site_salts FROM PUBLIC, anon, authenticated;

-- Returns {salt, day, at}: aggregate-hit hashes with salt and passes at as p_now to the ingest calls.
-- A salt made for another zone (a timezone change racing a hit) is replaced, never reused.
CREATE OR REPLACE FUNCTION public.aggregate_site_salt(p_site_id uuid, p_now timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_tz   text;
  v_day  date;
  v_salt text;
BEGIN
  SELECT s.timezone INTO v_tz FROM public.sites s WHERE s.id = p_site_id;
  IF NOT FOUND OR p_now IS NULL THEN RETURN NULL; END IF;
  v_day := (p_now AT TIME ZONE v_tz)::date;
  INSERT INTO public.aggregate_site_salts AS ss (site_id, day, tz, salt)
  VALUES (p_site_id, v_day, v_tz, coalesce(
    -- UTC site: reuse the legacy salt of the same day, so hashes match across the cut-over.
    CASE WHEN v_tz = 'UTC' THEN (SELECT l.salt FROM public.aggregate_salts l WHERE l.day = v_day) END,
    encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || clock_timestamp()::text, 'UTF8')), 'hex')))
  ON CONFLICT (site_id, day) DO UPDATE SET tz = EXCLUDED.tz, salt = EXCLUDED.salt
    WHERE ss.tz IS DISTINCT FROM EXCLUDED.tz;
  SELECT ss.salt INTO v_salt FROM public.aggregate_site_salts ss WHERE ss.site_id = p_site_id AND ss.day = v_day;
  RETURN jsonb_build_object('salt', v_salt, 'day', v_day, 'at', p_now);
END;
$$;
REVOKE ALL ON FUNCTION public.aggregate_site_salt(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aggregate_site_salt(uuid, timestamptz) TO service_role;

COMMENT ON FUNCTION public.aggregate_daily_salt(timestamptz) IS
  'Legacy (UTC day, all sites). Only the aggregate-hit deployed before 20261231200014 calls it; drop in a follow-up.';

-- Visitor rows hashed with the legacy UTC-day salt (rows from before this migration and rows the old
-- aggregate-hit writes during the deploy window) must go when that salt goes: the UTC day end, not
-- the site's local day end. Existing rows get true; new rows say which salt they were made with.
ALTER TABLE public.aggregate_visitors ADD COLUMN IF NOT EXISTS utc_salt boolean NOT NULL DEFAULT true;
ALTER TABLE public.aggregate_visitors ALTER COLUMN utc_salt SET DEFAULT false;
COMMENT ON COLUMN public.aggregate_visitors.utc_salt IS
  'true = hashed with the legacy UTC-day salt (aggregate_daily_salt): deleted when the UTC day ends. false = site salt of the local day.';

-- 2. Ingest: day key = site_day(site, p_now); p_now NULL = legacy caller, UTC day -----------------
-- Latest body from 20261107000001; only v_day and the p_now default changed.
CREATE OR REPLACE FUNCTION public.ingest_aggregate_hit(
  p_site_id uuid, p_hash text, p_kind text, p_path text,
  p_referrer_domain text, p_utm_source text, p_utm_medium text, p_utm_campaign text, p_device text,
  p_goal_id text, p_goal_name text, p_value numeric, p_now timestamptz DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  burst_max    constant int := 3;
  burst_window constant interval := interval '10 seconds';
  engaged_ms   constant bigint := 10000;
  max_ping_ms  constant bigint := 1800000;
  -- Same day as the salt: aggregate_site_salt(site) returned p_now with it. NULL = a caller from
  -- before 20261231200014, which hashed with the UTC-day salt (aggregate_daily_salt).
  v_utc_salt boolean := p_now IS NULL;
  v_day  date := CASE WHEN p_now IS NULL THEN (now() AT TIME ZONE 'UTC')::date ELSE public.site_day(p_site_id, p_now) END;
  v_path text := left(coalesce(nullif(p_path, ''), '/'), 512);
  v_ref  text := left(coalesce(p_referrer_domain, ''), 253);
  v_src  text := left(coalesce(p_utm_source, ''), 100);
  v_med  text := left(coalesce(p_utm_medium, ''), 100);
  v_cmp  text := left(coalesce(p_utm_campaign, ''), 100);
  v_dev  text := left(coalesce(p_device, ''), 20);
  v_goal text := left(nullif(p_goal_id, ''), 200);
  v_row  public.aggregate_visitors%ROWTYPE;
  v_found boolean;
  v_new_visitor boolean := false;
  v_new_visit boolean := false;
  v_engage boolean := false;
  v_ms bigint;
BEGIN
  p_now := coalesce(p_now, now());
  IF p_site_id IS NULL OR coalesce(p_hash, '') = '' OR p_kind IS NULL OR p_kind NOT IN ('pageview', 'goal', 'engagement') THEN
    RETURN false;
  END IF;
  IF p_kind = 'goal' AND (v_goal IS NULL OR coalesce(p_goal_name, '') = '') THEN RETURN false; END IF;
  -- Goal and engagement hits never change the visit's source.
  IF p_kind <> 'pageview' THEN v_ref := ''; v_src := ''; v_med := ''; v_cmp := ''; END IF;

  -- Burst filter for direct first hits. The advisory lock serializes candidates for the same
  -- site and page so concurrent requests of one burst cannot all see an empty window.
  IF p_kind = 'pageview' AND v_ref = '' AND v_src = '' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(p_site_id::text || '|' || v_path, 0));
    IF NOT EXISTS (SELECT 1 FROM public.aggregate_visitors v
                   WHERE v.site_id = p_site_id AND v.day = v_day AND v.visitor_hash = p_hash)
       AND (SELECT count(*) FROM public.aggregate_visitors v
            WHERE v.site_id = p_site_id AND v.entry_path = v_path
              AND v.visit_started_at > p_now - burst_window AND v.visit_started_at <= p_now
              AND v.referrer_domain = '' AND v.utm_source = '') >= burst_max THEN
      INSERT INTO public.aggregate_filtered_daily AS f (site_id, day, reason, hits)
      VALUES (p_site_id, v_day, 'burst', 1)
      ON CONFLICT (site_id, day, reason) DO UPDATE SET hits = f.hits + 1;
      RETURN false;
    END IF;
  END IF;

  -- Engagement only adds foreground time to an existing visit; it never creates a visitor or a
  -- visit (an unknown hash means the page view was not counted, e.g. dropped as a burst).
  IF p_kind = 'engagement' THEN
    IF p_value IS NULL OR p_value < 1 THEN RETURN false; END IF;
    v_ms := round(least(p_value, max_ping_ms));
    UPDATE public.aggregate_visitors v SET
      visit_engagement_ms = v.visit_engagement_ms + v_ms, last_seen_at = greatest(v.last_seen_at, p_now)
      WHERE v.site_id = p_site_id AND v.day = v_day AND v.visitor_hash = p_hash
    RETURNING * INTO v_row;
    IF NOT FOUND THEN RETURN false; END IF;
    UPDATE public.aggregate_sources_daily s SET engagement_ms = s.engagement_ms + v_ms
      WHERE s.site_id = p_site_id AND s.day = v_day AND s.referrer_domain = v_row.referrer_domain
        AND s.utm_source = v_row.utm_source AND s.utm_medium = v_row.utm_medium
        AND s.utm_campaign = v_row.utm_campaign AND s.device = v_row.device;
    v_engage := v_row.visit_engagement_ms >= engaged_ms;
  ELSE

  -- Decide "new visitor" at the serialization point: attempt to create the row first. If this
  -- call wins the insert, it is unambiguously the first hit for this hash today. If it loses
  -- (ON CONFLICT DO NOTHING, no row returned), the row already exists — SELECT ... FOR UPDATE
  -- then either waits for a concurrent creator's insert to commit, or reads the existing row,
  -- so two concurrent first hits for the same hash can never both see "new visitor".
  INSERT INTO public.aggregate_visitors AS v
    (site_id, day, visitor_hash, visit_started_at, last_seen_at, referrer_domain, utm_source, utm_medium, utm_campaign, device, goals_hit, entry_path, visit_pageviews, utc_salt)
  VALUES (p_site_id, v_day, p_hash, p_now, p_now, v_ref, v_src, v_med, v_cmp, v_dev, '{}', v_path, CASE WHEN p_kind = 'pageview' THEN 1 ELSE 0 END, v_utc_salt)
  ON CONFLICT (site_id, day, visitor_hash) DO NOTHING
  RETURNING * INTO v_row;
  v_found := FOUND;

  IF v_found THEN
    v_new_visitor := true; v_new_visit := true;
  ELSE
    SELECT * INTO v_row FROM public.aggregate_visitors v
      WHERE v.site_id = p_site_id AND v.day = v_day AND v.visitor_hash = p_hash
      FOR UPDATE;

    -- A goal hit on an existing row never starts a visit: it stays with the row's current source
    -- (otherwise a late conversion would be credited to Direct and add a visit without a page view).
    IF p_kind = 'goal' THEN
      v_new_visit := false;
    ELSIF v_row.last_seen_at < p_now - interval '30 minutes' THEN
      v_new_visit := true;
    ELSIF (v_ref <> '' OR v_src <> '')
      AND (v_ref, v_src, v_med, v_cmp) IS DISTINCT FROM (v_row.referrer_domain, v_row.utm_source, v_row.utm_medium, v_row.utm_campaign) THEN
      v_new_visit := true;
    END IF;

    IF v_new_visit THEN
      UPDATE public.aggregate_visitors v SET
        visit_started_at = p_now, last_seen_at = p_now, referrer_domain = v_ref, utm_source = v_src,
        utm_medium = v_med, utm_campaign = v_cmp, device = v_dev, goals_hit = '{}', entry_path = v_path,
        visit_pageviews = 1, visit_engaged = false, visit_engagement_ms = 0
        WHERE v.site_id = p_site_id AND v.day = v_day AND v.visitor_hash = p_hash
      RETURNING * INTO v_row;
    ELSE
      UPDATE public.aggregate_visitors v SET last_seen_at = p_now,
        visit_pageviews = v.visit_pageviews + CASE WHEN p_kind = 'pageview' THEN 1 ELSE 0 END
        WHERE v.site_id = p_site_id AND v.day = v_day AND v.visitor_hash = p_hash
      RETURNING * INTO v_row;
    END IF;
  END IF;

  IF v_new_visit THEN
    INSERT INTO public.aggregate_sources_daily AS s
      (site_id, day, referrer_domain, utm_source, utm_medium, utm_campaign, device, visits, visitors)
    VALUES (p_site_id, v_day, v_ref, v_src, v_med, v_cmp, v_dev, 1, CASE WHEN v_new_visitor THEN 1 ELSE 0 END)
    ON CONFLICT (site_id, day, referrer_domain, utm_source, utm_medium, utm_campaign, device) DO UPDATE SET
      visits = s.visits + 1, visitors = s.visitors + EXCLUDED.visitors;
  END IF;

  IF p_kind = 'pageview' THEN
    INSERT INTO public.aggregate_pages_daily AS pg (site_id, day, path, pageviews, entries)
    VALUES (p_site_id, v_day, v_path, 1, CASE WHEN v_new_visit THEN 1 ELSE 0 END)
    ON CONFLICT (site_id, day, path) DO UPDATE SET
      pageviews = pg.pageviews + 1, entries = pg.entries + EXCLUDED.entries;
    v_engage := v_row.visit_pageviews >= 2;
  ELSE

  IF v_goal = ANY (v_row.goals_hit) THEN RETURN false; END IF;
  UPDATE public.aggregate_visitors v SET goals_hit = array_append(v.goals_hit, v_goal)
    WHERE v.site_id = p_site_id AND v.day = v_day AND v.visitor_hash = p_hash;

  INSERT INTO public.aggregate_conversions_daily AS c
    (site_id, day, goal_id, goal_name, referrer_domain, utm_source, utm_medium, utm_campaign, conversions, value)
  VALUES (p_site_id, v_day, v_goal, left(p_goal_name, 200), v_row.referrer_domain, v_row.utm_source,
          v_row.utm_medium, v_row.utm_campaign, 1,
          CASE WHEN p_value IS NOT NULL AND p_value >= 0 AND p_value < 1e9 THEN p_value ELSE 0 END)
  ON CONFLICT (site_id, day, goal_id, referrer_domain, utm_source, utm_medium, utm_campaign) DO UPDATE SET
    goal_name = EXCLUDED.goal_name, conversions = c.conversions + 1, value = c.value + EXCLUDED.value;
  v_engage := true;
  END IF;
  END IF;

  -- Count the visit as engaged once. The row lock taken above serializes concurrent hits, and
  -- the NOT visit_engaged guard makes the increment happen exactly once per visit.
  IF v_engage AND NOT v_row.visit_engaged THEN
    UPDATE public.aggregate_visitors v SET visit_engaged = true
      WHERE v.site_id = p_site_id AND v.day = v_day AND v.visitor_hash = p_hash AND NOT v.visit_engaged;
    IF FOUND THEN
      UPDATE public.aggregate_sources_daily s SET engaged_visits = s.engaged_visits + 1
        WHERE s.site_id = p_site_id AND s.day = v_day AND s.referrer_domain = v_row.referrer_domain
          AND s.utm_source = v_row.utm_source AND s.utm_medium = v_row.utm_medium
          AND s.utm_campaign = v_row.utm_campaign AND s.device = v_row.device;
    END IF;
  END IF;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.ingest_aggregate_hit(uuid, text, text, text, text, text, text, text, text, text, text, numeric, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ingest_aggregate_hit(uuid, text, text, text, text, text, text, text, text, text, text, numeric, timestamptz)
  TO service_role;

-- Latest bodies from 20261203000002 / 20261207000004; only the day and the p_now default changed.
CREATE OR REPLACE FUNCTION public.ingest_aggregate_country(p_site_id uuid, p_country text, p_now timestamptz DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_c text := upper(coalesce(trim(p_country), ''));
BEGIN
  IF v_c !~ '^[A-Z]{2}$' OR v_c IN ('XX', 'T1') THEN v_c := ''; END IF;
  INSERT INTO public.aggregate_countries_daily (site_id, day, country, pageviews)
  VALUES (p_site_id, CASE WHEN p_now IS NULL THEN (now() AT TIME ZONE 'UTC')::date ELSE public.site_day(p_site_id, p_now) END, v_c, 1)
  ON CONFLICT (site_id, day, country) DO UPDATE SET pageviews = public.aggregate_countries_daily.pageviews + 1;
END;
$$;
REVOKE ALL ON FUNCTION public.ingest_aggregate_country(uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ingest_aggregate_country(uuid, text, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.ingest_aggregate_goal_country(p_site_id uuid, p_country text, p_goal_id text, p_now timestamptz DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_c text := upper(coalesce(trim(p_country), ''));
BEGIN
  IF v_c !~ '^[A-Z]{2}$' OR v_c IN ('XX', 'T1') THEN v_c := ''; END IF;
  INSERT INTO public.aggregate_goal_countries_daily (site_id, day, country, goal_id, conversions)
  VALUES (p_site_id, CASE WHEN p_now IS NULL THEN (now() AT TIME ZONE 'UTC')::date ELSE public.site_day(p_site_id, p_now) END, v_c, p_goal_id, 1)
  ON CONFLICT (site_id, day, country, goal_id) DO UPDATE SET conversions = public.aggregate_goal_countries_daily.conversions + 1;
END $$;
REVOKE ALL ON FUNCTION public.ingest_aggregate_goal_country(uuid, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ingest_aggregate_goal_country(uuid, text, text, timestamptz) TO service_role;

-- link-click-counter now passes the site's local day as p_day (dayInZone + siteTimeZone). Rows
-- written before this change keep their UTC day; they are never rewritten.
COMMENT ON COLUMN public.link_click_counts.day IS
  'The site''s local day (sites.timezone) of the clicks, set by link-click-counter. Rows from before 20261231200014 are UTC days. The column default (UTC day) is not used by the writer.';

-- 3. Retention -----------------------------------------------------------------------------------
-- Every 15 minutes. Per-site salts and visitor rows: kept only for the site's current local day (and
-- a salt only for the zone it was made for). Legacy UTC salts: until the UTC day ends, as before.
-- A visitor row whose day has no salt left (site or legacy) goes too, so a hash never outlives its
-- salt. For a UTC site this is the rule from 20261030000001.
CREATE OR REPLACE FUNCTION public.aggregate_retention(p_now timestamptz DEFAULT now())
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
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
END;
$$;
REVOKE ALL ON FUNCTION public.aggregate_retention(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aggregate_retention(timestamptz) TO service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    -- Same job name: pg_cron replaces the hourly '23 * * * *' schedule.
    PERFORM cron.schedule('aggregate-retention', '8,23,38,53 * * * *', 'select public.aggregate_retention()');
  END IF;
END $$;

-- A new zone makes the site's current salt and visitor rows belong to a day that is not the new
-- local day: delete them at once. Counting restarts in the new zone (that day may count a returning
-- visitor twice; the setting's text says so).
CREATE OR REPLACE FUNCTION public.sites_timezone_reset_aggregate()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  DELETE FROM public.aggregate_site_salts WHERE site_id = NEW.id;
  DELETE FROM public.aggregate_visitors WHERE site_id = NEW.id;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.sites_timezone_reset_aggregate() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS sites_timezone_reset_aggregate ON public.sites;
CREATE TRIGGER sites_timezone_reset_aggregate
  AFTER UPDATE OF timezone ON public.sites
  FOR EACH ROW WHEN (OLD.timezone IS DISTINCT FROM NEW.timezone)
  EXECUTE FUNCTION public.sites_timezone_reset_aggregate();

-- 4. Readers: compare stored (local) days with the site's local day --------------------------------
-- Latest body from 20261115000001. The aggregate row's instant is the end of its local day, and its
-- day counts as itself (not the UTC date of that instant).
CREATE OR REPLACE FUNCTION public.pipeline_activity(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (site_id uuid, pipeline text, first_at timestamptz, last_at timestamptz, n bigint, days bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH rows AS (
    SELECT pv.site_id, 'page_views'::text AS pipeline, pv.viewed_at AS t, (pv.viewed_at AT TIME ZONE 'UTC')::date AS d
      FROM public.page_views pv WHERE pv.viewed_at >= p_from AND pv.viewed_at < p_to
    UNION ALL
    SELECT cc.site_id, 'consents', cc.created_at, (cc.created_at AT TIME ZONE 'UTC')::date
      FROM public.cookie_consents cc WHERE cc.created_at >= p_from AND cc.created_at < p_to
    UNION ALL
    SELECT ab.site_id, 'ai_bots_server', ab.detected_at, (ab.detected_at AT TIME ZONE 'UTC')::date
      FROM public.ai_bot_traffic ab WHERE ab.source <> 'js_tag' AND ab.detected_at >= p_from AND ab.detected_at < p_to
    UNION ALL
    SELECT lc.site_id, 'link_clicks', lc.updated_at, (lc.updated_at AT TIME ZONE 'UTC')::date
      FROM public.link_click_counts lc WHERE lc.updated_at >= p_from AND lc.updated_at < p_to
    UNION ALL
    SELECT ap.site_id, 'aggregate', least((ap.day + 1)::timestamp AT TIME ZONE s.timezone, p_to), ap.day
      FROM public.aggregate_pages_daily ap JOIN public.sites s ON s.id = ap.site_id
     WHERE ap.day >= (p_from AT TIME ZONE s.timezone)::date AND ap.day <= (p_to AT TIME ZONE s.timezone)::date
  )
  SELECT r.site_id, r.pipeline, min(r.t), max(r.t), count(*), count(DISTINCT r.d) FROM rows r WHERE r.site_id IS NOT NULL GROUP BY 1, 2
$$;
REVOKE ALL ON FUNCTION public.pipeline_activity(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;

-- Latest body from 20261202000002; the two enable-day comparisons use the site's local day.
CREATE OR REPLACE FUNCTION public.check_pipeline_freshness(p_now timestamptz DEFAULT now())
RETURNS SETOF public.pipeline_alerts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.pipeline_alerts a SET resolved_at = p_now
    FROM public.pipeline_activity(p_now - interval '28 days', p_now) s
   WHERE a.resolved_at IS NULL AND s.site_id = a.site_id AND s.pipeline = a.pipeline AND s.last_at > a.last_seen_at;

  -- aggregate_never: resolved by any hit on/after the enable day, or by the flag going off.
  UPDATE public.pipeline_alerts a SET resolved_at = p_now
   WHERE a.resolved_at IS NULL AND a.pipeline = 'aggregate_never'
     AND (NOT EXISTS (SELECT 1 FROM public.sites st WHERE st.id = a.site_id AND st.aggregate_measurement)
          OR EXISTS (SELECT 1 FROM public.aggregate_pages_daily ap
                      WHERE ap.site_id = a.site_id AND ap.day >= public.site_day(a.site_id, a.last_seen_at)));

  INSERT INTO public.pipeline_alerts (site_id, pipeline, last_seen_at, expected, opened_at)
  SELECT s.site_id, s.pipeline, s.last_at, floor(s.expected)::integer, p_now
    FROM (
      SELECT a.*, h.history_days,
             a.n / (h.history_days * 24) * extract(epoch FROM p_now - a.last_at) / 3600 AS expected,
             floor(extract(epoch FROM p_now - a.last_at) / 86400) AS silent_days
        FROM public.pipeline_activity(p_now - interval '28 days', p_now) a
        CROSS JOIN LATERAL (SELECT ceil(extract(epoch FROM p_now - a.first_at) / 86400) AS history_days) h
    ) s
    JOIN public.sites st ON st.id = s.site_id AND coalesce(st.is_active, true)
   WHERE p_now - s.last_at >= interval '36 hours'
     AND s.history_days >= 7
     AND s.expected >= 12
     AND power(greatest(0, 1 - s.days / s.history_days), s.silent_days) <= 0.01
  ON CONFLICT (site_id, pipeline) WHERE resolved_at IS NULL DO NOTHING;

  INSERT INTO public.pipeline_alerts (site_id, pipeline, last_seen_at, expected, opened_at)
  SELECT st.id, 'aggregate_never', st.aggregate_enabled_at, 0, p_now
    FROM public.sites st
   WHERE coalesce(st.is_active, true) AND st.aggregate_measurement
     AND st.aggregate_enabled_at IS NOT NULL AND st.aggregate_enabled_at <= p_now - interval '24 hours'
     AND NOT EXISTS (SELECT 1 FROM public.aggregate_pages_daily ap
                      WHERE ap.site_id = st.id AND ap.day >= (st.aggregate_enabled_at AT TIME ZONE st.timezone)::date)
  ON CONFLICT (site_id, pipeline) WHERE resolved_at IS NULL DO NOTHING;

  RETURN QUERY
    SELECT * FROM public.pipeline_alerts a
     WHERE (a.resolved_at IS NULL AND a.opened_notified_at IS NULL)
        OR (a.resolved_at IS NOT NULL AND a.opened_notified_at IS NOT NULL AND a.resolved_notified_at IS NULL)
     ORDER BY a.site_id, a.opened_at;
END;
$$;
REVOKE ALL ON FUNCTION public.check_pipeline_freshness(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_pipeline_freshness(timestamptz) TO service_role;

-- Latest body from 20261202000002; the enable day is the site's local day.
CREATE OR REPLACE FUNCTION public.get_aggregate_install_status(p_site_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_on   boolean;
  v_at   timestamptz;
  v_tz   text;
  v_last date;
BEGIN
  SELECT s.aggregate_measurement, s.aggregate_enabled_at, s.timezone INTO v_on, v_at, v_tz
    FROM public.sites s WHERE s.id = p_site_id AND s.user_id = auth.uid();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  SELECT max(ap.day) INTO v_last FROM public.aggregate_pages_daily ap WHERE ap.site_id = p_site_id;
  RETURN jsonb_build_object(
    'enabled', v_on, 'enabled_at', v_at, 'last_hit_day', v_last,
    'missing', coalesce(v_on AND v_at <= now() - interval '24 hours'
                        AND (v_last IS NULL OR v_last < (v_at AT TIME ZONE v_tz)::date), false));
END;
$$;
REVOKE ALL ON FUNCTION public.get_aggregate_install_status(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_aggregate_install_status(uuid) TO authenticated;

-- Latest body from 20261206000003. The aggregate and link-click signals read local days: the window
-- edges are the site's local days of p_now - 7/28 days and p_now, and last_seen is the start of the
-- last counted local day.
CREATE OR REPLACE FUNCTION public.get_measurement_health(p_site_id uuid, p_now timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  c_goal_fire_rate      CONSTANT numeric := 0.30;  -- same as useConversionGoalHealth
  c_consent_drop_pp     CONSTANT numeric := 15;
  c_consent_min_choices CONSTANT integer := 30;
  v_site_tz text := public.site_tz(p_site_id);
  v_7d  timestamptz := p_now - interval '7 days';
  v_28d timestamptz := p_now - interval '28 days';
  v_30d timestamptz := p_now - interval '30 days';
  v_35d timestamptz := p_now - interval '35 days';
  v_day_7d  date := ((p_now - interval '7 days') AT TIME ZONE v_site_tz)::date;
  v_day_28d date := ((p_now - interval '28 days') AT TIME ZONE v_site_tz)::date;
  v_today   date := (p_now AT TIME ZONE v_site_tz)::date;
  v_goals jsonb;
  v_checks jsonb := '[]'::jsonb;
  v_tmp jsonb;
  v_checked_at timestamptz;
  v_version text;
  v_seen timestamptz;
  v_sessions bigint;
  v_primary bigint;
  v_cr bigint; v_cr_yes bigint; v_cp bigint; v_cp_yes bigint;
  v_rate_r numeric; v_rate_p numeric;
  v_signals jsonb;
BEGIN
  SELECT CASE WHEN jsonb_typeof(s.conversion_goals) = 'array' THEN s.conversion_goals ELSE '[]'::jsonb END
    INTO v_goals FROM public.sites s WHERE s.id = p_site_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;

  -- uptime
  SELECT u.checked_at, u.snippet_version, u.snippet_seen_at INTO v_checked_at, v_version, v_seen
    FROM public.site_uptime u WHERE u.site_id = p_site_id;
  SELECT coalesce(jsonb_agg(jsonb_build_object('kind', a.kind, 'detail', a.detail, 'opened_at', a.opened_at) ORDER BY a.opened_at), '[]'::jsonb)
    INTO v_tmp FROM public.uptime_alerts a WHERE a.site_id = p_site_id AND a.resolved_at IS NULL;
  v_checks := v_checks || jsonb_build_object('key', 'uptime', 'status',
      CASE WHEN v_tmp @> '[{"kind":"down"}]' THEN 'broken'
           WHEN v_tmp @> '[{"kind":"snippet_missing"}]' THEN 'warning'
           WHEN v_checked_at IS NULL THEN 'unknown' ELSE 'ok' END,
      'evidence', jsonb_build_object('open', v_tmp, 'checked_at', v_checked_at, 'snippet_version', v_version, 'snippet_seen_at', v_seen));

  -- pipelines
  SELECT coalesce(jsonb_agg(jsonb_build_object('pipeline', a.pipeline, 'last_seen_at', a.last_seen_at, 'opened_at', a.opened_at) ORDER BY a.opened_at), '[]'::jsonb)
    INTO v_tmp FROM public.pipeline_alerts a WHERE a.site_id = p_site_id AND a.resolved_at IS NULL;
  v_checks := v_checks || jsonb_build_object('key', 'pipelines',
      'status', CASE WHEN jsonb_array_length(v_tmp) > 0 THEN 'warning' ELSE 'ok' END,
      'evidence', jsonb_build_object('open', v_tmp));

  -- goals_configured
  v_checks := v_checks || jsonb_build_object('key', 'goals_configured',
      'status', CASE WHEN jsonb_array_length(v_goals) = 0 THEN 'warning' ELSE 'ok' END,
      'evidence', jsonb_build_object('goals', jsonb_array_length(v_goals)));

  -- goal_health. Matching = matchesGoal (src/lib/goalMatching.ts) and conversion_alert_stats().
  SELECT count(*) INTO v_sessions FROM public.tracking_sessions t
   WHERE t.site_id = p_site_id AND t.started_at >= v_30d AND t.started_at < p_now;
  SELECT count(*) INTO v_primary FROM jsonb_array_elements(v_goals) g WHERE g->'is_primary' = 'true'::jsonb;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.goal_id, 'name', x.goal_name, 'hits_30d', x.hits, 'issue',
           CASE WHEN x.hits = 0 THEN 'silent'
                WHEN v_sessions > 0 AND x.hits::numeric / v_sessions > c_goal_fire_rate THEN 'fires_too_often' END)
           ORDER BY x.ord), '[]'::jsonb)
    INTO v_tmp
    FROM (SELECT g.ord, g.value->>'id' AS goal_id, g.value->>'name' AS goal_name,
                 (SELECT count(*) FROM public.conversion_events e
                   WHERE e.site_id = p_site_id AND e.created_at >= v_30d AND e.created_at < p_now
                     AND (e.event_name = g.value->>'name'
                          OR (nullif(btrim(split_part(coalesce(g.value->>'selector', ''), ',', 1)), '') IS NOT NULL
                              AND strpos(coalesce(e.element_selector, ''), btrim(split_part(g.value->>'selector', ',', 1))) > 0))) AS hits
            FROM jsonb_array_elements(v_goals) WITH ORDINALITY AS g(value, ord)) x;
  v_checks := v_checks || jsonb_build_object('key', 'goal_health',
      'status', CASE WHEN jsonb_array_length(v_goals) = 0 THEN 'unknown'
                     WHEN v_primary > 1 OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_tmp) e WHERE e->>'issue' IS NOT NULL) THEN 'warning'
                     ELSE 'ok' END,
      'evidence', jsonb_build_object('sessions_30d', v_sessions, 'primary_goals', v_primary, 'goals', v_tmp));

  -- consent_rate: analytics acceptance, last 7 d vs the 28 d before.
  SELECT count(*) FILTER (WHERE c.created_at >= v_7d),
         count(*) FILTER (WHERE c.created_at >= v_7d AND c.consent_types->>'analytics' = 'true'),
         count(*) FILTER (WHERE c.created_at < v_7d),
         count(*) FILTER (WHERE c.created_at < v_7d AND c.consent_types->>'analytics' = 'true')
    INTO v_cr, v_cr_yes, v_cp, v_cp_yes
    FROM public.cookie_consents c
   WHERE c.site_id = p_site_id AND c.created_at >= v_35d AND c.created_at < p_now;
  v_rate_r := CASE WHEN v_cr > 0 THEN round(100.0 * v_cr_yes / v_cr, 1) END;
  v_rate_p := CASE WHEN v_cp > 0 THEN round(100.0 * v_cp_yes / v_cp, 1) END;
  v_checks := v_checks || jsonb_build_object('key', 'consent_rate',
      'status', CASE WHEN v_cr < c_consent_min_choices OR v_cp < c_consent_min_choices THEN 'unknown'
                     WHEN v_rate_p - v_rate_r >= c_consent_drop_pp THEN 'warning' ELSE 'ok' END,
      'evidence', jsonb_build_object('choices_7d', v_cr, 'choices_prior_28d', v_cp, 'rate_7d', v_rate_r, 'rate_prior_28d', v_rate_p));

  -- conversions
  SELECT coalesce(jsonb_agg(jsonb_build_object('kind', a.kind, 'subject', a.subject, 'detail', a.detail, 'opened_at', a.opened_at) ORDER BY a.opened_at), '[]'::jsonb)
    INTO v_tmp FROM public.conversion_alerts a WHERE a.site_id = p_site_id AND a.resolved_at IS NULL;
  v_checks := v_checks || jsonb_build_object('key', 'conversions',
      'status', CASE WHEN jsonb_array_length(v_tmp) > 0 THEN 'warning' ELSE 'ok' END,
      'evidence', jsonb_build_object('open', v_tmp));

  -- signals: every count bounded to 28 days on its time column (local days for the daily tables).
  SELECT jsonb_agg(x.j ORDER BY x.ord) INTO v_signals FROM (
    SELECT 1 AS ord, jsonb_build_object('signal', 'page_views', 'count_7d', count(*) FILTER (WHERE pv.viewed_at >= v_7d),
             'count_28d', count(*), 'last_seen', max(pv.viewed_at)) AS j
      FROM public.page_views pv WHERE pv.site_id = p_site_id AND pv.viewed_at >= v_28d AND pv.viewed_at < p_now
    UNION ALL
    SELECT 1 + k.n, jsonb_build_object('signal', k.signal,
             'count_7d', count(ui.created_at) FILTER (WHERE ui.created_at >= v_7d),
             'count_28d', count(ui.created_at), 'last_seen', max(ui.created_at))
      FROM (VALUES (1, 'clicks_button', 'button_click'), (2, 'clicks_link', 'link_click'), (3, 'clicks_nav', 'nav_navigation')) AS k(n, signal, itype)
      LEFT JOIN (public.user_interactions ui JOIN public.tracking_sessions t ON t.id = ui.session_id AND t.site_id = p_site_id)
        ON ui.interaction_type = k.itype AND ui.created_at >= v_28d AND ui.created_at < p_now
     GROUP BY k.n, k.signal
    UNION ALL
    SELECT 5, jsonb_build_object('signal', 'form_sessions', 'count_7d', count(*) FILTER (WHERE f.started_at >= v_7d),
             'count_28d', count(*), 'last_seen', max(f.started_at))
      FROM public.form_sessions f WHERE f.site_id = p_site_id AND f.started_at >= v_28d AND f.started_at < p_now
    UNION ALL
    SELECT 6, jsonb_build_object('signal', 'consent_choices', 'count_7d', count(*) FILTER (WHERE c.created_at >= v_7d),
             'count_28d', count(*), 'last_seen', max(c.created_at))
      FROM public.cookie_consents c WHERE c.site_id = p_site_id AND c.created_at >= v_28d AND c.created_at < p_now
    UNION ALL
    SELECT 7, jsonb_build_object('signal', 'aggregate_hits',
             'count_7d', coalesce(sum(ap.pageviews) FILTER (WHERE ap.day >= v_day_7d), 0),
             'count_28d', coalesce(sum(ap.pageviews), 0), 'last_seen', max(ap.day)::timestamp AT TIME ZONE v_site_tz)
      FROM public.aggregate_pages_daily ap WHERE ap.site_id = p_site_id AND ap.day >= v_day_28d AND ap.day <= v_today
    UNION ALL
    SELECT 8, jsonb_build_object('signal', 'server_hits', 'count_7d', count(*) FILTER (WHERE b.detected_at >= v_7d),
             'count_28d', count(*), 'last_seen', max(b.detected_at))
      FROM public.ai_bot_traffic b WHERE b.site_id = p_site_id AND b.source <> 'js_tag' AND b.detected_at >= v_28d AND b.detected_at < p_now
    UNION ALL
    SELECT 9, jsonb_build_object('signal', 'link_clicks',
             'count_7d', coalesce(sum(l.click_count) FILTER (WHERE l.day >= v_day_7d), 0),
             'count_28d', coalesce(sum(l.click_count), 0), 'last_seen', max(l.updated_at))
      FROM public.link_click_counts l WHERE l.site_id = p_site_id AND l.day >= v_day_28d AND l.day <= v_today
    UNION ALL
    SELECT 10, jsonb_build_object('signal', 'conversions', 'count_7d', count(*) FILTER (WHERE e.created_at >= v_7d),
             'count_28d', count(*), 'last_seen', max(e.created_at))
      FROM public.conversion_events e WHERE e.site_id = p_site_id AND e.created_at >= v_28d AND e.created_at < p_now
  ) x;

  RETURN jsonb_build_object(
    'status', CASE WHEN v_checks @> '[{"status":"broken"}]' THEN 'broken'
                   WHEN v_checks @> '[{"status":"warning"}]' THEN 'warning' ELSE 'ok' END,
    'checked_at', p_now,
    'checks', v_checks,
    'signals', v_signals);
END;
$$;
REVOKE ALL ON FUNCTION public.get_measurement_health(uuid, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_measurement_health(uuid, timestamptz) TO authenticated;
