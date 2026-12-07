-- Synthetic data only. Owners A and B; sites A1, A2 (owner A) and B1 (owner B). Keys are sha256 of the plaintexts in
-- tests/mcp-e2e/fixtures.mjs. Poison markers must never appear in tool output: sess-SECRET, TEXT-SECRET, email=,
-- #FRAG-SECRET, x%40y.z, ORDER-123456, MARKER-B (B's data must never appear for A's keys). The fragment and order
-- markers are deliberately distinctive (not bare 'frag'/'123456') so legitimate prose — e.g. "query strings or
-- fragments" in cortiq_describe_schema's own output — can never collide with them.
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
       k.perms::text[], k.rl, k.exp::timestamptz, k.active, '00000000-0000-4000-a000-00000000000a'
FROM (VALUES
  ('00000000-0000-4000-c000-000000000001', '00000000-0000-4000-b000-0000000000a1', 'ctq_test_A1_READ_0000000000000001', 'A1 read',     '{read}',           1000, NULL,                    true),
  ('00000000-0000-4000-c000-000000000002', '00000000-0000-4000-b000-0000000000a1', 'ctq_test_A1_NONE_0000000000000002', 'A1 none',     '{}',               1000, NULL,                    true),
  ('00000000-0000-4000-c000-000000000003', '00000000-0000-4000-b000-0000000000a1', 'ctq_test_A1_EXPD_0000000000000003', 'A1 expired',  '{read}',           1000, '2020-01-01T00:00:00Z',  true),
  ('00000000-0000-4000-c000-000000000004', '00000000-0000-4000-b000-0000000000a1', 'ctq_test_A1_INAC_0000000000000004', 'A1 inactive', '{read}',           1000, NULL,                    false),
  ('00000000-0000-4000-c000-000000000005', '00000000-0000-4000-b000-0000000000a1', 'ctq_test_A1_LIM3_0000000000000005', 'A1 limit 3',  '{analytics:read}', 3,    NULL,                    true),
  ('00000000-0000-4000-c000-000000000006', '00000000-0000-4000-b000-0000000000a1', 'ctq_test_A1_LIM5_0000000000000006', 'A1 limit 5',  '{analytics:read}', 5,    NULL,                    true),
  ('00000000-0000-4000-c000-000000000007', '00000000-0000-4000-b000-0000000000a2', 'ctq_test_A2_READ_0000000000000007', 'A2 read',     '{read}',           1000, NULL,                    true),
  ('00000000-0000-4000-c000-000000000008', '00000000-0000-4000-b000-0000000000b1', 'ctq_test_B1_READ_0000000000000008', 'B1 read',     '{read}',           1000, NULL,                    true)
) AS k(id, site, plain, name, perms, rl, exp, active)
ON CONFLICT (id) DO NOTHING;

-- One tracking session per site, with a fixed uuid id so page_views can carry a valid FK.
INSERT INTO public.tracking_sessions (id, session_id, site_id) VALUES
  ('00000000-0000-4000-d000-000000000001', 'a1-sess-SECRET', '00000000-0000-4000-b000-0000000000a1'),
  ('00000000-0000-4000-d000-000000000002', 'a2-sess-SECRET', '00000000-0000-4000-b000-0000000000a2'),
  ('00000000-0000-4000-d000-000000000003', 'b1-sess-SECRET', '00000000-0000-4000-b000-0000000000b1')
ON CONFLICT (id) DO NOTHING;

-- Rows per site. B1 rows carry MARKER-B so any leak is visible in A's output.
INSERT INTO public.page_views (session_id, site_id, url) VALUES
  ('00000000-0000-4000-d000-000000000001', '00000000-0000-4000-b000-0000000000a1', 'https://a1.example.test/pricing?email=x%40y.z#FRAG-SECRET'),
  ('00000000-0000-4000-d000-000000000001', '00000000-0000-4000-b000-0000000000a1', 'https://a1.example.test/orders/ORDER-123456'),
  ('00000000-0000-4000-d000-000000000002', '00000000-0000-4000-b000-0000000000a2', 'https://a2.example.test/a2-only'),
  ('00000000-0000-4000-d000-000000000003', '00000000-0000-4000-b000-0000000000b1', 'https://b1.example.test/MARKER-B');

INSERT INTO public.ai_bot_traffic (bot_type, site_id, url)
VALUES ('GPTBot', '00000000-0000-4000-b000-0000000000a1', 'https://a1.example.test/docs?token=abc#FRAG-SECRET'),
       ('GPTBot', '00000000-0000-4000-b000-0000000000b1', 'https://b1.example.test/MARKER-B');
INSERT INTO public.ai_search_traffic (ai_platform, session_id, site_id, url)
VALUES ('chatgpt', 'a1-sess-SECRET', '00000000-0000-4000-b000-0000000000a1', 'https://a1.example.test/guide?email=x%40y.z'),
       ('chatgpt', 'b1-sess-SECRET', '00000000-0000-4000-b000-0000000000b1', 'https://b1.example.test/MARKER-B');
INSERT INTO public.link_click_counts (site_id, page_path, link_kind, link_key, link_label, device_type, day, click_count)
VALUES ('00000000-0000-4000-b000-0000000000a1', '/pricing', 'link', 'partner.example.test/offer/ORDER-123456', 'TEXT-SECRET', 'desktop', current_date, 4),
       ('00000000-0000-4000-b000-0000000000a1', '/pricing', 'button', 'TEXT-SECRET', 'TEXT-SECRET', 'desktop', current_date, 9),
       ('00000000-0000-4000-b000-0000000000b1', '/', 'link', 'MARKER-B.example.test/x', 'MARKER-B', 'desktop', current_date, 7);
