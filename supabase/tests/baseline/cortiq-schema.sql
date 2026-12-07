-- CortIQ schema baseline for the local/CI test stack (public schema, CortIQ objects only).
-- Source: prod schema-only dump (supabase db dump), taken 2026-12-07. Other apps' objects sharing that database
-- are removed (they are modelled by supabase/tests/fixtures/other-apps-grants.sql under aliases).
-- Generator: scripts/mcp-test/make-baseline.mjs (allowlist from supabase/migrations + src/integrations/supabase/types.ts).
-- DO NOT EDIT BY HAND. Regenerate with: node scripts/mcp-test/make-baseline.mjs <path-to-prod-schema-dump.sql>
-- (the raw dump stays outside the repo).
--
-- The statements below undo the local Supabase CLI stack's own bootstrap default-privilege rule (it grants
-- anon/authenticated on every object created from here on, which prod does not); the dump's own
-- ALTER DEFAULT PRIVILEGES statements further down restore prod's real defaults for later migrations.

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;

SET statement_timeout = 0;

SET lock_timeout = 0;

SET idle_in_transaction_session_timeout = 0;

SET client_encoding = 'UTF8';

SET standard_conforming_strings = on;

SELECT pg_catalog.set_config('search_path', '', false);

SET check_function_bodies = false;

SET xmloption = content;

SET client_min_messages = warning;

SET row_security = off;

CREATE EXTENSION IF NOT EXISTS "pg_cron" WITH SCHEMA "pg_catalog";

CREATE EXTENSION IF NOT EXISTS "pg_net" WITH SCHEMA "extensions";

COMMENT ON SCHEMA "public" IS 'standard public schema';

CREATE EXTENSION IF NOT EXISTS "pg_stat_statements" WITH SCHEMA "extensions";

CREATE EXTENSION IF NOT EXISTS "pgcrypto" WITH SCHEMA "extensions";

CREATE EXTENSION IF NOT EXISTS "supabase_vault" WITH SCHEMA "vault";

CREATE TYPE "public"."app_role" AS ENUM (
    'admin',
    'moderator',
    'user'
);

ALTER TYPE "public"."app_role" OWNER TO "postgres";

CREATE TYPE "public"."org_role" AS ENUM (
    'owner',
    'admin',
    'member',
    'viewer'
);

ALTER TYPE "public"."org_role" OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_ai_price_per_mtok"("p_model" "text") RETURNS TABLE("input_price" numeric, "output_price" numeric)
    LANGUAGE "sql" IMMUTABLE
    AS $$
  SELECT
    CASE
      WHEN p_model ILIKE 'claude-opus%'   THEN 15.0
      WHEN p_model ILIKE 'claude-sonnet%' THEN 3.0
      WHEN p_model ILIKE 'claude-haiku%'  THEN 1.0
      ELSE 3.0                                    -- sensible default
    END,
    CASE
      WHEN p_model ILIKE 'claude-opus%'   THEN 75.0
      WHEN p_model ILIKE 'claude-sonnet%' THEN 15.0
      WHEN p_model ILIKE 'claude-haiku%'  THEN 5.0
      ELSE 15.0
    END;
$$;

ALTER FUNCTION "public"."_ai_price_per_mtok"("p_model" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_custom_dimensions_limit"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  IF (SELECT count(*) FROM public.custom_dimensions WHERE site_id = NEW.site_id) >= 25 THEN
    RAISE EXCEPTION 'custom dimension limit (25) reached' USING ERRCODE = '54000';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."_custom_dimensions_limit"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_is_reserved_event_key"("p_key" "text") RETURNS boolean
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
  SELECT lower(p_key) = ANY (ARRAY[
    'user_agent', 'referrer', 'url', 'visitor_id', 'session_id', 'ip_address', 'email',
    'original_content_id', 'click_ids', 'gclid', 'fbclid', 'msclkid', 'ttclid', 'li_fat_id',
    'timezone', 'timestamp', 'items', 'field_data'
  ])
$$;

ALTER FUNCTION "public"."_is_reserved_event_key"("p_key" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_norm_host"("u" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
  SELECT regexp_replace(
           split_part(
             split_part(regexp_replace(lower(coalesce(u, '')), '^https?://', ''), '/', 1),
             ':', 1),
           '^www\.', '')
$$;

ALTER FUNCTION "public"."_norm_host"("u" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."_url_param"("p_url" "text", "p_key" "text") RETURNS "text"
    LANGUAGE "plpgsql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
DECLARE
  v_query text := split_part(split_part(coalesce(p_url, ''), '#', 1), '?', 2);
  v_raw   text;
  v_out   text;
BEGIN
  v_raw := (regexp_match('&' || v_query, '&' || p_key || '=([^&]*)'))[1];
  IF v_raw IS NULL OR v_raw = '' THEN RETURN NULL; END IF;
  v_raw := replace(v_raw, '+', ' ');
  BEGIN
    SELECT convert_from(string_agg(
             CASE WHEN m[1] IS NOT NULL THEN decode(m[1], 'hex') ELSE convert_to(m[2], 'UTF8') END,
             ''::bytea ORDER BY ord), 'UTF8')
      INTO v_out
      FROM regexp_matches(v_raw, '%([0-9A-Fa-f]{2})|([^%]+|%)', 'g') WITH ORDINALITY AS t(m, ord);
  EXCEPTION WHEN others THEN
    v_out := v_raw;
  END;
  RETURN nullif(left(trim(v_out), 200), '');
END;
$$;

ALTER FUNCTION "public"."_url_param"("p_url" "text", "p_key" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."aggregate_campaign_stats"("p_date" "date" DEFAULT (CURRENT_DATE - '1 day'::interval)) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  INSERT INTO campaign_performance (
    site_id, utm_source, utm_medium, utm_campaign, utm_content, utm_term,
    date, sessions, pageviews, unique_visitors, conversions, conversion_rate
  )
  SELECT
    s.site_id,
    s.utm_source,
    s.utm_medium,
    s.utm_campaign,
    s.utm_content,
    s.utm_term,
    DATE(s.started_at),
    COUNT(DISTINCT s.id) as sessions,
    SUM(s.page_views) as pageviews,
    COUNT(DISTINCT s.visitor_hash) as unique_visitors,
    COUNT(DISTINCT c.id) as conversions,
    CASE
      WHEN COUNT(DISTINCT s.id) > 0
      THEN (COUNT(DISTINCT c.id)::DECIMAL / COUNT(DISTINCT s.id) * 100)
      ELSE 0
    END as conversion_rate
  FROM tracking_sessions s
  LEFT JOIN conversion_events c ON c.session_id = s.id
  WHERE DATE(s.started_at) = p_date
    AND (s.utm_source IS NOT NULL OR s.utm_medium IS NOT NULL OR s.utm_campaign IS NOT NULL)
  GROUP BY s.site_id, s.utm_source, s.utm_medium, s.utm_campaign, s.utm_content, s.utm_term, DATE(s.started_at)
  ON CONFLICT (site_id, utm_source, utm_medium, utm_campaign, utm_content, utm_term, date)
  DO UPDATE SET
    sessions = EXCLUDED.sessions,
    pageviews = EXCLUDED.pageviews,
    unique_visitors = EXCLUDED.unique_visitors,
    conversions = EXCLUDED.conversions,
    conversion_rate = EXCLUDED.conversion_rate,
    updated_at = NOW();
END;
$$;

ALTER FUNCTION "public"."aggregate_campaign_stats"("p_date" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."aggregate_countries_retention"() RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  n integer;
BEGIN
  DELETE FROM public.aggregate_countries_daily c
   WHERE NOT EXISTS (SELECT 1 FROM public.aggregate_pages_daily p WHERE p.site_id = c.site_id AND p.day <= c.day);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

ALTER FUNCTION "public"."aggregate_countries_retention"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."aggregate_daily_salt"("p_now" timestamp with time zone DEFAULT "now"()) RETURNS "text"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_day  date := (p_now AT TIME ZONE 'UTC')::date;
  v_salt text;
BEGIN
  INSERT INTO public.aggregate_salts (day, salt)
  VALUES (v_day, encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || clock_timestamp()::text, 'UTF8')), 'hex'))
  ON CONFLICT (day) DO NOTHING;
  SELECT s.salt INTO v_salt FROM public.aggregate_salts s WHERE s.day = v_day;
  RETURN v_salt;
END;
$$;

ALTER FUNCTION "public"."aggregate_daily_salt"("p_now" timestamp with time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."aggregate_daily_stats"("p_date" "date" DEFAULT (CURRENT_DATE - '1 day'::interval)) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  INSERT INTO daily_site_stats (
    site_id, date, total_sessions, total_pageviews, total_events,
    unique_visitors, avg_session_duration, bounce_rate,
    ai_agent_sessions, ai_agent_pageviews
  )
  SELECT
    s.site_id,
    DATE(s.started_at) as date,
    COUNT(DISTINCT s.id) as total_sessions,
    SUM(s.page_views) as total_pageviews,
    COUNT(e.id) as total_events,
    COUNT(DISTINCT s.visitor_hash) as unique_visitors,
    AVG(s.duration_seconds) as avg_session_duration,
    (COUNT(*) FILTER (WHERE s.page_views = 1)::DECIMAL / NULLIF(COUNT(*), 0) * 100) as bounce_rate,
    COUNT(*) FILTER (WHERE s.is_ai_agent = TRUE) as ai_agent_sessions,
    SUM(s.page_views) FILTER (WHERE s.is_ai_agent = TRUE) as ai_agent_pageviews
  FROM tracking_sessions s
  LEFT JOIN tracking_events e ON e.session_id = s.id
  WHERE DATE(s.started_at) = p_date
  GROUP BY s.site_id, DATE(s.started_at)
  ON CONFLICT (site_id, date)
  DO UPDATE SET
    total_sessions = EXCLUDED.total_sessions,
    total_pageviews = EXCLUDED.total_pageviews,
    total_events = EXCLUDED.total_events,
    unique_visitors = EXCLUDED.unique_visitors,
    avg_session_duration = EXCLUDED.avg_session_duration,
    bounce_rate = EXCLUDED.bounce_rate,
    ai_agent_sessions = EXCLUDED.ai_agent_sessions,
    ai_agent_pageviews = EXCLUDED.ai_agent_pageviews,
    updated_at = NOW();
END;
$$;

ALTER FUNCTION "public"."aggregate_daily_stats"("p_date" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."aggregate_geo_clusters"("p_site_id" "uuid", "p_date" "date", "p_zoom" integer) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
DECLARE
  v_cluster_size DECIMAL;
BEGIN
  -- Cluster size decreases with zoom level (finer granularity at higher zoom)
  v_cluster_size := 360.0 / POWER(2, p_zoom)::DECIMAL;

  INSERT INTO geolocation_clusters (site_id, zoom_level, latitude, longitude, sessions, unique_visitors, conversions, date)
  SELECT
    p_site_id,
    p_zoom,
    ROUND((latitude / v_cluster_size)::NUMERIC, 6) * v_cluster_size,
    ROUND((longitude / v_cluster_size)::NUMERIC, 6) * v_cluster_size,
    SUM(sessions),
    SUM(unique_visitors),
    SUM(conversions),
    p_date
  FROM geolocation_aggregates
  WHERE site_id = p_site_id
    AND date = p_date
    AND latitude IS NOT NULL
    AND longitude IS NOT NULL
  GROUP BY ROUND((latitude / v_cluster_size)::NUMERIC, 6), ROUND((longitude / v_cluster_size)::NUMERIC, 6)
  ON CONFLICT (site_id, zoom_level, latitude, longitude, date)
  DO UPDATE SET
    sessions = EXCLUDED.sessions,
    unique_visitors = EXCLUDED.unique_visitors,
    conversions = EXCLUDED.conversions,
    updated_at = NOW();
END;
$$;

ALTER FUNCTION "public"."aggregate_geo_clusters"("p_site_id" "uuid", "p_date" "date", "p_zoom" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."aggregate_geolocation_stats"("p_date" "date" DEFAULT (CURRENT_DATE - '1 day'::interval)) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  INSERT INTO geolocation_aggregates (
    site_id, country_code, country_name, region_code, region_name, city_name,
    latitude, longitude, date, sessions, pageviews, unique_visitors,
    bounce_rate, avg_session_duration, conversions, conversion_rate
  )
  SELECT
    s.site_id,
    s.country_code,
    s.country_name,
    s.region_code,
    s.region_name,
    s.city_name,
    s.latitude,
    s.longitude,
    DATE(s.started_at),
    COUNT(DISTINCT s.id) as sessions,
    SUM(s.page_views) as pageviews,
    COUNT(DISTINCT s.visitor_hash) as unique_visitors,
    CASE
      WHEN COUNT(DISTINCT s.id) > 0
      THEN (SELECT COUNT(*) FILTER(WHERE s.bounced) / COUNT(DISTINCT s.id)::DECIMAL * 100)
      ELSE 0
    END as bounce_rate,
    CASE
      WHEN COUNT(DISTINCT s.id) > 0
      THEN AVG(EXTRACT(EPOCH FROM (s.ended_at - s.started_at)))
      ELSE 0
    END as avg_session_duration,
    COUNT(DISTINCT c.id) as conversions,
    CASE
      WHEN COUNT(DISTINCT s.id) > 0
      THEN (COUNT(DISTINCT c.id)::DECIMAL / COUNT(DISTINCT s.id) * 100)
      ELSE 0
    END as conversion_rate
  FROM tracking_sessions s
  LEFT JOIN conversion_events c ON c.session_id = s.id
  WHERE DATE(s.started_at) = p_date
    AND s.country_code IS NOT NULL
  GROUP BY s.site_id, s.country_code, s.country_name, s.region_code, s.region_name,
           s.city_name, s.latitude, s.longitude, DATE(s.started_at)
  ON CONFLICT (site_id, country_code, region_code, city_name, date)
  DO UPDATE SET
    sessions = EXCLUDED.sessions,
    pageviews = EXCLUDED.pageviews,
    unique_visitors = EXCLUDED.unique_visitors,
    bounce_rate = EXCLUDED.bounce_rate,
    avg_session_duration = EXCLUDED.avg_session_duration,
    conversions = EXCLUDED.conversions,
    conversion_rate = EXCLUDED.conversion_rate,
    updated_at = NOW();
END;
$$;

ALTER FUNCTION "public"."aggregate_geolocation_stats"("p_date" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."aggregate_goal_countries_retention"() RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE n integer;
BEGIN
  DELETE FROM public.aggregate_goal_countries_daily c
   WHERE NOT EXISTS (SELECT 1 FROM public.aggregate_pages_daily p WHERE p.site_id = c.site_id AND p.day <= c.day);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

ALTER FUNCTION "public"."aggregate_goal_countries_retention"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."aggregate_retention"("p_now" timestamp with time zone DEFAULT "now"()) RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  DELETE FROM public.aggregate_salts WHERE day < (p_now AT TIME ZONE 'UTC')::date;
  DELETE FROM public.aggregate_visitors WHERE day < (p_now AT TIME ZONE 'UTC')::date;
$$;

ALTER FUNCTION "public"."aggregate_retention"("p_now" timestamp with time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."aggregate_tracking_events"() RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  -- Aggregate yesterday's events
  INSERT INTO public.analytics_summary (
    company_id, content_id, content_type, platform, date,
    views, clicks, conversions, submissions
  )
  SELECT
    company_id,
    content_id,
    content_type,
    COALESCE(platform, 'unknown') as platform,
    DATE(timestamp) as date,
    COUNT(*) FILTER (WHERE event_type = 'view') as views,
    COUNT(*) FILTER (WHERE event_type = 'click') as clicks,
    COUNT(*) FILTER (WHERE event_type = 'conversion') as conversions,
    COUNT(*) FILTER (WHERE event_type = 'submission') as submissions
  FROM public.tracking_events
  WHERE DATE(timestamp) = CURRENT_DATE - INTERVAL '1 day'
  GROUP BY company_id, content_id, content_type, platform, DATE(timestamp)
  ON CONFLICT (company_id, content_id, platform, date)
  DO UPDATE SET
    views = analytics_summary.views + EXCLUDED.views,
    clicks = analytics_summary.clicks + EXCLUDED.clicks,
    conversions = analytics_summary.conversions + EXCLUDED.conversions,
    submissions = analytics_summary.submissions + EXCLUDED.submissions,
    updated_at = now();
END;
$$;

ALTER FUNCTION "public"."aggregate_tracking_events"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."ai_assistant_platform"("p_host" "text", "p_utm_source" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $_$
  SELECT CASE
    WHEN NOT public.is_ai_assistant_referral(p_host, p_utm_source) THEN NULL
    WHEN lower(coalesce(p_host, '')) ~ '(^|\.)(chat\.openai\.com|chatgpt\.com)$' OR lower(coalesce(p_utm_source, '')) IN ('chatgpt', 'chatgpt.com') THEN 'chatgpt'
    WHEN lower(coalesce(p_host, '')) ~ '(^|\.)perplexity\.ai$' OR lower(coalesce(p_utm_source, '')) = 'perplexity' THEN 'perplexity'
    WHEN lower(coalesce(p_host, '')) ~ '(^|\.)claude\.ai$' OR lower(coalesce(p_utm_source, '')) = 'claude' THEN 'claude'
    WHEN lower(coalesce(p_host, '')) ~ '(^|\.)(gemini\.google\.com|bard\.google\.com)$' OR lower(coalesce(p_utm_source, '')) IN ('gemini', 'bard') THEN 'gemini'
    ELSE 'other'
  END;
$_$;

ALTER FUNCTION "public"."ai_assistant_platform"("p_host" "text", "p_utm_source" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."anonymize_ip"("ip_address" "text") RETURNS "text"
    LANGUAGE "plpgsql" IMMUTABLE
    SET "search_path" TO ''
    AS $_$
DECLARE
  s text := btrim(split_part(coalesce(ip_address, ''), ',', 1));
  addr inet;
BEGIN
  -- "[2001:db8::1]:443" and "203.0.113.7:80" → the bare address
  s := regexp_replace(s, '^\[([^]]+)\](:[0-9]+)?$', '\1');
  s := regexp_replace(s, '^([0-9]{1,3}(\.[0-9]{1,3}){3}):[0-9]+$', '\1');
  IF s = '' THEN
    RETURN NULL;
  END IF;

  BEGIN
    addr := s::inet;
  EXCEPTION WHEN others THEN
    RETURN NULL;
  END;

  IF family(addr) = 6 AND addr <<= '::ffff:0:0/96'::inet THEN
    addr := '0.0.0.0'::inet + (addr - '::ffff:0.0.0.0'::inet);
  END IF;

  RETURN host(network(set_masklen(addr, CASE family(addr) WHEN 4 THEN 24 ELSE 48 END)));
END;
$_$;

ALTER FUNCTION "public"."anonymize_ip"("ip_address" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."apply_reported_channel_hubspot"("p_site_id" "uuid", "p_hashed_email" "text", "p_category" "text") RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
DECLARE
  v_count integer;
BEGIN
  IF p_site_id IS NULL OR p_hashed_email !~ '^[a-f0-9]{64}$' OR NOT public.is_reported_channel(p_category) THEN
    RETURN 0;
  END IF;

  INSERT INTO public.conversion_reported_channel (conversion_id, site_id, channel)
  SELECT ce.id, ce.site_id, p_category
  FROM public.conversion_events ce
  WHERE ce.site_id = p_site_id
    AND ce.hashed_email = p_hashed_email
    AND ce.click_id_consent_given IS TRUE
    AND NOT EXISTS (SELECT 1 FROM public.conversion_reported_channel r WHERE r.conversion_id = ce.id)
    AND public.reported_channel_consent_ok(p_site_id, ce.form_data ->> 'tracking_session_id', 'hubspot')
  ON CONFLICT (conversion_id) DO NOTHING;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$_$;

ALTER FUNCTION "public"."apply_reported_channel_hubspot"("p_site_id" "uuid", "p_hashed_email" "text", "p_category" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."assistant_avg_engagement"("p_site_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone, "p_limit" integer, "p_url_prefix" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "sql" STABLE
    SET "search_path" TO 'public'
    AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.pageviews DESC), '[]'::jsonb)
  FROM (
    SELECT url, count(*) AS pageviews, round(avg(time_on_page)) AS avg_time_on_page_ms,
           CASE WHEN count(scroll_depth) > 0 THEN round(avg(scroll_depth)) ELSE NULL END AS avg_scroll_depth_pct
    FROM page_views
    WHERE site_id = p_site_id AND viewed_at >= p_since AND viewed_at < p_until
      AND time_on_page IS NOT NULL AND time_on_page <> 0
      AND (p_url_prefix IS NULL OR url LIKE p_url_prefix || '%')
    GROUP BY url ORDER BY count(*) DESC LIMIT p_limit
  ) t;
$$;

ALTER FUNCTION "public"."assistant_avg_engagement"("p_site_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone, "p_limit" integer, "p_url_prefix" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."assistant_top_exit_pages"("p_site_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone, "p_limit" integer) RETURNS "jsonb"
    LANGUAGE "sql" STABLE
    SET "search_path" TO 'public'
    AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.exit_sessions DESC), '[]'::jsonb)
  FROM (
    SELECT url, count(*) AS exit_sessions
    FROM page_views
    WHERE site_id = p_site_id AND exit_page = true AND viewed_at >= p_since AND viewed_at < p_until
    GROUP BY url ORDER BY count(*) DESC LIMIT p_limit
  ) t;
$$;

ALTER FUNCTION "public"."assistant_top_exit_pages"("p_site_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone, "p_limit" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."assistant_top_pages"("p_site_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone, "p_limit" integer, "p_url_prefix" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "sql" STABLE
    SET "search_path" TO 'public'
    AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.pageviews DESC), '[]'::jsonb)
  FROM (
    SELECT url, count(*) AS pageviews, count(DISTINCT session_id) AS unique_sessions
    FROM page_views
    WHERE site_id = p_site_id AND viewed_at >= p_since AND viewed_at < p_until
      AND (p_url_prefix IS NULL OR url LIKE p_url_prefix || '%')
    GROUP BY url ORDER BY count(*) DESC LIMIT p_limit
  ) t;
$$;

ALTER FUNCTION "public"."assistant_top_pages"("p_site_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone, "p_limit" integer, "p_url_prefix" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."assistant_web_vitals"("p_site_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone, "p_limit" integer) RETURNS "jsonb"
    LANGUAGE "sql" STABLE
    SET "search_path" TO 'public'
    AS $$
  SELECT coalesce(jsonb_agg(
           jsonb_build_object('url', page_url, 'avg_lcp_ms', avg_lcp_ms, 'p75_lcp_ms', p75_lcp_ms, 'lcp_status', lcp_status)
           ORDER BY n DESC), '[]'::jsonb)
  FROM (
    SELECT page_url,
           count(*) AS n,
           round(avg(lcp)) AS avg_lcp_ms,
           (array_agg(lcp ORDER BY lcp))[floor(count(*) * 0.75)::int + 1] AS p75_lcp_ms,
           CASE
             WHEN (array_agg(lcp ORDER BY lcp))[floor(count(*) * 0.75)::int + 1] < 2500 THEN 'good'
             WHEN (array_agg(lcp ORDER BY lcp))[floor(count(*) * 0.75)::int + 1] < 4000 THEN 'needs_improvement'
             ELSE 'poor'
           END AS lcp_status
    FROM web_vitals
    WHERE site_id = p_site_id AND lcp IS NOT NULL
      AND measured_at >= p_since AND measured_at < p_until
    GROUP BY page_url
    HAVING count(*) >= 3
    ORDER BY count(*) DESC
    LIMIT p_limit
  ) t;
$$;

ALTER FUNCTION "public"."assistant_web_vitals"("p_site_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone, "p_limit" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."attach_reported_channel"("p_site_id" "uuid", "p_conversion_id" "uuid", "p_session" "text", "p_category" "text") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_count integer;
BEGIN
  IF p_site_id IS NULL OR p_conversion_id IS NULL OR NOT public.is_reported_channel(p_category)
     OR NOT public.reported_channel_consent_ok(p_site_id, p_session, 'form') THEN
    RETURN false;
  END IF;
  INSERT INTO public.conversion_reported_channel (conversion_id, site_id, channel)
  SELECT ce.id, ce.site_id, p_category
  FROM public.conversion_events ce
  WHERE ce.id = p_conversion_id AND ce.site_id = p_site_id
  ON CONFLICT (conversion_id) DO NOTHING;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count = 1;
END;
$$;

ALTER FUNCTION "public"."attach_reported_channel"("p_site_id" "uuid", "p_conversion_id" "uuid", "p_session" "text", "p_category" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."auto_anonymize_ip"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  NEW.ip_address := public.anonymize_ip(NEW.ip_address);
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."auto_anonymize_ip"() OWNER TO "postgres";

COMMENT ON FUNCTION "public"."auto_anonymize_ip"() IS 'Automatically anonymizes IP addresses before storage to ensure GDPR/ePrivacy compliance.
IP addresses are masked (last octet for IPv4, last 80 bits for IPv6) to prevent personal identification
while maintaining geographical and analytical value.';

CREATE OR REPLACE FUNCTION "public"."auto_anonymize_ip_subnet"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  NEW.ip_subnet := public.anonymize_ip(NEW.ip_subnet);
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."auto_anonymize_ip_subnet"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."builtin_segment_match"("p_key" "text", "p_device" "text", "p_referrer" "text", "p_utm_source" "text", "p_utm_medium" "text") RETURNS boolean
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $_$
  WITH v AS (
    SELECT lower(split_part(regexp_replace(coalesce(p_referrer, ''), '^[a-zA-Z-]+://', ''), '/', 1)) AS host,
           coalesce(p_referrer, '')                       AS ref,
           lower(coalesce(p_utm_source, ''))              AS src,
           lower(coalesce(p_utm_medium, ''))              AS med
  ), c AS (
    SELECT v.*,
      v.med IN ('cpc', 'ppc', 'paid-social', 'display', 'paid') AS is_paid,
      (v.host ~ '(^|\.)(chat\.openai\.com|chatgpt\.com|perplexity\.ai|claude\.ai|gemini\.google\.com|bard\.google\.com|copilot\.microsoft\.com|you\.com|phind\.com)$'
        OR v.src ~ '^(chatgpt|openai|perplexity|claude|gemini|bard|copilot|phind)') AS is_ai
    FROM v
  )
  SELECT CASE p_key
    WHEN 'mobile'  THEN p_device = 'mobile'
    WHEN 'desktop' THEN p_device = 'desktop'
    WHEN 'tablet'  THEN p_device = 'tablet'
    WHEN 'paid'    THEN c.is_paid
    WHEN 'ai'      THEN c.is_ai
    WHEN 'social'  THEN (
      c.ref ILIKE '%facebook%'  OR c.ref ILIKE '%instagram%' OR
      c.ref ILIKE '%linkedin%'  OR c.ref ILIKE '%twitter%'   OR
      c.ref ILIKE '%tiktok%'    OR c.ref ILIKE '%youtube%'   OR
      c.ref ILIKE '%pinterest%' OR c.ref ILIKE '%reddit%'    OR
      c.ref ILIKE '%lnkd.in%'   OR c.ref ILIKE '%t.co/%'     OR
      c.ref ILIKE '%x.com%'     OR c.ref ILIKE '%youtu.be%'  OR
      c.ref ILIKE '%fb.com%'    OR c.ref ILIKE '%redd.it%'   OR
      c.ref ILIKE '%pin.it%'    OR
      c.src ILIKE '%facebook%'  OR c.src ILIKE '%instagram%' OR
      c.src ILIKE '%linkedin%'  OR c.src ILIKE '%twitter%'   OR
      c.src ILIKE '%tiktok%'    OR c.src ILIKE '%youtube%'   OR
      c.src ILIKE '%pinterest%' OR c.src ILIKE '%reddit%'    OR
      c.src ILIKE '%fb'         OR c.src ILIKE '%ig'         OR
      c.src = 'x')
    WHEN 'organic' THEN NOT c.is_paid AND NOT c.is_ai AND c.host NOT LIKE 'mail.%'
      AND c.host ~ '(^|\.)(google|bing|duckduckgo|ecosia|yandex|baidu|qwant|startpage|brave)\.|(^|\.)search\.yahoo\.'
    WHEN 'direct'  THEN c.ref = '' AND c.src = '' AND c.med = ''
    ELSE false END
  FROM c
$_$;

ALTER FUNCTION "public"."builtin_segment_match"("p_key" "text", "p_device" "text", "p_referrer" "text", "p_utm_source" "text", "p_utm_medium" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."calculate_cohort_retention"() RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
DECLARE
  v_cohort_id UUID;
  v_week INT;
  v_returning INT;
  v_total INT;
BEGIN
  FOR v_cohort_id IN SELECT id FROM cohorts LOOP
    FOR v_week IN 0..12 LOOP
      SELECT COUNT(DISTINCT visitor_hash) INTO v_total
      FROM cohort_members WHERE cohort_id = v_cohort_id;

      SELECT COUNT(DISTINCT visitor_hash) INTO v_returning
      FROM cohort_members cm
      WHERE cohort_id = v_cohort_id
      AND EXISTS (
        SELECT 1 FROM tracking_sessions ts
        WHERE ts.visitor_hash = cm.visitor_hash
        AND DATE(ts.started_at) >= cm.first_seen + (v_week * 7)
      );

      INSERT INTO cohort_retention (cohort_id, week, returning_users, total_users, retention_rate)
      VALUES (v_cohort_id, v_week, v_returning, v_total,
              CASE WHEN v_total > 0 THEN (v_returning::DECIMAL / v_total * 100) ELSE 0 END)
      ON CONFLICT (cohort_id, week) DO UPDATE SET
        returning_users = EXCLUDED.returning_users,
        retention_rate = EXCLUDED.retention_rate;
    END LOOP;
  END LOOP;
END;
$$;

ALTER FUNCTION "public"."calculate_cohort_retention"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."calculate_engagement_score"("p_visitor_id" "uuid") RETURNS double precision
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_score FLOAT := 0;
  v_visitor RECORD;
  v_weight_pageviews FLOAT := 0.25;
  v_weight_time FLOAT := 0.30;
  v_weight_sessions FLOAT := 0.20;
  v_weight_conversions FLOAT := 0.25;
BEGIN
  -- Get visitor data
  SELECT * INTO v_visitor
  FROM public.unified_visitors
  WHERE id = p_visitor_id;

  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  -- Pageviews score (normalized to 0-100)
  -- 50+ pageviews = max score
  v_score := v_score + (LEAST(v_visitor.total_pageviews, 50)::FLOAT / 50 * 100 * v_weight_pageviews);

  -- Time on site score (normalized to 0-100)
  -- 30+ minutes = max score
  v_score := v_score + (LEAST(v_visitor.total_time_on_site_seconds, 1800)::FLOAT / 1800 * 100 * v_weight_time);

  -- Sessions score (normalized to 0-100)
  -- 10+ sessions = max score
  v_score := v_score + (LEAST(v_visitor.total_sessions, 10)::FLOAT / 10 * 100 * v_weight_sessions);

  -- Conversions score (normalized to 0-100)
  -- 5+ conversions = max score
  v_score := v_score + (LEAST(v_visitor.total_conversions, 5)::FLOAT / 5 * 100 * v_weight_conversions);

  RETURN ROUND(v_score::NUMERIC, 2);
END;
$$;

ALTER FUNCTION "public"."calculate_engagement_score"("p_visitor_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."calculate_next_send_time"("p_frequency" "text", "p_day_of_week" integer, "p_day_of_month" integer, "p_time_of_day" time without time zone) RETURNS timestamp with time zone
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  v_next_send TIMESTAMPTZ;
  v_today DATE := CURRENT_DATE;
BEGIN
  CASE p_frequency
    WHEN 'daily' THEN
      v_next_send := (v_today + INTERVAL '1 day')::TIMESTAMP || ' ' || p_time_of_day;

    WHEN 'weekly' THEN
      -- Calculate next occurrence of the specified day of week
      v_next_send := v_today + ((p_day_of_week - EXTRACT(dow FROM v_today)::INT + 7) % 7)::INT * INTERVAL '1 day';
      IF v_next_send <= CURRENT_TIMESTAMP THEN
        v_next_send := v_next_send + INTERVAL '7 days';
      END IF;
      v_next_send := v_next_send::TIMESTAMP || ' ' || p_time_of_day;

    WHEN 'monthly' THEN
      -- Calculate next occurrence of the specified day of month
      v_next_send := DATE_TRUNC('month', v_today)::DATE + (p_day_of_month - 1)::INT * INTERVAL '1 day';
      IF v_next_send <= CURRENT_TIMESTAMP THEN
        v_next_send := DATE_TRUNC('month', v_next_send + INTERVAL '1 month')::DATE + (p_day_of_month - 1)::INT * INTERVAL '1 day';
      END IF;
      v_next_send := v_next_send::TIMESTAMP || ' ' || p_time_of_day;
  END CASE;

  RETURN v_next_send;
END;
$$;

ALTER FUNCTION "public"."calculate_next_send_time"("p_frequency" "text", "p_day_of_week" integer, "p_day_of_month" integer, "p_time_of_day" time without time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."calculate_rfm_scores"("p_visitor_id" "uuid") RETURNS TABLE("recency_score" double precision, "frequency_score" double precision, "monetary_score" double precision, "rfm_segment" "text")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $_$
DECLARE
  v_visitor RECORD;
  v_recency_days INTEGER;
  v_r_score FLOAT;
  v_f_score FLOAT;
  v_m_score FLOAT;
  v_rfm_segment TEXT;
BEGIN
  -- Get visitor data
  SELECT * INTO v_visitor
  FROM public.unified_visitors
  WHERE id = p_visitor_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 0::FLOAT, 0::FLOAT, 0::FLOAT, 'unknown'::TEXT;
    RETURN;
  END IF;

  -- Calculate recency (days since last visit)
  v_recency_days := EXTRACT(DAY FROM (now() - v_visitor.last_seen_at));

  -- Recency Score (0-100, higher = more recent)
  -- 0 days = 100, 30+ days = 0
  v_r_score := GREATEST(0, 100 - (v_recency_days::FLOAT / 30 * 100));

  -- Frequency Score (0-100)
  -- 20+ sessions = 100
  v_f_score := LEAST(100, v_visitor.total_sessions::FLOAT / 20 * 100);

  -- Monetary Score (0-100)
  -- Based on lifetime value
  -- $1000+ = 100
  v_m_score := LEAST(100, v_visitor.lifetime_value::FLOAT / 1000 * 100);

  -- Determine RFM Segment
  IF v_r_score >= 80 AND v_f_score >= 80 AND v_m_score >= 80 THEN
    v_rfm_segment := 'champion';
  ELSIF v_r_score >= 60 AND v_f_score >= 60 THEN
    v_rfm_segment := 'loyal';
  ELSIF v_r_score >= 80 AND v_f_score < 40 THEN
    v_rfm_segment := 'new';
  ELSIF v_r_score < 40 AND v_f_score >= 60 THEN
    v_rfm_segment := 'at_risk';
  ELSIF v_r_score < 40 AND v_f_score < 40 THEN
    v_rfm_segment := 'lost';
  ELSIF v_r_score >= 60 AND v_m_score >= 60 THEN
    v_rfm_segment := 'potential_loyalist';
  ELSE
    v_rfm_segment := 'promising';
  END IF;

  RETURN QUERY SELECT v_r_score, v_f_score, v_m_score, v_rfm_segment;
END;
$_$;

ALTER FUNCTION "public"."calculate_rfm_scores"("p_visitor_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."calculate_web_vitals_aggregates"("p_date" "date" DEFAULT (CURRENT_DATE - '1 day'::interval)) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  INSERT INTO web_vitals_aggregates (site_id, date, avg_lcp, avg_fid, avg_cls, avg_fcp, avg_ttfb, performance_score)
  SELECT
    site_id,
    p_date,
    ROUND(AVG(lcp)::NUMERIC, 2),
    ROUND(AVG(fid)::NUMERIC, 2),
    ROUND(AVG(cls)::NUMERIC, 2),
    ROUND(AVG(fcp)::NUMERIC, 2),
    ROUND(AVG(ttfb)::NUMERIC, 2),
    LEAST(100, GREATEST(0, ROUND(100 - ((AVG(lcp)/3000) + (AVG(fid)/100) + (AVG(cls)/0.1)) / 3 * 100)::INT))
  FROM web_vitals
  WHERE DATE(measured_at) = p_date
  GROUP BY site_id
  ON CONFLICT (site_id, date) DO UPDATE SET
    avg_lcp = EXCLUDED.avg_lcp,
    avg_fid = EXCLUDED.avg_fid,
    avg_cls = EXCLUDED.avg_cls,
    avg_fcp = EXCLUDED.avg_fcp,
    avg_ttfb = EXCLUDED.avg_ttfb,
    performance_score = EXCLUDED.performance_score;
END;
$$;

ALTER FUNCTION "public"."calculate_web_vitals_aggregates"("p_date" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."check_ai_budget"("p_company_id" "uuid") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  cap    numeric;
  spent  numeric;
BEGIN
  SELECT ai_monthly_cost_cap INTO cap FROM companies WHERE id = p_company_id;
  IF cap IS NULL THEN
    RETURN true;  -- no cap configured
  END IF;
  SELECT coalesce(sum(est_cost_usd), 0) INTO spent
  FROM ai_usage
  WHERE company_id = p_company_id
    AND created_at >= date_trunc('month', now());
  RETURN spent < cap;
END;
$$;

ALTER FUNCTION "public"."check_ai_budget"("p_company_id" "uuid") OWNER TO "postgres";

SET default_tablespace = '';

SET default_table_access_method = "heap";

CREATE TABLE IF NOT EXISTS "public"."conversion_alerts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "kind" "text" NOT NULL,
    "subject" "text" NOT NULL,
    "detail" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "opened_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "resolved_at" timestamp with time zone,
    "opened_notified_at" timestamp with time zone,
    "resolved_notified_at" timestamp with time zone,
    CONSTRAINT "conversion_alerts_kind_check" CHECK (("kind" = ANY (ARRAY['goal_silent'::"text", 'form_zero_completions'::"text", 'form_abandon_spike'::"text"])))
);

ALTER TABLE "public"."conversion_alerts" OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."check_conversion_alerts"("p_now" timestamp with time zone DEFAULT "now"()) RETURNS SETOF "public"."conversion_alerts"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  c_retention_days CONSTANT integer := 365;
BEGIN
  WITH st AS (SELECT * FROM public.conversion_alert_stats(p_now))
  UPDATE public.conversion_alerts a SET resolved_at = p_now
   WHERE a.resolved_at IS NULL
     -- An inactive site has no rows in st (conversion_alert_stats filters to active sites), so its
     -- open alerts would otherwise look unconditionally resolved. Leave them open instead: no stats,
     -- no resolve, no "fixed" email for a site nobody is tracking anymore.
     AND EXISTS (SELECT 1 FROM public.sites s WHERE s.id = a.site_id AND s.is_active IS NOT FALSE)
     AND NOT EXISTS (SELECT 1 FROM st
                      WHERE st.site_id = a.site_id AND st.kind = a.kind AND st.subject = a.subject
                        AND NOT st.should_resolve);

  INSERT INTO public.conversion_alerts (site_id, kind, subject, detail, opened_at)
  SELECT st.site_id, st.kind, st.subject, st.detail, p_now
    FROM public.conversion_alert_stats(p_now) st
   WHERE st.should_open
  ON CONFLICT (site_id, kind, subject) WHERE resolved_at IS NULL DO NOTHING;

  DELETE FROM public.conversion_alerts a
   WHERE a.resolved_at < p_now - make_interval(days => c_retention_days);

  RETURN QUERY
  SELECT * FROM public.conversion_alerts a
   WHERE (a.resolved_at IS NULL AND a.opened_notified_at IS NULL)
      OR (a.resolved_at IS NOT NULL AND a.opened_notified_at IS NOT NULL AND a.resolved_notified_at IS NULL)
   ORDER BY a.site_id, a.opened_at;
END;
$$;

ALTER FUNCTION "public"."check_conversion_alerts"("p_now" timestamp with time zone) OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."pipeline_alerts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "pipeline" "text" NOT NULL,
    "last_seen_at" timestamp with time zone NOT NULL,
    "expected" integer NOT NULL,
    "opened_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "resolved_at" timestamp with time zone,
    "opened_notified_at" timestamp with time zone,
    "resolved_notified_at" timestamp with time zone
);

ALTER TABLE "public"."pipeline_alerts" OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."check_pipeline_freshness"("p_now" timestamp with time zone DEFAULT "now"()) RETURNS SETOF "public"."pipeline_alerts"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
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
                      WHERE ap.site_id = a.site_id AND ap.day >= (a.last_seen_at AT TIME ZONE 'UTC')::date));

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
                      WHERE ap.site_id = st.id AND ap.day >= (st.aggregate_enabled_at AT TIME ZONE 'UTC')::date)
  ON CONFLICT (site_id, pipeline) WHERE resolved_at IS NULL DO NOTHING;

  RETURN QUERY
    SELECT * FROM public.pipeline_alerts a
     WHERE (a.resolved_at IS NULL AND a.opened_notified_at IS NULL)
        OR (a.resolved_at IS NOT NULL AND a.opened_notified_at IS NOT NULL AND a.resolved_notified_at IS NULL)
     ORDER BY a.site_id, a.opened_at;
END;
$$;

ALTER FUNCTION "public"."check_pipeline_freshness"("p_now" timestamp with time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."check_rate_limit"("p_api_key_id" "uuid", "p_rate_limit" integer) RETURNS boolean
    LANGUAGE "plpgsql"
    AS $$
DECLARE
  v_request_count INT;
BEGIN
  -- Count requests in the last hour
  SELECT COUNT(*)
  INTO v_request_count
  FROM api_key_usage
  WHERE
    api_key_id = p_api_key_id
    AND created_at > NOW() - INTERVAL '1 hour';

  RETURN v_request_count < p_rate_limit;
END;
$$;

ALTER FUNCTION "public"."check_rate_limit"("p_api_key_id" "uuid", "p_rate_limit" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."check_rate_limit"("p_key" "text", "p_max_count" integer, "p_window_sec" integer DEFAULT 3600) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_window_start timestamptz;
  v_count        int;
BEGIN
  -- Truncate to window boundary
  v_window_start := date_trunc('hour', now());
  IF p_window_sec < 3600 THEN
    v_window_start := now() - (now() - date_trunc('hour', now()))
                      + (EXTRACT(EPOCH FROM (now() - date_trunc('hour', now())))::int
                         / p_window_sec * p_window_sec || ' seconds')::interval;
  END IF;

  INSERT INTO rate_limit_buckets (key, window_start, count)
  VALUES (p_key, v_window_start, 1)
  ON CONFLICT (key, window_start)
  DO UPDATE SET count = rate_limit_buckets.count + 1
  RETURNING count INTO v_count;

  RETURN v_count <= p_max_count;
END;
$$;

ALTER FUNCTION "public"."check_rate_limit"("p_key" "text", "p_max_count" integer, "p_window_sec" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."classify_visitor_segments"("p_visitor_id" "uuid") RETURNS "text"[]
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $_$
DECLARE
  v_visitor RECORD;
  v_segments TEXT[] := ARRAY[]::TEXT[];
  v_segment_def RECORD;
  v_rule RECORD;
  v_condition JSONB;
  v_matches BOOLEAN;
  v_match_all BOOLEAN;
BEGIN
  -- Get visitor data
  SELECT * INTO v_visitor
  FROM public.unified_visitors
  WHERE id = p_visitor_id;

  IF NOT FOUND THEN
    RETURN v_segments;
  END IF;

  -- Loop through all active segment definitions
  FOR v_segment_def IN
    SELECT *
    FROM public.visitor_segment_definitions
    WHERE is_active = true
      AND (site_id IS NULL OR site_id = v_visitor.site_id)
    ORDER BY priority DESC
  LOOP
    -- Check if visitor matches segment rules
    v_matches := true;
    v_match_all := (v_segment_def.rules->>'match' = 'all');

    -- Iterate through conditions
    FOR v_condition IN SELECT * FROM jsonb_array_elements(v_segment_def.rules->'conditions')
    LOOP
      DECLARE
        v_field TEXT := v_condition->>'field';
        v_operator TEXT := v_condition->>'operator';
        v_value TEXT := v_condition->>'value';
        v_field_value TEXT;
        v_condition_matches BOOLEAN := false;
      BEGIN
        -- Get field value from visitor
        EXECUTE format('SELECT ($1).%I::TEXT', v_field)
        INTO v_field_value
        USING v_visitor;

        -- Evaluate condition based on operator
        CASE v_operator
          WHEN '=' THEN
            v_condition_matches := (v_field_value = v_value);
          WHEN '!=' THEN
            v_condition_matches := (v_field_value != v_value);
          WHEN '>' THEN
            v_condition_matches := (v_field_value::FLOAT > v_value::FLOAT);
          WHEN '<' THEN
            v_condition_matches := (v_field_value::FLOAT < v_value::FLOAT);
          WHEN '>=' THEN
            v_condition_matches := (v_field_value::FLOAT >= v_value::FLOAT);
          WHEN '<=' THEN
            v_condition_matches := (v_field_value::FLOAT <= v_value::FLOAT);
          WHEN 'contains' THEN
            v_condition_matches := (v_field_value ILIKE '%' || v_value || '%');
          ELSE
            v_condition_matches := false;
        END CASE;

        -- Update matches based on match mode
        IF v_match_all THEN
          v_matches := v_matches AND v_condition_matches;
        ELSE
          v_matches := v_matches OR v_condition_matches;
        END IF;
      END;
    END LOOP;

    -- Add segment if matches
    IF v_matches THEN
      v_segments := array_append(v_segments, v_segment_def.segment_key);
    END IF;
  END LOOP;

  RETURN v_segments;
END;
$_$;

ALTER FUNCTION "public"."classify_visitor_segments"("p_visitor_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."cleanup_debug_logs"() RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  DELETE FROM public.event_debug_log
  WHERE created_at < now() - interval '24 hours';
END;
$$;

ALTER FUNCTION "public"."cleanup_debug_logs"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."cleanup_expired_recordings"() RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  -- Delete expired recordings regardless of processing state.
  DELETE FROM session_recordings
  WHERE expires_at < NOW();

  -- Delete orphaned events (belt and suspenders alongside the CASCADE).
  DELETE FROM session_recording_events
  WHERE recording_id NOT IN (SELECT id FROM session_recordings);
END;
$$;

ALTER FUNCTION "public"."cleanup_expired_recordings"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."cleanup_old_tracking_data"() RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  site_record RECORD;
  retention_date TIMESTAMP WITH TIME ZONE;
BEGIN
  -- Loop through all sites and their retention settings
  FOR site_record IN
    SELECT s.id as site_id, COALESCE(g.data_retention_days, 365) as retention_days
    FROM public.sites s
    LEFT JOIN public.gdpr_settings g ON s.id = g.site_id
  LOOP
    retention_date := now() - (site_record.retention_days || ' days')::interval;

    -- Delete old tracking data
    DELETE FROM public.heatmap_data
    WHERE site_id = site_record.site_id
    AND created_at < retention_date;

    DELETE FROM public.tracking_sessions
    WHERE site_id = site_record.site_id
    AND started_at < retention_date;

    DELETE FROM public.form_sessions
    WHERE site_id = site_record.site_id
    AND created_at < retention_date;

    DELETE FROM public.page_views
    WHERE site_id = site_record.site_id
    AND viewed_at < retention_date;
  END LOOP;

  -- Clean up expired cookie consents
  DELETE FROM public.cookie_consents WHERE expires_at < now();

  -- Clean up expired data requests
  DELETE FROM public.data_requests WHERE expires_at < now();
END;
$$;

ALTER FUNCTION "public"."cleanup_old_tracking_data"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."cleanup_rate_limit_buckets"() RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  DELETE FROM rate_limit_buckets WHERE window_start < now() - interval '2 hours';
$$;

ALTER FUNCTION "public"."cleanup_rate_limit_buckets"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."compute_span_cost"("p_model" "text", "p_input_tokens" integer, "p_output_tokens" integer) RETURNS numeric
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT ROUND(
    COALESCE(p_input_tokens,  0)::NUMERIC / 1000000.0 * mp.input_cost_per_1m +
    COALESCE(p_output_tokens, 0)::NUMERIC / 1000000.0 * mp.output_cost_per_1m, 6)
  FROM public.agent_model_pricing mp
  WHERE mp.model_id = p_model
  LIMIT 1;
$$;

ALTER FUNCTION "public"."compute_span_cost"("p_model" "text", "p_input_tokens" integer, "p_output_tokens" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."consent_acceptance_by_country_lang"("p_site_id" "uuid", "p_from" "date", "p_to" "date") RETURNS TABLE("country" "text", "banner_lang" "text", "answers" bigint, "analytics_accepted" bigint, "marketing_accepted" bigint)
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $_$
  SELECT CASE WHEN c.geo_source = 'ip' AND c.geo_country ~ '^[A-Z]{2}$' THEN c.geo_country ELSE '' END AS country,
         coalesce(c.banner_lang, '') AS banner_lang,
         count(*)::bigint,
         count(*) FILTER (WHERE c.consent_types -> 'analytics' = 'true'::jsonb)::bigint,
         count(*) FILTER (WHERE c.consent_types -> 'marketing' = 'true'::jsonb)::bigint
    FROM public.cookie_consents c
   WHERE c.site_id = p_site_id AND c.created_at >= p_from AND c.created_at < p_to + 1
   GROUP BY 1, 2;
$_$;

ALTER FUNCTION "public"."consent_acceptance_by_country_lang"("p_site_id" "uuid", "p_from" "date", "p_to" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."conversion_alert_stats"("p_now" timestamp with time zone DEFAULT "now"()) RETURNS TABLE("site_id" "uuid", "kind" "text", "subject" "text", "should_open" boolean, "should_resolve" boolean, "detail" "jsonb")
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
#variable_conflict use_column
DECLARE
  c_goal_min_prior_hits  CONSTANT integer := 3;
  c_goal_min_site_views  CONSTANT integer := 50;
  c_form_zero_min_starts CONSTANT integer := 5;
  c_spike_min_starts     CONSTANT integer := 10;
  c_spike_open_pp        CONSTANT numeric := 25;
  c_spike_close_pp       CONSTANT numeric := 15;
  v_recent timestamptz := p_now - interval '7 days';
  v_prior  timestamptz := p_now - interval '35 days';
BEGIN
  RETURN QUERY
  WITH goals AS (
    -- Same rule as matchesGoal (src/lib/goalMatching.ts): event_name = goal name, or element_selector
    -- contains the first comma-separated part of goal.selector. Keep both in step.
    SELECT s.id AS gsite, g->>'id' AS goal_id, g->>'name' AS goal_name,
           nullif(btrim(split_part(coalesce(g->>'selector', ''), ',', 1)), '') AS sel
      FROM public.sites s
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(s.conversion_goals) = 'array' THEN s.conversion_goals ELSE '[]'::jsonb END) g
     WHERE s.is_active IS NOT FALSE AND g->>'id' IS NOT NULL
  ), goal_hits AS (
    SELECT gl.gsite, gl.goal_id, gl.goal_name,
           count(e.created_at) FILTER (WHERE e.created_at >= v_recent) AS recent,
           count(e.created_at) FILTER (WHERE e.created_at < v_recent) AS prior
      FROM goals gl
      LEFT JOIN public.conversion_events e
        ON e.site_id = gl.gsite AND e.created_at >= v_prior AND e.created_at < p_now
       AND (e.event_name = gl.goal_name OR (gl.sel IS NOT NULL AND strpos(coalesce(e.element_selector, ''), gl.sel) > 0))
     GROUP BY gl.gsite, gl.goal_id, gl.goal_name
  ), site_views AS (
    SELECT pv.site_id AS vsite, count(*) AS n
      FROM public.page_views pv
     WHERE pv.viewed_at >= v_recent AND pv.viewed_at < p_now
     GROUP BY pv.site_id
  ), forms AS (
    SELECT f.site_id AS fsite, f.form_id,
           count(*) FILTER (WHERE f.started_at >= v_recent AND f.completed_at IS NOT NULL) AS r_done,
           count(*) FILTER (WHERE f.started_at >= v_recent AND f.completed_at IS NULL AND f.abandoned_at IS NOT NULL) AS r_drop,
           count(*) FILTER (WHERE f.started_at < v_recent AND f.completed_at IS NOT NULL) AS p_done,
           count(*) FILTER (WHERE f.started_at < v_recent AND f.completed_at IS NULL AND f.abandoned_at IS NOT NULL) AS p_drop
      FROM public.form_sessions f
      JOIN public.sites s ON s.id = f.site_id AND s.is_active IS NOT FALSE
     WHERE f.started_at >= v_prior AND f.started_at < p_now AND f.form_id IS NOT NULL
     GROUP BY f.site_id, f.form_id
  ), form_rates AS (
    SELECT fo.fsite, fo.form_id, fo.r_done, fo.p_done,
           fo.r_done + fo.r_drop AS r_starts, fo.p_done + fo.p_drop AS p_starts,
           CASE WHEN fo.r_done + fo.r_drop > 0 THEN round(100.0 * fo.r_drop / (fo.r_done + fo.r_drop), 1) END AS r_rate,
           CASE WHEN fo.p_done + fo.p_drop > 0 THEN round(100.0 * fo.p_drop / (fo.p_done + fo.p_drop), 1) END AS p_rate
      FROM forms fo
  )
  SELECT gh.gsite, 'goal_silent'::text, gh.goal_id,
         (gh.prior >= c_goal_min_prior_hits AND gh.recent = 0 AND coalesce(v.n, 0) >= c_goal_min_site_views),
         (gh.recent >= 1),
         jsonb_build_object('goal_name', gh.goal_name, 'hits_7d', gh.recent, 'hits_prior_28d', gh.prior,
                            'page_views_7d', coalesce(v.n, 0))
    FROM goal_hits gh LEFT JOIN site_views v ON v.vsite = gh.gsite
  UNION ALL
  SELECT fr.fsite, 'form_zero_completions'::text, fr.form_id,
         (fr.r_starts >= c_form_zero_min_starts AND fr.r_done = 0 AND fr.p_done >= 1),
         (fr.r_done >= 1),
         jsonb_build_object('starts_7d', fr.r_starts, 'completions_7d', fr.r_done, 'completions_prior_28d', fr.p_done)
    FROM form_rates fr
  UNION ALL
  SELECT fr.fsite, 'form_abandon_spike'::text, fr.form_id,
         coalesce(fr.r_starts >= c_spike_min_starts AND fr.p_starts >= c_spike_min_starts
                  AND fr.r_rate - fr.p_rate >= c_spike_open_pp, false),
         coalesce(fr.r_starts < c_spike_min_starts OR fr.r_rate - fr.p_rate < c_spike_close_pp, true),
         jsonb_build_object('starts_7d', fr.r_starts, 'starts_prior_28d', fr.p_starts,
                            'abandon_rate_7d', fr.r_rate, 'abandon_rate_prior_28d', fr.p_rate)
    FROM form_rates fr;
END;
$$;

ALTER FUNCTION "public"."conversion_alert_stats"("p_now" timestamp with time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."coverage_by_country"("p_site_id" "uuid", "p_from" "date", "p_to" "date") RETURNS TABLE("country" "text", "purpose" "text", "decisions" bigint, "permitted" bigint, "refused" bigint, "missing" bigint, "gpc" bigint, "blocked" bigint, "enforced_drops" bigint)
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  SELECT d.country, d.purpose,
         sum(d.count)::bigint,
         coalesce(sum(d.count) FILTER (WHERE d.reason = 'allowed'), 0)::bigint,
         coalesce(sum(d.count) FILTER (WHERE d.reason IN ('consent_refused', 'opt_out')), 0)::bigint,
         coalesce(sum(d.count) FILTER (WHERE d.reason = 'consent_missing'), 0)::bigint,
         coalesce(sum(d.count) FILTER (WHERE d.reason = 'gpc'), 0)::bigint,
         coalesce(sum(d.count) FILTER (WHERE d.reason IN ('rule_blocked', 'customer_off')), 0)::bigint,
         coalesce(sum(d.count) FILTER (WHERE d.reason <> 'allowed' AND d.enforced), 0)::bigint
    FROM public.jurisdiction_decisions_daily d
   WHERE d.site_id = p_site_id AND d.day BETWEEN p_from AND p_to
   GROUP BY d.country, d.purpose;
$$;

ALTER FUNCTION "public"."coverage_by_country"("p_site_id" "uuid", "p_from" "date", "p_to" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."generate_geoheatmap_density"("p_site_id" "uuid", "p_date" "date") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  INSERT INTO geoheatmap_density (site_id, latitude, longitude, intensity, date, hour)
  SELECT
    p_site_id,
    latitude,
    longitude,
    LEAST(100, GREATEST(1, ROUND((unique_visitors / NULLIF(
      (SELECT MAX(unique_visitors) FROM geolocation_aggregates
       WHERE site_id = p_site_id AND date = p_date), 0)) * 100)::INT)),
    p_date,
    NULL
  FROM geolocation_aggregates
  WHERE site_id = p_site_id
    AND date = p_date
    AND latitude IS NOT NULL
    AND longitude IS NOT NULL
  ON CONFLICT (site_id, latitude, longitude, date, hour)
  DO UPDATE SET
    intensity = EXCLUDED.intensity,
    updated_at = NOW();
END;
$$;

ALTER FUNCTION "public"."generate_geoheatmap_density"("p_site_id" "uuid", "p_date" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."generate_tracking_id"() RETURNS "text"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  RETURN 'tk_' || replace(gen_random_uuid()::text, '-', '');
END;
$$;

ALTER FUNCTION "public"."generate_tracking_id"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_agent_conversions"("p_company_id" "uuid", "p_from" timestamp with time zone DEFAULT ("now"() - '30 days'::interval), "p_to" timestamp with time zone DEFAULT "now"()) RETURNS TABLE("agent_name" "text", "sessions_with_agent" bigint, "conversions" bigint, "conversion_rate" numeric)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  WITH agent_sessions AS (
    SELECT DISTINCT COALESCE(s.gen_ai_agent_name, 'unknown') AS agent_name, s.web_session_id
    FROM public.agent_spans s
    WHERE s.company_id = p_company_id
      AND p_company_id = (SELECT auth.uid())
      AND s.web_session_id IS NOT NULL
      AND s.start_time BETWEEN p_from AND p_to
  ),
  converted AS (
    SELECT DISTINCT e.session_id
    FROM public.tracking_events e
    WHERE e.company_id = p_company_id
      AND e.event_type = 'conversion'
      AND e.created_at BETWEEN p_from AND p_to
  )
  SELECT
    a.agent_name,
    COUNT(DISTINCT a.web_session_id)::BIGINT,
    COUNT(DISTINCT a.web_session_id) FILTER (WHERE a.web_session_id IN (SELECT session_id FROM converted))::BIGINT,
    ROUND(100.0 * COUNT(DISTINCT a.web_session_id) FILTER (WHERE a.web_session_id IN (SELECT session_id FROM converted))
      / NULLIF(COUNT(DISTINCT a.web_session_id), 0), 1)
  FROM agent_sessions a
  GROUP BY a.agent_name
  ORDER BY 3 DESC;
$$;

ALTER FUNCTION "public"."get_agent_conversions"("p_company_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_agent_overview"("p_company_id" "uuid", "p_from" timestamp with time zone DEFAULT ("now"() - '30 days'::interval), "p_to" timestamp with time zone DEFAULT "now"()) RETURNS TABLE("agent_name" "text", "total_tasks" bigint, "task_completion_rate" numeric, "first_pass_rate" numeric, "tool_success_rate" numeric, "p50_latency_ms" numeric, "p95_latency_ms" numeric, "escalation_rate" numeric, "total_input_tokens" bigint, "total_output_tokens" bigint, "estimated_cost_usd" numeric, "hallucination_flags" bigint, "last_active" timestamp with time zone)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT
    COALESCE(s.gen_ai_agent_name, 'unknown'),
    COUNT(*) FILTER (WHERE s.parent_span_id IS NULL),
    ROUND(100.0 * COUNT(*) FILTER (WHERE s.parent_span_id IS NULL AND s.status_code = 'OK') /
      NULLIF(COUNT(*) FILTER (WHERE s.parent_span_id IS NULL), 0), 1),
    ROUND(100.0 * COUNT(*) FILTER (WHERE s.parent_span_id IS NULL AND NOT s.had_retry) /
      NULLIF(COUNT(*) FILTER (WHERE s.parent_span_id IS NULL), 0), 1),
    ROUND(100.0 * COUNT(*) FILTER (WHERE s.gen_ai_operation_name = 'tool_call' AND s.status_code = 'OK') /
      NULLIF(COUNT(*) FILTER (WHERE s.gen_ai_operation_name = 'tool_call'), 0), 1),
    (PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY s.duration_ms)
      FILTER (WHERE s.parent_span_id IS NULL AND s.duration_ms IS NOT NULL))::NUMERIC,
    (PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY s.duration_ms)
      FILTER (WHERE s.parent_span_id IS NULL AND s.duration_ms IS NOT NULL))::NUMERIC,
    ROUND(100.0 * COUNT(*) FILTER (WHERE s.escalated AND s.parent_span_id IS NULL) /
      NULLIF(COUNT(*) FILTER (WHERE s.parent_span_id IS NULL), 0), 1),
    COALESCE(SUM(s.gen_ai_usage_input_tokens),  0)::BIGINT,
    COALESCE(SUM(s.gen_ai_usage_output_tokens), 0)::BIGINT,
    COALESCE(SUM(s.estimated_cost_usd), 0),
    COUNT(*) FILTER (WHERE s.has_hallucination_flag)::BIGINT,
    MAX(s.start_time)
  FROM public.agent_spans s
  WHERE s.company_id = p_company_id
    AND p_company_id = (SELECT auth.uid())
    AND s.start_time BETWEEN p_from AND p_to
  GROUP BY s.gen_ai_agent_name
  ORDER BY 2 DESC;
$$;

ALTER FUNCTION "public"."get_agent_overview"("p_company_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_agent_trace"("p_company_id" "uuid", "p_trace_id" "text") RETURNS TABLE("span_id" "text", "parent_span_id" "text", "span_name" "text", "gen_ai_operation_name" "text", "gen_ai_agent_name" "text", "gen_ai_request_model" "text", "tool_name" "text", "mcp_server" "text", "status_code" "text", "start_time" timestamp with time zone, "duration_ms" integer, "gen_ai_usage_input_tokens" integer, "gen_ai_usage_output_tokens" integer, "estimated_cost_usd" numeric, "had_retry" boolean, "escalated" boolean, "eval_score" numeric, "attributes" "jsonb")
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT
    s.span_id, s.parent_span_id, s.span_name, s.gen_ai_operation_name,
    s.gen_ai_agent_name, s.gen_ai_request_model, s.tool_name, s.mcp_server, s.status_code,
    s.start_time, s.duration_ms, s.gen_ai_usage_input_tokens, s.gen_ai_usage_output_tokens,
    s.estimated_cost_usd, s.had_retry, s.escalated, s.eval_score, s.attributes
  FROM public.agent_spans s
  WHERE s.company_id = p_company_id
    AND p_company_id = (SELECT auth.uid())
    AND s.trace_id = p_trace_id
  ORDER BY s.start_time;
$$;

ALTER FUNCTION "public"."get_agent_trace"("p_company_id" "uuid", "p_trace_id" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_aggregate_install_status"("p_site_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_on   boolean;
  v_at   timestamptz;
  v_last date;
BEGIN
  SELECT s.aggregate_measurement, s.aggregate_enabled_at INTO v_on, v_at
    FROM public.sites s WHERE s.id = p_site_id AND s.user_id = auth.uid();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  SELECT max(ap.day) INTO v_last FROM public.aggregate_pages_daily ap WHERE ap.site_id = p_site_id;
  RETURN jsonb_build_object(
    'enabled', v_on, 'enabled_at', v_at, 'last_hit_day', v_last,
    'missing', coalesce(v_on AND v_at <= now() - interval '24 hours'
                        AND (v_last IS NULL OR v_last < (v_at AT TIME ZONE 'UTC')::date), false));
END;
$$;

ALTER FUNCTION "public"."get_aggregate_install_status"("p_site_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_aggregate_summary"("p_site_id" "uuid", "p_from" "date", "p_to" "date") RETURNS "jsonb"
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  SELECT jsonb_build_object(
    'visitors', coalesce((SELECT sum(visitors) FROM public.aggregate_sources_daily
                          WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to), 0),
    'visits', coalesce((SELECT sum(visits) FROM public.aggregate_sources_daily
                        WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to), 0),
    'engaged_visits', coalesce((SELECT sum(engaged_visits) FROM public.aggregate_sources_daily
                                WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to), 0),
    'engagement_ms', coalesce((SELECT sum(engagement_ms) FROM public.aggregate_sources_daily
                               WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to), 0),
    'pageviews', coalesce((SELECT sum(pageviews) FROM public.aggregate_pages_daily
                           WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to), 0),
    'filtered_hits', coalesce((SELECT sum(hits) FROM public.aggregate_filtered_daily
                               WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to), 0),
    'days_with_data', (SELECT count(DISTINCT day) FROM public.aggregate_pages_daily
                       WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to),
    'top_sources', coalesce((SELECT jsonb_agg(s ORDER BY s.visits DESC) FROM (
        SELECT referrer_domain, utm_source, utm_medium, sum(visits)::int AS visits, sum(visitors)::int AS visitors,
               sum(engaged_visits)::int AS engaged_visits
        FROM public.aggregate_sources_daily
        WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to
        GROUP BY referrer_domain, utm_source, utm_medium ORDER BY 4 DESC LIMIT 10) s), '[]'::jsonb),
    'top_pages', coalesce((SELECT jsonb_agg(p ORDER BY p.pageviews DESC) FROM (
        SELECT path, sum(pageviews)::int AS pageviews, sum(entries)::int AS entries
        FROM public.aggregate_pages_daily
        WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to
        GROUP BY path ORDER BY 2 DESC LIMIT 10) p), '[]'::jsonb),
    'conversions', coalesce((SELECT jsonb_agg(c ORDER BY c.conversions DESC) FROM (
        SELECT goal_id, max(goal_name) AS goal_name, referrer_domain, utm_source, utm_medium,
               sum(conversions)::int AS conversions, sum(value) AS value
        FROM public.aggregate_conversions_daily
        WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to
        GROUP BY goal_id, referrer_domain, utm_source, utm_medium ORDER BY 6 DESC LIMIT 50) c), '[]'::jsonb),
    'conversions_by_goal', coalesce((SELECT jsonb_agg(g ORDER BY g.conversions DESC) FROM (
        SELECT goal_id, max(goal_name) AS goal_name, sum(conversions)::int AS conversions
        FROM public.aggregate_conversions_daily
        WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to
        GROUP BY goal_id) g), '[]'::jsonb)
  );
$$;

ALTER FUNCTION "public"."get_aggregate_summary"("p_site_id" "uuid", "p_from" "date", "p_to" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_ai_agent_funnel"("p_site_id" "uuid", "p_start_date" timestamp with time zone, "p_end_date" timestamp with time zone) RETURNS TABLE("page_type" "text", "sessions_count" bigint, "drop_off_rate" numeric)
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  WITH page_type_stats AS (
    SELECT
      js.page_type,
      COUNT(DISTINCT js.session_id) as sessions_count,
      ROW_NUMBER() OVER (ORDER BY
        CASE js.page_type
          WHEN 'landing' THEN 1
          WHEN 'category' THEN 2
          WHEN 'product' THEN 3
          WHEN 'checkout' THEN 4
          WHEN 'conversion' THEN 5
          ELSE 6
        END
      ) as step_order
    FROM public.ai_agent_journey_steps js
    JOIN public.ai_agent_sessions s ON js.session_id = s.id
    WHERE s.site_id = p_site_id
      AND s.started_at >= p_start_date
      AND s.started_at <= p_end_date
      AND EXISTS (SELECT 1 FROM public.sites o WHERE o.id = p_site_id AND o.user_id = auth.uid())
    GROUP BY js.page_type
  )
  SELECT
    page_type,
    sessions_count,
    ROUND(
      CASE
        WHEN LAG(sessions_count) OVER (ORDER BY step_order) IS NULL THEN 0
        ELSE (1 - sessions_count::NUMERIC / LAG(sessions_count) OVER (ORDER BY step_order)) * 100
      END,
      1
    ) as drop_off_rate
  FROM page_type_stats
  ORDER BY step_order;
$$;

ALTER FUNCTION "public"."get_ai_agent_funnel"("p_site_id" "uuid", "p_start_date" timestamp with time zone, "p_end_date" timestamp with time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_ai_bot_source_breakdown"("p_site_id" "uuid", "p_days" integer DEFAULT 7) RETURNS "jsonb"
    LANGUAGE "sql" STABLE
    SET "search_path" TO 'public'
    AS $$
  SELECT jsonb_build_object(
    'js_tag',      count(*) FILTER (WHERE source = 'js_tag'),
    'server_log',  count(*) FILTER (WHERE source = 'server_log'),
    'robots_txt',  count(*) FILTER (WHERE server_signal = 'robots_txt'),
    'llms_txt',    count(*) FILTER (WHERE server_signal = 'llms_txt'),
    'honeypot',    count(*) FILTER (WHERE server_signal = 'honeypot'),
    'last_server_hit', max(detected_at) FILTER (WHERE source = 'server_log')
  )
  FROM ai_bot_traffic
  WHERE site_id = p_site_id AND detected_at >= now() - (p_days || ' days')::interval;
$$;

ALTER FUNCTION "public"."get_ai_bot_source_breakdown"("p_site_id" "uuid", "p_days" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_ai_bot_tracking"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
DECLARE
  v_start           timestamptz;
  v_end             timestamptz;
  v_like            text := CASE WHEN p_path IS NULL THEN NULL ELSE public.path_like_prefix(p_path) END;
  total             bigint;
  citation_requests bigint;
  training          bigint;
  bot_breakdown     jsonb;
  daily             jsonb;
  top_urls          jsonb;
  -- mirrors ASSET_URL_RE in useAIBotTracking.tsx
  asset_re constant text := '(?i)\.(css|js|mjs|png|jpg|jpeg|gif|webp|svg|ico|woff2?|ttf|eot|otf|json|xml|txt|pdf|map)(\?|$)';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;
  v_start := p_from::timestamp AT TIME ZONE 'UTC';
  v_end   := (p_to + 1)::timestamp AT TIME ZONE 'UTC';

  SELECT count(*),
         count(*) FILTER (WHERE t.request_type = 'training'),
         count(*) FILTER (WHERE t.request_type = 'citation' AND t.bot_category = 'citation')
    INTO total, training, citation_requests
    FROM public.ai_bot_traffic t
    WHERE t.site_id = p_site_id AND t.detected_at >= v_start AND t.detected_at < v_end
      AND (v_like IS NULL OR regexp_replace(coalesce(t.url, ''), '^https?://[^/]+', '') LIKE v_like);

  SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY b.count DESC), '[]'::jsonb) INTO bot_breakdown
  FROM (
    SELECT
      coalesce(t.bot_name, t.bot_type) AS name,
      count(*)                         AS count,
      (array_agg(t.request_type ORDER BY t.detected_at DESC))[1] AS category,
      CASE WHEN total > 0 THEN count(*)::float * 100 / total ELSE 0 END AS percentage
    FROM public.ai_bot_traffic t
    WHERE t.site_id = p_site_id AND t.detected_at >= v_start AND t.detected_at < v_end
      AND (v_like IS NULL OR regexp_replace(coalesce(t.url, ''), '^https?://[^/]+', '') LIKE v_like)
    GROUP BY coalesce(t.bot_name, t.bot_type)
  ) b;

  SELECT coalesce(jsonb_agg(to_jsonb(d) ORDER BY d.date), '[]'::jsonb) INTO daily
  FROM (
    SELECT to_char(t.detected_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS date, count(*) AS traffic
    FROM public.ai_bot_traffic t
    WHERE t.site_id = p_site_id AND t.detected_at >= v_start AND t.detected_at < v_end
      AND (v_like IS NULL OR regexp_replace(coalesce(t.url, ''), '^https?://[^/]+', '') LIKE v_like)
    GROUP BY 1
  ) d;

  SELECT coalesce(jsonb_agg(to_jsonb(u) ORDER BY u.visits DESC), '[]'::jsonb) INTO top_urls
  FROM (
    SELECT t.url, count(*) AS visits
    FROM public.ai_bot_traffic t
    WHERE t.site_id = p_site_id AND t.detected_at >= v_start AND t.detected_at < v_end
      AND t.url IS NOT NULL AND t.url !~ asset_re
      AND (v_like IS NULL OR regexp_replace(t.url, '^https?://[^/]+', '') LIKE v_like)
    GROUP BY t.url
    ORDER BY count(*) DESC
    LIMIT 10
  ) u;

  RETURN jsonb_build_object(
    'totalTraffic',     total,
    'citationRequests', citation_requests,
    'trainingCrawlers', training,
    'botBreakdown',     bot_breakdown,
    'dailyTrend',       daily,
    'topUrls',          top_urls
  );
END;
$_$;

ALTER FUNCTION "public"."get_ai_bot_tracking"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_ai_influence"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_window_days" integer DEFAULT 14) RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_aggregate boolean;
  v_brand     text[];
  v_result    jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;
  IF p_window_days IS NULL OR p_window_days < 1 OR p_window_days > 90 THEN
    RAISE EXCEPTION 'invalid window' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(s.aggregate_measurement, false) INTO v_aggregate FROM public.sites s WHERE s.id = p_site_id;

  -- Same brand terms as GSCVisibilitySection: the active Search Console credential's brand_keywords.
  SELECT array_remove(array_agg(DISTINCT lower(btrim(t))), '') INTO v_brand
  FROM public.site_google_credentials c, unnest(string_to_array(c.brand_keywords, ',')) t
  WHERE c.site_id = p_site_id AND c.is_active AND c.brand_keywords IS NOT NULL;
  IF v_brand = '{}' THEN v_brand := NULL; END IF;

  WITH fetches AS (
    -- Training crawlers are left out: they have no referral value.
    SELECT b.detected_at, (b.detected_at AT TIME ZONE 'UTC')::date AS day, b.request_type, coalesce(b.bot_type, 'other') AS bot_type,
           public.url_path_key(b.url) AS path
    FROM public.ai_bot_traffic b
    WHERE b.site_id = p_site_id AND b.request_type IN ('agentic', 'citation')
      AND b.detected_at >= p_from - p_window_days AND b.detected_at < p_to + 1
  ),
  in_range AS (SELECT * FROM fetches WHERE day BETWEEN p_from AND p_to),
  referrals AS (
    -- aggregate_sources_daily counts every visit when aggregate measurement is on; never add sessions on top of it.
    SELECT a.day, sum(a.visits)::bigint AS visits
    FROM public.aggregate_sources_daily a
    WHERE v_aggregate AND a.site_id = p_site_id AND a.day BETWEEN p_from AND p_to
      AND public.is_ai_assistant_referral(a.referrer_domain, a.utm_source)
    GROUP BY a.day
    UNION ALL
    SELECT (t.started_at AT TIME ZONE 'UTC')::date, count(*)::bigint
    FROM public.tracking_sessions t
    WHERE NOT v_aggregate AND t.site_id = p_site_id AND t.started_at >= p_from AND t.started_at < p_to + 1
      AND public.is_ai_assistant_referral(substring(t.referrer from '^[a-z]+://([^/:?#]+)'), t.utm_source)
    GROUP BY 1
  ),
  conversions AS (
    SELECT ce.created_at, public.url_path_key(pv.url) AS path
    FROM public.conversion_events ce
    LEFT JOIN public.page_views pv ON pv.id = ce.page_view_id
    WHERE ce.site_id = p_site_id AND ce.created_at >= p_from AND ce.created_at < p_to + 1
  ),
  days AS (SELECT d::date AS day FROM generate_series(p_from, p_to, interval '1 day') d)
  SELECT jsonb_build_object(
    'aggregate', v_aggregate,
    'windowDays', p_window_days,
    'daily', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'day', d.day,
        'agentic', (SELECT count(*) FROM in_range f WHERE f.day = d.day AND f.request_type = 'agentic'),
        'citation', (SELECT count(*) FROM in_range f WHERE f.day = d.day AND f.request_type = 'citation'),
        'referrals', coalesce((SELECT sum(r.visits) FROM referrals r WHERE r.day = d.day), 0)
      ) ORDER BY d.day), '[]'::jsonb)
      FROM days d),
    'assistants', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('botType', x.bot_type, 'agentic', x.agentic, 'citation', x.citation)
        ORDER BY x.agentic + x.citation DESC, x.bot_type), '[]'::jsonb)
      FROM (SELECT bot_type, count(*) FILTER (WHERE request_type = 'agentic') AS agentic,
                   count(*) FILTER (WHERE request_type = 'citation') AS citation
            FROM in_range GROUP BY bot_type) x),
    'pages', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('path', x.path, 'agentic', x.agentic, 'citation', x.citation,
        'conversions', (SELECT count(*) FROM conversions c WHERE c.path = x.path))
        ORDER BY x.agentic + x.citation DESC, x.path), '[]'::jsonb)
      FROM (SELECT path, count(*) FILTER (WHERE request_type = 'agentic') AS agentic,
                   count(*) FILTER (WHERE request_type = 'citation') AS citation
            FROM in_range GROUP BY path ORDER BY count(*) DESC, path LIMIT 20) x),
    'conversions', jsonb_build_object(
      'total', (SELECT count(*) FROM conversions),
      'onAiReadPages', (SELECT count(*) FROM conversions c WHERE EXISTS (
        SELECT 1 FROM fetches f WHERE f.path = c.path
          AND f.detected_at <= c.created_at AND f.detected_at > c.created_at - make_interval(days => p_window_days)))),
    'brand', CASE WHEN v_brand IS NULL THEN NULL ELSE (
      SELECT coalesce(jsonb_agg(jsonb_build_object('periodStart', x.period_start, 'periodEnd', x.period_end,
        'brandClicks', x.brand_clicks, 'brandImpressions', x.brand_impr,
        'otherClicks', x.other_clicks, 'otherImpressions', x.other_impr) ORDER BY x.period_start), '[]'::jsonb)
      FROM (
        SELECT g.period_start, g.period_end,
          coalesce(sum(g.clicks) FILTER (WHERE m.is_brand), 0) AS brand_clicks, coalesce(sum(g.impressions) FILTER (WHERE m.is_brand), 0) AS brand_impr,
          coalesce(sum(g.clicks) FILTER (WHERE NOT m.is_brand), 0) AS other_clicks, coalesce(sum(g.impressions) FILTER (WHERE NOT m.is_brand), 0) AS other_impr
        FROM public.gsc_data g
        CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM unnest(v_brand) t WHERE strpos(lower(g.value), t) > 0) AS is_brand) m
        WHERE g.site_id = p_site_id AND g.dimension = 'query' AND g.period_end >= p_from AND g.period_start <= p_to
        GROUP BY g.period_start, g.period_end) x)
    END
  ) INTO v_result;

  RETURN v_result;
END;
$$;

ALTER FUNCTION "public"."get_ai_influence"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_window_days" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_ai_referrals_aggregate"("p_site_id" "uuid", "p_from" "date", "p_to" "date") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $$
DECLARE
  v_aggregate boolean;
  v_platforms jsonb;
  v_daily     jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(s.aggregate_measurement, false) INTO v_aggregate FROM public.sites s WHERE s.id = p_site_id;
  IF NOT v_aggregate THEN
    RETURN jsonb_build_object('enabled', false, 'platforms', '[]'::jsonb, 'daily', '[]'::jsonb);
  END IF;

  WITH a AS (
    SELECT asd.day, public.ai_assistant_platform(asd.referrer_domain, asd.utm_source) AS platform,
           asd.visits, asd.visitors, asd.engaged_visits
    FROM public.aggregate_sources_daily asd
    WHERE asd.site_id = p_site_id AND asd.day BETWEEN p_from AND p_to
  ),
  ap AS (
    SELECT platform, sum(visits)::bigint AS visits, sum(visitors)::bigint AS visitors,
           sum(engaged_visits)::bigint AS engaged_visits
    FROM a WHERE platform IS NOT NULL GROUP BY platform
  ),
  ac AS (
    SELECT public.ai_assistant_platform(acd.referrer_domain, acd.utm_source) AS platform,
           sum(acd.conversions)::bigint AS conversions
    FROM public.aggregate_conversions_daily acd
    WHERE acd.site_id = p_site_id AND acd.day BETWEEN p_from AND p_to
      AND public.ai_assistant_platform(acd.referrer_domain, acd.utm_source) IS NOT NULL
    GROUP BY 1
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'platform', coalesce(ap.platform, ac.platform),
           'visits', coalesce(ap.visits, 0), 'visitors', coalesce(ap.visitors, 0),
           'engaged_visits', coalesce(ap.engaged_visits, 0), 'conversions', coalesce(ac.conversions, 0))
         ORDER BY coalesce(ap.visits, 0) DESC, coalesce(ap.platform, ac.platform)), '[]'::jsonb)
    INTO v_platforms
  FROM ap FULL JOIN ac ON ac.platform = ap.platform;

  SELECT coalesce(jsonb_agg(jsonb_build_object('day', d.day, 'visits', d.visits) ORDER BY d.day), '[]'::jsonb)
    INTO v_daily
  FROM (
    SELECT asd.day, sum(asd.visits)::bigint AS visits
    FROM public.aggregate_sources_daily asd
    WHERE asd.site_id = p_site_id AND asd.day BETWEEN p_from AND p_to
      AND public.is_ai_assistant_referral(asd.referrer_domain, asd.utm_source)
    GROUP BY asd.day
  ) d;

  RETURN jsonb_build_object('enabled', true, 'platforms', v_platforms, 'daily', v_daily);
END;
$$;

ALTER FUNCTION "public"."get_ai_referrals_aggregate"("p_site_id" "uuid", "p_from" "date", "p_to" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_ai_search_summary"("p_site_id" "uuid", "p_start_date" timestamp with time zone, "p_end_date" timestamp with time zone) RETURNS TABLE("ai_platform" "text", "total_sessions" bigint, "total_pageviews" bigint, "total_conversions" bigint, "avg_session_duration" numeric, "bounce_rate" numeric)
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT
    ai_platform,
    COUNT(DISTINCT session_id) as total_sessions,
    SUM(pages_viewed) as total_pageviews,
    SUM(conversions) as total_conversions,
    ROUND(AVG(session_duration), 2) as avg_session_duration,
    ROUND(
      (COUNT(*) FILTER (WHERE bounce = true)::numeric / NULLIF(COUNT(*), 0)) * 100,
      2
    ) as bounce_rate
  FROM public.ai_search_traffic
  WHERE site_id = p_site_id
    AND landed_at >= p_start_date
    AND landed_at <= p_end_date
  GROUP BY ai_platform
  ORDER BY total_sessions DESC;
$$;

ALTER FUNCTION "public"."get_ai_search_summary"("p_site_id" "uuid", "p_start_date" timestamp with time zone, "p_end_date" timestamp with time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_analytics_summary"("p_site_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone, "p_path" "text" DEFAULT NULL::"text", "p_segment" "jsonb" DEFAULT NULL::"jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_result jsonb;
BEGIN
  -- Ownership guard: caller must own the site (same check as the sites RLS policies).
  IF NOT EXISTS (
    SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()
  ) THEN
    RETURN '{}'::jsonb;
  END IF;

  SELECT jsonb_build_object(
    'total_page_views',       pv.total,
    'total_sessions',         s.total,
    'engaged_sessions',       s.engaged,
    'avg_session_duration',   COALESCE(s.avg_duration, 0),
    'avg_engagement_time',    COALESCE(s.avg_engaged_duration, 0),
    'top_pages',              pv.top_pages,
    'device_breakdown',       s.device_breakdown
  )
  INTO v_result
  FROM (
    SELECT
      COALESCE(SUM(cnt), 0)                                              AS total,
      jsonb_agg(
        jsonb_build_object('url', url, 'views', cnt) ORDER BY cnt DESC
      ) FILTER (WHERE rn <= 10)                                        AS top_pages
    FROM (
      SELECT
        url,
        COUNT(*) AS cnt,
        ROW_NUMBER() OVER (ORDER BY COUNT(*) DESC) AS rn
      FROM public.page_views
      WHERE site_id = p_site_id
        AND viewed_at BETWEEN p_from AND p_to
        AND url NOT LIKE '%wp-admin%'
        AND url NOT LIKE '%wp-login%'
        AND url NOT LIKE '%elementor-preview%'
        AND url NOT LIKE '%elementor=%'
        AND url NOT LIKE '%preview=true%'
        AND (p_path IS NULL OR regexp_replace(url, '^https?://[^/]+', '') LIKE public.path_like_prefix(p_path))
        AND (p_segment IS NULL OR EXISTS (
          SELECT 1 FROM public.tracking_sessions ts
          WHERE ts.id = page_views.session_id AND public.session_matches_filters(ts, NULL, p_segment)))
      GROUP BY url
    ) sub
  ) pv,
  (
    SELECT
      COUNT(*)                                                                       AS total,
      COUNT(*) FILTER (
        WHERE duration_seconds > 10 OR page_views > 1
      )                                                                              AS engaged,
      AVG(duration_seconds)                                                          AS avg_duration,
      AVG(duration_seconds) FILTER (
        WHERE duration_seconds > 10 OR page_views > 1
      )                                                                              AS avg_engaged_duration,
      jsonb_object_agg(
        COALESCE(device_type, 'unknown'),
        cnt
      )                                                                              AS device_breakdown
    FROM (
      SELECT device_type, duration_seconds, page_views,
             COUNT(*) OVER (PARTITION BY COALESCE(device_type, 'unknown')) AS cnt
      FROM public.tracking_sessions ts
      WHERE ts.site_id = p_site_id
        AND ts.started_at BETWEEN p_from AND p_to
        AND ((p_path IS NULL AND p_segment IS NULL) OR public.session_matches_filters(ts, p_path, p_segment))
    ) sub
  ) s;

  RETURN COALESCE(v_result, '{}'::jsonb);
END;
$$;

ALTER FUNCTION "public"."get_analytics_summary"("p_site_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone, "p_path" "text", "p_segment" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_attribution_gap"("p_site_id" "uuid", "p_days" integer DEFAULT 30) RETURNS TABLE("cortiq_conversions" bigint, "hubspot_mqls" bigint, "pending_upload" bigint, "uploaded" bigint, "classified_count" bigint, "unclassified_count" bigint)
    LANGUAGE "sql" STABLE
    SET "search_path" TO 'public'
    AS $$
  SELECT
    count(*),
    count(*) FILTER (WHERE lead_quality IN ('Priority','Qualified')),
    count(*) FILTER (WHERE upload_status = 'pending'),
    count(*) FILTER (WHERE upload_status = 'uploaded'),
    count(*) FILTER (WHERE lead_quality IS NOT NULL),
    count(*) FILTER (WHERE lead_quality IS NULL)
  FROM conversion_events
  WHERE site_id = p_site_id
    AND created_at >= now() - (p_days || ' days')::interval;
$$;

ALTER FUNCTION "public"."get_attribution_gap"("p_site_id" "uuid", "p_days" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_attribution_gap"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text" DEFAULT NULL::"text", "p_segment" "jsonb" DEFAULT NULL::"jsonb") RETURNS TABLE("cortiq_conversions" bigint, "hubspot_mqls" bigint, "pending_upload" bigint, "uploaded" bigint, "classified_count" bigint, "unclassified_count" bigint)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT
    count(*)::bigint,
    count(*) FILTER (WHERE ce.lead_quality IN ('Priority', 'Qualified'))::bigint,
    count(*) FILTER (WHERE ce.upload_status = 'pending')::bigint,
    count(*) FILTER (WHERE ce.upload_status = 'uploaded')::bigint,
    count(*) FILTER (WHERE ce.lead_quality IS NOT NULL)::bigint,
    count(*) FILTER (WHERE ce.lead_quality IS NULL)::bigint
  FROM public.conversion_events ce
  WHERE ce.site_id = p_site_id
    AND ce.created_at >= p_from AND ce.created_at < p_to + 1
    AND ((p_path IS NULL AND p_segment IS NULL) OR EXISTS (
      SELECT 1 FROM public.tracking_sessions ts
      WHERE ts.id = ce.session_id AND public.session_matches_filters(ts, p_path, p_segment)));
END;
$$;

ALTER FUNCTION "public"."get_attribution_gap"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_bot_overview"("p_company_id" "uuid", "p_from" timestamp with time zone DEFAULT ("now"() - '30 days'::interval), "p_to" timestamp with time zone DEFAULT "now"()) RETURNS TABLE("bot_name" "text", "bot_category" "text", "total_requests" bigint, "last_seen" timestamp with time zone, "top_countries" "jsonb", "top_pages" "jsonb", "avg_confidence" numeric)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
#variable_conflict use_column
BEGIN
  IF NOT (p_company_id = auth.uid()
          OR EXISTS (SELECT 1 FROM public.sites WHERE id = p_company_id AND user_id = auth.uid())) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    d.bot_name,
    MAX(d.bot_category),
    COUNT(*)::BIGINT                                           AS total_requests,
    MAX(d.detected_at)                                        AS last_seen,
    COALESCE(
      jsonb_agg(
        DISTINCT jsonb_build_object('country', d.country, 'count', country_counts.cnt)
        ORDER BY jsonb_build_object('country', d.country, 'count', country_counts.cnt) DESC
      ) FILTER (WHERE d.country IS NOT NULL),
      '[]'::jsonb
    )                                                          AS top_countries,
    COALESCE(
      (SELECT jsonb_agg(r)
       FROM (
         SELECT jsonb_build_object('url', page_url, 'count', COUNT(*)) AS r
         FROM public.bot_detections bd2
         WHERE bd2.company_id = p_company_id
           AND bd2.bot_name   = d.bot_name
           AND bd2.detected_at BETWEEN p_from AND p_to
           AND bd2.page_url IS NOT NULL
         GROUP BY page_url
         ORDER BY COUNT(*) DESC
         LIMIT 5
       ) sub),
      '[]'::jsonb
    )                                                          AS top_pages,
    ROUND(AVG(d.confidence)::NUMERIC, 2)                      AS avg_confidence
  FROM public.bot_detections d
  LEFT JOIN (
    SELECT bot_name AS bn, country, COUNT(*) AS cnt
    FROM public.bot_detections
    WHERE company_id = p_company_id
      AND detected_at BETWEEN p_from AND p_to
      AND country IS NOT NULL
    GROUP BY bot_name, country
  ) country_counts ON country_counts.bn = d.bot_name
                   AND country_counts.country = d.country
  WHERE d.company_id = p_company_id
    AND d.detected_at BETWEEN p_from AND p_to
  GROUP BY d.bot_name
  ORDER BY total_requests DESC;
END;
$$;

ALTER FUNCTION "public"."get_bot_overview"("p_company_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone) OWNER TO "postgres";

COMMENT ON FUNCTION "public"."get_bot_overview"("p_company_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone) IS 'Aggregated bot overview for the dashboard. Reads from bot_detections — returns no raw IPs or User-Agents.';

CREATE OR REPLACE FUNCTION "public"."get_campaign_breakdown"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text" DEFAULT NULL::"text", "p_segment" "jsonb" DEFAULT NULL::"jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH sess AS (
    SELECT ts.id, lower(ts.utm_source) AS src, lower(ts.utm_medium) AS med, ts.utm_campaign AS camp,
           coalesce(ts.page_views, 0) AS pv
    FROM public.tracking_sessions ts
    WHERE ts.site_id = p_site_id
      AND ts.started_at >= p_from AND ts.started_at < p_to + 1
      AND ((p_path IS NULL AND p_segment IS NULL) OR public.session_matches_filters(ts, p_path, p_segment))
  ),
  conv AS (
    SELECT DISTINCT ce.session_id
    FROM public.conversion_events ce
    WHERE ce.site_id = p_site_id
      AND ce.created_at >= p_from AND ce.created_at < p_to + 1
  ),
  agg AS (
    SELECT s.src, s.med, s.camp, count(*) AS sessions, sum(s.pv) AS page_views, count(c.session_id) AS conversions
    FROM sess s
    LEFT JOIN conv c ON c.session_id = s.id
    WHERE s.src IS NOT NULL OR s.med IS NOT NULL OR s.camp IS NOT NULL
    GROUP BY s.src, s.med, s.camp
  )
  SELECT jsonb_build_object(
    'total_sessions',  (SELECT count(*) FROM sess),
    'tagged_sessions', (SELECT coalesce(sum(sessions), 0) FROM agg),
    'campaigns', coalesce((SELECT jsonb_agg(jsonb_build_object(
                   'utm_source',   src,
                   'utm_medium',   med,
                   'utm_campaign', camp,
                   'sessions',     sessions,
                   'page_views',   page_views,
                   'conversions',  conversions
                 ) ORDER BY sessions DESC, src, med, camp) FROM agg), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

ALTER FUNCTION "public"."get_campaign_breakdown"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_click_fraud_signals"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_tz" "text" DEFAULT 'UTC'::"text", "p_click_campaigns" "jsonb" DEFAULT NULL::"jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;
  p_tz := coalesce(NULLIF(p_tz, ''), 'UTC');
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = p_tz) THEN
    RAISE EXCEPTION 'invalid time zone' USING ERRCODE = '22023';
  END IF;
  IF p_click_campaigns IS NOT NULL AND (
       jsonb_typeof(p_click_campaigns) <> 'object'
       OR (SELECT count(*) FROM jsonb_object_keys(p_click_campaigns)) > 50000) THEN
    RAISE EXCEPTION 'invalid click campaign map' USING ERRCODE = '22023';
  END IF;
  p_click_campaigns := coalesce(p_click_campaigns, '{}'::jsonb);

  WITH sess AS (
    SELECT ts.id, ts.session_id, ts.started_at, ts.page_views, ts.device_type,
           NULLIF(upper(ts.country_code), '') AS country,
           lower(coalesce(ts.utm_medium, '')) AS medium,
           coalesce(NULLIF(ts.utm_source, ''), '(not set)') AS source,
           coalesce(NULLIF(ts.utm_campaign, ''), '(not set)') AS campaign,
           NULLIF(coalesce(NULLIF(ts.utm_content, ''), ts.utm_term), '') AS placement,
           lp.url AS landing_url
    FROM public.tracking_sessions ts
    LEFT JOIN LATERAL (
      SELECT pv.url FROM public.page_views pv WHERE pv.session_id = ts.id ORDER BY pv.viewed_at LIMIT 1
    ) lp ON true
    WHERE ts.site_id = p_site_id
      AND ts.started_at >= (p_from::timestamp AT TIME ZONE p_tz)
      AND ts.started_at <  ((p_to + 1)::timestamp AT TIME ZONE p_tz)
  ),
  paid0 AS (
    SELECT s.*,
           public._url_param(s.landing_url, 'gclid') AS gclid,
           coalesce(public._url_param(s.landing_url, 'gclid'), public._url_param(s.landing_url, 'gbraid'),
                    public._url_param(s.landing_url, 'wbraid'), public._url_param(s.landing_url, 'msclkid')) AS click_id,
           (s.started_at AT TIME ZONE p_tz)::date AS day,
           date_trunc('hour', s.started_at) + floor(extract(minute FROM s.started_at) / 10) * interval '10 minutes' AS bucket
    FROM sess s
    WHERE s.medium IN ('cpc', 'ppc', 'paid', 'paid-social', 'paid_social', 'display', 'paid_search', 'paidsearch')
       OR s.landing_url ~* '[?&](gclid|gbraid|wbraid|msclkid)='
  ),
  -- gclid -> Ads campaign id (click_view, passed in by the Edge Function) wins over utm_campaign,
  -- so sessions match their campaign without utm tags. gbraid/wbraid are not in click_view.
  paid AS (
    SELECT p0.id, p0.session_id, p0.started_at, p0.page_views, p0.device_type, p0.country, p0.medium,
           p0.source, p0.placement, p0.landing_url, p0.click_id, p0.day, p0.bucket,
           coalesce(p_click_campaigns ->> p0.gclid, p0.campaign) AS campaign,
           (p0.gclid IS NOT NULL AND p_click_campaigns ? p0.gclid) AS matched_by_click
    FROM paid0 p0
  ),
  reuse AS (
    SELECT click_id, count(DISTINCT session_id) AS n
    FROM paid WHERE click_id IS NOT NULL
    GROUP BY click_id
  ),
  buckets AS (
    SELECT campaign, bucket, count(*) AS n FROM paid GROUP BY campaign, bucket
  ),
  bucket_norm AS (
    SELECT campaign, avg(n) AS avg_n FROM buckets GROUP BY campaign
  ),
  campaign_day AS (
    SELECT campaign, day, count(*) AS n FROM paid GROUP BY campaign, day
  ),
  flagged AS (
    SELECT p.day, p.campaign, p.matched_by_click, p.source, p.placement, p.country, p.device_type, p.started_at,
           (p.click_id IS NOT NULL) AS has_click_id,
           (p.source ILIKE '%google%' OR p.landing_url ~* '[?&](gclid|gbraid|wbraid)=') AS is_google,
           coalesce(r.n, 0) > 1 AS reused_click,
           (b.n >= 5 AND (b.n >= 4 * bn.avg_n OR b.n >= 0.25 * cd.n)) AS burst,
           EXISTS (SELECT 1 FROM public.ai_bot_traffic bt WHERE bt.site_id = p_site_id AND bt.session_id = p.session_id) AS bot,
           EXISTS (SELECT 1 FROM public.conversion_events ce WHERE ce.session_id = p.id) AS converted,
           (coalesce(p.page_views, 1) <= 1
             AND NOT EXISTS (SELECT 1 FROM public.tracking_events te
                             WHERE te.session_id = p.session_id
                               AND te.event_type IN ('content', 'click', 'form_session', 'conversion', 'submission'))) AS single_view_no_action
    FROM paid p
    LEFT JOIN reuse r ON r.click_id = p.click_id
    JOIN buckets b ON b.campaign = p.campaign AND b.bucket = p.bucket
    JOIN bucket_norm bn ON bn.campaign = p.campaign
    JOIN campaign_day cd ON cd.campaign = p.campaign AND cd.day = p.day
  ),
  f AS (
    SELECT *, (single_view_no_action AND NOT converted) AS zero_engagement FROM flagged
  )
  SELECT jsonb_build_object(
    'from', p_from,
    'to', p_to,
    'paid_sessions', (SELECT count(*) FROM f),
    'totals', (SELECT jsonb_build_object(
        'paid_sessions', count(*),
        'google_sessions', count(*) FILTER (WHERE is_google),
        'with_click_id', count(*) FILTER (WHERE has_click_id),
        'bot_sessions', count(*) FILTER (WHERE bot),
        'reused_click_sessions', count(*) FILTER (WHERE reused_click),
        'burst_sessions', count(*) FILTER (WHERE burst),
        'zero_engagement_sessions', count(*) FILTER (WHERE zero_engagement),
        'conversions', count(*) FILTER (WHERE converted),
        'matched_by_click', count(*) FILTER (WHERE matched_by_click)) FROM f),
    'days', coalesce((SELECT jsonb_agg(d ORDER BY d->>'date') FROM (
        SELECT jsonb_build_object(
          'date', day,
          'paid_sessions', count(*),
          'google_sessions', count(*) FILTER (WHERE is_google),
          'bot_sessions', count(*) FILTER (WHERE bot),
          'reused_click_sessions', count(*) FILTER (WHERE reused_click),
          'burst_sessions', count(*) FILTER (WHERE burst),
          'zero_engagement_sessions', count(*) FILTER (WHERE zero_engagement),
          'conversions', count(*) FILTER (WHERE converted)) AS d
        FROM f GROUP BY day) x), '[]'::jsonb),
    'campaigns', coalesce((SELECT jsonb_agg(c ORDER BY (c->>'paid_sessions')::int DESC) FROM (
        SELECT jsonb_build_object(
          'campaign', campaign,
          'sources', (SELECT jsonb_agg(DISTINCT f2.source) FROM f f2 WHERE f2.campaign = f.campaign),
          'paid_sessions', count(*),
          'google_sessions', count(*) FILTER (WHERE is_google),
          'bot_sessions', count(*) FILTER (WHERE bot),
          'reused_click_sessions', count(*) FILTER (WHERE reused_click),
          'burst_sessions', count(*) FILTER (WHERE burst),
          'zero_engagement_sessions', count(*) FILTER (WHERE zero_engagement),
          'conversions', count(*) FILTER (WHERE converted),
          'countries', (SELECT coalesce(jsonb_object_agg(cc.country, cc.n), '{}'::jsonb) FROM (
              SELECT f3.country, count(*) AS n FROM f f3
              WHERE f3.campaign = f.campaign AND f3.country IS NOT NULL
              GROUP BY f3.country) cc)) AS c
        FROM f GROUP BY campaign
        ORDER BY count(*) DESC LIMIT 100) y), '[]'::jsonb),
    'placements', coalesce((SELECT jsonb_agg(pl ORDER BY (pl->>'paid_sessions')::int DESC) FROM (
        SELECT jsonb_build_object(
          'campaign', campaign,
          'placement', placement,
          'paid_sessions', count(*),
          'bot_sessions', count(*) FILTER (WHERE bot),
          'reused_click_sessions', count(*) FILTER (WHERE reused_click),
          'burst_sessions', count(*) FILTER (WHERE burst),
          'zero_engagement_sessions', count(*) FILTER (WHERE zero_engagement),
          'conversions', count(*) FILTER (WHERE converted)) AS pl
        FROM f WHERE placement IS NOT NULL
        GROUP BY campaign, placement
        ORDER BY count(*) DESC LIMIT 100) z), '[]'::jsonb),
    'timezone', p_tz,
    'hours', coalesce((SELECT jsonb_agg(jsonb_build_object('hour', h, 'sessions', n) ORDER BY h) FROM (
        SELECT extract(hour FROM started_at AT TIME ZONE p_tz)::int AS h, count(*) AS n FROM f GROUP BY 1) hh), '[]'::jsonb),
    'devices', (SELECT coalesce(jsonb_object_agg(dv.device, dv.n), '{}'::jsonb) FROM (
        SELECT coalesce(device_type, 'unknown') AS device, count(*) AS n FROM f GROUP BY 1) dv)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

ALTER FUNCTION "public"."get_click_fraud_signals"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_tz" "text", "p_click_campaigns" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_cloudflare_traffic_summary"("p_site_id" "uuid", "p_days" integer DEFAULT 7) RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_since  timestamptz;
  v_result jsonb;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()
  ) THEN
    RETURN '{}'::jsonb;
  END IF;

  v_since := now() - make_interval(days => LEAST(GREATEST(COALESCE(p_days, 7), 1), 365));

  WITH counts AS (
    SELECT visitor_type, COUNT(*) AS n
    FROM public.cloudflare_traffic
    WHERE site_id = p_site_id AND is_asset = false AND created_at > v_since
    GROUP BY visitor_type
  ),
  top_bots AS (
    SELECT bot_name, COUNT(*) AS n
    FROM public.cloudflare_traffic
    WHERE site_id = p_site_id AND is_asset = false AND bot_name IS NOT NULL AND created_at > v_since
    GROUP BY bot_name
    ORDER BY n DESC
    LIMIT 10
  ),
  top_countries AS (
    SELECT country, COUNT(*) AS n
    FROM public.cloudflare_traffic
    WHERE site_id = p_site_id AND is_asset = false AND country IS NOT NULL AND created_at > v_since
    GROUP BY country
    ORDER BY n DESC
    LIMIT 10
  )
  SELECT jsonb_build_object(
    'total',         (SELECT COALESCE(SUM(n), 0) FROM counts),
    'by_type',       COALESCE((SELECT jsonb_object_agg(visitor_type, n) FROM counts), '{}'::jsonb),
    'top_bots',      COALESCE((SELECT jsonb_agg(jsonb_build_object('name', bot_name, 'count', n)) FROM top_bots), '[]'::jsonb),
    'top_countries', COALESCE((SELECT jsonb_agg(jsonb_build_object('country', country, 'count', n)) FROM top_countries), '[]'::jsonb)
  )
  INTO v_result;

  RETURN v_result;
END;
$$;

ALTER FUNCTION "public"."get_cloudflare_traffic_summary"("p_site_id" "uuid", "p_days" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_content_pages"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_limit" integer DEFAULT 100, "p_path" "text" DEFAULT NULL::"text", "p_segment" "jsonb" DEFAULT NULL::"jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
DECLARE
  v_result jsonb;
  v_like   text := CASE WHEN p_path IS NULL THEN NULL ELSE public.path_like_prefix(p_path) END;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH pv AS (
    SELECT v.session_id, v.viewed_at, v.title,
           COALESCE(NULLIF(regexp_replace(regexp_replace(v.url, '^https?://[^/]+', ''), '[?#].*$', ''), ''), '/') AS path,
           (v_like IS NULL OR regexp_replace(v.url, '^https?://[^/]+', '') LIKE v_like) AS in_path
    FROM public.page_views v
    WHERE v.site_id = p_site_id
      AND v.session_id IS NOT NULL
      AND v.viewed_at >= p_from AND v.viewed_at < p_to + 1
      AND v.url NOT LIKE '%wp-admin%' AND v.url NOT LIKE '%wp-login%'
      AND v.url NOT LIKE '%elementor-preview%' AND v.url NOT LIKE '%elementor=%'
      AND v.url NOT LIKE '%preview=true%'
      AND (p_segment IS NULL OR EXISTS (
        SELECT 1 FROM public.tracking_sessions ts
        WHERE ts.id = v.session_id AND public.session_matches_filters(ts, NULL, p_segment)))
  ),
  seq AS (
    SELECT pv.*,
           row_number() OVER w AS n,
           count(*)     OVER (PARTITION BY pv.session_id) AS total,
           extract(epoch FROM lead(pv.viewed_at) OVER w - pv.viewed_at) AS gap
    FROM pv
    WINDOW w AS (PARTITION BY pv.session_id ORDER BY pv.viewed_at)
  ),
  pages AS (
    SELECT s.path,
           count(*)                            AS views,
           count(DISTINCT s.session_id)        AS visits,
           count(*) FILTER (WHERE s.n = 1)     AS entries,
           count(*) FILTER (WHERE s.n = s.total) AS exits,
           (array_agg(s.title ORDER BY s.viewed_at DESC) FILTER (WHERE coalesce(s.title, '') <> ''))[1] AS title,
           count(*) FILTER (WHERE s.gap > 0 AND s.gap <= 1800) AS time_samples,
           round(avg(s.gap) FILTER (WHERE s.gap > 0 AND s.gap <= 1800))::int AS avg_time_seconds
    FROM seq s
    WHERE s.in_path
    GROUP BY s.path
    ORDER BY views DESC, s.path
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500)
  ),
  scroll AS (
    SELECT COALESCE(NULLIF(regexp_replace(regexp_replace(h.url, '^https?://[^/]+', ''), '[?#].*$', ''), ''), '/') AS path,
           count(*) FILTER (WHERE h.y_coordinate = 25)  AS s25,
           count(*) FILTER (WHERE h.y_coordinate = 50)  AS s50,
           count(*) FILTER (WHERE h.y_coordinate = 75)  AS s75,
           count(*) FILTER (WHERE h.y_coordinate = 100) AS s100
    FROM public.heatmap_data h
    WHERE p_segment IS NULL
      AND h.site_id = p_site_id
      AND h.interaction_type = 'scroll'
      AND h.created_at >= p_from AND h.created_at < p_to + 1
      AND (v_like IS NULL OR regexp_replace(h.url, '^https?://[^/]+', '') LIKE v_like)
    GROUP BY 1
  )
  SELECT jsonb_build_object(
    'visits',      (SELECT count(DISTINCT session_id) FROM pv WHERE in_path),
    'page_views',  (SELECT count(*) FROM pv WHERE in_path),
    'has_scroll',  EXISTS (SELECT 1 FROM scroll),
    'pages', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'path', p.path, 'title', p.title, 'views', p.views, 'visits', p.visits,
               'entries', p.entries, 'exits', p.exits,
               'time_samples', p.time_samples, 'avg_time_seconds', p.avg_time_seconds,
               'scroll_25', coalesce(sc.s25, 0), 'scroll_50', coalesce(sc.s50, 0),
               'scroll_75', coalesce(sc.s75, 0), 'scroll_100', coalesce(sc.s100, 0))
             ORDER BY p.views DESC, p.path)
      FROM pages p LEFT JOIN scroll sc ON sc.path = p.path), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END;
$_$;

ALTER FUNCTION "public"."get_content_pages"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_limit" integer, "p_path" "text", "p_segment" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_content_performance"("p_site_id" "uuid", "p_from" "date", "p_to" "date") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(jsonb_agg(row_to_json(r) ORDER BY r.impressions DESC, r.content_id), '[]'::jsonb) INTO v_result
  FROM (
    SELECT content_id,
           max(content_name) AS content_name,
           max(content_type) AS content_type,
           sum(coalesce(impressions, 0))::int AS impressions,
           sum(coalesce(clicks, 0))::int AS clicks,
           CASE WHEN sum(coalesce(impressions, 0)) > 0
                THEN round(100.0 * sum(coalesce(clicks, 0)) / sum(coalesce(impressions, 0)), 2) ELSE 0 END AS ctr
    FROM public.content_performance
    WHERE site_id = p_site_id AND date BETWEEN p_from AND p_to
    GROUP BY content_id
  ) r;
  RETURN v_result;
END;
$$;

ALTER FUNCTION "public"."get_content_performance"("p_site_id" "uuid", "p_from" "date", "p_to" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_cookiefree_summary"("p_site_id" "uuid", "p_from" "date", "p_to" "date") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
DECLARE
  v_sessions jsonb;
  v_pages    jsonb;
  v_banner   jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  -- Sessions: totals, duration (capped at 2 h like get_analytics_summary), bounce,
  -- device/browser/OS and referral source buckets.
  WITH s AS (
    SELECT ts.session_id, ts.duration_seconds, ts.page_views,
           coalesce(nullif(ts.device_type, ''), 'unknown') AS device,
           coalesce(nullif(ts.browser, ''), 'unknown')     AS browser,
           coalesce(nullif(ts.os, ''), 'unknown')          AS os,
           CASE
             WHEN coalesce(ts.referrer, '') = ''       THEN 'Direct'
             WHEN ts.referrer LIKE '%google%'          THEN 'Google'
             WHEN ts.referrer LIKE '%bing%'            THEN 'Bing'
             WHEN ts.referrer LIKE '%facebook%'        THEN 'Facebook'
             WHEN ts.referrer LIKE '%linkedin%'        THEN 'LinkedIn'
             WHEN ts.referrer LIKE '%twitter%' OR ts.referrer LIKE '%x.com%' THEN 'Twitter/X'
             ELSE 'Other'
           END AS source
    FROM public.tracking_sessions ts
    WHERE ts.site_id = p_site_id
      AND ts.started_at >= p_from AND ts.started_at < p_to + 1
  )
  SELECT jsonb_build_object(
    'sessions',           (SELECT count(*) FROM s),
    'unique_visitors',    (SELECT count(DISTINCT session_id) FROM s),
    'bounces',            (SELECT count(*) FROM s WHERE page_views = 1),
    'duration_sessions',  (SELECT count(*) FROM s WHERE duration_seconds > 0),
    'duration_sum',       (SELECT coalesce(sum(least(duration_seconds, 7200)), 0) FROM s WHERE duration_seconds > 0),
    'devices',  coalesce((SELECT jsonb_object_agg(device, n)  FROM (SELECT device,  count(*) AS n FROM s GROUP BY device)  d), '{}'::jsonb),
    'browsers', coalesce((SELECT jsonb_object_agg(browser, n) FROM (SELECT browser, count(*) AS n FROM s GROUP BY browser) b), '{}'::jsonb),
    'os',       coalesce((SELECT jsonb_object_agg(os, n)      FROM (SELECT os,      count(*) AS n FROM s GROUP BY os)      o), '{}'::jsonb),
    'sources',  coalesce((SELECT jsonb_object_agg(source, n)  FROM (SELECT source,  count(*) AS n FROM s GROUP BY source)  r), '{}'::jsonb)
  ) INTO v_sessions;

  -- Page views: total and top 10 pages. URLs are grouped without query string or fragment
  -- (utm variants are one page). Time on page is derived from the next view in the same
  -- session (page_views.time_on_page is not written by the current ingest), capped at 30 min;
  -- the last view of a session has no successor and gives no sample.
  WITH pv AS (
    SELECT v.session_id, v.viewed_at, v.title,
           regexp_replace(v.url, '[?#].*$', '') AS url
    FROM public.page_views v
    WHERE v.site_id = p_site_id
      AND v.viewed_at >= p_from AND v.viewed_at < p_to + 1
  ),
  timed AS (
    SELECT pv.*,
           extract(epoch FROM lead(pv.viewed_at) OVER (PARTITION BY pv.session_id ORDER BY pv.viewed_at) - pv.viewed_at) AS gap
    FROM pv
  ),
  pages AS (
    SELECT t.url,
           count(*) AS views,
           (array_agg(t.title ORDER BY t.viewed_at) FILTER (WHERE coalesce(t.title, '') <> ''))[1] AS title,
           round(avg(t.gap) FILTER (WHERE t.gap > 0 AND t.gap <= 1800))::int AS avg_time
    FROM timed t
    GROUP BY t.url
    ORDER BY views DESC, t.url
    LIMIT 10
  )
  SELECT jsonb_build_object(
    'page_views', (SELECT count(*) FROM pv),
    'top_pages',  coalesce((SELECT jsonb_agg(jsonb_build_object('url', url, 'views', views, 'title', title, 'avgTime', coalesce(avg_time, 0))
                                             ORDER BY views DESC, url) FROM pages), '[]'::jsonb)
  ) INTO v_pages;

  -- Banner answers. "Accepted all" / "rejected all" follow the JS truthiness the Edge
  -- Function used; analytics_granted is strictly analytics = true (src/lib/consentAcceptance.ts).
  WITH c AS (
    SELECT coalesce(cc.consent_types->'analytics'   NOT IN ('false'::jsonb, '0'::jsonb, '""'::jsonb, 'null'::jsonb), false) AS a,
           coalesce(cc.consent_types->'marketing'   NOT IN ('false'::jsonb, '0'::jsonb, '""'::jsonb, 'null'::jsonb), false) AS m,
           coalesce(cc.consent_types->'preferences' NOT IN ('false'::jsonb, '0'::jsonb, '""'::jsonb, 'null'::jsonb), false) AS p,
           coalesce(cc.consent_types->'analytics' = 'true'::jsonb, false) AS analytics_true
    FROM public.cookie_consents cc
    WHERE cc.site_id = p_site_id
      AND cc.created_at >= p_from AND cc.created_at < p_to + 1
  )
  SELECT jsonb_build_object(
    'banner_views',      count(*),
    'accepted_all',      count(*) FILTER (WHERE a AND m AND p),
    'rejected_all',      count(*) FILTER (WHERE NOT a AND NOT m AND NOT p),
    'selective',         count(*) FILTER (WHERE (a OR m OR p) AND NOT (a AND m AND p)),
    'analytics_granted', count(*) FILTER (WHERE analytics_true)
  ) INTO v_banner
  FROM c;

  RETURN v_sessions || v_pages || v_banner;
END;
$_$;

ALTER FUNCTION "public"."get_cookiefree_summary"("p_site_id" "uuid", "p_from" "date", "p_to" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_custom_dimension_breakdown"("p_site_id" "uuid", "p_key" "text", "p_from" "date", "p_to" "date", "p_limit" integer DEFAULT 25) RETURNS TABLE("value" "text", "events" bigint, "sessions" bigint, "is_other" boolean)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  lim int := LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100);
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.custom_dimensions WHERE site_id = p_site_id AND key = p_key) THEN
    RAISE EXCEPTION 'dimension not registered' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH v AS (
    SELECT COALESCE(NULLIF(left(te.metadata->>p_key, 100), ''), '(empty)') AS val, te.session_id
    FROM public.tracking_events te
    WHERE te.site_id = p_site_id
      AND te.timestamp >= p_from AND te.timestamp < p_to + 1
      AND jsonb_typeof(te.metadata->p_key) IN ('string', 'number', 'boolean')
  ),
  g AS (
    SELECT v.val, count(*) AS ev, count(DISTINCT v.session_id) AS se FROM v GROUP BY v.val
  ),
  r AS (
    SELECT g.*, row_number() OVER (ORDER BY g.ev DESC, g.val) AS rn FROM g
  )
  SELECT r.val, r.ev, r.se, false FROM r WHERE r.rn <= lim
  UNION ALL
  SELECT '(other)', sum(r.ev)::bigint,
         (SELECT count(DISTINCT v.session_id) FROM v JOIN r r2 ON r2.val = v.val WHERE r2.rn > lim),
         true
  FROM r WHERE r.rn > lim
  HAVING count(*) > 0
  ORDER BY 4, 2 DESC, 1;
END;
$$;

ALTER FUNCTION "public"."get_custom_dimension_breakdown"("p_site_id" "uuid", "p_key" "text", "p_from" "date", "p_to" "date", "p_limit" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_data_coverage"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_min_gap" integer DEFAULT 3) RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_min_gap int := LEAST(GREATEST(COALESCE(p_min_gap, 3), 1), 366);
  v_before  boolean;
  v_after   boolean;
  v_result  jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  v_before := EXISTS (SELECT 1 FROM public.page_views v
                      WHERE v.site_id = p_site_id AND v.viewed_at < p_from::timestamp AT TIME ZONE 'UTC');
  v_after  := EXISTS (SELECT 1 FROM public.page_views v
                      WHERE v.site_id = p_site_id AND v.viewed_at >= (p_to + 1)::timestamp AT TIME ZONE 'UTC');

  WITH days AS (
    SELECT d::date AS day FROM generate_series(p_from, p_to, interval '1 day') AS d
  ),
  counts AS (
    SELECT (v.viewed_at AT TIME ZONE 'UTC')::date AS day, count(*)::bigint AS n
    FROM public.page_views v
    WHERE v.site_id = p_site_id
      AND v.viewed_at >= p_from::timestamp AT TIME ZONE 'UTC'
      AND v.viewed_at <  (p_to + 1)::timestamp AT TIME ZONE 'UTC'
    GROUP BY 1
  ),
  series AS (
    SELECT d.day, COALESCE(c.n, 0) AS n FROM days d LEFT JOIN counts c USING (day)
  ),
  bounds AS (
    SELECT min(day) FILTER (WHERE n > 0) AS first_day,
           max(day) FILTER (WHERE n > 0) AS last_day,
           count(*) FILTER (WHERE n > 0) AS days_with_data
    FROM series
  ),
  -- Islands of empty days: consecutive dates share day - row_number.
  empty_runs AS (
    SELECT min(day) AS gap_from, max(day) AS gap_to, count(*)::int AS days
    FROM (SELECT day, day - (row_number() OVER (ORDER BY day))::int AS grp FROM series WHERE n = 0) e
    GROUP BY grp
  ),
  gaps AS (
    SELECT r.* FROM empty_runs r, bounds b
    WHERE r.days >= v_min_gap
      AND (
        -- Between two days with data inside the range.
        (r.gap_from > b.first_day AND r.gap_to < b.last_day)
        -- At the start of the range, with page views before it.
        OR (r.gap_from = p_from AND v_before AND (b.last_day IS NOT NULL OR v_after))
        -- At the end of the range, with page views after it.
        OR (r.gap_to = p_to AND v_after AND (b.first_day IS NOT NULL OR v_before))
      )
  )
  SELECT jsonb_build_object(
    'first_day',      b.first_day,
    'last_day',       b.last_day,
    'days_with_data', b.days_with_data,
    'days_in_range',  p_to - p_from + 1,
    'data_before',    v_before,
    'data_after',     v_after,
    'gaps', COALESCE((SELECT jsonb_agg(jsonb_build_object('from', g.gap_from, 'to', g.gap_to, 'days', g.days)
                                       ORDER BY g.gap_from) FROM gaps g), '[]'::jsonb)
  ) INTO v_result
  FROM bounds b;

  RETURN v_result;
END;
$$;

ALTER FUNCTION "public"."get_data_coverage"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_min_gap" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_event_property_keys"("p_site_id" "uuid", "p_from" "date", "p_to" "date") RETURNS TABLE("key" "text", "events" bigint, "registered" boolean)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT kv.key, count(*) AS events,
         EXISTS (SELECT 1 FROM public.custom_dimensions cd WHERE cd.site_id = p_site_id AND cd.key = kv.key)
  FROM public.tracking_events te,
       LATERAL jsonb_each(CASE WHEN jsonb_typeof(te.metadata) = 'object' THEN te.metadata ELSE '{}'::jsonb END) kv
  WHERE te.site_id = p_site_id
    AND te.timestamp >= p_from AND te.timestamp < p_to + 1
    AND jsonb_typeof(kv.value) IN ('string', 'number', 'boolean')
    AND kv.key ~ '^[A-Za-z_][A-Za-z0-9_]{0,39}$'
    AND NOT public._is_reserved_event_key(kv.key)
  GROUP BY kv.key
  ORDER BY events DESC, kv.key
  LIMIT 50;
END;
$_$;

ALTER FUNCTION "public"."get_event_property_keys"("p_site_id" "uuid", "p_from" "date", "p_to" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_form_stats"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text" DEFAULT NULL::"text", "p_segment" "jsonb" DEFAULT NULL::"jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH fs AS (
    SELECT f.form_id, f.form_type, f.completed_at, f.abandoned_at, f.completion_time
    FROM public.form_sessions f
    WHERE f.site_id = p_site_id
      AND f.started_at >= p_from AND f.started_at < p_to + 1
      AND ((p_path IS NULL AND p_segment IS NULL) OR EXISTS (
        SELECT 1 FROM public.tracking_sessions ts
        WHERE ts.id = (
            SELECT v.id FROM public.tracking_sessions v
            WHERE v.site_id = p_site_id AND v.session_id = f.session_id
              AND v.started_at <= coalesce(f.completed_at, f.abandoned_at, f.started_at)
            ORDER BY v.started_at DESC
            LIMIT 1)
          AND public.session_matches_filters(ts, p_path, p_segment)))
  ),
  per_form AS (
    SELECT fs.form_id,
           max(fs.form_type) AS form_type,
           count(*) AS starts,
           count(*) FILTER (WHERE fs.completed_at IS NOT NULL) AS completions,
           count(*) FILTER (WHERE fs.abandoned_at IS NOT NULL AND fs.completed_at IS NULL) AS abandons,
           coalesce(round(avg(fs.completion_time) FILTER (WHERE fs.completed_at IS NOT NULL)), 0)::int AS avg_time
    FROM fs
    GROUP BY fs.form_id
  )
  SELECT jsonb_build_object(
    'total_starts',        (SELECT count(*) FROM fs),
    'total_completions',   (SELECT count(*) FILTER (WHERE completed_at IS NOT NULL) FROM fs),
    'total_abandons',      (SELECT count(*) FILTER (WHERE abandoned_at IS NOT NULL AND completed_at IS NULL) FROM fs),
    'avg_completion_time', (SELECT coalesce(round(avg(completion_time) FILTER (WHERE completed_at IS NOT NULL)), 0)::int FROM fs),
    'forms', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'form_id', p.form_id,
               'form_name', fa.form_name,
               'form_type', coalesce(fa.form_type, p.form_type),
               'starts', p.starts,
               'completions', p.completions,
               'abandons', p.abandons,
               'avg_completion_time', p.avg_time,
               'conversion_rate', CASE WHEN p.starts > 0 THEN round(p.completions * 100.0 / p.starts, 1) ELSE 0 END)
             ORDER BY p.starts DESC, p.form_id)
      FROM per_form p
      LEFT JOIN LATERAL (
        SELECT a.form_name, a.form_type FROM public.form_analytics a
        WHERE a.site_id = p_site_id AND a.form_id = p.form_id
        ORDER BY a.updated_at DESC
        LIMIT 1
      ) fa ON true), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

ALTER FUNCTION "public"."get_form_stats"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_geo_breakdown"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text" DEFAULT NULL::"text", "p_segment" "jsonb" DEFAULT NULL::"jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH sess AS (
    SELECT ts.id, ts.country_code, coalesce(ts.page_views, 0) AS pv, coalesce(ts.duration_seconds, 0) AS dur
    FROM public.tracking_sessions ts
    WHERE ts.site_id = p_site_id
      AND ts.started_at >= p_from AND ts.started_at < p_to + 1
      AND ((p_path IS NULL AND p_segment IS NULL) OR public.session_matches_filters(ts, p_path, p_segment))
  ),
  conv AS (
    SELECT DISTINCT ce.session_id
    FROM public.conversion_events ce
    WHERE ce.site_id = p_site_id
      AND ce.created_at >= p_from AND ce.created_at < p_to + 1
  ),
  agg AS (
    SELECT s.country_code,
           count(*)                                                  AS sessions,
           sum(s.pv)                                                 AS page_views,
           round(100.0 * count(*) FILTER (WHERE s.pv <= 1) / count(*), 1) AS bounce_rate,
           round(avg(s.dur))                                         AS avg_duration,
           count(c.session_id)                                       AS conversions
    FROM sess s
    LEFT JOIN conv c ON c.session_id = s.id
    GROUP BY s.country_code
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'country_code', country_code,
           'sessions',     sessions,
           'page_views',   page_views,
           'bounce_rate',  bounce_rate,
           'avg_duration', avg_duration,
           'conversions',  conversions
         ) ORDER BY country_code IS NULL, sessions DESC, country_code), '[]'::jsonb)
  INTO v_result
  FROM agg;

  RETURN v_result;
END;
$$;

ALTER FUNCTION "public"."get_geo_breakdown"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_gsc_aggregated"("p_site_id" "uuid", "p_dimension" "text", "p_limit" integer DEFAULT 200) RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'value',       value,
        'clicks',      total_clicks,
        'impressions', total_impressions,
        'ctr',         CASE WHEN total_impressions > 0 THEN total_clicks::float / total_impressions ELSE 0 END,
        'position',    avg_position
      )
      ORDER BY total_clicks DESC, total_impressions DESC
    ),
    '[]'::jsonb
  )
  FROM (
    SELECT
      value,
      SUM(clicks)::int                                                            AS total_clicks,
      SUM(impressions)::int                                                       AS total_impressions,
      ROUND((SUM(position * impressions) / NULLIF(SUM(impressions), 0))::numeric, 1)::float AS avg_position
    FROM public.gsc_data
    WHERE site_id = p_site_id
      AND dimension = p_dimension
      AND EXISTS (SELECT 1 FROM public.sites o WHERE o.id = p_site_id AND o.user_id = auth.uid())
    GROUP BY value
    ORDER BY SUM(clicks) DESC, SUM(impressions) DESC
    LIMIT p_limit
  ) sub;
$$;

ALTER FUNCTION "public"."get_gsc_aggregated"("p_site_id" "uuid", "p_dimension" "text", "p_limit" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_gsc_monthly"("p_site_id" "uuid", "p_year" integer) RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'month',       to_char(month_start, 'MM'),
        'clicks',      total_clicks,
        'impressions', total_impressions,
        'avg_position', avg_position
      )
      ORDER BY month_start
    ),
    '[]'::jsonb
  )
  FROM (
    SELECT
      date_trunc('month', period_start)                                   AS month_start,
      SUM(clicks)::int                                                    AS total_clicks,
      SUM(impressions)::int                                               AS total_impressions,
      ROUND((SUM(position * clicks) / NULLIF(SUM(clicks), 0))::numeric, 1)::float AS avg_position
    FROM public.gsc_data
    WHERE site_id = p_site_id
      AND dimension = 'query'
      AND EXTRACT(YEAR FROM period_start) = p_year
    GROUP BY date_trunc('month', period_start)
  ) sub;
$$;

ALTER FUNCTION "public"."get_gsc_monthly"("p_site_id" "uuid", "p_year" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_heatmap_pages"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_limit" integer DEFAULT 50, "p_path" "text" DEFAULT NULL::"text") RETURNS TABLE("url" "text", "clicks" bigint, "scrolls" bigint)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT h.url,
         count(*) FILTER (WHERE h.interaction_type = 'click' OR h.interaction_type LIKE 'click\_%')::bigint AS clicks,
         count(*) FILTER (WHERE h.interaction_type = 'scroll')::bigint AS scrolls
  FROM public.heatmap_data h
  WHERE h.site_id = p_site_id
    AND h.created_at >= p_from AND h.created_at < p_to + 1
    -- Member-only and editor pages: the heatmap screenshot is taken logged out.
    AND regexp_replace(h.url, '^https?://[^/]+', '') !~* '^/(wp-admin|wp-login|admin|login|logga-in|signin|sign-in|auth|account|my-account|mitt-konto|konto|min-sida|profile|profil|members|medlem)(/|\?|$)'
    AND h.url NOT LIKE '%elementor-preview%' AND h.url NOT LIKE '%preview=true%'
    AND (p_path IS NULL OR regexp_replace(h.url, '^https?://[^/]+', '') LIKE public.path_like_prefix(p_path))
  GROUP BY h.url
  ORDER BY clicks DESC, scrolls DESC, h.url
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
END;
$_$;

ALTER FUNCTION "public"."get_heatmap_pages"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_limit" integer, "p_path" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_ip_segment_stats"("p_company_id" "uuid", "p_from" timestamp with time zone DEFAULT ("now"() - '30 days'::interval), "p_to" timestamp with time zone DEFAULT "now"()) RETURNS TABLE("segment_name" "text", "segment_category" "text", "segment_color" "text", "total_events" bigint, "unique_sessions" bigint, "page_views" bigint, "conversions" bigint, "top_pages" "jsonb")
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
#variable_conflict use_column
BEGIN
  IF NOT (p_company_id = auth.uid()
          OR EXISTS (SELECT 1 FROM public.sites WHERE id = p_company_id AND user_id = auth.uid())) THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH base AS (
    SELECT
      te.metadata->>'ip_segment_name'     AS seg_name,
      te.metadata->>'ip_segment_category' AS seg_category,
      te.metadata->>'ip_segment_color'    AS seg_color,
      te.session_id,
      te.event_type,
      te.metadata->>'url'                 AS page_url
    FROM public.tracking_events te
    WHERE te.company_id = p_company_id
      AND te.created_at BETWEEN p_from AND p_to
      AND te.metadata->>'ip_segment_name' IS NOT NULL
  ),
  top AS (
    SELECT
      seg_name,
      jsonb_agg(
        jsonb_build_object('url', page_url, 'views', cnt)
        ORDER BY cnt DESC
      ) AS top_pages
    FROM (
      SELECT seg_name, page_url, COUNT(*) AS cnt
      FROM base
      WHERE event_type = 'view' AND page_url IS NOT NULL
      GROUP BY seg_name, page_url
      ORDER BY cnt DESC
    ) ranked
    GROUP BY seg_name
  )
  SELECT
    b.seg_name,
    MAX(b.seg_category),
    MAX(b.seg_color),
    COUNT(*)::BIGINT                                            AS total_events,
    COUNT(DISTINCT b.session_id)::BIGINT                       AS unique_sessions,
    COUNT(*) FILTER (WHERE b.event_type = 'view')::BIGINT      AS page_views,
    COUNT(*) FILTER (WHERE b.event_type = 'conversion')::BIGINT AS conversions,
    COALESCE(t.top_pages, '[]'::jsonb)
  FROM base b
  LEFT JOIN top t ON t.seg_name = b.seg_name
  GROUP BY b.seg_name, t.top_pages;
END;
$$;

ALTER FUNCTION "public"."get_ip_segment_stats"("p_company_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone) OWNER TO "postgres";

COMMENT ON FUNCTION "public"."get_ip_segment_stats"("p_company_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone) IS 'Aggregate analytics per named IP segment. Reads segment labels from event metadata — no raw IP addresses are accessed. Safe to expose to dashboard users.';

CREATE OR REPLACE FUNCTION "public"."get_key_page_visits"("p_site_id" "uuid", "p_from" "date", "p_to" "date") RETURNS TABLE("category" "text", "path" "text", "views" bigint, "visits" bigint)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH pv AS (
    SELECT COALESCE(NULLIF(regexp_replace(regexp_replace(v.url, '^https?://[^/]+', ''), '[?#].*$', ''), ''), '/') AS path,
           v.session_id
    FROM public.page_views v
    WHERE v.site_id = p_site_id
      AND v.viewed_at >= p_from AND v.viewed_at < p_to + 1
  )
  SELECT c.category, c.path, count(*)::bigint AS views, count(DISTINCT c.session_id)::bigint AS visits
  FROM (SELECT public.key_page_category(pv.path) AS category, pv.path, pv.session_id FROM pv) c
  WHERE c.category IS NOT NULL
  GROUP BY c.category, c.path
  ORDER BY views DESC, c.path
  LIMIT 50;
END;
$_$;

ALTER FUNCTION "public"."get_key_page_visits"("p_site_id" "uuid", "p_from" "date", "p_to" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_kpi_monthly"("p_site_id" "uuid", "p_year" integer) RETURNS TABLE("month" "text", "sessions" bigint, "unique_users" bigint, "page_views" bigint, "avg_duration" numeric, "channels" "jsonb")
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  -- Security: verify caller owns the site
  IF NOT EXISTS (
    SELECT 1 FROM sites WHERE id = p_site_id AND user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'access denied';
  END IF;

  RETURN QUERY
  SELECT
    to_char(date_trunc('month', started_at), 'MM')                       AS month,
    COUNT(*)                                                              AS sessions,
    COUNT(DISTINCT session_id)                                            AS unique_users,
    COALESCE(SUM(page_views), 0)                                          AS page_views,
    COALESCE(AVG(duration_seconds), 0)                                    AS avg_duration,
    jsonb_agg(DISTINCT jsonb_build_object(
      'referrer', COALESCE(referrer, '')
    )) FILTER (WHERE referrer IS NOT NULL)                                AS channels
  FROM tracking_sessions
  WHERE
    site_id   = p_site_id
    AND started_at >= (p_year || '-01-01')::timestamptz
    AND started_at <  ((p_year + 1) || '-01-01')::timestamptz
  GROUP BY date_trunc('month', started_at)
  ORDER BY date_trunc('month', started_at);
END;
$$;

ALTER FUNCTION "public"."get_kpi_monthly"("p_site_id" "uuid", "p_year" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_kpi_monthly"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text" DEFAULT NULL::"text", "p_segment" "jsonb" DEFAULT NULL::"jsonb") RETURNS TABLE("month" "text", "sessions" bigint, "unique_users" bigint, "page_views" bigint, "avg_duration" numeric)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT
    to_char(ts.started_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month,
    count(*)                                            AS sessions,
    count(DISTINCT ts.session_id)                       AS unique_users,
    coalesce(sum(ts.page_views), 0)::bigint             AS page_views,
    coalesce(avg(ts.duration_seconds), 0)::numeric      AS avg_duration
  FROM public.tracking_sessions ts
  WHERE ts.site_id = p_site_id
    AND ts.started_at >= p_from::timestamp AT TIME ZONE 'UTC'
    AND ts.started_at <  (p_to + 1)::timestamp AT TIME ZONE 'UTC'
    AND ((p_path IS NULL AND p_segment IS NULL) OR public.session_matches_filters(ts, p_path, p_segment))
  GROUP BY 1
  ORDER BY 1;
END;
$$;

ALTER FUNCTION "public"."get_kpi_monthly"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_lead_quality_pipeline"("p_site_id" "uuid", "p_days" integer DEFAULT 30) RETURNS TABLE("total_classified" bigint, "pending" bigint, "uploaded" bigint, "skipped_no_consent" bigint, "skipped_no_gclid" bigint, "failed" bigint, "last_upload_at" timestamp with time zone, "priority_count" bigint, "qualified_count" bigint, "challenge_count" bigint)
    LANGUAGE "sql" STABLE
    SET "search_path" TO 'public'
    AS $$
  SELECT
    count(*) FILTER (WHERE lead_quality IS NOT NULL),
    count(*) FILTER (WHERE upload_status = 'pending'),
    count(*) FILTER (WHERE upload_status = 'uploaded'),
    count(*) FILTER (WHERE upload_status = 'skipped_no_consent'),
    count(*) FILTER (WHERE upload_status = 'skipped_no_gclid'),
    count(*) FILTER (WHERE upload_status = 'failed'),
    max(uploaded_to_ads_at) FILTER (WHERE upload_status = 'uploaded'),
    count(*) FILTER (WHERE lead_quality = 'Priority'),
    count(*) FILTER (WHERE lead_quality = 'Qualified'),
    count(*) FILTER (WHERE lead_quality = 'Challenge')
  FROM conversion_events
  WHERE site_id = p_site_id
    AND created_at >= now() - (p_days || ' days')::interval;
$$;

ALTER FUNCTION "public"."get_lead_quality_pipeline"("p_site_id" "uuid", "p_days" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_measurement_health"("p_site_id" "uuid", "p_now" timestamp with time zone DEFAULT "now"()) RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $$
DECLARE
  c_goal_fire_rate      CONSTANT numeric := 0.30;  -- same as useConversionGoalHealth
  c_consent_drop_pp     CONSTANT numeric := 15;
  c_consent_min_choices CONSTANT integer := 30;
  v_7d  timestamptz := p_now - interval '7 days';
  v_28d timestamptz := p_now - interval '28 days';
  v_30d timestamptz := p_now - interval '30 days';
  v_35d timestamptz := p_now - interval '35 days';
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

  -- signals: every count bounded to 28 days on its time column.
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
             'count_7d', coalesce(sum(ap.pageviews) FILTER (WHERE ap.day >= v_7d::date), 0),
             'count_28d', coalesce(sum(ap.pageviews), 0), 'last_seen', max(ap.day)::timestamptz)
      FROM public.aggregate_pages_daily ap WHERE ap.site_id = p_site_id AND ap.day >= v_28d::date AND ap.day <= p_now::date
    UNION ALL
    SELECT 8, jsonb_build_object('signal', 'server_hits', 'count_7d', count(*) FILTER (WHERE b.detected_at >= v_7d),
             'count_28d', count(*), 'last_seen', max(b.detected_at))
      FROM public.ai_bot_traffic b WHERE b.site_id = p_site_id AND b.source <> 'js_tag' AND b.detected_at >= v_28d AND b.detected_at < p_now
    UNION ALL
    SELECT 9, jsonb_build_object('signal', 'link_clicks',
             'count_7d', coalesce(sum(l.click_count) FILTER (WHERE l.day >= v_7d::date), 0),
             'count_28d', coalesce(sum(l.click_count), 0), 'last_seen', max(l.updated_at))
      FROM public.link_click_counts l WHERE l.site_id = p_site_id AND l.day >= v_28d::date AND l.day <= p_now::date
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

ALTER FUNCTION "public"."get_measurement_health"("p_site_id" "uuid", "p_now" timestamp with time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_navigation_flow"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text" DEFAULT NULL::"text", "p_segment" "jsonb" DEFAULT NULL::"jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH pv AS (
    SELECT pv.session_id, pv.viewed_at,
           coalesce(nullif(regexp_replace(split_part(split_part(pv.url, '#', 1), '?', 1), '^https?://[^/]+', ''), ''), '/') AS path
    FROM public.page_views pv
    WHERE pv.site_id = p_site_id
      AND pv.session_id IS NOT NULL
      AND pv.viewed_at >= p_from AND pv.viewed_at < p_to + 1
      AND pv.url NOT LIKE '%wp-admin%' AND pv.url NOT LIKE '%wp-login%'
      AND pv.url NOT LIKE '%elementor-preview%' AND pv.url NOT LIKE '%preview=true%'
      AND ((p_path IS NULL AND p_segment IS NULL) OR EXISTS (
        SELECT 1 FROM public.tracking_sessions ts
        WHERE ts.id = pv.session_id AND public.session_matches_filters(ts, p_path, p_segment)))
  ),
  ordered AS (
    SELECT session_id, path, viewed_at,
           lag(path) OVER (PARTITION BY session_id ORDER BY viewed_at) AS prev_path
    FROM pv
  ),
  steps AS (   -- drop reloads of the same path
    SELECT session_id, path, viewed_at FROM ordered WHERE prev_path IS DISTINCT FROM path
  ),
  seq AS (
    SELECT session_id, path,
           lag(path)  OVER w AS from_path,
           row_number() OVER w AS n,
           count(*)   OVER (PARTITION BY session_id) AS total
    FROM steps
    WINDOW w AS (PARTITION BY session_id ORDER BY viewed_at)
  ),
  transitions AS (
    SELECT from_path, path AS to_path, count(*) AS cnt
    FROM seq WHERE from_path IS NOT NULL
    GROUP BY from_path, path ORDER BY cnt DESC, from_path, path LIMIT 50
  ),
  entries AS (
    SELECT path, count(*) AS cnt FROM seq WHERE n = 1 GROUP BY path ORDER BY cnt DESC, path LIMIT 20
  ),
  exits AS (
    SELECT path, count(*) AS cnt FROM seq WHERE n = total AND total > 1 GROUP BY path ORDER BY cnt DESC, path LIMIT 20
  )
  SELECT jsonb_build_object(
    'sessions',            (SELECT count(DISTINCT session_id) FROM seq),
    'multi_page_sessions', (SELECT count(DISTINCT session_id) FROM seq WHERE total > 1),
    'transitions', coalesce((SELECT jsonb_agg(jsonb_build_object('from', from_path, 'to', to_path, 'count', cnt)) FROM transitions), '[]'::jsonb),
    'entries',     coalesce((SELECT jsonb_agg(jsonb_build_object('path', path, 'sessions', cnt)) FROM entries), '[]'::jsonb),
    'exits',       coalesce((SELECT jsonb_agg(jsonb_build_object('path', path, 'sessions', cnt)) FROM exits), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END;
$$;

ALTER FUNCTION "public"."get_navigation_flow"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_overview_metrics"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text" DEFAULT NULL::"text", "p_segment" "jsonb" DEFAULT NULL::"jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_days     int := p_to - p_from + 1;
  v_prev     date := p_from - (p_to - p_from + 1);
  v_like     text;
  v_result   jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR v_days > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;
  -- Literal prefix match: escape LIKE metacharacters.
  v_like := CASE WHEN p_path IS NULL THEN NULL
            ELSE replace(replace(replace(p_path, '\', '\\'), '%', '\%'), '_', '\_') || '%' END;

  WITH
  sess AS (
    SELECT ts.id, ts.started_at::date AS d
    FROM public.tracking_sessions ts
    WHERE ts.site_id = p_site_id
      AND ts.started_at >= v_prev AND ts.started_at < p_to + 1
      AND ((p_path IS NULL AND p_segment IS NULL) OR public.session_matches_filters(ts, p_path, p_segment))
  ),
  pvs AS (
    SELECT pv.viewed_at::date AS d
    FROM public.page_views pv
    WHERE pv.site_id = p_site_id
      AND pv.viewed_at >= v_prev AND pv.viewed_at < p_to + 1
      AND pv.url NOT LIKE '%wp-admin%' AND pv.url NOT LIKE '%wp-login%'
      AND pv.url NOT LIKE '%elementor-preview%' AND pv.url NOT LIKE '%elementor=%'
      AND pv.url NOT LIKE '%preview=true%'
      AND (v_like IS NULL OR regexp_replace(pv.url, '^https?://[^/]+', '') LIKE v_like)
      AND (p_segment IS NULL OR pv.session_id IN (SELECT id FROM sess))
  ),
  conv AS (
    SELECT ce.created_at::date AS d
    FROM public.conversion_events ce
    WHERE ce.site_id = p_site_id
      AND ce.created_at >= v_prev AND ce.created_at < p_to + 1
      AND ((p_segment IS NULL AND v_like IS NULL) OR ce.session_id IN (SELECT id FROM sess))
  ),
  ai AS (
    SELECT a.detected_at::date AS d,
           -- 'unknown' and unclassified rows (mostly headless automation) are reported apart from AI.
           CASE WHEN a.request_type IN ('training', 'agentic', 'citation') THEN a.request_type ELSE 'other' END AS cat
    FROM public.ai_bot_traffic a
    WHERE a.site_id = p_site_id
      AND a.detected_at >= v_prev AND a.detected_at < p_to + 1
      AND (v_like IS NULL OR regexp_replace(a.url, '^https?://[^/]+', '') LIKE v_like)
  ),
  -- One aggregate per source and day (at most 2 x 366 rows each); totals and the daily
  -- series read these small sets instead of rescanning the raw rows per day.
  per_day AS (
    SELECT d, sum(visits) AS visits, sum(page_views) AS page_views, sum(conversions) AS conversions,
           sum(ai) AS ai, sum(training) AS training, sum(agentic) AS agentic, sum(citation) AS citation,
           sum(unclassified) AS unclassified
    FROM (
      SELECT d, count(*) AS visits, 0 AS page_views, 0 AS conversions, 0 AS ai, 0 AS training, 0 AS agentic, 0 AS citation,
             0 AS unclassified
        FROM sess GROUP BY d
      UNION ALL SELECT d, 0, count(*), 0, 0, 0, 0, 0, 0 FROM pvs  GROUP BY d
      UNION ALL SELECT d, 0, 0, count(*), 0, 0, 0, 0, 0 FROM conv GROUP BY d
      UNION ALL SELECT d, 0, 0, 0, count(*) FILTER (WHERE cat <> 'other'),
                       count(*) FILTER (WHERE cat = 'training'),
                       count(*) FILTER (WHERE cat = 'agentic'),
                       count(*) FILTER (WHERE cat = 'citation'),
                       count(*) FILTER (WHERE cat = 'other')
        FROM ai GROUP BY d
    ) u
    GROUP BY d
  ),
  totals AS (
    SELECT p.period,
      jsonb_build_object(
        'visits',      COALESCE(sum(pd.visits), 0),
        'pageViews',   COALESCE(sum(pd.page_views), 0),
        'conversions', COALESCE(sum(pd.conversions), 0),
        'ai', jsonb_build_object(
          'total',    COALESCE(sum(pd.ai), 0),
          'training', COALESCE(sum(pd.training), 0),
          'agentic',  COALESCE(sum(pd.agentic), 0),
          'citation', COALESCE(sum(pd.citation), 0),
          'unclassified', COALESCE(sum(pd.unclassified), 0))
      ) AS obj
    FROM (VALUES ('current', p_from, p_to), ('previous', v_prev, p_from - 1)) AS p(period, lo, hi)
    LEFT JOIN per_day pd ON pd.d BETWEEN p.lo AND p.hi
    GROUP BY p.period
  ),
  days AS (SELECT g::date AS d FROM generate_series(p_from, p_to, interval '1 day') g)
  SELECT jsonb_build_object(
    'current',  (SELECT obj FROM totals WHERE period = 'current'),
    'previous', (SELECT obj FROM totals WHERE period = 'previous'),
    'daily', (SELECT jsonb_agg(jsonb_build_object(
                'date',        to_char(days.d, 'YYYY-MM-DD'),
                'visits',      COALESCE(pd.visits, 0),
                'pageViews',   COALESCE(pd.page_views, 0),
                'conversions', COALESCE(pd.conversions, 0),
                'ai',          COALESCE(pd.ai, 0)) ORDER BY days.d)
              FROM days LEFT JOIN per_day pd ON pd.d = days.d),
    'lastPageViewAt',  (SELECT max(viewed_at) FROM public.page_views WHERE site_id = p_site_id),
    'lastServerHitAt', (SELECT max(detected_at) FROM public.ai_bot_traffic
                        WHERE site_id = p_site_id AND source = 'server_log'),
    'serverHits',      (SELECT count(*) FROM public.ai_bot_traffic
                        WHERE site_id = p_site_id AND source = 'server_log'
                          AND detected_at >= p_from AND detected_at < p_to + 1)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

ALTER FUNCTION "public"."get_overview_metrics"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_page_funnel"("p_site_id" "uuid", "p_url" "text", "p_from" "date", "p_to" "date") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH clicks AS (
    SELECT lower(coalesce(h.interaction_type, '')) AS it, lower(coalesce(h.element_text, '')) AS txt
    FROM public.heatmap_data h
    WHERE h.site_id = p_site_id AND h.url = p_url
      AND h.created_at >= p_from AND h.created_at < p_to + 1
  )
  SELECT jsonb_build_object(
    'page_visits', (SELECT count(*) FROM public.page_views pv
                    WHERE pv.site_id = p_site_id AND pv.url = p_url
                      AND pv.viewed_at >= p_from AND pv.viewed_at < p_to + 1),
    'total_clicks',     count(*),
    'form_starts',      count(*) FILTER (WHERE it LIKE '%form%' OR it LIKE '%input%'
                                            OR txt LIKE '%input%' OR txt LIKE '%textarea%'),
    'form_submissions', count(*) FILTER (WHERE it LIKE '%submit%' OR txt LIKE '%skicka%'
                                            OR txt LIKE '%send%' OR txt LIKE '%submit%'),
    'phone_clicks',     count(*) FILTER (WHERE it LIKE '%phone%' OR txt LIKE '%ring%'
                                            OR txt LIKE '%telefon%' OR txt LIKE '%call%'),
    'email_clicks',     count(*) FILTER (WHERE txt LIKE '%email%' OR txt LIKE '%mejl%' OR txt LIKE '%@%')
  ) INTO v_result
  FROM clicks;

  RETURN v_result;
END;
$$;

ALTER FUNCTION "public"."get_page_funnel"("p_site_id" "uuid", "p_url" "text", "p_from" "date", "p_to" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_paid_ads_summary"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text" DEFAULT NULL::"text", "p_segment" "jsonb" DEFAULT NULL::"jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH s AS (
    SELECT ts.id,
           coalesce(NULLIF(ts.utm_campaign, ''), 'Unknown Campaign') AS campaign,
           coalesce(NULLIF(ts.utm_source, ''), 'Unknown') AS source,
           lower(ts.utm_medium) AS medium,
           ts.started_at,
           coalesce(ts.duration_seconds, 0) AS dur,
           coalesce(ts.page_views, 0) AS pv,
           CASE WHEN ts.device_type IN ('mobile', 'tablet') THEN ts.device_type ELSE 'desktop' END AS device
    FROM public.tracking_sessions ts
    WHERE ts.site_id = p_site_id
      AND ts.started_at >= p_from AND ts.started_at < p_to + 1
      AND lower(ts.utm_medium) IN ('cpc', 'ppc', 'paid-social', 'display', 'paid')
      AND ((p_path IS NULL AND p_segment IS NULL) OR public.session_matches_filters(ts, p_path, p_segment))
  ),
  conv AS (
    SELECT ce.session_id, count(*) AS n, coalesce(sum(ce.event_value), 0) AS value
    FROM public.conversion_events ce
    WHERE ce.site_id = p_site_id AND ce.session_id IN (SELECT id FROM s)
    GROUP BY ce.session_id
  ),
  j AS (
    SELECT s.*, coalesce(c.n, 0) AS conversions, coalesce(c.value, 0) AS revenue
    FROM s LEFT JOIN conv c ON c.session_id = s.id
  ),
  camp AS (
    SELECT campaign,
           (array_agg(source ORDER BY started_at))[1] AS source,
           (array_agg(medium ORDER BY started_at))[1] AS medium,
           count(*) AS sessions, sum(pv) AS page_views, sum(conversions) AS conversions,
           sum(revenue) AS revenue, sum(dur) AS dur,
           count(*) FILTER (WHERE device = 'desktop') AS desktop,
           count(*) FILTER (WHERE device = 'mobile') AS mobile,
           count(*) FILTER (WHERE device = 'tablet') AS tablet
    FROM j GROUP BY campaign
  )
  SELECT jsonb_build_object(
    'summary', (SELECT jsonb_build_object(
        'totalSessions', count(*),
        'totalPageViews', coalesce(sum(pv), 0),
        'totalConversions', coalesce(sum(conversions), 0),
        'totalRevenue', coalesce(sum(revenue), 0),
        'avgDuration', CASE WHEN count(*) > 0 THEN sum(dur)::numeric / count(*) ELSE 0 END,
        'conversionRate', CASE WHEN count(*) > 0 THEN sum(conversions) * 100.0 / count(*) ELSE 0 END)
      FROM j),
    'campaigns', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'campaign', campaign, 'source', source, 'medium', medium,
        'sessions', sessions, 'pageViews', page_views, 'conversions', conversions, 'revenue', revenue,
        'avgDuration', dur::numeric / sessions,
        'conversionRate', conversions * 100.0 / sessions,
        'revenuePerSession', revenue / sessions,
        'devices', jsonb_build_object('desktop', desktop, 'mobile', mobile, 'tablet', tablet))
      ORDER BY sessions DESC, campaign) FROM camp), '[]'::jsonb),
    'sources', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'source', key, 'sessions', sessions, 'conversions', conversions, 'revenue', revenue)
      ORDER BY sessions DESC, key) FROM (
        SELECT source || '/' || medium AS key, count(*) AS sessions,
               sum(conversions) AS conversions, sum(revenue) AS revenue
        FROM j GROUP BY 1) x), '[]'::jsonb),
    'monthly', coalesce((SELECT jsonb_agg(jsonb_build_object(
        'month', month, 'sessions', sessions, 'conversions', conversions, 'revenue', revenue)
      ORDER BY month) FROM (
        SELECT to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month, count(*) AS sessions,
               sum(conversions) AS conversions, sum(revenue) AS revenue
        FROM j GROUP BY 1) m), '[]'::jsonb),
    'rawSessions', (SELECT count(*) FROM j)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

ALTER FUNCTION "public"."get_paid_ads_summary"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_realtime_stats"("p_site_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_today_start  timestamptz := date_trunc('day', now() AT TIME ZONE 'UTC');
  v_active_since timestamptz := now() - interval '5 minutes';
  v_result       jsonb;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()
  ) THEN
    RETURN '{}'::jsonb;
  END IF;

  SELECT jsonb_build_object(
    'active_visitors',   act.cnt,
    'page_views_today',  pv.cnt,
    'top_page',          pv.top_page,
    'device_breakdown',  s.device_breakdown
  )
  INTO v_result
  FROM (
    SELECT COUNT(*) AS cnt
    FROM public.tracking_sessions
    WHERE site_id = p_site_id
      AND last_activity >= v_active_since
  ) act,
  (
    SELECT
      COUNT(*)                                                       AS cnt,
      (SELECT jsonb_build_object('url', url, 'views', COUNT(*))
       FROM public.page_views
       WHERE site_id = p_site_id AND viewed_at >= v_today_start
       GROUP BY url ORDER BY COUNT(*) DESC LIMIT 1)                 AS top_page
    FROM public.page_views
    WHERE site_id = p_site_id
      AND viewed_at >= v_today_start
  ) pv,
  (
    SELECT jsonb_object_agg(device, cnt) AS device_breakdown
    FROM (
      SELECT COALESCE(lower(device_type), 'desktop') AS device, COUNT(*) AS cnt
      FROM public.tracking_sessions
      WHERE site_id = p_site_id
        AND started_at >= v_today_start
      GROUP BY COALESCE(lower(device_type), 'desktop')
    ) sub
  ) s;

  RETURN COALESCE(v_result, '{}'::jsonb);
END;
$$;

ALTER FUNCTION "public"."get_realtime_stats"("p_site_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_reported_channel"("p_site_id" "uuid", "p_from" "date", "p_to" "date") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;
  IF p_to - p_from < 6 THEN
    RAISE EXCEPTION 'range must be at least 7 days' USING ERRCODE = '22023';
  END IF;

  WITH conv AS (
    SELECT coalesce(ce.session_id::text, r.conversion_id::text) AS answer_key,
           r.channel AS reported,
           CASE WHEN t.id IS NULL THEN 'unknown'
                ELSE public.observed_channel(coalesce(nullif(t.referrer, ''), t.referrer_url), t.utm_source, t.utm_medium,
                                             (SELECT domain FROM public.sites WHERE id = p_site_id)) END AS observed
    FROM public.conversion_events ce
    LEFT JOIN public.conversion_reported_channel r ON r.conversion_id = ce.id
    LEFT JOIN public.tracking_sessions t ON t.id = ce.session_id AND t.site_id = ce.site_id
    WHERE ce.site_id = p_site_id
      AND ce.created_at >= p_from AND ce.created_at < p_to + 1
  ),
  answers AS (
    SELECT reported, min(observed) AS observed FROM conv WHERE reported IS NOT NULL GROUP BY answer_key, reported
  ),
  cell_counts AS (
    SELECT reported, observed, n,
           count(*) FILTER (WHERE n BETWEEN 1 AND 4) OVER (PARTITION BY reported) AS small_in_group,
           row_number() OVER (PARTITION BY reported, n BETWEEN 1 AND 4 ORDER BY n, observed) AS rank_in_part
    FROM (SELECT reported, observed, count(*) AS n FROM answers GROUP BY 1, 2) c
  ),
  cells AS (
    SELECT reported, observed, n, small_in_group = 1 AND n > 4 AND rank_in_part = 1 AS hidden FROM cell_counts
  ),
  rep_counts AS (
    SELECT reported, n,
           count(*) FILTER (WHERE n BETWEEN 1 AND 4) OVER () AS small_in_group,
           row_number() OVER (PARTITION BY n BETWEEN 1 AND 4 ORDER BY n, reported) AS rank_in_part
    FROM (SELECT reported, count(*) AS n FROM answers GROUP BY 1) c
  ),
  rep AS (
    SELECT reported, n, small_in_group = 1 AND n > 4 AND rank_in_part = 1 AS hidden FROM rep_counts
  )
  SELECT jsonb_build_object(
    'conversions', public.reported_channel_total((SELECT count(*) FROM conv)),
    'answered', public.reported_channel_total((SELECT count(*) FROM answers)),
    'matched', public.reported_channel_total((SELECT count(*) FROM answers WHERE reported = observed)),
    -- Shown counts first (largest first), then hidden ones by name: the order never ranks a hidden count.
    'reported', coalesce((SELECT jsonb_agg(jsonb_build_object('channel', reported) || public.reported_channel_count(n, hidden)
                                           ORDER BY CASE WHEN hidden OR n < 5 THEN 0 ELSE n END DESC, reported) FROM rep), '[]'::jsonb),
    'cells', coalesce((SELECT jsonb_agg(jsonb_build_object('reported', reported, 'observed', observed)
                                        || public.reported_channel_count(n, hidden)
                                        ORDER BY CASE WHEN hidden OR n < 5 THEN 0 ELSE n END DESC, reported, observed)
                       FROM cells), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

ALTER FUNCTION "public"."get_reported_channel"("p_site_id" "uuid", "p_from" "date", "p_to" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_segment_stats"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text" DEFAULT NULL::"text", "p_segment" "jsonb" DEFAULT NULL::"jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH sess AS (
    SELECT ts.id, coalesce(ts.device_type, 'unknown') AS device,
           CASE WHEN ts.referrer IS NULL OR ts.referrer IN ('', '(direct)') THEN 'direct' ELSE 'referred' END AS arrival,
           coalesce(ts.duration_seconds, 0) AS dur
    FROM public.tracking_sessions ts
    WHERE ts.site_id = p_site_id
      AND ts.started_at >= p_from AND ts.started_at < p_to + 1
      AND ((p_path IS NULL AND p_segment IS NULL) OR public.session_matches_filters(ts, p_path, p_segment))
  ),
  conv AS (
    SELECT ce.session_id, sum(coalesce(ce.event_value, 0)) AS value
    FROM public.conversion_events ce
    WHERE ce.site_id = p_site_id
      AND ce.created_at >= p_from AND ce.created_at < p_to + 1
      AND ce.session_id IS NOT NULL
    GROUP BY ce.session_id
  ),
  joined AS (
    SELECT s.*, c.session_id IS NOT NULL AS converted, coalesce(c.value, 0) AS value
    FROM sess s LEFT JOIN conv c ON c.session_id = s.id
  )
  SELECT jsonb_build_object(
    'total_sessions', (SELECT count(*) FROM joined),
    'devices', coalesce((SELECT jsonb_agg(row_to_json(d)::jsonb ORDER BY d.sessions DESC, d.key) FROM (
                 SELECT device AS key, count(*) AS sessions, count(*) FILTER (WHERE converted) AS converting_sessions,
                        sum(dur) AS duration_seconds, sum(value) AS conversion_value
                 FROM joined GROUP BY device) d), '[]'::jsonb),
    'arrivals', coalesce((SELECT jsonb_agg(row_to_json(a)::jsonb ORDER BY a.sessions DESC, a.key) FROM (
                 SELECT arrival AS key, count(*) AS sessions, count(*) FILTER (WHERE converted) AS converting_sessions,
                        sum(dur) AS duration_seconds, sum(value) AS conversion_value
                 FROM joined GROUP BY arrival) a), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

ALTER FUNCTION "public"."get_segment_stats"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_segment_visitors"("p_site_id" "uuid", "p_segment_key" "text", "p_limit" integer DEFAULT 100, "p_offset" integer DEFAULT 0) RETURNS TABLE("visitor_id" "uuid", "visitor_type" "text", "engagement_score" double precision, "total_sessions" integer, "total_conversions" integer, "last_seen_at" timestamp with time zone)
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT
    id as visitor_id,
    visitor_type,
    engagement_score,
    total_sessions,
    total_conversions,
    last_seen_at
  FROM public.unified_visitors
  WHERE site_id = p_site_id
    AND (
      primary_segment = p_segment_key
      OR p_segment_key = ANY(segments)
    )
  ORDER BY engagement_score DESC, last_seen_at DESC
  LIMIT p_limit
  OFFSET p_offset;
$$;

ALTER FUNCTION "public"."get_segment_visitors"("p_site_id" "uuid", "p_segment_key" "text", "p_limit" integer, "p_offset" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_sentrisk_dashboard"("p_site_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone) RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_pageviews  BIGINT;
  v_sessions   BIGINT;
  v_visitors   BIGINT;
  v_bounced    BIGINT;
  v_avg_dur    FLOAT;
  v_trend      JSONB;
  v_pages      JSONB;
  v_devices    JSONB;
  v_sources    JSONB;
BEGIN
  -- Total pageviews
  SELECT COUNT(*)
  INTO v_pageviews
  FROM page_views
  WHERE site_id = p_site_id
    AND viewed_at BETWEEN p_from AND p_to;

  -- Sessions / unique visitors / bounced / avg duration
  SELECT
    COUNT(*),
    COUNT(DISTINCT session_id),
    COUNT(*) FILTER (WHERE COALESCE(page_views, 1) <= 1),
    COALESCE(AVG(duration_seconds), 0)
  INTO v_sessions, v_visitors, v_bounced, v_avg_dur
  FROM tracking_sessions
  WHERE site_id = p_site_id
    AND started_at BETWEEN p_from AND p_to;

  -- Daily trend (merge page_views + sessions by date)
  WITH daily_pv AS (
    SELECT DATE(viewed_at) AS d, COUNT(*) AS pv
    FROM page_views
    WHERE site_id = p_site_id AND viewed_at BETWEEN p_from AND p_to
    GROUP BY DATE(viewed_at)
  ),
  daily_sess AS (
    SELECT DATE(started_at) AS d, COUNT(*) AS sess
    FROM tracking_sessions
    WHERE site_id = p_site_id AND started_at BETWEEN p_from AND p_to
    GROUP BY DATE(started_at)
  ),
  all_dates AS (
    SELECT d FROM daily_pv
    UNION
    SELECT d FROM daily_sess
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'date',      TO_CHAR(ad.d, 'YYYY-MM-DD'),
        'pageviews', COALESCE(dpv.pv, 0),
        'sessions',  COALESCE(ds.sess, 0)
      ) ORDER BY ad.d
    ),
    '[]'::jsonb
  )
  INTO v_trend
  FROM all_dates ad
  LEFT JOIN daily_pv   dpv ON dpv.d = ad.d
  LEFT JOIN daily_sess ds  ON ds.d  = ad.d;

  -- Top pages (up to 20)
  WITH page_stats AS (
    SELECT
      url,
      COALESCE(title, '') AS title,
      COUNT(*)                AS pv,
      COUNT(DISTINCT session_id) AS sess
    FROM page_views
    WHERE site_id = p_site_id AND viewed_at BETWEEN p_from AND p_to
    GROUP BY url, title
    ORDER BY pv DESC
    LIMIT 20
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'path',      url,
        'title',     title,
        'pageviews', pv,
        'sessions',  sess
      )
    ),
    '[]'::jsonb
  )
  INTO v_pages
  FROM page_stats;

  -- Device split
  WITH dc AS (
    SELECT
      LOWER(COALESCE(device_type, 'desktop')) AS dtype,
      COUNT(*) AS cnt
    FROM tracking_sessions
    WHERE site_id = p_site_id AND started_at BETWEEN p_from AND p_to
    GROUP BY LOWER(COALESCE(device_type, 'desktop'))
  ),
  total AS (SELECT NULLIF(SUM(cnt), 0) AS t FROM dc)
  SELECT jsonb_build_object(
    'desktop', ROUND(COALESCE((SELECT cnt FROM dc WHERE dtype = 'desktop'), 0)::NUMERIC
                     / (SELECT t FROM total), 2),
    'mobile',  ROUND(COALESCE((SELECT cnt FROM dc WHERE dtype = 'mobile'),  0)::NUMERIC
                     / (SELECT t FROM total), 2),
    'tablet',  ROUND(COALESCE((SELECT cnt FROM dc WHERE dtype = 'tablet'),  0)::NUMERIC
                     / (SELECT t FROM total), 2)
  )
  INTO v_devices;

  -- Traffic sources (classify by referrer URL)
  WITH src AS (
    SELECT
      CASE
        WHEN referrer IS NULL OR TRIM(referrer) = ''
          THEN 'Direct'
        WHEN referrer ~* '(google\.|bing\.|yahoo\.|duckduckgo\.|baidu\.|yandex\.|ecosia\.)'
          THEN 'Organic Search'
        WHEN referrer ~* '(facebook\.|instagram\.|twitter\.|x\.com|linkedin\.|tiktok\.|youtube\.|pinterest\.|reddit\.|snapchat\.)'
          THEN 'Social'
        ELSE 'Referral'
      END AS source
    FROM tracking_sessions
    WHERE site_id = p_site_id AND started_at BETWEEN p_from AND p_to
  ),
  sc AS (
    SELECT source, COUNT(*) AS cnt
    FROM src
    GROUP BY source
  ),
  total AS (SELECT NULLIF(SUM(cnt), 0) AS t FROM sc)
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'name',     source,
        'sessions', cnt,
        'share',    ROUND(cnt::NUMERIC / (SELECT t FROM total), 2)
      ) ORDER BY cnt DESC
    ),
    '[]'::jsonb
  )
  INTO v_sources
  FROM sc;

  RETURN jsonb_build_object(
    'pageviews',            COALESCE(v_pageviews, 0),
    'sessions',             COALESCE(v_sessions, 0),
    'visitors',             COALESCE(v_visitors, 0),
    'bounce_rate',          CASE
                              WHEN COALESCE(v_sessions, 0) > 0
                              THEN ROUND(v_bounced::NUMERIC / v_sessions, 2)
                              ELSE 0
                            END,
    'avg_duration_seconds', ROUND(COALESCE(v_avg_dur, 0)),
    'trend',                COALESCE(v_trend,   '[]'::jsonb),
    'pages',                COALESCE(v_pages,   '[]'::jsonb),
    'devices',              COALESCE(v_devices, '{"desktop":0,"mobile":0,"tablet":0}'::jsonb),
    'sources',              COALESCE(v_sources, '[]'::jsonb)
  );
END;
$$;

ALTER FUNCTION "public"."get_sentrisk_dashboard"("p_site_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone) OWNER TO "postgres";

COMMENT ON FUNCTION "public"."get_sentrisk_dashboard"("p_site_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone) IS 'Returns aggregated analytics for the Sentrisk /v1/dashboard endpoint';

CREATE OR REPLACE FUNCTION "public"."get_site_cookie_summary"("p_site_id" "uuid") RETURNS TABLE("category" "text", "cookie_count" bigint, "script_count" bigint)
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
    SELECT
        dc.cookie_category as category,
        COUNT(DISTINCT dc.id) as cookie_count,
        COUNT(DISTINCT ds.id) as script_count
    FROM public.detected_cookies dc
    FULL OUTER JOIN public.detected_scripts ds ON dc.site_id = ds.site_id AND dc.cookie_category = ds.category
    WHERE (dc.site_id = p_site_id OR ds.site_id = p_site_id)
    GROUP BY dc.cookie_category
    ORDER BY
        CASE dc.cookie_category
            WHEN 'necessary' THEN 1
            WHEN 'analytics' THEN 2
            WHEN 'marketing' THEN 3
            WHEN 'preferences' THEN 4
        END;
$$;

ALTER FUNCTION "public"."get_site_cookie_summary"("p_site_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_site_jurisdiction"("p_site_id" "uuid") RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT jsonb_build_object(
    'profile', (SELECT jsonb_build_object('establishment_country', p.establishment_country, 'markets', to_jsonb(p.markets), 'answers', p.answers)
                FROM public.site_legal_profiles p WHERE p.site_id = p_site_id),
    'tighten', coalesce((SELECT jsonb_object_agg(t.purpose, t.setting) FROM public.site_jurisdiction_tighten t WHERE t.site_id = p_site_id), '{}'::jsonb),
    'exceptions', coalesce((SELECT jsonb_agg(jsonb_build_object('ruleId', e.rule_id, 'jurisdiction', e.jurisdiction, 'purpose', e.purpose,
                   'legalBasis', e.legal_basis, 'assessmentRef', e.assessment_ref, 'approvedBy', e.approved_by::text,
                   'approvedAt', e.approved_at, 'expiresAt', e.expires_at) ORDER BY e.approved_at)
                FROM public.jurisdiction_exceptions e WHERE e.site_id = p_site_id AND e.expires_at > now()), '[]'::jsonb),
    'testSite', EXISTS (SELECT 1 FROM public.jurisdiction_test_sites s WHERE s.site_id = p_site_id));
$$;

ALTER FUNCTION "public"."get_site_jurisdiction"("p_site_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_social_daily"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text" DEFAULT NULL::"text", "p_segment" "jsonb" DEFAULT NULL::"jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH social AS (
    SELECT
      to_char(ts.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')                              AS day,
      lower(split_part(regexp_replace(coalesce(ts.referrer, ''), '^[a-zA-Z]+://', ''), '/', 1)) AS referrer,
      coalesce(ts.utm_source, '')   AS utm_source,
      coalesce(ts.utm_medium, '')   AS utm_medium,
      coalesce(ts.utm_campaign, '') AS utm_campaign,
      ts.session_id,
      coalesce(ts.page_views, 0)       AS pv,
      coalesce(ts.duration_seconds, 0) AS dur
    FROM public.tracking_sessions ts
    WHERE ts.site_id = p_site_id
      AND ts.started_at >= p_from::timestamp AT TIME ZONE 'UTC'
      AND ts.started_at <  (p_to + 1)::timestamp AT TIME ZONE 'UTC'
      AND ((p_path IS NULL AND p_segment IS NULL) OR public.session_matches_filters(ts, p_path, p_segment))
      AND (
        ts.referrer   ILIKE '%facebook%'  OR ts.referrer   ILIKE '%instagram%' OR
        ts.referrer   ILIKE '%linkedin%'  OR ts.referrer   ILIKE '%twitter%'   OR
        ts.referrer   ILIKE '%tiktok%'    OR ts.referrer   ILIKE '%youtube%'   OR
        ts.referrer   ILIKE '%pinterest%' OR ts.referrer   ILIKE '%reddit%'    OR
        ts.referrer   ILIKE '%lnkd.in%'   OR ts.referrer   ILIKE '%t.co/%'     OR
        ts.referrer   ILIKE '%x.com%'     OR ts.referrer   ILIKE '%youtu.be%'  OR
        ts.referrer   ILIKE '%fb.com%'    OR ts.referrer   ILIKE '%redd.it%'   OR
        ts.referrer   ILIKE '%pin.it%'    OR
        ts.utm_source ILIKE '%facebook%'  OR ts.utm_source ILIKE '%instagram%' OR
        ts.utm_source ILIKE '%linkedin%'  OR ts.utm_source ILIKE '%twitter%'   OR
        ts.utm_source ILIKE '%tiktok%'    OR ts.utm_source ILIKE '%youtube%'   OR
        ts.utm_source ILIKE '%pinterest%' OR ts.utm_source ILIKE '%reddit%'    OR
        ts.utm_source ILIKE '%fb'         OR ts.utm_source ILIKE '%ig'         OR
        ts.utm_source = 'x'
      )
  ),
  agg AS (
    SELECT day, referrer, utm_source, utm_medium, utm_campaign,
           count(*)                            AS sessions,
           count(DISTINCT session_id)          AS unique_users,
           sum(pv)                             AS page_views,
           round(avg(dur), 1)                  AS avg_duration,
           count(*) FILTER (WHERE pv <= 1)     AS bounces
    FROM social
    GROUP BY day, referrer, utm_source, utm_medium, utm_campaign
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'day', day, 'referrer', referrer, 'utm_source', utm_source,
           'utm_medium', utm_medium, 'utm_campaign', utm_campaign,
           'sessions', sessions, 'unique_users', unique_users, 'page_views', page_views,
           'avg_duration', avg_duration, 'bounces', bounces
         ) ORDER BY day, sessions DESC), '[]'::jsonb)
  INTO v_result
  FROM agg;

  RETURN v_result;
END;
$$;

ALTER FUNCTION "public"."get_social_daily"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_social_monthly"("p_site_id" "uuid", "p_year" integer) RETURNS TABLE("month" "text", "referrer" "text", "utm_source" "text", "utm_medium" "text", "utm_campaign" "text", "sessions" bigint, "unique_users" bigint, "page_views" bigint, "avg_duration" numeric, "bounces" bigint)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  -- Return empty when not authenticated or site not owned by user
  IF NOT EXISTS (
    SELECT 1 FROM sites WHERE id = p_site_id AND user_id = auth.uid()
  ) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    to_char(date_trunc('month', started_at), 'MM')   AS month,
    COALESCE(ts.referrer, '')                         AS referrer,
    COALESCE(ts.utm_source, '')                       AS utm_source,
    COALESCE(ts.utm_medium, '')                       AS utm_medium,
    COALESCE(ts.utm_campaign, '')                     AS utm_campaign,
    COUNT(*)                                          AS sessions,
    COUNT(DISTINCT ts.session_id)                     AS unique_users,
    COALESCE(SUM(ts.page_views), 0)                   AS page_views,
    COALESCE(AVG(ts.duration_seconds), 0)             AS avg_duration,
    COUNT(*) FILTER (WHERE COALESCE(ts.page_views, 0) <= 1) AS bounces
  FROM tracking_sessions ts
  WHERE
    ts.site_id = p_site_id
    AND ts.started_at >= (p_year || '-01-01')::timestamptz
    AND ts.started_at <  ((p_year + 1) || '-01-01')::timestamptz
    AND (
      ts.referrer   ILIKE '%facebook%'  OR ts.referrer   ILIKE '%instagram%' OR
      ts.referrer   ILIKE '%linkedin%'  OR ts.referrer   ILIKE '%twitter%'   OR
      ts.referrer   ILIKE '%tiktok%'    OR ts.referrer   ILIKE '%youtube%'   OR
      ts.referrer   ILIKE '%pinterest%' OR ts.referrer   ILIKE '%reddit%'    OR
      ts.utm_source ILIKE '%facebook%'  OR ts.utm_source ILIKE '%instagram%' OR
      ts.utm_source ILIKE '%linkedin%'  OR ts.utm_source ILIKE '%twitter%'   OR
      ts.utm_source ILIKE '%tiktok%'    OR ts.utm_source ILIKE '%youtube%'   OR
      ts.utm_source ILIKE '%pinterest%' OR ts.utm_source ILIKE '%reddit%'    OR
      ts.utm_source ILIKE '%fb'         OR ts.utm_source ILIKE '%ig'         OR
      ts.utm_source = 'x'
    )
  GROUP BY
    date_trunc('month', ts.started_at),
    COALESCE(ts.referrer, ''),
    COALESCE(ts.utm_source, ''),
    COALESCE(ts.utm_medium, ''),
    COALESCE(ts.utm_campaign, '')
  ORDER BY date_trunc('month', ts.started_at), sessions DESC;
END;
$$;

ALTER FUNCTION "public"."get_social_monthly"("p_site_id" "uuid", "p_year" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_social_overview"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text" DEFAULT NULL::"text", "p_segment" "jsonb" DEFAULT NULL::"jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
DECLARE
  v_result jsonb;
  v_aggregate boolean;
  v_agg jsonb := NULL;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH s AS (
    SELECT ts.id, ts.session_id, ts.started_at,
           COALESCE(ts.page_views, 0) AS page_views,
           COALESCE(ts.duration_seconds, 0) AS duration_seconds,
           lower(nullif(btrim(ts.utm_source), '')) AS src,
           lower(nullif(btrim(ts.utm_medium), '')) AS medium,
           nullif(btrim(ts.utm_campaign), '') AS campaign,
           COALESCE(public.social_network(COALESCE(nullif(ts.referrer, ''), ts.referrer_url), ts.utm_source),
                    CASE WHEN public.is_social_medium(ts.utm_medium) THEN 'other' END) AS network
    FROM public.tracking_sessions ts
    WHERE ts.site_id = p_site_id
      AND ts.started_at >= p_from AND ts.started_at < p_to + 1
      AND ((p_path IS NULL AND p_segment IS NULL) OR public.session_matches_filters(ts, p_path, p_segment))
  ),
  social AS (
    SELECT * FROM s WHERE s.network IS NOT NULL
  ),
  conv AS (
    SELECT DISTINCT ce.session_id
    FROM public.conversion_events ce
    WHERE ce.site_id = p_site_id
      AND ce.created_at >= p_from AND ce.created_at < p_to + 2
      AND ce.session_id IN (SELECT id FROM social)
  ),
  pv AS (
    SELECT v.session_id, v.viewed_at,
           COALESCE(NULLIF(regexp_replace(regexp_replace(v.url, '^https?://[^/]+', ''), '[?#].*$', ''), ''), '/') AS path
    FROM public.page_views v
    WHERE v.site_id = p_site_id
      AND v.viewed_at >= p_from AND v.viewed_at < p_to + 2
      AND v.session_id IN (SELECT id FROM social)
  ),
  keyp AS (
    SELECT DISTINCT pv.session_id FROM pv WHERE public.key_page_category(pv.path) IS NOT NULL
  ),
  landing AS (
    SELECT DISTINCT ON (pv.session_id) pv.session_id, pv.path
    FROM pv
    ORDER BY pv.session_id, pv.viewed_at
  ),
  clickid AS (
    SELECT DISTINCT so.id
    FROM social so
    WHERE EXISTS (
      SELECT 1 FROM public.unified_visitors uv
      WHERE uv.site_id = p_site_id AND uv.first_session_id = so.session_id
        AND (uv.fbclid IS NOT NULL OR uv.ttclid IS NOT NULL OR uv.li_fat_id IS NOT NULL)
    ) OR EXISTS (
      SELECT 1 FROM public.visitor_session_links l
      JOIN public.unified_visitors uv ON uv.id = l.visitor_id
      WHERE l.site_id = p_site_id AND l.human_session_id = so.id
        AND (uv.fbclid IS NOT NULL OR uv.ttclid IS NOT NULL OR uv.li_fat_id IS NOT NULL)
    )
  ),
  enriched AS (
    SELECT so.*,
           (c.session_id IS NOT NULL) AS converted,
           (k.session_id IS NOT NULL) AS key_page,
           (ci.id IS NOT NULL) AS click_id,
           (so.duration_seconds >= 10 OR so.page_views >= 2 OR c.session_id IS NOT NULL) AS engaged,
           (public.is_paid_social_medium(so.medium) OR ci.id IS NOT NULL) AS paid,
           lp.path AS landing_path
    FROM social so
    LEFT JOIN conv c ON c.session_id = so.id
    LEFT JOIN keyp k ON k.session_id = so.id
    LEFT JOIN clickid ci ON ci.id = so.id
    LEFT JOIN landing lp ON lp.session_id = so.id
  ),
  net AS (
    SELECT e.network,
           count(*)::int AS sessions,
           sum(e.page_views)::int AS page_views,
           count(*) FILTER (WHERE e.engaged)::int AS engaged,
           count(*) FILTER (WHERE e.converted)::int AS conversions,
           count(*) FILTER (WHERE e.key_page)::int AS key_page_visits,
           count(*) FILTER (WHERE e.page_views <= 1)::int AS bounces,
           sum(e.duration_seconds)::bigint AS duration_sum,
           count(*) FILTER (WHERE e.paid)::int AS paid_sessions,
           count(*) FILTER (WHERE e.click_id)::int AS click_id_sessions,
           count(*) FILTER (WHERE e.src IS NOT NULL OR e.medium IS NOT NULL)::int AS tagged_sessions
    FROM enriched e
    GROUP BY e.network
  ),
  daily AS (
    SELECT (e.started_at AT TIME ZONE 'UTC')::date AS day, e.network, count(*)::int AS sessions
    FROM enriched e
    GROUP BY 1, 2
  ),
  lp_ranked AS (
    SELECT x.network, x.path, x.sessions, x.engaged, x.conversions,
           row_number() OVER (PARTITION BY x.network ORDER BY x.sessions DESC, x.path) AS rn
    FROM (
      SELECT e.network, e.landing_path AS path, count(*)::int AS sessions,
             count(*) FILTER (WHERE e.engaged)::int AS engaged,
             count(*) FILTER (WHERE e.converted)::int AS conversions
      FROM enriched e
      WHERE e.landing_path IS NOT NULL
      GROUP BY e.network, e.landing_path
    ) x
  ),
  camp AS (
    SELECT e.network, e.src, e.medium, e.campaign,
           count(*)::int AS sessions,
           count(*) FILTER (WHERE e.engaged)::int AS engaged,
           count(*) FILTER (WHERE e.converted)::int AS conversions,
           bool_or(public.is_paid_social_medium(e.medium)) AS paid
    FROM enriched e
    WHERE e.campaign IS NOT NULL OR public.is_social_medium(e.medium) OR public.is_paid_social_medium(e.medium)
    GROUP BY e.network, e.src, e.medium, e.campaign
    ORDER BY sessions DESC, e.campaign NULLS LAST
    LIMIT 50
  )
  SELECT jsonb_build_object(
    'total_sessions', (SELECT count(*) FROM s),
    'social_sessions', (SELECT count(*) FROM social),
    'networks', COALESCE((SELECT jsonb_agg(to_jsonb(n) ORDER BY n.sessions DESC, n.network) FROM net n), '[]'::jsonb),
    'daily', COALESCE((SELECT jsonb_agg(jsonb_build_object('day', d.day, 'network', d.network, 'sessions', d.sessions) ORDER BY d.day, d.network) FROM daily d), '[]'::jsonb),
    'landing_pages', COALESCE((SELECT jsonb_agg(jsonb_build_object('network', l.network, 'path', l.path, 'sessions', l.sessions, 'engaged', l.engaged, 'conversions', l.conversions) ORDER BY l.network, l.rn) FROM lp_ranked l WHERE l.rn <= 5), '[]'::jsonb),
    'campaigns', COALESCE((SELECT jsonb_agg(jsonb_build_object('network', c.network, 'utm_source', c.src, 'utm_medium', c.medium, 'utm_campaign', c.campaign, 'sessions', c.sessions, 'engaged', c.engaged, 'conversions', c.conversions, 'paid', c.paid) ORDER BY c.sessions DESC) FROM camp c), '[]'::jsonb)
  ) INTO v_result;

  -- Consent-free aggregate counts (no per-visitor data). Not filterable by URL/segment.
  SELECT COALESCE(st.aggregate_measurement, false) INTO v_aggregate FROM public.sites st WHERE st.id = p_site_id;
  IF v_aggregate THEN
    WITH a AS (
      SELECT public.social_network(asd.referrer_domain, asd.utm_source) AS network,
             asd.utm_medium, asd.visits, asd.visitors, asd.engaged_visits
      FROM public.aggregate_sources_daily asd
      WHERE asd.site_id = p_site_id AND asd.day BETWEEN p_from AND p_to
    ),
    an AS (
      SELECT COALESCE(a.network, 'other') AS network,
             sum(a.visits)::bigint AS visits, sum(a.visitors)::bigint AS visitors,
             sum(a.engaged_visits)::bigint AS engaged_visits
      FROM a
      WHERE a.network IS NOT NULL OR public.is_social_medium(a.utm_medium)
      GROUP BY 1
    ),
    ac AS (
      SELECT COALESCE(public.social_network(acd.referrer_domain, acd.utm_source), 'other') AS network,
             sum(acd.conversions)::bigint AS conversions
      FROM public.aggregate_conversions_daily acd
      WHERE acd.site_id = p_site_id AND acd.day BETWEEN p_from AND p_to
        AND (public.social_network(acd.referrer_domain, acd.utm_source) IS NOT NULL OR public.is_social_medium(acd.utm_medium))
      GROUP BY 1
    )
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'network', COALESCE(an.network, ac.network),
             'visits', COALESCE(an.visits, 0), 'visitors', COALESCE(an.visitors, 0),
             'engaged_visits', COALESCE(an.engaged_visits, 0), 'conversions', COALESCE(ac.conversions, 0))
           ORDER BY COALESCE(an.visits, 0) DESC, COALESCE(an.network, ac.network)), '[]'::jsonb)
      INTO v_agg
    FROM an FULL JOIN ac ON ac.network = an.network;
  END IF;

  RETURN v_result || jsonb_build_object('aggregate', jsonb_build_object('enabled', COALESCE(v_aggregate, false), 'networks', COALESCE(v_agg, '[]'::jsonb)));
END;
$_$;

ALTER FUNCTION "public"."get_social_overview"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_source_breakdown"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text" DEFAULT NULL::"text", "p_segment" "jsonb" DEFAULT NULL::"jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_result jsonb;
  v_host   text;
BEGIN
  SELECT public._norm_host(s.domain) INTO v_host FROM public.sites s
   WHERE s.id = p_site_id AND s.user_id = auth.uid();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH sess AS (
    SELECT ts.id, rs.source, rs.medium,
           coalesce(ts.page_views, 0) AS pv, coalesce(ts.duration_seconds, 0) AS dur
    FROM public.tracking_sessions ts
    CROSS JOIN LATERAL public.session_source_medium(ts.referrer, ts.utm_source, ts.utm_medium, v_host) rs
    WHERE ts.site_id = p_site_id
      AND ts.started_at >= p_from AND ts.started_at < p_to + 1
      AND ((p_path IS NULL AND p_segment IS NULL) OR public.session_matches_filters(ts, p_path, p_segment))
  ),
  conv AS (
    SELECT DISTINCT ce.session_id
    FROM public.conversion_events ce
    WHERE ce.site_id = p_site_id
      AND ce.created_at >= p_from AND ce.created_at < p_to + 1
  ),
  agg AS (
    SELECT s.source, s.medium,
           count(*)                          AS sessions,
           sum(s.pv)                         AS page_views,
           count(*) FILTER (WHERE s.pv <= 1) AS bounces,
           sum(s.dur)                        AS duration_seconds,
           count(c.session_id)               AS conversions
    FROM sess s
    LEFT JOIN conv c ON c.session_id = s.id
    GROUP BY s.source, s.medium
  )
  SELECT jsonb_build_object(
    'total_sessions', (SELECT count(*) FROM sess),
    'sources', coalesce((SELECT jsonb_agg(jsonb_build_object(
                 'source', source, 'medium', medium, 'sessions', sessions, 'page_views', page_views,
                 'bounces', bounces, 'duration_seconds', duration_seconds, 'conversions', conversions
               ) ORDER BY sessions DESC, source, medium) FROM agg), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

ALTER FUNCTION "public"."get_source_breakdown"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_top_pages"("p_site_id" "uuid", "p_limit" integer DEFAULT 20) RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()
  ) THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object('url', url, 'pageViews', cnt)
      ORDER BY cnt DESC
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM (
    SELECT url, COUNT(*) AS cnt
    FROM public.page_views
    WHERE site_id = p_site_id
      AND url NOT LIKE '%wp-admin%'
      AND url NOT LIKE '%wp-login%'
      AND url NOT LIKE '%elementor-preview%'
      AND url NOT LIKE '%preview=true%'
    GROUP BY url
    ORDER BY cnt DESC
    LIMIT p_limit
  ) sub;

  RETURN v_result;
END;
$$;

ALTER FUNCTION "public"."get_top_pages"("p_site_id" "uuid", "p_limit" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_top_pages"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_limit" integer DEFAULT 10, "p_path" "text" DEFAULT NULL::"text", "p_segment" "jsonb" DEFAULT NULL::"jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  WITH pv AS (
    SELECT pv.url, pv.title
    FROM public.page_views pv
    WHERE pv.site_id = p_site_id
      AND pv.viewed_at >= p_from AND pv.viewed_at < p_to + 1
      AND pv.url NOT LIKE '%wp-admin%' AND pv.url NOT LIKE '%wp-login%'
      AND pv.url NOT LIKE '%elementor-preview%' AND pv.url NOT LIKE '%elementor=%'
      AND pv.url NOT LIKE '%preview=true%'
      AND (p_path IS NULL OR regexp_replace(pv.url, '^https?://[^/]+', '') LIKE public.path_like_prefix(p_path))
      AND (p_segment IS NULL OR EXISTS (
        SELECT 1 FROM public.tracking_sessions ts
        WHERE ts.id = pv.session_id AND public.session_matches_filters(ts, NULL, p_segment)))
  ),
  grouped AS (
    SELECT url, max(title) FILTER (WHERE title IS NOT NULL AND title <> '') AS title, count(*) AS views
    FROM pv
    GROUP BY url
    ORDER BY views DESC, url
    LIMIT greatest(1, least(coalesce(p_limit, 10), 500))
  )
  SELECT jsonb_build_object(
    'total_views', (SELECT count(*) FROM pv),
    'pages', coalesce((SELECT jsonb_agg(jsonb_build_object('url', url, 'title', title, 'views', views)
                                        ORDER BY views DESC, url) FROM grouped), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

ALTER FUNCTION "public"."get_top_pages"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_limit" integer, "p_path" "text", "p_segment" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_top_paths"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_limit" integer DEFAULT 30) RETURNS TABLE("path" "text", "views" bigint)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not authorised' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT p.path, count(*) AS views
  FROM (
    SELECT COALESCE(NULLIF(regexp_replace(regexp_replace(pv.url, '^https?://[^/]+', ''), '[?#].*$', ''), ''), '/') AS path
    FROM public.page_views pv
    WHERE pv.site_id = p_site_id
      AND pv.viewed_at >= p_from AND pv.viewed_at < p_to + 1
      AND pv.url NOT LIKE '%wp-admin%' AND pv.url NOT LIKE '%wp-login%'
      AND pv.url NOT LIKE '%elementor-preview%' AND pv.url NOT LIKE '%elementor=%'
      AND pv.url NOT LIKE '%preview=true%'
  ) p
  GROUP BY p.path
  ORDER BY views DESC, p.path
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 30), 1), 100);
END;
$_$;

ALTER FUNCTION "public"."get_top_paths"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_limit" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."get_visitor_profile"("p_visitor_id" "uuid") RETURNS TABLE("visitor_id" "uuid", "site_id" "uuid", "visitor_fingerprint" "text", "visitor_type" "text", "ai_agent_type" "text", "total_sessions" integer, "total_pageviews" integer, "total_conversions" integer, "engagement_score" double precision, "recency_score" double precision, "frequency_score" double precision, "segments" "text"[], "primary_segment" "text", "rfm_segment" "text", "first_seen_at" timestamp with time zone, "last_seen_at" timestamp with time zone, "first_referrer" "text", "first_utm_source" "text", "last_referrer" "text", "primary_device_type" "text", "primary_browser" "text", "country_code" "text")
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT
    id as visitor_id,
    site_id,
    visitor_fingerprint,
    visitor_type,
    ai_agent_type,

    total_sessions,
    total_pageviews,
    total_conversions,
    engagement_score,
    recency_score,
    frequency_score,

    segments,
    primary_segment,
    rfm_segment,

    first_seen_at,
    last_seen_at,

    first_referrer,
    first_utm_source,
    last_referrer,

    primary_device_type,
    primary_browser,
    country_code
  FROM public.unified_visitors
  WHERE id = p_visitor_id;
$$;

ALTER FUNCTION "public"."get_visitor_profile"("p_visitor_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."gsc_cron_secret_matches"("p_secret" "text") RETURNS boolean
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  IF p_secret IS NULL OR length(p_secret) < 32 THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM vault.decrypted_secrets
    WHERE name = 'gsc_sync_cron_secret' AND decrypted_secret = p_secret
  );
EXCEPTION WHEN undefined_table OR invalid_schema_name THEN
  RETURN false;
END;
$$;

ALTER FUNCTION "public"."gsc_cron_secret_matches"("p_secret" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."guard_ga_property_id"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.ga_property_id IS NOT DISTINCT FROM OLD.ga_property_id THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.ga_property_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF current_user IN ('anon', 'authenticated') AND NOT coalesce(public.has_role(auth.uid(), 'admin'), false) THEN
    RAISE EXCEPTION 'ga_property_id_locked'
      USING ERRCODE = 'insufficient_privilege',
            HINT = 'The GA4 property is set by CortIQ support until Google sign-in is available.';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."guard_ga_property_id"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."handle_new_user"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name, avatar_url)
  VALUES (new.id, new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'avatar_url');
  RETURN new;
END;
$$;

ALTER FUNCTION "public"."handle_new_user"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."handle_new_user_organization"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  new_org_id UUID;
  user_email TEXT;
  org_slug TEXT;
BEGIN
  user_email := NEW.email;
  org_slug := LOWER(REPLACE(SPLIT_PART(user_email, '@', 1), '.', '-')) || '-' || SUBSTRING(NEW.id::TEXT, 1, 8);

  -- Create personal organization
  INSERT INTO public.organizations (name, slug, billing_email)
  VALUES (
    COALESCE(NEW.raw_user_meta_data->>'full_name', SPLIT_PART(user_email, '@', 1)) || '''s Organization',
    org_slug,
    user_email
  )
  RETURNING id INTO new_org_id;

  -- Add user as owner
  INSERT INTO public.organization_members (organization_id, user_id, role)
  VALUES (new_org_id, NEW.id, 'owner');

  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."handle_new_user_organization"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."has_role"("_user_id" "uuid", "_role" "public"."app_role") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles
    WHERE user_id = _user_id
      AND role = _role
  )
$$;

ALTER FUNCTION "public"."has_role"("_user_id" "uuid", "_role" "public"."app_role") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."increment_heatmap_grid_intensity"("p_site_id" "uuid", "p_url" "text", "p_device_type" "text", "p_grid_x" integer, "p_grid_y" integer, "p_type" "text", "p_date" "date", "p_viewport_width" integer DEFAULT NULL::integer, "p_viewport_height" integer DEFAULT NULL::integer) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  UPDATE public.heatmap_data
  SET intensity = intensity + 1
  WHERE site_id = p_site_id
    AND url = p_url
    AND device_type = p_device_type
    AND grid_x = p_grid_x
    AND grid_y = p_grid_y
    AND interaction_type = p_type
    AND date = p_date;

  -- If no row was updated, insert a new one
  IF NOT FOUND THEN
    INSERT INTO public.heatmap_data (
      site_id, url, device_type, grid_x, grid_y,
      interaction_type, intensity, date, viewport_width, viewport_height
    ) VALUES (
      p_site_id, p_url, p_device_type, p_grid_x, p_grid_y,
      p_type, 1, p_date, p_viewport_width, p_viewport_height
    ) ON CONFLICT DO NOTHING;
  END IF;
END;
$$;

ALTER FUNCTION "public"."increment_heatmap_grid_intensity"("p_site_id" "uuid", "p_url" "text", "p_device_type" "text", "p_grid_x" integer, "p_grid_y" integer, "p_type" "text", "p_date" "date", "p_viewport_width" integer, "p_viewport_height" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."increment_heatmap_intensity"("p_site_id" "uuid", "p_url" "text", "p_device_type" "text", "p_x" integer, "p_y" integer, "p_type" "text", "p_date" "date") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  UPDATE public.heatmap_data
  SET intensity = intensity + 1
  WHERE site_id = p_site_id
    AND url = p_url
    AND device_type = p_device_type
    AND x_coordinate = p_x
    AND y_coordinate = p_y
    AND interaction_type = p_type
    AND date = p_date;

  -- If no row was updated, insert a new one
  IF NOT FOUND THEN
    INSERT INTO public.heatmap_data (
      site_id, url, device_type, x_coordinate, y_coordinate,
      interaction_type, intensity, date
    ) VALUES (
      p_site_id, p_url, p_device_type, p_x, p_y, p_type, 1, p_date
    ) ON CONFLICT DO NOTHING;
  END IF;
END;
$$;

ALTER FUNCTION "public"."increment_heatmap_intensity"("p_site_id" "uuid", "p_url" "text", "p_device_type" "text", "p_x" integer, "p_y" integer, "p_type" "text", "p_date" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."increment_link_click"("p_site_id" "uuid", "p_page_path" "text", "p_link_kind" "text", "p_link_key" "text", "p_link_label" "text", "p_device_type" "text", "p_day" "date") RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  INSERT INTO public.link_click_counts
    (site_id, page_path, link_kind, link_key, link_label, device_type, day, click_count)
  VALUES
    (p_site_id, p_page_path, p_link_kind, p_link_key, p_link_label, p_device_type, p_day, 1)
  ON CONFLICT (site_id, page_path, link_kind, link_key, device_type, day)
  DO UPDATE SET click_count = public.link_click_counts.click_count + 1, updated_at = now();
$$;

ALTER FUNCTION "public"."increment_link_click"("p_site_id" "uuid", "p_page_path" "text", "p_link_kind" "text", "p_link_key" "text", "p_link_label" "text", "p_device_type" "text", "p_day" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."increment_navigation_clicks"("p_site_id" "uuid", "p_menu_item_id" integer, "p_menu_title" "text", "p_menu_url" "text", "p_device_type" "text", "p_date" "date") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  UPDATE public.navigation_analytics
  SET click_count = click_count + 1,
      updated_at = now()
  WHERE site_id = p_site_id
    AND menu_item_id = p_menu_item_id
    AND device_type = p_device_type
    AND date = p_date;

  -- If no row was updated, insert a new one
  IF NOT FOUND THEN
    INSERT INTO public.navigation_analytics (
      site_id, menu_item_id, menu_title, menu_url,
      click_count, device_type, date
    ) VALUES (
      p_site_id, p_menu_item_id, p_menu_title, p_menu_url,
      1, p_device_type, p_date
    ) ON CONFLICT DO NOTHING;
  END IF;
END;
$$;

ALTER FUNCTION "public"."increment_navigation_clicks"("p_site_id" "uuid", "p_menu_item_id" integer, "p_menu_title" "text", "p_menu_url" "text", "p_device_type" "text", "p_date" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."increment_server_log_analytics"("p_site_id" "uuid", "p_date" "date", "p_url" "text", "p_device_type" "text", "p_browser" "text", "p_country_code" "text", "p_referrer_domain" "text", "p_load_time_ms" integer, "p_status_code" integer) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  INSERT INTO public.server_log_analytics (
    site_id, date, url, device_type, browser, country_code,
    referrer_domain, page_views, unique_visitors, avg_load_time_ms,
    status_2xx, status_3xx, status_4xx, status_5xx
  ) VALUES (
    p_site_id, p_date, p_url, p_device_type, p_browser, p_country_code,
    p_referrer_domain, 1, 1, p_load_time_ms,
    CASE WHEN p_status_code BETWEEN 200 AND 299 THEN 1 ELSE 0 END,
    CASE WHEN p_status_code BETWEEN 300 AND 399 THEN 1 ELSE 0 END,
    CASE WHEN p_status_code BETWEEN 400 AND 499 THEN 1 ELSE 0 END,
    CASE WHEN p_status_code >= 500 THEN 1 ELSE 0 END
  )
  ON CONFLICT (site_id, date, url, device_type, browser, country_code, referrer_domain)
  DO UPDATE SET
    page_views = server_log_analytics.page_views + 1,
    unique_visitors = server_log_analytics.unique_visitors + 1,
    avg_load_time_ms = (server_log_analytics.avg_load_time_ms * server_log_analytics.page_views + p_load_time_ms) / (server_log_analytics.page_views + 1),
    status_2xx = server_log_analytics.status_2xx + CASE WHEN p_status_code BETWEEN 200 AND 299 THEN 1 ELSE 0 END,
    status_3xx = server_log_analytics.status_3xx + CASE WHEN p_status_code BETWEEN 300 AND 399 THEN 1 ELSE 0 END,
    status_4xx = server_log_analytics.status_4xx + CASE WHEN p_status_code BETWEEN 400 AND 499 THEN 1 ELSE 0 END,
    status_5xx = server_log_analytics.status_5xx + CASE WHEN p_status_code >= 500 THEN 1 ELSE 0 END,
    updated_at = now();
END;
$$;

ALTER FUNCTION "public"."increment_server_log_analytics"("p_site_id" "uuid", "p_date" "date", "p_url" "text", "p_device_type" "text", "p_browser" "text", "p_country_code" "text", "p_referrer_domain" "text", "p_load_time_ms" integer, "p_status_code" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."ingest_aggregate_country"("p_site_id" "uuid", "p_country" "text", "p_now" timestamp with time zone DEFAULT "now"()) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
DECLARE
  v_c text := upper(coalesce(trim(p_country), ''));
BEGIN
  IF v_c !~ '^[A-Z]{2}$' OR v_c IN ('XX', 'T1') THEN v_c := ''; END IF;
  INSERT INTO public.aggregate_countries_daily (site_id, day, country, pageviews)
  VALUES (p_site_id, (p_now AT TIME ZONE 'UTC')::date, v_c, 1)
  ON CONFLICT (site_id, day, country) DO UPDATE SET pageviews = public.aggregate_countries_daily.pageviews + 1;
END;
$_$;

ALTER FUNCTION "public"."ingest_aggregate_country"("p_site_id" "uuid", "p_country" "text", "p_now" timestamp with time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."ingest_aggregate_goal_country"("p_site_id" "uuid", "p_country" "text", "p_goal_id" "text", "p_now" timestamp with time zone DEFAULT "now"()) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
DECLARE
  v_c text := upper(coalesce(trim(p_country), ''));
BEGIN
  IF v_c !~ '^[A-Z]{2}$' OR v_c IN ('XX', 'T1') THEN v_c := ''; END IF;
  INSERT INTO public.aggregate_goal_countries_daily (site_id, day, country, goal_id, conversions)
  VALUES (p_site_id, (p_now AT TIME ZONE 'UTC')::date, v_c, p_goal_id, 1)
  ON CONFLICT (site_id, day, country, goal_id) DO UPDATE SET conversions = public.aggregate_goal_countries_daily.conversions + 1;
END $_$;

ALTER FUNCTION "public"."ingest_aggregate_goal_country"("p_site_id" "uuid", "p_country" "text", "p_goal_id" "text", "p_now" timestamp with time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."ingest_aggregate_hit"("p_site_id" "uuid", "p_hash" "text", "p_kind" "text", "p_path" "text", "p_referrer_domain" "text", "p_utm_source" "text", "p_utm_medium" "text", "p_utm_campaign" "text", "p_device" "text", "p_goal_id" "text", "p_goal_name" "text", "p_value" numeric, "p_now" timestamp with time zone DEFAULT "now"()) RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  burst_max    constant int := 3;
  burst_window constant interval := interval '10 seconds';
  engaged_ms   constant bigint := 10000;
  max_ping_ms  constant bigint := 1800000;
  v_day  date := (p_now AT TIME ZONE 'UTC')::date;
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
    (site_id, day, visitor_hash, visit_started_at, last_seen_at, referrer_domain, utm_source, utm_medium, utm_campaign, device, goals_hit, entry_path, visit_pageviews)
  VALUES (p_site_id, v_day, p_hash, p_now, p_now, v_ref, v_src, v_med, v_cmp, v_dev, '{}', v_path, CASE WHEN p_kind = 'pageview' THEN 1 ELSE 0 END)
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

ALTER FUNCTION "public"."ingest_aggregate_hit"("p_site_id" "uuid", "p_hash" "text", "p_kind" "text", "p_path" "text", "p_referrer_domain" "text", "p_utm_source" "text", "p_utm_medium" "text", "p_utm_campaign" "text", "p_device" "text", "p_goal_id" "text", "p_goal_name" "text", "p_value" numeric, "p_now" timestamp with time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."ingest_csp_report"("p_document_path" "text", "p_directive" "text", "p_blocked" "text", "p_source" "text", "p_disposition" "text") RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  INSERT INTO public.csp_reports (document_path, directive, blocked, source, disposition)
  VALUES (left(p_document_path, 512), left(p_directive, 40), left(coalesce(p_blocked, ''), 300),
          left(coalesce(p_source, ''), 300), CASE WHEN p_disposition = 'report' THEN 'report' ELSE 'enforce' END)
  ON CONFLICT (day, document_path, directive, blocked, source, disposition)
  DO UPDATE SET count = public.csp_reports.count + 1, last_seen = now();
$$;

ALTER FUNCTION "public"."ingest_csp_report"("p_document_path" "text", "p_directive" "text", "p_blocked" "text", "p_source" "text", "p_disposition" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."ingest_gtm_audit_stats"("p_keys" "text"[], "p_counts" integer[]) RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $_$
  INSERT INTO public.gtm_audit_stats_daily (key, count)
  SELECT u.k, least(sum(u.c), 500)::int
  FROM unnest(p_keys[1:200], p_counts[1:200]) AS u(k, c)
  WHERE u.k ~ '^[a-z0-9:_.+-]{1,80}$' AND u.c > 0
  GROUP BY u.k
  ON CONFLICT (day, key) DO UPDATE SET count = public.gtm_audit_stats_daily.count + EXCLUDED.count;
$_$;

ALTER FUNCTION "public"."ingest_gtm_audit_stats"("p_keys" "text"[], "p_counts" integer[]) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."ingest_pageview"("p_url" "text", "p_session" "text", "p_device" "text", "p_referrer" "text", "p_viewed_at" timestamp with time zone, "p_country" "text" DEFAULT NULL::"text", "p_browser" "text" DEFAULT NULL::"text", "p_os" "text" DEFAULT NULL::"text", "p_region" "text" DEFAULT NULL::"text", "p_geo_source" "text" DEFAULT NULL::"text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $_$
DECLARE
  v_host    text;
  v_site    uuid;
  v_timeout integer;
  v_sess    uuid;
  v_ts      timestamptz := coalesce(p_viewed_at, now());
  v_country text := upper(trim(p_country));
  v_region  text := upper(trim(p_region));
  v_source  text := lower(trim(p_geo_source));
  v_browser text := nullif(left(trim(p_browser), 40), '');
  v_os      text := nullif(left(trim(p_os), 40), '');
BEGIN
  IF p_url IS NULL OR p_session IS NULL THEN RETURN; END IF;

  -- Cloudflare sends XX for unknown and T1 for Tor; anything not alpha-2 is dropped.
  IF v_country IS NULL OR v_country !~ '^[A-Z]{2}$' OR v_country IN ('XX', 'T1') THEN
    v_country := NULL;
  END IF;
  IF v_country NOT IN ('US', 'CA') OR v_country IS NULL OR v_region !~ '^[A-Z0-9]{1,3}$' THEN
    v_region := NULL;
  END IF;
  IF v_source IS NULL OR v_source NOT IN ('ip', 'timezone', 'unknown') THEN
    v_source := 'unknown';
  END IF;
  IF v_country IS NULL THEN v_source := 'unknown'; END IF;

  v_host := public._norm_host(p_url);
  IF v_host = '' THEN RETURN; END IF;

  SELECT id, coalesce(session_timeout_minutes, 30) INTO v_site, v_timeout
    FROM sites WHERE public._norm_host(domain) = v_host LIMIT 1;
  IF v_site IS NULL THEN RETURN; END IF;

  SELECT id INTO v_sess FROM tracking_sessions
    WHERE site_id = v_site AND session_id = p_session
      AND coalesce(last_activity, started_at) > v_ts - make_interval(mins => v_timeout)
    ORDER BY started_at DESC LIMIT 1;

  IF v_sess IS NULL THEN
    INSERT INTO tracking_sessions (site_id, session_id, device_type, browser, os, referrer, started_at,
                                   last_activity, page_views, country_code, region_code, geo_source,
                                   utm_source, utm_medium, utm_campaign, utm_term, utm_content)
    VALUES (v_site, p_session, p_device, v_browser, v_os, p_referrer, v_ts, v_ts, 1, v_country, v_region, v_source,
            public._url_param(p_url, 'utm_source'), public._url_param(p_url, 'utm_medium'),
            public._url_param(p_url, 'utm_campaign'), public._url_param(p_url, 'utm_term'),
            public._url_param(p_url, 'utm_content'))
    RETURNING id INTO v_sess;
  ELSE
    -- A session keeps the geo, browser, OS and UTM tags of its first page view; a later view
    -- fills geo only if the first had none.
    UPDATE tracking_sessions
      SET page_views    = coalesce(page_views, 0) + 1,
          last_activity = greatest(last_activity, v_ts),
          duration_seconds = greatest(0, extract(epoch FROM (greatest(last_activity, v_ts) - started_at))::int),
          region_code   = CASE WHEN country_code IS NULL THEN v_region ELSE region_code END,
          geo_source    = CASE WHEN country_code IS NULL THEN v_source ELSE geo_source END,
          country_code  = coalesce(country_code, v_country),
          browser       = coalesce(browser, v_browser),
          os            = coalesce(os, v_os)
    WHERE id = v_sess;
  END IF;

  INSERT INTO page_views (site_id, session_id, url, viewed_at, referrer)
  VALUES (v_site, v_sess, p_url, v_ts, p_referrer);
END;
$_$;

ALTER FUNCTION "public"."ingest_pageview"("p_url" "text", "p_session" "text", "p_device" "text", "p_referrer" "text", "p_viewed_at" timestamp with time zone, "p_country" "text", "p_browser" "text", "p_os" "text", "p_region" "text", "p_geo_source" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_ai_assistant_referral"("p_host" "text", "p_utm_source" "text") RETURNS boolean
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $_$
  SELECT coalesce(lower(p_host) ~ '(^|\.)(chat\.openai\.com|chatgpt\.com|perplexity\.ai|claude\.ai|gemini\.google\.com|bard\.google\.com)$', false)
      OR coalesce(lower(p_utm_source) IN ('chatgpt', 'chatgpt.com', 'perplexity', 'claude', 'gemini', 'bard'), false);
$_$;

ALTER FUNCTION "public"."is_ai_assistant_referral"("p_host" "text", "p_utm_source" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_jurisdiction_method"("p_method" "text") RETURNS boolean
    LANGUAGE "sql" IMMUTABLE PARALLEL SAFE
    SET "search_path" TO ''
    AS $$ SELECT coalesce(p_method = ANY (ARRAY['cookie_or_storage', 'ip_address', 'click_id', 'hashed_contact', 'server_upload', 'device_signals']::text[]), false) $$;

ALTER FUNCTION "public"."is_jurisdiction_method"("p_method" "text") OWNER TO "postgres";

COMMENT ON FUNCTION "public"."is_jurisdiction_method"("p_method" "text") IS 'Processing method (spec 2026-12-02 §7.2). Generated from _shared/jurisdiction/methods.ts.';

CREATE OR REPLACE FUNCTION "public"."is_org_admin"("org_id" "uuid") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.organization_members
    WHERE organization_id = org_id
    AND user_id = auth.uid()
    AND role IN ('owner', 'admin')
  )
$$;

ALTER FUNCTION "public"."is_org_admin"("org_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_org_member"("org_id" "uuid", "min_role" "public"."org_role" DEFAULT 'viewer'::"public"."org_role") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.organization_members
    WHERE organization_id = org_id
    AND user_id = auth.uid()
    AND role >= min_role
  )
$$;

ALTER FUNCTION "public"."is_org_member"("org_id" "uuid", "min_role" "public"."org_role") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_paid_social_medium"("p_medium" "text") RETURNS boolean
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
  SELECT lower(btrim(coalesce(p_medium, ''))) IN
    ('cpc', 'ppc', 'paid-social', 'display', 'paid', 'paid_social', 'paidsocial', 'social-paid', 'social_paid', 'cpm', 'cpv')
$$;

ALTER FUNCTION "public"."is_paid_social_medium"("p_medium" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_reported_channel"("p" "text") RETURNS boolean
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
  SELECT coalesce(p IN ('organic_search', 'paid_search', 'paid_social', 'social', 'email', 'referral', 'direct',
                        'ai_assistant', 'podcast', 'community', 'event', 'colleague_or_friend', 'other'), false)
$$;

ALTER FUNCTION "public"."is_reported_channel"("p" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_social_medium"("p_medium" "text") RETURNS boolean
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
  SELECT lower(btrim(coalesce(p_medium, ''))) IN
    ('social', 'social-network', 'social_network', 'social-media', 'social_media', 'socialmedia', 'sm', 'sm-organic',
     'organic-social', 'organic_social', 'paid-social', 'paid_social', 'paidsocial', 'social-paid', 'social_paid')
$$;

ALTER FUNCTION "public"."is_social_medium"("p_medium" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."is_valid_reported_channel_map"("p" "jsonb") RETURNS boolean
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
  SELECT CASE WHEN p IS NULL OR jsonb_typeof(p) <> 'object' THEN false ELSE
    (SELECT count(*) FROM jsonb_object_keys(p)) <= 50
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_each(p) e
      WHERE length(btrim(e.key)) NOT BETWEEN 1 AND 100
         OR jsonb_typeof(e.value) <> 'string'
         OR NOT public.is_reported_channel(e.value #>> '{}')
    ) END
$$;

ALTER FUNCTION "public"."is_valid_reported_channel_map"("p" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."jurisdiction_decisions_retention"() RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE n integer;
BEGIN
  DELETE FROM public.jurisdiction_decisions_daily WHERE day < (now() AT TIME ZONE 'UTC')::date - 400;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

ALTER FUNCTION "public"."jurisdiction_decisions_retention"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."key_page_category"("p_path" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $_$
  SELECT CASE
    WHEN p_path ~* '/(order-received|thank-you|thankyou|thanks|tack|tack-for-din-bestallning|orderbekraftelse)(/|$)' THEN 'confirmation'
    WHEN p_path ~* '/(checkout|kassa|kassan)(/|$)' THEN 'checkout'
    WHEN p_path ~* '/(cart|basket|varukorg|kundvagn)(/|$)' THEN 'cart'
    WHEN p_path ~* '/(contact|contact-us|contacts|kontakt|kontakta|kontakta-oss|kontakt-oss)(/|$)' THEN 'contact'
  END
$_$;

ALTER FUNCTION "public"."key_page_category"("p_path" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."link_session_to_visitor"("p_visitor_id" "uuid", "p_site_id" "uuid", "p_session_type" "text", "p_session_id" "uuid", "p_pageviews" integer DEFAULT 0, "p_events" integer DEFAULT 0, "p_duration_seconds" integer DEFAULT 0, "p_had_conversion" boolean DEFAULT false) RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_link_id UUID;
  v_started_at TIMESTAMP WITH TIME ZONE;
BEGIN
  -- Get session start time
  IF p_session_type = 'human' THEN
    SELECT started_at INTO v_started_at
    FROM public.tracking_sessions
    WHERE id = p_session_id;
  ELSE
    SELECT started_at INTO v_started_at
    FROM public.ai_agent_sessions
    WHERE id = p_session_id;
  END IF;

  -- Insert or update link
  INSERT INTO public.visitor_session_links (
    visitor_id,
    site_id,
    session_type,
    human_session_id,
    ai_agent_session_id,
    started_at,
    duration_seconds,
    pageviews,
    events,
    had_conversion
  ) VALUES (
    p_visitor_id,
    p_site_id,
    p_session_type,
    CASE WHEN p_session_type = 'human' THEN p_session_id ELSE NULL END,
    CASE WHEN p_session_type = 'ai_agent' THEN p_session_id ELSE NULL END,
    COALESCE(v_started_at, now()),
    p_duration_seconds,
    p_pageviews,
    p_events,
    p_had_conversion
  )
  ON CONFLICT (visitor_id, COALESCE(human_session_id, '00000000-0000-0000-0000-000000000000'::UUID), COALESCE(ai_agent_session_id, '00000000-0000-0000-0000-000000000000'::UUID))
  DO UPDATE SET
    duration_seconds = EXCLUDED.duration_seconds,
    pageviews = EXCLUDED.pageviews,
    events = EXCLUDED.events,
    had_conversion = EXCLUDED.had_conversion
  RETURNING id INTO v_link_id;

  -- Update visitor metrics
  PERFORM public.update_visitor_metrics(p_visitor_id);

  RETURN v_link_id;
END;
$$;

ALTER FUNCTION "public"."link_session_to_visitor"("p_visitor_id" "uuid", "p_site_id" "uuid", "p_session_type" "text", "p_session_id" "uuid", "p_pageviews" integer, "p_events" integer, "p_duration_seconds" integer, "p_had_conversion" boolean) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."log_api_usage"("p_api_key_id" "uuid", "p_endpoint" "text", "p_method" "text", "p_status_code" integer, "p_response_time_ms" integer, "p_request_ip" "text", "p_user_agent" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  INSERT INTO api_key_usage (
    api_key_id,
    endpoint,
    method,
    status_code,
    response_time_ms,
    request_ip,
    user_agent
  ) VALUES (
    p_api_key_id,
    p_endpoint,
    p_method,
    p_status_code,
    p_response_time_ms,
    p_request_ip,
    p_user_agent
  );
END;
$$;

ALTER FUNCTION "public"."log_api_usage"("p_api_key_id" "uuid", "p_endpoint" "text", "p_method" "text", "p_status_code" integer, "p_response_time_ms" integer, "p_request_ip" "text", "p_user_agent" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."log_ga_property_change"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.ga_property_id IS NOT DISTINCT FROM OLD.ga_property_id THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'INSERT' AND NEW.ga_property_id IS NULL THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.ga_property_changes (site_id, old_property_id, new_property_id, changed_by, changed_role)
  VALUES (NEW.id, CASE WHEN TG_OP = 'UPDATE' THEN OLD.ga_property_id END, NEW.ga_property_id,
          auth.uid(), coalesce(nullif(current_setting('role', true), 'none'), session_user));
  RETURN NULL;
END;
$$;

ALTER FUNCTION "public"."log_ga_property_change"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."log_jurisdiction_decision"("p_site_id" "uuid", "p_fn" "text", "p_purpose" "text", "p_country" "text", "p_rule_id" "text", "p_outcome" "text", "p_reason" "text", "p_evidence" "text", "p_enforced" boolean, "p_count" integer DEFAULT 1, "p_now" timestamp with time zone DEFAULT "now"()) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
DECLARE
  v_c text := upper(coalesce(trim(p_country), ''));
  v_n integer := coalesce(p_count, 1);
BEGIN
  IF v_n < 0 THEN
    RAISE EXCEPTION 'negative_count' USING ERRCODE = '22023';
  END IF;
  IF v_c !~ '^[A-Z]{2}$' OR v_c IN ('XX', 'T1') THEN v_c := ''; END IF;
  INSERT INTO public.jurisdiction_decisions_daily (site_id, day, fn, purpose, country, rule_id, outcome, reason, evidence, enforced, count)
  -- No usable rule = the baseline decided (the common case while nothing is approved); '' would fail the CHECK.
  VALUES (p_site_id, (p_now AT TIME ZONE 'UTC')::date, p_fn, p_purpose, v_c, left(coalesce(nullif(trim(p_rule_id), ''), 'baseline'), 200),
          p_outcome, p_reason, p_evidence, coalesce(p_enforced, false), v_n)
  ON CONFLICT (site_id, day, fn, purpose, country, rule_id, outcome, reason, evidence, enforced)
  DO UPDATE SET count = public.jurisdiction_decisions_daily.count + EXCLUDED.count;
END $_$;

ALTER FUNCTION "public"."log_jurisdiction_decision"("p_site_id" "uuid", "p_fn" "text", "p_purpose" "text", "p_country" "text", "p_rule_id" "text", "p_outcome" "text", "p_reason" "text", "p_evidence" "text", "p_enforced" boolean, "p_count" integer, "p_now" timestamp with time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."log_security_event"("p_action" "text", "p_resource_type" "text", "p_resource_id" "text" DEFAULT NULL::"text", "p_details" "jsonb" DEFAULT NULL::"jsonb", "p_severity" "text" DEFAULT 'medium'::"text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
    INSERT INTO public.security_audit_log (
        user_id,
        action,
        resource_type,
        resource_id,
        details,
        severity
    ) VALUES (
        auth.uid(),
        p_action,
        p_resource_type,
        p_resource_id,
        p_details,
        p_severity
    );
END;
$$;

ALTER FUNCTION "public"."log_security_event"("p_action" "text", "p_resource_type" "text", "p_resource_id" "text", "p_details" "jsonb", "p_severity" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."match_bot"("p_user_agent" "text" DEFAULT NULL::"text", "p_ip" "text" DEFAULT NULL::"text") RETURNS TABLE("bot_catalog_id" "uuid", "bot_name" "text", "bot_display_name" "text", "bot_category" "text", "detection_method" "text", "confidence" numeric)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_ip inet;
BEGIN
  -- Layer 1: UA pattern matching (highest confidence, cheapest)
  IF p_user_agent IS NOT NULL AND trim(p_user_agent) <> '' THEN
    RETURN QUERY
    SELECT
      bc.id,
      bc.name,
      bc.display_name,
      bc.category,
      'ua_match'::TEXT,
      1.0::NUMERIC
    FROM public.bot_catalog bc
    WHERE bc.is_active = true
      AND array_length(bc.ua_patterns, 1) > 0
      AND EXISTS (
        SELECT 1 FROM unnest(bc.ua_patterns) AS pat
        WHERE lower(p_user_agent) LIKE '%' || lower(pat) || '%'
      )
    ORDER BY bc.match_order, bc.created_at
    LIMIT 1;

    IF FOUND THEN RETURN; END IF;
  END IF;

  -- Layer 2: IP range / reputation matching
  IF p_ip IS NOT NULL AND trim(p_ip) <> '' THEN
    BEGIN
      v_ip := split_part(trim(p_ip), ',', 1)::inet;
    EXCEPTION WHEN OTHERS THEN
      -- Invalid IP — skip silently
      RETURN;
    END;

    RETURN QUERY
    SELECT
      bc.id,
      bc.name,
      bc.display_name,
      bc.category,
      'ip_match'::TEXT,
      0.85::NUMERIC
    FROM public.bot_catalog bc
    WHERE bc.is_active = true
      AND array_length(bc.ip_ranges, 1) > 0
      AND EXISTS (
        SELECT 1 FROM unnest(bc.ip_ranges) AS rng
        WHERE v_ip <<= rng::cidr
      )
    ORDER BY bc.match_order, bc.created_at
    LIMIT 1;
  END IF;
END;
$$;

ALTER FUNCTION "public"."match_bot"("p_user_agent" "text", "p_ip" "text") OWNER TO "postgres";

COMMENT ON FUNCTION "public"."match_bot"("p_user_agent" "text", "p_ip" "text") IS 'Matches a request against the bot catalog using UA patterns (confidence 1.0) then IP ranges (0.85). Returns empty if no match. Called from Edge Functions.';

CREATE OR REPLACE FUNCTION "public"."match_ip_segment"("p_company_id" "uuid", "p_ip" "text") RETURNS TABLE("segment_id" "uuid", "segment_name" "text", "segment_category" "text", "segment_color" "text", "intranet_mode" boolean)
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_ip inet;
BEGIN
  -- Silently reject invalid or empty IPs
  IF p_ip IS NULL OR trim(p_ip) = '' THEN RETURN; END IF;

  BEGIN
    -- Strip X-Forwarded-For prefix if present
    v_ip := split_part(trim(p_ip), ',', 1)::inet;
  EXCEPTION WHEN OTHERS THEN
    RETURN;
  END;

  RETURN QUERY
  SELECT
    s.id,
    s.name,
    s.category,
    s.color,
    s.intranet_mode
  FROM public.ip_segments s
  WHERE s.company_id = p_company_id
    AND s.is_active = true
    AND EXISTS (
      SELECT 1
      FROM unnest(s.ip_ranges) AS raw_range
      WHERE v_ip <<= raw_range::cidr
    )
  ORDER BY s.created_at
  LIMIT 1;
END;
$$;

ALTER FUNCTION "public"."match_ip_segment"("p_company_id" "uuid", "p_ip" "text") OWNER TO "postgres";

COMMENT ON FUNCTION "public"."match_ip_segment"("p_company_id" "uuid", "p_ip" "text") IS 'Returns the first active ip_segment whose CIDR ranges contain the given IP. Called by Edge Functions before writing event metadata. Returns empty if no match or invalid IP.';

CREATE OR REPLACE FUNCTION "public"."measurement_coverage_v0"("p_from" "date", "p_to" "date") RETURNS TABLE("site_id" "uuid", "domain" "text", "consent_rows" bigint, "consents_analytics" bigint, "consents_marketing" bigint, "consented_sessions" bigint, "aggregate_visits" bigint, "server_bot_hits" bigint, "conversions" bigint, "conversions_with_source" bigint)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT s.id, s.domain,
    (SELECT count(*) FROM public.cookie_consents c WHERE c.site_id = s.id AND c.created_at >= p_from AND c.created_at < p_to + 1),
    (SELECT count(*) FROM public.cookie_consents c WHERE c.site_id = s.id AND c.created_at >= p_from AND c.created_at < p_to + 1
        AND c.consent_types->>'analytics' = 'true'),
    (SELECT count(*) FROM public.cookie_consents c WHERE c.site_id = s.id AND c.created_at >= p_from AND c.created_at < p_to + 1
        AND c.consent_types->>'marketing' = 'true'),
    (SELECT count(*) FROM public.tracking_sessions t WHERE t.site_id = s.id AND t.started_at >= p_from AND t.started_at < p_to + 1),
    (SELECT coalesce(sum(a.visits), 0) FROM public.aggregate_sources_daily a WHERE a.site_id = s.id AND a.day BETWEEN p_from AND p_to),
    (SELECT count(*) FROM public.ai_bot_traffic b WHERE b.site_id = s.id AND b.source <> 'js_tag'
        AND b.detected_at >= p_from AND b.detected_at < p_to + 1),
    (SELECT count(*) FROM public.conversion_events e WHERE e.site_id = s.id AND e.created_at >= p_from AND e.created_at < p_to + 1),
    (SELECT count(*) FROM public.conversion_events e
       JOIN public.tracking_sessions t ON t.id = e.session_id
       CROSS JOIN LATERAL public.session_source_medium(t.referrer, t.utm_source, t.utm_medium, public._norm_host(s.domain)) sm
      WHERE e.site_id = s.id AND e.created_at >= p_from AND e.created_at < p_to + 1 AND sm.source <> '(direct)')
  FROM public.sites s
  WHERE coalesce(s.is_active, true)
  ORDER BY s.domain
$$;

ALTER FUNCTION "public"."measurement_coverage_v0"("p_from" "date", "p_to" "date") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."observed_channel"("p_referrer" "text", "p_utm_source" "text", "p_utm_medium" "text", "p_site_host" "text" DEFAULT NULL::"text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $_$
  WITH raw AS (
    SELECT regexp_replace(lower(substring(btrim(coalesce(p_referrer, '')) from '^[a-zA-Z]+://([^/:?#]+)')), '^www\.', '') AS host,
           regexp_replace(split_part(split_part(regexp_replace(lower(btrim(coalesce(p_site_host, ''))), '^[a-z]+://', ''),
                                                '/', 1), ':', 1), '^www\.', '') AS own,
           lower(btrim(coalesce(p_utm_source, ''))) AS src,
           lower(btrim(coalesce(p_utm_medium, ''))) AS med
  ),
  n AS (
    SELECT CASE WHEN own <> '' AND (host = own OR right(host, length(own) + 1) = '.' || own) THEN NULL ELSE host END AS host,
           src, med
    FROM raw
  )
  SELECT CASE
    WHEN public.is_ai_assistant_referral(host, nullif(src, '')) THEN 'ai_assistant'
    WHEN public.is_paid_social_medium(med)
         AND (public.social_network(host, nullif(src, '')) IS NOT NULL
              OR med IN ('paid-social', 'paid_social', 'paidsocial', 'social-paid', 'social_paid')) THEN 'paid_social'
    WHEN med IN ('cpc', 'ppc', 'paid', 'paid_search', 'paid-search', 'paidsearch', 'sem') THEN 'paid_search'
    WHEN med IN ('display', 'banner', 'cpm', 'cpv') THEN 'other'
    WHEN med IN ('email', 'e-mail', 'e_mail', 'newsletter') OR src IN ('newsletter', 'email') THEN 'email'
    WHEN public.social_network(host, nullif(src, '')) IS NOT NULL OR public.is_social_medium(med) THEN 'social'
    WHEN med = 'organic'
      OR host ~ '(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|yahoo\.[a-z.]+|ecosia\.org|yandex\.[a-z.]+|baidu\.com|startpage\.com|qwant\.com|search\.brave\.com)$'
      THEN 'organic_search'
    WHEN coalesce(host, '') <> '' OR src <> '' THEN 'referral'
    ELSE 'direct'
  END
  FROM n
$_$;

ALTER FUNCTION "public"."observed_channel"("p_referrer" "text", "p_utm_source" "text", "p_utm_medium" "text", "p_site_host" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."path_like_prefix"("p_path" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
  -- Literal prefix match: escape LIKE metacharacters.
  SELECT CASE WHEN p_path IS NULL THEN NULL
         ELSE replace(replace(replace(p_path, '\', '\\'), '%', '\%'), '_', '\_') || '%' END
$$;

ALTER FUNCTION "public"."path_like_prefix"("p_path" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."pipeline_activity"("p_from" timestamp with time zone, "p_to" timestamp with time zone) RETURNS TABLE("site_id" "uuid", "pipeline" "text", "first_at" timestamp with time zone, "last_at" timestamp with time zone, "n" bigint, "days" bigint)
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  WITH rows AS (
    SELECT pv.site_id, 'page_views'::text AS pipeline, pv.viewed_at AS t
      FROM public.page_views pv WHERE pv.viewed_at >= p_from AND pv.viewed_at < p_to
    UNION ALL
    SELECT cc.site_id, 'consents', cc.created_at
      FROM public.cookie_consents cc WHERE cc.created_at >= p_from AND cc.created_at < p_to
    UNION ALL
    SELECT ab.site_id, 'ai_bots_server', ab.detected_at
      FROM public.ai_bot_traffic ab WHERE ab.source <> 'js_tag' AND ab.detected_at >= p_from AND ab.detected_at < p_to
    UNION ALL
    SELECT lc.site_id, 'link_clicks', lc.updated_at
      FROM public.link_click_counts lc WHERE lc.updated_at >= p_from AND lc.updated_at < p_to
    UNION ALL
    SELECT ap.site_id, 'aggregate', least((ap.day + 1)::timestamptz, p_to)
      FROM public.aggregate_pages_daily ap WHERE ap.day >= p_from::date AND ap.day < p_to::date + 1
  )
  SELECT r.site_id, r.pipeline, min(r.t), max(r.t), count(*), count(DISTINCT (r.t AT TIME ZONE 'UTC')::date) FROM rows r WHERE r.site_id IS NOT NULL GROUP BY 1, 2
$$;

ALTER FUNCTION "public"."pipeline_activity"("p_from" timestamp with time zone, "p_to" timestamp with time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."pipeline_freshness_cron_secret_matches"("p_secret" "text") RETURNS boolean
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  IF p_secret IS NULL OR length(p_secret) < 32 THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM vault.decrypted_secrets
    WHERE name = 'pipeline_freshness_cron_secret' AND decrypted_secret = p_secret
  );
EXCEPTION WHEN undefined_table OR invalid_schema_name THEN
  RETURN false;
END;
$$;

ALTER FUNCTION "public"."pipeline_freshness_cron_secret_matches"("p_secret" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."record_ai_usage"("p_company_id" "uuid", "p_site_id" "uuid", "p_function" "text", "p_model" "text", "p_input_tokens" integer, "p_output_tokens" integer, "p_est_cost_usd" numeric DEFAULT NULL::numeric) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  in_price   numeric;
  out_price  numeric;
  cost       numeric;
BEGIN
  IF p_est_cost_usd IS NOT NULL THEN
    cost := p_est_cost_usd;
  ELSE
    SELECT input_price, output_price INTO in_price, out_price
    FROM _ai_price_per_mtok(p_model);
    cost := (coalesce(p_input_tokens, 0)  / 1000000.0) * in_price
          + (coalesce(p_output_tokens, 0) / 1000000.0) * out_price;
  END IF;

  INSERT INTO ai_usage (company_id, site_id, function_name, model, input_tokens, output_tokens, est_cost_usd)
  VALUES (p_company_id, p_site_id, p_function, p_model,
          coalesce(p_input_tokens, 0), coalesce(p_output_tokens, 0), cost);
END;
$$;

ALTER FUNCTION "public"."record_ai_usage"("p_company_id" "uuid", "p_site_id" "uuid", "p_function" "text", "p_model" "text", "p_input_tokens" integer, "p_output_tokens" integer, "p_est_cost_usd" numeric) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."record_alert_email_status"("p_configured" boolean) RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  INSERT INTO public.alert_email_status (id, configured, checked_at) VALUES (1, p_configured, now())
  ON CONFLICT (id) DO UPDATE SET configured = EXCLUDED.configured, checked_at = EXCLUDED.checked_at
$$;

ALTER FUNCTION "public"."record_alert_email_status"("p_configured" boolean) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."record_content_metrics"("p_site_id" "uuid", "p_items" "jsonb") RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_item jsonb;
  v_id   text;
  v_n    int := 0;
BEGIN
  IF p_site_id IS NULL OR jsonb_typeof(p_items) <> 'array' THEN RETURN 0; END IF;
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LIMIT 50 LOOP
    v_id := left(nullif(trim(v_item->>'id'), ''), 100);
    CONTINUE WHEN v_id IS NULL OR (v_item->>'action') NOT IN ('impression', 'click');
    INSERT INTO public.content_performance AS cp (site_id, content_id, content_name, content_type, date, impressions, clicks, ctr)
    VALUES (p_site_id, v_id, left(nullif(trim(v_item->>'name'), ''), 200), left(nullif(trim(v_item->>'type'), ''), 50),
            current_date,
            CASE WHEN v_item->>'action' = 'impression' THEN 1 ELSE 0 END,
            CASE WHEN v_item->>'action' = 'click' THEN 1 ELSE 0 END,
            0)
    ON CONFLICT (site_id, content_id, date) DO UPDATE SET
      impressions  = coalesce(cp.impressions, 0) + EXCLUDED.impressions,
      clicks       = coalesce(cp.clicks, 0) + EXCLUDED.clicks,
      content_name = coalesce(EXCLUDED.content_name, cp.content_name),
      content_type = coalesce(EXCLUDED.content_type, cp.content_type),
      updated_at   = now();
    UPDATE public.content_performance
      SET ctr = CASE WHEN impressions > 0 THEN round(100.0 * clicks / impressions, 2) ELSE 0 END
      WHERE site_id = p_site_id AND content_id = v_id AND date = current_date;
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END;
$$;

ALTER FUNCTION "public"."record_content_metrics"("p_site_id" "uuid", "p_items" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."record_conversion_event"("p_site_id" "uuid", "p_session" "text", "p_event_name" "text", "p_event_type" "text", "p_selector" "text", "p_value" numeric, "p_reported_channel" "text" DEFAULT NULL::"text") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_sess uuid;
  v_name text := left(nullif(trim(p_event_name), ''), 200);
  v_channel text;
  v_id uuid;
BEGIN
  IF p_site_id IS NULL OR v_name IS NULL THEN RETURN false; END IF;

  IF coalesce(p_session, '') <> '' THEN
    SELECT id INTO v_sess FROM public.tracking_sessions
      WHERE site_id = p_site_id AND session_id = p_session
      ORDER BY started_at DESC LIMIT 1;
  END IF;

  -- A goal counts once per session (repeat clicks or reloads are not extra conversions).
  IF v_sess IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.conversion_events
    WHERE site_id = p_site_id AND session_id = v_sess AND event_name = v_name
  ) THEN
    RETURN false;
  END IF;

  -- Self-reported source: only a known category, only from a session that consented to analytics
  -- under the site's self-reported-source policy version. Anything else is dropped silently.
  IF public.is_reported_channel(p_reported_channel)
     AND public.reported_channel_consent_ok(p_site_id, p_session, 'form') THEN
    v_channel := p_reported_channel;
  END IF;

  INSERT INTO public.conversion_events (site_id, session_id, event_type, event_name, event_value, element_selector)
  VALUES (p_site_id, v_sess, left(coalesce(nullif(p_event_type, ''), 'conversion'), 50), v_name,
          CASE WHEN p_value IS NOT NULL AND p_value >= 0 AND p_value < 1e9 THEN p_value END,
          left(nullif(p_selector, ''), 500))
  RETURNING id INTO v_id;
  IF v_channel IS NOT NULL THEN
    INSERT INTO public.conversion_reported_channel (conversion_id, site_id, channel) VALUES (v_id, p_site_id, v_channel);
  END IF;
  RETURN true;
END;
$$;

ALTER FUNCTION "public"."record_conversion_event"("p_site_id" "uuid", "p_session" "text", "p_event_name" "text", "p_event_type" "text", "p_selector" "text", "p_value" numeric, "p_reported_channel" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."record_form_session"("p_site_id" "uuid", "p_session_id" "text", "p_form_id" "text", "p_form_name" "text", "p_form_type" "text", "p_status" "text", "p_duration_seconds" integer, "p_fields_completed" integer, "p_total_fields" integer, "p_error_count" integer, "p_device_type" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_now  timestamptz := now();
  v_dur  int := greatest(0, least(coalesce(p_duration_seconds, 0), 86400));
  v_fa   uuid;
BEGIN
  IF p_site_id IS NULL OR coalesce(p_form_id, '') = '' OR p_status NOT IN ('completed', 'abandoned') THEN
    RETURN;
  END IF;

  INSERT INTO public.form_sessions (site_id, session_id, form_id, form_type, started_at, completed_at, abandoned_at,
                                    completion_time, fields_completed, total_fields, error_count, device_type)
  VALUES (p_site_id, coalesce(nullif(p_session_id, ''), 'unknown'), left(p_form_id, 200),
          coalesce(nullif(left(p_form_type, 50), ''), 'custom'),
          v_now - make_interval(secs => v_dur),
          CASE WHEN p_status = 'completed' THEN v_now END,
          CASE WHEN p_status = 'abandoned' THEN v_now END,
          CASE WHEN p_status = 'completed' THEN v_dur END,
          greatest(0, coalesce(p_fields_completed, 0)), greatest(0, coalesce(p_total_fields, 0)),
          greatest(0, coalesce(p_error_count, 0)),
          CASE WHEN p_device_type IN ('mobile', 'tablet', 'desktop') THEN p_device_type END);

  SELECT id INTO v_fa FROM public.form_analytics
    WHERE site_id = p_site_id AND form_id = left(p_form_id, 200)
    ORDER BY created_at LIMIT 1 FOR UPDATE;
  IF v_fa IS NULL THEN
    INSERT INTO public.form_analytics (site_id, form_id, form_name, form_type)
    VALUES (p_site_id, left(p_form_id, 200), left(coalesce(nullif(p_form_name, ''), p_form_id), 200),
            coalesce(nullif(left(p_form_type, 50), ''), 'custom'))
    RETURNING id INTO v_fa;
  END IF;

  UPDATE public.form_analytics fa
  SET total_starts        = s.starts,
      total_completions   = s.completions,
      total_abandons      = s.abandons,
      avg_completion_time = s.avg_time,
      conversion_rate     = CASE WHEN s.starts > 0 THEN round(100.0 * s.completions / s.starts, 2) ELSE 0 END,
      updated_at          = v_now
  FROM (
    SELECT count(*)                                   AS starts,
           count(*) FILTER (WHERE completed_at IS NOT NULL) AS completions,
           count(*) FILTER (WHERE abandoned_at IS NOT NULL) AS abandons,
           round(avg(completion_time) FILTER (WHERE completed_at IS NOT NULL))::int AS avg_time
    FROM public.form_sessions
    WHERE site_id = p_site_id AND form_id = left(p_form_id, 200)
  ) s
  WHERE fa.id = v_fa;
END;
$$;

ALTER FUNCTION "public"."record_form_session"("p_site_id" "uuid", "p_session_id" "text", "p_form_id" "text", "p_form_name" "text", "p_form_type" "text", "p_status" "text", "p_duration_seconds" integer, "p_fields_completed" integer, "p_total_fields" integer, "p_error_count" integer, "p_device_type" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."record_uptime_check"("p_site_id" "uuid", "p_problem" "text", "p_status" integer, "p_detail" "text", "p_snippet_found" boolean, "p_now" timestamp with time zone DEFAULT "now"(), "p_snippet_version" "text" DEFAULT NULL::"text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
DECLARE
  prev public.site_uptime;
  v_problem text := p_problem;
  v_streak integer;
  v_version text := CASE WHEN p_snippet_version ~ '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$' THEN p_snippet_version END;
BEGIN
  IF v_problem IS NOT NULL AND v_problem NOT IN ('down', 'inconclusive') THEN
    RAISE EXCEPTION 'unknown problem %', v_problem;
  END IF;
  SELECT * INTO prev FROM public.site_uptime WHERE site_id = p_site_id FOR UPDATE;

  IF v_problem = 'inconclusive' THEN
    INSERT INTO public.site_uptime (site_id, checked_at, status, detail)
    VALUES (p_site_id, p_now, p_status, p_detail)
    ON CONFLICT (site_id) DO UPDATE SET checked_at = p_now, status = p_status, detail = p_detail;
    RETURN;
  END IF;

  IF v_problem IS NULL AND p_snippet_found IS FALSE AND prev.snippet_seen_at IS NOT NULL THEN
    v_problem := 'snippet_missing';
  END IF;
  v_streak := CASE WHEN v_problem IS NULL THEN 0
                 WHEN v_problem IS NOT DISTINCT FROM prev.problem THEN prev.streak + 1
                 ELSE 1 END;

  INSERT INTO public.site_uptime AS u (site_id, checked_at, status, detail, problem, streak, snippet_seen_at, snippet_version)
  VALUES (p_site_id, p_now, p_status, p_detail, v_problem, v_streak, CASE WHEN p_snippet_found THEN p_now END, v_version)
  ON CONFLICT (site_id) DO UPDATE SET
    checked_at = p_now, status = p_status, detail = p_detail, problem = EXCLUDED.problem, streak = EXCLUDED.streak,
    snippet_seen_at = coalesce(EXCLUDED.snippet_seen_at, u.snippet_seen_at),
    snippet_version = coalesce(EXCLUDED.snippet_version, u.snippet_version);

  UPDATE public.uptime_alerts SET resolved_at = p_now
   WHERE site_id = p_site_id AND resolved_at IS NULL
     AND ((kind = 'down' AND v_problem IS DISTINCT FROM 'down')
       OR (kind = 'snippet_missing' AND v_problem IS NULL));

  IF v_streak >= 2 THEN
    INSERT INTO public.uptime_alerts (site_id, kind, detail, opened_at)
    VALUES (p_site_id, v_problem, p_detail, p_now)
    ON CONFLICT (site_id, kind) WHERE resolved_at IS NULL DO NOTHING;
  END IF;
END;
$_$;

ALTER FUNCTION "public"."record_uptime_check"("p_site_id" "uuid", "p_problem" "text", "p_status" integer, "p_detail" "text", "p_snippet_found" boolean, "p_now" timestamp with time zone, "p_snippet_version" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."record_user_interaction"("p_site_id" "uuid", "p_session" "text", "p_url" "text", "p_type" "text", "p_element_tag" "text", "p_element_id" "text", "p_element_class" "text", "p_element_text" "text", "p_element_href" "text", "p_x" integer, "p_y" integer, "p_scroll" integer, "p_at" timestamp with time zone) RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
DECLARE
  v_ts      timestamptz := least(coalesce(p_at, now()), now() + interval '5 minutes');
  v_path    text := nullif(split_part(split_part(coalesce(p_url, ''), '#', 1), '?', 1), '');
  v_session uuid;
  v_view    uuid;
  v_id      uuid;
BEGIN
  IF p_site_id IS NULL OR coalesce(p_session, '') = '' OR coalesce(p_type, '') !~ '^[a-z][a-z_]{0,39}$' THEN
    RETURN NULL;
  END IF;

  SELECT id INTO v_session FROM public.tracking_sessions
  WHERE site_id = p_site_id AND session_id = p_session AND started_at <= v_ts
  ORDER BY started_at DESC LIMIT 1;
  IF v_session IS NULL THEN RETURN NULL; END IF;

  -- The page the click happened on: the latest view of the same URL in this visit, else the
  -- latest view at all.
  SELECT id INTO v_view FROM public.page_views
  WHERE session_id = v_session AND site_id = p_site_id AND viewed_at <= v_ts + interval '5 minutes'
  ORDER BY (v_path IS NOT NULL AND split_part(split_part(url, '#', 1), '?', 1) = v_path) DESC, viewed_at DESC
  LIMIT 1;
  IF v_view IS NULL THEN RETURN NULL; END IF;

  INSERT INTO public.user_interactions (session_id, page_view_id, interaction_type, element_tag, element_id,
    element_class, element_text, element_href, x_coordinate, y_coordinate, scroll_position, timestamp_ms)
  VALUES (v_session, v_view, p_type, left(p_element_tag, 32), left(p_element_id, 100), left(p_element_class, 100),
    left(p_element_text, 255), left(p_element_href, 1024), p_x, p_y, p_scroll,
    (extract(epoch FROM v_ts) * 1000)::bigint)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$_$;

ALTER FUNCTION "public"."record_user_interaction"("p_site_id" "uuid", "p_session" "text", "p_url" "text", "p_type" "text", "p_element_tag" "text", "p_element_id" "text", "p_element_class" "text", "p_element_text" "text", "p_element_href" "text", "p_x" integer, "p_y" integer, "p_scroll" integer, "p_at" timestamp with time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."refresh_agent_hourly_stats"("p_company_id" "uuid", "p_hour" timestamp with time zone) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  DELETE FROM public.agent_hourly_stats WHERE company_id = p_company_id AND hour = p_hour;

  INSERT INTO public.agent_hourly_stats (
    company_id, hour, agent_name, model, total_tasks, total_spans,
    input_tokens, output_tokens, estimated_cost_usd,
    p50_duration_ms, p95_duration_ms, p99_duration_ms,
    tool_calls_total, tool_calls_ok, escalations, hallucination_flags, tasks_with_retry
  )
  SELECT
    p_company_id, p_hour,
    COALESCE(s.gen_ai_agent_name, 'unknown'),
    COALESCE(s.gen_ai_request_model, ''),
    COUNT(*) FILTER (WHERE s.parent_span_id IS NULL),
    COUNT(*),
    COALESCE(SUM(s.gen_ai_usage_input_tokens),  0)::BIGINT,
    COALESCE(SUM(s.gen_ai_usage_output_tokens), 0)::BIGINT,
    COALESCE(SUM(s.estimated_cost_usd), 0),
    PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY s.duration_ms)
      FILTER (WHERE s.parent_span_id IS NULL AND s.duration_ms IS NOT NULL)::INT,
    PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY s.duration_ms)
      FILTER (WHERE s.parent_span_id IS NULL AND s.duration_ms IS NOT NULL)::INT,
    PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY s.duration_ms)
      FILTER (WHERE s.parent_span_id IS NULL AND s.duration_ms IS NOT NULL)::INT,
    COUNT(*) FILTER (WHERE s.gen_ai_operation_name = 'tool_call')::INT,
    COUNT(*) FILTER (WHERE s.gen_ai_operation_name = 'tool_call' AND s.status_code = 'OK')::INT,
    COUNT(*) FILTER (WHERE s.escalated)::INT,
    COUNT(*) FILTER (WHERE s.has_hallucination_flag)::INT,
    COUNT(*) FILTER (WHERE s.had_retry AND s.parent_span_id IS NULL)::INT
  FROM public.agent_spans s
  WHERE s.company_id = p_company_id
    AND date_trunc('hour', s.start_time) = p_hour
  GROUP BY s.gen_ai_agent_name, s.gen_ai_request_model;
END;
$$;

ALTER FUNCTION "public"."refresh_agent_hourly_stats"("p_company_id" "uuid", "p_hour" timestamp with time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."refresh_analytics_views"() RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  REFRESH MATERIALIZED VIEW CONCURRENTLY mv_top_pages;
END;
$$;

ALTER FUNCTION "public"."refresh_analytics_views"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."reported_channel_consent_ok"("p_site_id" "uuid", "p_session" "text", "p_path" "text") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT coalesce((
    SELECT s.reported_channel_policy_version IS NOT NULL
       AND s.tracking_mode IS DISTINCT FROM 'cookieless'
       AND CASE p_path
             WHEN 'form' THEN s.reported_channel_form_field IS NOT NULL
             WHEN 'hubspot' THEN s.reported_channel_hubspot_property IS NOT NULL
             ELSE false
           END
       AND c.consent_given IS TRUE
       AND c.expires_at > now()
       AND c.consent_types -> CASE p_path WHEN 'hubspot' THEN 'marketing' ELSE 'analytics' END = 'true'::jsonb
       AND c.policy_version = s.reported_channel_policy_version
       AND s.reported_channel_enabled_at IS NOT NULL
       AND coalesce(c.updated_at, c.created_at) >= s.reported_channel_enabled_at
    FROM public.sites s
    CROSS JOIN LATERAL (
      SELECT cc.consent_given, cc.consent_types, cc.expires_at, cc.policy_version, cc.updated_at, cc.created_at
      FROM public.cookie_consents cc
      WHERE cc.site_id = s.id AND cc.session_id = p_session
      ORDER BY cc.updated_at DESC NULLS LAST, cc.created_at DESC NULLS LAST
      LIMIT 1
    ) c
    WHERE s.id = p_site_id AND coalesce(p_session, '') <> ''
  ), false)
$$;

ALTER FUNCTION "public"."reported_channel_consent_ok"("p_site_id" "uuid", "p_session" "text", "p_path" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."reported_channel_count"("p" bigint, "p_hidden" boolean DEFAULT false) RETURNS "jsonb"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
  SELECT CASE WHEN p BETWEEN 1 AND 4 THEN jsonb_build_object('n', NULL, 'lt5', true)
              WHEN p_hidden THEN jsonb_build_object('n', NULL, 'lt5', false, 'hidden', true)
              ELSE jsonb_build_object('n', coalesce(p, 0), 'lt5', false) END
$$;

ALTER FUNCTION "public"."reported_channel_count"("p" bigint, "p_hidden" boolean) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."reported_channel_total"("p" bigint) RETURNS "jsonb"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
  SELECT CASE WHEN p BETWEEN 1 AND 4 THEN jsonb_build_object('n', NULL, 'lt5', true)
              WHEN coalesce(p, 0) = 0 THEN jsonb_build_object('n', 0, 'lt5', false)
              ELSE jsonb_build_object('n', (round(p / 5.0) * 5)::bigint, 'lt5', false, 'rounded', true) END
$$;

ALTER FUNCTION "public"."reported_channel_total"("p" bigint) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."resolve_site_by_domain"("p_url" "text") RETURNS "uuid"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT id FROM sites WHERE public._norm_host(domain) = public._norm_host(p_url) LIMIT 1;
$$;

ALTER FUNCTION "public"."resolve_site_by_domain"("p_url" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."run_agent_telemetry_retention"() RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  d_spans BIGINT;
  d_stats BIGINT;
BEGIN
  DELETE FROM public.agent_spans WHERE received_at < now() - interval '365 days';
  GET DIAGNOSTICS d_spans = ROW_COUNT;
  DELETE FROM public.agent_hourly_stats WHERE hour < now() - interval '730 days';
  GET DIAGNOSTICS d_stats = ROW_COUNT;
  RETURN jsonb_build_object('spans_deleted', d_spans, 'stats_deleted', d_stats);
END;
$$;

ALTER FUNCTION "public"."run_agent_telemetry_retention"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."run_bot_detection_retention"() RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  deleted_detections BIGINT;
  deleted_stats      BIGINT;
BEGIN
  -- bot_detections: 365 days, same default as visitor data.
  DELETE FROM public.bot_detections WHERE detected_at < now() - interval '365 days';
  GET DIAGNOSTICS deleted_detections = ROW_COUNT;

  -- bot_hourly_stats: 365 days (aggregate, no personal data).
  DELETE FROM public.bot_hourly_stats WHERE hour < now() - interval '365 days';
  GET DIAGNOSTICS deleted_stats = ROW_COUNT;

  RETURN jsonb_build_object(
    'bot_detections_deleted', deleted_detections,
    'bot_hourly_stats_deleted', deleted_stats
  );
END;
$$;

ALTER FUNCTION "public"."run_bot_detection_retention"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."run_canary_retention"() RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  deleted BIGINT;
BEGIN
  DELETE FROM public.canary_hits WHERE detected_at < now() - interval '365 days';
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RETURN jsonb_build_object('canary_hits_deleted', deleted);
END;
$$;

ALTER FUNCTION "public"."run_canary_retention"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."run_data_retention"() RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
declare
  site_rec   record;
  retention  int;
  cutoff     timestamptz;
  cf_cutoff  timestamptz;
  results    jsonb := '{}';
  del_count  bigint;
begin
  for site_rec in
    select s.id as site_id,
           coalesce(g.data_retention_days, 365) as retention_days
    from   sites s
    left join gdpr_settings g on g.site_id = s.id
  loop
    retention := site_rec.retention_days;
    cutoff    := now() - (retention || ' days')::interval;
    -- Raw server-log rows: never older than 90 days, sooner if the site's cutoff is shorter.
    cf_cutoff := greatest(cutoff, now() - interval '90 days');

    begin
      delete from heatmap_data where site_id = site_rec.site_id and created_at < cutoff;
      get diagnostics del_count = row_count;
      results := results || jsonb_build_object('heatmap_data', coalesce((results->>'heatmap_data')::int, 0) + del_count);
    exception when others then raise warning 'retention heatmap_data failed for %: %', site_rec.site_id, sqlerrm; end;

    begin
      delete from user_interactions
      where session_id in (select id from tracking_sessions where site_id = site_rec.site_id and started_at < cutoff);
      get diagnostics del_count = row_count;
      results := results || jsonb_build_object('user_interactions', coalesce((results->>'user_interactions')::int, 0) + del_count);
    exception when others then raise warning 'retention user_interactions failed for %: %', site_rec.site_id, sqlerrm; end;

    begin
      delete from page_views where site_id = site_rec.site_id and viewed_at < cutoff;
      get diagnostics del_count = row_count;
      results := results || jsonb_build_object('page_views', coalesce((results->>'page_views')::int, 0) + del_count);
    exception when others then raise warning 'retention page_views failed for %: %', site_rec.site_id, sqlerrm; end;

    begin
      delete from tracking_sessions where site_id = site_rec.site_id and started_at < cutoff;
      get diagnostics del_count = row_count;
      results := results || jsonb_build_object('tracking_sessions', coalesce((results->>'tracking_sessions')::int, 0) + del_count);
    exception when others then raise warning 'retention tracking_sessions failed for %: %', site_rec.site_id, sqlerrm; end;

    begin
      delete from ai_bot_traffic where site_id = site_rec.site_id and created_at < cutoff;
      get diagnostics del_count = row_count;
      results := results || jsonb_build_object('ai_bot_traffic', coalesce((results->>'ai_bot_traffic')::int, 0) + del_count);
    exception when others then raise warning 'retention ai_bot_traffic failed for %: %', site_rec.site_id, sqlerrm; end;

    -- Truncated IPs on bot rows are only needed for short-term verification
    -- (e.g. checking a claimed GPTBot against OpenAI's published ranges).
    begin
      update ai_bot_traffic set ip_address = null
      where site_id = site_rec.site_id and ip_address is not null
        and created_at < now() - interval '30 days';
      get diagnostics del_count = row_count;
      results := results || jsonb_build_object('ai_bot_traffic_ip_cleared', coalesce((results->>'ai_bot_traffic_ip_cleared')::int, 0) + del_count);
    exception when others then raise warning 'retention ai_bot_traffic ip failed for %: %', site_rec.site_id, sqlerrm; end;

    begin
      delete from canary_hits where site_id = site_rec.site_id and detected_at < cutoff;
      get diagnostics del_count = row_count;
      results := results || jsonb_build_object('canary_hits', coalesce((results->>'canary_hits')::int, 0) + del_count);
    exception when others then raise warning 'retention canary_hits failed for %: %', site_rec.site_id, sqlerrm; end;

    begin
      delete from conversion_events where site_id = site_rec.site_id and created_at < cutoff;
      get diagnostics del_count = row_count;
      results := results || jsonb_build_object('conversion_events', coalesce((results->>'conversion_events')::int, 0) + del_count);
    exception when others then raise warning 'retention conversion_events failed for %: %', site_rec.site_id, sqlerrm; end;

    begin
      delete from unified_visitors where site_id = site_rec.site_id and last_seen_at < cutoff;
      get diagnostics del_count = row_count;
      results := results || jsonb_build_object('unified_visitors', coalesce((results->>'unified_visitors')::int, 0) + del_count);
    exception when others then raise warning 'retention unified_visitors failed for %: %', site_rec.site_id, sqlerrm; end;

    begin
      delete from form_analytics where site_id = site_rec.site_id and created_at < cutoff;
      get diagnostics del_count = row_count;
      results := results || jsonb_build_object('form_analytics', coalesce((results->>'form_analytics')::int, 0) + del_count);
    exception when others then raise warning 'retention form_analytics failed for %: %', site_rec.site_id, sqlerrm; end;

    -- Journey steps cascade from ai_agent_sessions; the explicit delete also catches
    -- old steps whose session is still active.
    begin
      delete from ai_agent_journey_steps where site_id = site_rec.site_id and created_at < cutoff;
      get diagnostics del_count = row_count;
      results := results || jsonb_build_object('ai_agent_journey_steps', coalesce((results->>'ai_agent_journey_steps')::int, 0) + del_count);
    exception when others then raise warning 'retention ai_agent_journey_steps failed for %: %', site_rec.site_id, sqlerrm; end;

    begin
      delete from ai_agent_sessions
      where site_id = site_rec.site_id and coalesce(last_activity_at, created_at) < cutoff;
      get diagnostics del_count = row_count;
      results := results || jsonb_build_object('ai_agent_sessions', coalesce((results->>'ai_agent_sessions')::int, 0) + del_count);
    exception when others then raise warning 'retention ai_agent_sessions failed for %: %', site_rec.site_id, sqlerrm; end;

    begin
      delete from ai_search_traffic where site_id = site_rec.site_id and created_at < cutoff;
      get diagnostics del_count = row_count;
      results := results || jsonb_build_object('ai_search_traffic', coalesce((results->>'ai_search_traffic')::int, 0) + del_count);
    exception when others then raise warning 'retention ai_search_traffic failed for %: %', site_rec.site_id, sqlerrm; end;

    begin
      delete from cloudflare_traffic where site_id = site_rec.site_id and created_at < cf_cutoff;
      get diagnostics del_count = row_count;
      results := results || jsonb_build_object('cloudflare_traffic', coalesce((results->>'cloudflare_traffic')::int, 0) + del_count);
    exception when others then raise warning 'retention cloudflare_traffic failed for %: %', site_rec.site_id, sqlerrm; end;

    -- Custom events were never covered: the table grew for ever and outlived the site's promised
    -- retention. created_at (server time), not timestamp, which the tracker sends.
    begin
      delete from tracking_events where site_id = site_rec.site_id and created_at < cutoff;
      get diagnostics del_count = row_count;
      results := results || jsonb_build_object('tracking_events', coalesce((results->>'tracking_events')::int, 0) + del_count);
    exception when others then raise warning 'retention tracking_events failed for %: %', site_rec.site_id, sqlerrm; end;

    -- Consent-free aggregate totals (paths, sources, UTM values, goal names) follow the same
    -- retention as the site's other data.
    begin
      delete from aggregate_pages_daily where site_id = site_rec.site_id and day < cutoff::date;
      get diagnostics del_count = row_count;
      results := results || jsonb_build_object('aggregate_pages_daily', coalesce((results->>'aggregate_pages_daily')::int, 0) + del_count);
    exception when others then raise warning 'retention aggregate_pages_daily failed for %: %', site_rec.site_id, sqlerrm; end;

    begin
      delete from aggregate_sources_daily where site_id = site_rec.site_id and day < cutoff::date;
      get diagnostics del_count = row_count;
      results := results || jsonb_build_object('aggregate_sources_daily', coalesce((results->>'aggregate_sources_daily')::int, 0) + del_count);
    exception when others then raise warning 'retention aggregate_sources_daily failed for %: %', site_rec.site_id, sqlerrm; end;

    begin
      delete from aggregate_conversions_daily where site_id = site_rec.site_id and day < cutoff::date;
      get diagnostics del_count = row_count;
      results := results || jsonb_build_object('aggregate_conversions_daily', coalesce((results->>'aggregate_conversions_daily')::int, 0) + del_count);
    exception when others then raise warning 'retention aggregate_conversions_daily failed for %: %', site_rec.site_id, sqlerrm; end;

    begin
      delete from aggregate_filtered_daily where site_id = site_rec.site_id and day < cutoff::date;
      get diagnostics del_count = row_count;
      results := results || jsonb_build_object('aggregate_filtered_daily', coalesce((results->>'aggregate_filtered_daily')::int, 0) + del_count);
    exception when others then raise warning 'retention aggregate_filtered_daily failed for %: %', site_rec.site_id, sqlerrm; end;

  end loop;

  -- Events whose page domain matched no site have no site_id: default retention.
  begin
    delete from tracking_events where site_id is null and created_at < now() - interval '365 days';
    get diagnostics del_count = row_count;
    results := results || jsonb_build_object('tracking_events_no_site', del_count);
  exception when others then raise warning 'retention tracking_events without site failed: %', sqlerrm; end;

  -- API request log: the caller's IP and User-Agent are only needed for abuse checks and
  -- support. After 90 days they are cleared; endpoint, status and timing stay for usage stats.
  begin
    update api_key_usage set request_ip = null, user_agent = null
    where created_at < now() - interval '90 days'
      and (request_ip is not null or user_agent is not null);
    get diagnostics del_count = row_count;
    results := results || jsonb_build_object('api_key_usage_ip_cleared', del_count);
  exception when others then raise warning 'retention api_key_usage ip failed: %', sqlerrm; end;
  return results;
end;
$$;

ALTER FUNCTION "public"."run_data_retention"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."save_site_legal_profile"("p_site_id" "uuid", "p_establishment" "text", "p_markets" "text"[], "p_answers" "jsonb") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_est text := upper(nullif(trim(coalesce(p_establishment, '')), ''));
  v_markets text[] := coalesce(p_markets, '{}');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not_owner' USING ERRCODE = '42501';
  END IF;
  IF p_answers IS NULL OR jsonb_typeof(p_answers) <> 'object' OR EXISTS (
    SELECT 1 FROM jsonb_each(p_answers) e WHERE e.value NOT IN ('"yes"'::jsonb, '"no"'::jsonb, '"dont_know"'::jsonb)) THEN
    RAISE EXCEPTION 'invalid_answers' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.site_legal_profiles (site_id, establishment_country, markets, answers, answered_by, answered_at)
  VALUES (p_site_id, v_est, v_markets, p_answers, auth.uid(), now())
  ON CONFLICT (site_id) DO UPDATE SET establishment_country = EXCLUDED.establishment_country, markets = EXCLUDED.markets,
    answers = EXCLUDED.answers, answered_by = EXCLUDED.answered_by, answered_at = EXCLUDED.answered_at;
  INSERT INTO public.site_legal_profile_log (site_id, establishment_country, markets, answers, changed_by)
  VALUES (p_site_id, v_est, v_markets, p_answers, auth.uid());
END $$;

ALTER FUNCTION "public"."save_site_legal_profile"("p_site_id" "uuid", "p_establishment" "text", "p_markets" "text"[], "p_answers" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."seed_cyber_alerts"("p_site_id" "uuid") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_inserted INT := 0;
  v_count    INT;
  v_alert    RECORD;
BEGIN
  FOR v_alert IN
    SELECT * FROM (VALUES
      ('traffic_spike', 'Traffic Spike Detected',
       'Session volume in the last 5 minutes exceeds 3× the 7-day baseline.', 'high',
       jsonb_build_object('window_minutes', 5, 'spike_multiplier', 3.0, 'min_baseline_sessions', 3)),
      ('scraping_activity', 'Scraping Activity Detected',
       'Sessions visiting 15+ pages at robot-speed pace (<3 sec/page average).', 'high',
       jsonb_build_object('min_page_views', 15, 'max_seconds_per_page', 3, 'min_suspicious_sessions', 1)),
      ('honeypot_triggered', 'Honeypot Triggered',
       'A hidden element invisible to real users was interacted with. High-confidence bot signal.', 'critical',
       '{}'::jsonb),
      ('canary_hit', 'Canary Detected',
       'A hidden tracking URL invisible to real users was requested. '
       'Canary pixel = server-side image fetcher; canary link = automated link traversal.', 'critical',
       '{}'::jsonb)
    ) AS t(alert_type, alert_name, alert_description, severity, threshold_config)
  LOOP
    INSERT INTO public.behavioral_alerts (
      site_id, alert_type, alert_name, alert_description,
      severity, threshold_config, is_active, notification_settings
    )
    SELECT p_site_id, v_alert.alert_type, v_alert.alert_name, v_alert.alert_description,
           v_alert.severity, v_alert.threshold_config, true, '{}'::jsonb
    WHERE NOT EXISTS (
      SELECT 1 FROM public.behavioral_alerts b WHERE b.site_id = p_site_id AND b.alert_type = v_alert.alert_type
    );
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_inserted := v_inserted + v_count;
  END LOOP;
  RETURN jsonb_build_object('alerts_created', v_inserted, 'site_id', p_site_id);
END;
$$;

ALTER FUNCTION "public"."seed_cyber_alerts"("p_site_id" "uuid") OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."tracking_sessions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "session_id" "text" NOT NULL,
    "user_agent" "text",
    "ip_address" "text",
    "referrer" "text",
    "device_type" "text",
    "browser" "text",
    "os" "text",
    "screen_width" integer,
    "screen_height" integer,
    "viewport_width" integer,
    "viewport_height" integer,
    "started_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "last_activity" timestamp with time zone DEFAULT "now"() NOT NULL,
    "page_views" integer DEFAULT 1,
    "duration_seconds" integer DEFAULT 0,
    "session_rotation_count" integer DEFAULT 0,
    "last_rotation" timestamp with time zone DEFAULT "now"(),
    "utm_source" "text",
    "utm_medium" "text",
    "utm_campaign" "text",
    "utm_term" "text",
    "utm_content" "text",
    "referrer_url" "text",
    "country_code" "text",
    "region_code" "text",
    "geo_source" "text",
    CONSTRAINT "tracking_sessions_country_code_check" CHECK ((("country_code" IS NULL) OR ("country_code" ~ '^[A-Z]{2}$'::"text"))),
    CONSTRAINT "tracking_sessions_geo_source_check" CHECK ((("geo_source" IS NULL) OR ("geo_source" = ANY (ARRAY['ip'::"text", 'timezone'::"text", 'unknown'::"text"])))),
    CONSTRAINT "tracking_sessions_region_code_check" CHECK ((("region_code" IS NULL) OR ("region_code" ~ '^[A-Z0-9]{1,3}$'::"text")))
);

ALTER TABLE "public"."tracking_sessions" OWNER TO "postgres";

COMMENT ON COLUMN "public"."tracking_sessions"."utm_source" IS 'Traffic source (e.g., google, facebook, newsletter)';

COMMENT ON COLUMN "public"."tracking_sessions"."utm_medium" IS 'Marketing medium (e.g., cpc, email, social)';

COMMENT ON COLUMN "public"."tracking_sessions"."utm_campaign" IS 'Campaign name';

COMMENT ON COLUMN "public"."tracking_sessions"."utm_term" IS 'Paid keywords';

COMMENT ON COLUMN "public"."tracking_sessions"."utm_content" IS 'Ad content identifier';

COMMENT ON COLUMN "public"."tracking_sessions"."referrer_url" IS 'HTTP referrer URL';

CREATE OR REPLACE FUNCTION "public"."session_matches_filters"("p_session" "public"."tracking_sessions", "p_path" "text", "p_segment" "jsonb") RETURNS boolean
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
  SELECT (p_segment IS NULL OR NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(p_segment) f
            WHERE NOT COALESCE(CASE WHEN f->>'field' = 'builtin'
              THEN public.builtin_segment_match(f->>'value', p_session.device_type, p_session.referrer,
                                                p_session.utm_source, p_session.utm_medium)
              ELSE (
              WITH c AS (SELECT CASE f->>'field'
                           WHEN 'utm_source'   THEN p_session.utm_source
                           WHEN 'utm_medium'   THEN p_session.utm_medium
                           WHEN 'utm_campaign' THEN p_session.utm_campaign
                           WHEN 'utm_content'  THEN p_session.utm_content
                           WHEN 'utm_term'     THEN p_session.utm_term END AS col,
                         replace(replace(replace(f->>'value', '\', '\\'), '%', '\%'), '_', '\_') AS v)
              SELECT CASE f->>'op'
                       WHEN 'eq'          THEN lower(c.col) = lower(f->>'value')
                       WHEN 'contains'    THEN c.col ILIKE '%' || c.v || '%'
                       WHEN 'starts_with' THEN c.col ILIKE c.v || '%'
                       ELSE false END
              FROM c) END, false)))
     AND (p_path IS NULL OR EXISTS (
            SELECT 1 FROM public.page_views pv
            WHERE pv.session_id = p_session.id
              AND regexp_replace(pv.url, '^https?://[^/]+', '') LIKE public.path_like_prefix(p_path)))
$$;

ALTER FUNCTION "public"."session_matches_filters"("p_session" "public"."tracking_sessions", "p_path" "text", "p_segment" "jsonb") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."session_source_medium"("p_referrer" "text", "p_utm_source" "text", "p_utm_medium" "text", "p_site_host" "text", OUT "source" "text", OUT "medium" "text") RETURNS "record"
    LANGUAGE "plpgsql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
DECLARE
  v_host text;
  v_site text := regexp_replace(lower(coalesce(p_site_host, '')), '^www\.', '');
BEGIN
  IF nullif(trim(p_utm_source), '') IS NOT NULL THEN
    source := lower(left(trim(p_utm_source), 100));
    medium := coalesce(lower(left(nullif(trim(p_utm_medium), ''), 100)), '(not set)');
    RETURN;
  END IF;
  IF p_referrer IS NULL OR p_referrer = '' OR p_referrer = '(direct)' THEN
    source := '(direct)'; medium := '(none)'; RETURN;
  END IF;
  v_host := regexp_replace(lower(substring(p_referrer FROM '^[a-zA-Z][a-zA-Z0-9+.-]*://([^/:?#]+)')), '^www\.', '');
  IF v_host IS NULL OR v_host = '' THEN
    source := 'unknown'; medium := 'referral';
  ELSIF v_site <> '' AND (v_host = v_site OR v_host LIKE '%.' || v_site) THEN
    source := '(direct)'; medium := '(none)';
  ELSIF v_host LIKE '%google%' THEN
    source := 'google'; medium := 'organic';
  ELSIF v_host LIKE '%facebook%' THEN
    source := 'facebook'; medium := 'social';
  ELSIF v_host LIKE '%instagram%' THEN
    source := 'instagram'; medium := 'social';
  ELSIF v_host LIKE '%youtube%' THEN
    source := 'youtube'; medium := 'social';
  ELSIF v_host LIKE '%twitter%' OR v_host IN ('x.com', 't.co') THEN
    source := 'twitter'; medium := 'social';
  ELSIF v_host LIKE '%linkedin%' THEN
    source := 'linkedin'; medium := 'social';
  ELSE
    source := v_host; medium := 'referral';
  END IF;
END;
$$;

ALTER FUNCTION "public"."session_source_medium"("p_referrer" "text", "p_utm_source" "text", "p_utm_medium" "text", "p_site_host" "text", OUT "source" "text", OUT "medium" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."set_tracking_id"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  IF NEW.tracking_id IS NULL OR NEW.tracking_id = '' THEN
    NEW.tracking_id = public.generate_tracking_id();
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."set_tracking_id"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."set_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."set_updated_at"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."should_rotate_session"("p_session_id" "text", "p_site_id" "uuid") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  last_rotation_time timestamp with time zone;
BEGIN
  SELECT last_rotation INTO last_rotation_time
  FROM public.tracking_sessions
  WHERE session_id = p_session_id AND site_id = p_site_id;

  -- If no session found or more than 30 minutes since last rotation
  IF last_rotation_time IS NULL OR
     last_rotation_time < (now() - interval '30 minutes') THEN
    RETURN true;
  END IF;

  RETURN false;
END;
$$;

ALTER FUNCTION "public"."should_rotate_session"("p_session_id" "text", "p_site_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."site_jurisdiction_tighten_set_by"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    NEW.set_by := auth.uid();
  END IF;
  RETURN NEW;
END $$;

ALTER FUNCTION "public"."site_jurisdiction_tighten_set_by"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."site_uptime_cron_secret_matches"("p_secret" "text") RETURNS boolean
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  IF p_secret IS NULL OR length(p_secret) < 32 THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM vault.decrypted_secrets
    WHERE name = 'site_uptime_cron_secret' AND decrypted_secret = p_secret
  );
EXCEPTION WHEN undefined_table OR invalid_schema_name THEN
  RETURN false;
END;
$$;

ALTER FUNCTION "public"."site_uptime_cron_secret_matches"("p_secret" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."sites_reported_channel_enabled_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
DECLARE
  v_form_on boolean := NEW.reported_channel_policy_version IS NOT NULL AND NEW.reported_channel_form_field IS NOT NULL;
  v_hub_on  boolean := NEW.reported_channel_policy_version IS NOT NULL AND NEW.reported_channel_hubspot_property IS NOT NULL;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.reported_channel_enabled_at := CASE WHEN v_form_on OR v_hub_on THEN now() END;
    RETURN NEW;
  END IF;
  -- Never taken from the client: keep the stored value unless a path goes off → on or the version changes.
  NEW.reported_channel_enabled_at := OLD.reported_channel_enabled_at;
  IF (v_form_on AND NOT (OLD.reported_channel_policy_version IS NOT NULL AND OLD.reported_channel_form_field IS NOT NULL))
     OR (v_hub_on AND NOT (OLD.reported_channel_policy_version IS NOT NULL AND OLD.reported_channel_hubspot_property IS NOT NULL))
     OR ((v_form_on OR v_hub_on) AND NEW.reported_channel_policy_version IS DISTINCT FROM OLD.reported_channel_policy_version) THEN
    NEW.reported_channel_enabled_at := now();
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."sites_reported_channel_enabled_at"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."sites_set_aggregate_enabled_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
BEGIN
  IF NEW.aggregate_measurement AND (TG_OP = 'INSERT' OR NOT coalesce(OLD.aggregate_measurement, false)) THEN
    NEW.aggregate_enabled_at := now();
  ELSIF NOT NEW.aggregate_measurement THEN
    NEW.aggregate_enabled_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."sites_set_aggregate_enabled_at"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."social_network"("p_host" "text", "p_utm_source" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $_$
  WITH n AS (
    SELECT lower(btrim(coalesce(p_utm_source, ''))) AS src,
           regexp_replace(split_part(split_part(split_part(regexp_replace(lower(btrim(coalesce(p_host, ''))), '^[a-z]+://', ''), '/', 1), '?', 1), ':', 1), '^(www|m|mobile|l|lm)\.', '') AS host
  )
  SELECT CASE
    WHEN src IN ('facebook', 'facebook.com', 'fb', 'meta') THEN 'facebook'
    WHEN src IN ('instagram', 'instagram.com', 'ig') THEN 'instagram'
    WHEN src IN ('linkedin', 'linkedin.com', 'lnkd', 'lnkd.in', 'li') THEN 'linkedin'
    WHEN src IN ('twitter', 'twitter.com', 'x', 'x.com', 't.co', 'tw') THEN 'x'
    WHEN src IN ('tiktok', 'tiktok.com', 'tt') THEN 'tiktok'
    WHEN src IN ('youtube', 'youtube.com', 'yt') THEN 'youtube'
    WHEN src IN ('pinterest', 'pinterest.com', 'pin') THEN 'pinterest'
    WHEN src IN ('reddit', 'reddit.com') THEN 'reddit'
    WHEN src IN ('threads', 'threads.net', 'threads.com') THEN 'threads'
    WHEN src IN ('bluesky', 'bsky', 'bsky.app') THEN 'bluesky'
    WHEN src IN ('mastodon') THEN 'mastodon'
    WHEN src IN ('snapchat', 'snapchat.com', 'snap') THEN 'snapchat'
    WHEN host ~ '(^|\.)(facebook\.com|fb\.com|fb\.me)$' THEN 'facebook'
    WHEN host ~ '(^|\.)instagram\.com$' THEN 'instagram'
    WHEN host ~ '(^|\.)(linkedin\.com|lnkd\.in)$' THEN 'linkedin'
    WHEN host ~ '(^|\.)(twitter\.com|x\.com|t\.co)$' THEN 'x'
    WHEN host ~ '(^|\.)tiktok\.com$' THEN 'tiktok'
    WHEN host ~ '(^|\.)(youtube\.com|youtu\.be)$' THEN 'youtube'
    WHEN host ~ '(^|\.)(pinterest\.[a-z.]+|pin\.it)$' THEN 'pinterest'
    WHEN host ~ '(^|\.)(reddit\.com|redd\.it)$' THEN 'reddit'
    WHEN host ~ '(^|\.)(threads\.net|threads\.com)$' THEN 'threads'
    WHEN host ~ '(^|\.)(bsky\.app|bsky\.social)$' THEN 'bluesky'
    WHEN host ~ '(^|\.)(mastodon\.[a-z.]+|mstdn\.[a-z.]+|mas\.to)$' THEN 'mastodon'
    WHEN host ~ '(^|\.)snapchat\.com$' THEN 'snapchat'
  END
  FROM n
$_$;

ALTER FUNCTION "public"."social_network"("p_host" "text", "p_utm_source" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."touch_ip_segment_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END;
$$;

ALTER FUNCTION "public"."touch_ip_segment_updated_at"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."touch_tracking_session"("p_site_id" "uuid", "p_session" "text", "p_at" timestamp with time zone) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_ts      timestamptz := least(coalesce(p_at, now()), now() + interval '5 minutes');
  v_timeout integer;
BEGIN
  IF p_site_id IS NULL OR coalesce(p_session, '') = '' THEN RETURN; END IF;

  SELECT coalesce(session_timeout_minutes, 30) INTO v_timeout FROM public.sites WHERE id = p_site_id;
  IF v_timeout IS NULL THEN RETURN; END IF;

  UPDATE public.tracking_sessions
    SET last_activity = greatest(last_activity, v_ts)
  WHERE id = (
    SELECT id FROM public.tracking_sessions
    WHERE site_id = p_site_id AND session_id = p_session
      AND coalesce(last_activity, started_at) > v_ts - make_interval(mins => v_timeout)
      AND started_at <= v_ts
    ORDER BY started_at DESC LIMIT 1
  );
END;
$$;

ALTER FUNCTION "public"."touch_tracking_session"("p_site_id" "uuid", "p_session" "text", "p_at" timestamp with time zone) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."tracking_check_advance"("p_from" timestamp with time zone, "p_frequency" "text") RETURNS timestamp with time zone
    LANGUAGE "sql" STABLE
    SET "search_path" TO 'public'
    AS $$
  SELECT p_from + CASE p_frequency WHEN 'weekly' THEN interval '7 days' ELSE interval '1 month' END;
$$;

ALTER FUNCTION "public"."tracking_check_advance"("p_from" timestamp with time zone, "p_frequency" "text") OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."tracking_check_tasks" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "run_id" "uuid" NOT NULL,
    "site_role" "text" NOT NULL,
    "path" "text" NOT NULL,
    "kind" "text" NOT NULL,
    "legacy" boolean DEFAULT false NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "attempts" integer DEFAULT 0 NOT NULL,
    "error" "text",
    "claimed_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "clock_timestamp"() NOT NULL,
    CONSTRAINT "tracking_check_tasks_kind_check" CHECK (("kind" = ANY (ARRAY['fetch'::"text", 'browser'::"text"]))),
    CONSTRAINT "tracking_check_tasks_site_role_check" CHECK (("site_role" = ANY (ARRAY['baseline'::"text", 'target'::"text"]))),
    CONSTRAINT "tracking_check_tasks_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'running'::"text", 'done'::"text", 'failed'::"text"])))
);

ALTER TABLE "public"."tracking_check_tasks" OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."tracking_check_claim_tasks"("p_kind" "text", "p_limit" integer) RETURNS SETOF "public"."tracking_check_tasks"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  -- UPDATE ... RETURNING does not preserve the subquery's ORDER BY (it can plan as a
  -- HashAggregate semi-join), so the outer SELECT re-sorts the claimed rows explicitly.
  WITH claimed AS (
    UPDATE public.tracking_check_tasks t
       SET status = 'running', attempts = t.attempts + 1, claimed_at = now()
     WHERE t.id IN (
       SELECT id FROM public.tracking_check_tasks
        WHERE status = 'pending' AND kind = p_kind
        ORDER BY created_at
        LIMIT p_limit
        FOR UPDATE SKIP LOCKED)
    RETURNING t.*
  )
  SELECT * FROM claimed ORDER BY created_at;
$$;

ALTER FUNCTION "public"."tracking_check_claim_tasks"("p_kind" "text", "p_limit" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."tracking_check_cron_secret_matches"("p_secret" "text") RETURNS boolean
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  IF p_secret IS NULL OR length(p_secret) < 32 THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM vault.decrypted_secrets
    WHERE name = 'tracking_check_cron_secret' AND decrypted_secret = p_secret
  );
EXCEPTION WHEN undefined_table OR invalid_schema_name THEN
  RETURN false;
END;
$$;

ALTER FUNCTION "public"."tracking_check_cron_secret_matches"("p_secret" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."tracking_check_enqueue_due"("p_limit" integer DEFAULT 20) RETURNS SETOF "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  s public.tracking_check_schedules%ROWTYPE;
  v_run uuid;
  v_roles text[];
  v_next timestamptz;
  v_at timestamptz;
  v_count integer;
BEGIN
  FOR s IN
    SELECT * FROM public.tracking_check_schedules
     WHERE enabled AND next_run_at <= now()
     ORDER BY next_run_at
     LIMIT p_limit
     FOR UPDATE SKIP LOCKED
  LOOP
    IF EXISTS (SELECT 1 FROM public.tracking_check_runs WHERE schedule_id = s.id AND status IN ('running', 'assessing')) THEN
      CONTINUE;
    END IF;

    -- Nothing to check: switch the schedule off instead of creating runs that never finish.
    IF jsonb_typeof(s.pages -> 'pages') IS DISTINCT FROM 'array' OR jsonb_array_length(s.pages -> 'pages') = 0 THEN
      UPDATE public.tracking_check_schedules SET enabled = false, updated_at = now() WHERE id = s.id;
      CONTINUE;
    END IF;

    INSERT INTO public.tracking_check_runs (user_id, mode, baseline_url, target_url, policy, pages, schedule_id, trigger)
    VALUES (s.user_id, s.mode, s.baseline_url, s.target_url, s.policy, s.pages, s.id, 'scheduled')
    RETURNING id INTO v_run;

    -- Same task layout as tracking-check-start: per page, per site role, fetch then browser, then
    -- legacy URLs. Tasks are claimed by created_at; one microsecond apart keeps that order exact.
    v_roles := CASE WHEN s.mode = 'comparison' THEN ARRAY['baseline', 'target'] ELSE ARRAY['target'] END;
    v_at := clock_timestamp();
    INSERT INTO public.tracking_check_tasks (run_id, site_role, path, kind, legacy, created_at)
    SELECT v_run, r.role, p.path, k.kind, false,
           v_at + (row_number() OVER (ORDER BY p.ord, r.rord, k.kord)) * interval '1 microsecond'
      FROM jsonb_array_elements_text(s.pages -> 'pages') WITH ORDINALITY AS p(path, ord)
     CROSS JOIN unnest(v_roles) WITH ORDINALITY AS r(role, rord)
     CROSS JOIN unnest(ARRAY['fetch', 'browser']) WITH ORDINALITY AS k(kind, kord);
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF s.mode = 'comparison' AND jsonb_typeof(s.pages -> 'legacy') = 'array' THEN
      INSERT INTO public.tracking_check_tasks (run_id, site_role, path, kind, legacy, created_at)
      SELECT v_run, 'target', l.path, 'fetch', true, v_at + (v_count + l.ord) * interval '1 microsecond'
        FROM jsonb_array_elements_text(s.pages -> 'legacy') WITH ORDINALITY AS l(path, ord);
    END IF;

    -- Keep the cadence anchored to the schedule; after a long outage, start again from now.
    v_next := public.tracking_check_advance(s.next_run_at, s.frequency);
    IF v_next <= now() THEN v_next := public.tracking_check_advance(now(), s.frequency); END IF;
    UPDATE public.tracking_check_schedules
       SET last_run_id = v_run, last_run_at = now(), next_run_at = v_next, updated_at = now()
     WHERE id = s.id;

    RETURN NEXT v_run;
  END LOOP;
END;
$$;

ALTER FUNCTION "public"."tracking_check_enqueue_due"("p_limit" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."tracking_check_recover_stale"("p_seconds" integer) RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  UPDATE public.tracking_check_tasks
     SET status = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'pending' END,
         error = coalesce(error, 'Worker timed out')
   WHERE status = 'running' AND claimed_at < now() - make_interval(secs => p_seconds);
$$;

ALTER FUNCTION "public"."tracking_check_recover_stale"("p_seconds" integer) OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."tracking_check_retention"() RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  DELETE FROM public.tracking_check_observations WHERE created_at < now() - interval '90 days';
  UPDATE public.tracking_check_runs
     SET auth_ciphertext = NULL, auth_expires_at = NULL
   WHERE auth_ciphertext IS NOT NULL AND (status IN ('done', 'failed') OR auth_expires_at < now());
  -- Runs that entered 'assessing' before assessing_at existed fall back to created_at.
  UPDATE public.tracking_check_runs
     SET status = 'running', assessing_at = NULL
   WHERE status = 'assessing' AND coalesce(assessing_at, created_at) < now() - interval '10 minutes';
$$;

ALTER FUNCTION "public"."tracking_check_retention"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."tracking_check_runs_to_finalize"() RETURNS SETOF "uuid"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  SELECT r.id FROM public.tracking_check_runs r
   WHERE r.status = 'running'
     AND NOT EXISTS (SELECT 1 FROM public.tracking_check_tasks t WHERE t.run_id = r.id AND t.status IN ('pending', 'running'));
$$;

ALTER FUNCTION "public"."tracking_check_runs_to_finalize"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."update_behavioral_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."update_behavioral_updated_at"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."update_content_performance"() RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    AS $$
BEGIN
  INSERT INTO content_performance (site_id, content_id, content_name, content_type, date, impressions, clicks, hovers, ctr)
  SELECT
    site_id,
    content_id,
    MAX(content_name) as content_name,
    MAX(content_type) as content_type,
    DATE(created_at) as date,
    COUNT(*) FILTER (WHERE interaction_type = 'impression') as impressions,
    COUNT(*) FILTER (WHERE interaction_type = 'click') as clicks,
    COUNT(*) FILTER (WHERE interaction_type = 'hover') as hovers,
    CASE
      WHEN COUNT(*) FILTER (WHERE interaction_type = 'impression') > 0
      THEN (COUNT(*) FILTER (WHERE interaction_type = 'click')::DECIMAL /
            COUNT(*) FILTER (WHERE interaction_type = 'impression') * 100)
      ELSE 0
    END as ctr
  FROM content_interactions
  WHERE DATE(created_at) = CURRENT_DATE - INTERVAL '1 day'
  GROUP BY site_id, content_id, DATE(created_at)
  ON CONFLICT (site_id, content_id, date)
  DO UPDATE SET
    impressions = EXCLUDED.impressions,
    clicks = EXCLUDED.clicks,
    hovers = EXCLUDED.hovers,
    ctr = EXCLUDED.ctr,
    updated_at = NOW();
END;
$$;

ALTER FUNCTION "public"."update_content_performance"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."update_credential_audit_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END;
$$;

ALTER FUNCTION "public"."update_credential_audit_updated_at"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."update_custom_report_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."update_custom_report_updated_at"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."update_dashboard_insights_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."update_dashboard_insights_updated_at"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."update_next_send_time"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN
  NEW.next_send_at := calculate_next_send_time(
    NEW.frequency,
    NEW.day_of_week,
    NEW.day_of_month,
    NEW.time_of_day
  );
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."update_next_send_time"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."update_server_log_analytics_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."update_server_log_analytics_updated_at"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."update_updated_at_column"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

ALTER FUNCTION "public"."update_updated_at_column"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."update_utm_segments_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END;
$$;

ALTER FUNCTION "public"."update_utm_segments_updated_at"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."update_visitor_metrics"("p_visitor_id" "uuid") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_metrics RECORD;
  v_engagement_score FLOAT;
  v_rfm RECORD;
  v_segments TEXT[];
  v_primary_segment TEXT;
BEGIN
  -- Aggregate metrics from visitor_session_links
  SELECT
    COUNT(*) as total_sessions,
    COALESCE(SUM(pageviews), 0) as total_pageviews,
    COALESCE(SUM(events), 0) as total_events,
    COALESCE(SUM(duration_seconds), 0) as total_time_seconds,
    COALESCE(AVG(duration_seconds), 0) as avg_duration,
    COALESCE(AVG(pageviews), 0) as avg_pages_per_session,
    COUNT(*) FILTER (WHERE had_conversion = true) as total_conversions
  INTO v_metrics
  FROM public.visitor_session_links
  WHERE visitor_id = p_visitor_id;

  -- Update visitor metrics
  UPDATE public.unified_visitors
  SET
    total_pageviews = v_metrics.total_pageviews,
    total_events = v_metrics.total_events,
    total_time_on_site_seconds = v_metrics.total_time_seconds,
    avg_session_duration_seconds = v_metrics.avg_duration,
    avg_pages_per_session = v_metrics.avg_pages_per_session,
    total_conversions = v_metrics.total_conversions,
    updated_at = now()
  WHERE id = p_visitor_id;

  -- Calculate engagement score
  v_engagement_score := public.calculate_engagement_score(p_visitor_id);

  -- Calculate RFM scores
  SELECT * INTO v_rfm FROM public.calculate_rfm_scores(p_visitor_id);

  -- Classify segments
  v_segments := public.classify_visitor_segments(p_visitor_id);

  -- Determine primary segment (first in priority order)
  v_primary_segment := CASE
    WHEN array_length(v_segments, 1) > 0 THEN v_segments[1]
    ELSE NULL
  END;

  -- Update scores and segments
  UPDATE public.unified_visitors
  SET
    engagement_score = v_engagement_score,
    recency_score = v_rfm.recency_score,
    frequency_score = v_rfm.frequency_score,
    rfm_segment = v_rfm.rfm_segment,
    segments = v_segments,
    primary_segment = v_primary_segment,
    updated_at = now()
  WHERE id = p_visitor_id;
END;
$$;

ALTER FUNCTION "public"."update_visitor_metrics"("p_visitor_id" "uuid") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."upsert_ai_agent_session"("p_site_id" "uuid", "p_session_id" "text", "p_bot_type" "text", "p_bot_name" "text", "p_url" "text", "p_is_visual_browser" boolean DEFAULT false, "p_is_asset" boolean DEFAULT false, "p_asset_type" "text" DEFAULT NULL::"text") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  v_session_uuid UUID;
  v_step_number INTEGER;
  v_page_type TEXT;
BEGIN
  -- Försök hitta befintlig session
  SELECT id INTO v_session_uuid
  FROM public.ai_agent_sessions
  WHERE site_id = p_site_id AND session_id = p_session_id;

  IF v_session_uuid IS NULL THEN
    -- Skapa ny session
    INSERT INTO public.ai_agent_sessions (
      site_id, session_id, bot_type, bot_name,
      is_visual_browser, browser_type
    ) VALUES (
      p_site_id, p_session_id, p_bot_type, p_bot_name,
      p_is_visual_browser,
      CASE
        WHEN p_is_visual_browser THEN 'visual'
        ELSE 'headless'
      END
    )
    RETURNING id INTO v_session_uuid;

    v_step_number := 1;
  ELSE
    -- Uppdatera befintlig session
    UPDATE public.ai_agent_sessions
    SET
      last_activity_at = now(),
      total_requests = total_requests + 1,
      total_pages_viewed = CASE WHEN NOT p_is_asset THEN total_pages_viewed + 1 ELSE total_pages_viewed END,
      total_assets_loaded = CASE WHEN p_is_asset THEN total_assets_loaded + 1 ELSE total_assets_loaded END,
      is_visual_browser = CASE WHEN p_is_visual_browser THEN true ELSE is_visual_browser END
    WHERE id = v_session_uuid;

    SELECT COALESCE(MAX(step_number), 0) + 1 INTO v_step_number
    FROM public.ai_agent_journey_steps
    WHERE session_id = v_session_uuid;
  END IF;

  -- Bestäm page type baserat på URL
  v_page_type := CASE
    WHEN p_url ~* '(checkout|cart|payment|order)' THEN 'checkout'
    WHEN p_url ~* '(thank|success|confirmation|complete)' THEN 'conversion'
    WHEN p_url ~* '(product|item|sku)' THEN 'product'
    WHEN p_url ~* '(category|collection|shop)' THEN 'category'
    WHEN v_step_number = 1 THEN 'landing'
    ELSE 'other'
  END;

  -- Lägg till journey step
  INSERT INTO public.ai_agent_journey_steps (
    session_id, site_id, step_number, url, page_type,
    request_type, asset_type
  ) VALUES (
    v_session_uuid, p_site_id, v_step_number, p_url, v_page_type,
    CASE WHEN p_is_asset THEN 'asset' ELSE 'page' END,
    p_asset_type
  );

  -- Kolla om det är en konvertering
  IF v_page_type = 'conversion' THEN
    UPDATE public.ai_agent_sessions
    SET reached_conversion = true,
        conversion_page = p_url,
        conversion_at = now()
    WHERE id = v_session_uuid;
  END IF;

  RETURN v_session_uuid;
END;
$$;

ALTER FUNCTION "public"."upsert_ai_agent_session"("p_site_id" "uuid", "p_session_id" "text", "p_bot_type" "text", "p_bot_name" "text", "p_url" "text", "p_is_visual_browser" boolean, "p_is_asset" boolean, "p_asset_type" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."upsert_bot_hourly_stats"("p_company_id" "uuid", "p_bot_name" "text", "p_bot_category" "text") RETURNS "void"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
  INSERT INTO public.bot_hourly_stats (company_id, hour, bot_name, bot_category, request_count)
  VALUES (p_company_id, date_trunc('hour', now()), p_bot_name, p_bot_category, 1)
  ON CONFLICT (company_id, hour, bot_name)
  DO UPDATE SET
    request_count = bot_hourly_stats.request_count + 1,
    bot_category  = EXCLUDED.bot_category;
$$;

ALTER FUNCTION "public"."upsert_bot_hourly_stats"("p_company_id" "uuid", "p_bot_name" "text", "p_bot_category" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."upsert_unified_visitor"("p_site_id" "uuid", "p_visitor_fingerprint" "text", "p_session_id" "text", "p_visitor_type" "text" DEFAULT 'unknown'::"text", "p_ai_agent_type" "text" DEFAULT NULL::"text", "p_device_type" "text" DEFAULT NULL::"text", "p_browser" "text" DEFAULT NULL::"text", "p_os" "text" DEFAULT NULL::"text", "p_referrer" "text" DEFAULT NULL::"text", "p_utm_source" "text" DEFAULT NULL::"text", "p_utm_medium" "text" DEFAULT NULL::"text", "p_utm_campaign" "text" DEFAULT NULL::"text", "p_country_code" "text" DEFAULT NULL::"text") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
DECLARE
  v_visitor_id UUID;
  v_is_new_visitor BOOLEAN;
BEGIN
  -- Try to find existing visitor
  SELECT id INTO v_visitor_id
  FROM public.unified_visitors
  WHERE site_id = p_site_id
    AND visitor_fingerprint = p_visitor_fingerprint;

  v_is_new_visitor := (v_visitor_id IS NULL);

  IF v_is_new_visitor THEN
    -- Create new visitor
    INSERT INTO public.unified_visitors (
      site_id,
      visitor_fingerprint,
      first_session_id,
      visitor_type,
      ai_agent_type,
      primary_device_type,
      primary_browser,
      primary_os,
      first_referrer,
      first_utm_source,
      first_utm_medium,
      first_utm_campaign,
      last_referrer,
      last_utm_source,
      last_utm_medium,
      country_code,
      total_sessions,
      total_human_sessions,
      total_ai_agent_sessions
    ) VALUES (
      p_site_id,
      p_visitor_fingerprint,
      p_session_id,
      p_visitor_type,
      p_ai_agent_type,
      p_device_type,
      p_browser,
      p_os,
      p_referrer,
      p_utm_source,
      p_utm_medium,
      p_utm_campaign,
      p_referrer,
      p_utm_source,
      p_utm_medium,
      p_country_code,
      1,
      CASE WHEN p_visitor_type = 'human' THEN 1 ELSE 0 END,
      CASE WHEN p_visitor_type = 'ai_agent' THEN 1 ELSE 0 END
    )
    RETURNING id INTO v_visitor_id;
  ELSE
    -- Update existing visitor
    UPDATE public.unified_visitors
    SET
      last_seen_at = now(),
      total_sessions = total_sessions + 1,
      total_human_sessions = CASE WHEN p_visitor_type = 'human' THEN total_human_sessions + 1 ELSE total_human_sessions END,
      total_ai_agent_sessions = CASE WHEN p_visitor_type = 'ai_agent' THEN total_ai_agent_sessions + 1 ELSE total_ai_agent_sessions END,

      -- Update visitor type if more certain now
      visitor_type = CASE
        WHEN p_visitor_type != 'unknown' THEN p_visitor_type
        ELSE visitor_type
      END,
      ai_agent_type = COALESCE(p_ai_agent_type, ai_agent_type),

      -- Update last referrer/UTM
      last_referrer = COALESCE(p_referrer, last_referrer),
      last_utm_source = COALESCE(p_utm_source, last_utm_source),
      last_utm_medium = COALESCE(p_utm_medium, last_utm_medium),

      -- Update device info if provided (take most recent)
      primary_device_type = COALESCE(p_device_type, primary_device_type),
      primary_browser = COALESCE(p_browser, primary_browser),
      primary_os = COALESCE(p_os, primary_os),

      updated_at = now()
    WHERE id = v_visitor_id;
  END IF;

  RETURN v_visitor_id;
END;
$$;

ALTER FUNCTION "public"."upsert_unified_visitor"("p_site_id" "uuid", "p_visitor_fingerprint" "text", "p_session_id" "text", "p_visitor_type" "text", "p_ai_agent_type" "text", "p_device_type" "text", "p_browser" "text", "p_os" "text", "p_referrer" "text", "p_utm_source" "text", "p_utm_medium" "text", "p_utm_campaign" "text", "p_country_code" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."upsert_user_identity"("p_site_id" "uuid", "p_user_hash" "text", "p_session_id" "text", "p_revenue" numeric) RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  existing_identity RECORD;
BEGIN
  -- Get existing identity
  SELECT * INTO existing_identity
  FROM public.user_identities
  WHERE site_id = p_site_id AND user_hash = p_user_hash;

  IF existing_identity IS NOT NULL THEN
    -- Update existing identity
    UPDATE public.user_identities
    SET
      session_ids = array_append(session_ids, p_session_id),
      total_sessions = total_sessions + 1,
      total_revenue = total_revenue + p_revenue,
      last_seen = now()
    WHERE site_id = p_site_id AND user_hash = p_user_hash;
  ELSE
    -- Insert new identity
    INSERT INTO public.user_identities (
      site_id, user_hash, session_ids, total_sessions,
      total_revenue, consent_granted
    ) VALUES (
      p_site_id, p_user_hash, ARRAY[p_session_id], 1,
      p_revenue, true
    );
  END IF;
END;
$$;

ALTER FUNCTION "public"."upsert_user_identity"("p_site_id" "uuid", "p_user_hash" "text", "p_session_id" "text", "p_revenue" numeric) OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."uptime_alerts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "kind" "text" NOT NULL,
    "detail" "text",
    "opened_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "resolved_at" timestamp with time zone,
    "opened_notified_at" timestamp with time zone,
    "resolved_notified_at" timestamp with time zone,
    CONSTRAINT "uptime_alerts_kind_check" CHECK (("kind" = ANY (ARRAY['down'::"text", 'snippet_missing'::"text"])))
);

ALTER TABLE "public"."uptime_alerts" OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."uptime_alerts_to_email"() RETURNS SETOF "public"."uptime_alerts"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  SELECT * FROM public.uptime_alerts a
   WHERE (a.resolved_at IS NULL AND a.opened_notified_at IS NULL)
      OR (a.resolved_at IS NOT NULL AND a.opened_notified_at IS NOT NULL AND a.resolved_notified_at IS NULL)
   ORDER BY a.site_id, a.opened_at
$$;

ALTER FUNCTION "public"."uptime_alerts_to_email"() OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."url_path_key"("p_url" "text") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE STRICT
    SET "search_path" TO ''
    AS $$
  SELECT CASE WHEN k = '' THEN '/' ELSE k END
  FROM (SELECT rtrim(split_part(split_part(regexp_replace(coalesce(p_url, ''), '^[a-z]+://[^/]+', '', 'i'), '?', 1), '#', 1), '/') AS k) s;
$$;

ALTER FUNCTION "public"."url_path_key"("p_url" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."validate_api_key"("p_key_hash" "text") RETURNS TABLE("api_key_id" "uuid", "company_id" "uuid", "site_id" "uuid", "permissions" "text"[], "rate_limit" integer)
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'public'
    AS $$
BEGIN
  RETURN QUERY
  SELECT k.id, k.company_id, k.site_id, k.permissions, k.rate_limit
  FROM api_keys k
  WHERE k.key_hash = p_key_hash
    AND k.is_active = TRUE
    AND (k.expires_at IS NULL OR k.expires_at > NOW());

  UPDATE api_keys SET last_used_at = NOW() WHERE key_hash = p_key_hash;
END;
$$;

ALTER FUNCTION "public"."validate_api_key"("p_key_hash" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."validate_consent_for_tracking"("p_site_id" "uuid", "p_session_id" "text", "p_consent_type" "text") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE
  latest_consent RECORD;
  site_config JSONB;
BEGIN
  -- Get site configuration
  SELECT server_side_tracking_config INTO site_config
  FROM public.sites
  WHERE id = p_site_id;

  -- If blocking is disabled, allow all
  IF NOT (site_config->>'block_analytics_without_consent')::boolean AND p_consent_type = 'analytics' THEN
    RETURN true;
  END IF;

  IF NOT (site_config->>'block_marketing_without_consent')::boolean AND p_consent_type = 'marketing' THEN
    RETURN true;
  END IF;

  -- Get latest consent for this session and site
  SELECT * INTO latest_consent
  FROM public.cookie_consents
  WHERE site_id = p_site_id
    AND session_id = p_session_id
  ORDER BY created_at DESC
  LIMIT 1;

  -- If no consent found, block
  IF latest_consent IS NULL THEN
    RETURN false;
  END IF;

  -- Check specific consent type
  CASE p_consent_type
    WHEN 'analytics' THEN
      RETURN (latest_consent.consent_types->>'analytics')::boolean;
    WHEN 'marketing' THEN
      RETURN (latest_consent.consent_types->>'marketing')::boolean;
    WHEN 'preferences' THEN
      RETURN (latest_consent.consent_types->>'preferences')::boolean;
    WHEN 'necessary' THEN
      RETURN true; -- Always allow necessary
    ELSE
      RETURN false;
  END CASE;
END;
$$;

ALTER FUNCTION "public"."validate_consent_for_tracking"("p_site_id" "uuid", "p_session_id" "text", "p_consent_type" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."validate_email"("email_input" "text") RETURNS boolean
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
BEGIN
  -- Basic email validation regex
  RETURN email_input ~ '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$';
END;
$_$;

ALTER FUNCTION "public"."validate_email"("email_input" "text") OWNER TO "postgres";

CREATE OR REPLACE FUNCTION "public"."waitlist_retention"() RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
DECLARE n integer;
BEGIN
  DELETE FROM public.waitlist
  WHERE greatest(created_at, coalesce(reviewed_at, created_at)) < now() - interval '12 months';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

ALTER FUNCTION "public"."waitlist_retention"() OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."ab_test_assignments" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "test_id" "uuid" NOT NULL,
    "variant_id" "uuid" NOT NULL,
    "session_id" "text" NOT NULL,
    "user_identifier" "text",
    "assigned_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "site_id" "uuid" NOT NULL
);

ALTER TABLE "public"."ab_test_assignments" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."ab_test_results" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "test_id" "uuid" NOT NULL,
    "variant_id" "uuid" NOT NULL,
    "site_id" "uuid" NOT NULL,
    "sessions" integer DEFAULT 0 NOT NULL,
    "conversions" integer DEFAULT 0 NOT NULL,
    "conversion_rate" numeric DEFAULT 0.00 NOT NULL,
    "revenue" numeric DEFAULT 0.00,
    "statistical_significance" numeric,
    "confidence_interval_lower" numeric,
    "confidence_interval_upper" numeric,
    "p_value" numeric,
    "calculated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "date" "date" DEFAULT CURRENT_DATE NOT NULL
);

ALTER TABLE "public"."ab_test_results" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."ab_test_variants" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "test_id" "uuid" NOT NULL,
    "variant_name" "text" NOT NULL,
    "variant_description" "text",
    "variant_config" "jsonb",
    "traffic_percentage" integer DEFAULT 50 NOT NULL,
    "is_control" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."ab_test_variants" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."ab_tests" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "test_name" "text" NOT NULL,
    "test_description" "text",
    "test_status" "text" DEFAULT 'draft'::"text" NOT NULL,
    "test_type" "text" DEFAULT 'page'::"text" NOT NULL,
    "start_date" timestamp with time zone,
    "end_date" timestamp with time zone,
    "traffic_allocation" "jsonb" DEFAULT '{"variant_a": 50, "variant_b": 50}'::"jsonb" NOT NULL,
    "conversion_goal" "text" NOT NULL,
    "conversion_metric" "text" DEFAULT 'conversion_rate'::"text" NOT NULL,
    "baseline_value" numeric,
    "target_lift" numeric,
    "confidence_level" integer DEFAULT 95 NOT NULL,
    "minimum_sample_size" integer,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_by" "uuid"
);

ALTER TABLE "public"."ab_tests" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."agent_activity_log" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "agent_id" "uuid",
    "activity_type" "text" NOT NULL,
    "url" "text",
    "request_method" "text",
    "response_status" integer,
    "response_time_ms" integer,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb",
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."agent_activity_log" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."agent_definitions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "company_id" "uuid" NOT NULL,
    "agent_name" "text" NOT NULL,
    "description" "text",
    "default_model" "text",
    "tags" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."agent_definitions" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."agent_hourly_stats" (
    "company_id" "uuid" NOT NULL,
    "hour" timestamp with time zone NOT NULL,
    "agent_name" "text" NOT NULL,
    "model" "text" DEFAULT ''::"text" NOT NULL,
    "total_tasks" integer DEFAULT 0 NOT NULL,
    "total_spans" integer DEFAULT 0 NOT NULL,
    "input_tokens" bigint DEFAULT 0 NOT NULL,
    "output_tokens" bigint DEFAULT 0 NOT NULL,
    "estimated_cost_usd" numeric(12,4) DEFAULT 0 NOT NULL,
    "p50_duration_ms" integer,
    "p95_duration_ms" integer,
    "p99_duration_ms" integer,
    "tool_calls_total" integer DEFAULT 0 NOT NULL,
    "tool_calls_ok" integer DEFAULT 0 NOT NULL,
    "escalations" integer DEFAULT 0 NOT NULL,
    "hallucination_flags" integer DEFAULT 0 NOT NULL,
    "tasks_with_retry" integer DEFAULT 0 NOT NULL
);

ALTER TABLE "public"."agent_hourly_stats" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."agent_macros" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "description" "text",
    "macro_type" "text" NOT NULL,
    "config" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "is_active" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    CONSTRAINT "agent_macros_macro_type_check" CHECK (("macro_type" = ANY (ARRAY['browser_profile'::"text", 'detection_rule'::"text", 'tracking_config'::"text"])))
);

ALTER TABLE "public"."agent_macros" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."agent_model_pricing" (
    "model_id" "text" NOT NULL,
    "provider" "text" NOT NULL,
    "input_cost_per_1m" numeric(10,4) DEFAULT 0 NOT NULL,
    "output_cost_per_1m" numeric(10,4) DEFAULT 0 NOT NULL,
    "effective_from" timestamp with time zone DEFAULT "now"() NOT NULL,
    "notes" "text"
);

ALTER TABLE "public"."agent_model_pricing" OWNER TO "postgres";

COMMENT ON TABLE "public"."agent_model_pricing" IS 'Provider model pricing in USD per 1M tokens. Used to compute estimated_cost_usd in agent_spans.';

CREATE TABLE IF NOT EXISTS "public"."agent_registry" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "agent_name" "text" NOT NULL,
    "agent_type" "text" DEFAULT 'custom_bot'::"text" NOT NULL,
    "description" "text",
    "user_agent_pattern" "text",
    "ip_range" "text",
    "endpoint_url" "text",
    "api_key_hint" "text",
    "total_requests" integer DEFAULT 0,
    "last_seen_at" timestamp with time zone,
    "is_active" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    "organization_id" "uuid"
);

ALTER TABLE "public"."agent_registry" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."agent_runs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "function_name" "text" NOT NULL,
    "status" "text" DEFAULT 'running'::"text" NOT NULL,
    "model" "text",
    "prompt" "text",
    "queries_run" "jsonb",
    "data_snapshot" "jsonb",
    "output" "jsonb",
    "input_tokens" integer,
    "output_tokens" integer,
    "duration_ms" integer,
    "started_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "completed_at" timestamp with time zone,
    "error_message" "text"
);

ALTER TABLE "public"."agent_runs" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."agent_spans" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "company_id" "uuid" NOT NULL,
    "received_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "trace_id" "text" NOT NULL,
    "span_id" "text" NOT NULL,
    "parent_span_id" "text",
    "span_name" "text" NOT NULL,
    "span_kind" "text",
    "status_code" "text" DEFAULT 'UNSET'::"text" NOT NULL,
    "status_message" "text",
    "start_time" timestamp with time zone NOT NULL,
    "end_time" timestamp with time zone,
    "duration_ms" integer GENERATED ALWAYS AS (
CASE
    WHEN ("end_time" IS NOT NULL) THEN ((EXTRACT(epoch FROM ("end_time" - "start_time")) * (1000)::numeric))::integer
    ELSE NULL::integer
END) STORED,
    "gen_ai_provider_name" "text",
    "gen_ai_request_model" "text",
    "gen_ai_operation_name" "text",
    "gen_ai_conversation_id" "text",
    "gen_ai_agent_name" "text",
    "gen_ai_agent_id" "text",
    "gen_ai_agent_version" "text",
    "gen_ai_usage_input_tokens" integer,
    "gen_ai_usage_output_tokens" integer,
    "gen_ai_usage_total_tokens" integer GENERATED ALWAYS AS ((COALESCE("gen_ai_usage_input_tokens", 0) + COALESCE("gen_ai_usage_output_tokens", 0))) STORED,
    "estimated_cost_usd" numeric(12,6),
    "tool_name" "text",
    "tool_call_id" "text",
    "mcp_server" "text",
    "data_source_id" "text",
    "retrieval_score" numeric(5,4),
    "eval_score" numeric(5,2),
    "had_retry" boolean DEFAULT false NOT NULL,
    "escalated" boolean DEFAULT false NOT NULL,
    "has_hallucination_flag" boolean DEFAULT false NOT NULL,
    "web_session_id" "text",
    "attributes" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "resource_attributes" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    CONSTRAINT "agent_spans_status_check" CHECK (("status_code" = ANY (ARRAY['OK'::"text", 'ERROR'::"text", 'UNSET'::"text"])))
);

ALTER TABLE "public"."agent_spans" OWNER TO "postgres";

COMMENT ON COLUMN "public"."agent_spans"."web_session_id" IS 'CortIQ web session ID (from gen_ai.conversation_id or cortiq.web_session_id) for conversion attribution.';

CREATE TABLE IF NOT EXISTS "public"."aggregate_conversions_daily" (
    "site_id" "uuid" NOT NULL,
    "day" "date" NOT NULL,
    "goal_id" "text" NOT NULL,
    "goal_name" "text" NOT NULL,
    "referrer_domain" "text" DEFAULT ''::"text" NOT NULL,
    "utm_source" "text" DEFAULT ''::"text" NOT NULL,
    "utm_medium" "text" DEFAULT ''::"text" NOT NULL,
    "utm_campaign" "text" DEFAULT ''::"text" NOT NULL,
    "conversions" integer DEFAULT 0 NOT NULL,
    "value" numeric DEFAULT 0 NOT NULL
);

ALTER TABLE "public"."aggregate_conversions_daily" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."aggregate_countries_daily" (
    "site_id" "uuid" NOT NULL,
    "day" "date" NOT NULL,
    "country" "text" DEFAULT ''::"text" NOT NULL,
    "pageviews" integer DEFAULT 0 NOT NULL,
    CONSTRAINT "aggregate_countries_daily_country_check" CHECK ((("country" = ''::"text") OR ("country" ~ '^[A-Z]{2}$'::"text")))
);

ALTER TABLE "public"."aggregate_countries_daily" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."aggregate_filtered_daily" (
    "site_id" "uuid" NOT NULL,
    "day" "date" NOT NULL,
    "reason" "text" NOT NULL,
    "hits" integer DEFAULT 0 NOT NULL
);

ALTER TABLE "public"."aggregate_filtered_daily" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."aggregate_goal_countries_daily" (
    "site_id" "uuid" NOT NULL,
    "day" "date" NOT NULL,
    "country" "text" DEFAULT ''::"text" NOT NULL,
    "goal_id" "text" NOT NULL,
    "conversions" integer DEFAULT 0 NOT NULL,
    CONSTRAINT "aggregate_goal_countries_daily_conversions_check" CHECK (("conversions" >= 0)),
    CONSTRAINT "aggregate_goal_countries_daily_country_check" CHECK ((("country" = ''::"text") OR ("country" ~ '^[A-Z]{2}$'::"text"))),
    CONSTRAINT "aggregate_goal_countries_daily_goal_id_check" CHECK ((("length"("goal_id") >= 1) AND ("length"("goal_id") <= 200)))
);

ALTER TABLE "public"."aggregate_goal_countries_daily" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."aggregate_pages_daily" (
    "site_id" "uuid" NOT NULL,
    "day" "date" NOT NULL,
    "path" "text" NOT NULL,
    "pageviews" integer DEFAULT 0 NOT NULL,
    "entries" integer DEFAULT 0 NOT NULL
);

ALTER TABLE "public"."aggregate_pages_daily" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."aggregate_salts" (
    "day" "date" NOT NULL,
    "salt" "text" NOT NULL
);

ALTER TABLE "public"."aggregate_salts" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."aggregate_sources_daily" (
    "site_id" "uuid" NOT NULL,
    "day" "date" NOT NULL,
    "referrer_domain" "text" DEFAULT ''::"text" NOT NULL,
    "utm_source" "text" DEFAULT ''::"text" NOT NULL,
    "utm_medium" "text" DEFAULT ''::"text" NOT NULL,
    "utm_campaign" "text" DEFAULT ''::"text" NOT NULL,
    "device" "text" DEFAULT ''::"text" NOT NULL,
    "visits" integer DEFAULT 0 NOT NULL,
    "visitors" integer DEFAULT 0 NOT NULL,
    "engaged_visits" integer DEFAULT 0 NOT NULL,
    "engagement_ms" bigint DEFAULT 0 NOT NULL
);

ALTER TABLE "public"."aggregate_sources_daily" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."aggregate_visitors" (
    "site_id" "uuid" NOT NULL,
    "day" "date" NOT NULL,
    "visitor_hash" "text" NOT NULL,
    "visit_started_at" timestamp with time zone NOT NULL,
    "last_seen_at" timestamp with time zone NOT NULL,
    "referrer_domain" "text" DEFAULT ''::"text" NOT NULL,
    "utm_source" "text" DEFAULT ''::"text" NOT NULL,
    "utm_medium" "text" DEFAULT ''::"text" NOT NULL,
    "utm_campaign" "text" DEFAULT ''::"text" NOT NULL,
    "device" "text" DEFAULT ''::"text" NOT NULL,
    "goals_hit" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "entry_path" "text" DEFAULT ''::"text" NOT NULL,
    "visit_pageviews" integer DEFAULT 0 NOT NULL,
    "visit_engaged" boolean DEFAULT false NOT NULL,
    "visit_engagement_ms" bigint DEFAULT 0 NOT NULL
);

ALTER TABLE "public"."aggregate_visitors" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."ai_agent_journey_steps" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "session_id" "uuid" NOT NULL,
    "site_id" "uuid" NOT NULL,
    "step_number" integer NOT NULL,
    "url" "text" NOT NULL,
    "page_type" "text",
    "request_type" "text",
    "asset_type" "text",
    "time_on_page_ms" integer,
    "previous_url" "text",
    "referrer" "text",
    "status_code" integer,
    "response_time_ms" integer,
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."ai_agent_journey_steps" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."ai_agent_sessions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "session_id" "text" NOT NULL,
    "bot_type" "text" NOT NULL,
    "bot_name" "text",
    "browser_type" "text" DEFAULT 'unknown'::"text",
    "is_visual_browser" boolean DEFAULT false,
    "cookies_accepted" boolean DEFAULT false,
    "started_at" timestamp with time zone DEFAULT "now"(),
    "last_activity_at" timestamp with time zone DEFAULT "now"(),
    "total_requests" integer DEFAULT 1,
    "total_pages_viewed" integer DEFAULT 0,
    "total_assets_loaded" integer DEFAULT 0,
    "reached_conversion" boolean DEFAULT false,
    "conversion_page" "text",
    "conversion_at" timestamp with time zone,
    "exit_page" "text",
    "device_fingerprint" "text",
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."ai_agent_sessions" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."ai_bot_analysis" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "analysis_period_days" integer DEFAULT 7 NOT NULL,
    "total_visits" integer DEFAULT 0 NOT NULL,
    "unique_bots" integer DEFAULT 0 NOT NULL,
    "threat_score" numeric(5,2) DEFAULT 0 NOT NULL,
    "threat_indicators" "jsonb" DEFAULT '{}'::"jsonb",
    "bot_breakdown" "jsonb" DEFAULT '{}'::"jsonb",
    "ai_analysis" "text",
    "recommendations_generated" boolean DEFAULT false,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."ai_bot_analysis" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."ai_bot_probe_signals" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "traffic_id" "uuid",
    "probe_version" "text" DEFAULT 'v1'::"text",
    "execution_time_ms" integer,
    "webdriver_detected" boolean DEFAULT false,
    "headless_detected" boolean DEFAULT false,
    "automation_signals" "jsonb" DEFAULT '{}'::"jsonb",
    "browser_signals" "jsonb" DEFAULT '{}'::"jsonb",
    "triggered_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."ai_bot_probe_signals" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."ai_bot_probe_signals_citation_archive_20261212" (
    "id" "uuid",
    "site_id" "uuid",
    "traffic_id" "uuid",
    "probe_version" "text",
    "execution_time_ms" integer,
    "webdriver_detected" boolean,
    "headless_detected" boolean,
    "automation_signals" "jsonb",
    "browser_signals" "jsonb",
    "triggered_at" timestamp with time zone,
    "created_at" timestamp with time zone
);

ALTER TABLE "public"."ai_bot_probe_signals_citation_archive_20261212" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."ai_bot_traffic" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "bot_type" "text" NOT NULL,
    "bot_name" "text",
    "user_agent" "text",
    "url" "text" NOT NULL,
    "referrer" "text",
    "js_executed" boolean DEFAULT false,
    "probe_triggered" boolean DEFAULT false,
    "session_id" "text",
    "ip_address" "text",
    "request_type" "text",
    "device_type" "text" DEFAULT 'bot'::"text",
    "detected_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "requests_markdown_format" boolean DEFAULT false,
    "bot_category" "text" DEFAULT 'other'::"text",
    "source" "text" DEFAULT 'js_tag'::"text" NOT NULL,
    "server_signal" "text",
    "country_code" "text",
    "region_code" "text",
    CONSTRAINT "ai_bot_traffic_country_code_check" CHECK ((("country_code" IS NULL) OR ("country_code" ~ '^[A-Z]{2}$'::"text"))),
    CONSTRAINT "ai_bot_traffic_region_code_check" CHECK ((("region_code" IS NULL) OR ("region_code" ~ '^[A-Z0-9]{1,3}$'::"text"))),
    CONSTRAINT "ai_bot_traffic_server_signal_check" CHECK ((("server_signal" IS NULL) OR ("server_signal" = ANY (ARRAY['request'::"text", 'robots_txt'::"text", 'llms_txt'::"text", 'honeypot'::"text"])))),
    CONSTRAINT "ai_bot_traffic_source_check" CHECK (("source" = ANY (ARRAY['js_tag'::"text", 'server_log'::"text"])))
);

ALTER TABLE "public"."ai_bot_traffic" OWNER TO "postgres";

COMMENT ON COLUMN "public"."ai_bot_traffic"."bot_category" IS 'training | agentic | citation (from the AI bot registry) | other (not in the registry)';

COMMENT ON COLUMN "public"."ai_bot_traffic"."server_signal" IS 'Server-side rows only: request = ordinary bot fetch, robots_txt / llms_txt = fetch of that file, honeypot = followed the hidden trap link (ignores robots.txt Disallow).';

CREATE TABLE IF NOT EXISTS "public"."ai_bot_traffic_citation_archive_20261212" (
    "id" "uuid",
    "site_id" "uuid",
    "bot_type" "text",
    "bot_name" "text",
    "user_agent" "text",
    "url" "text",
    "referrer" "text",
    "js_executed" boolean,
    "probe_triggered" boolean,
    "session_id" "text",
    "ip_address" "text",
    "request_type" "text",
    "device_type" "text",
    "detected_at" timestamp with time zone,
    "created_at" timestamp with time zone,
    "requests_markdown_format" boolean,
    "bot_category" "text",
    "source" "text",
    "server_signal" "text",
    "country_code" "text",
    "region_code" "text"
);

ALTER TABLE "public"."ai_bot_traffic_citation_archive_20261212" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."ai_citations_archive_20261212" (
    "id" "uuid",
    "site_id" "uuid",
    "traffic_id" "uuid",
    "cited_url" "text",
    "citation_context" "text",
    "utm_source" "text",
    "utm_medium" "text",
    "utm_campaign" "text",
    "clicked" boolean,
    "clicked_at" timestamp with time zone,
    "created_at" timestamp with time zone
);

ALTER TABLE "public"."ai_citations_archive_20261212" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."ai_conversion_goals" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "goal_name" "text" NOT NULL,
    "goal_type" "text" NOT NULL,
    "url_pattern" "text" NOT NULL,
    "is_regex" boolean DEFAULT false,
    "value" numeric(10,2),
    "is_active" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."ai_conversion_goals" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."ai_search_traffic" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "session_id" "text" NOT NULL,
    "user_hash" "text",
    "ai_platform" "text" NOT NULL,
    "referrer" "text",
    "user_agent" "text",
    "url" "text" NOT NULL,
    "page_title" "text",
    "session_duration" integer,
    "pages_viewed" integer DEFAULT 1,
    "conversions" integer DEFAULT 0,
    "revenue" numeric DEFAULT 0,
    "device_type" "text",
    "browser" "text",
    "operating_system" "text",
    "country" "text",
    "city" "text",
    "landed_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "bounce" boolean DEFAULT false,
    "engaged" boolean DEFAULT false
);

ALTER TABLE "public"."ai_search_traffic" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."ai_usage" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "company_id" "uuid" NOT NULL,
    "site_id" "uuid",
    "function_name" "text" NOT NULL,
    "model" "text",
    "input_tokens" integer DEFAULT 0 NOT NULL,
    "output_tokens" integer DEFAULT 0 NOT NULL,
    "est_cost_usd" numeric DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."ai_usage" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."alert_email_status" (
    "id" integer DEFAULT 1 NOT NULL,
    "configured" boolean NOT NULL,
    "checked_at" timestamp with time zone NOT NULL,
    CONSTRAINT "alert_email_status_id_check" CHECK (("id" = 1))
);

ALTER TABLE "public"."alert_email_status" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."analytics_summary" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "company_id" "uuid" NOT NULL,
    "content_id" "uuid" NOT NULL,
    "content_type" "text" NOT NULL,
    "platform" "text",
    "date" "date" NOT NULL,
    "views" integer DEFAULT 0,
    "clicks" integer DEFAULT 0,
    "conversions" integer DEFAULT 0,
    "submissions" integer DEFAULT 0,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."analytics_summary" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."api_key_usage" (
    "id" bigint NOT NULL,
    "api_key_id" "uuid",
    "endpoint" "text" NOT NULL,
    "method" "text" NOT NULL,
    "status_code" integer,
    "response_time_ms" integer,
    "request_ip" "text",
    "user_agent" "text",
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."api_key_usage" OWNER TO "postgres";

COMMENT ON TABLE "public"."api_key_usage" IS 'API key usage tracking and rate limiting';

CREATE SEQUENCE IF NOT EXISTS "public"."api_key_usage_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER TABLE "public"."api_key_usage_id_seq" OWNER TO "postgres";

ALTER SEQUENCE "public"."api_key_usage_id_seq" OWNED BY "public"."api_key_usage"."id";

CREATE TABLE IF NOT EXISTS "public"."api_keys" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "company_id" "uuid",
    "site_id" "uuid" NOT NULL,
    "key_hash" "text" NOT NULL,
    "key_prefix" "text" NOT NULL,
    "name" "text" NOT NULL,
    "permissions" "text"[] DEFAULT '{read}'::"text"[],
    "rate_limit" integer DEFAULT 1000,
    "last_used_at" timestamp with time zone,
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "expires_at" timestamp with time zone,
    "is_active" boolean DEFAULT true,
    CONSTRAINT "api_keys_name_length" CHECK ((("char_length"("name") >= 3) AND ("char_length"("name") <= 100))),
    CONSTRAINT "api_keys_rate_limit_positive" CHECK (("rate_limit" > 0)),
    CONSTRAINT "api_keys_rate_limit_range" CHECK ((("rate_limit" >= 1) AND ("rate_limit" <= 100000)))
);

ALTER TABLE "public"."api_keys" OWNER TO "postgres";

COMMENT ON TABLE "public"."api_keys" IS 'API keys for Public REST API access';

CREATE TABLE IF NOT EXISTS "public"."behavioral_alerts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "alert_type" "text" NOT NULL,
    "alert_name" "text" NOT NULL,
    "alert_description" "text",
    "severity" "text" DEFAULT 'medium'::"text" NOT NULL,
    "threshold_config" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "notification_settings" "jsonb" DEFAULT '{"email": true, "webhook": false, "dashboard": true}'::"jsonb",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "behavioral_alerts_severity_check" CHECK (("severity" = ANY (ARRAY['low'::"text", 'medium'::"text", 'high'::"text", 'critical'::"text"])))
);

ALTER TABLE "public"."behavioral_alerts" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."behavioral_incidents" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "alert_id" "uuid" NOT NULL,
    "incident_type" "text" NOT NULL,
    "incident_data" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "severity" "text" NOT NULL,
    "status" "text" DEFAULT 'open'::"text" NOT NULL,
    "detected_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "resolved_at" timestamp with time zone,
    "notes" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "behavioral_incidents_status_check" CHECK (("status" = ANY (ARRAY['open'::"text", 'investigating'::"text", 'resolved'::"text", 'dismissed'::"text"])))
);

ALTER TABLE "public"."behavioral_incidents" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."bot_catalog" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    "display_name" "text" NOT NULL,
    "category" "text" NOT NULL,
    "ua_patterns" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "ip_ranges" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "description" "text",
    "vendor" "text",
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "match_order" integer DEFAULT 0 NOT NULL,
    CONSTRAINT "bot_catalog_category_check" CHECK (("category" = ANY (ARRAY['training_crawler'::"text", 'agentic_agent'::"text", 'citation_crawler'::"text", 'search_crawler'::"text", 'seo_tool'::"text", 'archive_crawler'::"text", 'monitoring'::"text", 'generic_bot'::"text"])))
);

ALTER TABLE "public"."bot_catalog" OWNER TO "postgres";

COMMENT ON TABLE "public"."bot_catalog" IS 'Global catalog of known bots and AI agents. Shared across all companies. ua_patterns: case-insensitive substrings matched against User-Agent. ip_ranges: CIDR ranges known to be operated by this bot.';

COMMENT ON COLUMN "public"."bot_catalog"."category" IS 'Agent ontology leaf class under automated_agent. Generated from _shared/agent-ontology.ts.';

COMMENT ON COLUMN "public"."bot_catalog"."match_order" IS 'UA match order from the agent ontology: lowest first. Generated — do not edit by hand.';

CREATE TABLE IF NOT EXISTS "public"."bot_detections" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "company_id" "uuid" NOT NULL,
    "detected_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "bot_catalog_id" "uuid",
    "bot_name" "text" NOT NULL,
    "bot_category" "text" NOT NULL,
    "detection_method" "text" NOT NULL,
    "confidence" numeric(3,2) DEFAULT 1.0 NOT NULL,
    "page_url" "text",
    "referrer" "text",
    "country" "text",
    "ip_anon" "text",
    "ua_category" "text",
    "raw_user_agent" "text",
    "pipeline_mode" "text" DEFAULT 'eu_strict'::"text" NOT NULL,
    CONSTRAINT "bot_detections_confidence_check" CHECK ((("confidence" >= (0)::numeric) AND ("confidence" <= (1)::numeric))),
    CONSTRAINT "bot_detections_method_check" CHECK (("detection_method" = ANY (ARRAY['ua_match'::"text", 'ip_match'::"text", 'behavioral'::"text", 'combined'::"text"])))
);

ALTER TABLE "public"."bot_detections" OWNER TO "postgres";

COMMENT ON TABLE "public"."bot_detections" IS 'Per-company bot detection log. Raw IP/UA suppressed in eu_strict mode. For aggregate dashboards use bot_hourly_stats (no PII).';

COMMENT ON COLUMN "public"."bot_detections"."ip_anon" IS 'Anonymized IP: IPv4 last-octet zeroed (1.2.3.0), IPv6 first /48 kept. Never the raw IP in eu_strict pipeline mode.';

COMMENT ON COLUMN "public"."bot_detections"."raw_user_agent" IS 'Full User-Agent string. NULL when pipeline_mode = eu_strict (GDPR). Stored in global_standard / permissive modes only.';

CREATE TABLE IF NOT EXISTS "public"."bot_hourly_stats" (
    "company_id" "uuid" NOT NULL,
    "hour" timestamp with time zone NOT NULL,
    "bot_name" "text" NOT NULL,
    "bot_category" "text" NOT NULL,
    "request_count" integer DEFAULT 0 NOT NULL
);

ALTER TABLE "public"."bot_hourly_stats" OWNER TO "postgres";

COMMENT ON TABLE "public"."bot_hourly_stats" IS 'Pre-aggregated bot request counts by hour. No PII — safe for dashboard queries.';

CREATE TABLE IF NOT EXISTS "public"."campaign_performance" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid",
    "utm_source" "text",
    "utm_medium" "text",
    "utm_campaign" "text",
    "utm_content" "text",
    "utm_term" "text",
    "date" "date" NOT NULL,
    "sessions" integer DEFAULT 0,
    "pageviews" integer DEFAULT 0,
    "unique_visitors" integer DEFAULT 0,
    "conversions" integer DEFAULT 0,
    "conversion_rate" numeric(5,2) DEFAULT 0,
    "revenue" numeric(12,2) DEFAULT 0,
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."campaign_performance" OWNER TO "postgres";

COMMENT ON TABLE "public"."campaign_performance" IS 'Aggregated UTM campaign performance metrics';

CREATE TABLE IF NOT EXISTS "public"."canary_hits" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "token" "text" NOT NULL,
    "canary_type" "text" DEFAULT 'pixel'::"text" NOT NULL,
    "ip_anon" "text",
    "ua_category" "text",
    "country" "text",
    "referrer" "text",
    "detected_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "canary_hits_type_check" CHECK (("canary_type" = ANY (ARRAY['pixel'::"text", 'link'::"text"])))
);

ALTER TABLE "public"."canary_hits" OWNER TO "postgres";

COMMENT ON TABLE "public"."canary_hits" IS 'Canary pixel/link requests, written by the canary-tracker Edge Function. Raw IP and UA are never stored.';

CREATE TABLE IF NOT EXISTS "public"."cloudflare_analytics" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "day" "date" NOT NULL,
    "requests" bigint DEFAULT 0 NOT NULL,
    "page_views" bigint DEFAULT 0 NOT NULL,
    "unique_visitors" bigint DEFAULT 0 NOT NULL,
    "cached_requests" bigint DEFAULT 0 NOT NULL,
    "bytes" bigint DEFAULT 0 NOT NULL,
    "top_countries" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."cloudflare_analytics" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."cloudflare_traffic" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "url_path" "text" DEFAULT '/'::"text" NOT NULL,
    "method" "text" DEFAULT 'GET'::"text" NOT NULL,
    "status_code" integer,
    "country" "text",
    "referrer" "text",
    "user_agent" "text",
    "visitor_type" "text" DEFAULT 'unknown'::"text" NOT NULL,
    "bot_name" "text",
    "is_asset" boolean DEFAULT false NOT NULL,
    "asset_type" "text",
    "ip_subnet" "text",
    "ray_id" "text",
    CONSTRAINT "cloudflare_traffic_visitor_type_check" CHECK (("visitor_type" = ANY (ARRAY['human'::"text", 'ai_bot'::"text", 'search_crawler'::"text", 'monitoring'::"text", 'scraper'::"text", 'unknown'::"text"])))
);

ALTER TABLE "public"."cloudflare_traffic" OWNER TO "postgres";

COMMENT ON COLUMN "public"."cloudflare_traffic"."visitor_type" IS 'Maps to agent ontology classes: human = human_visitor; ai_bot = ai_agent; search_crawler = search_crawler | seo_tool | archive_crawler; monitoring = monitoring; scraper = generic_bot; unknown = web_agent. Generated from _shared/agent-ontology.ts.';

CREATE TABLE IF NOT EXISTS "public"."cohort_members" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "cohort_id" "uuid",
    "visitor_hash" "text",
    "session_count" integer DEFAULT 0,
    "first_seen" "date",
    "last_seen" "date",
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."cohort_members" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."cohort_retention" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "cohort_id" "uuid",
    "week" integer,
    "retention_rate" numeric(5,2),
    "returning_users" integer,
    "total_users" integer,
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."cohort_retention" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."cohorts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid",
    "name" "text" NOT NULL,
    "description" "text",
    "start_date" "date",
    "end_date" "date",
    "definition" "jsonb",
    "user_count" integer DEFAULT 0,
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."cohorts" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."companies" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    "api_key" "text" DEFAULT "encode"("extensions"."gen_random_bytes"(32), 'base64'::"text") NOT NULL,
    "consent_settings" "jsonb" DEFAULT '{"anonymize_ip": true, "consent_mode": "opt-out", "gdpr_settings": {"store_referrer": true, "store_user_agent": false, "geographic_restrictions": ["EU"]}, "allowed_event_types": ["view", "click", "conversion"], "data_retention_days": 365}'::"jsonb",
    "is_active" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "ai_monthly_cost_cap" numeric
);

ALTER TABLE "public"."companies" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."company_integrations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "company_id" "uuid" NOT NULL,
    "integration_type" "text" NOT NULL,
    "credentials" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "oauth_access_token" "text",
    "oauth_refresh_token" "text",
    "token_expires_at" timestamp with time zone,
    "oauth_scopes" "text"[],
    "account_metadata" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "status" "text" DEFAULT 'disconnected'::"text" NOT NULL,
    "error_message" "text",
    "last_synced_at" timestamp with time zone,
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "company_integrations_integration_type_check" CHECK (("integration_type" = ANY (ARRAY['anthropic'::"text", 'openai'::"text", 'google_ads_api'::"text", 'meta_ads_api'::"text", 'linkedin_ads_api'::"text", 'google_search_console'::"text", 'dataforseo'::"text", 'google_analytics_4'::"text"]))),
    CONSTRAINT "company_integrations_status_check" CHECK (("status" = ANY (ARRAY['connected'::"text", 'disconnected'::"text", 'error'::"text", 'expired'::"text"])))
);

ALTER TABLE "public"."company_integrations" OWNER TO "postgres";

COMMENT ON TABLE "public"."company_integrations" IS 'BYOK credential vault — one row per external integration per company. Drives the Integrations Hub UI and is read by Edge Functions to import data.';

COMMENT ON COLUMN "public"."company_integrations"."integration_type" IS 'Integration ontology instance ID. Generated from src/ontology/integrations.ts.';

CREATE TABLE IF NOT EXISTS "public"."company_secrets" (
    "company_id" "uuid" NOT NULL,
    "anthropic_api_key" "text",
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "ai_provider" "text" DEFAULT 'anthropic'::"text" NOT NULL,
    "ai_model" "text"
);

ALTER TABLE "public"."company_secrets" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."consent_validations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "session_id" "text" NOT NULL,
    "validation_timestamp" timestamp with time zone DEFAULT "now"(),
    "consent_status" "jsonb" NOT NULL,
    "blocked_calls" "jsonb" DEFAULT '[]'::"jsonb",
    "allowed_calls" "jsonb" DEFAULT '[]'::"jsonb",
    "ip_address" "text",
    "user_agent" "text",
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."consent_validations" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."content_elements" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid",
    "element_id" "text" NOT NULL,
    "element_type" character varying(50) NOT NULL,
    "element_selector" "text",
    "element_text" "text",
    "page_url" "text" NOT NULL,
    "page_title" "text",
    "section_name" "text",
    "content_type" character varying(50),
    "priority" integer DEFAULT 0,
    "is_tracked" boolean DEFAULT true,
    "tracking_started_at" timestamp with time zone DEFAULT "now"(),
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."content_elements" OWNER TO "postgres";

COMMENT ON TABLE "public"."content_elements" IS 'Tracked content elements on pages';

CREATE TABLE IF NOT EXISTS "public"."content_heatmap_points" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid",
    "page_url" "text" NOT NULL,
    "interaction_type" character varying(50) NOT NULL,
    "date" "date" NOT NULL,
    "x_coordinate" integer,
    "y_coordinate" integer,
    "intensity" integer DEFAULT 1,
    "count" integer DEFAULT 1,
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."content_heatmap_points" OWNER TO "postgres";

COMMENT ON TABLE "public"."content_heatmap_points" IS 'Heatmap data for click/hover/scroll visualization';

CREATE TABLE IF NOT EXISTS "public"."content_interactions" (
    "id" bigint NOT NULL,
    "site_id" "uuid",
    "session_id" "uuid",
    "visitor_hash" "text" NOT NULL,
    "content_id" "text" NOT NULL,
    "content_name" "text",
    "content_type" "text",
    "content_url" "text",
    "interaction_type" "text" NOT NULL,
    "page_url" "text" NOT NULL,
    "position_x" integer,
    "position_y" integer,
    "viewport_width" integer,
    "viewport_height" integer,
    "device_type" "text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    CONSTRAINT "content_interactions_interaction_type_check" CHECK (("interaction_type" = ANY (ARRAY['impression'::"text", 'click'::"text", 'hover'::"text"])))
);

ALTER TABLE "public"."content_interactions" OWNER TO "postgres";

COMMENT ON TABLE "public"."content_interactions" IS 'User interactions with content elements';

CREATE SEQUENCE IF NOT EXISTS "public"."content_interactions_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER TABLE "public"."content_interactions_id_seq" OWNER TO "postgres";

ALTER SEQUENCE "public"."content_interactions_id_seq" OWNED BY "public"."content_interactions"."id";

CREATE TABLE IF NOT EXISTS "public"."content_performance" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid",
    "content_id" "text" NOT NULL,
    "content_name" "text",
    "content_type" "text",
    "date" "date" NOT NULL,
    "impressions" integer DEFAULT 0,
    "clicks" integer DEFAULT 0,
    "hovers" integer DEFAULT 0,
    "ctr" numeric(5,2),
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."content_performance" OWNER TO "postgres";

COMMENT ON TABLE "public"."content_performance" IS 'Aggregated content performance metrics';

CREATE TABLE IF NOT EXISTS "public"."content_recommendations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid",
    "recommendation_id" "text",
    "recommendation_type" character varying(50),
    "source_page" "text",
    "target_page" "text",
    "date" "date" NOT NULL,
    "impressions" integer DEFAULT 0,
    "clicks" integer DEFAULT 0,
    "ctr" numeric(5,2) DEFAULT 0,
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."content_recommendations" OWNER TO "postgres";

COMMENT ON TABLE "public"."content_recommendations" IS 'Content recommendation performance tracking';

CREATE TABLE IF NOT EXISTS "public"."conversion_events" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "session_id" "uuid",
    "page_view_id" "uuid",
    "event_type" "text" NOT NULL,
    "event_name" "text" NOT NULL,
    "event_value" numeric(10,2),
    "element_selector" "text",
    "form_data" "jsonb",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "gclid" "text",
    "hashed_email" "text",
    "lead_quality" "text",
    "quality_value" numeric,
    "quality_classified_at" timestamp with time zone,
    "uploaded_to_ads_at" timestamp with time zone,
    "upload_status" "text" DEFAULT 'not_applicable'::"text",
    "click_id_consent_given" boolean DEFAULT false NOT NULL,
    "upload_claimed_at" timestamp with time zone,
    CONSTRAINT "conversion_events_upload_status_check" CHECK (("upload_status" = ANY (ARRAY['not_applicable'::"text", 'pending'::"text", 'uploading'::"text", 'uploaded'::"text", 'skipped_no_consent'::"text", 'skipped_no_gclid'::"text", 'skipped_jurisdiction'::"text", 'skipped_gpc'::"text", 'failed'::"text"])))
);

ALTER TABLE "public"."conversion_events" OWNER TO "postgres";

COMMENT ON COLUMN "public"."conversion_events"."hashed_email" IS 'SHA-256 hash of visitor email — used for Google Ads Enhanced Conversions matching. Raw email never stored.';

COMMENT ON COLUMN "public"."conversion_events"."lead_quality" IS 'CRM-assigned quality: Priority (300 pts), Qualified (100 pts), Challenge (0 pts)';

COMMENT ON COLUMN "public"."conversion_events"."upload_status" IS 'pending = ready to upload to Google Ads; skipped_no_consent = blocked by GDPR; skipped_no_gclid = no paid session found';

COMMENT ON COLUMN "public"."conversion_events"."click_id_consent_given" IS 'Copied from unified_visitors at conversion ingest. Google Ads upload only proceeds when true.';

CREATE TABLE IF NOT EXISTS "public"."conversion_reported_channel" (
    "conversion_id" "uuid" NOT NULL,
    "site_id" "uuid" NOT NULL,
    "channel" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "conversion_reported_channel_channel_check" CHECK ("public"."is_reported_channel"("channel"))
);

ALTER TABLE "public"."conversion_reported_channel" OWNER TO "postgres";

COMMENT ON TABLE "public"."conversion_reported_channel" IS 'Self-reported source category (fixed list) per conversion. No read policy: aggregate display through get_reported_channel only; never exported to Google Ads, GA4 or an LLM.';

CREATE TABLE IF NOT EXISTS "public"."cookie_consents" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "session_id" "text" NOT NULL,
    "site_id" "uuid" NOT NULL,
    "consent_given" boolean DEFAULT false NOT NULL,
    "consent_types" "jsonb" DEFAULT '{"analytics": false, "marketing": false, "necessary": true}'::"jsonb" NOT NULL,
    "ip_address" "text",
    "user_agent" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "expires_at" timestamp with time zone DEFAULT ("now"() + '1 year'::interval) NOT NULL,
    "geo_country" "text",
    "source" "text" DEFAULT 'banner'::"text",
    "updated_at" timestamp with time zone DEFAULT "now"(),
    "policy_version" "text" DEFAULT '2025-08-01'::"text",
    "locale" "text" DEFAULT 'sv-SE'::"text",
    "gpc_signal" boolean DEFAULT false,
    "geo_source" "text",
    "geo_region" "text",
    "banner_lang" "text",
    CONSTRAINT "cookie_consents_banner_lang_check" CHECK ((("banner_lang" IS NULL) OR ("banner_lang" = ANY (ARRAY['sv'::"text", 'en'::"text", 'de'::"text", 'fr'::"text", 'pt'::"text", 'nl'::"text", 'nb'::"text", 'da'::"text", 'fi'::"text", 'pl'::"text", 'it'::"text", 'es'::"text", 'is'::"text"])))),
    CONSTRAINT "cookie_consents_geo_region_check" CHECK ((("geo_region" IS NULL) OR ("geo_region" ~ '^[A-Z0-9]{1,3}$'::"text"))),
    CONSTRAINT "cookie_consents_geo_source_check" CHECK ((("geo_source" IS NULL) OR ("geo_source" = ANY (ARRAY['ip'::"text", 'timezone'::"text", 'unknown'::"text"]))))
);

ALTER TABLE "public"."cookie_consents" OWNER TO "postgres";

COMMENT ON COLUMN "public"."cookie_consents"."geo_source" IS 'ip | timezone | unknown — how geo_country was derived.';

COMMENT ON COLUMN "public"."cookie_consents"."banner_lang" IS 'Language the banner was shown in (5.5.19+). NULL for older banners.';

CREATE TABLE IF NOT EXISTS "public"."cookie_definitions" (
    "id" integer NOT NULL,
    "cookie_name" "text" NOT NULL,
    "provider_name" "text",
    "category_key" "text" NOT NULL,
    "detection_method" "text" DEFAULT 'exact'::"text" NOT NULL,
    "detection_confidence" "text" DEFAULT 'high'::"text" NOT NULL,
    "purpose" "text",
    "description" "text",
    "expiry" "text",
    "data_stored" "text",
    "security_level" "text",
    "size_bytes" integer,
    "path" "text" DEFAULT '/'::"text",
    "is_active" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."cookie_definitions" OWNER TO "postgres";

CREATE SEQUENCE IF NOT EXISTS "public"."cookie_definitions_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER TABLE "public"."cookie_definitions_id_seq" OWNER TO "postgres";

ALTER SEQUENCE "public"."cookie_definitions_id_seq" OWNED BY "public"."cookie_definitions"."id";

CREATE TABLE IF NOT EXISTS "public"."credential_audit" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "key_name" "text" NOT NULL,
    "rotated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "max_age_days" integer DEFAULT 90 NOT NULL,
    "notes" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."credential_audit" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."csp_reports" (
    "day" "date" DEFAULT (("now"() AT TIME ZONE 'utc'::"text"))::"date" NOT NULL,
    "document_path" "text" NOT NULL,
    "directive" "text" NOT NULL,
    "blocked" "text" DEFAULT ''::"text" NOT NULL,
    "source" "text" DEFAULT ''::"text" NOT NULL,
    "disposition" "text" NOT NULL,
    "count" integer DEFAULT 1 NOT NULL,
    "first_seen" timestamp with time zone DEFAULT "now"() NOT NULL,
    "last_seen" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "csp_reports_disposition_check" CHECK (("disposition" = ANY (ARRAY['enforce'::"text", 'report'::"text"])))
);

ALTER TABLE "public"."csp_reports" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."custom_dimensions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "key" "text" NOT NULL,
    "label" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "custom_dimensions_key_check" CHECK ((("key" ~ '^[A-Za-z_][A-Za-z0-9_]{0,39}$'::"text") AND (NOT "public"."_is_reserved_event_key"("key")))),
    CONSTRAINT "custom_dimensions_label_check" CHECK ((("char_length"("btrim"("label")) >= 1) AND ("char_length"("btrim"("label")) <= 60)))
);

ALTER TABLE "public"."custom_dimensions" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."custom_reports" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid",
    "company_id" "uuid",
    "name" "text" NOT NULL,
    "description" "text",
    "config" "jsonb" NOT NULL,
    "schedule" "text",
    "recipients" "text"[],
    "last_sent_at" timestamp with time zone,
    "next_send_at" timestamp with time zone,
    "created_by" "uuid",
    "shared_with" "uuid"[],
    "is_public" boolean DEFAULT false,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    CONSTRAINT "custom_reports_name_length" CHECK ((("char_length"("name") >= 3) AND ("char_length"("name") <= 100)))
);

ALTER TABLE "public"."custom_reports" OWNER TO "postgres";

COMMENT ON TABLE "public"."custom_reports" IS 'Custom report configurations created by users';

CREATE TABLE IF NOT EXISTS "public"."daily_site_stats" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid",
    "date" "date" NOT NULL,
    "total_sessions" integer DEFAULT 0,
    "total_pageviews" integer DEFAULT 0,
    "total_events" integer DEFAULT 0,
    "unique_visitors" integer DEFAULT 0,
    "avg_session_duration" numeric(10,2) DEFAULT 0,
    "bounce_rate" numeric(5,2) DEFAULT 0,
    "ai_agent_sessions" integer DEFAULT 0,
    "ai_agent_pageviews" integer DEFAULT 0,
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."daily_site_stats" OWNER TO "postgres";

COMMENT ON TABLE "public"."daily_site_stats" IS 'Pre-aggregated daily statistics for faster dashboard queries';

CREATE TABLE IF NOT EXISTS "public"."dashboard_insights" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "insight_type" "text" NOT NULL,
    "title" "text" NOT NULL,
    "description" "text" NOT NULL,
    "priority" "text" DEFAULT 'medium'::"text" NOT NULL,
    "action_items" "jsonb" DEFAULT '[]'::"jsonb",
    "confidence_score" numeric(3,2) DEFAULT 0.75,
    "data_points" "jsonb" DEFAULT '{}'::"jsonb",
    "is_dismissed" boolean DEFAULT false,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "expires_at" timestamp with time zone DEFAULT ("now"() + '7 days'::interval),
    "run_id" "uuid",
    CONSTRAINT "dashboard_insights_confidence_score_check" CHECK ((("confidence_score" >= (0)::numeric) AND ("confidence_score" <= (1)::numeric))),
    CONSTRAINT "dashboard_insights_insight_type_check" CHECK (("insight_type" = ANY (ARRAY['opportunity'::"text", 'warning'::"text", 'trend'::"text", 'optimization'::"text"]))),
    CONSTRAINT "dashboard_insights_priority_check" CHECK (("priority" = ANY (ARRAY['low'::"text", 'medium'::"text", 'high'::"text", 'critical'::"text"])))
);

ALTER TABLE "public"."dashboard_insights" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."dashboard_saved_filters" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "filters" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "dashboard_saved_filters_name_check" CHECK ((("char_length"("btrim"("name")) >= 1) AND ("char_length"("btrim"("name")) <= 80)))
);

ALTER TABLE "public"."dashboard_saved_filters" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."data_requests" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "email" "text" NOT NULL,
    "request_type" "text" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "request_data" "jsonb",
    "processed_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "expires_at" timestamp with time zone DEFAULT ("now"() + '30 days'::interval) NOT NULL,
    CONSTRAINT "data_requests_request_type_check" CHECK (("request_type" = ANY (ARRAY['export'::"text", 'deletion'::"text", 'portability'::"text"]))),
    CONSTRAINT "data_requests_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'processing'::"text", 'completed'::"text", 'failed'::"text"])))
);

ALTER TABLE "public"."data_requests" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."detected_cookies" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "cookie_name" "text" NOT NULL,
    "cookie_domain" "text",
    "cookie_category" "text" NOT NULL,
    "cookie_purpose" "text",
    "cookie_provider" "text",
    "cookie_expiry" "text",
    "is_third_party" boolean DEFAULT false,
    "detection_method" "text" DEFAULT 'automatic'::"text",
    "plugin_name" "text",
    "script_source" "text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    CONSTRAINT "detected_cookies_cookie_category_check" CHECK (("cookie_category" = ANY (ARRAY['necessary'::"text", 'analytics'::"text", 'marketing'::"text", 'preferences'::"text"])))
);

ALTER TABLE "public"."detected_cookies" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."detected_scripts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "script_name" "text" NOT NULL,
    "script_type" "text" NOT NULL,
    "script_url" "text",
    "detected_cookies" "text"[],
    "category" "text" NOT NULL,
    "provider" "text",
    "purpose" "text",
    "is_active" boolean DEFAULT true,
    "detection_date" timestamp with time zone DEFAULT "now"(),
    "last_seen" timestamp with time zone DEFAULT "now"(),
    "created_at" timestamp with time zone DEFAULT "now"(),
    CONSTRAINT "detected_scripts_category_check" CHECK (("category" = ANY (ARRAY['necessary'::"text", 'analytics'::"text", 'marketing'::"text", 'preferences'::"text"])))
);

ALTER TABLE "public"."detected_scripts" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."ecommerce_events" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "session_id" "text" NOT NULL,
    "user_id" "uuid",
    "event_type" "text" NOT NULL,
    "product_id" "text",
    "product_name" "text",
    "product_category" "text",
    "product_brand" "text",
    "product_variant" "text",
    "quantity" integer DEFAULT 1,
    "price" numeric(10,2),
    "currency" "text" DEFAULT 'SEK'::"text",
    "transaction_id" "text",
    "revenue" numeric(10,2),
    "tax" numeric(10,2),
    "shipping" numeric(10,2),
    "consent_granted" boolean DEFAULT false,
    "created_at" timestamp with time zone DEFAULT "now"(),
    CONSTRAINT "check_price_range" CHECK ((("price" IS NULL) OR (("price" >= (0)::numeric) AND ("price" <= (1000000)::numeric)))),
    CONSTRAINT "check_product_name_length" CHECK (("length"("product_name") <= 500)),
    CONSTRAINT "check_revenue_range" CHECK ((("revenue" IS NULL) OR (("revenue" >= (0)::numeric) AND ("revenue" <= (10000000)::numeric))))
);

ALTER TABLE "public"."ecommerce_events" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."event_debug_log" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "event_name" "text" NOT NULL,
    "event_params" "jsonb",
    "session_id" "text",
    "device_type" "text",
    "ip_address" "text",
    "user_agent" "text",
    "consent_status" "jsonb",
    "created_at" timestamp with time zone DEFAULT "now"(),
    CONSTRAINT "check_event_params_size" CHECK (("pg_column_size"("event_params") <= 102400))
);

ALTER TABLE "public"."event_debug_log" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."event_queue" (
    "id" bigint NOT NULL,
    "site_id" "uuid",
    "event_data" "jsonb" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text",
    "retry_count" integer DEFAULT 0,
    "error_message" "text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "processed_at" timestamp with time zone,
    CONSTRAINT "event_queue_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'processing'::"text", 'completed'::"text", 'failed'::"text"])))
);

ALTER TABLE "public"."event_queue" OWNER TO "postgres";

COMMENT ON TABLE "public"."event_queue" IS 'Queue for async event processing to handle high traffic';

CREATE SEQUENCE IF NOT EXISTS "public"."event_queue_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER TABLE "public"."event_queue_id_seq" OWNER TO "postgres";

ALTER SEQUENCE "public"."event_queue_id_seq" OWNED BY "public"."event_queue"."id";

CREATE TABLE IF NOT EXISTS "public"."export_jobs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid",
    "company_id" "uuid",
    "report_type" "text" NOT NULL,
    "format" "text" NOT NULL,
    "row_count" integer NOT NULL,
    "file_path" "text",
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "error_message" "text",
    "download_url" "text",
    "expires_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "completed_at" timestamp with time zone,
    CONSTRAINT "export_jobs_format_check" CHECK (("format" = ANY (ARRAY['csv'::"text", 'json'::"text", 'xlsx'::"text"]))),
    CONSTRAINT "export_jobs_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'processing'::"text", 'completed'::"text", 'failed'::"text"])))
);

ALTER TABLE "public"."export_jobs" OWNER TO "postgres";

COMMENT ON TABLE "public"."export_jobs" IS 'Tracks export jobs for large datasets';

CREATE TABLE IF NOT EXISTS "public"."form_analytics" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "form_id" "text" NOT NULL,
    "form_name" "text",
    "form_type" "text" NOT NULL,
    "total_starts" integer DEFAULT 0,
    "total_completions" integer DEFAULT 0,
    "total_abandons" integer DEFAULT 0,
    "avg_completion_time" integer DEFAULT 0,
    "conversion_rate" numeric(5,2) DEFAULT 0.00,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."form_analytics" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."form_field_analytics" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "form_id" "text" NOT NULL,
    "field_name" "text" NOT NULL,
    "field_type" "text",
    "field_label" "text",
    "field_position" integer,
    "total_interactions" integer DEFAULT 0,
    "total_errors" integer DEFAULT 0,
    "total_skips" integer DEFAULT 0,
    "avg_focus_time" integer DEFAULT 0,
    "error_rate" numeric(5,2) DEFAULT 0.00,
    "skip_rate" numeric(5,2) DEFAULT 0.00,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."form_field_analytics" OWNER TO "postgres";

COMMENT ON TABLE "public"."form_field_analytics" IS 'Form field interaction and completion analytics';

CREATE TABLE IF NOT EXISTS "public"."form_field_interactions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "session_id" "text" NOT NULL,
    "form_session_id" "uuid",
    "form_id" "text" NOT NULL,
    "field_name" "text" NOT NULL,
    "interaction_type" "text" NOT NULL,
    "interaction_value" "text",
    "focus_time" integer,
    "field_position" integer,
    "timestamp_ms" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."form_field_interactions" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."form_registry" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "form_guid" "text" NOT NULL,
    "form_type" "text" DEFAULT 'custom'::"text" NOT NULL,
    "form_label" "text",
    "detected_url" "text",
    "conversion_goal_id" "text",
    "is_primary_conversion" boolean DEFAULT false,
    "detected_at" timestamp with time zone DEFAULT "now"(),
    "last_seen_at" timestamp with time zone DEFAULT "now"(),
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."form_registry" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."form_sessions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "session_id" "text" NOT NULL,
    "form_id" "text" NOT NULL,
    "form_type" "text" NOT NULL,
    "started_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "completed_at" timestamp with time zone,
    "abandoned_at" timestamp with time zone,
    "completion_time" integer,
    "fields_completed" integer DEFAULT 0,
    "total_fields" integer DEFAULT 0,
    "error_count" integer DEFAULT 0,
    "device_type" "text",
    "user_agent" "text",
    "ip_address" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."form_sessions" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."funnel_analytics" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "funnel_id" "uuid" NOT NULL,
    "site_id" "uuid" NOT NULL,
    "step_index" integer NOT NULL,
    "step_name" "text" NOT NULL,
    "sessions_entered" integer DEFAULT 0,
    "sessions_completed" integer DEFAULT 0,
    "drop_off_rate" numeric(5,2) DEFAULT 0,
    "date" "date" DEFAULT CURRENT_DATE NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."funnel_analytics" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."funnels" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "funnel_name" "text" NOT NULL,
    "steps" "jsonb" NOT NULL,
    "is_active" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."funnels" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."ga_property_changes" (
    "id" bigint NOT NULL,
    "site_id" "uuid" NOT NULL,
    "old_property_id" "text",
    "new_property_id" "text",
    "changed_by" "uuid",
    "changed_role" "text" NOT NULL,
    "changed_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."ga_property_changes" OWNER TO "postgres";

ALTER TABLE "public"."ga_property_changes" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."ga_property_changes_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."gdpr_settings" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "cookie_consent_enabled" boolean DEFAULT true NOT NULL,
    "data_retention_days" integer DEFAULT 365 NOT NULL,
    "anonymize_ip" boolean DEFAULT true NOT NULL,
    "privacy_policy_url" "text",
    "contact_email" "text",
    "dpo_email" "text",
    "legal_basis" "jsonb" DEFAULT '{"analytics": "consent", "necessary": "legitimate_interest"}'::"jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "heatmap_tracking_enabled" boolean DEFAULT true,
    "policy_version" "text" DEFAULT '2025-08-01'::"text",
    "support_gpc" boolean DEFAULT true,
    "click_to_load_enabled" boolean DEFAULT true,
    "cookiefree_mode" boolean DEFAULT false,
    "cookiefree_method" "text" DEFAULT 'fingerprint'::"text"
);

ALTER TABLE "public"."gdpr_settings" OWNER TO "postgres";

COMMENT ON COLUMN "public"."gdpr_settings"."cookiefree_mode" IS 'When enabled, cookie banner is hidden and tracking uses cookiefree methods';

COMMENT ON COLUMN "public"."gdpr_settings"."cookiefree_method" IS 'Method for cookiefree tracking: fingerprint, ip_hash, or session_id';

CREATE TABLE IF NOT EXISTS "public"."geo_audits" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "url" "text" NOT NULL,
    "overall_score" integer DEFAULT 0 NOT NULL,
    "content_score" integer DEFAULT 0 NOT NULL,
    "technical_score" integer DEFAULT 0 NOT NULL,
    "schema_score" integer DEFAULT 0 NOT NULL,
    "crawler_score" integer DEFAULT 0 NOT NULL,
    "findings" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "recommendations" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "schema_types" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "crawler_access" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "has_llms_txt" boolean DEFAULT false NOT NULL,
    "citability_analysis" "text",
    "audit_duration_ms" integer,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "freshness_score" integer DEFAULT 0 NOT NULL,
    "page_last_modified" timestamp with time zone,
    "citability_score" integer,
    "citability_details" "jsonb",
    "score_version" integer DEFAULT 1 NOT NULL,
    CONSTRAINT "geo_audits_content_score_check" CHECK ((("content_score" >= 0) AND ("content_score" <= 100))),
    CONSTRAINT "geo_audits_crawler_score_check" CHECK ((("crawler_score" >= 0) AND ("crawler_score" <= 100))),
    CONSTRAINT "geo_audits_freshness_score_check" CHECK ((("freshness_score" >= 0) AND ("freshness_score" <= 100))),
    CONSTRAINT "geo_audits_overall_score_check" CHECK ((("overall_score" >= 0) AND ("overall_score" <= 100))),
    CONSTRAINT "geo_audits_schema_score_check" CHECK ((("schema_score" >= 0) AND ("schema_score" <= 100))),
    CONSTRAINT "geo_audits_technical_score_check" CHECK ((("technical_score" >= 0) AND ("technical_score" <= 100)))
);

ALTER TABLE "public"."geo_audits" OWNER TO "postgres";

COMMENT ON TABLE "public"."geo_audits" IS 'AI-visibility (GEO) audit results: citability scores and recommendations per site URL.';

COMMENT ON COLUMN "public"."geo_audits"."overall_score" IS 'Weighted average of content, technical, schema, and crawler scores.';

COMMENT ON COLUMN "public"."geo_audits"."findings" IS 'Raw structured findings: meta tags, headings, word count, llms.txt status, etc.';

COMMENT ON COLUMN "public"."geo_audits"."crawler_access" IS 'Per-crawler robots.txt verdict: allowed | blocked | unknown.';

COMMENT ON COLUMN "public"."geo_audits"."citability_analysis" IS 'Claude''s free-text assessment of how citable this page is for LLMs.';

COMMENT ON COLUMN "public"."geo_audits"."freshness_score" IS 'Content freshness score (0-100): based on dateModified, article:modified_time, or HTTP Last-Modified.';

COMMENT ON COLUMN "public"."geo_audits"."page_last_modified" IS 'Date the page content was last updated, extracted from JSON-LD dateModified, meta tags, or HTTP Last-Modified header.';

CREATE OR REPLACE VIEW "public"."geo_latest_audits" WITH ("security_invoker"='true') AS
 SELECT DISTINCT ON ("geo_audits"."site_id") "geo_audits"."id",
    "geo_audits"."site_id",
    "geo_audits"."url",
    "geo_audits"."overall_score",
    "geo_audits"."content_score",
    "geo_audits"."technical_score",
    "geo_audits"."schema_score",
    "geo_audits"."crawler_score",
    "geo_audits"."findings",
    "geo_audits"."recommendations",
    "geo_audits"."schema_types",
    "geo_audits"."crawler_access",
    "geo_audits"."has_llms_txt",
    "geo_audits"."citability_analysis",
    "geo_audits"."audit_duration_ms",
    "geo_audits"."created_at"
   FROM "public"."geo_audits"
  ORDER BY "geo_audits"."site_id", "geo_audits"."created_at" DESC;

ALTER TABLE "public"."geo_latest_audits" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."geoheatmap_density" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid",
    "latitude" numeric(10,8) NOT NULL,
    "longitude" numeric(11,8) NOT NULL,
    "intensity" integer DEFAULT 1,
    "date" "date" NOT NULL,
    "hour" integer,
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."geoheatmap_density" OWNER TO "postgres";

COMMENT ON TABLE "public"."geoheatmap_density" IS 'Density heatmap points for geographic distribution visualization';

CREATE TABLE IF NOT EXISTS "public"."geolocation_aggregates" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid",
    "country_code" character varying(2),
    "country_name" "text",
    "region_code" character varying(3),
    "region_name" "text",
    "city_name" "text",
    "latitude" numeric(10,8),
    "longitude" numeric(11,8),
    "date" "date" NOT NULL,
    "sessions" integer DEFAULT 0,
    "pageviews" integer DEFAULT 0,
    "unique_visitors" integer DEFAULT 0,
    "bounce_rate" numeric(5,2) DEFAULT 0,
    "avg_session_duration" numeric(10,2) DEFAULT 0,
    "conversions" integer DEFAULT 0,
    "conversion_rate" numeric(5,2) DEFAULT 0,
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."geolocation_aggregates" OWNER TO "postgres";

COMMENT ON TABLE "public"."geolocation_aggregates" IS 'Aggregated visitor statistics by geographic location';

CREATE TABLE IF NOT EXISTS "public"."geolocation_clusters" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid",
    "zoom_level" integer NOT NULL,
    "latitude" numeric(10,8) NOT NULL,
    "longitude" numeric(11,8) NOT NULL,
    "sessions" integer DEFAULT 0,
    "unique_visitors" integer DEFAULT 0,
    "conversions" integer DEFAULT 0,
    "date" "date" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."geolocation_clusters" OWNER TO "postgres";

COMMENT ON TABLE "public"."geolocation_clusters" IS 'Clustered geolocation data for map visualization at different zoom levels';

CREATE TABLE IF NOT EXISTS "public"."geolocation_hierarchy" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "country_code" character varying(2) NOT NULL,
    "country_name" "text" NOT NULL,
    "region_code" character varying(3),
    "region_name" "text",
    "city_name" "text",
    "latitude" numeric(10,8),
    "longitude" numeric(11,8),
    "level" character varying(20) NOT NULL,
    "parent_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."geolocation_hierarchy" OWNER TO "postgres";

COMMENT ON TABLE "public"."geolocation_hierarchy" IS 'Geographic reference hierarchy for drill-down analysis';

CREATE TABLE IF NOT EXISTS "public"."google_ads_connections" (
    "site_id" "uuid" NOT NULL,
    "customer_id" "text",
    "login_customer_id" "text",
    "descriptive_name" "text",
    "currency_code" "text",
    "time_zone" "text",
    "accessible_customers" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "status" "text" DEFAULT 'connected'::"text" NOT NULL,
    "last_error" "text",
    "connected_by" "uuid",
    "connected_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "conversion_action_id" "text",
    "conversion_action_name" "text",
    "conversion_actions" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "tracking_check" "jsonb",
    "setup_checked_at" timestamp with time zone,
    CONSTRAINT "google_ads_connections_conversion_action_id_check" CHECK ((("conversion_action_id" IS NULL) OR ("conversion_action_id" ~ '^[0-9]{1,20}$'::"text"))),
    CONSTRAINT "google_ads_connections_customer_id_digits" CHECK ((("customer_id" IS NULL) OR ("customer_id" ~ '^[0-9]{10}$'::"text"))),
    CONSTRAINT "google_ads_connections_login_id_digits" CHECK ((("login_customer_id" IS NULL) OR ("login_customer_id" ~ '^[0-9]{10}$'::"text"))),
    CONSTRAINT "google_ads_connections_status_check" CHECK (("status" = ANY (ARRAY['connected'::"text", 'error'::"text"])))
);

ALTER TABLE "public"."google_ads_connections" OWNER TO "postgres";

COMMENT ON TABLE "public"."google_ads_connections" IS 'Per-site Google Ads account selection (no secrets). Written by the google-ads-oauth Edge Function.';

COMMENT ON COLUMN "public"."google_ads_connections"."conversion_action_id" IS 'UPLOAD_CLICKS conversion action that receives lead-quality uploads. NULL = uploads wait (status no_conversion_action).';

COMMENT ON COLUMN "public"."google_ads_connections"."conversion_actions" IS 'Enabled UPLOAD_CLICKS actions of the account at setup_checked_at: [{id,name,type,status,category}].';

COMMENT ON COLUMN "public"."google_ads_connections"."tracking_check" IS 'Final URL suffix check: does utm_campaign reach CortIQ for each enabled campaign (account/campaign level only).';

CREATE TABLE IF NOT EXISTS "public"."google_ads_tokens" (
    "site_id" "uuid" NOT NULL,
    "refresh_token_sealed" "text" NOT NULL,
    "scope" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "google_ads_tokens_refresh_token_sealed_check" CHECK (("refresh_token_sealed" ~~ 'v1:%'::"text"))
);

ALTER TABLE "public"."google_ads_tokens" OWNER TO "postgres";

COMMENT ON TABLE "public"."google_ads_tokens" IS 'Google Ads OAuth refresh tokens, AES-GCM sealed with the GOOGLE_ADS_TOKEN_KEY secret. Service role only - never expose to the browser.';

CREATE TABLE IF NOT EXISTS "public"."gsc_ai_data" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "period_start" "date" NOT NULL,
    "period_end" "date" NOT NULL,
    "search_type" "text" NOT NULL,
    "dimension" "text" NOT NULL,
    "value" "text" NOT NULL,
    "impressions" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."gsc_ai_data" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."gsc_data" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "synced_at" timestamp with time zone DEFAULT "now"(),
    "period_start" "date" NOT NULL,
    "period_end" "date" NOT NULL,
    "dimension" "text" NOT NULL,
    "value" "text" NOT NULL,
    "clicks" integer DEFAULT 0,
    "impressions" integer DEFAULT 0,
    "ctr" numeric(6,4) DEFAULT 0,
    "position" numeric(6,2) DEFAULT 0,
    CONSTRAINT "gsc_data_dimension_check" CHECK (("dimension" = ANY (ARRAY['query'::"text", 'page'::"text"])))
);

ALTER TABLE "public"."gsc_data" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."gtm_audit_stats_daily" (
    "day" "date" DEFAULT (("now"() AT TIME ZONE 'utc'::"text"))::"date" NOT NULL,
    "key" "text" NOT NULL,
    "count" integer DEFAULT 0 NOT NULL,
    CONSTRAINT "gtm_audit_stats_daily_key_check" CHECK (("key" ~ '^[a-z0-9:_.+-]{1,80}$'::"text"))
);

ALTER TABLE "public"."gtm_audit_stats_daily" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."heatmap_data" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "url" "text" NOT NULL,
    "device_type" "text" NOT NULL,
    "x_coordinate" integer NOT NULL,
    "y_coordinate" integer NOT NULL,
    "interaction_type" "text" NOT NULL,
    "intensity" integer DEFAULT 1,
    "date" "date" DEFAULT CURRENT_DATE NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "element_text" "text",
    "ip_address" "text",
    "element_selector" "text",
    "form_name" "text",
    "parent_form_id" "text",
    "grid_x" integer,
    "grid_y" integer,
    "viewport_width" integer,
    "viewport_height" integer,
    "mobile_device_brand" "text",
    "mobile_device_model" "text",
    "operating_system" "text",
    "operating_system_version" "text",
    "browser" "text",
    "touch_force" numeric,
    "touch_radius" integer,
    "is_touch_device" boolean DEFAULT false
);

ALTER TABLE "public"."heatmap_data" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."ip_segments" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "company_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "description" "text",
    "category" "text" DEFAULT 'custom'::"text" NOT NULL,
    "ip_ranges" "text"[] NOT NULL,
    "color" "text" DEFAULT '#6366f1'::"text" NOT NULL,
    "intranet_mode" boolean DEFAULT false NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "ip_segments_category_check" CHECK (("category" = ANY (ARRAY['own_company'::"text", 'competitor'::"text", 'partner'::"text", 'exclude'::"text", 'custom'::"text"])))
);

ALTER TABLE "public"."ip_segments" OWNER TO "postgres";

COMMENT ON TABLE "public"."ip_segments" IS 'Named IP/CIDR ranges for per-segment traffic analytics. Raw IPs are never stored in eu_strict mode — only the segment label is written to event metadata.';

COMMENT ON COLUMN "public"."ip_segments"."category" IS 'own_company: employer monitoring — GDPR Art. 13/14 notification required. competitor: competitive intelligence on own website — generally permitted. exclude: drop or tag-out bot/noise traffic. partner: known third-party ranges for context.';

COMMENT ON COLUMN "public"."ip_segments"."intranet_mode" IS 'When true: event pipeline stores only aggregate page view counts (no session ID, no coordinates). Required for internal network analytics under EU employee-monitoring rules.';

CREATE TABLE IF NOT EXISTS "public"."jurisdiction_decisions_daily" (
    "site_id" "uuid" NOT NULL,
    "day" "date" NOT NULL,
    "fn" "text" NOT NULL,
    "purpose" "text" NOT NULL,
    "country" "text" DEFAULT ''::"text" NOT NULL,
    "rule_id" "text" NOT NULL,
    "outcome" "text" NOT NULL,
    "reason" "text" NOT NULL,
    "evidence" "text" NOT NULL,
    "enforced" boolean NOT NULL,
    "count" integer DEFAULT 0 NOT NULL,
    CONSTRAINT "jurisdiction_decisions_daily_count_check" CHECK (("count" >= 0)),
    CONSTRAINT "jurisdiction_decisions_daily_country_check" CHECK ((("country" = ''::"text") OR ("country" ~ '^[A-Z]{2}$'::"text"))),
    CONSTRAINT "jurisdiction_decisions_daily_evidence_check" CHECK (("evidence" = ANY (ARRAY['ledger'::"text", 'tracker_gate'::"text", 'none'::"text"]))),
    CONSTRAINT "jurisdiction_decisions_daily_fn_check" CHECK (("fn" = ANY (ARRAY['aggregate-hit'::"text", 'server-hit'::"text", 'ai-bot-tracker'::"text", 'track-event'::"text", 'visitor-identification'::"text", 'record-conversion'::"text", 'store-consent'::"text", 'google-ads-quality-upload'::"text", 'ai-search-tracker'::"text", 'link-click-counter'::"text", 'ecommerce-tracking'::"text", 'canary-tracker'::"text", 'track-web-vitals'::"text", 'pixel-tracking'::"text", 'content-tracking'::"text", 'media-analytics'::"text", 'cloudflare-ingest'::"text", 'import-server-logs'::"text"]))),
    CONSTRAINT "jurisdiction_decisions_daily_outcome_check" CHECK (("outcome" = ANY (ARRAY['allowed'::"text", 'allowed_unless_opt_out'::"text", 'needs_opt_in'::"text", 'blocked'::"text"]))),
    CONSTRAINT "jurisdiction_decisions_daily_purpose_check" CHECK (("purpose" = ANY (ARRAY['statistics'::"text", 'conversion'::"text", 'attribution'::"text", 'ad_platform_sharing'::"text", 'agent_measurement'::"text", 'ad_measurement'::"text", 'ad_personalization'::"text"]))),
    CONSTRAINT "jurisdiction_decisions_daily_reason_check" CHECK (("reason" = ANY (ARRAY['allowed'::"text", 'opt_out'::"text", 'gpc'::"text", 'consent_missing'::"text", 'consent_refused'::"text", 'rule_blocked'::"text", 'customer_off'::"text"]))),
    CONSTRAINT "jurisdiction_decisions_daily_rule_id_check" CHECK ((("length"("rule_id") >= 1) AND ("length"("rule_id") <= 200)))
);

ALTER TABLE "public"."jurisdiction_decisions_daily" OWNER TO "postgres";

COMMENT ON COLUMN "public"."jurisdiction_decisions_daily"."purpose" IS 'Jurisdiction purpose. Generated from _shared/jurisdiction/types.ts.';

CREATE TABLE IF NOT EXISTS "public"."jurisdiction_exceptions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "rule_id" "text" NOT NULL,
    "jurisdiction" "text" NOT NULL,
    "purpose" "text" NOT NULL,
    "legal_basis" "text" NOT NULL,
    "assessment_ref" "text" NOT NULL,
    "approved_by" "uuid" NOT NULL,
    "approved_at" timestamp with time zone NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    CONSTRAINT "jurisdiction_exceptions_assessment_ref_check" CHECK ((("length"("assessment_ref") >= 1) AND ("length"("assessment_ref") <= 200))),
    CONSTRAINT "jurisdiction_exceptions_check" CHECK ((("expires_at" > "approved_at") AND ("expires_at" <= ("approved_at" + '1 year'::interval)))),
    CONSTRAINT "jurisdiction_exceptions_jurisdiction_check" CHECK (("jurisdiction" = ANY (ARRAY['eu'::"text", 'uk'::"text", 'ch'::"text", 'us_ca'::"text", 'us_other'::"text", 'ca_qc'::"text", 'ca_other'::"text", 'br'::"text", 'other'::"text"]))),
    CONSTRAINT "jurisdiction_exceptions_legal_basis_check" CHECK ((("length"("legal_basis") >= 1) AND ("length"("legal_basis") <= 100))),
    CONSTRAINT "jurisdiction_exceptions_purpose_check" CHECK (("purpose" = ANY (ARRAY['statistics'::"text", 'conversion'::"text", 'attribution'::"text", 'ad_platform_sharing'::"text", 'agent_measurement'::"text", 'ad_measurement'::"text", 'ad_personalization'::"text"]))),
    CONSTRAINT "jurisdiction_exceptions_rule_id_check" CHECK ((("rule_id" ~ '^[a-z0-9_.]+@[0-9]+$'::"text") AND ("length"("rule_id") <= 200)))
);

ALTER TABLE "public"."jurisdiction_exceptions" OWNER TO "postgres";

COMMENT ON COLUMN "public"."jurisdiction_exceptions"."purpose" IS 'Jurisdiction purpose. Generated from _shared/jurisdiction/types.ts.';

CREATE TABLE IF NOT EXISTS "public"."jurisdiction_test_sites" (
    "site_id" "uuid" NOT NULL,
    "flagged_by" "uuid" DEFAULT "auth"."uid"(),
    "flagged_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "note" "text",
    CONSTRAINT "jurisdiction_test_sites_note_check" CHECK ((("note" IS NULL) OR ("length"("note") <= 200)))
);

ALTER TABLE "public"."jurisdiction_test_sites" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."kpi_ai_insights" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "year" integer NOT NULL,
    "insights_json" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "generated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "run_id" "uuid",
    CONSTRAINT "insights_must_be_array" CHECK ((("insights_json" IS NULL) OR ("jsonb_typeof"("insights_json") = 'array'::"text"))),
    CONSTRAINT "kpi_ai_insights_year_check" CHECK ((("year" >= 2000) AND ("year" <= 2100)))
);

ALTER TABLE "public"."kpi_ai_insights" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."kpi_comments" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "year" integer NOT NULL,
    "month" integer NOT NULL,
    "section" "text" NOT NULL,
    "comment" "text" NOT NULL,
    "author" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "kpi_comments_month_check" CHECK ((("month" >= 1) AND ("month" <= 12))),
    CONSTRAINT "kpi_comments_section_check" CHECK (("section" = ANY (ARRAY['overgripande'::"text", 'kanaler'::"text", 'konverteringar'::"text"]))),
    CONSTRAINT "kpi_comments_year_check" CHECK ((("year" >= 2000) AND ("year" <= 2100)))
);

ALTER TABLE "public"."kpi_comments" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."leads" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    "email" "text" NOT NULL,
    "company" "text",
    "phone" "text",
    "message" "text" NOT NULL,
    "lead_type" "text" DEFAULT 'enterprise'::"text",
    "status" "text" DEFAULT 'new'::"text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."leads" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."link_click_counts" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "page_path" "text" NOT NULL,
    "link_kind" "text" NOT NULL,
    "link_key" "text" NOT NULL,
    "link_label" "text",
    "device_type" "text" DEFAULT 'desktop'::"text" NOT NULL,
    "day" "date" DEFAULT (("now"() AT TIME ZONE 'utc'::"text"))::"date" NOT NULL,
    "click_count" integer DEFAULT 0 NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "link_click_counts_device_type_check" CHECK (("device_type" = ANY (ARRAY['desktop'::"text", 'mobile'::"text", 'tablet'::"text"]))),
    CONSTRAINT "link_click_counts_link_kind_check" CHECK (("link_kind" = ANY (ARRAY['link'::"text", 'button'::"text"])))
);

ALTER TABLE "public"."link_click_counts" OWNER TO "postgres";

COMMENT ON TABLE "public"."link_click_counts" IS 'Anonymous aggregate per-link click tallies (daily buckets). No session/visitor linkage or coordinates — consent-exempt audience measurement. Written only by the link-click-counter edge function (service role).';

CREATE TABLE IF NOT EXISTS "public"."page_views" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "session_id" "uuid" NOT NULL,
    "site_id" "uuid" NOT NULL,
    "url" "text" NOT NULL,
    "title" "text",
    "viewed_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "time_on_page" integer DEFAULT 0,
    "scroll_depth" integer DEFAULT 0,
    "exit_page" boolean DEFAULT false,
    "is_conversion_page" boolean DEFAULT false,
    "referrer" "text"
);

ALTER TABLE "public"."page_views" OWNER TO "postgres";

CREATE MATERIALIZED VIEW "public"."mv_top_pages" AS
 SELECT "page_views"."site_id",
    "page_views"."url" AS "page_url",
    "page_views"."title" AS "page_title",
    "count"(*) AS "views",
    "count"(DISTINCT "page_views"."session_id") AS "unique_sessions",
    "avg"("page_views"."time_on_page") AS "avg_time_on_page"
   FROM "public"."page_views"
  WHERE ("page_views"."viewed_at" > (CURRENT_DATE - '30 days'::interval))
  GROUP BY "page_views"."site_id", "page_views"."url", "page_views"."title"
  ORDER BY ("count"(*)) DESC
  WITH NO DATA;

ALTER TABLE "public"."mv_top_pages" OWNER TO "postgres";

COMMENT ON MATERIALIZED VIEW "public"."mv_top_pages" IS 'Top pages view - refreshed periodically';

CREATE TABLE IF NOT EXISTS "public"."navigation_analytics" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "menu_item_id" integer NOT NULL,
    "menu_title" "text" NOT NULL,
    "menu_url" "text" NOT NULL,
    "click_count" integer DEFAULT 0,
    "device_type" "text" DEFAULT 'desktop'::"text",
    "date" "date" DEFAULT CURRENT_DATE NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."navigation_analytics" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."navigation_menus" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "menu_item_id" integer NOT NULL,
    "menu_title" "text" NOT NULL,
    "menu_url" "text" NOT NULL,
    "menu_order" integer DEFAULT 0,
    "parent_id" integer DEFAULT 0,
    "css_classes" "text"[],
    "menu_location" "text" DEFAULT 'primary'::"text",
    "is_active" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."navigation_menus" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."notification_channels" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "channel" "text" NOT NULL,
    "label" "text",
    "config" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "notification_channels_channel_check" CHECK (("channel" = ANY (ARRAY['telegram'::"text", 'email'::"text", 'slack'::"text", 'webhook'::"text"])))
);

ALTER TABLE "public"."notification_channels" OWNER TO "postgres";

COMMENT ON TABLE "public"."notification_channels" IS 'Per-site notification channel configs. config JSONB holds channel-specific credentials. Readable only by the site owner via RLS. Edge functions use the service role and bypass RLS.';

CREATE TABLE IF NOT EXISTS "public"."organization_members" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" "uuid" NOT NULL,
    "user_id" "uuid" NOT NULL,
    "role" "public"."org_role" DEFAULT 'member'::"public"."org_role" NOT NULL,
    "invited_by" "uuid",
    "invited_at" timestamp with time zone DEFAULT "now"(),
    "joined_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."organization_members" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."organizations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    "slug" "text" NOT NULL,
    "logo_url" "text",
    "billing_email" "text",
    "plan" "text" DEFAULT 'free'::"text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."organizations" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."policy_confirmations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "user_id" "uuid" DEFAULT "auth"."uid"() NOT NULL,
    "consent_setup" "text" NOT NULL,
    "tracking_mode" "text" NOT NULL,
    "marketing" boolean DEFAULT false NOT NULL,
    "policy_url" "text",
    "checklist_version" "text" NOT NULL,
    "checklist" "jsonb" NOT NULL,
    "confirmed_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "policy_confirmations_consent_setup_check" CHECK (("consent_setup" = ANY (ARRAY['own-cmp'::"text", 'cortiq-banner'::"text"]))),
    CONSTRAINT "policy_confirmations_marketing_full" CHECK (((NOT "marketing") OR ("tracking_mode" = 'full'::"text"))),
    CONSTRAINT "policy_confirmations_tracking_mode_check" CHECK (("tracking_mode" = ANY (ARRAY['cookieless'::"text", 'full'::"text"])))
);

ALTER TABLE "public"."policy_confirmations" OWNER TO "postgres";

COMMENT ON TABLE "public"."policy_confirmations" IS 'Append-only: site owner confirmed their privacy policy covers the chosen install (setup, tracking mode, marketing). checklist = the exact items shown.';

CREATE TABLE IF NOT EXISTS "public"."profiles" (
    "id" "uuid" NOT NULL,
    "full_name" "text",
    "avatar_url" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."profiles" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."rate_limit_buckets" (
    "key" "text" NOT NULL,
    "window_start" timestamp with time zone DEFAULT "now"() NOT NULL,
    "count" integer DEFAULT 0 NOT NULL
);

ALTER TABLE "public"."rate_limit_buckets" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."remarketing_settings" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "meta_pixel_id" "text",
    "meta_access_token" "text",
    "meta_enabled" boolean DEFAULT false,
    "google_ads_customer_id" "text",
    "google_ads_conversion_action_id" "text",
    "google_ads_enabled" boolean DEFAULT false,
    "require_marketing_consent" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."remarketing_settings" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."saml_configurations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "company_id" "uuid",
    "entity_id" "text" NOT NULL,
    "sso_url" "text" NOT NULL,
    "certificate" "text",
    "attribute_mappings" "jsonb",
    "is_enabled" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."saml_configurations" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."saml_sessions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid",
    "company_id" "uuid",
    "saml_name_id" "text",
    "session_index" "text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "expires_at" timestamp with time zone
);

ALTER TABLE "public"."saml_sessions" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."scheduled_reports" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "custom_report_id" "uuid",
    "company_id" "uuid",
    "frequency" "text" NOT NULL,
    "day_of_week" integer,
    "day_of_month" integer,
    "time_of_day" time without time zone DEFAULT '09:00:00'::time without time zone NOT NULL,
    "recipients" "text"[] NOT NULL,
    "include_chart" boolean DEFAULT true,
    "include_table" boolean DEFAULT true,
    "format" "text" DEFAULT 'pdf'::"text",
    "include_logo" boolean DEFAULT true,
    "custom_message" "text",
    "is_active" boolean DEFAULT true,
    "last_sent_at" timestamp with time zone,
    "next_send_at" timestamp with time zone,
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    CONSTRAINT "scheduled_reports_day_of_month_check" CHECK ((("day_of_month" >= 1) AND ("day_of_month" <= 31))),
    CONSTRAINT "scheduled_reports_day_of_week_check" CHECK ((("day_of_week" >= 0) AND ("day_of_week" <= 6))),
    CONSTRAINT "scheduled_reports_format_check" CHECK (("format" = ANY (ARRAY['pdf'::"text", 'html'::"text", 'png'::"text"]))),
    CONSTRAINT "scheduled_reports_frequency_check" CHECK (("frequency" = ANY (ARRAY['daily'::"text", 'weekly'::"text", 'monthly'::"text"]))),
    CONSTRAINT "valid_monthly_schedule" CHECK ((("frequency" <> 'monthly'::"text") OR ("day_of_month" IS NOT NULL))),
    CONSTRAINT "valid_weekly_schedule" CHECK ((("frequency" <> 'weekly'::"text") OR ("day_of_week" IS NOT NULL)))
);

ALTER TABLE "public"."scheduled_reports" OWNER TO "postgres";

COMMENT ON TABLE "public"."scheduled_reports" IS 'Configuration for automated report emails';

CREATE TABLE IF NOT EXISTS "public"."scroll_depth" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid",
    "session_id" "uuid",
    "page_url" "text" NOT NULL,
    "visitor_hash" "text",
    "max_scroll_depth" integer DEFAULT 0,
    "scroll_events" integer DEFAULT 0,
    "total_scroll_distance" integer DEFAULT 0,
    "session_date" "date" NOT NULL,
    "time_on_page" integer DEFAULT 0,
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."scroll_depth" OWNER TO "postgres";

COMMENT ON TABLE "public"."scroll_depth" IS 'Scroll depth and time-on-page analytics';

CREATE TABLE IF NOT EXISTS "public"."security_audit_log" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid",
    "action" "text" NOT NULL,
    "resource_type" "text" NOT NULL,
    "resource_id" "text",
    "ip_address" "text",
    "user_agent" "text",
    "details" "jsonb",
    "severity" "text" DEFAULT 'medium'::"text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    CONSTRAINT "security_audit_log_severity_check" CHECK (("severity" = ANY (ARRAY['low'::"text", 'medium'::"text", 'high'::"text", 'critical'::"text"])))
);

ALTER TABLE "public"."security_audit_log" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."segment_members" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "segment_id" "uuid",
    "visitor_hash" "text",
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."segment_members" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."segment_performance" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "segment_id" "uuid",
    "date" "date",
    "sessions" integer DEFAULT 0,
    "pageviews" integer DEFAULT 0,
    "conversions" integer DEFAULT 0,
    "conversion_rate" numeric(5,2),
    "avg_session_duration" integer,
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."segment_performance" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."segments" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid",
    "name" "text" NOT NULL,
    "description" "text",
    "rules" "jsonb" NOT NULL,
    "combine_with" character varying(20) DEFAULT 'AND'::character varying,
    "user_count" integer DEFAULT 0,
    "last_calculated_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."segments" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."sentrisk_proposals" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "post_id" "text" NOT NULL,
    "lang" "text" NOT NULL,
    "fields" "jsonb" NOT NULL,
    "original" "jsonb" NOT NULL,
    "enhancement_id" "text",
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "decided_at" timestamp with time zone,
    CONSTRAINT "sentrisk_proposals_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'applied'::"text", 'rejected'::"text"])))
);

ALTER TABLE "public"."sentrisk_proposals" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."server_log_analytics" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "date" "date" NOT NULL,
    "url" "text" NOT NULL,
    "page_views" integer DEFAULT 0,
    "unique_visitors" integer DEFAULT 0,
    "device_type" "text",
    "browser" "text",
    "country_code" "text",
    "referrer_domain" "text",
    "avg_load_time_ms" integer,
    "status_2xx" integer DEFAULT 0,
    "status_3xx" integer DEFAULT 0,
    "status_4xx" integer DEFAULT 0,
    "status_5xx" integer DEFAULT 0,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."server_log_analytics" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."server_log_imports" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "filename" "text" NOT NULL,
    "log_format" "text" NOT NULL,
    "total_lines" integer DEFAULT 0,
    "processed_lines" integer DEFAULT 0,
    "failed_lines" integer DEFAULT 0,
    "status" "text" DEFAULT 'processing'::"text",
    "error_message" "text",
    "created_at" timestamp with time zone DEFAULT "now"(),
    "completed_at" timestamp with time zone,
    CONSTRAINT "server_log_imports_log_format_check" CHECK (("log_format" = ANY (ARRAY['combined'::"text", 'json'::"text", 'csv'::"text"]))),
    CONSTRAINT "server_log_imports_status_check" CHECK (("status" = ANY (ARRAY['processing'::"text", 'completed'::"text", 'failed'::"text"])))
);

ALTER TABLE "public"."server_log_imports" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."session_recording_events" (
    "id" bigint NOT NULL,
    "recording_id" "uuid",
    "event_type" "text" NOT NULL,
    "timestamp_ms" bigint NOT NULL,
    "event_data" "jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."session_recording_events" OWNER TO "postgres";

COMMENT ON TABLE "public"."session_recording_events" IS 'rrweb events for session recordings (stored as JSONB)';

CREATE SEQUENCE IF NOT EXISTS "public"."session_recording_events_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER TABLE "public"."session_recording_events_id_seq" OWNER TO "postgres";

ALTER SEQUENCE "public"."session_recording_events_id_seq" OWNED BY "public"."session_recording_events"."id";

CREATE TABLE IF NOT EXISTS "public"."session_recording_settings" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid",
    "enabled" boolean DEFAULT false,
    "sampling_rate" numeric(3,2) DEFAULT 0.10,
    "sample_ai_agents" boolean DEFAULT true,
    "mask_all_inputs" boolean DEFAULT true,
    "mask_all_text" boolean DEFAULT true,
    "ignored_elements" "text"[] DEFAULT ARRAY['.sensitive'::"text", '[data-private]'::"text"],
    "max_duration_ms" integer DEFAULT 1800000,
    "max_file_size_mb" integer DEFAULT 10,
    "retention_days" integer DEFAULT 730,
    "record_only_paths" "text"[],
    "exclude_paths" "text"[],
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    CONSTRAINT "retention_days_positive" CHECK (("retention_days" > 0)),
    CONSTRAINT "sampling_rate_valid" CHECK ((("sampling_rate" >= (0)::numeric) AND ("sampling_rate" <= (1)::numeric)))
);

ALTER TABLE "public"."session_recording_settings" OWNER TO "postgres";

COMMENT ON TABLE "public"."session_recording_settings" IS 'Per-site configuration for session recording';

CREATE TABLE IF NOT EXISTS "public"."session_recordings" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid",
    "session_id" "uuid",
    "visitor_hash" "text" NOT NULL,
    "recording_url" "text",
    "duration_ms" integer NOT NULL,
    "started_at" timestamp with time zone NOT NULL,
    "ended_at" timestamp with time zone NOT NULL,
    "page_url" "text" NOT NULL,
    "page_title" "text",
    "device_type" "text",
    "browser" "text",
    "os" "text",
    "viewport_width" integer,
    "viewport_height" integer,
    "is_ai_agent" boolean DEFAULT false,
    "agent_type" "text",
    "has_masked_data" boolean DEFAULT true,
    "sampling_rate" numeric(3,2),
    "file_size_bytes" bigint,
    "compressed" boolean DEFAULT true,
    "processed" boolean DEFAULT false,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "expires_at" timestamp with time zone DEFAULT ("now"() + '730 days'::interval),
    CONSTRAINT "session_recordings_duration_max" CHECK (("duration_ms" <= 1800000)),
    CONSTRAINT "session_recordings_duration_positive" CHECK (("duration_ms" > 0))
);

ALTER TABLE "public"."session_recordings" OWNER TO "postgres";

COMMENT ON TABLE "public"."session_recordings" IS 'Session recording metadata for rrweb playback';

CREATE TABLE IF NOT EXISTS "public"."site_google_credentials" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "property_url" "text" NOT NULL,
    "refresh_token" "text" NOT NULL,
    "access_token" "text",
    "token_expires_at" timestamp with time zone,
    "last_sync_at" timestamp with time zone,
    "last_token_refresh_at" timestamp with time zone,
    "is_active" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "brand_keywords" "text"
);

ALTER TABLE "public"."site_google_credentials" OWNER TO "postgres";

COMMENT ON COLUMN "public"."site_google_credentials"."brand_keywords" IS 'Comma-separated brand terms used to classify queries as branded vs. non-branded.';

CREATE TABLE IF NOT EXISTS "public"."site_integrations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "integration_type" "text" NOT NULL,
    "encrypted_credentials" "text" NOT NULL,
    "is_active" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."site_integrations" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."site_jurisdiction_tighten" (
    "site_id" "uuid" NOT NULL,
    "purpose" "text" NOT NULL,
    "setting" "text" NOT NULL,
    "set_by" "uuid" DEFAULT "auth"."uid"(),
    "set_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "site_jurisdiction_tighten_purpose_check" CHECK (("purpose" = ANY (ARRAY['statistics'::"text", 'conversion'::"text", 'attribution'::"text", 'ad_platform_sharing'::"text", 'agent_measurement'::"text", 'ad_measurement'::"text", 'ad_personalization'::"text"]))),
    CONSTRAINT "site_jurisdiction_tighten_setting_check" CHECK (("setting" = ANY (ARRAY['opt_in'::"text", 'off'::"text"])))
);

ALTER TABLE "public"."site_jurisdiction_tighten" OWNER TO "postgres";

COMMENT ON COLUMN "public"."site_jurisdiction_tighten"."purpose" IS 'Jurisdiction purpose. Generated from _shared/jurisdiction/types.ts.';

CREATE TABLE IF NOT EXISTS "public"."site_legal_profile_log" (
    "id" bigint NOT NULL,
    "site_id" "uuid" NOT NULL,
    "establishment_country" "text",
    "markets" "text"[],
    "answers" "jsonb",
    "legacy_jurisdiction" "text",
    "changed_by" "uuid",
    "changed_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."site_legal_profile_log" OWNER TO "postgres";

ALTER TABLE "public"."site_legal_profile_log" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."site_legal_profile_log_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE IF NOT EXISTS "public"."site_legal_profiles" (
    "site_id" "uuid" NOT NULL,
    "establishment_country" "text",
    "markets" "text"[] DEFAULT '{}'::"text"[] NOT NULL,
    "answers" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "answered_by" "uuid",
    "answered_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "site_legal_profiles_answers_check" CHECK (("jsonb_typeof"("answers") = 'object'::"text")),
    CONSTRAINT "site_legal_profiles_establishment_country_check" CHECK ((("establishment_country" IS NULL) OR ("establishment_country" ~ '^[A-Z]{2}$'::"text"))),
    CONSTRAINT "site_legal_profiles_markets_check" CHECK (("markets" <@ ARRAY['eu'::"text", 'uk'::"text", 'ch'::"text", 'us_ca'::"text", 'us_other'::"text", 'ca_qc'::"text", 'ca_other'::"text", 'br'::"text", 'mx'::"text", 'ar'::"text", 'cl'::"text", 'co'::"text", 'za'::"text", 'other'::"text"]))
);

ALTER TABLE "public"."site_legal_profiles" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."site_uptime" (
    "site_id" "uuid" NOT NULL,
    "checked_at" timestamp with time zone NOT NULL,
    "status" integer,
    "detail" "text",
    "problem" "text",
    "streak" integer DEFAULT 0 NOT NULL,
    "snippet_seen_at" timestamp with time zone,
    "snippet_version" "text"
);

ALTER TABLE "public"."site_uptime" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."sites" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "domain" "text" NOT NULL,
    "site_name" "text" NOT NULL,
    "tracking_id" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "is_active" boolean DEFAULT true NOT NULL,
    "ga_measurement_id" "text",
    "ga_integration_enabled" boolean DEFAULT false,
    "ga_sync_events" "text"[] DEFAULT ARRAY[]::"text"[],
    "ga_enhanced_ecommerce" boolean DEFAULT false,
    "excluded_ips" "text"[] DEFAULT ARRAY[]::"text"[],
    "ip_exclusion_enabled" boolean DEFAULT true,
    "screenshot_urls" "jsonb" DEFAULT '{}'::"jsonb",
    "conversion_goals" "jsonb" DEFAULT '[]'::"jsonb",
    "navigation_config" "jsonb" DEFAULT '{}'::"jsonb",
    "form_tracking_config" "jsonb" DEFAULT '{}'::"jsonb",
    "cookie_scanning_enabled" boolean DEFAULT true,
    "auto_categorize_cookies" boolean DEFAULT true,
    "last_cookie_scan" timestamp with time zone,
    "ga_property_id" "text",
    "hotjar_enabled" boolean DEFAULT false,
    "hotjar_site_id" "text",
    "microsoft_clarity_enabled" boolean DEFAULT false,
    "microsoft_clarity_project_id" "text",
    "mixpanel_enabled" boolean DEFAULT false,
    "mixpanel_token" "text",
    "google_ads_enabled" boolean DEFAULT false,
    "google_ads_conversion_id" "text",
    "facebook_pixel_enabled" boolean DEFAULT false,
    "facebook_pixel_id" "text",
    "tiktok_pixel_enabled" boolean DEFAULT false,
    "tiktok_pixel_id" "text",
    "linkedin_insight_enabled" boolean DEFAULT false,
    "linkedin_partner_id" "text",
    "hubspot_enabled" boolean DEFAULT false,
    "hubspot_hub_id" "text",
    "gtm_enabled" boolean DEFAULT false,
    "gtm_container_id" "text",
    "adobe_tag_manager_enabled" boolean DEFAULT false,
    "adobe_container_id" "text",
    "salesforce_pardot_enabled" boolean DEFAULT false,
    "salesforce_account_id" "text",
    "oracle_eloqua_enabled" boolean DEFAULT false,
    "oracle_site_id" "text",
    "activecampaign_enabled" boolean DEFAULT false,
    "activecampaign_account" "text",
    "marketo_enabled" boolean DEFAULT false,
    "marketo_munchkin_id" "text",
    "server_side_tracking_config" "jsonb" DEFAULT '{"require_explicit_consent": true, "third_party_integrations": [], "block_analytics_without_consent": true, "block_marketing_without_consent": true}'::"jsonb",
    "heatmap_tracking_enabled" boolean DEFAULT true,
    "gcm_enabled" boolean DEFAULT false,
    "gcm_measurement_id" "text",
    "gcm_container_id" "text",
    "agent_config" "jsonb" DEFAULT '{"agent_macros": [], "browser_profiles": [], "tracking_enabled": true}'::"jsonb",
    "organization_id" "uuid",
    "hubspot_webhook_secret" "text",
    "hubspot_quality_property" "text" DEFAULT 'lead_quality'::"text",
    "hubspot_lead_webhook_enabled" boolean DEFAULT false,
    "google_ads_customer_id" "text",
    "google_ads_access_token" "text",
    "fingerprint_salt" "text" DEFAULT ("gen_random_uuid"())::"text",
    "tracking_mode" "text" DEFAULT 'full'::"text" NOT NULL,
    "cloudflare_enabled" boolean DEFAULT false NOT NULL,
    "cloudflare_zone_id" "text",
    "aggregate_measurement" boolean DEFAULT false NOT NULL,
    "session_timeout_minutes" integer DEFAULT 30 NOT NULL,
    "sri_pinned_version" "text",
    "consent_setup" "text",
    "consent_cmp" "text",
    "banner_language" "text" DEFAULT 'auto'::"text" NOT NULL,
    "aggregate_enabled_at" timestamp with time zone,
    "reported_channel_policy_version" "text",
    "reported_channel_hubspot_property" "text",
    "reported_channel_hubspot_map" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "reported_channel_form_field" "text",
    "reported_channel_form_map" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "reported_channel_enabled_at" timestamp with time zone,
    CONSTRAINT "sites_banner_language_check" CHECK (("banner_language" = ANY (ARRAY['auto'::"text", 'sv'::"text", 'en'::"text", 'de'::"text", 'fr'::"text", 'pt'::"text", 'nl'::"text", 'nb'::"text", 'da'::"text", 'fi'::"text", 'pl'::"text", 'it'::"text", 'es'::"text", 'is'::"text"]))),
    CONSTRAINT "sites_consent_cmp_check" CHECK (("consent_cmp" = ANY (ARRAY['cookiebot'::"text", 'cookieyes'::"text", 'onetrust'::"text", 'google-consent-mode'::"text", 'other'::"text"]))),
    CONSTRAINT "sites_consent_setup_check" CHECK (("consent_setup" = ANY (ARRAY['own-cmp'::"text", 'cortiq-banner'::"text", 'none'::"text"]))),
    CONSTRAINT "sites_reported_channel_config_check" CHECK (("public"."is_valid_reported_channel_map"("reported_channel_hubspot_map") AND "public"."is_valid_reported_channel_map"("reported_channel_form_map") AND (("reported_channel_policy_version" IS NULL) OR (("length"("reported_channel_policy_version") >= 1) AND ("length"("reported_channel_policy_version") <= 20))) AND (("reported_channel_hubspot_property" IS NULL) OR ("reported_channel_hubspot_property" ~ '^[A-Za-z0-9_]{1,100}$'::"text")) AND (("reported_channel_form_field" IS NULL) OR ("reported_channel_form_field" ~ '^[A-Za-z0-9_.:\[\]-]{1,100}$'::"text")))),
    CONSTRAINT "sites_session_timeout_minutes_range" CHECK ((("session_timeout_minutes" >= 5) AND ("session_timeout_minutes" <= 240))),
    CONSTRAINT "sites_sri_pinned_version_format" CHECK (("sri_pinned_version" ~ '^\d{1,4}\.\d{1,4}\.\d{1,4}$'::"text")),
    CONSTRAINT "sites_tracking_mode_check" CHECK (("tracking_mode" = ANY (ARRAY['cookieless'::"text", 'full'::"text"])))
);

ALTER TABLE "public"."sites" OWNER TO "postgres";

COMMENT ON COLUMN "public"."sites"."ga_measurement_id" IS 'GA4 Measurement ID (G-XXXXXXXXXX) for tracking';

COMMENT ON COLUMN "public"."sites"."ga_property_id" IS 'GA4 Property ID (numeric) for Analytics Data API';

COMMENT ON COLUMN "public"."sites"."hubspot_webhook_secret" IS 'HubSpot client secret for HMAC webhook signature validation — never expose to frontend';

COMMENT ON COLUMN "public"."sites"."google_ads_customer_id" IS 'Google Ads customer id (10 digits). Mirrors google_ads_connections.customer_id; written by google-ads-oauth.';

COMMENT ON COLUMN "public"."sites"."google_ads_access_token" IS 'Deprecated 2026-11-17 - replaced by google_ads_tokens (OAuth). Always NULL.';

COMMENT ON COLUMN "public"."sites"."tracking_mode" IS 'cookieless = consent-exempt audience measurement (no device fingerprint, no cross-visit identity, no client-side storage); full = fingerprint + returning-visitor profiling (requires consent). Default full preserves existing behaviour.';

COMMENT ON COLUMN "public"."sites"."aggregate_measurement" IS 'Site owner opted in to consent-free aggregate measurement (aggregate-hit). Off by default.';

COMMENT ON COLUMN "public"."sites"."session_timeout_minutes" IS 'Minutes without tracked activity after which a new session starts (GA4 session timeout). 5-240, default 30.';

COMMENT ON COLUMN "public"."sites"."sri_pinned_version" IS 'Tracker version of the last pinned (SRI) snippet copied from the dashboard; null = auto-updating snippet.';

COMMENT ON COLUMN "public"."sites"."consent_setup" IS 'How the site collects consent: own-cmp, cortiq-banner or none (aggregate only). NULL = not chosen.';

COMMENT ON COLUMN "public"."sites"."consent_cmp" IS 'Which consent tool when consent_setup = own-cmp. Informational; the loader reads any CMP.';

COMMENT ON COLUMN "public"."sites"."banner_language" IS 'CortIQ banner language: auto (from <html lang>, every language) or a fixed code from BANNER_LANGUAGES in src/lib/snippetTemplate.ts, rendered as data-lang and consent-banner.<lang>.js.';

COMMENT ON COLUMN "public"."sites"."aggregate_enabled_at" IS 'When aggregate_measurement last turned true; null while off. Set by trigger sites_aggregate_enabled_at.';

CREATE TABLE IF NOT EXISTS "public"."subscribers" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid",
    "email" "text" NOT NULL,
    "stripe_customer_id" "text",
    "subscribed" boolean DEFAULT false NOT NULL,
    "subscription_tier" "text",
    "subscription_end" timestamp with time zone,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."subscribers" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."tag_audit_log" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tag_id" "uuid",
    "action" character varying(50) NOT NULL,
    "performed_by" "uuid",
    "changes" "jsonb",
    "notes" "text",
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."tag_audit_log" OWNER TO "postgres";

COMMENT ON TABLE "public"."tag_audit_log" IS 'Audit trail of tag changes';

CREATE TABLE IF NOT EXISTS "public"."tag_data_layer" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid",
    "variable_name" "text" NOT NULL,
    "variable_type" character varying(50),
    "default_value" "jsonb",
    "description" "text",
    "scope" character varying(20) DEFAULT 'page'::character varying,
    "is_enabled" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."tag_data_layer" OWNER TO "postgres";

COMMENT ON TABLE "public"."tag_data_layer" IS 'Custom data variables for tags';

CREATE TABLE IF NOT EXISTS "public"."tag_firing_rules" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tag_id" "uuid",
    "rule_name" "text" NOT NULL,
    "rule_type" character varying(50) NOT NULL,
    "rule_order" integer DEFAULT 0,
    "trigger_conditions" "jsonb",
    "require_all_conditions" boolean DEFAULT false,
    "exception_conditions" "jsonb",
    "is_enabled" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."tag_firing_rules" OWNER TO "postgres";

COMMENT ON TABLE "public"."tag_firing_rules" IS 'Conditions that trigger tag firing';

CREATE TABLE IF NOT EXISTS "public"."tag_publications" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tag_id" "uuid",
    "version" integer NOT NULL,
    "published_at" timestamp with time zone NOT NULL,
    "published_by" "uuid",
    "status" character varying(20) DEFAULT 'active'::character varying,
    "published_to_production" boolean DEFAULT false,
    "published_to_staging" boolean DEFAULT false,
    "notes" "text"
);

ALTER TABLE "public"."tag_publications" OWNER TO "postgres";

COMMENT ON TABLE "public"."tag_publications" IS 'Publication history and environments';

CREATE TABLE IF NOT EXISTS "public"."tag_templates" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "name" "text" NOT NULL,
    "provider_name" "text",
    "description" "text",
    "icon_url" "text",
    "required_fields" "jsonb",
    "optional_fields" "jsonb",
    "default_config" "jsonb",
    "category" character varying(50),
    "is_premium" boolean DEFAULT false,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."tag_templates" OWNER TO "postgres";

COMMENT ON TABLE "public"."tag_templates" IS 'Pre-built tag templates for common vendors';

CREATE TABLE IF NOT EXISTS "public"."tag_test_results" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tag_id" "uuid",
    "test_type" character varying(50),
    "test_timestamp" timestamp with time zone DEFAULT "now"(),
    "fired" boolean DEFAULT false,
    "fire_time_ms" integer,
    "payload" "jsonb",
    "errors" "jsonb",
    "tested_on_url" "text",
    "tested_by" "uuid"
);

ALTER TABLE "public"."tag_test_results" OWNER TO "postgres";

COMMENT ON TABLE "public"."tag_test_results" IS 'Results of tag testing and QA';

CREATE TABLE IF NOT EXISTS "public"."tag_versions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "tag_id" "uuid",
    "version" integer NOT NULL,
    "config" "jsonb" NOT NULL,
    "change_description" "text",
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."tag_versions" OWNER TO "postgres";

COMMENT ON TABLE "public"."tag_versions" IS 'Version history of tag configurations';

CREATE TABLE IF NOT EXISTS "public"."tags" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid",
    "name" "text" NOT NULL,
    "type" character varying(50) NOT NULL,
    "description" "text",
    "config" "jsonb" NOT NULL,
    "is_enabled" boolean DEFAULT true,
    "is_paused" boolean DEFAULT false,
    "version" integer DEFAULT 1,
    "created_at" timestamp with time zone DEFAULT "now"(),
    "updated_at" timestamp with time zone DEFAULT "now"(),
    "last_published_at" timestamp with time zone,
    CONSTRAINT "tag_config_must_be_object" CHECK ((("config" IS NULL) OR ("jsonb_typeof"("config") = 'object'::"text")))
);

ALTER TABLE "public"."tags" OWNER TO "postgres";

COMMENT ON TABLE "public"."tags" IS 'Tracking tags managed through tag manager';

CREATE TABLE IF NOT EXISTS "public"."tracking_check_findings" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "run_id" "uuid" NOT NULL,
    "sort_order" integer NOT NULL,
    "scope" "text" NOT NULL,
    "check_key" "text" NOT NULL,
    "title" "text" NOT NULL,
    "status" "text" NOT NULL,
    "priority" "text",
    "explanation" "text" DEFAULT ''::"text" NOT NULL,
    "fix" "text" DEFAULT ''::"text" NOT NULL,
    "typical_owner" "text",
    "evidence" "jsonb" DEFAULT '{"pages": [], "details": []}'::"jsonb" NOT NULL,
    "verified_by" "text",
    "verified_at" timestamp with time zone,
    CONSTRAINT "tracking_check_findings_priority_check" CHECK (("priority" = ANY (ARRAY['high'::"text", 'medium'::"text", 'low'::"text"]))),
    CONSTRAINT "tracking_check_findings_status_check" CHECK (("status" = ANY (ARRAY['pass'::"text", 'fail'::"text", 'warning'::"text", 'manual'::"text", 'untestable'::"text"])))
);

ALTER TABLE "public"."tracking_check_findings" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."tracking_check_observations" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "run_id" "uuid" NOT NULL,
    "task_id" "uuid" NOT NULL,
    "data" "jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."tracking_check_observations" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."tracking_check_runs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "mode" "text" NOT NULL,
    "baseline_url" "text",
    "target_url" "text" NOT NULL,
    "policy" "jsonb",
    "pages" "jsonb" DEFAULT '{"pages": [], "legacy": []}'::"jsonb" NOT NULL,
    "status" "text" DEFAULT 'running'::"text" NOT NULL,
    "error" "text",
    "summary" "jsonb",
    "auth_ciphertext" "text",
    "auth_expires_at" timestamp with time zone,
    "share_token" "text",
    "share_expires_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "finished_at" timestamp with time zone,
    "assessing_at" timestamp with time zone,
    "trigger" "text" DEFAULT 'manual'::"text" NOT NULL,
    "requires_auth" boolean DEFAULT false NOT NULL,
    "schedule_id" "uuid",
    CONSTRAINT "tracking_check_runs_baseline" CHECK ((("mode" = 'comparison'::"text") = ("baseline_url" IS NOT NULL))),
    CONSTRAINT "tracking_check_runs_mode_check" CHECK (("mode" = ANY (ARRAY['comparison'::"text", 'policy'::"text"]))),
    CONSTRAINT "tracking_check_runs_share_expiry" CHECK ((("share_token" IS NULL) OR ("share_expires_at" IS NOT NULL))),
    CONSTRAINT "tracking_check_runs_status_check" CHECK (("status" = ANY (ARRAY['running'::"text", 'assessing'::"text", 'done'::"text", 'failed'::"text"]))),
    CONSTRAINT "tracking_check_runs_trigger_check" CHECK (("trigger" = ANY (ARRAY['manual'::"text", 'scheduled'::"text"])))
);

ALTER TABLE "public"."tracking_check_runs" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."tracking_check_schedules" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "source_run_id" "uuid",
    "mode" "text" NOT NULL,
    "baseline_url" "text",
    "target_url" "text" NOT NULL,
    "policy" "jsonb",
    "pages" "jsonb" DEFAULT '{"pages": [], "legacy": []}'::"jsonb" NOT NULL,
    "frequency" "text" NOT NULL,
    "enabled" boolean DEFAULT true NOT NULL,
    "next_run_at" timestamp with time zone NOT NULL,
    "last_run_id" "uuid",
    "last_run_at" timestamp with time zone,
    "alert_run_id" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "tracking_check_schedules_baseline" CHECK ((("mode" = 'comparison'::"text") = ("baseline_url" IS NOT NULL))),
    CONSTRAINT "tracking_check_schedules_frequency_check" CHECK (("frequency" = ANY (ARRAY['weekly'::"text", 'monthly'::"text"]))),
    CONSTRAINT "tracking_check_schedules_mode_check" CHECK (("mode" = ANY (ARRAY['comparison'::"text", 'policy'::"text"])))
);

ALTER TABLE "public"."tracking_check_schedules" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."tracking_events" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "company_id" "uuid" NOT NULL,
    "content_type" "text" NOT NULL,
    "content_id" "uuid" NOT NULL,
    "event_type" "text" NOT NULL,
    "platform" "text",
    "session_id" "text" NOT NULL,
    "metadata" "jsonb" DEFAULT '{}'::"jsonb",
    "timestamp" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "site_id" "uuid"
);

ALTER TABLE "public"."tracking_events" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."unified_visitors" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "visitor_fingerprint" "text" NOT NULL,
    "first_session_id" "text",
    "visitor_type" "text" DEFAULT 'unknown'::"text" NOT NULL,
    "ai_agent_type" "text",
    "is_verified_human" boolean DEFAULT false,
    "confidence_score" double precision DEFAULT 0.5,
    "first_seen_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "last_seen_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "total_sessions" integer DEFAULT 1,
    "total_human_sessions" integer DEFAULT 0,
    "total_ai_agent_sessions" integer DEFAULT 0,
    "total_pageviews" integer DEFAULT 0,
    "total_events" integer DEFAULT 0,
    "total_time_on_site_seconds" integer DEFAULT 0,
    "avg_session_duration_seconds" double precision DEFAULT 0,
    "avg_pages_per_session" double precision DEFAULT 0,
    "engagement_score" double precision DEFAULT 0,
    "recency_score" double precision DEFAULT 0,
    "frequency_score" double precision DEFAULT 0,
    "total_conversions" integer DEFAULT 0,
    "first_conversion_at" timestamp with time zone,
    "last_conversion_at" timestamp with time zone,
    "lifetime_value" numeric(10,2) DEFAULT 0,
    "conversion_probability" double precision,
    "segments" "text"[] DEFAULT ARRAY[]::"text"[],
    "primary_segment" "text",
    "rfm_segment" "text",
    "primary_device_type" "text",
    "primary_browser" "text",
    "primary_os" "text",
    "country_code" "text",
    "region" "text",
    "first_referrer" "text",
    "first_utm_source" "text",
    "first_utm_medium" "text",
    "first_utm_campaign" "text",
    "last_referrer" "text",
    "last_utm_source" "text",
    "last_utm_medium" "text",
    "ai_agent_metadata" "jsonb" DEFAULT '{}'::"jsonb",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "gclid" "text",
    "fbclid" "text",
    "msclkid" "text",
    "ttclid" "text",
    "li_fat_id" "text",
    "click_id_consent_given" boolean DEFAULT false,
    CONSTRAINT "unified_visitors_visitor_type_check" CHECK (("visitor_type" = ANY (ARRAY['human'::"text", 'ai_agent'::"text", 'bot'::"text", 'unknown'::"text"])))
);

ALTER TABLE "public"."unified_visitors" OWNER TO "postgres";

COMMENT ON COLUMN "public"."unified_visitors"."visitor_type" IS 'Maps to agent ontology classes: human = human_visitor; ai_agent = ai_agent; bot = automated_agent; unknown = web_agent. Generated from _shared/agent-ontology.ts.';

COMMENT ON COLUMN "public"."unified_visitors"."gclid" IS 'Google Ads click ID — only stored with marketing consent';

COMMENT ON COLUMN "public"."unified_visitors"."fbclid" IS 'Facebook click ID — only stored with marketing consent';

COMMENT ON COLUMN "public"."unified_visitors"."msclkid" IS 'Microsoft Ads click ID — only stored with marketing consent';

COMMENT ON COLUMN "public"."unified_visitors"."ttclid" IS 'TikTok click ID — only stored with marketing consent';

COMMENT ON COLUMN "public"."unified_visitors"."li_fat_id" IS 'LinkedIn click ID — only stored with marketing consent';

COMMENT ON COLUMN "public"."unified_visitors"."click_id_consent_given" IS 'True only when visitor explicitly consented to marketing tracking at the time the click ID was captured';

CREATE TABLE IF NOT EXISTS "public"."user_identities" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "user_hash" "text" NOT NULL,
    "session_ids" "text"[] DEFAULT '{}'::"text"[],
    "device_ids" "text"[] DEFAULT '{}'::"text"[],
    "first_seen" timestamp with time zone DEFAULT "now"(),
    "last_seen" timestamp with time zone DEFAULT "now"(),
    "total_sessions" integer DEFAULT 1,
    "total_revenue" numeric(10,2) DEFAULT 0,
    "consent_granted" boolean DEFAULT false,
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."user_identities" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."user_interactions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "session_id" "uuid" NOT NULL,
    "page_view_id" "uuid" NOT NULL,
    "interaction_type" "text" NOT NULL,
    "element_tag" "text",
    "element_id" "text",
    "element_class" "text",
    "element_text" "text",
    "x_coordinate" integer,
    "y_coordinate" integer,
    "scroll_position" integer,
    "timestamp_ms" bigint NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "element_href" "text"
);

ALTER TABLE "public"."user_interactions" OWNER TO "postgres";

COMMENT ON COLUMN "public"."user_interactions"."element_href" IS 'Link target without query string or fragment; mailto:/tel: store only the scheme.';

CREATE TABLE IF NOT EXISTS "public"."user_preferences" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "favorite_tabs" "jsonb" DEFAULT '[]'::"jsonb",
    "dashboard_layout" "jsonb" DEFAULT '{}'::"jsonb",
    "notification_settings" "jsonb" DEFAULT '{"alerts": true, "reports": false, "insights": true}'::"jsonb",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."user_preferences" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."user_roles" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "user_id" "uuid" NOT NULL,
    "role" "public"."app_role" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."user_roles" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."utm_segments" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid" NOT NULL,
    "name" "text" NOT NULL,
    "template_id" "text",
    "filters" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "color" "text" DEFAULT '#0D9488'::"text" NOT NULL,
    "is_pinned" boolean DEFAULT false NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "filters_must_be_array" CHECK (("jsonb_typeof"("filters") = 'array'::"text"))
);

ALTER TABLE "public"."utm_segments" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."visitor_events" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "visitor_id" "uuid" NOT NULL,
    "site_id" "uuid" NOT NULL,
    "event_type" "text" NOT NULL,
    "event_category" "text",
    "page_url" "text",
    "element_selector" "text",
    "session_type" "text" NOT NULL,
    "session_id" "uuid",
    "metadata" "jsonb" DEFAULT '{}'::"jsonb",
    "occurred_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."visitor_events" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."visitor_segment_definitions" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid",
    "segment_name" "text" NOT NULL,
    "segment_key" "text" NOT NULL,
    "description" "text",
    "rules" "jsonb" NOT NULL,
    "priority" integer DEFAULT 0,
    "is_active" boolean DEFAULT true,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

ALTER TABLE "public"."visitor_segment_definitions" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."visitor_session_links" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "visitor_id" "uuid" NOT NULL,
    "site_id" "uuid" NOT NULL,
    "session_type" "text" NOT NULL,
    "human_session_id" "uuid",
    "ai_agent_session_id" "uuid",
    "started_at" timestamp with time zone NOT NULL,
    "ended_at" timestamp with time zone,
    "duration_seconds" integer DEFAULT 0,
    "pageviews" integer DEFAULT 0,
    "events" integer DEFAULT 0,
    "had_conversion" boolean DEFAULT false,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "visitor_session_links_check" CHECK (((("session_type" = 'human'::"text") AND ("human_session_id" IS NOT NULL) AND ("ai_agent_session_id" IS NULL)) OR (("session_type" = 'ai_agent'::"text") AND ("ai_agent_session_id" IS NOT NULL) AND ("human_session_id" IS NULL))))
);

ALTER TABLE "public"."visitor_session_links" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."waitlist" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "email" "text" NOT NULL,
    "name" "text",
    "company" "text",
    "phone" "text",
    "message" "text",
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "reviewed_at" timestamp with time zone,
    "reviewed_by" "uuid",
    "notes" "text",
    CONSTRAINT "waitlist_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'approved'::"text", 'rejected'::"text"])))
);

ALTER TABLE "public"."waitlist" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."web_vitals" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid",
    "session_id" "uuid",
    "lcp" numeric(10,2),
    "fid" numeric(10,2),
    "cls" numeric(10,2),
    "fcp" numeric(10,2),
    "ttfb" numeric(10,2),
    "page_url" "text",
    "device_type" character varying(20),
    "measured_at" timestamp with time zone DEFAULT "now"(),
    "inp" numeric(10,2),
    "connection_type" character varying(20)
);

ALTER TABLE "public"."web_vitals" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."web_vitals_aggregates" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "site_id" "uuid",
    "date" "date",
    "avg_lcp" numeric(10,2),
    "avg_fid" numeric(10,2),
    "avg_cls" numeric(10,2),
    "avg_fcp" numeric(10,2),
    "avg_ttfb" numeric(10,2),
    "performance_score" integer,
    "seo_score" integer,
    "updated_at" timestamp with time zone DEFAULT "now"(),
    "avg_inp" numeric(10,2),
    "p75_inp" numeric(10,2)
);

ALTER TABLE "public"."web_vitals_aggregates" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."webhook_deliveries" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "channel_id" "uuid" NOT NULL,
    "site_id" "uuid" NOT NULL,
    "event_type" "text" NOT NULL,
    "payload" "jsonb" DEFAULT '{}'::"jsonb" NOT NULL,
    "status" "text" DEFAULT 'pending'::"text" NOT NULL,
    "http_status" integer,
    "attempt_count" integer DEFAULT 1 NOT NULL,
    "response_body" "text",
    "delivered_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "webhook_deliveries_status_check" CHECK (("status" = ANY (ARRAY['pending'::"text", 'success'::"text", 'failed'::"text"])))
);

ALTER TABLE "public"."webhook_deliveries" OWNER TO "postgres";

CREATE TABLE IF NOT EXISTS "public"."white_label_settings" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "company_id" "uuid",
    "primary_color" character varying(7),
    "secondary_color" character varying(7),
    "logo_url" "text",
    "favicon_url" "text",
    "company_name" "text",
    "custom_domain" "text",
    "custom_domain_verified" boolean DEFAULT false,
    "show_cortiq_branding" boolean DEFAULT false,
    "custom_footer_text" "text",
    "updated_at" timestamp with time zone DEFAULT "now"()
);

ALTER TABLE "public"."white_label_settings" OWNER TO "postgres";

ALTER TABLE ONLY "public"."api_key_usage" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."api_key_usage_id_seq"'::"regclass");

ALTER TABLE ONLY "public"."content_interactions" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."content_interactions_id_seq"'::"regclass");

ALTER TABLE ONLY "public"."cookie_definitions" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."cookie_definitions_id_seq"'::"regclass");

ALTER TABLE ONLY "public"."event_queue" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."event_queue_id_seq"'::"regclass");

ALTER TABLE ONLY "public"."session_recording_events" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."session_recording_events_id_seq"'::"regclass");

ALTER TABLE ONLY "public"."ab_test_assignments"
    ADD CONSTRAINT "ab_test_assignments_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."ab_test_results"
    ADD CONSTRAINT "ab_test_results_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."ab_test_variants"
    ADD CONSTRAINT "ab_test_variants_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."ab_tests"
    ADD CONSTRAINT "ab_tests_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."agent_activity_log"
    ADD CONSTRAINT "agent_activity_log_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."agent_definitions"
    ADD CONSTRAINT "agent_definitions_company_id_agent_name_key" UNIQUE ("company_id", "agent_name");

ALTER TABLE ONLY "public"."agent_definitions"
    ADD CONSTRAINT "agent_definitions_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."agent_hourly_stats"
    ADD CONSTRAINT "agent_hourly_stats_pkey" PRIMARY KEY ("company_id", "hour", "agent_name", "model");

ALTER TABLE ONLY "public"."agent_macros"
    ADD CONSTRAINT "agent_macros_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."agent_macros"
    ADD CONSTRAINT "agent_macros_site_id_name_key" UNIQUE ("site_id", "name");

ALTER TABLE ONLY "public"."agent_model_pricing"
    ADD CONSTRAINT "agent_model_pricing_pkey" PRIMARY KEY ("model_id");

ALTER TABLE ONLY "public"."agent_registry"
    ADD CONSTRAINT "agent_registry_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."agent_runs"
    ADD CONSTRAINT "agent_runs_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."agent_spans"
    ADD CONSTRAINT "agent_spans_company_id_trace_id_span_id_key" UNIQUE ("company_id", "trace_id", "span_id");

ALTER TABLE ONLY "public"."agent_spans"
    ADD CONSTRAINT "agent_spans_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."aggregate_conversions_daily"
    ADD CONSTRAINT "aggregate_conversions_daily_pkey" PRIMARY KEY ("site_id", "day", "goal_id", "referrer_domain", "utm_source", "utm_medium", "utm_campaign");

ALTER TABLE ONLY "public"."aggregate_countries_daily"
    ADD CONSTRAINT "aggregate_countries_daily_pkey" PRIMARY KEY ("site_id", "day", "country");

ALTER TABLE ONLY "public"."aggregate_filtered_daily"
    ADD CONSTRAINT "aggregate_filtered_daily_pkey" PRIMARY KEY ("site_id", "day", "reason");

ALTER TABLE ONLY "public"."aggregate_goal_countries_daily"
    ADD CONSTRAINT "aggregate_goal_countries_daily_pkey" PRIMARY KEY ("site_id", "day", "country", "goal_id");

ALTER TABLE ONLY "public"."aggregate_pages_daily"
    ADD CONSTRAINT "aggregate_pages_daily_pkey" PRIMARY KEY ("site_id", "day", "path");

ALTER TABLE ONLY "public"."aggregate_salts"
    ADD CONSTRAINT "aggregate_salts_pkey" PRIMARY KEY ("day");

ALTER TABLE ONLY "public"."aggregate_sources_daily"
    ADD CONSTRAINT "aggregate_sources_daily_pkey" PRIMARY KEY ("site_id", "day", "referrer_domain", "utm_source", "utm_medium", "utm_campaign", "device");

ALTER TABLE ONLY "public"."aggregate_visitors"
    ADD CONSTRAINT "aggregate_visitors_pkey" PRIMARY KEY ("site_id", "day", "visitor_hash");

ALTER TABLE ONLY "public"."ai_agent_journey_steps"
    ADD CONSTRAINT "ai_agent_journey_steps_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."ai_agent_sessions"
    ADD CONSTRAINT "ai_agent_sessions_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."ai_bot_analysis"
    ADD CONSTRAINT "ai_bot_analysis_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."ai_bot_probe_signals"
    ADD CONSTRAINT "ai_bot_probe_signals_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."ai_bot_traffic"
    ADD CONSTRAINT "ai_bot_traffic_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."ai_conversion_goals"
    ADD CONSTRAINT "ai_conversion_goals_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."ai_search_traffic"
    ADD CONSTRAINT "ai_search_traffic_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."ai_usage"
    ADD CONSTRAINT "ai_usage_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."alert_email_status"
    ADD CONSTRAINT "alert_email_status_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."analytics_summary"
    ADD CONSTRAINT "analytics_summary_company_id_content_id_platform_date_key" UNIQUE ("company_id", "content_id", "platform", "date");

ALTER TABLE ONLY "public"."analytics_summary"
    ADD CONSTRAINT "analytics_summary_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."api_key_usage"
    ADD CONSTRAINT "api_key_usage_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."api_keys"
    ADD CONSTRAINT "api_keys_key_hash_key" UNIQUE ("key_hash");

ALTER TABLE ONLY "public"."api_keys"
    ADD CONSTRAINT "api_keys_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."behavioral_alerts"
    ADD CONSTRAINT "behavioral_alerts_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."behavioral_incidents"
    ADD CONSTRAINT "behavioral_incidents_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."bot_catalog"
    ADD CONSTRAINT "bot_catalog_name_key" UNIQUE ("name");

ALTER TABLE ONLY "public"."bot_catalog"
    ADD CONSTRAINT "bot_catalog_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."bot_detections"
    ADD CONSTRAINT "bot_detections_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."bot_hourly_stats"
    ADD CONSTRAINT "bot_hourly_stats_pkey" PRIMARY KEY ("company_id", "hour", "bot_name");

ALTER TABLE ONLY "public"."campaign_performance"
    ADD CONSTRAINT "campaign_performance_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."campaign_performance"
    ADD CONSTRAINT "campaign_performance_site_id_utm_source_utm_medium_utm_camp_key" UNIQUE ("site_id", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "date");

ALTER TABLE ONLY "public"."canary_hits"
    ADD CONSTRAINT "canary_hits_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."cloudflare_analytics"
    ADD CONSTRAINT "cloudflare_analytics_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."cloudflare_analytics"
    ADD CONSTRAINT "cloudflare_analytics_site_id_day_key" UNIQUE ("site_id", "day");

ALTER TABLE ONLY "public"."cloudflare_traffic"
    ADD CONSTRAINT "cloudflare_traffic_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."cohort_members"
    ADD CONSTRAINT "cohort_members_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."cohort_retention"
    ADD CONSTRAINT "cohort_retention_cohort_id_week_key" UNIQUE ("cohort_id", "week");

ALTER TABLE ONLY "public"."cohort_retention"
    ADD CONSTRAINT "cohort_retention_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."cohorts"
    ADD CONSTRAINT "cohorts_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."cohorts"
    ADD CONSTRAINT "cohorts_site_id_name_key" UNIQUE ("site_id", "name");

ALTER TABLE ONLY "public"."companies"
    ADD CONSTRAINT "companies_api_key_key" UNIQUE ("api_key");

ALTER TABLE ONLY "public"."companies"
    ADD CONSTRAINT "companies_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."company_integrations"
    ADD CONSTRAINT "company_integrations_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."company_integrations"
    ADD CONSTRAINT "company_integrations_unique" UNIQUE ("company_id", "integration_type");

ALTER TABLE ONLY "public"."company_secrets"
    ADD CONSTRAINT "company_secrets_pkey" PRIMARY KEY ("company_id");

ALTER TABLE ONLY "public"."consent_validations"
    ADD CONSTRAINT "consent_validations_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."content_elements"
    ADD CONSTRAINT "content_elements_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."content_elements"
    ADD CONSTRAINT "content_elements_site_id_element_id_page_url_key" UNIQUE ("site_id", "element_id", "page_url");

ALTER TABLE ONLY "public"."content_heatmap_points"
    ADD CONSTRAINT "content_heatmap_points_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."content_heatmap_points"
    ADD CONSTRAINT "content_heatmap_points_site_id_page_url_interaction_type_da_key" UNIQUE ("site_id", "page_url", "interaction_type", "date", "x_coordinate", "y_coordinate");

ALTER TABLE ONLY "public"."content_interactions"
    ADD CONSTRAINT "content_interactions_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."content_performance"
    ADD CONSTRAINT "content_performance_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."content_performance"
    ADD CONSTRAINT "content_performance_site_id_content_id_date_key" UNIQUE ("site_id", "content_id", "date");

ALTER TABLE ONLY "public"."content_recommendations"
    ADD CONSTRAINT "content_recommendations_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."content_recommendations"
    ADD CONSTRAINT "content_recommendations_site_id_recommendation_id_date_key" UNIQUE ("site_id", "recommendation_id", "date");

ALTER TABLE ONLY "public"."conversion_alerts"
    ADD CONSTRAINT "conversion_alerts_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."conversion_events"
    ADD CONSTRAINT "conversion_events_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."conversion_reported_channel"
    ADD CONSTRAINT "conversion_reported_channel_pkey" PRIMARY KEY ("conversion_id");

ALTER TABLE ONLY "public"."cookie_consents"
    ADD CONSTRAINT "cookie_consents_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."cookie_definitions"
    ADD CONSTRAINT "cookie_definitions_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."credential_audit"
    ADD CONSTRAINT "credential_audit_key_name_key" UNIQUE ("key_name");

ALTER TABLE ONLY "public"."credential_audit"
    ADD CONSTRAINT "credential_audit_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."csp_reports"
    ADD CONSTRAINT "csp_reports_pkey" PRIMARY KEY ("day", "document_path", "directive", "blocked", "source", "disposition");

ALTER TABLE ONLY "public"."custom_dimensions"
    ADD CONSTRAINT "custom_dimensions_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."custom_dimensions"
    ADD CONSTRAINT "custom_dimensions_site_id_key_key" UNIQUE ("site_id", "key");

ALTER TABLE ONLY "public"."custom_reports"
    ADD CONSTRAINT "custom_reports_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."daily_site_stats"
    ADD CONSTRAINT "daily_site_stats_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."daily_site_stats"
    ADD CONSTRAINT "daily_site_stats_site_id_date_key" UNIQUE ("site_id", "date");

ALTER TABLE ONLY "public"."dashboard_insights"
    ADD CONSTRAINT "dashboard_insights_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."dashboard_saved_filters"
    ADD CONSTRAINT "dashboard_saved_filters_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."data_requests"
    ADD CONSTRAINT "data_requests_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."detected_cookies"
    ADD CONSTRAINT "detected_cookies_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."detected_cookies"
    ADD CONSTRAINT "detected_cookies_site_id_cookie_name_cookie_domain_key" UNIQUE ("site_id", "cookie_name", "cookie_domain");

ALTER TABLE ONLY "public"."detected_scripts"
    ADD CONSTRAINT "detected_scripts_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."detected_scripts"
    ADD CONSTRAINT "detected_scripts_site_id_script_name_script_url_key" UNIQUE ("site_id", "script_name", "script_url");

ALTER TABLE ONLY "public"."ecommerce_events"
    ADD CONSTRAINT "ecommerce_events_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."event_debug_log"
    ADD CONSTRAINT "event_debug_log_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."event_queue"
    ADD CONSTRAINT "event_queue_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."export_jobs"
    ADD CONSTRAINT "export_jobs_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."form_analytics"
    ADD CONSTRAINT "form_analytics_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."form_field_analytics"
    ADD CONSTRAINT "form_field_analytics_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."form_field_interactions"
    ADD CONSTRAINT "form_field_interactions_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."form_registry"
    ADD CONSTRAINT "form_registry_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."form_registry"
    ADD CONSTRAINT "form_registry_site_id_form_guid_key" UNIQUE ("site_id", "form_guid");

ALTER TABLE ONLY "public"."form_sessions"
    ADD CONSTRAINT "form_sessions_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."funnel_analytics"
    ADD CONSTRAINT "funnel_analytics_funnel_id_step_index_date_key" UNIQUE ("funnel_id", "step_index", "date");

ALTER TABLE ONLY "public"."funnel_analytics"
    ADD CONSTRAINT "funnel_analytics_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."funnels"
    ADD CONSTRAINT "funnels_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."ga_property_changes"
    ADD CONSTRAINT "ga_property_changes_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."gdpr_settings"
    ADD CONSTRAINT "gdpr_settings_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."gdpr_settings"
    ADD CONSTRAINT "gdpr_settings_site_id_key" UNIQUE ("site_id");

ALTER TABLE ONLY "public"."geo_audits"
    ADD CONSTRAINT "geo_audits_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."geoheatmap_density"
    ADD CONSTRAINT "geoheatmap_density_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."geoheatmap_density"
    ADD CONSTRAINT "geoheatmap_density_site_id_latitude_longitude_date_hour_key" UNIQUE ("site_id", "latitude", "longitude", "date", "hour");

ALTER TABLE ONLY "public"."geolocation_aggregates"
    ADD CONSTRAINT "geolocation_aggregates_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."geolocation_aggregates"
    ADD CONSTRAINT "geolocation_aggregates_site_id_country_code_region_code_cit_key" UNIQUE ("site_id", "country_code", "region_code", "city_name", "date");

ALTER TABLE ONLY "public"."geolocation_clusters"
    ADD CONSTRAINT "geolocation_clusters_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."geolocation_clusters"
    ADD CONSTRAINT "geolocation_clusters_site_id_zoom_level_latitude_longitude__key" UNIQUE ("site_id", "zoom_level", "latitude", "longitude", "date");

ALTER TABLE ONLY "public"."geolocation_hierarchy"
    ADD CONSTRAINT "geolocation_hierarchy_country_code_region_code_city_name_le_key" UNIQUE ("country_code", "region_code", "city_name", "level");

ALTER TABLE ONLY "public"."geolocation_hierarchy"
    ADD CONSTRAINT "geolocation_hierarchy_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."google_ads_connections"
    ADD CONSTRAINT "google_ads_connections_pkey" PRIMARY KEY ("site_id");

ALTER TABLE ONLY "public"."google_ads_tokens"
    ADD CONSTRAINT "google_ads_tokens_pkey" PRIMARY KEY ("site_id");

ALTER TABLE ONLY "public"."gsc_ai_data"
    ADD CONSTRAINT "gsc_ai_data_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."gsc_ai_data"
    ADD CONSTRAINT "gsc_ai_data_site_id_period_start_period_end_search_type_dim_key" UNIQUE ("site_id", "period_start", "period_end", "search_type", "dimension", "value");

ALTER TABLE ONLY "public"."gsc_data"
    ADD CONSTRAINT "gsc_data_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."gsc_data"
    ADD CONSTRAINT "gsc_data_site_id_period_start_period_end_dimension_value_key" UNIQUE ("site_id", "period_start", "period_end", "dimension", "value");

ALTER TABLE ONLY "public"."gtm_audit_stats_daily"
    ADD CONSTRAINT "gtm_audit_stats_daily_pkey" PRIMARY KEY ("day", "key");

ALTER TABLE ONLY "public"."heatmap_data"
    ADD CONSTRAINT "heatmap_data_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."heatmap_data"
    ADD CONSTRAINT "heatmap_data_unique_location" UNIQUE ("site_id", "url", "device_type", "x_coordinate", "y_coordinate", "interaction_type", "date");

ALTER TABLE ONLY "public"."ip_segments"
    ADD CONSTRAINT "ip_segments_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."jurisdiction_decisions_daily"
    ADD CONSTRAINT "jurisdiction_decisions_daily_pkey" PRIMARY KEY ("site_id", "day", "fn", "purpose", "country", "rule_id", "outcome", "reason", "evidence", "enforced");

ALTER TABLE ONLY "public"."jurisdiction_exceptions"
    ADD CONSTRAINT "jurisdiction_exceptions_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."jurisdiction_test_sites"
    ADD CONSTRAINT "jurisdiction_test_sites_pkey" PRIMARY KEY ("site_id");

ALTER TABLE ONLY "public"."kpi_ai_insights"
    ADD CONSTRAINT "kpi_ai_insights_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."kpi_comments"
    ADD CONSTRAINT "kpi_comments_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."leads"
    ADD CONSTRAINT "leads_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."link_click_counts"
    ADD CONSTRAINT "link_click_counts_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."navigation_analytics"
    ADD CONSTRAINT "navigation_analytics_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."navigation_menus"
    ADD CONSTRAINT "navigation_menus_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."notification_channels"
    ADD CONSTRAINT "notification_channels_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."organization_members"
    ADD CONSTRAINT "organization_members_organization_id_user_id_key" UNIQUE ("organization_id", "user_id");

ALTER TABLE ONLY "public"."organization_members"
    ADD CONSTRAINT "organization_members_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."organizations"
    ADD CONSTRAINT "organizations_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."organizations"
    ADD CONSTRAINT "organizations_slug_key" UNIQUE ("slug");

ALTER TABLE ONLY "public"."page_views"
    ADD CONSTRAINT "page_views_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."pipeline_alerts"
    ADD CONSTRAINT "pipeline_alerts_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."policy_confirmations"
    ADD CONSTRAINT "policy_confirmations_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."rate_limit_buckets"
    ADD CONSTRAINT "rate_limit_buckets_pkey" PRIMARY KEY ("key", "window_start");

ALTER TABLE ONLY "public"."remarketing_settings"
    ADD CONSTRAINT "remarketing_settings_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."remarketing_settings"
    ADD CONSTRAINT "remarketing_settings_site_id_key" UNIQUE ("site_id");

ALTER TABLE ONLY "public"."saml_configurations"
    ADD CONSTRAINT "saml_configurations_company_id_key" UNIQUE ("company_id");

ALTER TABLE ONLY "public"."saml_configurations"
    ADD CONSTRAINT "saml_configurations_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."saml_sessions"
    ADD CONSTRAINT "saml_sessions_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."scheduled_reports"
    ADD CONSTRAINT "scheduled_reports_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."scroll_depth"
    ADD CONSTRAINT "scroll_depth_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."security_audit_log"
    ADD CONSTRAINT "security_audit_log_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."segment_members"
    ADD CONSTRAINT "segment_members_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."segment_performance"
    ADD CONSTRAINT "segment_performance_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."segment_performance"
    ADD CONSTRAINT "segment_performance_segment_id_date_key" UNIQUE ("segment_id", "date");

ALTER TABLE ONLY "public"."segments"
    ADD CONSTRAINT "segments_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."segments"
    ADD CONSTRAINT "segments_site_id_name_key" UNIQUE ("site_id", "name");

ALTER TABLE ONLY "public"."sentrisk_proposals"
    ADD CONSTRAINT "sentrisk_proposals_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."server_log_analytics"
    ADD CONSTRAINT "server_log_analytics_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."server_log_analytics"
    ADD CONSTRAINT "server_log_analytics_site_id_date_url_device_type_browser_c_key" UNIQUE ("site_id", "date", "url", "device_type", "browser", "country_code", "referrer_domain");

ALTER TABLE ONLY "public"."server_log_imports"
    ADD CONSTRAINT "server_log_imports_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."session_recording_events"
    ADD CONSTRAINT "session_recording_events_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."session_recording_settings"
    ADD CONSTRAINT "session_recording_settings_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."session_recording_settings"
    ADD CONSTRAINT "session_recording_settings_site_id_key" UNIQUE ("site_id");

ALTER TABLE ONLY "public"."session_recordings"
    ADD CONSTRAINT "session_recordings_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."site_google_credentials"
    ADD CONSTRAINT "site_google_credentials_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."site_google_credentials"
    ADD CONSTRAINT "site_google_credentials_site_id_property_url_key" UNIQUE ("site_id", "property_url");

ALTER TABLE ONLY "public"."site_integrations"
    ADD CONSTRAINT "site_integrations_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."site_integrations"
    ADD CONSTRAINT "site_integrations_site_id_integration_type_key" UNIQUE ("site_id", "integration_type");

ALTER TABLE ONLY "public"."site_jurisdiction_tighten"
    ADD CONSTRAINT "site_jurisdiction_tighten_pkey" PRIMARY KEY ("site_id", "purpose");

ALTER TABLE ONLY "public"."site_legal_profile_log"
    ADD CONSTRAINT "site_legal_profile_log_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."site_legal_profiles"
    ADD CONSTRAINT "site_legal_profiles_pkey" PRIMARY KEY ("site_id");

ALTER TABLE ONLY "public"."site_uptime"
    ADD CONSTRAINT "site_uptime_pkey" PRIMARY KEY ("site_id");

ALTER TABLE ONLY "public"."sites"
    ADD CONSTRAINT "sites_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."sites"
    ADD CONSTRAINT "sites_tracking_id_key" UNIQUE ("tracking_id");

ALTER TABLE ONLY "public"."subscribers"
    ADD CONSTRAINT "subscribers_email_key" UNIQUE ("email");

ALTER TABLE ONLY "public"."subscribers"
    ADD CONSTRAINT "subscribers_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."tag_audit_log"
    ADD CONSTRAINT "tag_audit_log_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."tag_data_layer"
    ADD CONSTRAINT "tag_data_layer_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."tag_data_layer"
    ADD CONSTRAINT "tag_data_layer_site_id_variable_name_key" UNIQUE ("site_id", "variable_name");

ALTER TABLE ONLY "public"."tag_firing_rules"
    ADD CONSTRAINT "tag_firing_rules_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."tag_firing_rules"
    ADD CONSTRAINT "tag_firing_rules_tag_id_rule_name_key" UNIQUE ("tag_id", "rule_name");

ALTER TABLE ONLY "public"."tag_publications"
    ADD CONSTRAINT "tag_publications_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."tag_templates"
    ADD CONSTRAINT "tag_templates_name_key" UNIQUE ("name");

ALTER TABLE ONLY "public"."tag_templates"
    ADD CONSTRAINT "tag_templates_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."tag_test_results"
    ADD CONSTRAINT "tag_test_results_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."tag_versions"
    ADD CONSTRAINT "tag_versions_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."tag_versions"
    ADD CONSTRAINT "tag_versions_tag_id_version_key" UNIQUE ("tag_id", "version");

ALTER TABLE ONLY "public"."tags"
    ADD CONSTRAINT "tags_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."tags"
    ADD CONSTRAINT "tags_site_id_name_key" UNIQUE ("site_id", "name");

ALTER TABLE ONLY "public"."tracking_check_findings"
    ADD CONSTRAINT "tracking_check_findings_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."tracking_check_observations"
    ADD CONSTRAINT "tracking_check_observations_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."tracking_check_observations"
    ADD CONSTRAINT "tracking_check_observations_task_id_key" UNIQUE ("task_id");

ALTER TABLE ONLY "public"."tracking_check_runs"
    ADD CONSTRAINT "tracking_check_runs_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."tracking_check_runs"
    ADD CONSTRAINT "tracking_check_runs_share_token_key" UNIQUE ("share_token");

ALTER TABLE ONLY "public"."tracking_check_schedules"
    ADD CONSTRAINT "tracking_check_schedules_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."tracking_check_tasks"
    ADD CONSTRAINT "tracking_check_tasks_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."tracking_events"
    ADD CONSTRAINT "tracking_events_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."tracking_sessions"
    ADD CONSTRAINT "tracking_sessions_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."unified_visitors"
    ADD CONSTRAINT "unified_visitors_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."unified_visitors"
    ADD CONSTRAINT "unified_visitors_site_id_visitor_fingerprint_key" UNIQUE ("site_id", "visitor_fingerprint");

ALTER TABLE ONLY "public"."uptime_alerts"
    ADD CONSTRAINT "uptime_alerts_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."user_identities"
    ADD CONSTRAINT "user_identities_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."user_identities"
    ADD CONSTRAINT "user_identities_site_id_user_hash_key" UNIQUE ("site_id", "user_hash");

ALTER TABLE ONLY "public"."user_interactions"
    ADD CONSTRAINT "user_interactions_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."user_preferences"
    ADD CONSTRAINT "user_preferences_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."user_preferences"
    ADD CONSTRAINT "user_preferences_user_id_key" UNIQUE ("user_id");

ALTER TABLE ONLY "public"."user_roles"
    ADD CONSTRAINT "user_roles_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."user_roles"
    ADD CONSTRAINT "user_roles_user_id_role_key" UNIQUE ("user_id", "role");

ALTER TABLE ONLY "public"."utm_segments"
    ADD CONSTRAINT "utm_segments_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."visitor_events"
    ADD CONSTRAINT "visitor_events_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."visitor_segment_definitions"
    ADD CONSTRAINT "visitor_segment_definitions_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."visitor_segment_definitions"
    ADD CONSTRAINT "visitor_segment_definitions_site_id_segment_key_key" UNIQUE ("site_id", "segment_key");

ALTER TABLE ONLY "public"."visitor_session_links"
    ADD CONSTRAINT "visitor_session_links_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."waitlist"
    ADD CONSTRAINT "waitlist_email_key" UNIQUE ("email");

ALTER TABLE ONLY "public"."waitlist"
    ADD CONSTRAINT "waitlist_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."web_vitals_aggregates"
    ADD CONSTRAINT "web_vitals_aggregates_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."web_vitals_aggregates"
    ADD CONSTRAINT "web_vitals_aggregates_site_id_date_key" UNIQUE ("site_id", "date");

ALTER TABLE ONLY "public"."web_vitals"
    ADD CONSTRAINT "web_vitals_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."webhook_deliveries"
    ADD CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."white_label_settings"
    ADD CONSTRAINT "white_label_settings_company_id_key" UNIQUE ("company_id");

ALTER TABLE ONLY "public"."white_label_settings"
    ADD CONSTRAINT "white_label_settings_pkey" PRIMARY KEY ("id");

CREATE INDEX "agent_hourly_stats_company_hour_idx" ON "public"."agent_hourly_stats" USING "btree" ("company_id", "hour" DESC);

CREATE INDEX "agent_runs_site_idx" ON "public"."agent_runs" USING "btree" ("site_id", "started_at" DESC);

CREATE INDEX "agent_spans_company_agent_idx" ON "public"."agent_spans" USING "btree" ("company_id", "gen_ai_agent_name", "start_time" DESC);

CREATE INDEX "agent_spans_company_time_idx" ON "public"."agent_spans" USING "btree" ("company_id", "start_time" DESC);

CREATE INDEX "agent_spans_trace_idx" ON "public"."agent_spans" USING "btree" ("company_id", "trace_id");

CREATE INDEX "agent_spans_web_session_idx" ON "public"."agent_spans" USING "btree" ("company_id", "web_session_id") WHERE ("web_session_id" IS NOT NULL);

CREATE INDEX "aggregate_visitors_burst_idx" ON "public"."aggregate_visitors" USING "btree" ("site_id", "entry_path", "visit_started_at");

CREATE INDEX "ai_bot_traffic_site_source_detected_idx" ON "public"."ai_bot_traffic" USING "btree" ("site_id", "source", "detected_at" DESC);

CREATE INDEX "bot_catalog_active_idx" ON "public"."bot_catalog" USING "btree" ("is_active") WHERE ("is_active" = true);

CREATE INDEX "bot_detections_company_category_idx" ON "public"."bot_detections" USING "btree" ("company_id", "bot_category", "detected_at" DESC);

CREATE INDEX "bot_detections_company_time_idx" ON "public"."bot_detections" USING "btree" ("company_id", "detected_at" DESC);

CREATE INDEX "bot_hourly_stats_company_hour_idx" ON "public"."bot_hourly_stats" USING "btree" ("company_id", "hour" DESC);

CREATE INDEX "canary_hits_site_time_idx" ON "public"."canary_hits" USING "btree" ("site_id", "detected_at" DESC);

CREATE INDEX "canary_hits_token_idx" ON "public"."canary_hits" USING "btree" ("token");

CREATE INDEX "cloudflare_traffic_site_created_idx" ON "public"."cloudflare_traffic" USING "btree" ("site_id", "created_at" DESC);

CREATE INDEX "cloudflare_traffic_visitor_type_idx" ON "public"."cloudflare_traffic" USING "btree" ("site_id", "visitor_type");

CREATE UNIQUE INDEX "conversion_alerts_one_open" ON "public"."conversion_alerts" USING "btree" ("site_id", "kind", "subject") WHERE ("resolved_at" IS NULL);

CREATE INDEX "conversion_events_gclid_idx" ON "public"."conversion_events" USING "btree" ("gclid") WHERE ("gclid" IS NOT NULL);

CREATE INDEX "conversion_events_hashed_email_idx" ON "public"."conversion_events" USING "btree" ("hashed_email") WHERE ("hashed_email" IS NOT NULL);

CREATE INDEX "conversion_events_site_upload_idx" ON "public"."conversion_events" USING "btree" ("site_id", "upload_status") WHERE ("upload_status" = ANY (ARRAY['pending'::"text", 'uploading'::"text", 'failed'::"text"]));

CREATE INDEX "conversion_events_upload_status_idx" ON "public"."conversion_events" USING "btree" ("upload_status");

CREATE INDEX "conversion_reported_channel_site_idx" ON "public"."conversion_reported_channel" USING "btree" ("site_id");

CREATE INDEX "form_registry_form_type_idx" ON "public"."form_registry" USING "btree" ("form_type");

CREATE INDEX "form_registry_site_id_idx" ON "public"."form_registry" USING "btree" ("site_id");

CREATE INDEX "gsc_ai_data_site_dim_idx" ON "public"."gsc_ai_data" USING "btree" ("site_id", "dimension", "period_end" DESC);

CREATE INDEX "gsc_ai_data_site_type_idx" ON "public"."gsc_ai_data" USING "btree" ("site_id", "search_type", "period_end" DESC);

CREATE INDEX "idx_ab_test_assignments_session_id" ON "public"."ab_test_assignments" USING "btree" ("session_id");

CREATE INDEX "idx_ab_test_assignments_test_id" ON "public"."ab_test_assignments" USING "btree" ("test_id");

CREATE INDEX "idx_ab_test_results_date" ON "public"."ab_test_results" USING "btree" ("date");

CREATE INDEX "idx_ab_test_results_test_id" ON "public"."ab_test_results" USING "btree" ("test_id");

CREATE INDEX "idx_ab_test_variants_test_id" ON "public"."ab_test_variants" USING "btree" ("test_id");

CREATE INDEX "idx_ab_tests_site_id" ON "public"."ab_tests" USING "btree" ("site_id");

CREATE INDEX "idx_agent_activity_log_agent_id" ON "public"."agent_activity_log" USING "btree" ("agent_id");

CREATE INDEX "idx_agent_activity_log_created_at" ON "public"."agent_activity_log" USING "btree" ("created_at" DESC);

CREATE INDEX "idx_agent_activity_log_site_id" ON "public"."agent_activity_log" USING "btree" ("site_id");

CREATE INDEX "idx_agent_macros_active" ON "public"."agent_macros" USING "btree" ("site_id", "is_active") WHERE ("is_active" = true);

CREATE INDEX "idx_agent_macros_site_id" ON "public"."agent_macros" USING "btree" ("site_id");

CREATE INDEX "idx_agent_registry_org" ON "public"."agent_registry" USING "btree" ("organization_id");

CREATE INDEX "idx_agent_registry_site_id" ON "public"."agent_registry" USING "btree" ("site_id");

CREATE INDEX "idx_ai_agent_journey_steps_page_type" ON "public"."ai_agent_journey_steps" USING "btree" ("page_type");

CREATE INDEX "idx_ai_agent_journey_steps_session_id" ON "public"."ai_agent_journey_steps" USING "btree" ("session_id");

CREATE INDEX "idx_ai_agent_journey_steps_site_id" ON "public"."ai_agent_journey_steps" USING "btree" ("site_id");

CREATE INDEX "idx_ai_agent_sessions_bot_type" ON "public"."ai_agent_sessions" USING "btree" ("bot_type");

CREATE INDEX "idx_ai_agent_sessions_reached_conversion" ON "public"."ai_agent_sessions" USING "btree" ("reached_conversion");

CREATE INDEX "idx_ai_agent_sessions_site_id" ON "public"."ai_agent_sessions" USING "btree" ("site_id");

CREATE INDEX "idx_ai_agent_sessions_started_at" ON "public"."ai_agent_sessions" USING "btree" ("started_at");

CREATE INDEX "idx_ai_bot_analysis_created_at" ON "public"."ai_bot_analysis" USING "btree" ("created_at" DESC);

CREATE INDEX "idx_ai_bot_analysis_site_id" ON "public"."ai_bot_analysis" USING "btree" ("site_id");

CREATE INDEX "idx_ai_bot_probe_signals_site_id" ON "public"."ai_bot_probe_signals" USING "btree" ("site_id");

CREATE INDEX "idx_ai_bot_traffic_bot_category" ON "public"."ai_bot_traffic" USING "btree" ("site_id", "bot_category");

CREATE INDEX "idx_ai_bot_traffic_bot_type" ON "public"."ai_bot_traffic" USING "btree" ("bot_type");

CREATE INDEX "idx_ai_bot_traffic_detected_at" ON "public"."ai_bot_traffic" USING "btree" ("detected_at");

CREATE INDEX "idx_ai_bot_traffic_markdown" ON "public"."ai_bot_traffic" USING "btree" ("site_id", "requests_markdown_format") WHERE ("requests_markdown_format" = true);

CREATE INDEX "idx_ai_bot_traffic_site_detected" ON "public"."ai_bot_traffic" USING "btree" ("site_id", "detected_at" DESC);

CREATE INDEX "idx_ai_bot_traffic_site_id" ON "public"."ai_bot_traffic" USING "btree" ("site_id");

CREATE INDEX "idx_ai_bot_traffic_site_session" ON "public"."ai_bot_traffic" USING "btree" ("site_id", "session_id");

CREATE INDEX "idx_ai_conversion_goals_site_id" ON "public"."ai_conversion_goals" USING "btree" ("site_id");

CREATE INDEX "idx_ai_search_traffic_ai_platform" ON "public"."ai_search_traffic" USING "btree" ("ai_platform");

CREATE INDEX "idx_ai_search_traffic_landed_at" ON "public"."ai_search_traffic" USING "btree" ("landed_at");

CREATE INDEX "idx_ai_search_traffic_session_id" ON "public"."ai_search_traffic" USING "btree" ("session_id");

CREATE INDEX "idx_ai_search_traffic_site_id" ON "public"."ai_search_traffic" USING "btree" ("site_id");

CREATE INDEX "idx_ai_usage_company_created" ON "public"."ai_usage" USING "btree" ("company_id", "created_at" DESC);

CREATE INDEX "idx_analytics_summary_company_date" ON "public"."analytics_summary" USING "btree" ("company_id", "date" DESC);

CREATE INDEX "idx_analytics_summary_content" ON "public"."analytics_summary" USING "btree" ("content_id", "date" DESC);

CREATE INDEX "idx_api_key_usage_created" ON "public"."api_key_usage" USING "btree" ("created_at" DESC);

CREATE INDEX "idx_api_key_usage_key_id_created" ON "public"."api_key_usage" USING "btree" ("api_key_id", "created_at" DESC);

CREATE INDEX "idx_api_keys_active" ON "public"."api_keys" USING "btree" ("is_active") WHERE ("is_active" = true);

CREATE INDEX "idx_api_keys_company_id" ON "public"."api_keys" USING "btree" ("company_id");

CREATE INDEX "idx_api_keys_key_hash" ON "public"."api_keys" USING "btree" ("key_hash");

CREATE INDEX "idx_api_keys_site_id" ON "public"."api_keys" USING "btree" ("site_id");

CREATE INDEX "idx_campaign_perf_site_date" ON "public"."campaign_performance" USING "btree" ("site_id", "date" DESC);

CREATE INDEX "idx_campaign_perf_source" ON "public"."campaign_performance" USING "btree" ("utm_source", "utm_medium");

CREATE INDEX "idx_cloudflare_analytics_site_day" ON "public"."cloudflare_analytics" USING "btree" ("site_id", "day" DESC);

CREATE INDEX "idx_cohort_members_cohort" ON "public"."cohort_members" USING "btree" ("cohort_id");

CREATE INDEX "idx_cohort_retention_cohort" ON "public"."cohort_retention" USING "btree" ("cohort_id");

CREATE INDEX "idx_cohorts_site" ON "public"."cohorts" USING "btree" ("site_id");

CREATE INDEX "idx_company_integrations_company" ON "public"."company_integrations" USING "btree" ("company_id");

CREATE INDEX "idx_company_integrations_status" ON "public"."company_integrations" USING "btree" ("company_id", "status");

CREATE INDEX "idx_company_integrations_type" ON "public"."company_integrations" USING "btree" ("company_id", "integration_type");

CREATE INDEX "idx_consent_validations_created_at" ON "public"."consent_validations" USING "btree" ("created_at");

CREATE INDEX "idx_content_elements_page" ON "public"."content_elements" USING "btree" ("page_url");

CREATE INDEX "idx_content_elements_site" ON "public"."content_elements" USING "btree" ("site_id");

CREATE INDEX "idx_content_interactions_content_id" ON "public"."content_interactions" USING "btree" ("content_id", "created_at" DESC);

CREATE INDEX "idx_content_interactions_site_id" ON "public"."content_interactions" USING "btree" ("site_id", "created_at" DESC);

CREATE INDEX "idx_content_interactions_site_time" ON "public"."content_interactions" USING "btree" ("site_id", "created_at" DESC);

CREATE INDEX "idx_content_interactions_type" ON "public"."content_interactions" USING "btree" ("interaction_type");

CREATE INDEX "idx_content_performance_content_id" ON "public"."content_performance" USING "btree" ("content_id", "date" DESC);

CREATE INDEX "idx_content_performance_site_date" ON "public"."content_performance" USING "btree" ("site_id", "date" DESC);

CREATE INDEX "idx_conversion_events_created_at" ON "public"."conversion_events" USING "btree" ("created_at");

CREATE INDEX "idx_conversion_events_site_created" ON "public"."conversion_events" USING "btree" ("site_id", "created_at" DESC);

CREATE INDEX "idx_conversion_events_site_gclid" ON "public"."conversion_events" USING "btree" ("site_id", "gclid") WHERE ("gclid" IS NOT NULL);

CREATE INDEX "idx_conversion_events_site_hashed_email" ON "public"."conversion_events" USING "btree" ("site_id", "hashed_email") WHERE ("hashed_email" IS NOT NULL);

CREATE INDEX "idx_conversion_events_site_id" ON "public"."conversion_events" USING "btree" ("site_id");

CREATE INDEX "idx_cookie_consents_created_at" ON "public"."cookie_consents" USING "btree" ("created_at");

CREATE INDEX "idx_cookie_consents_expires_at" ON "public"."cookie_consents" USING "btree" ("expires_at");

CREATE INDEX "idx_cookie_consents_site_created" ON "public"."cookie_consents" USING "btree" ("site_id", "created_at" DESC);

CREATE INDEX "idx_cookie_consents_site_session" ON "public"."cookie_consents" USING "btree" ("site_id", "session_id");

CREATE INDEX "idx_cookie_definitions_category" ON "public"."cookie_definitions" USING "btree" ("category_key");

CREATE INDEX "idx_cookie_definitions_name" ON "public"."cookie_definitions" USING "btree" ("cookie_name");

CREATE INDEX "idx_cookie_definitions_provider" ON "public"."cookie_definitions" USING "btree" ("provider_name");

CREATE INDEX "idx_custom_reports_company_id" ON "public"."custom_reports" USING "btree" ("company_id");

CREATE INDEX "idx_custom_reports_created_by" ON "public"."custom_reports" USING "btree" ("created_by");

CREATE INDEX "idx_custom_reports_schedule" ON "public"."custom_reports" USING "btree" ("schedule") WHERE ("schedule" IS NOT NULL);

CREATE INDEX "idx_custom_reports_site_id" ON "public"."custom_reports" USING "btree" ("site_id");

CREATE INDEX "idx_daily_stats_site_date" ON "public"."daily_site_stats" USING "btree" ("site_id", "date" DESC);

CREATE INDEX "idx_dashboard_insights_created_at" ON "public"."dashboard_insights" USING "btree" ("created_at" DESC);

CREATE INDEX "idx_dashboard_insights_priority" ON "public"."dashboard_insights" USING "btree" ("priority");

CREATE INDEX "idx_dashboard_insights_site_id" ON "public"."dashboard_insights" USING "btree" ("site_id");

CREATE INDEX "idx_dashboard_saved_filters_site" ON "public"."dashboard_saved_filters" USING "btree" ("site_id");

CREATE INDEX "idx_data_requests_created_at" ON "public"."data_requests" USING "btree" ("created_at");

CREATE INDEX "idx_ecommerce_events_created_at" ON "public"."ecommerce_events" USING "btree" ("created_at" DESC);

CREATE INDEX "idx_ecommerce_events_session_id" ON "public"."ecommerce_events" USING "btree" ("session_id");

CREATE INDEX "idx_ecommerce_events_site_id" ON "public"."ecommerce_events" USING "btree" ("site_id");

CREATE INDEX "idx_ecommerce_events_type" ON "public"."ecommerce_events" USING "btree" ("event_type");

CREATE INDEX "idx_event_debug_log_created_at" ON "public"."event_debug_log" USING "btree" ("created_at" DESC);

CREATE INDEX "idx_event_debug_log_created_at_cleanup" ON "public"."event_debug_log" USING "btree" ("created_at" DESC);

CREATE INDEX "idx_event_debug_log_site_id" ON "public"."event_debug_log" USING "btree" ("site_id");

CREATE INDEX "idx_event_queue_status" ON "public"."event_queue" USING "btree" ("status", "created_at") WHERE ("status" = ANY (ARRAY['pending'::"text", 'failed'::"text"]));

CREATE INDEX "idx_export_jobs_status" ON "public"."export_jobs" USING "btree" ("status") WHERE ("status" = ANY (ARRAY['pending'::"text", 'processing'::"text"]));

CREATE INDEX "idx_export_jobs_user_id" ON "public"."export_jobs" USING "btree" ("user_id", "created_at" DESC);

CREATE INDEX "idx_form_analytics_site_id" ON "public"."form_analytics" USING "btree" ("site_id");

CREATE INDEX "idx_form_field_analytics_site_form" ON "public"."form_field_analytics" USING "btree" ("site_id", "form_id");

CREATE INDEX "idx_form_field_interactions_session" ON "public"."form_field_interactions" USING "btree" ("session_id");

CREATE INDEX "idx_form_sessions_site_form" ON "public"."form_sessions" USING "btree" ("site_id", "form_id");

CREATE INDEX "idx_form_sessions_site_started" ON "public"."form_sessions" USING "btree" ("site_id", "started_at");

CREATE INDEX "idx_funnel_analytics_date" ON "public"."funnel_analytics" USING "btree" ("date" DESC);

CREATE INDEX "idx_funnel_analytics_funnel_id" ON "public"."funnel_analytics" USING "btree" ("funnel_id");

CREATE INDEX "idx_funnels_site_id" ON "public"."funnels" USING "btree" ("site_id");

CREATE INDEX "idx_geo_audits_site_created" ON "public"."geo_audits" USING "btree" ("site_id", "created_at" DESC);

CREATE INDEX "idx_geo_clusters_site_date" ON "public"."geolocation_clusters" USING "btree" ("site_id", "date" DESC);

CREATE INDEX "idx_geo_clusters_zoom" ON "public"."geolocation_clusters" USING "btree" ("zoom_level");

CREATE INDEX "idx_geo_hierarchy_country" ON "public"."geolocation_hierarchy" USING "btree" ("country_code");

CREATE INDEX "idx_geo_hierarchy_level" ON "public"."geolocation_hierarchy" USING "btree" ("level");

CREATE INDEX "idx_geo_hierarchy_region" ON "public"."geolocation_hierarchy" USING "btree" ("country_code", "region_code");

CREATE INDEX "idx_geoheatmap_coords" ON "public"."geoheatmap_density" USING "btree" ("latitude", "longitude");

CREATE INDEX "idx_geoheatmap_site_date" ON "public"."geoheatmap_density" USING "btree" ("site_id", "date" DESC);

CREATE INDEX "idx_geolocation_city" ON "public"."geolocation_aggregates" USING "btree" ("country_code", "region_code", "city_name");

CREATE INDEX "idx_geolocation_coords" ON "public"."geolocation_aggregates" USING "btree" ("latitude", "longitude");

CREATE INDEX "idx_geolocation_country" ON "public"."geolocation_aggregates" USING "btree" ("country_code");

CREATE INDEX "idx_geolocation_region" ON "public"."geolocation_aggregates" USING "btree" ("country_code", "region_code");

CREATE INDEX "idx_geolocation_site_date" ON "public"."geolocation_aggregates" USING "btree" ("site_id", "date" DESC);

CREATE INDEX "idx_gsc_creds_site" ON "public"."site_google_credentials" USING "btree" ("site_id", "is_active");

CREATE INDEX "idx_gsc_data_site" ON "public"."gsc_data" USING "btree" ("site_id", "period_start" DESC);

CREATE INDEX "idx_heatmap_data_coordinates" ON "public"."heatmap_data" USING "btree" ("x_coordinate", "y_coordinate");

CREATE INDEX "idx_heatmap_data_element_text" ON "public"."heatmap_data" USING "btree" ("element_text");

CREATE INDEX "idx_heatmap_data_interaction_type" ON "public"."heatmap_data" USING "btree" ("interaction_type");

CREATE INDEX "idx_heatmap_data_site_created" ON "public"."heatmap_data" USING "btree" ("site_id", "created_at" DESC);

CREATE INDEX "idx_heatmap_data_site_url" ON "public"."heatmap_data" USING "btree" ("site_id", "url");

CREATE INDEX "idx_heatmap_data_site_url_device" ON "public"."heatmap_data" USING "btree" ("site_id", "url", "device_type", "created_at" DESC);

CREATE INDEX "idx_heatmap_grid" ON "public"."heatmap_data" USING "btree" ("site_id", "url", "grid_x", "grid_y", "interaction_type", "device_type");

CREATE INDEX "idx_heatmap_mobile_analytics" ON "public"."heatmap_data" USING "btree" ("site_id", "device_type", "mobile_device_brand", "operating_system") WHERE ("device_type" = 'mobile'::"text");

CREATE INDEX "idx_heatmap_site_page_date" ON "public"."content_heatmap_points" USING "btree" ("site_id", "page_url", "date" DESC);

CREATE INDEX "idx_heatmap_touch_device" ON "public"."heatmap_data" USING "btree" ("site_id", "is_touch_device", "interaction_type") WHERE ("is_touch_device" = true);

CREATE UNIQUE INDEX "idx_mv_top_pages" ON "public"."mv_top_pages" USING "btree" ("site_id", "page_url");

CREATE INDEX "idx_org_members_org" ON "public"."organization_members" USING "btree" ("organization_id");

CREATE INDEX "idx_org_members_user" ON "public"."organization_members" USING "btree" ("user_id");

CREATE INDEX "idx_page_views_session_id" ON "public"."page_views" USING "btree" ("session_id");

CREATE INDEX "idx_page_views_site_viewed" ON "public"."page_views" USING "btree" ("site_id", "viewed_at" DESC);

CREATE INDEX "idx_page_views_url" ON "public"."page_views" USING "btree" ("url");

CREATE INDEX "idx_recommendations_site_date" ON "public"."content_recommendations" USING "btree" ("site_id", "date" DESC);

CREATE INDEX "idx_recording_events_recording_id" ON "public"."session_recording_events" USING "btree" ("recording_id", "timestamp_ms");

CREATE INDEX "idx_recording_settings_site_id" ON "public"."session_recording_settings" USING "btree" ("site_id");

CREATE INDEX "idx_saml_config_company" ON "public"."saml_configurations" USING "btree" ("company_id");

CREATE INDEX "idx_saml_sessions_user" ON "public"."saml_sessions" USING "btree" ("user_id");

CREATE INDEX "idx_scheduled_reports_company" ON "public"."scheduled_reports" USING "btree" ("company_id");

CREATE INDEX "idx_scheduled_reports_next_send" ON "public"."scheduled_reports" USING "btree" ("next_send_at") WHERE ("is_active" = true);

CREATE INDEX "idx_scroll_depth_site_date" ON "public"."scroll_depth" USING "btree" ("site_id", "session_date" DESC);

CREATE INDEX "idx_segment_definitions_active" ON "public"."visitor_segment_definitions" USING "btree" ("is_active");

CREATE INDEX "idx_segment_definitions_site" ON "public"."visitor_segment_definitions" USING "btree" ("site_id");

CREATE INDEX "idx_segment_members_segment" ON "public"."segment_members" USING "btree" ("segment_id");

CREATE INDEX "idx_segment_perf_site_date" ON "public"."segment_performance" USING "btree" ("segment_id", "date" DESC);

CREATE INDEX "idx_segments_site" ON "public"."segments" USING "btree" ("site_id");

CREATE INDEX "idx_sentrisk_proposals_status" ON "public"."sentrisk_proposals" USING "btree" ("status", "created_at" DESC);

CREATE INDEX "idx_server_log_analytics_site_date" ON "public"."server_log_analytics" USING "btree" ("site_id", "date");

CREATE INDEX "idx_server_log_analytics_url" ON "public"."server_log_analytics" USING "btree" ("site_id", "url");

CREATE INDEX "idx_server_log_imports_site" ON "public"."server_log_imports" USING "btree" ("site_id");

CREATE INDEX "idx_session_recordings_ai_agent" ON "public"."session_recordings" USING "btree" ("is_ai_agent", "started_at" DESC);

CREATE INDEX "idx_session_recordings_expires" ON "public"."session_recordings" USING "btree" ("expires_at") WHERE ("processed" = true);

CREATE INDEX "idx_session_recordings_page_url" ON "public"."session_recordings" USING "btree" ("page_url");

CREATE INDEX "idx_session_recordings_session_id" ON "public"."session_recordings" USING "btree" ("session_id");

CREATE INDEX "idx_session_recordings_site_id" ON "public"."session_recordings" USING "btree" ("site_id", "started_at" DESC);

CREATE INDEX "idx_session_recordings_visitor_hash" ON "public"."session_recordings" USING "btree" ("visitor_hash");

CREATE INDEX "idx_site_integrations_site_id" ON "public"."site_integrations" USING "btree" ("site_id");

CREATE INDEX "idx_site_integrations_type" ON "public"."site_integrations" USING "btree" ("site_id", "integration_type");

CREATE INDEX "idx_sites_org" ON "public"."sites" USING "btree" ("organization_id");

CREATE INDEX "idx_tag_audit_tag" ON "public"."tag_audit_log" USING "btree" ("tag_id");

CREATE INDEX "idx_tag_data_layer_site" ON "public"."tag_data_layer" USING "btree" ("site_id");

CREATE INDEX "idx_tag_firing_rules_tag" ON "public"."tag_firing_rules" USING "btree" ("tag_id");

CREATE INDEX "idx_tag_publications_status" ON "public"."tag_publications" USING "btree" ("status");

CREATE INDEX "idx_tag_publications_tag" ON "public"."tag_publications" USING "btree" ("tag_id");

CREATE INDEX "idx_tag_tests_tag" ON "public"."tag_test_results" USING "btree" ("tag_id");

CREATE INDEX "idx_tag_versions_tag" ON "public"."tag_versions" USING "btree" ("tag_id");

CREATE INDEX "idx_tags_enabled" ON "public"."tags" USING "btree" ("site_id", "is_enabled");

CREATE INDEX "idx_tags_site" ON "public"."tags" USING "btree" ("site_id");

CREATE INDEX "idx_tracking_events_company_content_time" ON "public"."tracking_events" USING "btree" ("company_id", "content_id", "timestamp" DESC);

CREATE INDEX "idx_tracking_events_company_created" ON "public"."tracking_events" USING "btree" ("company_id", "created_at" DESC);

CREATE INDEX "idx_tracking_events_company_time" ON "public"."tracking_events" USING "btree" ("company_id", "timestamp" DESC);

CREATE INDEX "idx_tracking_events_no_site_created" ON "public"."tracking_events" USING "btree" ("created_at") WHERE ("site_id" IS NULL);

CREATE INDEX "idx_tracking_events_session" ON "public"."tracking_events" USING "btree" ("session_id", "timestamp" DESC);

CREATE INDEX "idx_tracking_events_site_created" ON "public"."tracking_events" USING "btree" ("site_id", "created_at") WHERE ("site_id" IS NOT NULL);

CREATE INDEX "idx_tracking_events_site_time" ON "public"."tracking_events" USING "btree" ("site_id", "timestamp" DESC) WHERE ("site_id" IS NOT NULL);

CREATE INDEX "idx_tracking_sessions_session_id" ON "public"."tracking_sessions" USING "btree" ("session_id");

CREATE INDEX "idx_tracking_sessions_site_activity" ON "public"."tracking_sessions" USING "btree" ("site_id", "last_activity" DESC);

CREATE INDEX "idx_tracking_sessions_site_id" ON "public"."tracking_sessions" USING "btree" ("site_id");

CREATE INDEX "idx_tracking_sessions_site_session_started" ON "public"."tracking_sessions" USING "btree" ("site_id", "session_id", "started_at" DESC);

CREATE INDEX "idx_tracking_sessions_site_started" ON "public"."tracking_sessions" USING "btree" ("site_id", "started_at" DESC);

CREATE INDEX "idx_tracking_sessions_site_started_country" ON "public"."tracking_sessions" USING "btree" ("site_id", "started_at", "country_code");

CREATE INDEX "idx_tracking_sessions_utm_campaign" ON "public"."tracking_sessions" USING "btree" ("site_id", "utm_campaign") WHERE ("utm_campaign" IS NOT NULL);

CREATE INDEX "idx_tracking_sessions_utm_source_medium" ON "public"."tracking_sessions" USING "btree" ("site_id", "utm_source", "utm_medium") WHERE ("utm_source" IS NOT NULL);

CREATE INDEX "idx_unified_visitors_engagement" ON "public"."unified_visitors" USING "btree" ("engagement_score" DESC);

CREATE INDEX "idx_unified_visitors_fingerprint" ON "public"."unified_visitors" USING "btree" ("visitor_fingerprint");

CREATE INDEX "idx_unified_visitors_last_seen" ON "public"."unified_visitors" USING "btree" ("last_seen_at" DESC);

CREATE INDEX "idx_unified_visitors_primary_segment" ON "public"."unified_visitors" USING "btree" ("primary_segment");

CREATE INDEX "idx_unified_visitors_segments" ON "public"."unified_visitors" USING "gin" ("segments");

CREATE INDEX "idx_unified_visitors_site_fingerprint" ON "public"."unified_visitors" USING "btree" ("site_id", "visitor_fingerprint");

CREATE INDEX "idx_unified_visitors_site_id" ON "public"."unified_visitors" USING "btree" ("site_id");

CREATE INDEX "idx_unified_visitors_type" ON "public"."unified_visitors" USING "btree" ("visitor_type");

CREATE INDEX "idx_user_identities_hash" ON "public"."user_identities" USING "btree" ("user_hash");

CREATE INDEX "idx_user_identities_site_id" ON "public"."user_identities" USING "btree" ("site_id");

CREATE INDEX "idx_user_interactions_page_view_id" ON "public"."user_interactions" USING "btree" ("page_view_id");

CREATE INDEX "idx_user_interactions_session_id" ON "public"."user_interactions" USING "btree" ("session_id");

CREATE INDEX "idx_user_interactions_type" ON "public"."user_interactions" USING "btree" ("interaction_type");

CREATE INDEX "idx_user_preferences_user_id" ON "public"."user_preferences" USING "btree" ("user_id");

CREATE INDEX "idx_visitor_events_occurred_at" ON "public"."visitor_events" USING "btree" ("occurred_at" DESC);

CREATE INDEX "idx_visitor_events_site_type" ON "public"."visitor_events" USING "btree" ("site_id", "event_type");

CREATE INDEX "idx_visitor_events_type" ON "public"."visitor_events" USING "btree" ("event_type");

CREATE INDEX "idx_visitor_events_visitor" ON "public"."visitor_events" USING "btree" ("visitor_id");

CREATE INDEX "idx_visitor_session_links_ai_session" ON "public"."visitor_session_links" USING "btree" ("ai_agent_session_id");

CREATE INDEX "idx_visitor_session_links_human_session" ON "public"."visitor_session_links" USING "btree" ("human_session_id");

CREATE INDEX "idx_visitor_session_links_type" ON "public"."visitor_session_links" USING "btree" ("session_type");

CREATE INDEX "idx_visitor_session_links_visitor" ON "public"."visitor_session_links" USING "btree" ("visitor_id");

CREATE INDEX "idx_waitlist_email" ON "public"."waitlist" USING "btree" ("email");

CREATE INDEX "idx_waitlist_status" ON "public"."waitlist" USING "btree" ("status");

CREATE INDEX "idx_web_vitals_agg_site_date" ON "public"."web_vitals_aggregates" USING "btree" ("site_id", "date" DESC);

CREATE INDEX "idx_web_vitals_site" ON "public"."web_vitals" USING "btree" ("site_id");

CREATE INDEX "idx_web_vitals_url" ON "public"."web_vitals" USING "btree" ("page_url");

CREATE INDEX "idx_white_label_company" ON "public"."white_label_settings" USING "btree" ("company_id");

CREATE INDEX "ip_segments_company_id_idx" ON "public"."ip_segments" USING "btree" ("company_id") WHERE ("is_active" = true);

CREATE UNIQUE INDEX "kpi_ai_insights_site_year_uq" ON "public"."kpi_ai_insights" USING "btree" ("site_id", "year");

CREATE INDEX "kpi_comments_site_year_month_idx" ON "public"."kpi_comments" USING "btree" ("site_id", "year", "month");

CREATE INDEX "link_click_counts_site_day" ON "public"."link_click_counts" USING "btree" ("site_id", "day");

CREATE UNIQUE INDEX "link_click_counts_unique" ON "public"."link_click_counts" USING "btree" ("site_id", "page_path", "link_kind", "link_key", "device_type", "day");

CREATE INDEX "notification_channels_site_active_idx" ON "public"."notification_channels" USING "btree" ("site_id") WHERE ("is_active" = true);

CREATE UNIQUE INDEX "pipeline_alerts_one_open" ON "public"."pipeline_alerts" USING "btree" ("site_id", "pipeline") WHERE ("resolved_at" IS NULL);

CREATE INDEX "policy_confirmations_site_idx" ON "public"."policy_confirmations" USING "btree" ("site_id", "confirmed_at" DESC);

CREATE INDEX "rate_limit_buckets_window_idx" ON "public"."rate_limit_buckets" USING "btree" ("window_start");

CREATE INDEX "tracking_check_findings_run_idx" ON "public"."tracking_check_findings" USING "btree" ("run_id", "sort_order");

CREATE INDEX "tracking_check_observations_run_idx" ON "public"."tracking_check_observations" USING "btree" ("run_id");

CREATE INDEX "tracking_check_runs_schedule_idx" ON "public"."tracking_check_runs" USING "btree" ("schedule_id", "created_at" DESC) WHERE ("schedule_id" IS NOT NULL);

CREATE INDEX "tracking_check_runs_user_idx" ON "public"."tracking_check_runs" USING "btree" ("user_id", "created_at" DESC);

CREATE INDEX "tracking_check_schedules_due_idx" ON "public"."tracking_check_schedules" USING "btree" ("next_run_at") WHERE "enabled";

CREATE INDEX "tracking_check_schedules_user_idx" ON "public"."tracking_check_schedules" USING "btree" ("user_id");

CREATE INDEX "tracking_check_tasks_pending_idx" ON "public"."tracking_check_tasks" USING "btree" ("kind", "created_at") WHERE ("status" = 'pending'::"text");

CREATE INDEX "tracking_check_tasks_run_idx" ON "public"."tracking_check_tasks" USING "btree" ("run_id");

CREATE UNIQUE INDEX "unique_visitor_session_link" ON "public"."visitor_session_links" USING "btree" ("visitor_id", COALESCE("human_session_id", '00000000-0000-0000-0000-000000000000'::"uuid"), COALESCE("ai_agent_session_id", '00000000-0000-0000-0000-000000000000'::"uuid"));

CREATE UNIQUE INDEX "uptime_alerts_one_open" ON "public"."uptime_alerts" USING "btree" ("site_id", "kind") WHERE ("resolved_at" IS NULL);

CREATE UNIQUE INDEX "uq_conversion_events_dedup" ON "public"."conversion_events" USING "btree" ("site_id", "session_id", "event_name") WHERE ("session_id" IS NOT NULL);

CREATE INDEX "utm_segments_site_id_idx" ON "public"."utm_segments" USING "btree" ("site_id");

CREATE UNIQUE INDEX "web_vitals_session_id_uq" ON "public"."web_vitals" USING "btree" ("session_id") WHERE ("session_id" IS NOT NULL);

CREATE INDEX "webhook_deliveries_channel_idx" ON "public"."webhook_deliveries" USING "btree" ("channel_id");

CREATE INDEX "webhook_deliveries_site_idx" ON "public"."webhook_deliveries" USING "btree" ("site_id");

CREATE INDEX "webhook_deliveries_status_idx" ON "public"."webhook_deliveries" USING "btree" ("status");

CREATE OR REPLACE TRIGGER "anonymize_ip_address" BEFORE INSERT OR UPDATE OF "ip_address" ON "public"."ai_bot_traffic" FOR EACH ROW EXECUTE FUNCTION "public"."auto_anonymize_ip"();

CREATE OR REPLACE TRIGGER "anonymize_ip_address" BEFORE INSERT OR UPDATE OF "ip_address" ON "public"."ai_bot_traffic_citation_archive_20261212" FOR EACH ROW EXECUTE FUNCTION "public"."auto_anonymize_ip"();

CREATE OR REPLACE TRIGGER "anonymize_ip_address" BEFORE INSERT OR UPDATE OF "ip_address" ON "public"."consent_validations" FOR EACH ROW EXECUTE FUNCTION "public"."auto_anonymize_ip"();

CREATE OR REPLACE TRIGGER "anonymize_ip_address" BEFORE INSERT OR UPDATE OF "ip_address" ON "public"."cookie_consents" FOR EACH ROW EXECUTE FUNCTION "public"."auto_anonymize_ip"();

CREATE OR REPLACE TRIGGER "anonymize_ip_address" BEFORE INSERT OR UPDATE OF "ip_address" ON "public"."event_debug_log" FOR EACH ROW EXECUTE FUNCTION "public"."auto_anonymize_ip"();

CREATE OR REPLACE TRIGGER "anonymize_ip_address" BEFORE INSERT OR UPDATE OF "ip_address" ON "public"."form_sessions" FOR EACH ROW EXECUTE FUNCTION "public"."auto_anonymize_ip"();

CREATE OR REPLACE TRIGGER "anonymize_ip_address" BEFORE INSERT OR UPDATE OF "ip_address" ON "public"."heatmap_data" FOR EACH ROW EXECUTE FUNCTION "public"."auto_anonymize_ip"();

CREATE OR REPLACE TRIGGER "anonymize_ip_address" BEFORE INSERT OR UPDATE OF "ip_address" ON "public"."security_audit_log" FOR EACH ROW EXECUTE FUNCTION "public"."auto_anonymize_ip"();

CREATE OR REPLACE TRIGGER "anonymize_ip_address" BEFORE INSERT OR UPDATE OF "ip_address" ON "public"."tracking_sessions" FOR EACH ROW EXECUTE FUNCTION "public"."auto_anonymize_ip"();

CREATE OR REPLACE TRIGGER "anonymize_ip_subnet" BEFORE INSERT OR UPDATE OF "ip_subnet" ON "public"."cloudflare_traffic" FOR EACH ROW EXECUTE FUNCTION "public"."auto_anonymize_ip_subnet"();

CREATE OR REPLACE TRIGGER "custom_dimensions_limit" BEFORE INSERT ON "public"."custom_dimensions" FOR EACH ROW EXECUTE FUNCTION "public"."_custom_dimensions_limit"();

CREATE OR REPLACE TRIGGER "custom_reports_updated_at" BEFORE UPDATE ON "public"."custom_reports" FOR EACH ROW EXECUTE FUNCTION "public"."update_custom_report_updated_at"();

CREATE OR REPLACE TRIGGER "ip_segments_updated_at" BEFORE UPDATE ON "public"."ip_segments" FOR EACH ROW EXECUTE FUNCTION "public"."touch_ip_segment_updated_at"();

CREATE OR REPLACE TRIGGER "scheduled_reports_next_send" BEFORE INSERT OR UPDATE ON "public"."scheduled_reports" FOR EACH ROW EXECUTE FUNCTION "public"."update_next_send_time"();

CREATE OR REPLACE TRIGGER "set_tracking_id_trigger" BEFORE INSERT ON "public"."sites" FOR EACH ROW EXECUTE FUNCTION "public"."set_tracking_id"();

CREATE OR REPLACE TRIGGER "site_jurisdiction_tighten_set_by" BEFORE INSERT OR UPDATE ON "public"."site_jurisdiction_tighten" FOR EACH ROW EXECUTE FUNCTION "public"."site_jurisdiction_tighten_set_by"();

CREATE OR REPLACE TRIGGER "sites_aggregate_enabled_at" BEFORE INSERT OR UPDATE OF "aggregate_measurement" ON "public"."sites" FOR EACH ROW EXECUTE FUNCTION "public"."sites_set_aggregate_enabled_at"();

CREATE OR REPLACE TRIGGER "sites_guard_ga_property_id" BEFORE INSERT OR UPDATE OF "ga_property_id" ON "public"."sites" FOR EACH ROW EXECUTE FUNCTION "public"."guard_ga_property_id"();

CREATE OR REPLACE TRIGGER "sites_log_ga_property_change" AFTER INSERT OR UPDATE OF "ga_property_id" ON "public"."sites" FOR EACH ROW EXECUTE FUNCTION "public"."log_ga_property_change"();

CREATE OR REPLACE TRIGGER "sites_reported_channel_enabled_at" BEFORE INSERT OR UPDATE ON "public"."sites" FOR EACH ROW EXECUTE FUNCTION "public"."sites_reported_channel_enabled_at"();

CREATE OR REPLACE TRIGGER "trg_ab_tests_updated_at" BEFORE UPDATE ON "public"."ab_tests" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();

CREATE OR REPLACE TRIGGER "trg_companies_updated_at" BEFORE UPDATE ON "public"."companies" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();

CREATE OR REPLACE TRIGGER "trg_credential_audit_updated_at" BEFORE UPDATE ON "public"."credential_audit" FOR EACH ROW EXECUTE FUNCTION "public"."update_credential_audit_updated_at"();

CREATE OR REPLACE TRIGGER "trg_ip_segments_updated_at" BEFORE UPDATE ON "public"."ip_segments" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();

CREATE OR REPLACE TRIGGER "trg_kpi_comments_updated_at" BEFORE UPDATE ON "public"."kpi_comments" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();

CREATE OR REPLACE TRIGGER "trg_scheduled_reports_updated_at" BEFORE UPDATE ON "public"."scheduled_reports" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();

CREATE OR REPLACE TRIGGER "trg_sites_updated_at" BEFORE UPDATE ON "public"."sites" FOR EACH ROW EXECUTE FUNCTION "public"."set_updated_at"();

CREATE OR REPLACE TRIGGER "trg_utm_segments_updated_at" BEFORE UPDATE ON "public"."utm_segments" FOR EACH ROW EXECUTE FUNCTION "public"."update_utm_segments_updated_at"();

CREATE OR REPLACE TRIGGER "update_ab_tests_updated_at" BEFORE UPDATE ON "public"."ab_tests" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "update_agent_macros_updated_at" BEFORE UPDATE ON "public"."agent_macros" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "update_ai_bot_analysis_updated_at" BEFORE UPDATE ON "public"."ai_bot_analysis" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "update_analytics_summary_updated_at" BEFORE UPDATE ON "public"."analytics_summary" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "update_behavioral_alerts_updated_at" BEFORE UPDATE ON "public"."behavioral_alerts" FOR EACH ROW EXECUTE FUNCTION "public"."update_behavioral_updated_at"();

CREATE OR REPLACE TRIGGER "update_behavioral_incidents_updated_at" BEFORE UPDATE ON "public"."behavioral_incidents" FOR EACH ROW EXECUTE FUNCTION "public"."update_behavioral_updated_at"();

CREATE OR REPLACE TRIGGER "update_companies_updated_at" BEFORE UPDATE ON "public"."companies" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "update_company_integrations_updated_at" BEFORE UPDATE ON "public"."company_integrations" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "update_cookie_consents_updated_at" BEFORE UPDATE ON "public"."cookie_consents" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "update_cookie_definitions_updated_at" BEFORE UPDATE ON "public"."cookie_definitions" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "update_dashboard_insights_updated_at" BEFORE UPDATE ON "public"."dashboard_insights" FOR EACH ROW EXECUTE FUNCTION "public"."update_dashboard_insights_updated_at"();

CREATE OR REPLACE TRIGGER "update_detected_cookies_updated_at" BEFORE UPDATE ON "public"."detected_cookies" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "update_form_analytics_updated_at" BEFORE UPDATE ON "public"."form_analytics" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "update_form_field_analytics_updated_at" BEFORE UPDATE ON "public"."form_field_analytics" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "update_funnels_updated_at" BEFORE UPDATE ON "public"."funnels" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "update_gdpr_settings_updated_at" BEFORE UPDATE ON "public"."gdpr_settings" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "update_leads_updated_at" BEFORE UPDATE ON "public"."leads" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "update_navigation_analytics_updated_at" BEFORE UPDATE ON "public"."navigation_analytics" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "update_navigation_menus_updated_at" BEFORE UPDATE ON "public"."navigation_menus" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "update_remarketing_settings_updated_at" BEFORE UPDATE ON "public"."remarketing_settings" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "update_segment_definitions_updated_at" BEFORE UPDATE ON "public"."visitor_segment_definitions" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "update_server_log_analytics_updated_at" BEFORE UPDATE ON "public"."server_log_analytics" FOR EACH ROW EXECUTE FUNCTION "public"."update_server_log_analytics_updated_at"();

CREATE OR REPLACE TRIGGER "update_site_integrations_updated_at" BEFORE UPDATE ON "public"."site_integrations" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "update_subscribers_updated_at" BEFORE UPDATE ON "public"."subscribers" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "update_unified_visitors_updated_at" BEFORE UPDATE ON "public"."unified_visitors" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

CREATE OR REPLACE TRIGGER "update_user_preferences_updated_at" BEFORE UPDATE ON "public"."user_preferences" FOR EACH ROW EXECUTE FUNCTION "public"."update_updated_at_column"();

ALTER TABLE ONLY "public"."agent_activity_log"
    ADD CONSTRAINT "agent_activity_log_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "public"."agent_registry"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."agent_activity_log"
    ADD CONSTRAINT "agent_activity_log_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."agent_definitions"
    ADD CONSTRAINT "agent_definitions_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."agent_hourly_stats"
    ADD CONSTRAINT "agent_hourly_stats_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."agent_macros"
    ADD CONSTRAINT "agent_macros_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."agent_registry"
    ADD CONSTRAINT "agent_registry_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."agent_registry"
    ADD CONSTRAINT "agent_registry_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."agent_runs"
    ADD CONSTRAINT "agent_runs_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."agent_spans"
    ADD CONSTRAINT "agent_spans_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."aggregate_conversions_daily"
    ADD CONSTRAINT "aggregate_conversions_daily_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."aggregate_countries_daily"
    ADD CONSTRAINT "aggregate_countries_daily_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."aggregate_filtered_daily"
    ADD CONSTRAINT "aggregate_filtered_daily_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."aggregate_goal_countries_daily"
    ADD CONSTRAINT "aggregate_goal_countries_daily_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."aggregate_pages_daily"
    ADD CONSTRAINT "aggregate_pages_daily_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."aggregate_sources_daily"
    ADD CONSTRAINT "aggregate_sources_daily_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."aggregate_visitors"
    ADD CONSTRAINT "aggregate_visitors_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ai_agent_journey_steps"
    ADD CONSTRAINT "ai_agent_journey_steps_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "public"."ai_agent_sessions"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ai_agent_journey_steps"
    ADD CONSTRAINT "ai_agent_journey_steps_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ai_agent_sessions"
    ADD CONSTRAINT "ai_agent_sessions_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ai_bot_analysis"
    ADD CONSTRAINT "ai_bot_analysis_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ai_bot_probe_signals"
    ADD CONSTRAINT "ai_bot_probe_signals_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ai_bot_probe_signals"
    ADD CONSTRAINT "ai_bot_probe_signals_traffic_id_fkey" FOREIGN KEY ("traffic_id") REFERENCES "public"."ai_bot_traffic"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ai_bot_traffic"
    ADD CONSTRAINT "ai_bot_traffic_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ai_conversion_goals"
    ADD CONSTRAINT "ai_conversion_goals_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ai_search_traffic"
    ADD CONSTRAINT "ai_search_traffic_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ai_usage"
    ADD CONSTRAINT "ai_usage_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ai_usage"
    ADD CONSTRAINT "ai_usage_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."analytics_summary"
    ADD CONSTRAINT "analytics_summary_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."api_key_usage"
    ADD CONSTRAINT "api_key_usage_api_key_id_fkey" FOREIGN KEY ("api_key_id") REFERENCES "public"."api_keys"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."api_keys"
    ADD CONSTRAINT "api_keys_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."api_keys"
    ADD CONSTRAINT "api_keys_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id");

ALTER TABLE ONLY "public"."api_keys"
    ADD CONSTRAINT "api_keys_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."bot_detections"
    ADD CONSTRAINT "bot_detections_bot_catalog_id_fkey" FOREIGN KEY ("bot_catalog_id") REFERENCES "public"."bot_catalog"("id");

ALTER TABLE ONLY "public"."bot_detections"
    ADD CONSTRAINT "bot_detections_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."bot_hourly_stats"
    ADD CONSTRAINT "bot_hourly_stats_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."campaign_performance"
    ADD CONSTRAINT "campaign_performance_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."canary_hits"
    ADD CONSTRAINT "canary_hits_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."cloudflare_analytics"
    ADD CONSTRAINT "cloudflare_analytics_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."cloudflare_traffic"
    ADD CONSTRAINT "cloudflare_traffic_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."cohort_members"
    ADD CONSTRAINT "cohort_members_cohort_id_fkey" FOREIGN KEY ("cohort_id") REFERENCES "public"."cohorts"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."cohort_retention"
    ADD CONSTRAINT "cohort_retention_cohort_id_fkey" FOREIGN KEY ("cohort_id") REFERENCES "public"."cohorts"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."cohorts"
    ADD CONSTRAINT "cohorts_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."company_integrations"
    ADD CONSTRAINT "company_integrations_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."company_integrations"
    ADD CONSTRAINT "company_integrations_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."company_secrets"
    ADD CONSTRAINT "company_secrets_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."content_elements"
    ADD CONSTRAINT "content_elements_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."content_heatmap_points"
    ADD CONSTRAINT "content_heatmap_points_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."content_interactions"
    ADD CONSTRAINT "content_interactions_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "public"."tracking_sessions"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."content_interactions"
    ADD CONSTRAINT "content_interactions_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."content_performance"
    ADD CONSTRAINT "content_performance_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."content_recommendations"
    ADD CONSTRAINT "content_recommendations_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."conversion_alerts"
    ADD CONSTRAINT "conversion_alerts_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."conversion_events"
    ADD CONSTRAINT "conversion_events_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."conversion_reported_channel"
    ADD CONSTRAINT "conversion_reported_channel_conversion_id_fkey" FOREIGN KEY ("conversion_id") REFERENCES "public"."conversion_events"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."custom_dimensions"
    ADD CONSTRAINT "custom_dimensions_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."custom_reports"
    ADD CONSTRAINT "custom_reports_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."custom_reports"
    ADD CONSTRAINT "custom_reports_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id");

ALTER TABLE ONLY "public"."custom_reports"
    ADD CONSTRAINT "custom_reports_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."daily_site_stats"
    ADD CONSTRAINT "daily_site_stats_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."dashboard_insights"
    ADD CONSTRAINT "dashboard_insights_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id");

ALTER TABLE ONLY "public"."dashboard_saved_filters"
    ADD CONSTRAINT "dashboard_saved_filters_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ecommerce_events"
    ADD CONSTRAINT "ecommerce_events_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ecommerce_events"
    ADD CONSTRAINT "ecommerce_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."event_debug_log"
    ADD CONSTRAINT "event_debug_log_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."event_queue"
    ADD CONSTRAINT "event_queue_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."export_jobs"
    ADD CONSTRAINT "export_jobs_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."export_jobs"
    ADD CONSTRAINT "export_jobs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ab_test_assignments"
    ADD CONSTRAINT "fk_ab_test_assignments_test_id" FOREIGN KEY ("test_id") REFERENCES "public"."ab_tests"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ab_test_assignments"
    ADD CONSTRAINT "fk_ab_test_assignments_variant_id" FOREIGN KEY ("variant_id") REFERENCES "public"."ab_test_variants"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ab_test_results"
    ADD CONSTRAINT "fk_ab_test_results_test_id" FOREIGN KEY ("test_id") REFERENCES "public"."ab_tests"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ab_test_results"
    ADD CONSTRAINT "fk_ab_test_results_variant_id" FOREIGN KEY ("variant_id") REFERENCES "public"."ab_test_variants"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ab_test_variants"
    ADD CONSTRAINT "fk_ab_test_variants_test_id" FOREIGN KEY ("test_id") REFERENCES "public"."ab_tests"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."form_registry"
    ADD CONSTRAINT "form_registry_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."funnel_analytics"
    ADD CONSTRAINT "funnel_analytics_funnel_id_fkey" FOREIGN KEY ("funnel_id") REFERENCES "public"."funnels"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."funnel_analytics"
    ADD CONSTRAINT "funnel_analytics_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."funnels"
    ADD CONSTRAINT "funnels_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."geo_audits"
    ADD CONSTRAINT "geo_audits_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."geoheatmap_density"
    ADD CONSTRAINT "geoheatmap_density_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."geolocation_aggregates"
    ADD CONSTRAINT "geolocation_aggregates_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."geolocation_clusters"
    ADD CONSTRAINT "geolocation_clusters_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."geolocation_hierarchy"
    ADD CONSTRAINT "geolocation_hierarchy_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "public"."geolocation_hierarchy"("id");

ALTER TABLE ONLY "public"."google_ads_connections"
    ADD CONSTRAINT "google_ads_connections_connected_by_fkey" FOREIGN KEY ("connected_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."google_ads_connections"
    ADD CONSTRAINT "google_ads_connections_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."google_ads_tokens"
    ADD CONSTRAINT "google_ads_tokens_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."gsc_ai_data"
    ADD CONSTRAINT "gsc_ai_data_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."gsc_data"
    ADD CONSTRAINT "gsc_data_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."heatmap_data"
    ADD CONSTRAINT "heatmap_data_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."ip_segments"
    ADD CONSTRAINT "ip_segments_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."jurisdiction_decisions_daily"
    ADD CONSTRAINT "jurisdiction_decisions_daily_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."jurisdiction_exceptions"
    ADD CONSTRAINT "jurisdiction_exceptions_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."jurisdiction_test_sites"
    ADD CONSTRAINT "jurisdiction_test_sites_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."kpi_ai_insights"
    ADD CONSTRAINT "kpi_ai_insights_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id");

ALTER TABLE ONLY "public"."kpi_ai_insights"
    ADD CONSTRAINT "kpi_ai_insights_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."kpi_comments"
    ADD CONSTRAINT "kpi_comments_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."link_click_counts"
    ADD CONSTRAINT "link_click_counts_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."notification_channels"
    ADD CONSTRAINT "notification_channels_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."organization_members"
    ADD CONSTRAINT "organization_members_invited_by_fkey" FOREIGN KEY ("invited_by") REFERENCES "auth"."users"("id");

ALTER TABLE ONLY "public"."organization_members"
    ADD CONSTRAINT "organization_members_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."organization_members"
    ADD CONSTRAINT "organization_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."page_views"
    ADD CONSTRAINT "page_views_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "public"."tracking_sessions"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."page_views"
    ADD CONSTRAINT "page_views_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."pipeline_alerts"
    ADD CONSTRAINT "pipeline_alerts_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."policy_confirmations"
    ADD CONSTRAINT "policy_confirmations_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."policy_confirmations"
    ADD CONSTRAINT "policy_confirmations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_id_fkey" FOREIGN KEY ("id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."remarketing_settings"
    ADD CONSTRAINT "remarketing_settings_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."saml_configurations"
    ADD CONSTRAINT "saml_configurations_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."saml_sessions"
    ADD CONSTRAINT "saml_sessions_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id");

ALTER TABLE ONLY "public"."saml_sessions"
    ADD CONSTRAINT "saml_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."scheduled_reports"
    ADD CONSTRAINT "scheduled_reports_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."scheduled_reports"
    ADD CONSTRAINT "scheduled_reports_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id");

ALTER TABLE ONLY "public"."scheduled_reports"
    ADD CONSTRAINT "scheduled_reports_custom_report_id_fkey" FOREIGN KEY ("custom_report_id") REFERENCES "public"."custom_reports"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."scroll_depth"
    ADD CONSTRAINT "scroll_depth_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."security_audit_log"
    ADD CONSTRAINT "security_audit_log_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."segment_members"
    ADD CONSTRAINT "segment_members_segment_id_fkey" FOREIGN KEY ("segment_id") REFERENCES "public"."segments"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."segment_performance"
    ADD CONSTRAINT "segment_performance_segment_id_fkey" FOREIGN KEY ("segment_id") REFERENCES "public"."segments"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."segments"
    ADD CONSTRAINT "segments_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."server_log_analytics"
    ADD CONSTRAINT "server_log_analytics_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."server_log_imports"
    ADD CONSTRAINT "server_log_imports_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."session_recording_events"
    ADD CONSTRAINT "session_recording_events_recording_id_fkey" FOREIGN KEY ("recording_id") REFERENCES "public"."session_recordings"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."session_recording_settings"
    ADD CONSTRAINT "session_recording_settings_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."session_recordings"
    ADD CONSTRAINT "session_recordings_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "public"."tracking_sessions"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."session_recordings"
    ADD CONSTRAINT "session_recordings_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."site_google_credentials"
    ADD CONSTRAINT "site_google_credentials_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."site_integrations"
    ADD CONSTRAINT "site_integrations_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."site_jurisdiction_tighten"
    ADD CONSTRAINT "site_jurisdiction_tighten_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."site_legal_profile_log"
    ADD CONSTRAINT "site_legal_profile_log_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."site_legal_profiles"
    ADD CONSTRAINT "site_legal_profiles_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."site_uptime"
    ADD CONSTRAINT "site_uptime_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."sites"
    ADD CONSTRAINT "sites_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."subscribers"
    ADD CONSTRAINT "subscribers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."tag_audit_log"
    ADD CONSTRAINT "tag_audit_log_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."tag_data_layer"
    ADD CONSTRAINT "tag_data_layer_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."tag_firing_rules"
    ADD CONSTRAINT "tag_firing_rules_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."tag_publications"
    ADD CONSTRAINT "tag_publications_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."tag_test_results"
    ADD CONSTRAINT "tag_test_results_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."tag_versions"
    ADD CONSTRAINT "tag_versions_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."tags"
    ADD CONSTRAINT "tags_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."tracking_check_findings"
    ADD CONSTRAINT "tracking_check_findings_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "public"."tracking_check_runs"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."tracking_check_observations"
    ADD CONSTRAINT "tracking_check_observations_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "public"."tracking_check_runs"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."tracking_check_observations"
    ADD CONSTRAINT "tracking_check_observations_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "public"."tracking_check_tasks"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."tracking_check_runs"
    ADD CONSTRAINT "tracking_check_runs_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "public"."tracking_check_schedules"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."tracking_check_runs"
    ADD CONSTRAINT "tracking_check_runs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."tracking_check_schedules"
    ADD CONSTRAINT "tracking_check_schedules_alert_run_id_fkey" FOREIGN KEY ("alert_run_id") REFERENCES "public"."tracking_check_runs"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."tracking_check_schedules"
    ADD CONSTRAINT "tracking_check_schedules_last_run_id_fkey" FOREIGN KEY ("last_run_id") REFERENCES "public"."tracking_check_runs"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."tracking_check_schedules"
    ADD CONSTRAINT "tracking_check_schedules_source_run_id_fkey" FOREIGN KEY ("source_run_id") REFERENCES "public"."tracking_check_runs"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."tracking_check_schedules"
    ADD CONSTRAINT "tracking_check_schedules_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."tracking_check_tasks"
    ADD CONSTRAINT "tracking_check_tasks_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "public"."tracking_check_runs"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."tracking_events"
    ADD CONSTRAINT "tracking_events_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."tracking_events"
    ADD CONSTRAINT "tracking_events_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."tracking_sessions"
    ADD CONSTRAINT "tracking_sessions_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."unified_visitors"
    ADD CONSTRAINT "unified_visitors_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."uptime_alerts"
    ADD CONSTRAINT "uptime_alerts_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."user_identities"
    ADD CONSTRAINT "user_identities_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."user_interactions"
    ADD CONSTRAINT "user_interactions_page_view_id_fkey" FOREIGN KEY ("page_view_id") REFERENCES "public"."page_views"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."user_interactions"
    ADD CONSTRAINT "user_interactions_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "public"."tracking_sessions"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."user_roles"
    ADD CONSTRAINT "user_roles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."utm_segments"
    ADD CONSTRAINT "utm_segments_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."visitor_events"
    ADD CONSTRAINT "visitor_events_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."visitor_events"
    ADD CONSTRAINT "visitor_events_visitor_id_fkey" FOREIGN KEY ("visitor_id") REFERENCES "public"."unified_visitors"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."visitor_segment_definitions"
    ADD CONSTRAINT "visitor_segment_definitions_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."visitor_session_links"
    ADD CONSTRAINT "visitor_session_links_ai_agent_session_id_fkey" FOREIGN KEY ("ai_agent_session_id") REFERENCES "public"."ai_agent_sessions"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."visitor_session_links"
    ADD CONSTRAINT "visitor_session_links_human_session_id_fkey" FOREIGN KEY ("human_session_id") REFERENCES "public"."tracking_sessions"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."visitor_session_links"
    ADD CONSTRAINT "visitor_session_links_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."visitor_session_links"
    ADD CONSTRAINT "visitor_session_links_visitor_id_fkey" FOREIGN KEY ("visitor_id") REFERENCES "public"."unified_visitors"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."waitlist"
    ADD CONSTRAINT "waitlist_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "auth"."users"("id");

ALTER TABLE ONLY "public"."web_vitals_aggregates"
    ADD CONSTRAINT "web_vitals_aggregates_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."web_vitals"
    ADD CONSTRAINT "web_vitals_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."webhook_deliveries"
    ADD CONSTRAINT "webhook_deliveries_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "public"."notification_channels"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."webhook_deliveries"
    ADD CONSTRAINT "webhook_deliveries_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."white_label_settings"
    ADD CONSTRAINT "white_label_settings_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE CASCADE;

CREATE POLICY "Admin users can view audit logs" ON "public"."security_audit_log" FOR SELECT TO "authenticated" USING ("public"."has_role"("auth"."uid"(), 'admin'::"public"."app_role"));

CREATE POLICY "Admins can add members" ON "public"."organization_members" FOR INSERT WITH CHECK (("public"."is_org_admin"("organization_id") OR (("user_id" = "auth"."uid"()) AND ("role" = 'owner'::"public"."org_role"))));

CREATE POLICY "Admins can manage all roles" ON "public"."user_roles" TO "authenticated" USING ("public"."has_role"("auth"."uid"(), 'admin'::"public"."app_role")) WITH CHECK ("public"."has_role"("auth"."uid"(), 'admin'::"public"."app_role"));

CREATE POLICY "Admins can remove members" ON "public"."organization_members" FOR DELETE USING (("public"."is_org_admin"("organization_id") OR ("user_id" = "auth"."uid"())));

CREATE POLICY "Admins can update members" ON "public"."organization_members" FOR UPDATE USING ("public"."is_org_admin"("organization_id"));

CREATE POLICY "Anyone can create AB test assignments" ON "public"."ab_test_assignments" FOR INSERT WITH CHECK (true);

CREATE POLICY "Anyone can create AB test results" ON "public"."ab_test_results" FOR INSERT WITH CHECK (true);

CREATE POLICY "Anyone can create consent validations" ON "public"."consent_validations" FOR INSERT WITH CHECK (true);

CREATE POLICY "Anyone can create cookie consents" ON "public"."cookie_consents" FOR INSERT WITH CHECK (true);

CREATE POLICY "Anyone can create data requests" ON "public"."data_requests" FOR INSERT WITH CHECK (true);

CREATE POLICY "Anyone can submit to waitlist" ON "public"."waitlist" FOR INSERT WITH CHECK (true);

CREATE POLICY "Authenticated users can create organizations" ON "public"."organizations" FOR INSERT TO "authenticated" WITH CHECK (true);

CREATE POLICY "Cookie definitions are publicly readable" ON "public"."cookie_definitions" FOR SELECT USING (true);

CREATE POLICY "Members can view org members" ON "public"."organization_members" FOR SELECT USING ("public"."is_org_member"("organization_id"));

CREATE POLICY "Members can view their organizations" ON "public"."organizations" FOR SELECT USING ("public"."is_org_member"("id"));

CREATE POLICY "Org admins can delete sites" ON "public"."sites" FOR DELETE USING (("public"."is_org_admin"("organization_id") OR (("organization_id" IS NULL) AND ("user_id" = "auth"."uid"()))));

CREATE POLICY "Org admins can update sites" ON "public"."sites" FOR UPDATE USING (("public"."is_org_admin"("organization_id") OR (("organization_id" IS NULL) AND ("user_id" = "auth"."uid"()))));

CREATE POLICY "Org members can create sites" ON "public"."sites" FOR INSERT WITH CHECK (("public"."is_org_member"("organization_id", 'member'::"public"."org_role") OR (("organization_id" IS NULL) AND ("user_id" = "auth"."uid"()))));

CREATE POLICY "Org members can view sites" ON "public"."sites" FOR SELECT USING (("public"."is_org_member"("organization_id") OR (("organization_id" IS NULL) AND ("user_id" = "auth"."uid"()))));

CREATE POLICY "Owners and admins can update organization" ON "public"."organizations" FOR UPDATE USING ("public"."is_org_admin"("id"));

CREATE POLICY "Owners read aggregate conversions" ON "public"."aggregate_conversions_daily" FOR SELECT TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "Owners read aggregate filtered" ON "public"."aggregate_filtered_daily" FOR SELECT TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "Owners read aggregate pages" ON "public"."aggregate_pages_daily" FOR SELECT TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "Owners read aggregate sources" ON "public"."aggregate_sources_daily" FOR SELECT TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "Owners read own company ai_usage" ON "public"."ai_usage" FOR SELECT USING (("company_id" IN ( SELECT "ai_usage"."company_id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = ( SELECT "auth"."uid"() AS "uid")))));

CREATE POLICY "Owners read their conversion alerts" ON "public"."conversion_alerts" FOR SELECT TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "Owners read their pipeline alerts" ON "public"."pipeline_alerts" FOR SELECT TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "Owners read their site uptime" ON "public"."site_uptime" FOR SELECT TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "Owners read their uptime alerts" ON "public"."uptime_alerts" FOR SELECT TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "Platform admins can update waitlist" ON "public"."waitlist" FOR UPDATE TO "authenticated" USING ("public"."has_role"("auth"."uid"(), 'admin'::"public"."app_role")) WITH CHECK ("public"."has_role"("auth"."uid"(), 'admin'::"public"."app_role"));

CREATE POLICY "Platform admins can view waitlist" ON "public"."waitlist" FOR SELECT TO "authenticated" USING ("public"."has_role"("auth"."uid"(), 'admin'::"public"."app_role"));

CREATE POLICY "Service role can manage companies" ON "public"."companies" USING ((("auth"."jwt"() ->> 'role'::"text") = 'service_role'::"text")) WITH CHECK ((("auth"."jwt"() ->> 'role'::"text") = 'service_role'::"text"));

CREATE POLICY "Service role can update analytics summary" ON "public"."analytics_summary" FOR UPDATE USING ((("auth"."jwt"() ->> 'role'::"text") = 'service_role'::"text"));

CREATE POLICY "Service role can view all analytics summary" ON "public"."analytics_summary" FOR SELECT USING ((("auth"."jwt"() ->> 'role'::"text") = 'service_role'::"text"));

CREATE POLICY "Service role can view all tracking events" ON "public"."tracking_events" FOR SELECT USING ((("auth"."jwt"() ->> 'role'::"text") = 'service_role'::"text"));

CREATE POLICY "Service role full access to ai_conversion_goals" ON "public"."ai_conversion_goals" USING (true) WITH CHECK (true);

CREATE POLICY "Service role full access to unified visitors" ON "public"."unified_visitors" USING ((("auth"."jwt"() ->> 'role'::"text") = 'service_role'::"text")) WITH CHECK ((("auth"."jwt"() ->> 'role'::"text") = 'service_role'::"text"));

CREATE POLICY "Service role full access to visitor events" ON "public"."visitor_events" USING ((("auth"."jwt"() ->> 'role'::"text") = 'service_role'::"text")) WITH CHECK ((("auth"."jwt"() ->> 'role'::"text") = 'service_role'::"text"));

CREATE POLICY "Service role full access to visitor session links" ON "public"."visitor_session_links" USING ((("auth"."jwt"() ->> 'role'::"text") = 'service_role'::"text")) WITH CHECK ((("auth"."jwt"() ->> 'role'::"text") = 'service_role'::"text"));

CREATE POLICY "Service role manages ai_usage" ON "public"."ai_usage" USING ((("auth"."jwt"() ->> 'role'::"text") = 'service_role'::"text")) WITH CHECK ((("auth"."jwt"() ->> 'role'::"text") = 'service_role'::"text"));

CREATE POLICY "Service role manages company secrets" ON "public"."company_secrets" USING ((("auth"."jwt"() ->> 'role'::"text") = 'service_role'::"text")) WITH CHECK ((("auth"."jwt"() ->> 'role'::"text") = 'service_role'::"text"));

CREATE POLICY "Signed-in users read alert email status" ON "public"."alert_email_status" FOR SELECT TO "authenticated" USING (true);

CREATE POLICY "Site owners can manage AB test variants" ON "public"."ab_test_variants" USING ((EXISTS ( SELECT 1
   FROM ("public"."ab_tests"
     JOIN "public"."sites" ON (("sites"."id" = "ab_tests"."site_id")))
  WHERE (("ab_tests"."id" = "ab_test_variants"."test_id") AND ("sites"."user_id" = "auth"."uid"()))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM ("public"."ab_tests"
     JOIN "public"."sites" ON (("sites"."id" = "ab_tests"."site_id")))
  WHERE (("ab_tests"."id" = "ab_test_variants"."test_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can manage AB tests" ON "public"."ab_tests" USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "ab_tests"."site_id") AND ("sites"."user_id" = "auth"."uid"()))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "ab_tests"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can manage GDPR settings" ON "public"."gdpr_settings" USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "gdpr_settings"."site_id") AND ("sites"."user_id" = "auth"."uid"()))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "gdpr_settings"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can manage detected cookies" ON "public"."detected_cookies" USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "detected_cookies"."site_id") AND ("sites"."user_id" = "auth"."uid"()))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "detected_cookies"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can manage detected scripts" ON "public"."detected_scripts" USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "detected_scripts"."site_id") AND ("sites"."user_id" = "auth"."uid"()))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "detected_scripts"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can manage navigation menus" ON "public"."navigation_menus" USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "navigation_menus"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can manage segment definitions" ON "public"."visitor_segment_definitions" USING ((("site_id" IS NULL) OR (EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "visitor_segment_definitions"."site_id") AND ("sites"."user_id" = "auth"."uid"()))))));

CREATE POLICY "Site owners can manage their form registry" ON "public"."form_registry" TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "Site owners can read AI data" ON "public"."gsc_ai_data" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "gsc_ai_data"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can read agent runs" ON "public"."agent_runs" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "agent_runs"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can update behavioral alerts" ON "public"."behavioral_alerts" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "behavioral_alerts"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can update behavioral incidents" ON "public"."behavioral_incidents" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "behavioral_incidents"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can update dashboard insights" ON "public"."dashboard_insights" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "dashboard_insights"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can update data requests" ON "public"."data_requests" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "data_requests"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can view AB test assignments" ON "public"."ab_test_assignments" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "ab_test_assignments"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can view AB test results" ON "public"."ab_test_results" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "ab_test_results"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can view AI bot traffic" ON "public"."ai_bot_traffic" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "ai_bot_traffic"."site_id") AND ("sites"."user_id" = ( SELECT "auth"."uid"() AS "uid"))))));

CREATE POLICY "Site owners can view AI search traffic" ON "public"."ai_search_traffic" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "ai_search_traffic"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can view behavioral alerts" ON "public"."behavioral_alerts" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "behavioral_alerts"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can view behavioral incidents" ON "public"."behavioral_incidents" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "behavioral_incidents"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can view consent validations" ON "public"."consent_validations" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "consent_validations"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can view conversion events" ON "public"."conversion_events" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "conversion_events"."site_id") AND ("sites"."user_id" = ( SELECT "auth"."uid"() AS "uid"))))));

CREATE POLICY "Site owners can view cookie consents" ON "public"."cookie_consents" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "cookie_consents"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can view dashboard insights" ON "public"."dashboard_insights" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "dashboard_insights"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can view data requests" ON "public"."data_requests" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "data_requests"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can view form analytics" ON "public"."form_analytics" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "form_analytics"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can view form field analytics" ON "public"."form_field_analytics" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "form_field_analytics"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can view form field interactions" ON "public"."form_field_interactions" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "form_field_interactions"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can view form sessions" ON "public"."form_sessions" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "form_sessions"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can view heatmap data" ON "public"."heatmap_data" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "heatmap_data"."site_id") AND ("sites"."user_id" = ( SELECT "auth"."uid"() AS "uid"))))));

CREATE POLICY "Site owners can view navigation analytics" ON "public"."navigation_analytics" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "navigation_analytics"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can view page views" ON "public"."page_views" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "page_views"."site_id") AND ("sites"."user_id" = ( SELECT "auth"."uid"() AS "uid"))))));

CREATE POLICY "Site owners can view probe signals" ON "public"."ai_bot_probe_signals" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "ai_bot_probe_signals"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can view tracking sessions" ON "public"."tracking_sessions" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "tracking_sessions"."site_id") AND ("sites"."user_id" = ( SELECT "auth"."uid"() AS "uid"))))));

CREATE POLICY "Site owners can view unified visitors" ON "public"."unified_visitors" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "unified_visitors"."site_id") AND ("sites"."user_id" = ( SELECT "auth"."uid"() AS "uid"))))));

CREATE POLICY "Site owners can view user interactions" ON "public"."user_interactions" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM ("public"."page_views"
     JOIN "public"."sites" ON (("sites"."id" = "page_views"."site_id")))
  WHERE (("page_views"."id" = "user_interactions"."page_view_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners can view visitor events" ON "public"."visitor_events" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites" "s"
  WHERE (("s"."id" = "visitor_events"."site_id") AND ("s"."user_id" = ( SELECT "auth"."uid"() AS "uid"))))));

CREATE POLICY "Site owners can view visitor session links" ON "public"."visitor_session_links" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites" "s"
  WHERE (("s"."id" = "visitor_session_links"."site_id") AND ("s"."user_id" = ( SELECT "auth"."uid"() AS "uid"))))));

CREATE POLICY "Site owners log policy confirmations" ON "public"."policy_confirmations" FOR INSERT WITH CHECK ((("user_id" = "auth"."uid"()) AND ("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Site owners read aggregate countries" ON "public"."aggregate_countries_daily" FOR SELECT TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "Site owners read aggregate goal countries" ON "public"."aggregate_goal_countries_daily" FOR SELECT TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "Site owners read policy confirmations" ON "public"."policy_confirmations" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "System can insert audit logs" ON "public"."security_audit_log" FOR INSERT TO "authenticated" WITH CHECK (true);

CREATE POLICY "System can manage user identities" ON "public"."user_identities" USING (true);

CREATE POLICY "Users can create agents for their sites" ON "public"."agent_registry" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "agent_registry"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Users can create log imports for their sites" ON "public"."server_log_imports" FOR INSERT WITH CHECK (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "Users can create macros for their sites" ON "public"."agent_macros" FOR INSERT TO "authenticated" WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "agent_macros"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Users can create their own export jobs" ON "public"."export_jobs" FOR INSERT WITH CHECK (("user_id" = "auth"."uid"()));

CREATE POLICY "Users can delete their own agents" ON "public"."agent_registry" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "agent_registry"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Users can delete their own site macros" ON "public"."agent_macros" FOR DELETE TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "agent_macros"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Users can delete their site integrations" ON "public"."site_integrations" FOR DELETE USING ((EXISTS ( SELECT 1
   FROM "public"."sites" "s"
  WHERE (("s"."id" = "site_integrations"."site_id") AND ("s"."user_id" = "auth"."uid"())))));

CREATE POLICY "Users can insert remarketing settings for their sites" ON "public"."remarketing_settings" FOR INSERT WITH CHECK (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "Users can insert their site integrations" ON "public"."site_integrations" FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM "public"."sites" "s"
  WHERE (("s"."id" = "site_integrations"."site_id") AND ("s"."user_id" = "auth"."uid"())))));

CREATE POLICY "Users can manage their own preferences" ON "public"."user_preferences" USING (("auth"."uid"() = "user_id")) WITH CHECK (("auth"."uid"() = "user_id"));

CREATE POLICY "Users can manage their site funnels" ON "public"."funnels" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "Users can update remarketing settings for their sites" ON "public"."remarketing_settings" FOR UPDATE USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "Users can update their own agents" ON "public"."agent_registry" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "agent_registry"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Users can update their own profile" ON "public"."profiles" FOR UPDATE USING (("auth"."uid"() = "id"));

CREATE POLICY "Users can update their own site macros" ON "public"."agent_macros" FOR UPDATE TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "agent_macros"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Users can update their site integrations" ON "public"."site_integrations" FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM "public"."sites" "s"
  WHERE (("s"."id" = "site_integrations"."site_id") AND ("s"."user_id" = "auth"."uid"())))));

CREATE POLICY "Users can view remarketing settings for their sites" ON "public"."remarketing_settings" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "Users can view their agent activity" ON "public"."agent_activity_log" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "agent_activity_log"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Users can view their event debug logs" ON "public"."event_debug_log" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "Users can view their funnel analytics" ON "public"."funnel_analytics" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "Users can view their own agent registry" ON "public"."agent_registry" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "agent_registry"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Users can view their own export jobs" ON "public"."export_jobs" FOR SELECT USING (("user_id" = "auth"."uid"()));

CREATE POLICY "Users can view their own profile" ON "public"."profiles" FOR SELECT USING (("auth"."uid"() = "id"));

CREATE POLICY "Users can view their own roles" ON "public"."user_roles" FOR SELECT TO "authenticated" USING (("user_id" = "auth"."uid"()));

CREATE POLICY "Users can view their own site bot analysis" ON "public"."ai_bot_analysis" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "Users can view their own site macros" ON "public"."agent_macros" FOR SELECT TO "authenticated" USING ((EXISTS ( SELECT 1
   FROM "public"."sites"
  WHERE (("sites"."id" = "agent_macros"."site_id") AND ("sites"."user_id" = "auth"."uid"())))));

CREATE POLICY "Users can view their site ecommerce events" ON "public"."ecommerce_events" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "Users can view their site integrations" ON "public"."site_integrations" FOR SELECT USING ((EXISTS ( SELECT 1
   FROM "public"."sites" "s"
  WHERE (("s"."id" = "site_integrations"."site_id") AND ("s"."user_id" = "auth"."uid"())))));

CREATE POLICY "Users can view their site user identities" ON "public"."user_identities" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "Users can view their site's analytics" ON "public"."server_log_analytics" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "Users can view their site's log imports" ON "public"."server_log_imports" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."ab_test_assignments" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."ab_test_results" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."ab_test_variants" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."ab_tests" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."agent_activity_log" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."agent_definitions" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "agent_definitions_owner_read" ON "public"."agent_definitions" FOR SELECT TO "authenticated" USING (("company_id" = ( SELECT "auth"."uid"() AS "uid")));

ALTER TABLE "public"."agent_hourly_stats" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "agent_hourly_stats_owner_read" ON "public"."agent_hourly_stats" FOR SELECT TO "authenticated" USING (("company_id" = ( SELECT "auth"."uid"() AS "uid")));

ALTER TABLE "public"."agent_macros" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."agent_model_pricing" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "agent_model_pricing_read" ON "public"."agent_model_pricing" FOR SELECT TO "authenticated" USING (true);

ALTER TABLE "public"."agent_registry" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."agent_runs" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."agent_spans" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "agent_spans_owner_read" ON "public"."agent_spans" FOR SELECT TO "authenticated" USING (("company_id" = ( SELECT "auth"."uid"() AS "uid")));

ALTER TABLE "public"."aggregate_conversions_daily" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."aggregate_countries_daily" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."aggregate_filtered_daily" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."aggregate_goal_countries_daily" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."aggregate_pages_daily" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."aggregate_salts" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."aggregate_sources_daily" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."aggregate_visitors" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."ai_agent_journey_steps" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."ai_agent_sessions" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."ai_bot_analysis" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."ai_bot_probe_signals" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."ai_bot_probe_signals_citation_archive_20261212" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."ai_bot_traffic" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."ai_bot_traffic_citation_archive_20261212" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."ai_citations_archive_20261212" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."ai_conversion_goals" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."ai_search_traffic" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."ai_usage" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."alert_email_status" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."analytics_summary" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."api_key_usage" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "api_key_usage_select_own_site" ON "public"."api_key_usage" FOR SELECT TO "authenticated" USING (("api_key_id" IN ( SELECT "k"."id"
   FROM ("public"."api_keys" "k"
     JOIN "public"."sites" "s" ON (("s"."id" = "k"."site_id")))
  WHERE ("s"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."api_keys" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "api_keys_delete_own_site" ON "public"."api_keys" FOR DELETE TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "api_keys_insert_own_site" ON "public"."api_keys" FOR INSERT TO "authenticated" WITH CHECK ((("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))) AND ("created_by" = "auth"."uid"())));

CREATE POLICY "api_keys_select_own_site" ON "public"."api_keys" FOR SELECT TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "api_keys_update_own_site" ON "public"."api_keys" FOR UPDATE TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"())))) WITH CHECK (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "authenticated_read_own_cloudflare_traffic" ON "public"."cloudflare_traffic" FOR SELECT TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."behavioral_alerts" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."behavioral_incidents" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."bot_catalog" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "bot_catalog_read" ON "public"."bot_catalog" FOR SELECT USING (true);

ALTER TABLE "public"."bot_detections" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."bot_hourly_stats" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "bot_hourly_stats_select" ON "public"."bot_hourly_stats" FOR SELECT USING (("company_id" IN ( SELECT "bot_hourly_stats"."company_id"
   FROM "public"."organization_members"
  WHERE ("organization_members"."user_id" = "auth"."uid"()))));

CREATE POLICY "bot_hourly_stats_service_insert" ON "public"."bot_hourly_stats" FOR INSERT WITH CHECK (true);

CREATE POLICY "bot_hourly_stats_service_update" ON "public"."bot_hourly_stats" FOR UPDATE USING (true);

ALTER TABLE "public"."campaign_performance" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."canary_hits" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "canary_hits_owner_read" ON "public"."canary_hits" FOR SELECT TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = ( SELECT "auth"."uid"() AS "uid")))));

ALTER TABLE "public"."cloudflare_analytics" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "cloudflare_analytics_owner_read" ON "public"."cloudflare_analytics" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."cloudflare_traffic" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."cohort_members" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."cohort_retention" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."cohorts" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."companies" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "company_access" ON "public"."white_label_settings" FOR SELECT USING (("company_id" IN ( SELECT "organization_members"."organization_id"
   FROM "public"."organization_members"
  WHERE ("organization_members"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."company_integrations" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "company_integrations_delete" ON "public"."company_integrations" FOR DELETE USING (("company_id" IN ( SELECT "organization_members"."organization_id"
   FROM "public"."organization_members"
  WHERE ("organization_members"."user_id" = "auth"."uid"()))));

CREATE POLICY "company_integrations_insert" ON "public"."company_integrations" FOR INSERT WITH CHECK (("company_id" IN ( SELECT "organization_members"."organization_id"
   FROM "public"."organization_members"
  WHERE ("organization_members"."user_id" = "auth"."uid"()))));

CREATE POLICY "company_integrations_select" ON "public"."company_integrations" FOR SELECT USING (("company_id" IN ( SELECT "organization_members"."organization_id"
   FROM "public"."organization_members"
  WHERE ("organization_members"."user_id" = "auth"."uid"()))));

CREATE POLICY "company_integrations_update" ON "public"."company_integrations" FOR UPDATE USING (("company_id" IN ( SELECT "organization_members"."organization_id"
   FROM "public"."organization_members"
  WHERE ("organization_members"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."company_secrets" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."consent_validations" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."content_elements" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."content_heatmap_points" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."content_interactions" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."content_performance" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."content_recommendations" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."conversion_alerts" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."conversion_events" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."conversion_reported_channel" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."cookie_consents" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."cookie_definitions" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "create_own_reports" ON "public"."custom_reports" FOR INSERT WITH CHECK ((("created_by" = "auth"."uid"()) AND ("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("custom_reports"."company_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"())))))));

CREATE POLICY "create_own_scheduled_reports" ON "public"."scheduled_reports" FOR INSERT WITH CHECK ((("created_by" = "auth"."uid"()) AND ("company_id" IN ( SELECT "organization_members"."organization_id"
   FROM "public"."organization_members"
  WHERE ("organization_members"."user_id" = "auth"."uid"())))));

ALTER TABLE "public"."credential_audit" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "credential_audit_read" ON "public"."credential_audit" FOR SELECT USING (true);

ALTER TABLE "public"."csp_reports" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."custom_dimensions" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "custom_dimensions_owner" ON "public"."custom_dimensions" TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"())))) WITH CHECK (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."custom_reports" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."daily_site_stats" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "daily_site_stats_select_own_sites" ON "public"."daily_site_stats" FOR SELECT TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."dashboard_insights" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."dashboard_saved_filters" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "dashboard_saved_filters_owner" ON "public"."dashboard_saved_filters" TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"())))) WITH CHECK (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."data_requests" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "delete_own_reports" ON "public"."custom_reports" FOR DELETE USING (("created_by" = "auth"."uid"()));

CREATE POLICY "delete_own_site_recordings" ON "public"."session_recordings" FOR DELETE USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

ALTER TABLE "public"."detected_cookies" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."detected_scripts" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."ecommerce_events" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."event_debug_log" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."event_queue" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "event_queue_select_own_sites" ON "public"."event_queue" FOR SELECT TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."export_jobs" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."form_analytics" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."form_field_analytics" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."form_field_interactions" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."form_registry" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."form_sessions" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."funnel_analytics" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."funnels" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."ga_property_changes" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."gdpr_settings" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."geo_audits" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "geo_audits_select_own" ON "public"."geo_audits" FOR SELECT TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."geoheatmap_density" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."geolocation_aggregates" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."geolocation_clusters" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."geolocation_hierarchy" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."google_ads_connections" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "google_ads_connections_owner_select" ON "public"."google_ads_connections" FOR SELECT TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."google_ads_tokens" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."gsc_ai_data" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."gsc_data" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."gtm_audit_stats_daily" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."heatmap_data" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "insert_leads" ON "public"."leads" FOR INSERT WITH CHECK (true);

CREATE POLICY "insert_own_recording_settings" ON "public"."session_recording_settings" FOR INSERT WITH CHECK (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

CREATE POLICY "insert_site_recordings" ON "public"."session_recordings" FOR INSERT WITH CHECK (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

ALTER TABLE "public"."ip_segments" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "ip_segments_delete" ON "public"."ip_segments" FOR DELETE USING (("company_id" IN ( SELECT "organization_members"."organization_id"
   FROM "public"."organization_members"
  WHERE ("organization_members"."user_id" = "auth"."uid"()))));

CREATE POLICY "ip_segments_insert" ON "public"."ip_segments" FOR INSERT WITH CHECK (("company_id" IN ( SELECT "organization_members"."organization_id"
   FROM "public"."organization_members"
  WHERE ("organization_members"."user_id" = "auth"."uid"()))));

CREATE POLICY "ip_segments_select" ON "public"."ip_segments" FOR SELECT USING (("company_id" IN ( SELECT "organization_members"."organization_id"
   FROM "public"."organization_members"
  WHERE ("organization_members"."user_id" = "auth"."uid"()))));

CREATE POLICY "ip_segments_update" ON "public"."ip_segments" FOR UPDATE USING (("company_id" IN ( SELECT "organization_members"."organization_id"
   FROM "public"."organization_members"
  WHERE ("organization_members"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."jurisdiction_decisions_daily" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "jurisdiction_decisions_owner_select" ON "public"."jurisdiction_decisions_daily" FOR SELECT TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."jurisdiction_exceptions" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "jurisdiction_exceptions_owner_select" ON "public"."jurisdiction_exceptions" FOR SELECT TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."jurisdiction_test_sites" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "jurisdiction_test_sites_admin" ON "public"."jurisdiction_test_sites" TO "authenticated" USING ("public"."has_role"("auth"."uid"(), 'admin'::"public"."app_role")) WITH CHECK ("public"."has_role"("auth"."uid"(), 'admin'::"public"."app_role"));

ALTER TABLE "public"."kpi_ai_insights" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "kpi_ai_insights_owner_access" ON "public"."kpi_ai_insights" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."kpi_comments" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "kpi_comments_owner_access" ON "public"."kpi_comments" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"())))) WITH CHECK (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."leads" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."link_click_counts" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "link_click_counts_select_own" ON "public"."link_click_counts" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "manage_own_data_layer" ON "public"."tag_data_layer" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE (("organization_members"."user_id" = "auth"."uid"()) AND ("organization_members"."role" = ANY (ARRAY['owner'::"public"."org_role", 'admin'::"public"."org_role"]))))))));

CREATE POLICY "manage_own_firing_rules" ON "public"."tag_firing_rules" USING (("tag_id" IN ( SELECT "tags"."id"
   FROM "public"."tags"
  WHERE ("tags"."site_id" IN ( SELECT "sites"."id"
           FROM "public"."sites"
          WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
                   FROM "public"."organization_members"
                  WHERE (("organization_members"."user_id" = "auth"."uid"()) AND ("organization_members"."role" = ANY (ARRAY['owner'::"public"."org_role", 'admin'::"public"."org_role"]))))))))));

CREATE POLICY "manage_own_tags" ON "public"."tags" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE (("organization_members"."user_id" = "auth"."uid"()) AND ("organization_members"."role" = ANY (ARRAY['owner'::"public"."org_role", 'admin'::"public"."org_role"]))))))));

ALTER TABLE "public"."navigation_analytics" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."navigation_menus" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."notification_channels" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "notification_channels_owner" ON "public"."notification_channels" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"())))) WITH CHECK (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."organization_members" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."organizations" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "owner_gsc_data" ON "public"."gsc_data" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "owner_select_ai_agent_journey_steps" ON "public"."ai_agent_journey_steps" FOR SELECT TO "authenticated" USING (("session_id" IN ( SELECT "s"."id"
   FROM ("public"."ai_agent_sessions" "s"
     JOIN "public"."sites" "st" ON (("st"."id" = "s"."site_id")))
  WHERE ("st"."user_id" = ( SELECT "auth"."uid"() AS "uid")))));

CREATE POLICY "owner_select_ai_agent_sessions" ON "public"."ai_agent_sessions" FOR SELECT TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = ( SELECT "auth"."uid"() AS "uid")))));

CREATE POLICY "owner_select_bot_detections" ON "public"."bot_detections" FOR SELECT TO "authenticated" USING ((("company_id" = ( SELECT "auth"."uid"() AS "uid")) OR ("company_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = ( SELECT "auth"."uid"() AS "uid"))))));

CREATE POLICY "owner_site_google_credentials" ON "public"."site_google_credentials" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."page_views" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."pipeline_alerts" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."policy_confirmations" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."profiles" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "public_read_geo_hierarchy" ON "public"."geolocation_hierarchy" FOR SELECT USING (true);

ALTER TABLE "public"."rate_limit_buckets" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."remarketing_settings" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."saml_configurations" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."saml_sessions" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."scheduled_reports" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."scroll_depth" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."security_audit_log" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."segment_members" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."segment_performance" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."segments" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "select_own_subscription" ON "public"."subscribers" FOR SELECT USING ((("user_id" = "auth"."uid"()) OR ("email" = "auth"."email"())));

ALTER TABLE "public"."sentrisk_proposals" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."server_log_analytics" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."server_log_imports" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "service_role_all_cloudflare_traffic" ON "public"."cloudflare_traffic" TO "service_role" USING (true) WITH CHECK (true);

ALTER TABLE "public"."session_recording_events" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."session_recording_settings" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."session_recordings" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "site_access_cohorts" ON "public"."cohorts" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

CREATE POLICY "site_access_segments" ON "public"."segments" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

CREATE POLICY "site_access_vitals" ON "public"."web_vitals" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

ALTER TABLE "public"."site_google_credentials" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."site_integrations" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."site_jurisdiction_tighten" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "site_jurisdiction_tighten_owner" ON "public"."site_jurisdiction_tighten" TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"())))) WITH CHECK (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."site_legal_profile_log" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "site_legal_profile_log_owner_select" ON "public"."site_legal_profile_log" FOR SELECT TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."site_legal_profiles" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "site_legal_profiles_owner_select" ON "public"."site_legal_profiles" FOR SELECT TO "authenticated" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."site_uptime" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."sites" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."subscribers" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."tag_audit_log" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."tag_data_layer" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."tag_firing_rules" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."tag_publications" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."tag_templates" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."tag_test_results" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."tag_versions" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."tags" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."tracking_check_findings" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "tracking_check_findings_select_own" ON "public"."tracking_check_findings" FOR SELECT TO "authenticated" USING (("run_id" IN ( SELECT "tracking_check_runs"."id"
   FROM "public"."tracking_check_runs"
  WHERE ("tracking_check_runs"."user_id" = "auth"."uid"()))));

CREATE POLICY "tracking_check_findings_verify_own" ON "public"."tracking_check_findings" FOR UPDATE TO "authenticated" USING (("run_id" IN ( SELECT "tracking_check_runs"."id"
   FROM "public"."tracking_check_runs"
  WHERE ("tracking_check_runs"."user_id" = "auth"."uid"())))) WITH CHECK (("run_id" IN ( SELECT "tracking_check_runs"."id"
   FROM "public"."tracking_check_runs"
  WHERE ("tracking_check_runs"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."tracking_check_observations" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "tracking_check_observations_select_own" ON "public"."tracking_check_observations" FOR SELECT TO "authenticated" USING (("run_id" IN ( SELECT "tracking_check_runs"."id"
   FROM "public"."tracking_check_runs"
  WHERE ("tracking_check_runs"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."tracking_check_runs" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "tracking_check_runs_delete_own" ON "public"."tracking_check_runs" FOR DELETE TO "authenticated" USING (("user_id" = "auth"."uid"()));

CREATE POLICY "tracking_check_runs_select_own" ON "public"."tracking_check_runs" FOR SELECT TO "authenticated" USING (("user_id" = "auth"."uid"()));

ALTER TABLE "public"."tracking_check_schedules" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "tracking_check_schedules_select_own" ON "public"."tracking_check_schedules" FOR SELECT TO "authenticated" USING (("user_id" = "auth"."uid"()));

ALTER TABLE "public"."tracking_check_tasks" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "tracking_check_tasks_select_own" ON "public"."tracking_check_tasks" FOR SELECT TO "authenticated" USING (("run_id" IN ( SELECT "tracking_check_runs"."id"
   FROM "public"."tracking_check_runs"
  WHERE ("tracking_check_runs"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."tracking_events" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."tracking_sessions" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."unified_visitors" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "update_own_recording_settings" ON "public"."session_recording_settings" FOR UPDATE USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

CREATE POLICY "update_own_reports" ON "public"."custom_reports" FOR UPDATE USING (("created_by" = "auth"."uid"()));

CREATE POLICY "update_own_scheduled_reports" ON "public"."scheduled_reports" FOR UPDATE USING (("created_by" = "auth"."uid"()));

ALTER TABLE "public"."uptime_alerts" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."user_identities" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."user_interactions" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."user_preferences" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."user_roles" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."utm_segments" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "utm_segments_owner_access" ON "public"."utm_segments" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"())))) WITH CHECK (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

CREATE POLICY "view_own_campaign_data" ON "public"."campaign_performance" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

CREATE POLICY "view_own_content_elements" ON "public"."content_elements" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

CREATE POLICY "view_own_content_interactions" ON "public"."content_interactions" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

CREATE POLICY "view_own_content_performance" ON "public"."content_performance" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

CREATE POLICY "view_own_data_layer" ON "public"."tag_data_layer" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

CREATE POLICY "view_own_firing_rules" ON "public"."tag_firing_rules" FOR SELECT USING (("tag_id" IN ( SELECT "tags"."id"
   FROM "public"."tags"
  WHERE ("tags"."site_id" IN ( SELECT "sites"."id"
           FROM "public"."sites"
          WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
                   FROM "public"."organization_members"
                  WHERE ("organization_members"."user_id" = "auth"."uid"()))))))));

CREATE POLICY "view_own_form_analytics" ON "public"."form_field_analytics" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

CREATE POLICY "view_own_geo_clusters" ON "public"."geolocation_clusters" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

CREATE POLICY "view_own_geoheatmap" ON "public"."geoheatmap_density" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

CREATE POLICY "view_own_geolocation_data" ON "public"."geolocation_aggregates" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

CREATE POLICY "view_own_heatmaps" ON "public"."content_heatmap_points" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

CREATE POLICY "view_own_or_shared_reports" ON "public"."custom_reports" FOR SELECT USING ((("created_by" = "auth"."uid"()) OR ("auth"."uid"() = ANY ("shared_with")) OR ("is_public" AND ("company_id" IN ( SELECT "organization_members"."organization_id"
   FROM "public"."organization_members"
  WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

CREATE POLICY "view_own_recommendations" ON "public"."content_recommendations" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

CREATE POLICY "view_own_recording_events" ON "public"."session_recording_events" FOR SELECT USING (("recording_id" IN ( SELECT "session_recordings"."id"
   FROM "public"."session_recordings"
  WHERE ("session_recordings"."site_id" IN ( SELECT "sites"."id"
           FROM "public"."sites"
          WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
                   FROM "public"."organization_members"
                  WHERE ("organization_members"."user_id" = "auth"."uid"()))))))));

CREATE POLICY "view_own_recording_settings" ON "public"."session_recording_settings" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

CREATE POLICY "view_own_scheduled_reports" ON "public"."scheduled_reports" FOR SELECT USING (("company_id" IN ( SELECT "organization_members"."organization_id"
   FROM "public"."organization_members"
  WHERE ("organization_members"."user_id" = "auth"."uid"()))));

CREATE POLICY "view_own_scroll_depth" ON "public"."scroll_depth" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

CREATE POLICY "view_own_site_content_interactions" ON "public"."content_interactions" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

CREATE POLICY "view_own_site_content_performance" ON "public"."content_performance" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

CREATE POLICY "view_own_site_recordings" ON "public"."session_recordings" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

CREATE POLICY "view_own_tags" ON "public"."tags" FOR SELECT USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
           FROM "public"."organization_members"
          WHERE ("organization_members"."user_id" = "auth"."uid"()))))));

CREATE POLICY "view_own_versions" ON "public"."tag_versions" FOR SELECT USING (("tag_id" IN ( SELECT "tags"."id"
   FROM "public"."tags"
  WHERE ("tags"."site_id" IN ( SELECT "sites"."id"
           FROM "public"."sites"
          WHERE ("sites"."organization_id" IN ( SELECT "organization_members"."organization_id"
                   FROM "public"."organization_members"
                  WHERE ("organization_members"."user_id" = "auth"."uid"()))))))));

CREATE POLICY "view_tag_templates" ON "public"."tag_templates" FOR SELECT USING (true);

ALTER TABLE "public"."visitor_events" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."visitor_segment_definitions" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."visitor_session_links" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."waitlist" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."web_vitals" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."web_vitals_aggregates" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "public"."webhook_deliveries" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "webhook_deliveries_owner" ON "public"."webhook_deliveries" USING (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"())))) WITH CHECK (("site_id" IN ( SELECT "sites"."id"
   FROM "public"."sites"
  WHERE ("sites"."user_id" = "auth"."uid"()))));

ALTER TABLE "public"."white_label_settings" ENABLE ROW LEVEL SECURITY;

ALTER PUBLICATION "supabase_realtime" OWNER TO "postgres";

GRANT USAGE ON SCHEMA "public" TO "postgres";

GRANT USAGE ON SCHEMA "public" TO "anon";

GRANT USAGE ON SCHEMA "public" TO "authenticated";

GRANT USAGE ON SCHEMA "public" TO "service_role";

REVOKE ALL ON FUNCTION "public"."_ai_price_per_mtok"("p_model" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."_ai_price_per_mtok"("p_model" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."_custom_dimensions_limit"() TO "anon";

GRANT ALL ON FUNCTION "public"."_custom_dimensions_limit"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."_custom_dimensions_limit"() TO "service_role";

GRANT ALL ON FUNCTION "public"."_is_reserved_event_key"("p_key" "text") TO "anon";

GRANT ALL ON FUNCTION "public"."_is_reserved_event_key"("p_key" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."_is_reserved_event_key"("p_key" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."_norm_host"("u" "text") TO "anon";

GRANT ALL ON FUNCTION "public"."_norm_host"("u" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."_norm_host"("u" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."_url_param"("p_url" "text", "p_key" "text") TO "anon";

GRANT ALL ON FUNCTION "public"."_url_param"("p_url" "text", "p_key" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."_url_param"("p_url" "text", "p_key" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."aggregate_campaign_stats"("p_date" "date") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."aggregate_campaign_stats"("p_date" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."aggregate_countries_retention"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."aggregate_countries_retention"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."aggregate_daily_salt"("p_now" timestamp with time zone) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."aggregate_daily_salt"("p_now" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."aggregate_daily_stats"("p_date" "date") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."aggregate_daily_stats"("p_date" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."aggregate_geo_clusters"("p_site_id" "uuid", "p_date" "date", "p_zoom" integer) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."aggregate_geo_clusters"("p_site_id" "uuid", "p_date" "date", "p_zoom" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."aggregate_geolocation_stats"("p_date" "date") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."aggregate_geolocation_stats"("p_date" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."aggregate_goal_countries_retention"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."aggregate_goal_countries_retention"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."aggregate_retention"("p_now" timestamp with time zone) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."aggregate_retention"("p_now" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."aggregate_tracking_events"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."aggregate_tracking_events"() TO "service_role";

GRANT ALL ON FUNCTION "public"."ai_assistant_platform"("p_host" "text", "p_utm_source" "text") TO "anon";

GRANT ALL ON FUNCTION "public"."ai_assistant_platform"("p_host" "text", "p_utm_source" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."ai_assistant_platform"("p_host" "text", "p_utm_source" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."anonymize_ip"("ip_address" "text") TO "anon";

GRANT ALL ON FUNCTION "public"."anonymize_ip"("ip_address" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."anonymize_ip"("ip_address" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."apply_reported_channel_hubspot"("p_site_id" "uuid", "p_hashed_email" "text", "p_category" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."apply_reported_channel_hubspot"("p_site_id" "uuid", "p_hashed_email" "text", "p_category" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."assistant_avg_engagement"("p_site_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone, "p_limit" integer, "p_url_prefix" "text") TO "anon";

GRANT ALL ON FUNCTION "public"."assistant_avg_engagement"("p_site_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone, "p_limit" integer, "p_url_prefix" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."assistant_avg_engagement"("p_site_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone, "p_limit" integer, "p_url_prefix" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."assistant_top_exit_pages"("p_site_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone, "p_limit" integer) TO "anon";

GRANT ALL ON FUNCTION "public"."assistant_top_exit_pages"("p_site_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone, "p_limit" integer) TO "authenticated";

GRANT ALL ON FUNCTION "public"."assistant_top_exit_pages"("p_site_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone, "p_limit" integer) TO "service_role";

GRANT ALL ON FUNCTION "public"."assistant_top_pages"("p_site_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone, "p_limit" integer, "p_url_prefix" "text") TO "anon";

GRANT ALL ON FUNCTION "public"."assistant_top_pages"("p_site_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone, "p_limit" integer, "p_url_prefix" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."assistant_top_pages"("p_site_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone, "p_limit" integer, "p_url_prefix" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."assistant_web_vitals"("p_site_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone, "p_limit" integer) TO "anon";

GRANT ALL ON FUNCTION "public"."assistant_web_vitals"("p_site_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone, "p_limit" integer) TO "authenticated";

GRANT ALL ON FUNCTION "public"."assistant_web_vitals"("p_site_id" "uuid", "p_since" timestamp with time zone, "p_until" timestamp with time zone, "p_limit" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."attach_reported_channel"("p_site_id" "uuid", "p_conversion_id" "uuid", "p_session" "text", "p_category" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."attach_reported_channel"("p_site_id" "uuid", "p_conversion_id" "uuid", "p_session" "text", "p_category" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."auto_anonymize_ip"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."auto_anonymize_ip"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."auto_anonymize_ip_subnet"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."auto_anonymize_ip_subnet"() TO "service_role";

GRANT ALL ON FUNCTION "public"."builtin_segment_match"("p_key" "text", "p_device" "text", "p_referrer" "text", "p_utm_source" "text", "p_utm_medium" "text") TO "anon";

GRANT ALL ON FUNCTION "public"."builtin_segment_match"("p_key" "text", "p_device" "text", "p_referrer" "text", "p_utm_source" "text", "p_utm_medium" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."builtin_segment_match"("p_key" "text", "p_device" "text", "p_referrer" "text", "p_utm_source" "text", "p_utm_medium" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."calculate_cohort_retention"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."calculate_cohort_retention"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."calculate_engagement_score"("p_visitor_id" "uuid") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."calculate_engagement_score"("p_visitor_id" "uuid") TO "service_role";

GRANT ALL ON FUNCTION "public"."calculate_next_send_time"("p_frequency" "text", "p_day_of_week" integer, "p_day_of_month" integer, "p_time_of_day" time without time zone) TO "anon";

GRANT ALL ON FUNCTION "public"."calculate_next_send_time"("p_frequency" "text", "p_day_of_week" integer, "p_day_of_month" integer, "p_time_of_day" time without time zone) TO "authenticated";

GRANT ALL ON FUNCTION "public"."calculate_next_send_time"("p_frequency" "text", "p_day_of_week" integer, "p_day_of_month" integer, "p_time_of_day" time without time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."calculate_rfm_scores"("p_visitor_id" "uuid") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."calculate_rfm_scores"("p_visitor_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "public"."calculate_web_vitals_aggregates"("p_date" "date") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."calculate_web_vitals_aggregates"("p_date" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."check_ai_budget"("p_company_id" "uuid") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."check_ai_budget"("p_company_id" "uuid") TO "service_role";

GRANT ALL ON TABLE "public"."conversion_alerts" TO "service_role";

GRANT SELECT ON TABLE "public"."conversion_alerts" TO "authenticated";

REVOKE ALL ON FUNCTION "public"."check_conversion_alerts"("p_now" timestamp with time zone) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."check_conversion_alerts"("p_now" timestamp with time zone) TO "service_role";

GRANT ALL ON TABLE "public"."pipeline_alerts" TO "service_role";

GRANT SELECT ON TABLE "public"."pipeline_alerts" TO "authenticated";

REVOKE ALL ON FUNCTION "public"."check_pipeline_freshness"("p_now" timestamp with time zone) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."check_pipeline_freshness"("p_now" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."check_rate_limit"("p_api_key_id" "uuid", "p_rate_limit" integer) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."check_rate_limit"("p_api_key_id" "uuid", "p_rate_limit" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."check_rate_limit"("p_key" "text", "p_max_count" integer, "p_window_sec" integer) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."check_rate_limit"("p_key" "text", "p_max_count" integer, "p_window_sec" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."classify_visitor_segments"("p_visitor_id" "uuid") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."classify_visitor_segments"("p_visitor_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "public"."cleanup_debug_logs"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."cleanup_debug_logs"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."cleanup_expired_recordings"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."cleanup_expired_recordings"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."cleanup_old_tracking_data"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."cleanup_old_tracking_data"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."cleanup_rate_limit_buckets"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."cleanup_rate_limit_buckets"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."compute_span_cost"("p_model" "text", "p_input_tokens" integer, "p_output_tokens" integer) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."compute_span_cost"("p_model" "text", "p_input_tokens" integer, "p_output_tokens" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."consent_acceptance_by_country_lang"("p_site_id" "uuid", "p_from" "date", "p_to" "date") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."consent_acceptance_by_country_lang"("p_site_id" "uuid", "p_from" "date", "p_to" "date") TO "authenticated";

GRANT ALL ON FUNCTION "public"."consent_acceptance_by_country_lang"("p_site_id" "uuid", "p_from" "date", "p_to" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."conversion_alert_stats"("p_now" timestamp with time zone) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."conversion_alert_stats"("p_now" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."coverage_by_country"("p_site_id" "uuid", "p_from" "date", "p_to" "date") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."coverage_by_country"("p_site_id" "uuid", "p_from" "date", "p_to" "date") TO "authenticated";

GRANT ALL ON FUNCTION "public"."coverage_by_country"("p_site_id" "uuid", "p_from" "date", "p_to" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."generate_geoheatmap_density"("p_site_id" "uuid", "p_date" "date") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."generate_geoheatmap_density"("p_site_id" "uuid", "p_date" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."generate_tracking_id"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."generate_tracking_id"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_agent_conversions"("p_company_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_agent_conversions"("p_company_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone) TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_agent_conversions"("p_company_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_agent_overview"("p_company_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_agent_overview"("p_company_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone) TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_agent_overview"("p_company_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_agent_trace"("p_company_id" "uuid", "p_trace_id" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_agent_trace"("p_company_id" "uuid", "p_trace_id" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_agent_trace"("p_company_id" "uuid", "p_trace_id" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_aggregate_install_status"("p_site_id" "uuid") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_aggregate_install_status"("p_site_id" "uuid") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_aggregate_install_status"("p_site_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_aggregate_summary"("p_site_id" "uuid", "p_from" "date", "p_to" "date") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_aggregate_summary"("p_site_id" "uuid", "p_from" "date", "p_to" "date") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_aggregate_summary"("p_site_id" "uuid", "p_from" "date", "p_to" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_ai_agent_funnel"("p_site_id" "uuid", "p_start_date" timestamp with time zone, "p_end_date" timestamp with time zone) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_ai_agent_funnel"("p_site_id" "uuid", "p_start_date" timestamp with time zone, "p_end_date" timestamp with time zone) TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_ai_agent_funnel"("p_site_id" "uuid", "p_start_date" timestamp with time zone, "p_end_date" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_ai_bot_source_breakdown"("p_site_id" "uuid", "p_days" integer) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_ai_bot_source_breakdown"("p_site_id" "uuid", "p_days" integer) TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_ai_bot_source_breakdown"("p_site_id" "uuid", "p_days" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_ai_bot_tracking"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_ai_bot_tracking"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_ai_bot_tracking"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_ai_influence"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_window_days" integer) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_ai_influence"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_window_days" integer) TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_ai_influence"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_window_days" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_ai_referrals_aggregate"("p_site_id" "uuid", "p_from" "date", "p_to" "date") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_ai_referrals_aggregate"("p_site_id" "uuid", "p_from" "date", "p_to" "date") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_ai_referrals_aggregate"("p_site_id" "uuid", "p_from" "date", "p_to" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_ai_search_summary"("p_site_id" "uuid", "p_start_date" timestamp with time zone, "p_end_date" timestamp with time zone) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_ai_search_summary"("p_site_id" "uuid", "p_start_date" timestamp with time zone, "p_end_date" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_analytics_summary"("p_site_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone, "p_path" "text", "p_segment" "jsonb") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_analytics_summary"("p_site_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone, "p_path" "text", "p_segment" "jsonb") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_analytics_summary"("p_site_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone, "p_path" "text", "p_segment" "jsonb") TO "service_role";

GRANT ALL ON FUNCTION "public"."get_attribution_gap"("p_site_id" "uuid", "p_days" integer) TO "anon";

GRANT ALL ON FUNCTION "public"."get_attribution_gap"("p_site_id" "uuid", "p_days" integer) TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_attribution_gap"("p_site_id" "uuid", "p_days" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_attribution_gap"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_attribution_gap"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_attribution_gap"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_bot_overview"("p_company_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_bot_overview"("p_company_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone) TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_bot_overview"("p_company_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_campaign_breakdown"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_campaign_breakdown"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_campaign_breakdown"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_click_fraud_signals"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_tz" "text", "p_click_campaigns" "jsonb") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_click_fraud_signals"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_tz" "text", "p_click_campaigns" "jsonb") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_click_fraud_signals"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_tz" "text", "p_click_campaigns" "jsonb") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_cloudflare_traffic_summary"("p_site_id" "uuid", "p_days" integer) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_cloudflare_traffic_summary"("p_site_id" "uuid", "p_days" integer) TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_cloudflare_traffic_summary"("p_site_id" "uuid", "p_days" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_content_pages"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_limit" integer, "p_path" "text", "p_segment" "jsonb") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_content_pages"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_limit" integer, "p_path" "text", "p_segment" "jsonb") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_content_pages"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_limit" integer, "p_path" "text", "p_segment" "jsonb") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_content_performance"("p_site_id" "uuid", "p_from" "date", "p_to" "date") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_content_performance"("p_site_id" "uuid", "p_from" "date", "p_to" "date") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_content_performance"("p_site_id" "uuid", "p_from" "date", "p_to" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_cookiefree_summary"("p_site_id" "uuid", "p_from" "date", "p_to" "date") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_cookiefree_summary"("p_site_id" "uuid", "p_from" "date", "p_to" "date") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_cookiefree_summary"("p_site_id" "uuid", "p_from" "date", "p_to" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_custom_dimension_breakdown"("p_site_id" "uuid", "p_key" "text", "p_from" "date", "p_to" "date", "p_limit" integer) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_custom_dimension_breakdown"("p_site_id" "uuid", "p_key" "text", "p_from" "date", "p_to" "date", "p_limit" integer) TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_custom_dimension_breakdown"("p_site_id" "uuid", "p_key" "text", "p_from" "date", "p_to" "date", "p_limit" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_data_coverage"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_min_gap" integer) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_data_coverage"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_min_gap" integer) TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_data_coverage"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_min_gap" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_event_property_keys"("p_site_id" "uuid", "p_from" "date", "p_to" "date") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_event_property_keys"("p_site_id" "uuid", "p_from" "date", "p_to" "date") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_event_property_keys"("p_site_id" "uuid", "p_from" "date", "p_to" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_form_stats"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_form_stats"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_form_stats"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_geo_breakdown"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_geo_breakdown"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_geo_breakdown"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_gsc_aggregated"("p_site_id" "uuid", "p_dimension" "text", "p_limit" integer) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_gsc_aggregated"("p_site_id" "uuid", "p_dimension" "text", "p_limit" integer) TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_gsc_aggregated"("p_site_id" "uuid", "p_dimension" "text", "p_limit" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_gsc_monthly"("p_site_id" "uuid", "p_year" integer) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_gsc_monthly"("p_site_id" "uuid", "p_year" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_heatmap_pages"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_limit" integer, "p_path" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_heatmap_pages"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_limit" integer, "p_path" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_heatmap_pages"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_limit" integer, "p_path" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_ip_segment_stats"("p_company_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_ip_segment_stats"("p_company_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone) TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_ip_segment_stats"("p_company_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_key_page_visits"("p_site_id" "uuid", "p_from" "date", "p_to" "date") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_key_page_visits"("p_site_id" "uuid", "p_from" "date", "p_to" "date") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_key_page_visits"("p_site_id" "uuid", "p_from" "date", "p_to" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_kpi_monthly"("p_site_id" "uuid", "p_year" integer) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_kpi_monthly"("p_site_id" "uuid", "p_year" integer) TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_kpi_monthly"("p_site_id" "uuid", "p_year" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_kpi_monthly"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_kpi_monthly"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_kpi_monthly"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "service_role";

GRANT ALL ON FUNCTION "public"."get_lead_quality_pipeline"("p_site_id" "uuid", "p_days" integer) TO "anon";

GRANT ALL ON FUNCTION "public"."get_lead_quality_pipeline"("p_site_id" "uuid", "p_days" integer) TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_lead_quality_pipeline"("p_site_id" "uuid", "p_days" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_measurement_health"("p_site_id" "uuid", "p_now" timestamp with time zone) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_measurement_health"("p_site_id" "uuid", "p_now" timestamp with time zone) TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_measurement_health"("p_site_id" "uuid", "p_now" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_navigation_flow"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_navigation_flow"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_navigation_flow"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_overview_metrics"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_overview_metrics"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_overview_metrics"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_page_funnel"("p_site_id" "uuid", "p_url" "text", "p_from" "date", "p_to" "date") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_page_funnel"("p_site_id" "uuid", "p_url" "text", "p_from" "date", "p_to" "date") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_page_funnel"("p_site_id" "uuid", "p_url" "text", "p_from" "date", "p_to" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_paid_ads_summary"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_paid_ads_summary"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_paid_ads_summary"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_realtime_stats"("p_site_id" "uuid") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_realtime_stats"("p_site_id" "uuid") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_realtime_stats"("p_site_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_reported_channel"("p_site_id" "uuid", "p_from" "date", "p_to" "date") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_reported_channel"("p_site_id" "uuid", "p_from" "date", "p_to" "date") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_reported_channel"("p_site_id" "uuid", "p_from" "date", "p_to" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_segment_stats"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_segment_stats"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_segment_stats"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_segment_visitors"("p_site_id" "uuid", "p_segment_key" "text", "p_limit" integer, "p_offset" integer) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_segment_visitors"("p_site_id" "uuid", "p_segment_key" "text", "p_limit" integer, "p_offset" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_sentrisk_dashboard"("p_site_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_sentrisk_dashboard"("p_site_id" "uuid", "p_from" timestamp with time zone, "p_to" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_site_cookie_summary"("p_site_id" "uuid") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_site_cookie_summary"("p_site_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_site_jurisdiction"("p_site_id" "uuid") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_site_jurisdiction"("p_site_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_social_daily"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_social_daily"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_social_daily"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_social_monthly"("p_site_id" "uuid", "p_year" integer) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_social_monthly"("p_site_id" "uuid", "p_year" integer) TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_social_monthly"("p_site_id" "uuid", "p_year" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_social_overview"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_social_overview"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_social_overview"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_source_breakdown"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_source_breakdown"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_source_breakdown"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_path" "text", "p_segment" "jsonb") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_top_pages"("p_site_id" "uuid", "p_limit" integer) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_top_pages"("p_site_id" "uuid", "p_limit" integer) TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_top_pages"("p_site_id" "uuid", "p_limit" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_top_pages"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_limit" integer, "p_path" "text", "p_segment" "jsonb") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_top_pages"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_limit" integer, "p_path" "text", "p_segment" "jsonb") TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_top_pages"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_limit" integer, "p_path" "text", "p_segment" "jsonb") TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_top_paths"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_limit" integer) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_top_paths"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_limit" integer) TO "authenticated";

GRANT ALL ON FUNCTION "public"."get_top_paths"("p_site_id" "uuid", "p_from" "date", "p_to" "date", "p_limit" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."get_visitor_profile"("p_visitor_id" "uuid") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."get_visitor_profile"("p_visitor_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "public"."gsc_cron_secret_matches"("p_secret" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."gsc_cron_secret_matches"("p_secret" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."guard_ga_property_id"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."guard_ga_property_id"() TO "anon";

GRANT ALL ON FUNCTION "public"."guard_ga_property_id"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."guard_ga_property_id"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."handle_new_user"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."handle_new_user"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."handle_new_user_organization"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."handle_new_user_organization"() TO "service_role";

GRANT ALL ON FUNCTION "public"."has_role"("_user_id" "uuid", "_role" "public"."app_role") TO "anon";

GRANT ALL ON FUNCTION "public"."has_role"("_user_id" "uuid", "_role" "public"."app_role") TO "authenticated";

GRANT ALL ON FUNCTION "public"."has_role"("_user_id" "uuid", "_role" "public"."app_role") TO "service_role";

REVOKE ALL ON FUNCTION "public"."increment_heatmap_grid_intensity"("p_site_id" "uuid", "p_url" "text", "p_device_type" "text", "p_grid_x" integer, "p_grid_y" integer, "p_type" "text", "p_date" "date", "p_viewport_width" integer, "p_viewport_height" integer) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."increment_heatmap_grid_intensity"("p_site_id" "uuid", "p_url" "text", "p_device_type" "text", "p_grid_x" integer, "p_grid_y" integer, "p_type" "text", "p_date" "date", "p_viewport_width" integer, "p_viewport_height" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."increment_heatmap_intensity"("p_site_id" "uuid", "p_url" "text", "p_device_type" "text", "p_x" integer, "p_y" integer, "p_type" "text", "p_date" "date") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."increment_heatmap_intensity"("p_site_id" "uuid", "p_url" "text", "p_device_type" "text", "p_x" integer, "p_y" integer, "p_type" "text", "p_date" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."increment_link_click"("p_site_id" "uuid", "p_page_path" "text", "p_link_kind" "text", "p_link_key" "text", "p_link_label" "text", "p_device_type" "text", "p_day" "date") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."increment_link_click"("p_site_id" "uuid", "p_page_path" "text", "p_link_kind" "text", "p_link_key" "text", "p_link_label" "text", "p_device_type" "text", "p_day" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."increment_navigation_clicks"("p_site_id" "uuid", "p_menu_item_id" integer, "p_menu_title" "text", "p_menu_url" "text", "p_device_type" "text", "p_date" "date") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."increment_navigation_clicks"("p_site_id" "uuid", "p_menu_item_id" integer, "p_menu_title" "text", "p_menu_url" "text", "p_device_type" "text", "p_date" "date") TO "service_role";

REVOKE ALL ON FUNCTION "public"."increment_server_log_analytics"("p_site_id" "uuid", "p_date" "date", "p_url" "text", "p_device_type" "text", "p_browser" "text", "p_country_code" "text", "p_referrer_domain" "text", "p_load_time_ms" integer, "p_status_code" integer) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."increment_server_log_analytics"("p_site_id" "uuid", "p_date" "date", "p_url" "text", "p_device_type" "text", "p_browser" "text", "p_country_code" "text", "p_referrer_domain" "text", "p_load_time_ms" integer, "p_status_code" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."ingest_aggregate_country"("p_site_id" "uuid", "p_country" "text", "p_now" timestamp with time zone) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."ingest_aggregate_country"("p_site_id" "uuid", "p_country" "text", "p_now" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."ingest_aggregate_goal_country"("p_site_id" "uuid", "p_country" "text", "p_goal_id" "text", "p_now" timestamp with time zone) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."ingest_aggregate_goal_country"("p_site_id" "uuid", "p_country" "text", "p_goal_id" "text", "p_now" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."ingest_aggregate_hit"("p_site_id" "uuid", "p_hash" "text", "p_kind" "text", "p_path" "text", "p_referrer_domain" "text", "p_utm_source" "text", "p_utm_medium" "text", "p_utm_campaign" "text", "p_device" "text", "p_goal_id" "text", "p_goal_name" "text", "p_value" numeric, "p_now" timestamp with time zone) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."ingest_aggregate_hit"("p_site_id" "uuid", "p_hash" "text", "p_kind" "text", "p_path" "text", "p_referrer_domain" "text", "p_utm_source" "text", "p_utm_medium" "text", "p_utm_campaign" "text", "p_device" "text", "p_goal_id" "text", "p_goal_name" "text", "p_value" numeric, "p_now" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."ingest_csp_report"("p_document_path" "text", "p_directive" "text", "p_blocked" "text", "p_source" "text", "p_disposition" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."ingest_csp_report"("p_document_path" "text", "p_directive" "text", "p_blocked" "text", "p_source" "text", "p_disposition" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."ingest_gtm_audit_stats"("p_keys" "text"[], "p_counts" integer[]) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."ingest_gtm_audit_stats"("p_keys" "text"[], "p_counts" integer[]) TO "service_role";

REVOKE ALL ON FUNCTION "public"."ingest_pageview"("p_url" "text", "p_session" "text", "p_device" "text", "p_referrer" "text", "p_viewed_at" timestamp with time zone, "p_country" "text", "p_browser" "text", "p_os" "text", "p_region" "text", "p_geo_source" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."ingest_pageview"("p_url" "text", "p_session" "text", "p_device" "text", "p_referrer" "text", "p_viewed_at" timestamp with time zone, "p_country" "text", "p_browser" "text", "p_os" "text", "p_region" "text", "p_geo_source" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."is_ai_assistant_referral"("p_host" "text", "p_utm_source" "text") TO "anon";

GRANT ALL ON FUNCTION "public"."is_ai_assistant_referral"("p_host" "text", "p_utm_source" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."is_ai_assistant_referral"("p_host" "text", "p_utm_source" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."is_jurisdiction_method"("p_method" "text") TO "anon";

GRANT ALL ON FUNCTION "public"."is_jurisdiction_method"("p_method" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."is_jurisdiction_method"("p_method" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."is_org_admin"("org_id" "uuid") TO "anon";

GRANT ALL ON FUNCTION "public"."is_org_admin"("org_id" "uuid") TO "authenticated";

GRANT ALL ON FUNCTION "public"."is_org_admin"("org_id" "uuid") TO "service_role";

GRANT ALL ON FUNCTION "public"."is_org_member"("org_id" "uuid", "min_role" "public"."org_role") TO "anon";

GRANT ALL ON FUNCTION "public"."is_org_member"("org_id" "uuid", "min_role" "public"."org_role") TO "authenticated";

GRANT ALL ON FUNCTION "public"."is_org_member"("org_id" "uuid", "min_role" "public"."org_role") TO "service_role";

GRANT ALL ON FUNCTION "public"."is_paid_social_medium"("p_medium" "text") TO "anon";

GRANT ALL ON FUNCTION "public"."is_paid_social_medium"("p_medium" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."is_paid_social_medium"("p_medium" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."is_reported_channel"("p" "text") TO "anon";

GRANT ALL ON FUNCTION "public"."is_reported_channel"("p" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."is_reported_channel"("p" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."is_social_medium"("p_medium" "text") TO "anon";

GRANT ALL ON FUNCTION "public"."is_social_medium"("p_medium" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."is_social_medium"("p_medium" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."is_valid_reported_channel_map"("p" "jsonb") TO "anon";

GRANT ALL ON FUNCTION "public"."is_valid_reported_channel_map"("p" "jsonb") TO "authenticated";

GRANT ALL ON FUNCTION "public"."is_valid_reported_channel_map"("p" "jsonb") TO "service_role";

REVOKE ALL ON FUNCTION "public"."jurisdiction_decisions_retention"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."jurisdiction_decisions_retention"() TO "service_role";

GRANT ALL ON FUNCTION "public"."key_page_category"("p_path" "text") TO "anon";

GRANT ALL ON FUNCTION "public"."key_page_category"("p_path" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."key_page_category"("p_path" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."link_session_to_visitor"("p_visitor_id" "uuid", "p_site_id" "uuid", "p_session_type" "text", "p_session_id" "uuid", "p_pageviews" integer, "p_events" integer, "p_duration_seconds" integer, "p_had_conversion" boolean) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."link_session_to_visitor"("p_visitor_id" "uuid", "p_site_id" "uuid", "p_session_type" "text", "p_session_id" "uuid", "p_pageviews" integer, "p_events" integer, "p_duration_seconds" integer, "p_had_conversion" boolean) TO "service_role";

REVOKE ALL ON FUNCTION "public"."log_api_usage"("p_api_key_id" "uuid", "p_endpoint" "text", "p_method" "text", "p_status_code" integer, "p_response_time_ms" integer, "p_request_ip" "text", "p_user_agent" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."log_api_usage"("p_api_key_id" "uuid", "p_endpoint" "text", "p_method" "text", "p_status_code" integer, "p_response_time_ms" integer, "p_request_ip" "text", "p_user_agent" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."log_ga_property_change"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."log_ga_property_change"() TO "anon";

GRANT ALL ON FUNCTION "public"."log_ga_property_change"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."log_ga_property_change"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."log_jurisdiction_decision"("p_site_id" "uuid", "p_fn" "text", "p_purpose" "text", "p_country" "text", "p_rule_id" "text", "p_outcome" "text", "p_reason" "text", "p_evidence" "text", "p_enforced" boolean, "p_count" integer, "p_now" timestamp with time zone) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."log_jurisdiction_decision"("p_site_id" "uuid", "p_fn" "text", "p_purpose" "text", "p_country" "text", "p_rule_id" "text", "p_outcome" "text", "p_reason" "text", "p_evidence" "text", "p_enforced" boolean, "p_count" integer, "p_now" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."log_security_event"("p_action" "text", "p_resource_type" "text", "p_resource_id" "text", "p_details" "jsonb", "p_severity" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."log_security_event"("p_action" "text", "p_resource_type" "text", "p_resource_id" "text", "p_details" "jsonb", "p_severity" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."log_security_event"("p_action" "text", "p_resource_type" "text", "p_resource_id" "text", "p_details" "jsonb", "p_severity" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."match_bot"("p_user_agent" "text", "p_ip" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."match_bot"("p_user_agent" "text", "p_ip" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."match_ip_segment"("p_company_id" "uuid", "p_ip" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."match_ip_segment"("p_company_id" "uuid", "p_ip" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."measurement_coverage_v0"("p_from" "date", "p_to" "date") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."measurement_coverage_v0"("p_from" "date", "p_to" "date") TO "service_role";

GRANT ALL ON FUNCTION "public"."observed_channel"("p_referrer" "text", "p_utm_source" "text", "p_utm_medium" "text", "p_site_host" "text") TO "anon";

GRANT ALL ON FUNCTION "public"."observed_channel"("p_referrer" "text", "p_utm_source" "text", "p_utm_medium" "text", "p_site_host" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."observed_channel"("p_referrer" "text", "p_utm_source" "text", "p_utm_medium" "text", "p_site_host" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."path_like_prefix"("p_path" "text") TO "anon";

GRANT ALL ON FUNCTION "public"."path_like_prefix"("p_path" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."path_like_prefix"("p_path" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."pipeline_activity"("p_from" timestamp with time zone, "p_to" timestamp with time zone) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."pipeline_activity"("p_from" timestamp with time zone, "p_to" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."pipeline_freshness_cron_secret_matches"("p_secret" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."pipeline_freshness_cron_secret_matches"("p_secret" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."record_ai_usage"("p_company_id" "uuid", "p_site_id" "uuid", "p_function" "text", "p_model" "text", "p_input_tokens" integer, "p_output_tokens" integer, "p_est_cost_usd" numeric) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."record_ai_usage"("p_company_id" "uuid", "p_site_id" "uuid", "p_function" "text", "p_model" "text", "p_input_tokens" integer, "p_output_tokens" integer, "p_est_cost_usd" numeric) TO "service_role";

REVOKE ALL ON FUNCTION "public"."record_alert_email_status"("p_configured" boolean) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."record_alert_email_status"("p_configured" boolean) TO "service_role";

REVOKE ALL ON FUNCTION "public"."record_content_metrics"("p_site_id" "uuid", "p_items" "jsonb") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."record_content_metrics"("p_site_id" "uuid", "p_items" "jsonb") TO "service_role";

REVOKE ALL ON FUNCTION "public"."record_conversion_event"("p_site_id" "uuid", "p_session" "text", "p_event_name" "text", "p_event_type" "text", "p_selector" "text", "p_value" numeric, "p_reported_channel" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."record_conversion_event"("p_site_id" "uuid", "p_session" "text", "p_event_name" "text", "p_event_type" "text", "p_selector" "text", "p_value" numeric, "p_reported_channel" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."record_form_session"("p_site_id" "uuid", "p_session_id" "text", "p_form_id" "text", "p_form_name" "text", "p_form_type" "text", "p_status" "text", "p_duration_seconds" integer, "p_fields_completed" integer, "p_total_fields" integer, "p_error_count" integer, "p_device_type" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."record_form_session"("p_site_id" "uuid", "p_session_id" "text", "p_form_id" "text", "p_form_name" "text", "p_form_type" "text", "p_status" "text", "p_duration_seconds" integer, "p_fields_completed" integer, "p_total_fields" integer, "p_error_count" integer, "p_device_type" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."record_uptime_check"("p_site_id" "uuid", "p_problem" "text", "p_status" integer, "p_detail" "text", "p_snippet_found" boolean, "p_now" timestamp with time zone, "p_snippet_version" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."record_uptime_check"("p_site_id" "uuid", "p_problem" "text", "p_status" integer, "p_detail" "text", "p_snippet_found" boolean, "p_now" timestamp with time zone, "p_snippet_version" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."record_user_interaction"("p_site_id" "uuid", "p_session" "text", "p_url" "text", "p_type" "text", "p_element_tag" "text", "p_element_id" "text", "p_element_class" "text", "p_element_text" "text", "p_element_href" "text", "p_x" integer, "p_y" integer, "p_scroll" integer, "p_at" timestamp with time zone) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."record_user_interaction"("p_site_id" "uuid", "p_session" "text", "p_url" "text", "p_type" "text", "p_element_tag" "text", "p_element_id" "text", "p_element_class" "text", "p_element_text" "text", "p_element_href" "text", "p_x" integer, "p_y" integer, "p_scroll" integer, "p_at" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."refresh_agent_hourly_stats"("p_company_id" "uuid", "p_hour" timestamp with time zone) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."refresh_agent_hourly_stats"("p_company_id" "uuid", "p_hour" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."refresh_analytics_views"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."refresh_analytics_views"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."reported_channel_consent_ok"("p_site_id" "uuid", "p_session" "text", "p_path" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."reported_channel_consent_ok"("p_site_id" "uuid", "p_session" "text", "p_path" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."reported_channel_count"("p" bigint, "p_hidden" boolean) TO "anon";

GRANT ALL ON FUNCTION "public"."reported_channel_count"("p" bigint, "p_hidden" boolean) TO "authenticated";

GRANT ALL ON FUNCTION "public"."reported_channel_count"("p" bigint, "p_hidden" boolean) TO "service_role";

GRANT ALL ON FUNCTION "public"."reported_channel_total"("p" bigint) TO "anon";

GRANT ALL ON FUNCTION "public"."reported_channel_total"("p" bigint) TO "authenticated";

GRANT ALL ON FUNCTION "public"."reported_channel_total"("p" bigint) TO "service_role";

REVOKE ALL ON FUNCTION "public"."resolve_site_by_domain"("p_url" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."resolve_site_by_domain"("p_url" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."run_agent_telemetry_retention"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."run_agent_telemetry_retention"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."run_bot_detection_retention"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."run_bot_detection_retention"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."run_canary_retention"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."run_canary_retention"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."run_data_retention"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."run_data_retention"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."save_site_legal_profile"("p_site_id" "uuid", "p_establishment" "text", "p_markets" "text"[], "p_answers" "jsonb") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."save_site_legal_profile"("p_site_id" "uuid", "p_establishment" "text", "p_markets" "text"[], "p_answers" "jsonb") TO "authenticated";

GRANT ALL ON FUNCTION "public"."save_site_legal_profile"("p_site_id" "uuid", "p_establishment" "text", "p_markets" "text"[], "p_answers" "jsonb") TO "service_role";

REVOKE ALL ON FUNCTION "public"."seed_cyber_alerts"("p_site_id" "uuid") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."seed_cyber_alerts"("p_site_id" "uuid") TO "service_role";

GRANT ALL ON TABLE "public"."tracking_sessions" TO "anon";

GRANT ALL ON TABLE "public"."tracking_sessions" TO "authenticated";

GRANT ALL ON TABLE "public"."tracking_sessions" TO "service_role";

REVOKE ALL ON FUNCTION "public"."session_matches_filters"("p_session" "public"."tracking_sessions", "p_path" "text", "p_segment" "jsonb") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."session_matches_filters"("p_session" "public"."tracking_sessions", "p_path" "text", "p_segment" "jsonb") TO "service_role";

REVOKE ALL ON FUNCTION "public"."session_source_medium"("p_referrer" "text", "p_utm_source" "text", "p_utm_medium" "text", "p_site_host" "text", OUT "source" "text", OUT "medium" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."session_source_medium"("p_referrer" "text", "p_utm_source" "text", "p_utm_medium" "text", "p_site_host" "text", OUT "source" "text", OUT "medium" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."set_tracking_id"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."set_tracking_id"() TO "service_role";

GRANT ALL ON FUNCTION "public"."set_updated_at"() TO "anon";

GRANT ALL ON FUNCTION "public"."set_updated_at"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."set_updated_at"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."should_rotate_session"("p_session_id" "text", "p_site_id" "uuid") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."should_rotate_session"("p_session_id" "text", "p_site_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "public"."site_jurisdiction_tighten_set_by"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."site_jurisdiction_tighten_set_by"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."site_uptime_cron_secret_matches"("p_secret" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."site_uptime_cron_secret_matches"("p_secret" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."sites_reported_channel_enabled_at"() TO "anon";

GRANT ALL ON FUNCTION "public"."sites_reported_channel_enabled_at"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."sites_reported_channel_enabled_at"() TO "service_role";

GRANT ALL ON FUNCTION "public"."sites_set_aggregate_enabled_at"() TO "anon";

GRANT ALL ON FUNCTION "public"."sites_set_aggregate_enabled_at"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."sites_set_aggregate_enabled_at"() TO "service_role";

GRANT ALL ON FUNCTION "public"."social_network"("p_host" "text", "p_utm_source" "text") TO "anon";

GRANT ALL ON FUNCTION "public"."social_network"("p_host" "text", "p_utm_source" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."social_network"("p_host" "text", "p_utm_source" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."touch_ip_segment_updated_at"() TO "anon";

GRANT ALL ON FUNCTION "public"."touch_ip_segment_updated_at"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."touch_ip_segment_updated_at"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."touch_tracking_session"("p_site_id" "uuid", "p_session" "text", "p_at" timestamp with time zone) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."touch_tracking_session"("p_site_id" "uuid", "p_session" "text", "p_at" timestamp with time zone) TO "service_role";

REVOKE ALL ON FUNCTION "public"."tracking_check_advance"("p_from" timestamp with time zone, "p_frequency" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."tracking_check_advance"("p_from" timestamp with time zone, "p_frequency" "text") TO "service_role";

GRANT ALL ON TABLE "public"."tracking_check_tasks" TO "service_role";

GRANT SELECT ON TABLE "public"."tracking_check_tasks" TO "authenticated";

REVOKE ALL ON FUNCTION "public"."tracking_check_claim_tasks"("p_kind" "text", "p_limit" integer) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."tracking_check_claim_tasks"("p_kind" "text", "p_limit" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."tracking_check_cron_secret_matches"("p_secret" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."tracking_check_cron_secret_matches"("p_secret" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."tracking_check_enqueue_due"("p_limit" integer) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."tracking_check_enqueue_due"("p_limit" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."tracking_check_recover_stale"("p_seconds" integer) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."tracking_check_recover_stale"("p_seconds" integer) TO "service_role";

REVOKE ALL ON FUNCTION "public"."tracking_check_retention"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."tracking_check_retention"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."tracking_check_runs_to_finalize"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."tracking_check_runs_to_finalize"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."update_behavioral_updated_at"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."update_behavioral_updated_at"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."update_content_performance"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."update_content_performance"() TO "service_role";

GRANT ALL ON FUNCTION "public"."update_credential_audit_updated_at"() TO "anon";

GRANT ALL ON FUNCTION "public"."update_credential_audit_updated_at"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."update_credential_audit_updated_at"() TO "service_role";

GRANT ALL ON FUNCTION "public"."update_custom_report_updated_at"() TO "anon";

GRANT ALL ON FUNCTION "public"."update_custom_report_updated_at"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."update_custom_report_updated_at"() TO "service_role";

GRANT ALL ON FUNCTION "public"."update_dashboard_insights_updated_at"() TO "anon";

GRANT ALL ON FUNCTION "public"."update_dashboard_insights_updated_at"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."update_dashboard_insights_updated_at"() TO "service_role";

GRANT ALL ON FUNCTION "public"."update_next_send_time"() TO "anon";

GRANT ALL ON FUNCTION "public"."update_next_send_time"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."update_next_send_time"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."update_server_log_analytics_updated_at"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."update_server_log_analytics_updated_at"() TO "service_role";

GRANT ALL ON FUNCTION "public"."update_updated_at_column"() TO "anon";

GRANT ALL ON FUNCTION "public"."update_updated_at_column"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."update_updated_at_column"() TO "service_role";

GRANT ALL ON FUNCTION "public"."update_utm_segments_updated_at"() TO "anon";

GRANT ALL ON FUNCTION "public"."update_utm_segments_updated_at"() TO "authenticated";

GRANT ALL ON FUNCTION "public"."update_utm_segments_updated_at"() TO "service_role";

REVOKE ALL ON FUNCTION "public"."update_visitor_metrics"("p_visitor_id" "uuid") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."update_visitor_metrics"("p_visitor_id" "uuid") TO "service_role";

REVOKE ALL ON FUNCTION "public"."upsert_ai_agent_session"("p_site_id" "uuid", "p_session_id" "text", "p_bot_type" "text", "p_bot_name" "text", "p_url" "text", "p_is_visual_browser" boolean, "p_is_asset" boolean, "p_asset_type" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."upsert_ai_agent_session"("p_site_id" "uuid", "p_session_id" "text", "p_bot_type" "text", "p_bot_name" "text", "p_url" "text", "p_is_visual_browser" boolean, "p_is_asset" boolean, "p_asset_type" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."upsert_bot_hourly_stats"("p_company_id" "uuid", "p_bot_name" "text", "p_bot_category" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."upsert_bot_hourly_stats"("p_company_id" "uuid", "p_bot_name" "text", "p_bot_category" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."upsert_unified_visitor"("p_site_id" "uuid", "p_visitor_fingerprint" "text", "p_session_id" "text", "p_visitor_type" "text", "p_ai_agent_type" "text", "p_device_type" "text", "p_browser" "text", "p_os" "text", "p_referrer" "text", "p_utm_source" "text", "p_utm_medium" "text", "p_utm_campaign" "text", "p_country_code" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."upsert_unified_visitor"("p_site_id" "uuid", "p_visitor_fingerprint" "text", "p_session_id" "text", "p_visitor_type" "text", "p_ai_agent_type" "text", "p_device_type" "text", "p_browser" "text", "p_os" "text", "p_referrer" "text", "p_utm_source" "text", "p_utm_medium" "text", "p_utm_campaign" "text", "p_country_code" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."upsert_user_identity"("p_site_id" "uuid", "p_user_hash" "text", "p_session_id" "text", "p_revenue" numeric) FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."upsert_user_identity"("p_site_id" "uuid", "p_user_hash" "text", "p_session_id" "text", "p_revenue" numeric) TO "service_role";

GRANT ALL ON TABLE "public"."uptime_alerts" TO "service_role";

GRANT SELECT ON TABLE "public"."uptime_alerts" TO "authenticated";

REVOKE ALL ON FUNCTION "public"."uptime_alerts_to_email"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."uptime_alerts_to_email"() TO "service_role";

GRANT ALL ON FUNCTION "public"."url_path_key"("p_url" "text") TO "anon";

GRANT ALL ON FUNCTION "public"."url_path_key"("p_url" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."url_path_key"("p_url" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."validate_api_key"("p_key_hash" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."validate_api_key"("p_key_hash" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."validate_consent_for_tracking"("p_site_id" "uuid", "p_session_id" "text", "p_consent_type" "text") FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."validate_consent_for_tracking"("p_site_id" "uuid", "p_session_id" "text", "p_consent_type" "text") TO "service_role";

GRANT ALL ON FUNCTION "public"."validate_email"("email_input" "text") TO "anon";

GRANT ALL ON FUNCTION "public"."validate_email"("email_input" "text") TO "authenticated";

GRANT ALL ON FUNCTION "public"."validate_email"("email_input" "text") TO "service_role";

REVOKE ALL ON FUNCTION "public"."waitlist_retention"() FROM PUBLIC;

GRANT ALL ON FUNCTION "public"."waitlist_retention"() TO "service_role";

GRANT ALL ON TABLE "public"."ab_test_assignments" TO "anon";

GRANT ALL ON TABLE "public"."ab_test_assignments" TO "authenticated";

GRANT ALL ON TABLE "public"."ab_test_assignments" TO "service_role";

GRANT ALL ON TABLE "public"."ab_test_results" TO "anon";

GRANT ALL ON TABLE "public"."ab_test_results" TO "authenticated";

GRANT ALL ON TABLE "public"."ab_test_results" TO "service_role";

GRANT ALL ON TABLE "public"."ab_test_variants" TO "anon";

GRANT ALL ON TABLE "public"."ab_test_variants" TO "authenticated";

GRANT ALL ON TABLE "public"."ab_test_variants" TO "service_role";

GRANT ALL ON TABLE "public"."ab_tests" TO "anon";

GRANT ALL ON TABLE "public"."ab_tests" TO "authenticated";

GRANT ALL ON TABLE "public"."ab_tests" TO "service_role";

GRANT ALL ON TABLE "public"."agent_activity_log" TO "anon";

GRANT ALL ON TABLE "public"."agent_activity_log" TO "authenticated";

GRANT ALL ON TABLE "public"."agent_activity_log" TO "service_role";

GRANT ALL ON TABLE "public"."agent_definitions" TO "service_role";

GRANT SELECT ON TABLE "public"."agent_definitions" TO "authenticated";

GRANT ALL ON TABLE "public"."agent_hourly_stats" TO "service_role";

GRANT SELECT ON TABLE "public"."agent_hourly_stats" TO "authenticated";

GRANT ALL ON TABLE "public"."agent_macros" TO "anon";

GRANT ALL ON TABLE "public"."agent_macros" TO "authenticated";

GRANT ALL ON TABLE "public"."agent_macros" TO "service_role";

GRANT ALL ON TABLE "public"."agent_model_pricing" TO "service_role";

GRANT SELECT ON TABLE "public"."agent_model_pricing" TO "authenticated";

GRANT ALL ON TABLE "public"."agent_registry" TO "anon";

GRANT ALL ON TABLE "public"."agent_registry" TO "authenticated";

GRANT ALL ON TABLE "public"."agent_registry" TO "service_role";

GRANT ALL ON TABLE "public"."agent_runs" TO "anon";

GRANT ALL ON TABLE "public"."agent_runs" TO "authenticated";

GRANT ALL ON TABLE "public"."agent_runs" TO "service_role";

GRANT ALL ON TABLE "public"."agent_spans" TO "service_role";

GRANT SELECT ON TABLE "public"."agent_spans" TO "authenticated";

GRANT ALL ON TABLE "public"."aggregate_conversions_daily" TO "service_role";

GRANT SELECT ON TABLE "public"."aggregate_conversions_daily" TO "authenticated";

GRANT ALL ON TABLE "public"."aggregate_countries_daily" TO "anon";

GRANT ALL ON TABLE "public"."aggregate_countries_daily" TO "authenticated";

GRANT ALL ON TABLE "public"."aggregate_countries_daily" TO "service_role";

GRANT ALL ON TABLE "public"."aggregate_filtered_daily" TO "service_role";

GRANT SELECT ON TABLE "public"."aggregate_filtered_daily" TO "authenticated";

GRANT ALL ON TABLE "public"."aggregate_goal_countries_daily" TO "service_role";

GRANT SELECT ON TABLE "public"."aggregate_goal_countries_daily" TO "authenticated";

GRANT ALL ON TABLE "public"."aggregate_pages_daily" TO "service_role";

GRANT SELECT ON TABLE "public"."aggregate_pages_daily" TO "authenticated";

GRANT ALL ON TABLE "public"."aggregate_salts" TO "service_role";

GRANT ALL ON TABLE "public"."aggregate_sources_daily" TO "service_role";

GRANT SELECT ON TABLE "public"."aggregate_sources_daily" TO "authenticated";

GRANT ALL ON TABLE "public"."aggregate_visitors" TO "service_role";

GRANT ALL ON TABLE "public"."ai_agent_journey_steps" TO "anon";

GRANT ALL ON TABLE "public"."ai_agent_journey_steps" TO "authenticated";

GRANT ALL ON TABLE "public"."ai_agent_journey_steps" TO "service_role";

GRANT ALL ON TABLE "public"."ai_agent_sessions" TO "anon";

GRANT ALL ON TABLE "public"."ai_agent_sessions" TO "authenticated";

GRANT ALL ON TABLE "public"."ai_agent_sessions" TO "service_role";

GRANT ALL ON TABLE "public"."ai_bot_analysis" TO "anon";

GRANT ALL ON TABLE "public"."ai_bot_analysis" TO "authenticated";

GRANT ALL ON TABLE "public"."ai_bot_analysis" TO "service_role";

GRANT ALL ON TABLE "public"."ai_bot_probe_signals" TO "anon";

GRANT ALL ON TABLE "public"."ai_bot_probe_signals" TO "authenticated";

GRANT ALL ON TABLE "public"."ai_bot_probe_signals" TO "service_role";

GRANT ALL ON TABLE "public"."ai_bot_probe_signals_citation_archive_20261212" TO "service_role";

GRANT ALL ON TABLE "public"."ai_bot_traffic" TO "anon";

GRANT ALL ON TABLE "public"."ai_bot_traffic" TO "authenticated";

GRANT ALL ON TABLE "public"."ai_bot_traffic" TO "service_role";

GRANT ALL ON TABLE "public"."ai_bot_traffic_citation_archive_20261212" TO "service_role";

GRANT ALL ON TABLE "public"."ai_citations_archive_20261212" TO "service_role";

GRANT ALL ON TABLE "public"."ai_conversion_goals" TO "anon";

GRANT ALL ON TABLE "public"."ai_conversion_goals" TO "authenticated";

GRANT ALL ON TABLE "public"."ai_conversion_goals" TO "service_role";

GRANT ALL ON TABLE "public"."ai_search_traffic" TO "anon";

GRANT ALL ON TABLE "public"."ai_search_traffic" TO "authenticated";

GRANT ALL ON TABLE "public"."ai_search_traffic" TO "service_role";

GRANT ALL ON TABLE "public"."ai_usage" TO "anon";

GRANT ALL ON TABLE "public"."ai_usage" TO "authenticated";

GRANT ALL ON TABLE "public"."ai_usage" TO "service_role";

GRANT ALL ON TABLE "public"."alert_email_status" TO "service_role";

GRANT SELECT ON TABLE "public"."alert_email_status" TO "authenticated";

GRANT ALL ON TABLE "public"."analytics_summary" TO "anon";

GRANT ALL ON TABLE "public"."analytics_summary" TO "authenticated";

GRANT ALL ON TABLE "public"."analytics_summary" TO "service_role";

GRANT ALL ON TABLE "public"."api_key_usage" TO "anon";

GRANT ALL ON TABLE "public"."api_key_usage" TO "authenticated";

GRANT ALL ON TABLE "public"."api_key_usage" TO "service_role";

GRANT ALL ON SEQUENCE "public"."api_key_usage_id_seq" TO "anon";

GRANT ALL ON SEQUENCE "public"."api_key_usage_id_seq" TO "authenticated";

GRANT ALL ON SEQUENCE "public"."api_key_usage_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."api_keys" TO "anon";

GRANT ALL ON TABLE "public"."api_keys" TO "authenticated";

GRANT ALL ON TABLE "public"."api_keys" TO "service_role";

GRANT ALL ON TABLE "public"."behavioral_alerts" TO "anon";

GRANT ALL ON TABLE "public"."behavioral_alerts" TO "authenticated";

GRANT ALL ON TABLE "public"."behavioral_alerts" TO "service_role";

GRANT ALL ON TABLE "public"."behavioral_incidents" TO "anon";

GRANT ALL ON TABLE "public"."behavioral_incidents" TO "authenticated";

GRANT ALL ON TABLE "public"."behavioral_incidents" TO "service_role";

GRANT ALL ON TABLE "public"."bot_catalog" TO "anon";

GRANT ALL ON TABLE "public"."bot_catalog" TO "authenticated";

GRANT ALL ON TABLE "public"."bot_catalog" TO "service_role";

GRANT ALL ON TABLE "public"."bot_detections" TO "anon";

GRANT ALL ON TABLE "public"."bot_detections" TO "authenticated";

GRANT ALL ON TABLE "public"."bot_detections" TO "service_role";

GRANT ALL ON TABLE "public"."bot_hourly_stats" TO "anon";

GRANT ALL ON TABLE "public"."bot_hourly_stats" TO "authenticated";

GRANT ALL ON TABLE "public"."bot_hourly_stats" TO "service_role";

GRANT ALL ON TABLE "public"."campaign_performance" TO "anon";

GRANT ALL ON TABLE "public"."campaign_performance" TO "authenticated";

GRANT ALL ON TABLE "public"."campaign_performance" TO "service_role";

GRANT ALL ON TABLE "public"."canary_hits" TO "service_role";

GRANT SELECT ON TABLE "public"."canary_hits" TO "authenticated";

GRANT ALL ON TABLE "public"."cloudflare_analytics" TO "anon";

GRANT ALL ON TABLE "public"."cloudflare_analytics" TO "authenticated";

GRANT ALL ON TABLE "public"."cloudflare_analytics" TO "service_role";

GRANT ALL ON TABLE "public"."cloudflare_traffic" TO "anon";

GRANT ALL ON TABLE "public"."cloudflare_traffic" TO "authenticated";

GRANT ALL ON TABLE "public"."cloudflare_traffic" TO "service_role";

GRANT ALL ON TABLE "public"."cohort_members" TO "anon";

GRANT ALL ON TABLE "public"."cohort_members" TO "authenticated";

GRANT ALL ON TABLE "public"."cohort_members" TO "service_role";

GRANT ALL ON TABLE "public"."cohort_retention" TO "anon";

GRANT ALL ON TABLE "public"."cohort_retention" TO "authenticated";

GRANT ALL ON TABLE "public"."cohort_retention" TO "service_role";

GRANT ALL ON TABLE "public"."cohorts" TO "anon";

GRANT ALL ON TABLE "public"."cohorts" TO "authenticated";

GRANT ALL ON TABLE "public"."cohorts" TO "service_role";

GRANT ALL ON TABLE "public"."companies" TO "anon";

GRANT ALL ON TABLE "public"."companies" TO "authenticated";

GRANT ALL ON TABLE "public"."companies" TO "service_role";

GRANT ALL ON TABLE "public"."company_integrations" TO "anon";

GRANT ALL ON TABLE "public"."company_integrations" TO "authenticated";

GRANT ALL ON TABLE "public"."company_integrations" TO "service_role";

GRANT ALL ON TABLE "public"."company_secrets" TO "anon";

GRANT ALL ON TABLE "public"."company_secrets" TO "authenticated";

GRANT ALL ON TABLE "public"."company_secrets" TO "service_role";

GRANT ALL ON TABLE "public"."consent_validations" TO "anon";

GRANT ALL ON TABLE "public"."consent_validations" TO "authenticated";

GRANT ALL ON TABLE "public"."consent_validations" TO "service_role";

GRANT ALL ON TABLE "public"."content_elements" TO "anon";

GRANT ALL ON TABLE "public"."content_elements" TO "authenticated";

GRANT ALL ON TABLE "public"."content_elements" TO "service_role";

GRANT ALL ON TABLE "public"."content_heatmap_points" TO "anon";

GRANT ALL ON TABLE "public"."content_heatmap_points" TO "authenticated";

GRANT ALL ON TABLE "public"."content_heatmap_points" TO "service_role";

GRANT ALL ON TABLE "public"."content_interactions" TO "anon";

GRANT ALL ON TABLE "public"."content_interactions" TO "authenticated";

GRANT ALL ON TABLE "public"."content_interactions" TO "service_role";

GRANT ALL ON SEQUENCE "public"."content_interactions_id_seq" TO "anon";

GRANT ALL ON SEQUENCE "public"."content_interactions_id_seq" TO "authenticated";

GRANT ALL ON SEQUENCE "public"."content_interactions_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."content_performance" TO "anon";

GRANT ALL ON TABLE "public"."content_performance" TO "authenticated";

GRANT ALL ON TABLE "public"."content_performance" TO "service_role";

GRANT ALL ON TABLE "public"."content_recommendations" TO "anon";

GRANT ALL ON TABLE "public"."content_recommendations" TO "authenticated";

GRANT ALL ON TABLE "public"."content_recommendations" TO "service_role";

GRANT ALL ON TABLE "public"."conversion_events" TO "anon";

GRANT ALL ON TABLE "public"."conversion_events" TO "authenticated";

GRANT ALL ON TABLE "public"."conversion_events" TO "service_role";

GRANT ALL ON TABLE "public"."conversion_reported_channel" TO "service_role";

GRANT ALL ON TABLE "public"."cookie_consents" TO "anon";

GRANT ALL ON TABLE "public"."cookie_consents" TO "authenticated";

GRANT ALL ON TABLE "public"."cookie_consents" TO "service_role";

GRANT ALL ON TABLE "public"."cookie_definitions" TO "anon";

GRANT ALL ON TABLE "public"."cookie_definitions" TO "authenticated";

GRANT ALL ON TABLE "public"."cookie_definitions" TO "service_role";

GRANT ALL ON SEQUENCE "public"."cookie_definitions_id_seq" TO "anon";

GRANT ALL ON SEQUENCE "public"."cookie_definitions_id_seq" TO "authenticated";

GRANT ALL ON SEQUENCE "public"."cookie_definitions_id_seq" TO "service_role";

GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE ON TABLE "public"."credential_audit" TO "anon";

GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE ON TABLE "public"."credential_audit" TO "authenticated";

GRANT ALL ON TABLE "public"."credential_audit" TO "service_role";

GRANT ALL ON TABLE "public"."csp_reports" TO "service_role";

GRANT ALL ON TABLE "public"."custom_dimensions" TO "anon";

GRANT ALL ON TABLE "public"."custom_dimensions" TO "authenticated";

GRANT ALL ON TABLE "public"."custom_dimensions" TO "service_role";

GRANT ALL ON TABLE "public"."custom_reports" TO "anon";

GRANT ALL ON TABLE "public"."custom_reports" TO "authenticated";

GRANT ALL ON TABLE "public"."custom_reports" TO "service_role";

GRANT ALL ON TABLE "public"."daily_site_stats" TO "anon";

GRANT ALL ON TABLE "public"."daily_site_stats" TO "authenticated";

GRANT ALL ON TABLE "public"."daily_site_stats" TO "service_role";

GRANT ALL ON TABLE "public"."dashboard_insights" TO "anon";

GRANT ALL ON TABLE "public"."dashboard_insights" TO "authenticated";

GRANT ALL ON TABLE "public"."dashboard_insights" TO "service_role";

GRANT ALL ON TABLE "public"."dashboard_saved_filters" TO "anon";

GRANT ALL ON TABLE "public"."dashboard_saved_filters" TO "authenticated";

GRANT ALL ON TABLE "public"."dashboard_saved_filters" TO "service_role";

GRANT ALL ON TABLE "public"."data_requests" TO "anon";

GRANT ALL ON TABLE "public"."data_requests" TO "authenticated";

GRANT ALL ON TABLE "public"."data_requests" TO "service_role";

GRANT ALL ON TABLE "public"."detected_cookies" TO "anon";

GRANT ALL ON TABLE "public"."detected_cookies" TO "authenticated";

GRANT ALL ON TABLE "public"."detected_cookies" TO "service_role";

GRANT ALL ON TABLE "public"."detected_scripts" TO "anon";

GRANT ALL ON TABLE "public"."detected_scripts" TO "authenticated";

GRANT ALL ON TABLE "public"."detected_scripts" TO "service_role";

GRANT ALL ON TABLE "public"."ecommerce_events" TO "anon";

GRANT ALL ON TABLE "public"."ecommerce_events" TO "authenticated";

GRANT ALL ON TABLE "public"."ecommerce_events" TO "service_role";

GRANT ALL ON TABLE "public"."event_debug_log" TO "anon";

GRANT ALL ON TABLE "public"."event_debug_log" TO "authenticated";

GRANT ALL ON TABLE "public"."event_debug_log" TO "service_role";

GRANT ALL ON TABLE "public"."event_queue" TO "anon";

GRANT ALL ON TABLE "public"."event_queue" TO "authenticated";

GRANT ALL ON TABLE "public"."event_queue" TO "service_role";

GRANT ALL ON SEQUENCE "public"."event_queue_id_seq" TO "anon";

GRANT ALL ON SEQUENCE "public"."event_queue_id_seq" TO "authenticated";

GRANT ALL ON SEQUENCE "public"."event_queue_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."export_jobs" TO "anon";

GRANT ALL ON TABLE "public"."export_jobs" TO "authenticated";

GRANT ALL ON TABLE "public"."export_jobs" TO "service_role";

GRANT ALL ON TABLE "public"."form_analytics" TO "anon";

GRANT ALL ON TABLE "public"."form_analytics" TO "authenticated";

GRANT ALL ON TABLE "public"."form_analytics" TO "service_role";

GRANT ALL ON TABLE "public"."form_field_analytics" TO "anon";

GRANT ALL ON TABLE "public"."form_field_analytics" TO "authenticated";

GRANT ALL ON TABLE "public"."form_field_analytics" TO "service_role";

GRANT ALL ON TABLE "public"."form_field_interactions" TO "anon";

GRANT ALL ON TABLE "public"."form_field_interactions" TO "authenticated";

GRANT ALL ON TABLE "public"."form_field_interactions" TO "service_role";

GRANT ALL ON TABLE "public"."form_registry" TO "anon";

GRANT ALL ON TABLE "public"."form_registry" TO "authenticated";

GRANT ALL ON TABLE "public"."form_registry" TO "service_role";

GRANT ALL ON TABLE "public"."form_sessions" TO "anon";

GRANT ALL ON TABLE "public"."form_sessions" TO "authenticated";

GRANT ALL ON TABLE "public"."form_sessions" TO "service_role";

GRANT ALL ON TABLE "public"."funnel_analytics" TO "anon";

GRANT ALL ON TABLE "public"."funnel_analytics" TO "authenticated";

GRANT ALL ON TABLE "public"."funnel_analytics" TO "service_role";

GRANT ALL ON TABLE "public"."funnels" TO "anon";

GRANT ALL ON TABLE "public"."funnels" TO "authenticated";

GRANT ALL ON TABLE "public"."funnels" TO "service_role";

GRANT ALL ON TABLE "public"."ga_property_changes" TO "service_role";

GRANT ALL ON SEQUENCE "public"."ga_property_changes_id_seq" TO "anon";

GRANT ALL ON SEQUENCE "public"."ga_property_changes_id_seq" TO "authenticated";

GRANT ALL ON SEQUENCE "public"."ga_property_changes_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."gdpr_settings" TO "anon";

GRANT ALL ON TABLE "public"."gdpr_settings" TO "authenticated";

GRANT ALL ON TABLE "public"."gdpr_settings" TO "service_role";

GRANT ALL ON TABLE "public"."geo_audits" TO "anon";

GRANT ALL ON TABLE "public"."geo_audits" TO "authenticated";

GRANT ALL ON TABLE "public"."geo_audits" TO "service_role";

GRANT ALL ON TABLE "public"."geo_latest_audits" TO "anon";

GRANT ALL ON TABLE "public"."geo_latest_audits" TO "authenticated";

GRANT ALL ON TABLE "public"."geo_latest_audits" TO "service_role";

GRANT ALL ON TABLE "public"."geoheatmap_density" TO "anon";

GRANT ALL ON TABLE "public"."geoheatmap_density" TO "authenticated";

GRANT ALL ON TABLE "public"."geoheatmap_density" TO "service_role";

GRANT ALL ON TABLE "public"."geolocation_aggregates" TO "anon";

GRANT ALL ON TABLE "public"."geolocation_aggregates" TO "authenticated";

GRANT ALL ON TABLE "public"."geolocation_aggregates" TO "service_role";

GRANT ALL ON TABLE "public"."geolocation_clusters" TO "anon";

GRANT ALL ON TABLE "public"."geolocation_clusters" TO "authenticated";

GRANT ALL ON TABLE "public"."geolocation_clusters" TO "service_role";

GRANT ALL ON TABLE "public"."geolocation_hierarchy" TO "anon";

GRANT ALL ON TABLE "public"."geolocation_hierarchy" TO "authenticated";

GRANT ALL ON TABLE "public"."geolocation_hierarchy" TO "service_role";

GRANT ALL ON TABLE "public"."google_ads_connections" TO "service_role";

GRANT SELECT ON TABLE "public"."google_ads_connections" TO "authenticated";

GRANT ALL ON TABLE "public"."google_ads_tokens" TO "service_role";

GRANT ALL ON TABLE "public"."gsc_ai_data" TO "anon";

GRANT ALL ON TABLE "public"."gsc_ai_data" TO "authenticated";

GRANT ALL ON TABLE "public"."gsc_ai_data" TO "service_role";

GRANT ALL ON TABLE "public"."gsc_data" TO "anon";

GRANT ALL ON TABLE "public"."gsc_data" TO "authenticated";

GRANT ALL ON TABLE "public"."gsc_data" TO "service_role";

GRANT ALL ON TABLE "public"."gtm_audit_stats_daily" TO "service_role";

GRANT ALL ON TABLE "public"."heatmap_data" TO "anon";

GRANT ALL ON TABLE "public"."heatmap_data" TO "authenticated";

GRANT ALL ON TABLE "public"."heatmap_data" TO "service_role";

GRANT ALL ON TABLE "public"."ip_segments" TO "anon";

GRANT ALL ON TABLE "public"."ip_segments" TO "authenticated";

GRANT ALL ON TABLE "public"."ip_segments" TO "service_role";

GRANT ALL ON TABLE "public"."jurisdiction_decisions_daily" TO "service_role";

GRANT SELECT ON TABLE "public"."jurisdiction_decisions_daily" TO "authenticated";

GRANT ALL ON TABLE "public"."jurisdiction_exceptions" TO "service_role";

GRANT SELECT ON TABLE "public"."jurisdiction_exceptions" TO "authenticated";

GRANT ALL ON TABLE "public"."jurisdiction_test_sites" TO "service_role";

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."jurisdiction_test_sites" TO "authenticated";

GRANT ALL ON TABLE "public"."kpi_ai_insights" TO "anon";

GRANT ALL ON TABLE "public"."kpi_ai_insights" TO "authenticated";

GRANT ALL ON TABLE "public"."kpi_ai_insights" TO "service_role";

GRANT ALL ON TABLE "public"."kpi_comments" TO "anon";

GRANT ALL ON TABLE "public"."kpi_comments" TO "authenticated";

GRANT ALL ON TABLE "public"."kpi_comments" TO "service_role";

GRANT ALL ON TABLE "public"."leads" TO "anon";

GRANT ALL ON TABLE "public"."leads" TO "authenticated";

GRANT ALL ON TABLE "public"."leads" TO "service_role";

GRANT ALL ON TABLE "public"."link_click_counts" TO "anon";

GRANT ALL ON TABLE "public"."link_click_counts" TO "authenticated";

GRANT ALL ON TABLE "public"."link_click_counts" TO "service_role";

GRANT ALL ON TABLE "public"."page_views" TO "anon";

GRANT ALL ON TABLE "public"."page_views" TO "authenticated";

GRANT ALL ON TABLE "public"."page_views" TO "service_role";

GRANT INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."mv_top_pages" TO "anon";

GRANT INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,UPDATE ON TABLE "public"."mv_top_pages" TO "authenticated";

GRANT ALL ON TABLE "public"."mv_top_pages" TO "service_role";

GRANT ALL ON TABLE "public"."navigation_analytics" TO "anon";

GRANT ALL ON TABLE "public"."navigation_analytics" TO "authenticated";

GRANT ALL ON TABLE "public"."navigation_analytics" TO "service_role";

GRANT ALL ON TABLE "public"."navigation_menus" TO "anon";

GRANT ALL ON TABLE "public"."navigation_menus" TO "authenticated";

GRANT ALL ON TABLE "public"."navigation_menus" TO "service_role";

GRANT ALL ON TABLE "public"."notification_channels" TO "anon";

GRANT ALL ON TABLE "public"."notification_channels" TO "authenticated";

GRANT ALL ON TABLE "public"."notification_channels" TO "service_role";

GRANT ALL ON TABLE "public"."organization_members" TO "anon";

GRANT ALL ON TABLE "public"."organization_members" TO "authenticated";

GRANT ALL ON TABLE "public"."organization_members" TO "service_role";

GRANT ALL ON TABLE "public"."organizations" TO "anon";

GRANT ALL ON TABLE "public"."organizations" TO "authenticated";

GRANT ALL ON TABLE "public"."organizations" TO "service_role";

GRANT SELECT,INSERT,REFERENCES,TRIGGER ON TABLE "public"."policy_confirmations" TO "authenticated";

GRANT ALL ON TABLE "public"."policy_confirmations" TO "service_role";

GRANT ALL ON TABLE "public"."profiles" TO "anon";

GRANT ALL ON TABLE "public"."profiles" TO "authenticated";

GRANT ALL ON TABLE "public"."profiles" TO "service_role";

GRANT ALL ON TABLE "public"."rate_limit_buckets" TO "service_role";

GRANT ALL ON TABLE "public"."remarketing_settings" TO "anon";

GRANT ALL ON TABLE "public"."remarketing_settings" TO "authenticated";

GRANT ALL ON TABLE "public"."remarketing_settings" TO "service_role";

GRANT ALL ON TABLE "public"."saml_configurations" TO "anon";

GRANT ALL ON TABLE "public"."saml_configurations" TO "authenticated";

GRANT ALL ON TABLE "public"."saml_configurations" TO "service_role";

GRANT ALL ON TABLE "public"."saml_sessions" TO "anon";

GRANT ALL ON TABLE "public"."saml_sessions" TO "authenticated";

GRANT ALL ON TABLE "public"."saml_sessions" TO "service_role";

GRANT ALL ON TABLE "public"."scheduled_reports" TO "anon";

GRANT ALL ON TABLE "public"."scheduled_reports" TO "authenticated";

GRANT ALL ON TABLE "public"."scheduled_reports" TO "service_role";

GRANT ALL ON TABLE "public"."scroll_depth" TO "anon";

GRANT ALL ON TABLE "public"."scroll_depth" TO "authenticated";

GRANT ALL ON TABLE "public"."scroll_depth" TO "service_role";

GRANT ALL ON TABLE "public"."security_audit_log" TO "anon";

GRANT ALL ON TABLE "public"."security_audit_log" TO "authenticated";

GRANT ALL ON TABLE "public"."security_audit_log" TO "service_role";

GRANT ALL ON TABLE "public"."segment_members" TO "anon";

GRANT ALL ON TABLE "public"."segment_members" TO "authenticated";

GRANT ALL ON TABLE "public"."segment_members" TO "service_role";

GRANT ALL ON TABLE "public"."segment_performance" TO "anon";

GRANT ALL ON TABLE "public"."segment_performance" TO "authenticated";

GRANT ALL ON TABLE "public"."segment_performance" TO "service_role";

GRANT ALL ON TABLE "public"."segments" TO "anon";

GRANT ALL ON TABLE "public"."segments" TO "authenticated";

GRANT ALL ON TABLE "public"."segments" TO "service_role";

GRANT ALL ON TABLE "public"."sentrisk_proposals" TO "service_role";

GRANT ALL ON TABLE "public"."server_log_analytics" TO "anon";

GRANT ALL ON TABLE "public"."server_log_analytics" TO "authenticated";

GRANT ALL ON TABLE "public"."server_log_analytics" TO "service_role";

GRANT ALL ON TABLE "public"."server_log_imports" TO "anon";

GRANT ALL ON TABLE "public"."server_log_imports" TO "authenticated";

GRANT ALL ON TABLE "public"."server_log_imports" TO "service_role";

GRANT ALL ON TABLE "public"."session_recording_events" TO "anon";

GRANT ALL ON TABLE "public"."session_recording_events" TO "authenticated";

GRANT ALL ON TABLE "public"."session_recording_events" TO "service_role";

GRANT ALL ON SEQUENCE "public"."session_recording_events_id_seq" TO "anon";

GRANT ALL ON SEQUENCE "public"."session_recording_events_id_seq" TO "authenticated";

GRANT ALL ON SEQUENCE "public"."session_recording_events_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."session_recording_settings" TO "anon";

GRANT ALL ON TABLE "public"."session_recording_settings" TO "authenticated";

GRANT ALL ON TABLE "public"."session_recording_settings" TO "service_role";

GRANT ALL ON TABLE "public"."session_recordings" TO "anon";

GRANT ALL ON TABLE "public"."session_recordings" TO "authenticated";

GRANT ALL ON TABLE "public"."session_recordings" TO "service_role";

GRANT ALL ON TABLE "public"."site_google_credentials" TO "service_role";

GRANT DELETE ON TABLE "public"."site_google_credentials" TO "authenticated";

GRANT SELECT("id") ON TABLE "public"."site_google_credentials" TO "authenticated";

GRANT SELECT("site_id") ON TABLE "public"."site_google_credentials" TO "authenticated";

GRANT SELECT("property_url") ON TABLE "public"."site_google_credentials" TO "authenticated";

GRANT SELECT("last_sync_at") ON TABLE "public"."site_google_credentials" TO "authenticated";

GRANT SELECT("is_active"),UPDATE("is_active") ON TABLE "public"."site_google_credentials" TO "authenticated";

GRANT SELECT("created_at") ON TABLE "public"."site_google_credentials" TO "authenticated";

GRANT SELECT("brand_keywords"),UPDATE("brand_keywords") ON TABLE "public"."site_google_credentials" TO "authenticated";

GRANT ALL ON TABLE "public"."site_integrations" TO "anon";

GRANT ALL ON TABLE "public"."site_integrations" TO "authenticated";

GRANT ALL ON TABLE "public"."site_integrations" TO "service_role";

GRANT ALL ON TABLE "public"."site_jurisdiction_tighten" TO "service_role";

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE "public"."site_jurisdiction_tighten" TO "authenticated";

GRANT ALL ON TABLE "public"."site_legal_profile_log" TO "service_role";

GRANT SELECT ON TABLE "public"."site_legal_profile_log" TO "authenticated";

GRANT ALL ON SEQUENCE "public"."site_legal_profile_log_id_seq" TO "anon";

GRANT ALL ON SEQUENCE "public"."site_legal_profile_log_id_seq" TO "authenticated";

GRANT ALL ON SEQUENCE "public"."site_legal_profile_log_id_seq" TO "service_role";

GRANT ALL ON TABLE "public"."site_legal_profiles" TO "service_role";

GRANT SELECT ON TABLE "public"."site_legal_profiles" TO "authenticated";

GRANT ALL ON TABLE "public"."site_uptime" TO "service_role";

GRANT SELECT ON TABLE "public"."site_uptime" TO "authenticated";

GRANT ALL ON TABLE "public"."sites" TO "anon";

GRANT ALL ON TABLE "public"."sites" TO "authenticated";

GRANT ALL ON TABLE "public"."sites" TO "service_role";

GRANT ALL ON TABLE "public"."subscribers" TO "anon";

GRANT ALL ON TABLE "public"."subscribers" TO "authenticated";

GRANT ALL ON TABLE "public"."subscribers" TO "service_role";

GRANT ALL ON TABLE "public"."tag_audit_log" TO "anon";

GRANT ALL ON TABLE "public"."tag_audit_log" TO "authenticated";

GRANT ALL ON TABLE "public"."tag_audit_log" TO "service_role";

GRANT ALL ON TABLE "public"."tag_data_layer" TO "anon";

GRANT ALL ON TABLE "public"."tag_data_layer" TO "authenticated";

GRANT ALL ON TABLE "public"."tag_data_layer" TO "service_role";

GRANT ALL ON TABLE "public"."tag_firing_rules" TO "anon";

GRANT ALL ON TABLE "public"."tag_firing_rules" TO "authenticated";

GRANT ALL ON TABLE "public"."tag_firing_rules" TO "service_role";

GRANT ALL ON TABLE "public"."tag_publications" TO "anon";

GRANT ALL ON TABLE "public"."tag_publications" TO "authenticated";

GRANT ALL ON TABLE "public"."tag_publications" TO "service_role";

GRANT ALL ON TABLE "public"."tag_templates" TO "anon";

GRANT ALL ON TABLE "public"."tag_templates" TO "authenticated";

GRANT ALL ON TABLE "public"."tag_templates" TO "service_role";

GRANT ALL ON TABLE "public"."tag_test_results" TO "anon";

GRANT ALL ON TABLE "public"."tag_test_results" TO "authenticated";

GRANT ALL ON TABLE "public"."tag_test_results" TO "service_role";

GRANT ALL ON TABLE "public"."tag_versions" TO "anon";

GRANT ALL ON TABLE "public"."tag_versions" TO "authenticated";

GRANT ALL ON TABLE "public"."tag_versions" TO "service_role";

GRANT ALL ON TABLE "public"."tags" TO "anon";

GRANT ALL ON TABLE "public"."tags" TO "authenticated";

GRANT ALL ON TABLE "public"."tags" TO "service_role";

GRANT ALL ON TABLE "public"."tracking_check_findings" TO "service_role";

GRANT SELECT ON TABLE "public"."tracking_check_findings" TO "authenticated";

GRANT UPDATE("verified_by") ON TABLE "public"."tracking_check_findings" TO "authenticated";

GRANT UPDATE("verified_at") ON TABLE "public"."tracking_check_findings" TO "authenticated";

GRANT ALL ON TABLE "public"."tracking_check_observations" TO "service_role";

GRANT SELECT ON TABLE "public"."tracking_check_observations" TO "authenticated";

GRANT ALL ON TABLE "public"."tracking_check_runs" TO "service_role";

GRANT DELETE ON TABLE "public"."tracking_check_runs" TO "authenticated";

GRANT SELECT("id") ON TABLE "public"."tracking_check_runs" TO "authenticated";

GRANT SELECT("user_id") ON TABLE "public"."tracking_check_runs" TO "authenticated";

GRANT SELECT("mode") ON TABLE "public"."tracking_check_runs" TO "authenticated";

GRANT SELECT("baseline_url") ON TABLE "public"."tracking_check_runs" TO "authenticated";

GRANT SELECT("target_url") ON TABLE "public"."tracking_check_runs" TO "authenticated";

GRANT SELECT("policy") ON TABLE "public"."tracking_check_runs" TO "authenticated";

GRANT SELECT("pages") ON TABLE "public"."tracking_check_runs" TO "authenticated";

GRANT SELECT("status") ON TABLE "public"."tracking_check_runs" TO "authenticated";

GRANT SELECT("error") ON TABLE "public"."tracking_check_runs" TO "authenticated";

GRANT SELECT("summary") ON TABLE "public"."tracking_check_runs" TO "authenticated";

GRANT SELECT("share_token") ON TABLE "public"."tracking_check_runs" TO "authenticated";

GRANT SELECT("share_expires_at") ON TABLE "public"."tracking_check_runs" TO "authenticated";

GRANT SELECT("created_at") ON TABLE "public"."tracking_check_runs" TO "authenticated";

GRANT SELECT("finished_at") ON TABLE "public"."tracking_check_runs" TO "authenticated";

GRANT SELECT("trigger") ON TABLE "public"."tracking_check_runs" TO "authenticated";

GRANT SELECT("requires_auth") ON TABLE "public"."tracking_check_runs" TO "authenticated";

GRANT SELECT("schedule_id") ON TABLE "public"."tracking_check_runs" TO "authenticated";

GRANT ALL ON TABLE "public"."tracking_check_schedules" TO "service_role";

GRANT SELECT ON TABLE "public"."tracking_check_schedules" TO "authenticated";

GRANT ALL ON TABLE "public"."tracking_events" TO "anon";

GRANT ALL ON TABLE "public"."tracking_events" TO "authenticated";

GRANT ALL ON TABLE "public"."tracking_events" TO "service_role";

GRANT ALL ON TABLE "public"."unified_visitors" TO "anon";

GRANT ALL ON TABLE "public"."unified_visitors" TO "authenticated";

GRANT ALL ON TABLE "public"."unified_visitors" TO "service_role";

GRANT ALL ON TABLE "public"."user_identities" TO "anon";

GRANT ALL ON TABLE "public"."user_identities" TO "authenticated";

GRANT ALL ON TABLE "public"."user_identities" TO "service_role";

GRANT ALL ON TABLE "public"."user_interactions" TO "anon";

GRANT ALL ON TABLE "public"."user_interactions" TO "authenticated";

GRANT ALL ON TABLE "public"."user_interactions" TO "service_role";

GRANT ALL ON TABLE "public"."user_preferences" TO "anon";

GRANT ALL ON TABLE "public"."user_preferences" TO "authenticated";

GRANT ALL ON TABLE "public"."user_preferences" TO "service_role";

GRANT ALL ON TABLE "public"."user_roles" TO "anon";

GRANT ALL ON TABLE "public"."user_roles" TO "authenticated";

GRANT ALL ON TABLE "public"."user_roles" TO "service_role";

GRANT ALL ON TABLE "public"."utm_segments" TO "anon";

GRANT ALL ON TABLE "public"."utm_segments" TO "authenticated";

GRANT ALL ON TABLE "public"."utm_segments" TO "service_role";

GRANT ALL ON TABLE "public"."visitor_events" TO "anon";

GRANT ALL ON TABLE "public"."visitor_events" TO "authenticated";

GRANT ALL ON TABLE "public"."visitor_events" TO "service_role";

GRANT ALL ON TABLE "public"."visitor_segment_definitions" TO "anon";

GRANT ALL ON TABLE "public"."visitor_segment_definitions" TO "authenticated";

GRANT ALL ON TABLE "public"."visitor_segment_definitions" TO "service_role";

GRANT ALL ON TABLE "public"."visitor_session_links" TO "anon";

GRANT ALL ON TABLE "public"."visitor_session_links" TO "authenticated";

GRANT ALL ON TABLE "public"."visitor_session_links" TO "service_role";

GRANT ALL ON TABLE "public"."waitlist" TO "anon";

GRANT ALL ON TABLE "public"."waitlist" TO "authenticated";

GRANT ALL ON TABLE "public"."waitlist" TO "service_role";

GRANT ALL ON TABLE "public"."web_vitals" TO "anon";

GRANT ALL ON TABLE "public"."web_vitals" TO "authenticated";

GRANT ALL ON TABLE "public"."web_vitals" TO "service_role";

GRANT ALL ON TABLE "public"."web_vitals_aggregates" TO "anon";

GRANT ALL ON TABLE "public"."web_vitals_aggregates" TO "authenticated";

GRANT ALL ON TABLE "public"."web_vitals_aggregates" TO "service_role";

GRANT ALL ON TABLE "public"."webhook_deliveries" TO "anon";

GRANT ALL ON TABLE "public"."webhook_deliveries" TO "authenticated";

GRANT ALL ON TABLE "public"."webhook_deliveries" TO "service_role";

GRANT ALL ON TABLE "public"."white_label_settings" TO "anon";

GRANT ALL ON TABLE "public"."white_label_settings" TO "authenticated";

GRANT ALL ON TABLE "public"."white_label_settings" TO "service_role";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES  TO "postgres";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES  TO "anon";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES  TO "authenticated";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES  TO "service_role";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS  TO "postgres";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS  TO "anon";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS  TO "authenticated";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS  TO "service_role";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES  TO "postgres";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES  TO "anon";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES  TO "authenticated";

ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES  TO "service_role";
