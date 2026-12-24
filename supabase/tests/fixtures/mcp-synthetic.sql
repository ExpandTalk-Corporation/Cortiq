-- Synthetic data only. Owners A and B; sites A1, A2 (owner A) and B1 (owner B). Keys are sha256 of the plaintexts in
-- tests/mcp-e2e/fixtures.mjs. Poison markers must never appear in tool output: sess-SECRET, TEXT-SECRET, email=,
-- #FRAG-SECRET, x%40y.z, ORDER-123456, MARKER-B (B's data must never appear for A's keys). The fragment and order
-- markers are deliberately distinctive (not bare 'frag'/'123456') so legitimate prose — e.g. "query strings or
-- fragments" in cortiq_describe_schema's own output — can never collide with them.
-- XFER: a key A created on B1 (B1 now belongs to B) — must be a 401 (spec §11.2).
--
-- Small-count suppression (_shared/mcp/small-counts.ts) hides groups under 5, so every group a tool returns is
-- seeded five times (generate_series(0, 4) AS n). A1's own rows stay visible and B1's markers stay large enough to
-- show up if they ever leaked. Extra uuids replace character 23 with n (n = 0 keeps the original id).
--
-- Deviation from the brief: public.page_views.session_id is a uuid FK to public.tracking_sessions.id (not the text
-- client session id). tracking_sessions is seeded with fixed uuids so page_views can reference them; the
-- 'sess-SECRET' poison marker stays on tracking_sessions.session_id (text) and ai_search_traffic.session_id (text,
-- no FK), where a leaking tool could actually surface it.
INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
VALUES ('00000000-0000-4000-a000-00000000000a', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'owner-a@example.test', '', now(), now()),
       ('00000000-0000-4000-a000-00000000000b', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'owner-b@example.test', '', now(), now())
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.sites (id, domain, site_name, tracking_id, user_id) VALUES
  ('00000000-0000-4000-b000-0000000000a1', 'a1.example.test', 'Site A1', 'trk-a1', '00000000-0000-4000-a000-00000000000a'),
  ('00000000-0000-4000-b000-0000000000a2', 'a2.example.test', 'Site A2', 'trk-a2', '00000000-0000-4000-a000-00000000000a'),
  ('00000000-0000-4000-b000-0000000000b1', 'b1.example.test', 'MARKER-B site', 'trk-b1', '00000000-0000-4000-a000-00000000000b')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.api_keys (id, site_id, key_hash, key_prefix, name, permissions, rate_limit, expires_at, is_active, created_by)
SELECT k.id::uuid, k.site::uuid, encode(sha256(convert_to(k.plain, 'UTF8')), 'hex'), left(k.plain, 12), k.name,
       k.perms::text[], k.rl, k.exp::timestamptz, k.active, k.creator::uuid
FROM (VALUES
  ('00000000-0000-4000-c000-000000000001', '00000000-0000-4000-b000-0000000000a1', 'ctq_test_A1_READ_0000000000000001', 'A1 read',     '{read}',           1000, NULL,                    true, '00000000-0000-4000-a000-00000000000a'),
  ('00000000-0000-4000-c000-000000000002', '00000000-0000-4000-b000-0000000000a1', 'ctq_test_A1_NONE_0000000000000002', 'A1 none',     '{}',               1000, NULL,                    true, '00000000-0000-4000-a000-00000000000a'),
  ('00000000-0000-4000-c000-000000000003', '00000000-0000-4000-b000-0000000000a1', 'ctq_test_A1_EXPD_0000000000000003', 'A1 expired',  '{read}',           1000, '2020-01-01T00:00:00Z',  true, '00000000-0000-4000-a000-00000000000a'),
  ('00000000-0000-4000-c000-000000000004', '00000000-0000-4000-b000-0000000000a1', 'ctq_test_A1_INAC_0000000000000004', 'A1 inactive', '{read}',           1000, NULL,                    false, '00000000-0000-4000-a000-00000000000a'),
  ('00000000-0000-4000-c000-000000000005', '00000000-0000-4000-b000-0000000000a1', 'ctq_test_A1_LIM3_0000000000000005', 'A1 limit 3',  '{analytics:read}', 3,    NULL,                    true, '00000000-0000-4000-a000-00000000000a'),
  ('00000000-0000-4000-c000-000000000006', '00000000-0000-4000-b000-0000000000a1', 'ctq_test_A1_LIM5_0000000000000006', 'A1 limit 5',  '{analytics:read}', 5,    NULL,                    true, '00000000-0000-4000-a000-00000000000a'),
  ('00000000-0000-4000-c000-000000000007', '00000000-0000-4000-b000-0000000000a2', 'ctq_test_A2_READ_0000000000000007', 'A2 read',     '{read}',           1000, NULL,                    true, '00000000-0000-4000-a000-00000000000a'),
  ('00000000-0000-4000-c000-000000000008', '00000000-0000-4000-b000-0000000000b1', 'ctq_test_B1_READ_0000000000000008', 'B1 read',     '{read}',           1000, NULL,                    true, '00000000-0000-4000-a000-00000000000b'),
  ('00000000-0000-4000-c000-000000000009', '00000000-0000-4000-b000-0000000000b1', 'ctq_test_XFER_0000000000000009', 'B1 transferred', '{read}', 1000, NULL, true, '00000000-0000-4000-a000-00000000000a'),
  ('00000000-0000-4000-c000-00000000000a', '00000000-0000-4000-b000-0000000000a1', 'ctq_test_A1_RECS_0000000000000010', 'A1 records', '{read,records:read}', 1000, NULL, true, '00000000-0000-4000-a000-00000000000a')
) AS k(id, site, plain, name, perms, rl, exp, active, creator)
ON CONFLICT (id) DO NOTHING;

-- Five tracking sessions per site, with fixed uuid ids so page_views can carry a valid FK.
-- M4: every table a catalog tool reads has a B1 row with MARKER-B in a field that tool returns
-- (tests/foundation/mcp-fixture-coverage.test.mjs). Here: device_type (cortiq_pageviews_by_device).
INSERT INTO public.tracking_sessions (id, session_id, site_id, device_type)
SELECT overlay(t.id placing n::text from 23 for 1)::uuid, t.sid || CASE WHEN n = 0 THEN '' ELSE '-' || n END, t.site::uuid, t.dev
FROM (VALUES
  ('00000000-0000-4000-d000-000000000001', 'a1-sess-SECRET', '00000000-0000-4000-b000-0000000000a1', 'desktop'),
  ('00000000-0000-4000-d000-000000000002', 'a2-sess-SECRET', '00000000-0000-4000-b000-0000000000a2', 'desktop'),
  ('00000000-0000-4000-d000-000000000003', 'b1-sess-SECRET', '00000000-0000-4000-b000-0000000000b1', 'MARKER-B')
) AS t(id, sid, site, dev) CROSS JOIN generate_series(0, 4) AS n
ON CONFLICT (id) DO NOTHING;

-- Rows per site. B1 rows carry MARKER-B so any leak is visible in A's output.
INSERT INTO public.page_views (session_id, site_id, url)
SELECT overlay(v.sid placing n::text from 23 for 1)::uuid, v.site::uuid, v.url
FROM (VALUES
  ('00000000-0000-4000-d000-000000000001', '00000000-0000-4000-b000-0000000000a1', 'https://a1.example.test/pricing?email=x%40y.z#FRAG-SECRET'),
  ('00000000-0000-4000-d000-000000000001', '00000000-0000-4000-b000-0000000000a1', 'https://a1.example.test/orders/ORDER-123456'),
  ('00000000-0000-4000-d000-000000000002', '00000000-0000-4000-b000-0000000000a2', 'https://a2.example.test/a2-only'),
  ('00000000-0000-4000-d000-000000000003', '00000000-0000-4000-b000-0000000000b1', 'https://b1.example.test/MARKER-B')
) AS v(sid, site, url) CROSS JOIN generate_series(0, 4) AS n;

-- B1's marker sits in bot_name / ai_platform, which the AI tools return (url is never returned).
INSERT INTO public.ai_bot_traffic (bot_name, bot_type, site_id, url)
SELECT v.a, v.b, v.c::uuid, v.d FROM (VALUES
  ('GPTBot', 'GPTBot', '00000000-0000-4000-b000-0000000000a1', 'https://a1.example.test/docs?token=abc#FRAG-SECRET'),
  ('MARKER-B', 'GPTBot', '00000000-0000-4000-b000-0000000000b1', 'https://b1.example.test/MARKER-B')
) AS v(a, b, c, d) CROSS JOIN generate_series(0, 4) AS n;
INSERT INTO public.ai_search_traffic (ai_platform, session_id, site_id, url)
SELECT v.a, v.b, v.c::uuid, v.d FROM (VALUES
  ('chatgpt', 'a1-sess-SECRET', '00000000-0000-4000-b000-0000000000a1', 'https://a1.example.test/guide?email=x%40y.z'),
  ('MARKER-B', 'b1-sess-SECRET', '00000000-0000-4000-b000-0000000000b1', 'https://b1.example.test/MARKER-B')
) AS v(a, b, c, d) CROSS JOIN generate_series(0, 4) AS n;
INSERT INTO public.link_click_counts (site_id, page_path, link_kind, link_key, link_label, device_type, day, click_count)
VALUES ('00000000-0000-4000-b000-0000000000a1', '/pricing', 'link', 'partner.example.test/offer/ORDER-123456', 'TEXT-SECRET', 'desktop', current_date, 5),
       ('00000000-0000-4000-b000-0000000000a1', '/pricing', 'button', 'TEXT-SECRET', 'TEXT-SECRET', 'desktop', current_date, 9),
       ('00000000-0000-4000-b000-0000000000b1', '/', 'link', 'b1.example.test/MARKER-B', 'MARKER-B', 'desktop', current_date, 7);

-- user_interactions has no site_id: B1 rows hang off B1's tracking session. element_tag is returned.
INSERT INTO public.user_interactions (session_id, page_view_id, interaction_type, timestamp_ms, element_tag)
SELECT x.sid, (SELECT id FROM public.page_views WHERE session_id = x.sid ORDER BY url LIMIT 1), 'click', 1, x.tag
FROM (SELECT overlay(s.sid placing n::text from 23 for 1)::uuid AS sid, s.tag
      FROM (VALUES ('00000000-0000-4000-d000-000000000001', 'button'),
                   ('00000000-0000-4000-d000-000000000003', 'MARKER-B')) AS s(sid, tag) CROSS JOIN generate_series(0, 4) AS n) AS x;

-- cortiq_heatmap_grid returns integer grid cells only, so B1's row uses A1's own URL and a distinctive cell
-- (97, 13) that must never show up in A1's grid (tests/mcp-e2e/isolation.test.mjs).
-- x_coordinate varies with n because (site, url, device, x, y, type, date) is unique; the grid cell stays the same.
INSERT INTO public.heatmap_data (site_id, url, interaction_type, device_type, x_coordinate, y_coordinate, grid_x, grid_y)
SELECT v.a::uuid, v.b, v.c, v.d, v.e + n, v.f, v.g, v.h FROM (VALUES
  ('00000000-0000-4000-b000-0000000000a1', 'https://a1.example.test/pricing', 'click', 'desktop', 100, 200, 10, 20),
  ('00000000-0000-4000-b000-0000000000b1', 'https://a1.example.test/pricing', 'click', 'desktop', 970, 130, 97, 13)
) AS v(a, b, c, d, e, f, g, h) CROSS JOIN generate_series(0, 4) AS n;

-- cortiq_top_rage_clicks returns the path of incident_data.url.
INSERT INTO public.behavioral_incidents (site_id, alert_id, incident_type, severity, incident_data)
SELECT v.a::uuid, overlay(v.b placing n::text from 23 for 1)::uuid, v.c, v.d, v.e::jsonb FROM (VALUES
  ('00000000-0000-4000-b000-0000000000a1', '00000000-0000-4000-f000-000000000001', 'rage_clicks', 'medium', '{"url": "https://a1.example.test/checkout"}'),
  ('00000000-0000-4000-b000-0000000000b1', '00000000-0000-4000-f000-000000000003', 'rage_clicks', 'medium', '{"url": "https://b1.example.test/MARKER-B"}')
) AS v(a, b, c, d, e) CROSS JOIN generate_series(0, 4) AS n;

-- cortiq_web_vitals only lists a page with >= 3 LCP samples and hides one under 5, so each site gets five.
INSERT INTO public.web_vitals (site_id, page_url, lcp, cls)
SELECT v.site::uuid, v.url, l.lcp, 0.01
FROM (VALUES ('00000000-0000-4000-b000-0000000000a1', 'https://a1.example.test/pricing'),
             ('00000000-0000-4000-b000-0000000000b1', 'https://b1.example.test/MARKER-B')) AS v(site, url),
     (VALUES (1200), (1500), (1800), (2000), (2100)) AS l(lcp);

-- cortiq_form_analytics returns form_id and form_type.
INSERT INTO public.form_sessions (site_id, session_id, form_id, form_type)
SELECT v.a::uuid, v.b || '-' || n, v.c, v.d FROM (VALUES
  ('00000000-0000-4000-b000-0000000000a1', 'a1-form-sess', 'a1-contact', 'contact'),
  ('00000000-0000-4000-b000-0000000000b1', 'b1-form-sess', 'MARKER-B', 'MARKER-B')
) AS v(a, b, c, d) CROSS JOIN generate_series(0, 4) AS n;

-- cortiq_funnel_completion lists step names (funnels_steps_valid needs 2-10 steps with a match).
INSERT INTO public.funnels (id, site_id, funnel_name, steps)
VALUES ('00000000-0000-4000-9000-000000000001', '00000000-0000-4000-b000-0000000000a1', 'A1 signup',
        '[{"name":"a1-landing","match":{"event_name":"page_view"}},{"name":"a1-signup","match":{"event_name":"form_submit"}}]'),
       ('00000000-0000-4000-9000-000000000003', '00000000-0000-4000-b000-0000000000b1', 'MARKER-B funnel',
        '[{"name":"MARKER-B","match":{"event_name":"page_view"}},{"name":"MARKER-B end","match":{"event_name":"form_submit"}}]')
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.funnel_analytics (funnel_id, site_id, step_index, step_name, date)
VALUES ('00000000-0000-4000-9000-000000000001', '00000000-0000-4000-b000-0000000000a1', 0, 'a1-landing', current_date - 1),
       ('00000000-0000-4000-9000-000000000003', '00000000-0000-4000-b000-0000000000b1', 0, 'MARKER-B', current_date - 1);

-- cortiq_ai_agent_journey returns journey step paths, or bot_name from ai_agent_sessions when steps are missing.
INSERT INTO public.ai_agent_sessions (id, site_id, session_id, bot_type, bot_name)
VALUES ('00000000-0000-4000-e000-000000000001', '00000000-0000-4000-b000-0000000000a1', 'a1-agent-sess', 'agentic', 'ChatGPT-User'),
       ('00000000-0000-4000-e000-000000000003', '00000000-0000-4000-b000-0000000000b1', 'b1-agent-sess', 'agentic', 'MARKER-B')
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.ai_agent_journey_steps (session_id, site_id, step_number, url, time_on_page_ms)
SELECT v.a::uuid, v.b::uuid, v.c + n, v.d, v.e FROM (VALUES
  ('00000000-0000-4000-e000-000000000001', '00000000-0000-4000-b000-0000000000a1', 1, 'https://a1.example.test/docs', 3000),
  ('00000000-0000-4000-e000-000000000003', '00000000-0000-4000-b000-0000000000b1', 1, 'https://b1.example.test/MARKER-B', 3000)
) AS v(a, b, c, d, e) CROSS JOIN generate_series(0, 4) AS n;

-- public-api: conversion rows (event_name is returned).
INSERT INTO public.conversion_events (site_id, event_type, event_name)
SELECT v.a::uuid, 'custom', v.b FROM (VALUES
  ('00000000-0000-4000-b000-0000000000a1', 'a1-conversion'),
  ('00000000-0000-4000-b000-0000000000b1', 'MARKER-B')
) AS v(a, b) CROSS JOIN generate_series(0, 4) AS n;

-- Plan 1b: A2 belongs to the same owner as A1, so only the cortiq_site claim keeps them apart. Copy A1's rows to A2 in
-- every table that has none, so the isolation tests are not vacuous (mcp_claim_isolation.test.sql).
DO $$
DECLARE t text; has_id boolean;
BEGIN
  FOREACH t IN ARRAY ARRAY['ai_agent_sessions', 'ai_agent_journey_steps', 'ai_bot_traffic', 'ai_search_traffic', 'behavioral_incidents',
    'heatmap_data', 'link_click_counts', 'web_vitals', 'form_sessions', 'funnels', 'conversion_events'] LOOP
    SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = format('public.%I', t)::regclass AND attname = 'id'
                      AND atttypid = 'uuid'::regtype) INTO has_id;
    EXECUTE format('INSERT INTO public.%1$I SELECT (jsonb_populate_record(NULL::public.%1$I, to_jsonb(x) || jsonb_build_object(''site_id'', %2$L)
      || CASE WHEN %3$L THEN jsonb_build_object(''id'', gen_random_uuid()) ELSE ''{}''::jsonb END)).* FROM public.%1$I x WHERE x.site_id = %4$L',
      t, '00000000-0000-4000-b000-0000000000a2', has_id, '00000000-0000-4000-b000-0000000000a1');
  END LOOP;
END $$;
INSERT INTO public.user_interactions (session_id, page_view_id, interaction_type, timestamp_ms, element_tag)
SELECT pv.session_id, pv.id, 'click', 1, 'a2-only' FROM public.page_views pv WHERE pv.site_id = '00000000-0000-4000-b000-0000000000a2';
