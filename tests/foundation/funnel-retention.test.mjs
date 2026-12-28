// tests/foundation/funnel-retention.test.mjs
// run_data_retention() deletes session_events and funnel_daily rows at each site's cutoff and drops a
// session_events partition only once it is older than the longest retention of any site. It must also keep
// the tracking_events retention that 20261217000001 added, since it redefines the same function later. Tables the
// function covers but this fixture does not create only raise a warning inside their own block.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '../helpers/pglite.mjs';

const migration = (file) => readFileSync(new URL(`../../supabase/migrations/${file}`, import.meta.url), 'utf8');

const fixture = `
BEGIN;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid NOT NULL, domain text,
  aggregate_measurement boolean NOT NULL DEFAULT false, session_timeout_minutes integer);
-- Same as 20261231200012_site_timezone.sql.
ALTER TABLE public.sites ADD COLUMN timezone text NOT NULL DEFAULT 'UTC';
CREATE FUNCTION public.site_tz(p_site_id uuid) RETURNS text LANGUAGE sql STABLE SET search_path = '' AS $tz$
  SELECT coalesce((SELECT s.timezone FROM public.sites s WHERE s.id = p_site_id), 'UTC')
$tz$;
CREATE TABLE public.tracking_sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid, session_id text,
  started_at timestamptz DEFAULT now(), last_activity timestamptz, page_views integer DEFAULT 1);
CREATE TABLE public.funnels (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE, funnel_name text NOT NULL, steps jsonb NOT NULL,
  is_active boolean DEFAULT true, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
CREATE TABLE public.gdpr_settings (site_id uuid PRIMARY KEY, data_retention_days integer);
CREATE TABLE public.aggregate_sources_daily (site_id uuid, day date, visits integer NOT NULL DEFAULT 0);
CREATE TABLE public.cookie_consents (site_id uuid, consent_types jsonb, created_at timestamptz DEFAULT now());
CREATE TABLE public.api_key_usage (id bigserial PRIMARY KEY, endpoint text, request_ip text, user_agent text,
                                   created_at timestamptz DEFAULT now());
CREATE TABLE public.tracking_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid, event_name text,
                                     created_at timestamptz DEFAULT now());
${migration('20261231200028_session_events.sql')}
${migration('20261231200029_funnel_engine.sql')}
${migration('20261231200030_funnel_retention.sql')}

-- s1: no settings row → 365 d. s2: 30 d. s3: 730 d (the longest, until phase 2 lowers it).
INSERT INTO sites (id, user_id) VALUES ('11111111-1111-4111-8111-111111111111', gen_random_uuid()),
                                       ('22222222-2222-4222-8222-222222222222', gen_random_uuid()),
                                       ('33333333-3333-4333-8333-333333333333', gen_random_uuid());
INSERT INTO gdpr_settings VALUES ('22222222-2222-4222-8222-222222222222', 30),
                                 ('33333333-3333-4333-8333-333333333333', 730);

-- Monthly partitions back to ~14 months ago (the deploy call only created current + 3 ahead).
SELECT public.ensure_session_event_partitions(current_date - 430, 16);

INSERT INTO session_events (site_id, session_id, occurred_at, event_name, page_path)
SELECT s, gen_random_uuid(), now() - (d || ' days')::interval, 'page_view', '/p'
FROM unnest(ARRAY['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222',
                  '33333333-3333-4333-8333-333333333333']::uuid[]) s,
     unnest(ARRAY[10, 60, 400]) d;

INSERT INTO funnels (id, site_id, funnel_name, steps)
SELECT ('f' || substr(s::text, 2))::uuid, s, 'F',
       '[{"name":"A","match":{"page_path":"/a","path_match":"exact"}},{"name":"B","match":{"page_path":"/b","path_match":"exact"}}]'
FROM unnest(ARRAY['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222',
                  '33333333-3333-4333-8333-333333333333']::uuid[]) s;
INSERT INTO funnel_daily (funnel_id, site_id, steps_version, day, step_index, visits)
SELECT f.id, f.site_id, 1, current_date - d, 1, 5
FROM funnels f, unnest(ARRAY[10, 60, 400]) d;

-- tracking_events retention comes from 20261217000001 (main); the funnel version must keep it.
INSERT INTO tracking_events (site_id, event_name, created_at)
SELECT s, 'e', now() - (d || ' days')::interval
FROM unnest(ARRAY['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222']::uuid[]) s,
     unnest(ARRAY[10, 60, 400]) d;
INSERT INTO tracking_events (site_id, event_name, created_at)
VALUES (NULL, 'e', now() - interval '10 days'), (NULL, 'e', now() - interval '400 days');

DO $$
DECLARE
  r jsonb;
  s1 uuid := '11111111-1111-4111-8111-111111111111';
  s2 uuid := '22222222-2222-4222-8222-222222222222';
  s3 uuid := '33333333-3333-4333-8333-333333333333';
  old_part text := format('public.session_events_y%sm%s', to_char(current_date - 400, 'YYYY'), to_char(current_date - 400, 'MM'));
  mid_part text := format('public.session_events_y%sm%s', to_char(current_date - 60, 'YYYY'), to_char(current_date - 60, 'MM'));
BEGIN
  -- Phase 1: s3 keeps 730 days, so the 400-day-old partition must survive.
  r := public.run_data_retention();
  ASSERT (SELECT array_agg(d ORDER BY d) FROM (SELECT (current_date - occurred_at::date) AS d FROM session_events WHERE site_id = s1) x)
         = ARRAY[10, 60], 's1 events: default 365 d';
  ASSERT (SELECT array_agg(current_date - occurred_at::date) FROM session_events WHERE site_id = s2) = ARRAY[10], 's2 events: 30 d';
  ASSERT (SELECT count(*) FROM session_events WHERE site_id = s3) = 3, 's3 events: 730 d keeps all';
  ASSERT (r->>'session_events')::int = 3, 'session_events deletions reported (s1:1, s2:2)';
  ASSERT to_regclass(old_part) IS NOT NULL, 'partition kept while a site still retains it';
  ASSERT (r->>'session_event_partitions_dropped')::int = 0, 'nothing dropped in phase 1';

  ASSERT (SELECT array_agg(current_date - day ORDER BY day DESC) FROM funnel_daily WHERE site_id = s1) = ARRAY[10, 60], 's1 funnel_daily: 365 d';
  ASSERT (SELECT array_agg(current_date - day) FROM funnel_daily WHERE site_id = s2) = ARRAY[10], 's2 funnel_daily: 30 d';
  ASSERT (SELECT count(*) FROM funnel_daily WHERE site_id = s3) = 3, 's3 funnel_daily kept';
  ASSERT (r->>'funnel_daily')::int = 3, 'funnel_daily deletions reported';

  -- 20261217000001's tracking_events retention survives the funnel redefinition.
  ASSERT (SELECT array_agg(current_date - created_at::date ORDER BY created_at DESC) FROM tracking_events WHERE site_id = s1)
         = ARRAY[10, 60], 's1 tracking_events: 365 d';
  ASSERT (SELECT array_agg(current_date - created_at::date) FROM tracking_events WHERE site_id = s2) = ARRAY[10],
         's2 tracking_events: 30 d';
  ASSERT (r->>'tracking_events')::int = 3, 'tracking_events deletions reported (s1:1, s2:2)';
  ASSERT (SELECT count(*) FROM tracking_events WHERE site_id IS NULL) = 1, 'site-less tracking_events: 365 d default';
  ASSERT (r->>'tracking_events_no_site')::int = 1, 'site-less tracking_events deletion reported';

  -- Phase 2: the longest retention drops to 365, so the old partition goes.
  UPDATE gdpr_settings SET data_retention_days = 365 WHERE site_id = s3;
  r := public.run_data_retention();
  ASSERT (SELECT count(*) FROM session_events WHERE site_id = s3) = 2, 's3 old row deleted';
  ASSERT to_regclass(old_part) IS NULL, 'partition older than the longest retention dropped';
  ASSERT to_regclass(mid_part) IS NOT NULL, 'partition inside retention kept';
  ASSERT (r->>'session_event_partitions_dropped')::int >= 1, 'drop reported';

  -- Existing behaviour still runs: the API log block is reached after the loop.
  ASSERT r ? 'api_key_usage_ip_cleared', 'api_key_usage block still runs';

  -- Ruling 2 (controller pre-flight): old-version funnel_daily rows (steps_version < the funnel's
  -- current steps_version) are dead weight that is never read by funnel_report_core/explore_funnel
  -- (both filter on the funnel's current steps_version). Bumping s1's funnel steps via an actual
  -- steps change (not a direct UPDATE of steps_version, which funnels_guard would just echo back)
  -- advances steps_version from 1 to 2, stranding every existing steps_version=1 row for s1 plus the
  -- two rows inserted below.
  UPDATE funnels SET steps = jsonb_set(steps, '{0,name}', '"A2"') WHERE site_id = s1;
  ASSERT (SELECT steps_version FROM funnels WHERE site_id = s1) = 2, 'funnels_guard bumped steps_version on a real steps change';

  INSERT INTO funnel_daily (funnel_id, site_id, steps_version, day, step_index, visits)
  SELECT id, site_id, 1, current_date - 5, 1, 5 FROM funnels WHERE site_id = s1;
  INSERT INTO funnel_daily (funnel_id, site_id, steps_version, day, step_index, visits)
  SELECT id, site_id, 2, current_date - 5, 2, 5 FROM funnels WHERE site_id = s1;

  r := public.run_data_retention();
  ASSERT NOT EXISTS (SELECT 1 FROM funnel_daily WHERE site_id = s1 AND steps_version = 1),
    'stale-version funnel_daily row inside the retention window deleted';
  ASSERT EXISTS (SELECT 1 FROM funnel_daily WHERE site_id = s1 AND steps_version = 2 AND day = current_date - 5),
    'current-version row on the same day kept';
END $$;
ROLLBACK;
`;

test('PostgreSQL: run_data_retention covers session_events, funnel_daily, old partitions and tracking_events', async () => {
  const db = new PGlite();
  try {
    await assert.doesNotReject(db.exec(fixture));
  } finally {
    await db.close();
  }
});
