-- Link check for customers' own sites (spec 2026-12-24-site-quality-checks-design.md, phase 1). No browser, no page
-- content stored. A run is worked off in short steps by the site-quality Edge Function: one request per second and
-- host. site_quality_targets and site_quality_occurrences are the work queue and are emptied when the run ends;
-- the owner reads runs and findings. `kind` leaves room for phase 2 (accessibility).

CREATE TABLE IF NOT EXISTS public.site_quality_runs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id       uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  kind          text NOT NULL DEFAULT 'links' CHECK (kind IN ('links')),
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'partial', 'failed')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  started_at    timestamptz,
  finished_at   timestamptz,
  next_step_at  timestamptz NOT NULL DEFAULT now(),
  pages_found   integer,          -- pages known before the limit
  pages_planned integer,
  pages_tested  integer,
  links_found   integer,
  links_tested  integer,
  error         text CHECK (length(error) <= 200)
);
CREATE UNIQUE INDEX IF NOT EXISTS site_quality_runs_one_active ON public.site_quality_runs (site_id, kind) WHERE status IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS site_quality_runs_site ON public.site_quality_runs (site_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.site_quality_targets (
  run_id      uuid NOT NULL REFERENCES public.site_quality_runs(id) ON DELETE CASCADE,
  url         text NOT NULL CHECK (length(url) <= 2000),
  display     text NOT NULL,                     -- url with identifying query values masked; what the owner sees
  host        text NOT NULL,
  is_page     boolean NOT NULL DEFAULT false,    -- a page of the site whose links are read
  page_read   boolean NOT NULL DEFAULT false,
  state       text CHECK (state IN ('ok', 'broken', 'server_error', 'redirect_chain', 'insecure', 'unclear', 'not_tested')),
  reason      text,
  http_status integer,
  attempts    integer NOT NULL DEFAULT 0,
  not_before  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, url)
);
CREATE INDEX IF NOT EXISTS site_quality_targets_pending ON public.site_quality_targets (run_id, is_page DESC, not_before) WHERE state IS NULL;

CREATE TABLE IF NOT EXISTS public.site_quality_occurrences (
  run_id    uuid NOT NULL,
  url       text NOT NULL,
  page_path text NOT NULL,
  link_text text NOT NULL DEFAULT '',
  PRIMARY KEY (run_id, url, page_path),
  FOREIGN KEY (run_id, url) REFERENCES public.site_quality_targets(run_id, url) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.site_quality_findings (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id       uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  kind          text NOT NULL DEFAULT 'links' CHECK (kind IN ('links')),
  target        text NOT NULL,
  page_path     text NOT NULL,
  state         text NOT NULL CHECK (state IN ('broken', 'server_error', 'redirect_chain', 'insecure', 'unclear')),
  reason        text,
  http_status   integer,
  link_text     text NOT NULL DEFAULT '',
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at   timestamptz,
  UNIQUE (site_id, kind, target, page_path)
);
CREATE INDEX IF NOT EXISTS site_quality_findings_open ON public.site_quality_findings (site_id) WHERE resolved_at IS NULL;

ALTER TABLE public.site_quality_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.site_quality_findings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.site_quality_targets ENABLE ROW LEVEL SECURITY;      -- no policy: service role only
ALTER TABLE public.site_quality_occurrences ENABLE ROW LEVEL SECURITY;  -- no policy: service role only
REVOKE ALL ON public.site_quality_runs, public.site_quality_findings, public.site_quality_targets, public.site_quality_occurrences FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.site_quality_runs, public.site_quality_findings TO authenticated;
GRANT ALL ON public.site_quality_runs, public.site_quality_findings, public.site_quality_targets, public.site_quality_occurrences TO service_role;
DROP POLICY IF EXISTS site_quality_runs_select_own ON public.site_quality_runs;
CREATE POLICY site_quality_runs_select_own ON public.site_quality_runs FOR SELECT TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = (SELECT auth.uid())));
DROP POLICY IF EXISTS site_quality_findings_select_own ON public.site_quality_findings;
CREATE POLICY site_quality_findings_select_own ON public.site_quality_findings FOR SELECT TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = (SELECT auth.uid())));

-- ---------- Owner: start a check, read the result ----------
-- Only a site that sends CortIQ data, or where the snippet was seen, is checked: nobody can point the checker at a
-- site by typing its domain. One check per 20 hours until limits per plan are decided.
CREATE OR REPLACE FUNCTION public.start_link_check(p_site_id uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid;
BEGIN
  PERFORM 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid() AND is_active FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.site_uptime WHERE site_id = p_site_id AND snippet_seen_at IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM public.page_views WHERE site_id = p_site_id AND viewed_at > now() - interval '28 days')
     AND NOT EXISTS (SELECT 1 FROM public.aggregate_pages_daily WHERE site_id = p_site_id AND day > (now() - interval '28 days')::date) THEN
    RAISE EXCEPTION 'CortIQ has not seen its tracking on this site yet. Install it first, then check the links.' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.site_quality_runs WHERE site_id = p_site_id AND kind = 'links' AND status IN ('queued', 'running')) THEN
    RAISE EXCEPTION 'A link check is already running for this site.' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.site_quality_runs WHERE site_id = p_site_id AND kind = 'links' AND status <> 'failed' AND created_at > now() - interval '20 hours') THEN
    RAISE EXCEPTION 'The links were checked today. A new check can start 20 hours after the last one.' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.site_quality_runs (site_id) VALUES (p_site_id) RETURNING id INTO v_id;
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION public.start_link_check(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_link_check(uuid) TO authenticated;

-- Page views per path, last 28 days: consented page views, or the consent-free totals where those are higher.
CREATE OR REPLACE FUNCTION public.link_check_page_views(p_site_id uuid) RETURNS TABLE (path text, views bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH consented AS (
    SELECT coalesce(nullif(regexp_replace(regexp_replace(url, '^[a-z]+://[^/?#]*', '', 'i'), '[?#].*$', ''), ''), '/') AS path, count(*) AS n
      FROM public.page_views WHERE site_id = p_site_id AND viewed_at > now() - interval '28 days' GROUP BY 1
  ), free AS (
    SELECT a.path, sum(a.pageviews)::bigint AS n FROM public.aggregate_pages_daily a
     WHERE a.site_id = p_site_id AND a.day > (now() - interval '28 days')::date GROUP BY 1
  ), both_sources AS (SELECT * FROM consented UNION ALL SELECT * FROM free)
  SELECT CASE WHEN length(b.path) > 1 THEN rtrim(b.path, '/') ELSE b.path END, max(b.n) FROM both_sources b
   GROUP BY 1 ORDER BY 2 DESC
$$;
REVOKE ALL ON FUNCTION public.link_check_page_views(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.link_check_page_views(uuid) TO service_role;

-- One row per open target, worst state first and then by page views. views is null when none were measured.
CREATE OR REPLACE FUNCTION public.get_link_findings(p_site_id uuid)
RETURNS TABLE (target text, state text, reason text, http_status integer, link_text text, pages text[], page_count bigint,
               views bigint, first_seen_at timestamptz, last_seen_at timestamptz, total bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  WITH v AS MATERIALIZED (SELECT * FROM public.link_check_page_views(p_site_id)),
  g AS (
    SELECT f.target, f.state, min(f.reason) AS reason, min(f.http_status) AS http_status, max(f.link_text) AS link_text,
           (array_agg(f.page_path ORDER BY v.views DESC NULLS LAST, f.page_path))[1:20] AS pages, count(*) AS page_count,
           sum(v.views)::bigint AS views, min(f.first_seen_at) AS first_seen_at, max(f.last_seen_at) AS last_seen_at
      FROM public.site_quality_findings f
      LEFT JOIN v ON v.path = CASE WHEN length(f.page_path) > 1 THEN rtrim(f.page_path, '/') ELSE f.page_path END
     WHERE f.site_id = p_site_id AND f.kind = 'links' AND f.resolved_at IS NULL
     GROUP BY f.target, f.state)
  SELECT g.*, count(*) OVER () FROM g
   ORDER BY array_position(ARRAY['broken', 'server_error', 'redirect_chain', 'insecure', 'unclear'], g.state), g.views DESC NULLS LAST, g.page_count DESC, g.target
   LIMIT 500;
END $$;
REVOKE ALL ON FUNCTION public.get_link_findings(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_link_findings(uuid) TO authenticated;

-- ---------- Worker (service role) ----------
-- Claims one run that is due. The lease keeps a second worker away while this one works.
CREATE OR REPLACE FUNCTION public.claim_link_check() RETURNS TABLE (run_id uuid, site_id uuid, domain text, status text, created_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  WITH due AS (
    SELECT r.id FROM public.site_quality_runs r
     WHERE r.status IN ('queued', 'running') AND r.next_step_at <= now()
     ORDER BY r.next_step_at LIMIT 1 FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE public.site_quality_runs r SET next_step_at = now() + interval '3 minutes', started_at = coalesce(r.started_at, now())
      FROM due WHERE r.id = due.id RETURNING r.id, r.site_id, r.status, r.created_at)
  SELECT c.id, c.site_id, s.domain, c.status, c.created_at FROM claimed c JOIN public.sites s ON s.id = c.site_id
$$;

-- Records what one page links to. New addresses join the queue until the run holds p_max of them; the rest are kept as
-- "not tested", so a finding on them is not taken for fixed.
CREATE OR REPLACE FUNCTION public.add_link_check_links(p_run_id uuid, p_page_path text, p_links jsonb, p_max integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_have integer;
BEGIN
  SELECT count(*) INTO v_have FROM public.site_quality_targets WHERE run_id = p_run_id;
  INSERT INTO public.site_quality_targets (run_id, url, display, host, state, reason)
  SELECT p_run_id, n.url, n.display, n.host, CASE WHEN n.i + v_have > p_max THEN 'not_tested' END, CASE WHEN n.i + v_have > p_max THEN 'Link limit reached' END
    FROM (SELECT l->>'url' AS url, l->>'display' AS display, l->>'host' AS host, row_number() OVER (ORDER BY o) AS i
            FROM jsonb_array_elements(p_links) WITH ORDINALITY AS x(l, o)
           WHERE NOT EXISTS (SELECT 1 FROM public.site_quality_targets t WHERE t.run_id = p_run_id AND t.url = l->>'url')) n
  ON CONFLICT DO NOTHING;
  INSERT INTO public.site_quality_occurrences (run_id, url, page_path, link_text)
  SELECT p_run_id, l->>'url', p_page_path, coalesce(l->>'text', '') FROM jsonb_array_elements(p_links) l
  ON CONFLICT DO NOTHING;
END $$;

-- Ends a run: problems become findings; an earlier finding is closed only when this run finished, read its page (or
-- found the page gone) and the link is gone or works. An unclear answer never replaces a known problem.
CREATE OR REPLACE FUNCTION public.finish_link_check(p_run_id uuid, p_status text, p_error text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.site_quality_runs;
BEGIN
  SELECT * INTO r FROM public.site_quality_runs WHERE id = p_run_id AND status IN ('queued', 'running') FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  INSERT INTO public.site_quality_findings AS f (site_id, target, page_path, state, reason, http_status, link_text)
  SELECT DISTINCT ON (t.display, o.page_path) r.site_id, t.display, o.page_path, t.state, t.reason, t.http_status, o.link_text
    FROM public.site_quality_occurrences o JOIN public.site_quality_targets t USING (run_id, url)
   WHERE o.run_id = p_run_id AND t.state IN ('broken', 'server_error', 'redirect_chain', 'insecure', 'unclear')
   ORDER BY t.display, o.page_path, array_position(ARRAY['broken', 'server_error', 'redirect_chain', 'insecure', 'unclear'], t.state)
  ON CONFLICT (site_id, kind, target, page_path) DO UPDATE SET
    state = CASE WHEN excluded.state = 'unclear' AND f.resolved_at IS NULL THEN f.state ELSE excluded.state END,
    reason = CASE WHEN excluded.state = 'unclear' AND f.resolved_at IS NULL THEN f.reason ELSE excluded.reason END,
    http_status = CASE WHEN excluded.state = 'unclear' AND f.resolved_at IS NULL THEN f.http_status ELSE excluded.http_status END,
    link_text = excluded.link_text, last_seen_at = now(),
    first_seen_at = CASE WHEN f.resolved_at IS NULL THEN f.first_seen_at ELSE now() END, resolved_at = NULL;

  IF p_status = 'done' THEN
    UPDATE public.site_quality_findings f SET resolved_at = now()
     WHERE f.site_id = r.site_id AND f.kind = 'links' AND f.resolved_at IS NULL
       AND (f.page_path = '/sitemap.xml' OR EXISTS (
             SELECT 1 FROM public.site_quality_targets p WHERE p.run_id = p_run_id AND p.is_page AND (p.page_read OR p.state = 'broken')
                AND regexp_replace(regexp_replace(p.url, '^[a-z]+://[^/?#]*', ''), '[?#].*$', '') = f.page_path))
       AND NOT EXISTS (
             SELECT 1 FROM public.site_quality_occurrences o JOIN public.site_quality_targets t USING (run_id, url)
              WHERE o.run_id = p_run_id AND t.display = f.target AND o.page_path = f.page_path AND t.state IS DISTINCT FROM 'ok');
  END IF;

  UPDATE public.site_quality_runs SET status = p_status, error = left(p_error, 200), finished_at = now(),
    pages_tested = c.pages, links_found = c.found, links_tested = c.tested
    FROM (SELECT count(*) FILTER (WHERE is_page AND page_read) AS pages, count(*) AS found,
                 count(*) FILTER (WHERE state IS NOT NULL AND state <> 'not_tested') AS tested
            FROM public.site_quality_targets WHERE run_id = p_run_id) c
   WHERE id = p_run_id;
  DELETE FROM public.site_quality_targets WHERE run_id = p_run_id;
END $$;

-- Runs and findings follow the site's retention, at most 400 days.
CREATE OR REPLACE FUNCTION public.site_quality_retention() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  WITH cut AS (SELECT s.id, now() - make_interval(days => least(coalesce(g.data_retention_days, 365), 400)) AS at
                 FROM public.sites s LEFT JOIN public.gdpr_settings g ON g.site_id = s.id),
  a AS (DELETE FROM public.site_quality_runs r USING cut WHERE r.site_id = cut.id AND r.created_at < cut.at)
  DELETE FROM public.site_quality_findings f USING cut WHERE f.site_id = cut.id AND f.last_seen_at < cut.at
$$;

CREATE OR REPLACE FUNCTION public.site_quality_cron_secret_matches(p_secret text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_secret IS NULL OR length(p_secret) < 32 THEN RETURN false; END IF;
  RETURN EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'site_quality_cron_secret' AND decrypted_secret = p_secret);
EXCEPTION WHEN undefined_table OR invalid_schema_name THEN RETURN false;
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['claim_link_check()', 'add_link_check_links(uuid, text, jsonb, integer)', 'finish_link_check(uuid, text, text)',
                           'site_quality_retention()', 'site_quality_cron_secret_matches(text)'] LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION public.' || f || ' FROM PUBLIC, anon, authenticated';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.' || f || ' TO service_role';
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'supabase_vault') THEN
    IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'site_quality_cron_secret') THEN
      PERFORM vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'site_quality_cron_secret',
        'x-cron-secret for the site-quality cron job → site-quality Edge Function');
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('site-quality-retention', '35 4 * * *', 'SELECT public.site_quality_retention()');
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'supabase_vault') THEN
      -- Calls the function only while a run is waiting.
      PERFORM cron.schedule('site-quality', '* * * * *', $job$
        SELECT net.http_post(
          url := 'https://cxmkdtgfocgbfizawlwa.supabase.co/functions/v1/site-quality',
          headers := jsonb_build_object('Content-Type', 'application/json',
            'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'site_quality_cron_secret')),
          body := '{}'::jsonb, timeout_milliseconds := 90000)
        WHERE EXISTS (SELECT 1 FROM public.site_quality_runs WHERE status IN ('queued', 'running') AND next_step_at <= now());
        $job$);
    END IF;
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
