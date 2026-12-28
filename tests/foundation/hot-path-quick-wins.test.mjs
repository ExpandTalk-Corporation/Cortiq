// tests/foundation/hot-path-quick-wins.test.mjs
// 20261217000001: run_data_retention() now deletes tracking_events at the site's cutoff (and rows
// with no site after 365 days), the raw-table SELECT policies evaluate auth.uid() once per query,
// and the rate-limit and report indexes exist. Tables the function covers but this fixture does
// not create only raise a warning inside their own block.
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
CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid NOT NULL);
CREATE TABLE public.gdpr_settings (site_id uuid PRIMARY KEY, data_retention_days int);
CREATE TABLE public.api_key_usage (id bigserial PRIMARY KEY, request_ip text, user_agent text,
                                   created_at timestamptz DEFAULT now());
CREATE TABLE public.tracking_events (id bigserial PRIMARY KEY, company_id uuid NOT NULL, site_id uuid,
                                     timestamp timestamptz NOT NULL DEFAULT now(),
                                     created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE public.conversion_events (id bigserial PRIMARY KEY, site_id uuid, created_at timestamptz DEFAULT now());
CREATE TABLE public.page_views (id bigserial PRIMARY KEY, site_id uuid, viewed_at timestamptz DEFAULT now());
CREATE TABLE public.tracking_sessions (id bigserial PRIMARY KEY, site_id uuid, started_at timestamptz DEFAULT now());
CREATE TABLE public.heatmap_data (id bigserial PRIMARY KEY, site_id uuid, created_at timestamptz DEFAULT now());
CREATE TABLE public.ai_bot_traffic (id bigserial PRIMARY KEY, site_id uuid, ip_address text,
                                    detected_at timestamptz DEFAULT now(), created_at timestamptz DEFAULT now());
${migration('20261217000001_hot_path_quick_wins.sql')}

INSERT INTO sites VALUES ('11111111-1111-4111-8111-111111111111', gen_random_uuid()),
                         ('22222222-2222-4222-8222-222222222222', gen_random_uuid());
-- Site 2 keeps 30 days; site 1 has no settings row → default 365.
INSERT INTO gdpr_settings VALUES ('22222222-2222-4222-8222-222222222222', 30);

-- timestamp is what the tracker sends; a far-future value must not keep an old row alive.
INSERT INTO tracking_events (company_id, site_id, timestamp, created_at)
SELECT gen_random_uuid(), s, now() + interval '10 years', now() - d * interval '1 day'
FROM unnest(ARRAY['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222', NULL]::uuid[]) s,
     unnest(ARRAY[10, 60, 400]) d;

DO $$
DECLARE r jsonb; s1 uuid := '11111111-1111-4111-8111-111111111111'; s2 uuid := '22222222-2222-4222-8222-222222222222';
BEGIN
  r := public.run_data_retention();
  ASSERT (SELECT count(*) FROM tracking_events WHERE site_id = s1) = 2, 'default 365 d';
  ASSERT (SELECT count(*) FROM tracking_events WHERE site_id = s2) = 1, 'site setting 30 d';
  ASSERT (SELECT count(*) FROM tracking_events WHERE site_id IS NULL) = 2, 'no site: 365 d';
  ASSERT (r->>'tracking_events')::int = 3, 'site deletions reported';
  ASSERT (r->>'tracking_events_no_site')::int = 1, 'no-site deletions reported';

  ASSERT (SELECT count(*) FROM pg_policies
          WHERE tablename IN ('page_views', 'tracking_sessions', 'heatmap_data', 'ai_bot_traffic')
            AND cmd = 'SELECT' AND qual LIKE '%SELECT auth.uid()%') = 4, 'auth.uid() wrapped on all four';

  ASSERT (SELECT count(*) FROM pg_indexes WHERE indexname IN (
            'idx_tracking_events_company_created', 'idx_tracking_events_site_created',
            'idx_tracking_events_no_site_created', 'idx_conversion_events_site_created',
            'idx_ai_bot_traffic_site_detected')) = 5, 'indexes created';
END $$;
ROLLBACK;
`;

test('PostgreSQL: retention covers tracking_events, raw-table policies and hot-path indexes', async () => {
  const db = new PGlite();
  try {
    await assert.doesNotReject(db.exec(fixture));
  } finally {
    await db.close();
  }
});
