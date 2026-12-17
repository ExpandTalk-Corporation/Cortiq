-- Funnel load test seed (branch only). One site, :per_day sessions a day for 90 days, 10 events each, 5 funnels.
-- Each day is its own statement (\gexec), so the branch never holds 30M rows in one transaction.
-- A day that is already seeded (same date) is skipped, so a rerun after a failure does not double the data.
SET statement_timeout = 0;
CREATE SCHEMA IF NOT EXISTS loadtest;
CREATE TABLE IF NOT EXISTS loadtest.results (label text, metric text, ms double precision,
  started_at timestamptz, ended_at timestamptz);
CREATE TABLE IF NOT EXISTS loadtest.timings (label text, ms double precision, failed boolean NOT NULL DEFAULT false);
-- null_return: record_session_event returned NULL (nothing inserted). Such a call also counts as failed.
ALTER TABLE loadtest.timings ADD COLUMN IF NOT EXISTS null_return boolean NOT NULL DEFAULT false;
TRUNCATE loadtest.results, loadtest.timings;
-- reads.sql times exploration as the owner (role authenticated), which then records its own timing.
GRANT USAGE ON SCHEMA loadtest TO authenticated;
GRANT INSERT ON loadtest.timings TO authenticated;

INSERT INTO public.sites (user_id, domain, site_name, tracking_id)
SELECT :'owner'::uuid, 'funnel-loadtest.invalid', 'Funnel load test', 'funnel-loadtest-' || substr(md5(random()::text), 1, 12)
 WHERE NOT EXISTS (SELECT 1 FROM public.sites WHERE domain = 'funnel-loadtest.invalid');

SELECT public.ensure_session_event_partitions((date_trunc('month', current_date - 92))::date, 5);

-- 5 % of visits are page scope, like a site where some installs keep the id in memory only.
SELECT format($f$
  INSERT INTO public.tracking_sessions (site_id, session_id, started_at, last_activity, page_views, session_scope)
  SELECT s.id, 'lt-%1$s-' || g, t, t + interval '8 minutes', 10, CASE WHEN g %% 20 = 0 THEN 'page' ELSE 'tab' END
    FROM public.sites s, generate_series(1, %2$s) g,
         LATERAL (SELECT (current_date - %1$s)::timestamptz + random() * interval '23 hours' + g * interval '0 seconds' AS t) x
   WHERE s.domain = 'funnel-loadtest.invalid'
     AND NOT EXISTS (SELECT 1 FROM public.tracking_sessions y WHERE y.site_id = s.id AND y.session_id = 'lt-%1$s-1')
$f$, d, :per_day)
  FROM generate_series(1, 90) d
\gexec

-- 10 events per visit: home, product, then a shop path that thins out (1/3 add to cart, 1/9 checkout, 1/27 purchase).
SELECT format($f$
  INSERT INTO public.session_events (site_id, session_id, occurred_at, event_name, page_path, props)
  SELECT t.site_id, t.id, t.started_at + k * interval '40 seconds',
         CASE
           WHEN k = 3 AND h %% 3 = 0 THEN 'add_to_cart'
           WHEN k = 4 AND h %% 9 = 0 THEN 'begin_checkout'
           WHEN k = 5 AND h %% 27 = 0 THEN 'purchase'
           ELSE 'page_view' END,
         CASE WHEN k = 1 THEN '/' WHEN k = 2 THEN '/products/' || (h %% 200) ELSE '/blog/' || ((h + k) %% 500) END,
         CASE WHEN k IN (3, 4, 5) THEN jsonb_build_object('item_id', 'sku-' || (h %% 200)) ELSE '{}'::jsonb END
    FROM public.tracking_sessions t, generate_series(1, 10) k, LATERAL (SELECT abs(hashtext(t.session_id)::bigint) AS h) x
   WHERE t.site_id = (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid')
     AND t.session_id LIKE 'lt-%1$s-%%'
     AND t.started_at >= (current_date - %1$s)::timestamptz AND t.started_at < (current_date - %1$s + 1)::timestamptz
     AND NOT EXISTS (
       SELECT 1 FROM public.session_events e JOIN public.tracking_sessions y ON y.id = e.session_id
        WHERE y.site_id = (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid')
          AND y.session_id = 'lt-%1$s-1')
$f$, d)
  FROM generate_series(1, 90) d
\gexec

-- 500 live visits for the ingest loop (ingest.sql moves them to "now" before each run).
INSERT INTO public.tracking_sessions (site_id, session_id, started_at, last_activity, session_scope)
SELECT s.id, 'lt-live-' || g, now(), now(), 'tab'
  FROM public.sites s, generate_series(0, 499) g
 WHERE s.domain = 'funnel-loadtest.invalid'
   AND NOT EXISTS (SELECT 1 FROM public.tracking_sessions t WHERE t.site_id = s.id AND t.session_id = 'lt-live-' || g);

INSERT INTO public.funnels (site_id, funnel_name, steps)
SELECT s.id, f.name, f.steps::jsonb
  FROM public.sites s, (VALUES
    ('Shop', '[{"name":"Home","match":{"event_name":"page_view","page_path":"/"}},{"name":"Product","match":{"event_name":"page_view","page_path":"/products/","path_match":"prefix"}},{"name":"Cart","match":{"event_name":"add_to_cart"}},{"name":"Checkout","match":{"event_name":"begin_checkout"}},{"name":"Purchase","match":{"event_name":"purchase"}}]'),
    ('Cart to purchase', '[{"name":"Cart","match":{"event_name":"add_to_cart"}},{"name":"Purchase","match":{"event_name":"purchase"}}]'),
    ('One product', '[{"name":"Product 7","match":{"event_name":"page_view","page_path":"/products/7"}},{"name":"Cart","match":{"event_name":"add_to_cart","props":{"item_id":"sku-7"}}}]'),
    ('Blog to product', '[{"name":"Blog","match":{"page_path":"/blog/","path_match":"prefix"}},{"name":"Product","match":{"page_path":"/products/","path_match":"prefix"}}]'),
    ('Ten steps', '[{"name":"1","match":{"page_path":"/"}},{"name":"2","match":{"page_path":"/products/","path_match":"prefix"}},{"name":"3","match":{"page_path":"/blog/","path_match":"prefix"}},{"name":"4","match":{"page_path":"/blog/","path_match":"prefix"}},{"name":"5","match":{"page_path":"/blog/","path_match":"prefix"}},{"name":"6","match":{"page_path":"/blog/","path_match":"prefix"}},{"name":"7","match":{"page_path":"/blog/","path_match":"prefix"}},{"name":"8","match":{"page_path":"/blog/","path_match":"prefix"}},{"name":"9","match":{"page_path":"/blog/","path_match":"prefix"}},{"name":"10","match":{"page_path":"/blog/","path_match":"prefix"}}]')
  ) AS f(name, steps)
 WHERE s.domain = 'funnel-loadtest.invalid'
   AND NOT EXISTS (SELECT 1 FROM public.funnels x WHERE x.site_id = s.id AND x.funnel_name = f.name);

ANALYZE public.session_events;
ANALYZE public.tracking_sessions;
SELECT count(*) AS session_events FROM public.session_events
 WHERE site_id = (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid');
