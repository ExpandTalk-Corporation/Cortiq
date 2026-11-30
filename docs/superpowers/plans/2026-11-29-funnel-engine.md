# Funnel Engine (spec 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Session-based funnels in Postgres that customers can trust. A consented visit reaches step N when steps 1..N happen in order within the same visit, served from daily aggregates. Form and ecommerce funnels are also moved off writer-less tables and client-side counting.

**Architecture:**
- One monthly-partitioned `session_events` table is fed by `track-event` and `ecommerce-tracking` through a service-role-only RPC.
- Saved funnels are aggregated into `funnel_daily` by an hourly and a nightly pg_cron job.
- Reads go only through owner-checked RPCs: `get_funnel_report`, `explore_funnel`, `get_form_funnel` and `get_ecommerce_summary`.
- MCP reads through a service-role core function.
- UI: a new Funnels tab, plus rewired form and ecommerce views.

**Tech Stack:** Supabase Postgres (RLS, pg_cron), Deno Edge Functions, React 18 + TanStack Query + recharts, and Node test runner tests (PGlite for SQL, `edge-harness.mjs` for edge functions, source-string tests for UI).

**Spec:** `docs/superpowers/specs/2026-11-29-funnel-engine-design.md`

## Global Constraints

- **Migrations:** new files start at `supabase/migrations/20261218000001_…` and run in order. Never edit a migration that is already pushed.
- **Grants:**
  - `session_events` and `funnel_daily` are never granted to `anon` or `authenticated`. Revoke on the parent and on every partition.
  - Customer reads go only through RPCs that check ownership with `RAISE … USING ERRCODE = '42501'`.
- **Write gate:**
  - Session events are written only when the parent write succeeded. A row from the customer's Off or a jurisdiction drop never reaches the write. Consent is the same condition as the existing write (the tracker sends `session_id` only after analytics consent; `ecommerce-tracking` checks the ledger).
  - Session-event writes run in the background (`EdgeRuntime.waitUntil` via `runShadow`) and never change the response.
- **Props:**
  - Flat only; keys match `^[a-z0-9_]{1,40}$`; total ≤ 1024 bytes.
  - Values are masked with `looksIdentifying` from `_shared/aggregate.js`.
  - Never stored: click IDs (`gclid`, `fbclid`, `msclkid`, `ttclid`, `li_fat_id`, `wbraid`, `gbraid`), email, phone, `transaction_id`, `order_id`, `user_id`, `visitor_id`, `ip`.
  - Ecommerce allowlist: `item_id, item_name, item_category, price, quantity, currency, value`.
- **Visits and scope:**
  - `session_scope` is one of `'tab'`, `'page'` or `null`. Only `'page'` is excluded.
  - Funnel day = UTC day of step 1.
- **Exploration:** ≤ 31 days.
- **Copy:**
  - Required phrases: "visits with consent", "within the same visit", and "estimate" (when coverage comes from the banner acceptance rate).
  - Page-scope line: "N visits were measured per page view and are not included".
  - Never "all visitors", "complete", "100 %".
- **Tracker:** any change to `public/spa-tracking.js` needs the shared version bump to **5.5.25** in all 5 places plus a rebuilt plugin zip (`version-sync.test.mjs`, SRI manifest).
- **Language:** code, comments and UI copy are in English. Commits end with `Co-Authored-By: Claude Opus 5.5 (1M context) <noreply@anthropic.com>`.
- **Release gate (spec §6F):**
  - No `db push`, function deploy or FTP until tasks 1–11 are green and the load test (task 12) is documented.
  - Legal texts (task 13) are reviewed by the jurist agent before release.

## Review Focus

1. **Clock skew and late events:** step 2 timestamped before step 1 by a few ms, or a step arriving on the next UTC day. Expect strict `(occurred_at, id)` ordering and the funnel day = day of step 1, with later steps allowed up to the end of `p_to + 1 day`. Pinned in Task 2 (`next-day step` assertion).
2. **A funnel edited while the nightly backfill runs:** expect old aggregates to be deleted and the funnel re-marked `backfill_pending`, never mixed old/new numbers. Pinned in Task 2 (trigger assertion: steps update deletes `funnel_daily` and sets pending).
3. **A session timeout that splits one text `session_id` into two `tracking_sessions` rows:** expect events to attach to the row active at event time, so a funnel never spans two visits. Pinned in Task 1 (two-row resolve assertion).
4. **Prefix paths with `%` or `_`** (e.g. `/50%_off`): expect a literal prefix match, not a wildcard. Pinned in Task 2 (`funnel_step_match` escape assertion).
5. **A site with zero consented visits but aggregate measurement on:** expect coverage 0, not a division error, and an empty report rather than an exception. Pinned in Task 2 (coverage assertion with `aggregate_sources_daily` rows and no events).

## File Structure

| File | Responsibility |
|---|---|
| `supabase/migrations/20261218000001_session_events.sql` | `session_events` (partitioned), partition helpers, `tracking_sessions.session_scope`, `record_session_event` |
| `supabase/migrations/20261218000002_funnel_engine.sql` | `funnels` step validation + migration, `funnel_daily`, matching, counts, jobs, report/explore RPCs, cron |
| `supabase/migrations/20261218000003_funnel_retention.sql` | `run_data_retention()` extended with `session_events` + `funnel_daily` + partition drop |
| `supabase/migrations/20261218000004_form_funnel.sql` | `get_form_funnel` |
| `supabase/migrations/20261218000005_ecommerce_summary.sql` | `get_ecommerce_summary` |
| `supabase/functions/_shared/session-event-props.js` | `cleanProps`, `ECOMMERCE_KEYS`, `BLOCKED_KEYS` |
| `supabase/functions/_shared/session-events.ts` | `sessionEventFrom(body)`, `recordSessionEvent(client, …)` |
| `supabase/functions/track-event/index.ts` | background session-event write after successful writes |
| `supabase/functions/_shared/ecommerce-session-events.ts` | ecommerce body → one session event per item |
| `supabase/functions/ecommerce-tracking/index.ts` | one session event per item |
| `public/spa-tracking.js` (+ 4 version places, zip) | `metadata.session_scope`, 5.5.25 |
| `src/lib/funnelSteps.ts` | client step validation (mirrors SQL), chart rows, coverage copy |
| `src/hooks/useFunnels.ts`, `useFunnelReport.ts`, `useFunnelExplore.ts` | data hooks |
| `src/components/dashboard/tabs/FunnelsTab.tsx`, `src/components/dashboard/funnels/FunnelStepEditor.tsx`, `.../funnels/FunnelChart.tsx` | UI |
| `src/hooks/useFormAnalytics.tsx`, `FormFunnelVisualization.tsx` | form funnel on `get_form_funnel` |
| `src/hooks/useEcommerceSummary.ts`, `tabs/EcommerceTab.tsx` | ecommerce on `get_ecommerce_summary` |
| `supabase/functions/_shared/mcp-funnels.ts`, `supabase/functions/mcp-server/index.ts` | `cortiq_funnel_completion` on `funnel_report_core` |
| `supabase/functions/funnel-analyzer/` | deleted |
| `scripts/funnel-loadtest/` | seed + timing script |
| `docs/runbooks/funnel-engine.md` | operations, load-test results, release checklist |
| `src/pages/Privacy.tsx`, `DPA.md`, `GDPR.md`, `CLAUDE.md`, `docs/legal/2026-12-funnel-engine-review.md` | legal texts, jurist review, project notes |
| `tests/foundation/funnel-engine.sql` + `.test.mjs`, `funnel-retention.*`, `form-ecommerce-summaries.*`, `session-event-props.test.mjs`, `session-events-ingest.test.mjs`, `funnel-boundaries.test.mjs`, `funnels-ui.test.mjs`, `funnel-loadtest.test.mjs`, `funnel-legal-texts.test.mjs` | tests |

Run all foundation tests with `npm run test:foundation`. Run one file with `node --test tests/foundation/<file>.test.mjs`.

**PGlite fixture pattern** (used in tasks 1–4):
- A `*.sql` file starts with `BEGIN;` and creates the roles `anon`, `authenticated` and `service_role`.
- It creates the `auth` schema with `auth.uid()` reading `request.jwt.claim.sub`, then stub tables.
- Migrations are pulled in with `\ir ../../supabase/migrations/<file>.sql`.
- Assertions run in `DO $$ … ASSERT … $$` blocks, and the file ends with `ROLLBACK;`.
- The `.test.mjs` inlines `\ir` lines and runs `db.exec(sql)` with `assert.doesNotReject`. Copy the loader from `tests/foundation/reported-channel.test.mjs:15-23`.
- Switch user with `SELECT set_config('request.jwt.claim.sub', '<uuid>', true);`.
- A refused call is asserted with `EXCEPTION WHEN insufficient_privilege THEN NULL`.

---

### Task 1: `session_events` storage and the write RPC

**Files:**
- Create: `supabase/migrations/20261218000001_session_events.sql`
- Create: `tests/foundation/funnel-engine.sql` (first part; Task 2 appends)
- Create: `tests/foundation/funnel-engine.test.mjs`

**Interfaces:**
- Produces:
  - Table `public.session_events(id bigint, site_id uuid, session_id uuid, occurred_at timestamptz, event_name text, page_path text, props jsonb)`, partitioned by `occurred_at`.
  - `public.ensure_session_event_partitions(p_from date, p_months int) RETURNS int`, which returns the number of partitions created.
  - `public.drop_old_session_event_partitions(p_before date) RETURNS int`, which drops partitions whose upper bound ≤ `p_before`.
  - Column `public.tracking_sessions.session_scope text` (`'tab'|'page'|null`).
  - `public.record_session_event(p_site_id uuid, p_session text, p_at timestamptz, p_event_name text, p_page_path text, p_props jsonb, p_session_scope text) RETURNS bigint`. It returns the new id, or null when there is no session row or the event is a duplicate. Service role only.

- [ ] **Step 1: Write the failing fixture**

`tests/foundation/funnel-engine.sql`:

```sql
-- Run only in an EMPTY, disposable database. All fixtures roll back.
-- Funnel engine (docs/superpowers/plans/2026-11-29-funnel-engine.md).
BEGIN;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid NOT NULL, domain text,
  aggregate_measurement boolean NOT NULL DEFAULT false, session_timeout_minutes integer);
CREATE TABLE public.tracking_sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid, session_id text,
  started_at timestamptz DEFAULT now(), last_activity timestamptz, page_views integer DEFAULT 1);

\ir ../../supabase/migrations/20261218000001_session_events.sql

INSERT INTO public.sites (id, user_id, domain) VALUES
  ('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'shop.example'),
  ('22222222-2222-4222-8222-222222222222', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'other.example');

-- Partitions for the fixture months (the nightly job does this in production).
SELECT public.ensure_session_event_partitions(date '2026-10-01', 3);

DO $$
DECLARE
  a constant uuid := '11111111-1111-4111-8111-111111111111';
  s1 uuid; s2 uuid; id1 bigint; id2 bigint; n integer;
BEGIN
  -- Grants: nothing for anon/authenticated on the parent or any partition.
  ASSERT NOT has_table_privilege('authenticated', 'public.session_events', 'SELECT'), 'no authenticated select';
  ASSERT NOT has_table_privilege('anon', 'public.session_events', 'INSERT'), 'no anon insert';
  ASSERT NOT has_table_privilege('authenticated', 'public.session_events_y2026m11', 'SELECT'), 'no grant on partition';
  ASSERT NOT has_function_privilege('authenticated', 'public.record_session_event(uuid, text, timestamptz, text, text, jsonb, text)', 'EXECUTE'),
    'write RPC is service role only';
  ASSERT has_function_privilege('service_role', 'public.record_session_event(uuid, text, timestamptz, text, text, jsonb, text)', 'EXECUTE'),
    'service role can write';

  -- Idempotent partition creation.
  ASSERT public.ensure_session_event_partitions(date '2026-10-01', 3) = 0, 'second call creates nothing';

  -- No session row → null, nothing written.
  ASSERT public.record_session_event(a, 's-x', '2026-11-10 10:00Z', 'page_view', '/', '{}', 'tab') IS NULL, 'unknown session';

  -- Session split by timeout: two rows for the same text id; events attach to the row active at event time.
  INSERT INTO public.tracking_sessions (site_id, session_id, started_at, last_activity)
    VALUES (a, 's-1', '2026-11-10 10:00Z', '2026-11-10 10:10Z') RETURNING id INTO s1;
  INSERT INTO public.tracking_sessions (site_id, session_id, started_at, last_activity)
    VALUES (a, 's-1', '2026-11-10 12:00Z', '2026-11-10 12:05Z') RETURNING id INTO s2;
  id1 := public.record_session_event(a, 's-1', '2026-11-10 10:05Z', 'page_view', '/a', '{}', 'tab');
  id2 := public.record_session_event(a, 's-1', '2026-11-10 12:03Z', 'page_view', '/b', '{}', 'tab');
  ASSERT (SELECT session_id FROM public.session_events WHERE id = id1) = s1, 'first visit row';
  ASSERT (SELECT session_id FROM public.session_events WHERE id = id2) = s2, 'second visit row';

  -- Routed to the November partition.
  ASSERT (SELECT count(*) FROM public.session_events_y2026m11) = 2, 'routed to month partition';

  -- session_scope is set once from the first event and never overwritten.
  ASSERT (SELECT session_scope FROM public.tracking_sessions WHERE id = s1) = 'tab', 'scope set';
  PERFORM public.record_session_event(a, 's-1', '2026-11-10 10:06Z', 'click', '/a', '{}', 'page');
  ASSERT (SELECT session_scope FROM public.tracking_sessions WHERE id = s1) = 'tab', 'scope not overwritten';
  PERFORM public.record_session_event(a, 's-1', '2026-11-10 10:06Z', 'click', '/a', '{}', 'bogus');
  ASSERT (SELECT count(*) FROM public.session_events WHERE session_id = s1 AND event_name = 'click') = 2,
    'bad scope value is ignored, the event is kept';

  -- Dedup: same session + event + item_id within 2 s → null; at 3 s → written.
  ASSERT public.record_session_event(a, 's-1', '2026-11-10 10:07:00Z', 'add_to_cart', '/p', '{"item_id":"sku-1"}', 'tab') IS NOT NULL, 'first add';
  ASSERT public.record_session_event(a, 's-1', '2026-11-10 10:07:02Z', 'add_to_cart', '/p', '{"item_id":"sku-1"}', 'tab') IS NULL, 'dup within 2 s';
  ASSERT public.record_session_event(a, 's-1', '2026-11-10 10:07:01Z', 'add_to_cart', '/p', '{"item_id":"sku-2"}', 'tab') IS NOT NULL, 'other item';
  ASSERT public.record_session_event(a, 's-1', '2026-11-10 10:07:03Z', 'add_to_cart', '/p', '{"item_id":"sku-1"}', 'tab') IS NOT NULL, 'at 3 s kept';

  -- Constraints: bad event names and oversized props are refused.
  BEGIN
    PERFORM public.record_session_event(a, 's-1', '2026-11-10 10:08Z', 'Page View', '/', '{}', 'tab');
    ASSERT false, 'bad event name must fail';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM public.record_session_event(a, 's-1', '2026-11-10 10:08Z', 'x', '/', jsonb_build_object('k', repeat('v', 1100)), 'tab');
    ASSERT false, 'props over 1 kB must fail';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- A missing partition fails loudly; the row is never silently dropped.
  INSERT INTO public.tracking_sessions (site_id, session_id, started_at, last_activity)
    VALUES (a, 's-old', '2020-01-01 10:00Z', '2020-01-01 10:01Z');
  BEGIN
    PERFORM public.record_session_event(a, 's-old', '2020-01-01 10:00:30Z', 'page_view', '/', '{}', 'tab');
    ASSERT false, 'missing partition must raise';
  EXCEPTION WHEN others THEN
    ASSERT SQLERRM LIKE '%no partition%', 'expected the missing-partition error, got: ' || SQLERRM;
  END;
  ASSERT NOT EXISTS (SELECT 1 FROM public.session_events WHERE occurred_at < '2021-01-01'), 'nothing stored';

  -- Partition drop: upper bound ≤ p_before.
  ASSERT public.drop_old_session_event_partitions(date '2026-11-01') = 1, 'October dropped';
  ASSERT to_regclass('public.session_events_y2026m10') IS NULL AND to_regclass('public.session_events_y2026m11') IS NOT NULL,
    'only partitions fully before the cutoff';
END $$;

ROLLBACK;
```

`tests/foundation/funnel-engine.test.mjs`:

```js
// tests/foundation/funnel-engine.test.mjs
// Funnel engine: session_events, funnel_daily, report RPCs (docs/superpowers/plans/2026-11-29-funnel-engine.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('PostgreSQL: session_events storage, funnels, daily aggregates and report RPCs', async () => {
  const db = new PGlite();
  const sql = read('./funnel-engine.sql').replace(/^\\ir \.\.\/\.\.\/(.*)$/gm, (_, p) => read(`../../${p}`));
  try {
    await assert.doesNotReject(db.exec(sql));
  } finally {
    await db.close();
  }
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test tests/foundation/funnel-engine.test.mjs`
Expected: FAIL with ENOENT for `20261218000001_session_events.sql`.

- [ ] **Step 3: Write the migration**

`supabase/migrations/20261218000001_session_events.sql`:

```sql
-- Funnel engine, part 1: consented session events, partitioned by month.
-- Spec: docs/superpowers/specs/2026-11-29-funnel-engine-design.md §1, §4.

ALTER TABLE public.tracking_sessions
  ADD COLUMN IF NOT EXISTS session_scope text CHECK (session_scope IN ('tab', 'page'));
COMMENT ON COLUMN public.tracking_sessions.session_scope IS
  'tab = id kept in sessionStorage; page = memory only (each full page load is a new visit, excluded from funnels); null = before 5.5.25 (included).';

CREATE SEQUENCE IF NOT EXISTS public.session_events_id_seq;

CREATE TABLE IF NOT EXISTS public.session_events (
  id bigint NOT NULL DEFAULT nextval('public.session_events_id_seq'),
  site_id uuid NOT NULL,
  session_id uuid NOT NULL,           -- tracking_sessions.id (no FK: partitioned + retention deletes)
  occurred_at timestamptz NOT NULL,
  event_name text NOT NULL CHECK (event_name ~ '^[a-z0-9_]{1,40}$'),
  page_path text CHECK (page_path IS NULL OR length(page_path) <= 512),
  props jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(props) = 'object' AND octet_length(props::text) <= 1024),
  PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);

CREATE INDEX IF NOT EXISTS session_events_site_time_idx ON public.session_events (site_id, occurred_at);
CREATE INDEX IF NOT EXISTS session_events_site_event_time_idx ON public.session_events (site_id, event_name, occurred_at);
CREATE INDEX IF NOT EXISTS session_events_session_time_idx ON public.session_events (session_id, occurred_at);

ALTER TABLE public.session_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.session_events FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.session_events_id_seq FROM PUBLIC, anon, authenticated;

-- Create monthly partitions session_events_yYYYYmMM from p_from's month, p_months ahead. Returns how many were new.
CREATE OR REPLACE FUNCTION public.ensure_session_event_partitions(p_from date, p_months integer)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  m date := date_trunc('month', p_from)::date;
  name text;
  created integer := 0;
BEGIN
  FOR i IN 0 .. greatest(p_months, 1) - 1 LOOP
    name := format('session_events_y%sm%s', to_char(m, 'YYYY'), to_char(m, 'MM'));
    IF to_regclass('public.' || name) IS NULL THEN
      -- Bounds are explicit UTC literals so the session time zone never shifts a month boundary.
      EXECUTE format('CREATE TABLE public.%I PARTITION OF public.session_events FOR VALUES FROM (%L) TO (%L)',
        name, to_char(m, 'YYYY-MM-DD') || ' 00:00:00+00',
        to_char((m + interval '1 month')::date, 'YYYY-MM-DD') || ' 00:00:00+00');
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', name);
      EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', name);
      created := created + 1;
    END IF;
    m := (m + interval '1 month')::date;
  END LOOP;
  RETURN created;
END $$;

-- Drop monthly partitions whose upper bound is on or before p_before. Returns how many were dropped.
CREATE OR REPLACE FUNCTION public.drop_old_session_event_partitions(p_before date)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r record;
  dropped integer := 0;
BEGIN
  FOR r IN
    SELECT c.relname,
           to_date(substring(c.relname from 'y(\d{4})m(\d{2})$'), 'YYYYMM') AS month_start
      FROM pg_catalog.pg_inherits i
      JOIN pg_catalog.pg_class c ON c.oid = i.inhrelid
     WHERE i.inhparent = 'public.session_events'::regclass
  LOOP
    IF r.month_start IS NOT NULL AND (r.month_start + interval '1 month')::date <= p_before THEN
      EXECUTE format('DROP TABLE public.%I', r.relname);
      dropped := dropped + 1;
    END IF;
  END LOOP;
  RETURN dropped;
END $$;

-- Write one event for the visit active at p_at. Null when there is no such visit or the event is a duplicate
-- (same visit, event and item_id within 2 s). Scope is stored once, from the first event that carries one.
CREATE OR REPLACE FUNCTION public.record_session_event(
  p_site_id uuid, p_session text, p_at timestamptz, p_event_name text, p_page_path text, p_props jsonb, p_session_scope text)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_timeout integer;
  v_row uuid;
  v_item text := p_props ->> 'item_id';
  v_id bigint;
BEGIN
  IF p_site_id IS NULL OR p_session IS NULL OR p_at IS NULL THEN RETURN NULL; END IF;
  SELECT coalesce(s.session_timeout_minutes, 30) INTO v_timeout FROM public.sites s WHERE s.id = p_site_id;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT t.id INTO v_row
    FROM public.tracking_sessions t
   WHERE t.site_id = p_site_id AND t.session_id = p_session
     AND t.started_at <= p_at + interval '5 seconds'
     AND coalesce(t.last_activity, t.started_at) > p_at - make_interval(mins => v_timeout)
   ORDER BY t.started_at DESC
   LIMIT 1;
  IF v_row IS NULL THEN RETURN NULL; END IF;

  IF p_session_scope IN ('tab', 'page') THEN
    UPDATE public.tracking_sessions SET session_scope = p_session_scope WHERE id = v_row AND session_scope IS NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.session_events e
     WHERE e.session_id = v_row AND e.event_name = p_event_name
       AND e.occurred_at BETWEEN p_at - interval '2 seconds' AND p_at + interval '2 seconds'
       AND (e.props ->> 'item_id') IS NOT DISTINCT FROM v_item
       AND v_item IS NOT NULL
  ) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.session_events (site_id, session_id, occurred_at, event_name, page_path, props)
  VALUES (p_site_id, v_row, p_at, p_event_name, left(p_page_path, 512), coalesce(p_props, '{}'::jsonb))
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

REVOKE ALL ON FUNCTION public.ensure_session_event_partitions(date, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.drop_old_session_event_partitions(date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_session_event(uuid, text, timestamptz, text, text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_session_event(uuid, text, timestamptz, text, text, jsonb, text) TO service_role;

-- Current month + 3 ahead at deploy; the nightly funnel job keeps 3 months ahead after that.
SELECT public.ensure_session_event_partitions(current_date, 4);
```

Notes for the implementer:
- Dedup applies only when `item_id` is present. Page views and clicks without an item are never deduplicated (spec §5: dedup on (session, event, item_id)).
- An insert with no matching partition raises `no partition of relation "session_events" found for row` (SQLSTATE 23514, a check_violation). The fixture catches it with `others`. Because the caller runs this in the background, the error is logged by the edge function and the parent request is unaffected.
- `p_at + interval '5 seconds'` on `started_at` tolerates the first event arriving a moment before `ingest_pageview` stamps `started_at`.

- [ ] **Step 4: Run it to verify it passes**

Run: `node --test tests/foundation/funnel-engine.test.mjs`
Expected: PASS (1 test).

If PGlite rejects `has_table_privilege` on a partition name, check `to_regclass('public.session_events_y2026m11') IS NOT NULL` first. The partition must exist because `ensure_session_event_partitions(date '2026-10-01', 3)` creates 10, 11 and 12.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20261218000001_session_events.sql tests/foundation/funnel-engine.sql tests/foundation/funnel-engine.test.mjs
git commit -m "feat(funnels): session_events partitioned storage and record_session_event"
```

---

### Task 2: Funnel definitions, counting, daily jobs and report RPCs

**Files:**
- Create: `supabase/migrations/20261218000002_funnel_engine.sql`
- Modify: `tests/foundation/funnel-engine.sql` (insert the block below just before the final `ROLLBACK;`)

**Interfaces:**
- Consumes: `public.session_events` and `public.tracking_sessions.session_scope` (Task 1).
- Produces:
  - **`funnels` changes:**
    - Columns `public.funnels.steps_version integer` and `public.funnels.backfill_pending boolean`.
    - CHECK `funnels_steps_valid`: `NOT is_active OR funnel_steps_valid(steps)`.
  - **Table:** `public.funnel_daily(funnel_id uuid, site_id uuid, steps_version int, day date, step_index smallint, visits int)`.
  - **Matching and counting:**
    - `public.funnel_steps_valid(jsonb) RETURNS boolean`.
    - `public.funnel_step_match(text, text, jsonb, jsonb) RETURNS boolean`.
    - `public.funnel_counts(p_site_id uuid, p_steps jsonb, p_from date, p_to date) RETURNS TABLE(day date, step_index int, visits bigint)`.
  - **Daily jobs:**
    - `public.compute_funnel_daily(p_funnel_id uuid, p_from date, p_to date) RETURNS int`.
    - `public.refresh_funnels_hourly(p_now timestamptz DEFAULT now()) RETURNS int`.
    - `public.refresh_funnels_nightly(p_today date DEFAULT (now() AT TIME ZONE 'UTC')::date) RETURNS jsonb`.
  - **Report RPCs:**
    - `public.funnel_report_core(p_site_id uuid, p_funnel_id uuid, p_from date, p_to date) RETURNS jsonb`. Service role only; MCP uses it.
    - `public.get_funnel_report(p_site_id uuid, p_funnel_id uuid, p_from date, p_to date) RETURNS jsonb`. Authenticated, with owner check.
    - `public.explore_funnel(p_site_id uuid, p_steps jsonb, p_from date, p_to date) RETURNS jsonb`. Authenticated, with owner check, ≤ 31 days.
  - **Report JSON shape** (used by Tasks 10 and 11):

```json
{
  "funnel_id": "uuid | null", "name": "text | null", "from": "YYYY-MM-DD", "to": "YYYY-MM-DD",
  "steps": [{ "index": 1, "name": "View product", "visits": 4, "conversion_from_previous": null,
              "conversion_from_first": 1.0, "drop_off": null }],
  "page_scope_visits": 1,
  "coverage": { "kind": "exact", "consented_visits": 10, "all_visits": 40, "rate": 0.25 }
            | { "kind": "estimate", "answers": 4, "rate": 0.75 },
  "backfill_pending": false,
  "exploration": false
}
```

**Versioning decision:**
- Editing `steps` bumps `steps_version`, and reads use only rows with the current version.
- If the nightly backfill is computing the old definition when the customer saves a new one, it can only leave invisible rows behind.
- Those rows are removed by the next compute of the same range, which deletes by `funnel_id` and day regardless of version.
- This is why no lock is held between the job and the customer's save.

- [ ] **Step 1: Write the failing fixture block**

Insert into `tests/foundation/funnel-engine.sql` before `ROLLBACK;`:

```sql
-- ---------- Task 2: funnels, counting, daily aggregates, reports ----------
CREATE TABLE public.funnels (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE, funnel_name text NOT NULL, steps jsonb NOT NULL,
  is_active boolean DEFAULT true, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
CREATE TABLE public.gdpr_settings (site_id uuid PRIMARY KEY, data_retention_days integer);
CREATE TABLE public.aggregate_sources_daily (site_id uuid, day date, visits integer NOT NULL DEFAULT 0);
CREATE TABLE public.cookie_consents (site_id uuid, consent_types jsonb, created_at timestamptz DEFAULT now());

-- Old-format rows, migrated by the migration below.
INSERT INTO public.funnels (id, site_id, funnel_name, steps) VALUES
  ('f0000000-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'Old',
   '[{"name":"Products","url":"https://shop.example/products","event":"page_view"},{"name":"Checkout","url":"/checkout","event":""}]'),
  ('f0000000-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'Broken', '[{"name":"Only one","url":"/x"}]');

\ir ../../supabase/migrations/20261218000002_funnel_engine.sql

DO $$
DECLARE
  a constant uuid := '11111111-1111-4111-8111-111111111111';
  b constant uuid := '22222222-2222-4222-8222-222222222222';
  stepsA constant jsonb := '[
    {"name":"View product","match":{"event_name":"page_view","page_path":"/products","path_match":"prefix"}},
    {"name":"Add to cart","match":{"event_name":"add_to_cart"}},
    {"name":"Purchase","match":{"event_name":"purchase"}}]';
  stepsB constant jsonb := '[
    {"name":"View product","match":{"event_name":"page_view","page_path":"/products","path_match":"prefix"}},
    {"name":"Shoes in cart","match":{"event_name":"add_to_cart","props":{"item_category":"shoes"}}}]';
  fa uuid; fb uuid; fo uuid; v1 uuid; v2 uuid; v3 uuid; v4 uuid; v5 uuid; v6 uuid; r jsonb; n integer;
BEGIN
  -- Old-format migration.
  ASSERT (SELECT steps -> 0 -> 'match' FROM public.funnels WHERE id = 'f0000000-0000-4000-8000-000000000001')
       = '{"event_name":"page_view","page_path":"/products","path_match":"prefix"}'::jsonb, 'url → path prefix';
  ASSERT (SELECT steps -> 1 -> 'match' ->> 'event_name' FROM public.funnels WHERE id = 'f0000000-0000-4000-8000-000000000001')
       = 'page_view', 'empty event → page_view';
  ASSERT (SELECT is_active FROM public.funnels WHERE id = 'f0000000-0000-4000-8000-000000000001'), 'valid old row stays active';
  ASSERT NOT (SELECT is_active FROM public.funnels WHERE id = 'f0000000-0000-4000-8000-000000000002'), 'invalid old row deactivated';
  DELETE FROM public.funnels;

  -- Validation.
  ASSERT public.funnel_steps_valid(stepsA), 'valid steps';
  ASSERT NOT public.funnel_steps_valid('[{"name":"x","match":{"event_name":"a"}}]'), 'one step';
  ASSERT NOT public.funnel_steps_valid('[{"name":"x","match":{}},{"name":"y","match":{"event_name":"b"}}]'), 'empty match';
  ASSERT NOT public.funnel_steps_valid('[{"name":"x","match":{"page_path":"products"}},{"name":"y","match":{"event_name":"b"}}]'), 'path without /';
  ASSERT NOT public.funnel_steps_valid('[{"name":"x","match":{"event_name":"a","props":{"k":{"n":1}}}},{"name":"y","match":{"event_name":"b"}}]'), 'nested prop';
  ASSERT NOT public.funnel_steps_valid('"nope"'), 'not an array';
  BEGIN
    INSERT INTO public.funnels (site_id, funnel_name, steps) VALUES (a, 'bad', '[{"name":"x"}]');
    ASSERT false, 'active invalid funnel must fail';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- Literal prefix matching (Review Focus 4).
  ASSERT public.funnel_step_match('page_view', '/50%off/x', '{}', '{"page_path":"/50%off","path_match":"prefix"}'), 'literal %';
  ASSERT NOT public.funnel_step_match('page_view', '/50xoff', '{}', '{"page_path":"/50%","path_match":"prefix"}'), '% is not a wildcard';
  ASSERT NOT public.funnel_step_match('page_view', '/axb', '{}', '{"page_path":"/a_b","path_match":"prefix"}'), '_ is not a wildcard';
  ASSERT NOT public.funnel_step_match('page_view', '/products/x', '{}', '{"page_path":"/products"}'), 'exact is the default';
  ASSERT public.funnel_step_match('add_to_cart', '/p', '{"price":10}', '{"event_name":"add_to_cart","props":{"price":10}}'), 'numeric prop';

  -- Visits (session rows) and events. Start from a clean event table.
  DELETE FROM public.session_events;
  INSERT INTO public.tracking_sessions (site_id, session_id, started_at, session_scope)
    VALUES (a, 'v1', '2026-11-10 10:00Z', 'tab') RETURNING id INTO v1;
  INSERT INTO public.tracking_sessions (site_id, session_id, started_at, session_scope)
    VALUES (a, 'v2', '2026-11-10 09:00Z', NULL) RETURNING id INTO v2;
  INSERT INTO public.tracking_sessions (site_id, session_id, started_at, session_scope)
    VALUES (a, 'v3', '2026-11-10 11:00Z', 'tab') RETURNING id INTO v3;
  INSERT INTO public.tracking_sessions (site_id, session_id, started_at, session_scope)
    VALUES (a, 'v4', '2026-11-10 12:00Z', 'page') RETURNING id INTO v4;
  INSERT INTO public.tracking_sessions (site_id, session_id, started_at, session_scope)
    VALUES (b, 'v5', '2026-11-10 12:00Z', 'tab') RETURNING id INTO v5;
  INSERT INTO public.tracking_sessions (site_id, session_id, started_at, session_scope)
    VALUES (a, 'v6', '2026-11-10 23:50Z', 'tab') RETURNING id INTO v6;
  INSERT INTO public.session_events (site_id, session_id, occurred_at, event_name, page_path, props) VALUES
    -- v1: full funnel, shoes.
    (a, v1, '2026-11-10 10:00Z', 'page_view', '/products/1', '{}'),
    (a, v1, '2026-11-10 10:01Z', 'add_to_cart', '/products/1', '{"item_category":"shoes"}'),
    (a, v1, '2026-11-10 10:02Z', 'purchase', '/thanks', '{}'),
    -- v2: add_to_cart BEFORE step 1 → step 1 only.
    (a, v2, '2026-11-10 09:00Z', 'add_to_cart', '/x', '{}'),
    (a, v2, '2026-11-10 09:01Z', 'page_view', '/products', '{}'),
    -- v3: repeated step 1, hats → step 2 once.
    (a, v3, '2026-11-10 11:00Z', 'page_view', '/products/1', '{}'),
    (a, v3, '2026-11-10 11:01Z', 'page_view', '/products/2', '{}'),
    (a, v3, '2026-11-10 11:02Z', 'page_view', '/products/3', '{}'),
    (a, v3, '2026-11-10 11:03Z', 'add_to_cart', '/products/3', '{"item_category":"hats"}'),
    -- v4: page scope → excluded.
    (a, v4, '2026-11-10 12:00Z', 'page_view', '/products/1', '{}'),
    (a, v4, '2026-11-10 12:01Z', 'add_to_cart', '/products/1', '{}'),
    (a, v4, '2026-11-10 12:02Z', 'purchase', '/thanks', '{}'),
    -- v5: other site.
    (b, v5, '2026-11-10 12:00Z', 'page_view', '/products/1', '{}'),
    (b, v5, '2026-11-10 12:01Z', 'add_to_cart', '/products/1', '{}'),
    -- v6: step 1 at 23:59 on the 10th, step 2 after midnight (Review Focus 1), step 1 again on the 11th.
    (a, v6, '2026-11-10 23:59:59Z', 'page_view', '/products/9', '{}'),
    (a, v6, '2026-11-11 00:00:30Z', 'add_to_cart', '/products/9', '{}'),
    (a, v6, '2026-11-11 00:01:00Z', 'page_view', '/products/9', '{}');

  INSERT INTO public.funnels (site_id, funnel_name, steps) VALUES (a, 'A', stepsA) RETURNING id INTO fa;
  INSERT INTO public.funnels (site_id, funnel_name, steps) VALUES (a, 'B', stepsB) RETURNING id INTO fb;
  INSERT INTO public.funnels (site_id, funnel_name, steps) VALUES (b, 'Other', stepsA) RETURNING id INTO fo;
  ASSERT (SELECT backfill_pending AND steps_version = 1 FROM public.funnels WHERE id = fa), 'new funnel pending, version 1';

  -- Raw counts: day = UTC day of step 1; later steps may fall on the next day.
  ASSERT (SELECT jsonb_object_agg(step_index, visits) FROM public.funnel_counts(a, stepsA, '2026-11-10', '2026-11-10'))
       = '{"1": 4, "2": 3, "3": 1}'::jsonb, 'A raw counts';
  ASSERT (SELECT jsonb_object_agg(step_index, visits) FROM public.funnel_counts(a, stepsB, '2026-11-10', '2026-11-10'))
       = '{"1": 4, "2": 1}'::jsonb, 'prop filter';
  -- v6 reached step 1 on the 10th: computing the 11th alone does not count it again.
  ASSERT NOT EXISTS (SELECT 1 FROM public.funnel_counts(a, stepsA, '2026-11-11', '2026-11-11')), 'no double count across days';
  ASSERT NOT EXISTS (SELECT 1 FROM public.funnel_counts(a, stepsA, '2026-11-20', '2026-11-21')), 'empty range → no rows';

  -- Hourly job == raw query (drift test).
  n := public.refresh_funnels_hourly('2026-11-11 05:00Z');
  ASSERT n >= 1, 'hourly job wrote rows';
  ASSERT (SELECT jsonb_object_agg(step_index, s) FROM (SELECT step_index, sum(visits) s FROM public.funnel_daily
            WHERE funnel_id = fa GROUP BY 1) x)
       = (SELECT jsonb_object_agg(step_index, s) FROM (SELECT step_index, sum(visits) s
            FROM public.funnel_counts(a, stepsA, '2026-11-10', '2026-11-11') GROUP BY 1) y), 'daily == raw';
  ASSERT NOT EXISTS (SELECT 1 FROM public.funnel_daily WHERE funnel_id = fo AND site_id <> b), 'site isolation in aggregates';

  -- Grants.
  ASSERT NOT has_table_privilege('authenticated', 'public.funnel_daily', 'SELECT'), 'no grant on funnel_daily';
  ASSERT NOT has_function_privilege('authenticated', 'public.funnel_report_core(uuid, uuid, date, date)', 'EXECUTE'), 'core is service only';
  ASSERT has_function_privilege('service_role', 'public.funnel_report_core(uuid, uuid, date, date)', 'EXECUTE'), 'service can read core';
  ASSERT has_function_privilege('authenticated', 'public.get_funnel_report(uuid, uuid, date, date)', 'EXECUTE'), 'authenticated report';
  ASSERT NOT has_function_privilege('anon', 'public.get_funnel_report(uuid, uuid, date, date)', 'EXECUTE'), 'anon cannot';
  ASSERT NOT has_function_privilege('authenticated', 'public.compute_funnel_daily(uuid, date, date)', 'EXECUTE'), 'jobs are not callable';

  -- Report as the owner.
  INSERT INTO public.cookie_consents (site_id, consent_types, created_at) VALUES
    (a, '{"analytics":true}', '2026-11-10 10:00Z'), (a, '{"analytics":true}', '2026-11-10 10:00Z'),
    (a, '{"analytics":true}', '2026-11-10 10:00Z'), (a, '{"analytics":false}', '2026-11-10 10:00Z');
  PERFORM set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
  r := public.get_funnel_report(a, fa, '2026-11-10', '2026-11-11');
  ASSERT jsonb_array_length(r -> 'steps') = 3, 'three steps';
  ASSERT (r #>> '{steps,0,visits}')::int = 4 AND (r #>> '{steps,1,visits}')::int = 3 AND (r #>> '{steps,2,visits}')::int = 1, 'report counts';
  ASSERT (r #>> '{steps,1,conversion_from_previous}')::numeric = 0.75 AND (r #>> '{steps,1,drop_off}')::int = 1, 'conversion + drop-off';
  ASSERT (r #>> '{steps,0,conversion_from_previous}') IS NULL, 'step 1 has no previous';
  ASSERT (r ->> 'page_scope_visits')::int = 1, 'page-scope line';
  ASSERT r #>> '{coverage,kind}' = 'estimate' AND (r #>> '{coverage,rate}')::numeric = 0.75, 'estimate from banner';
  ASSERT (r ->> 'backfill_pending')::boolean, 'not backfilled yet';
  -- Empty range: zeros, not an error.
  r := public.get_funnel_report(a, fa, '2026-11-20', '2026-11-21');
  ASSERT (r #>> '{steps,0,visits}')::int = 0 AND (r #>> '{steps,1,conversion_from_previous}')::numeric = 0, 'zeros';
  -- Exploration == report for the same range.
  r := public.explore_funnel(a, stepsA, '2026-11-10', '2026-11-11');
  ASSERT (r #>> '{steps,2,visits}')::int = 1 AND (r ->> 'exploration')::boolean, 'explore counts';
  BEGIN
    PERFORM public.explore_funnel(a, stepsA, '2026-10-01', '2026-11-11');
    ASSERT false, 'more than 31 days must fail';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.get_funnel_report(a, fo, '2026-11-10', '2026-11-11');
    ASSERT false, 'funnel of another site must fail';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;

  -- Exact coverage with aggregate measurement on and zero consented visits (Review Focus 5).
  UPDATE public.sites SET aggregate_measurement = true WHERE id = a;
  INSERT INTO public.aggregate_sources_daily (site_id, day, visits) VALUES (a, '2026-11-25', 40);
  r := public.get_funnel_report(a, fa, '2026-11-25', '2026-11-25');
  ASSERT r #>> '{coverage,kind}' = 'exact' AND (r #>> '{coverage,rate}')::numeric = 0, 'exact coverage 0';
  r := public.get_funnel_report(a, fa, '2026-11-26', '2026-11-26');
  ASSERT r #> '{coverage,rate}' = 'null'::jsonb, 'no aggregate visits → null rate, no error';

  -- Nightly backfill over retention, after which the funnel is no longer pending.
  INSERT INTO public.gdpr_settings (site_id, data_retention_days) VALUES (a, 30);
  r := public.refresh_funnels_nightly('2026-11-12');
  ASSERT NOT (SELECT backfill_pending FROM public.funnels WHERE id = fa), 'backfilled';
  ASSERT (SELECT sum(visits) FROM public.funnel_daily WHERE funnel_id = fa AND step_index = 1) = 4, 'backfill counts';
  ASSERT to_regclass('public.session_events_y2027m02') IS NOT NULL, 'nightly keeps 3 months of partitions ahead';

  -- Editing steps: new version, pending again, old rows invisible (Review Focus 2).
  UPDATE public.funnels SET steps = stepsB WHERE id = fa;
  ASSERT (SELECT steps_version = 2 AND backfill_pending FROM public.funnels WHERE id = fa), 'version bump';
  r := public.get_funnel_report(a, fa, '2026-11-10', '2026-11-11');
  ASSERT (r #>> '{steps,0,visits}')::int = 0 AND jsonb_array_length(r -> 'steps') = 2, 'old version ignored';
  -- The customer cannot clear the pending flag (trigger keeps it for anon/authenticated).
  GRANT SELECT, UPDATE ON public.funnels TO authenticated;
  SET LOCAL ROLE authenticated;
  UPDATE public.funnels SET backfill_pending = false WHERE id = fa;
  RESET ROLE;
  REVOKE SELECT, UPDATE ON public.funnels FROM authenticated;
  ASSERT (SELECT backfill_pending FROM public.funnels WHERE id = fa), 'still pending';
  PERFORM public.compute_funnel_daily(fa, '2026-11-10', '2026-11-11');
  ASSERT NOT EXISTS (SELECT 1 FROM public.funnel_daily WHERE funnel_id = fa AND steps_version = 1
                      AND day BETWEEN '2026-11-10' AND '2026-11-11'), 'recompute removes old-version rows';
END $$;

SELECT set_config('request.jwt.claim.sub', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', true);
DO $$
BEGIN
  PERFORM public.get_funnel_report('11111111-1111-4111-8111-111111111111',
    (SELECT id FROM public.funnels WHERE funnel_name = 'A'), '2026-11-10', '2026-11-11');
  ASSERT false, 'non-owner must be refused';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
DO $$
BEGIN
  PERFORM public.explore_funnel('11111111-1111-4111-8111-111111111111',
    '[{"name":"a","match":{"event_name":"page_view"}},{"name":"b","match":{"event_name":"purchase"}}]', '2026-11-10', '2026-11-11');
  ASSERT false, 'non-owner explore must be refused';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test tests/foundation/funnel-engine.test.mjs`
Expected: FAIL with ENOENT for `20261218000002_funnel_engine.sql`.

- [ ] **Step 3: Write the migration**

`supabase/migrations/20261218000002_funnel_engine.sql`:

```sql
-- Funnel engine, part 2: step format, matching, daily aggregates, jobs and report RPCs.
-- Spec: docs/superpowers/specs/2026-11-29-funnel-engine-design.md §2, §4.

-- ---------- Step format ----------
CREATE OR REPLACE FUNCTION public.funnel_steps_valid(p_steps jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  s jsonb;
  m jsonb;
  p record;
BEGIN
  IF p_steps IS NULL OR jsonb_typeof(p_steps) <> 'array' THEN RETURN false; END IF;
  IF jsonb_array_length(p_steps) NOT BETWEEN 2 AND 10 THEN RETURN false; END IF;
  FOR s IN SELECT value FROM jsonb_array_elements(p_steps) LOOP
    IF jsonb_typeof(s) <> 'object' OR jsonb_typeof(s -> 'name') IS DISTINCT FROM 'string'
       OR length(btrim(s ->> 'name')) NOT BETWEEN 1 AND 80 THEN RETURN false; END IF;
    m := s -> 'match';
    IF jsonb_typeof(m) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
    IF NOT (m ? 'event_name' OR m ? 'page_path') THEN RETURN false; END IF;
    IF m ? 'event_name' AND (jsonb_typeof(m -> 'event_name') <> 'string'
       OR (m ->> 'event_name') !~ '^[a-z0-9_]{1,40}$') THEN RETURN false; END IF;
    IF m ? 'page_path' AND (jsonb_typeof(m -> 'page_path') <> 'string' OR left(m ->> 'page_path', 1) <> '/'
       OR length(m ->> 'page_path') > 512) THEN RETURN false; END IF;
    IF coalesce(m ->> 'path_match', 'exact') NOT IN ('exact', 'prefix') THEN RETURN false; END IF;
    IF m ? 'props' THEN
      IF jsonb_typeof(m -> 'props') <> 'object' THEN RETURN false; END IF;
      FOR p IN SELECT key, value FROM jsonb_each(m -> 'props') LOOP
        IF p.key !~ '^[a-z0-9_]{1,40}$' OR jsonb_typeof(p.value) NOT IN ('string', 'number', 'boolean') THEN
          RETURN false;
        END IF;
      END LOOP;
    END IF;
  END LOOP;
  RETURN true;
END $$;

-- One-time migration of the old format [{name, url, event}] → {name, match{event_name, page_path, path_match: prefix}}.
UPDATE public.funnels f
   SET steps = (
     SELECT jsonb_agg(jsonb_build_object(
              'name', coalesce(nullif(btrim(t.s ->> 'name'), ''), 'Step ' || t.o),
              'match', jsonb_strip_nulls(jsonb_build_object(
                'event_name', coalesce(nullif(lower(btrim(t.s ->> 'event')), ''), 'page_view'),
                'page_path', nullif(coalesce(nullif(regexp_replace(t.s ->> 'url', '^https?://[^/]+', ''), ''), '/'), '/'),
                'path_match', 'prefix'))) ORDER BY t.o)
       FROM jsonb_array_elements(f.steps) WITH ORDINALITY AS t(s, o))
 WHERE jsonb_typeof(f.steps) = 'array' AND jsonb_array_length(f.steps) > 0
   AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(f.steps) e WHERE jsonb_typeof(e) = 'object' AND e ? 'match');
-- A path of "/" (or none) means "any page", so page_path is left out and path_match is kept harmlessly.
UPDATE public.funnels SET is_active = false WHERE coalesce(is_active, true) AND NOT public.funnel_steps_valid(steps);

ALTER TABLE public.funnels
  ADD COLUMN IF NOT EXISTS steps_version integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS backfill_pending boolean NOT NULL DEFAULT true,
  ADD CONSTRAINT funnels_steps_valid CHECK (NOT coalesce(is_active, true) OR public.funnel_steps_valid(steps));

-- New or edited funnels get a new version and wait for the nightly backfill. Only the service (the nightly job)
-- may clear backfill_pending; a customer's UPDATE keeps it.
CREATE OR REPLACE FUNCTION public.funnels_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.steps_version := 1;
    NEW.backfill_pending := true;
  ELSIF NEW.steps IS DISTINCT FROM OLD.steps OR NEW.site_id IS DISTINCT FROM OLD.site_id
        OR (coalesce(NEW.is_active, true) AND NOT coalesce(OLD.is_active, true)) THEN
    NEW.steps_version := OLD.steps_version + 1;
    NEW.backfill_pending := true;
  ELSE
    NEW.steps_version := OLD.steps_version;
    IF current_user IN ('anon', 'authenticated') THEN NEW.backfill_pending := OLD.backfill_pending; END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS funnels_guard ON public.funnels;
CREATE TRIGGER funnels_guard BEFORE INSERT OR UPDATE ON public.funnels
  FOR EACH ROW EXECUTE FUNCTION public.funnels_guard();

-- ---------- Daily aggregates ----------
CREATE TABLE IF NOT EXISTS public.funnel_daily (
  funnel_id uuid NOT NULL REFERENCES public.funnels(id) ON DELETE CASCADE,
  site_id uuid NOT NULL,
  steps_version integer NOT NULL,
  day date NOT NULL,
  step_index smallint NOT NULL CHECK (step_index BETWEEN 1 AND 10),
  visits integer NOT NULL CHECK (visits >= 0),
  PRIMARY KEY (funnel_id, steps_version, day, step_index)
);
CREATE INDEX IF NOT EXISTS funnel_daily_site_day_idx ON public.funnel_daily (site_id, day);
ALTER TABLE public.funnel_daily ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.funnel_daily FROM PUBLIC, anon, authenticated;

-- ---------- Matching ----------
-- Literal prefix: LIKE special characters in the customer's path are escaped.
CREATE OR REPLACE FUNCTION public.funnel_step_match(p_event_name text, p_page_path text, p_props jsonb, p_match jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = '' AS $$
  SELECT (NOT (p_match ? 'event_name') OR p_event_name = p_match ->> 'event_name')
     AND (NOT (p_match ? 'page_path') OR CASE coalesce(p_match ->> 'path_match', 'exact')
            WHEN 'prefix' THEN p_page_path LIKE
              replace(replace(replace(p_match ->> 'page_path', '\', '\\'), '%', '\%'), '_', '\_') || '%'
            ELSE p_page_path = p_match ->> 'page_path' END)
     AND (NOT (p_match ? 'props') OR NOT EXISTS (
            SELECT 1 FROM jsonb_each_text(p_match -> 'props') m
             WHERE (p_props ->> m.key) IS DISTINCT FROM m.value))
$$;

-- Visits per (UTC day of step 1, step). A visit reaches step k when steps 1..k happen in order, (occurred_at, id) strictly
-- increasing. Step 1 is the visit's earliest match (looked up from the day before, so a visit that crossed midnight is never
-- counted on two days). Later steps may fall until the end of p_to + 1 day. Page-scope visits are excluded.
CREATE OR REPLACE FUNCTION public.funnel_counts(p_site_id uuid, p_steps jsonb, p_from date, p_to date)
RETURNS TABLE(day date, step_index integer, visits bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_from timestamptz := (p_from::timestamp AT TIME ZONE 'UTC');
  v_to1 timestamptz := ((p_to + 1)::timestamp AT TIME ZONE 'UTC');
  v_to2 timestamptz := ((p_to + 2)::timestamp AT TIME ZONE 'UTC');
  v_n integer := jsonb_array_length(p_steps);
BEGIN
  RETURN QUERY
  WITH RECURSIVE walk(session_id, step_index, at, id, day) AS (
    SELECT f.session_id, 1, f.occurred_at, f.id, (f.occurred_at AT TIME ZONE 'UTC')::date
      FROM (
        SELECT DISTINCT ON (e.session_id) e.session_id, e.occurred_at, e.id
          FROM public.session_events e
          JOIN public.tracking_sessions t ON t.id = e.session_id
         WHERE e.site_id = p_site_id
           AND e.occurred_at >= v_from - interval '1 day' AND e.occurred_at < v_to1
           AND t.session_scope IS DISTINCT FROM 'page'
           AND public.funnel_step_match(e.event_name, e.page_path, e.props, p_steps -> 0 -> 'match')
         ORDER BY e.session_id, e.occurred_at, e.id
      ) f
     WHERE f.occurred_at >= v_from
    UNION ALL
    SELECT w.session_id, w.step_index + 1, n.occurred_at, n.id, w.day
      FROM walk w
      CROSS JOIN LATERAL (
        SELECT e.occurred_at, e.id
          FROM public.session_events e
         WHERE e.session_id = w.session_id
           AND e.occurred_at >= w.at AND e.occurred_at < v_to2
           AND (e.occurred_at, e.id) > (w.at, w.id)
           AND public.funnel_step_match(e.event_name, e.page_path, e.props, p_steps -> w.step_index -> 'match')
         ORDER BY e.occurred_at, e.id
         LIMIT 1
      ) n
     WHERE w.step_index < v_n
  )
  SELECT w.day, w.step_index, count(*)::bigint FROM walk w GROUP BY w.day, w.step_index;
END $$;

-- ---------- Jobs ----------
CREATE OR REPLACE FUNCTION public.compute_funnel_daily(p_funnel_id uuid, p_from date, p_to date)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  f record;
  n integer;
BEGIN
  SELECT id, site_id, steps, steps_version INTO f FROM public.funnels WHERE id = p_funnel_id;
  IF NOT FOUND OR NOT public.funnel_steps_valid(f.steps) THEN RETURN 0; END IF;
  DELETE FROM public.funnel_daily WHERE funnel_id = f.id AND day BETWEEN p_from AND p_to;
  INSERT INTO public.funnel_daily (funnel_id, site_id, steps_version, day, step_index, visits)
  SELECT f.id, f.site_id, f.steps_version, c.day, c.step_index, c.visits
    FROM public.funnel_counts(f.site_id, f.steps, p_from, p_to) c;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- Yesterday + today (UTC) for every active funnel. One failing funnel never stops the others.
CREATE OR REPLACE FUNCTION public.refresh_funnels_hourly(p_now timestamptz DEFAULT now())
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_today date := (p_now AT TIME ZONE 'UTC')::date;
  r record;
  total integer := 0;
BEGIN
  FOR r IN SELECT id FROM public.funnels WHERE coalesce(is_active, true) LOOP
    BEGIN
      total := total + public.compute_funnel_daily(r.id, v_today - 1, v_today);
    EXCEPTION WHEN others THEN
      RAISE WARNING 'refresh_funnels_hourly: funnel % failed: %', r.id, SQLERRM;
    END;
  END LOOP;
  RETURN total;
END $$;

-- Partitions 3 months ahead; last 3 days for every active funnel; pending funnels backfilled over the site's retention
-- in 31-day chunks, then marked done — only if the definition did not change meanwhile.
CREATE OR REPLACE FUNCTION public.refresh_funnels_nightly(p_today date DEFAULT (now() AT TIME ZONE 'UTC')::date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r record;
  d date;
  recent integer := 0;
  backfilled integer := 0;
  failed integer := 0;
BEGIN
  PERFORM public.ensure_session_event_partitions(p_today, 4);
  FOR r IN
    SELECT f.id, f.steps_version, f.backfill_pending, coalesce(g.data_retention_days, 365) AS retention
      FROM public.funnels f
      LEFT JOIN public.gdpr_settings g ON g.site_id = f.site_id
     WHERE coalesce(f.is_active, true)
  LOOP
    BEGIN
      IF r.backfill_pending THEN
        d := p_today - r.retention;
        WHILE d <= p_today LOOP
          PERFORM public.compute_funnel_daily(r.id, d, least(d + 30, p_today));
          d := d + 31;
        END LOOP;
        UPDATE public.funnels SET backfill_pending = false WHERE id = r.id AND steps_version = r.steps_version;
        backfilled := backfilled + 1;
      ELSE
        PERFORM public.compute_funnel_daily(r.id, p_today - 3, p_today - 1);
        recent := recent + 1;
      END IF;
    EXCEPTION WHEN others THEN
      failed := failed + 1;
      RAISE WARNING 'refresh_funnels_nightly: funnel % failed: %', r.id, SQLERRM;
    END;
  END LOOP;
  RETURN jsonb_build_object('recent', recent, 'backfilled', backfilled, 'failed', failed);
END $$;

-- ---------- Report ----------
CREATE OR REPLACE FUNCTION public.funnel_step_rows(p_steps jsonb, p_counts jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  WITH s AS (
    SELECT t.o::integer AS idx, t.st ->> 'name' AS name, coalesce((p_counts ->> t.o::text)::bigint, 0) AS visits
      FROM jsonb_array_elements(p_steps) WITH ORDINALITY AS t(st, o)
  ), w AS (
    SELECT idx, name, visits,
           first_value(visits) OVER (ORDER BY idx) AS first_v,
           lag(visits) OVER (ORDER BY idx) AS prev_v
      FROM s
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'index', idx, 'name', name, 'visits', visits,
           'conversion_from_previous', CASE WHEN prev_v IS NULL THEN NULL WHEN prev_v = 0 THEN 0
                                            ELSE round(visits::numeric / prev_v, 4) END,
           'conversion_from_first', CASE WHEN first_v = 0 THEN 0 ELSE round(visits::numeric / first_v, 4) END,
           'drop_off', CASE WHEN prev_v IS NULL THEN NULL ELSE prev_v - visits END) ORDER BY idx), '[]'::jsonb)
    FROM w
$$;

CREATE OR REPLACE FUNCTION public.funnel_page_scope_visits(p_site_id uuid, p_from date, p_to date)
RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT count(*)::bigint FROM public.tracking_sessions
   WHERE site_id = p_site_id AND session_scope = 'page'
     AND started_at >= (p_from::timestamp AT TIME ZONE 'UTC') AND started_at < ((p_to + 1)::timestamp AT TIME ZONE 'UTC')
$$;

-- Exact when aggregate measurement is on (consented visits / all visits); otherwise the banner's analytics acceptance
-- rate, labelled estimate. Null rate when there is nothing to divide by.
CREATE OR REPLACE FUNCTION public.funnel_coverage(p_site_id uuid, p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_from timestamptz := (p_from::timestamp AT TIME ZONE 'UTC');
  v_to1 timestamptz := ((p_to + 1)::timestamp AT TIME ZONE 'UTC');
  v_agg boolean;
  v_consented bigint;
  v_total bigint;
  v_answers bigint;
  v_accepted bigint;
BEGIN
  SELECT aggregate_measurement INTO v_agg FROM public.sites WHERE id = p_site_id;
  IF coalesce(v_agg, false) THEN
    SELECT count(*) INTO v_consented FROM public.tracking_sessions
     WHERE site_id = p_site_id AND started_at >= v_from AND started_at < v_to1;
    SELECT coalesce(sum(visits), 0) INTO v_total FROM public.aggregate_sources_daily
     WHERE site_id = p_site_id AND day BETWEEN p_from AND p_to;
    RETURN jsonb_build_object('kind', 'exact', 'consented_visits', v_consented, 'all_visits', v_total,
      'rate', CASE WHEN v_total = 0 THEN NULL ELSE least(1, round(v_consented::numeric / v_total, 4)) END);
  END IF;
  SELECT count(*), count(*) FILTER (WHERE consent_types -> 'analytics' = 'true'::jsonb)
    INTO v_answers, v_accepted
    FROM public.cookie_consents WHERE site_id = p_site_id AND created_at >= v_from AND created_at < v_to1;
  RETURN jsonb_build_object('kind', 'estimate', 'answers', v_answers,
    'rate', CASE WHEN v_answers = 0 THEN NULL ELSE round(v_accepted::numeric / v_answers, 4) END);
END $$;

CREATE OR REPLACE FUNCTION public.funnel_report_core(p_site_id uuid, p_funnel_id uuid, p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  f record;
  v_counts jsonb;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN
    RAISE EXCEPTION 'invalid date range' USING ERRCODE = '22023';
  END IF;
  SELECT id, funnel_name, steps, steps_version, backfill_pending INTO f
    FROM public.funnels WHERE id = p_funnel_id AND site_id = p_site_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'funnel not found' USING ERRCODE = 'P0002'; END IF;
  SELECT jsonb_object_agg(d.step_index::text, d.v) INTO v_counts
    FROM (SELECT step_index, sum(visits)::bigint AS v FROM public.funnel_daily
           WHERE funnel_id = f.id AND steps_version = f.steps_version AND day BETWEEN p_from AND p_to
           GROUP BY step_index) d;
  RETURN jsonb_build_object(
    'funnel_id', f.id, 'name', f.funnel_name, 'from', p_from, 'to', p_to,
    'steps', public.funnel_step_rows(f.steps, coalesce(v_counts, '{}'::jsonb)),
    'page_scope_visits', public.funnel_page_scope_visits(p_site_id, p_from, p_to),
    'coverage', public.funnel_coverage(p_site_id, p_from, p_to),
    'backfill_pending', f.backfill_pending,
    'exploration', false);
END $$;

CREATE OR REPLACE FUNCTION public.get_funnel_report(p_site_id uuid, p_funnel_id uuid, p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN public.funnel_report_core(p_site_id, p_funnel_id, p_from, p_to);
END $$;

-- Unsaved definition straight from session_events. ≤ 31 days; runs under the caller's statement timeout.
CREATE OR REPLACE FUNCTION public.explore_funnel(p_site_id uuid, p_steps jsonb, p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_counts jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 30 THEN
    RAISE EXCEPTION 'exploration range must be 1–31 days' USING ERRCODE = '22023';
  END IF;
  IF NOT public.funnel_steps_valid(p_steps) THEN
    RAISE EXCEPTION 'invalid funnel steps' USING ERRCODE = '22023';
  END IF;
  SELECT jsonb_object_agg(c.step_index::text, c.v) INTO v_counts
    FROM (SELECT step_index, sum(visits)::bigint AS v
            FROM public.funnel_counts(p_site_id, p_steps, p_from, p_to) GROUP BY step_index) c;
  RETURN jsonb_build_object(
    'funnel_id', NULL, 'name', NULL, 'from', p_from, 'to', p_to,
    'steps', public.funnel_step_rows(p_steps, coalesce(v_counts, '{}'::jsonb)),
    'page_scope_visits', public.funnel_page_scope_visits(p_site_id, p_from, p_to),
    'coverage', public.funnel_coverage(p_site_id, p_from, p_to),
    'backfill_pending', false,
    'exploration', true);
END $$;

-- ---------- Grants ----------
REVOKE ALL ON FUNCTION public.funnel_counts(uuid, jsonb, date, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.compute_funnel_daily(uuid, date, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.refresh_funnels_hourly(timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.refresh_funnels_nightly(date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.funnel_page_scope_visits(uuid, date, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.funnel_coverage(uuid, date, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.funnel_report_core(uuid, uuid, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.funnel_report_core(uuid, uuid, date, date) TO service_role;
REVOKE ALL ON FUNCTION public.get_funnel_report(uuid, uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_funnel_report(uuid, uuid, date, date) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.explore_funnel(uuid, jsonb, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.explore_funnel(uuid, jsonb, date, date) TO authenticated;
-- funnel_steps_valid, funnel_step_match, funnel_step_rows and funnels_guard stay executable: the CHECK constraint and
-- the trigger run as the customer, and none of them read data.

-- ---------- Schedules (pg_cron is absent in PGlite) ----------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('funnels-hourly', '7 * * * *', 'SELECT public.refresh_funnels_hourly()');
    PERFORM cron.schedule('funnels-nightly', '20 2 * * *', 'SELECT public.refresh_funnels_nightly()');
  END IF;
END $$;
```

- [ ] **Step 4: Run it to verify it passes**

Run: `node --test tests/foundation/funnel-engine.test.mjs`
Expected: PASS.

If an assertion fails, `db.exec` rejects with the assertion message (e.g. `A raw counts`). Fix the function the message names; never loosen the expected numbers. They are derived by hand from the event list above:
- Step 1 = v1, v2, v3, v6.
- Step 2 = v1, v3, v6.
- Step 3 = v1.

- [ ] **Step 5: Run the whole foundation suite**

Run: `npm run test:foundation`
Expected: PASS. In particular, `ontology-sql` and `nav-sections` are untouched by this task.

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/20261218000002_funnel_engine.sql tests/foundation/funnel-engine.sql
git commit -m "feat(funnels): step format, funnel_counts, daily aggregates, report and explore RPCs"
```

---

### Task 3: Retention for `session_events` and `funnel_daily`

**Files:**
- Create: `supabase/migrations/20261218000003_funnel_retention.sql`
- Test: `tests/foundation/funnel-retention.test.mjs`

**Interfaces:**
- Consumes:
  - `public.session_events` and `public.drop_old_session_event_partitions(p_before date) RETURNS int` (Task 1).
  - `public.funnel_daily(site_id, day, …)` and `public.funnels` with the `funnels_guard` trigger (Task 2).
- Produces: `public.run_data_retention() RETURNS jsonb` with three new result keys:
  - `session_events`: rows deleted.
  - `funnel_daily`: rows deleted.
  - `session_event_partitions_dropped`: whole partitions dropped.

  Name, signature, grants and the existing cron job are unchanged (CREATE OR REPLACE).

Rules (spec §4):
- Rows are deleted per site at that site's cutoff.
- A whole partition is dropped only when it is older than the **longest** retention of any site.
- `funnel_daily` follows the same per-site cutoff.

- [ ] **Step 1: Write the failing test**

`tests/foundation/funnel-retention.test.mjs`:

```js
// tests/foundation/funnel-retention.test.mjs
// run_data_retention() deletes session_events and funnel_daily rows at each site's cutoff and drops a
// session_events partition only once it is older than the longest retention of any site. Tables the
// function covers but this fixture does not create only raise a warning inside their own block.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const migration = (file) => readFileSync(new URL(`../../supabase/migrations/${file}`, import.meta.url), 'utf8');

const fixture = `
BEGIN;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid NOT NULL, domain text,
  aggregate_measurement boolean NOT NULL DEFAULT false, session_timeout_minutes integer);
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
${migration('20261218000001_session_events.sql')}
${migration('20261218000002_funnel_engine.sql')}
${migration('20261218000003_funnel_retention.sql')}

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

  -- Phase 2: the longest retention drops to 365, so the old partition goes.
  UPDATE gdpr_settings SET data_retention_days = 365 WHERE site_id = s3;
  r := public.run_data_retention();
  ASSERT (SELECT count(*) FROM session_events WHERE site_id = s3) = 2, 's3 old row deleted';
  ASSERT to_regclass(old_part) IS NULL, 'partition older than the longest retention dropped';
  ASSERT to_regclass(mid_part) IS NOT NULL, 'partition inside retention kept';
  ASSERT (r->>'session_event_partitions_dropped')::int >= 1, 'drop reported';

  -- Existing behaviour still runs: the API log block is reached after the loop.
  ASSERT r ? 'api_key_usage_ip_cleared', 'api_key_usage block still runs';
END $$;
ROLLBACK;
`;

test('PostgreSQL: run_data_retention covers session_events, funnel_daily and old partitions', async () => {
  const db = new PGlite();
  try {
    await assert.doesNotReject(db.exec(fixture));
  } finally {
    await db.close();
  }
});
```


- [ ] **Step 2: Run it to verify it fails**

Run: `node --test tests/foundation/funnel-retention.test.mjs`
Expected: FAIL. The file `20261218000003_funnel_retention.sql` does not exist (ENOENT from `readFileSync`).

- [ ] **Step 3: Write the migration**

Build `supabase/migrations/20261218000003_funnel_retention.sql` from the current definition so no existing block is lost. The full file is below. It is the body of `20261125000001_aggregate_and_api_log_retention.sql` (lines 9–166) with three changes:
1. A new header.
2. Two blocks added at the end of the loop.
3. The partition drop added after the loop.

Generate it, then check the diff:

```bash
{
  printf '%s\n' \
'-- supabase/migrations/20261218000003_funnel_retention.sql' \
'-- Funnel engine retention (spec docs/superpowers/specs/2026-11-29-funnel-engine-design.md §4):' \
'-- session_events and funnel_daily rows are deleted at each site'"'"'s cutoff, and a whole session_events' \
'-- partition is dropped once it is older than the longest retention of any site.' \
'-- Same body as 20261125000001 otherwise. CREATE OR REPLACE keeps the existing grants and cron job.' ''
  sed -n '9,151p' supabase/migrations/20261125000001_aggregate_and_api_log_retention.sql
  cat <<'SQL'

    begin
      delete from session_events where site_id = site_rec.site_id and occurred_at < cutoff;
      get diagnostics del_count = row_count;
      results := results || jsonb_build_object('session_events', coalesce((results->>'session_events')::int, 0) + del_count);
    exception when others then raise warning 'retention session_events failed for %: %', site_rec.site_id, sqlerrm; end;

    begin
      delete from funnel_daily where site_id = site_rec.site_id and day < cutoff::date;
      get diagnostics del_count = row_count;
      results := results || jsonb_build_object('funnel_daily', coalesce((results->>'funnel_daily')::int, 0) + del_count);
    exception when others then raise warning 'retention funnel_daily failed for %: %', site_rec.site_id, sqlerrm; end;

  end loop;

  -- Whole session_events partitions: only once no site retains anything in them.
  begin
    select (now() - (max(coalesce(g.data_retention_days, 365)) || ' days')::interval)::date
      into cutoff
      from sites s left join gdpr_settings g on g.site_id = s.id;
    if cutoff is not null then
      results := results || jsonb_build_object('session_event_partitions_dropped',
                                               drop_old_session_event_partitions(cutoff::date));
    end if;
  exception when others then raise warning 'retention session_events partitions failed: %', sqlerrm; end;
SQL
  sed -n '154,166p' supabase/migrations/20261125000001_aggregate_and_api_log_retention.sql
} > supabase/migrations/20261218000003_funnel_retention.sql
```

Check the result:
- Line 153 of the source (`  end loop;`) is replaced by the `end loop;` in the heredoc, not duplicated:
  `grep -c "end loop;" supabase/migrations/20261218000003_funnel_retention.sql` → `1`.
- `diff <(sed -n '9,151p' supabase/migrations/20261125000001_aggregate_and_api_log_retention.sql) <(sed -n '7,149p' supabase/migrations/20261218000003_funnel_retention.sql)` → no output.
- The file ends with `return results;`, `end;` and `$function$;`.

If `20261125000001` has changed since this plan was written (re-check `git log -1 --format=%H -- supabase/migrations/20261125000001_aggregate_and_api_log_retention.sql`), or if a later migration redefines `run_data_retention()`, copy the body from the **latest** definition instead:
`grep -l "FUNCTION public.run_data_retention" supabase/migrations/*.sql | sort | tail -1`. Then repeat the line checks against that file.

**Update 2026-11-30:** main added `20261216000001_sentrisk_proposals.sql` and `20261217000001_hot_path_quick_wins.sql` (which redefines `run_data_retention()` with `tracking_events` retention). The funnel migrations were renumbered to `20261218000001`–`20261218000003` (and the planned form/ecommerce ones to `20261218000004`/`20261218000005`), and `20261218000003_funnel_retention.sql` is built on the `20261217000001` body, not `20261125000001`; the line-number checks above no longer apply. `tests/foundation/funnel-retention.test.mjs` asserts the `tracking_events` deletes still run.

Notes for the implementer:
- `cutoff` is reused after the loop because it is a declared `timestamptz` variable. `cutoff::date` passes the date.
- With no sites, `max()` is null, so nothing is dropped.
- The partition helper is SECURITY DEFINER with `search_path = ''`, and `run_data_retention()` is SECURITY DEFINER too. Both run as the migration owner, so the `DROP TABLE` is allowed.
- The per-site deletes run first, so a dropped partition is already empty for every site with a shorter retention. The drop itself only frees space.

- [ ] **Step 4: Run it to verify it passes**

Run: `node --test tests/foundation/funnel-retention.test.mjs tests/foundation/aggregate-retention.test.mjs`
Expected: PASS (2 tests). `aggregate-retention` only includes `20261125000001`, so it is unaffected. It runs here to prove the copied body still behaves the same.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20261218000003_funnel_retention.sql tests/foundation/funnel-retention.test.mjs
git commit -m "feat(funnels): retention for session_events, funnel_daily and old partitions"
```

---

### Task 4: `props` cleaning shared by every writer

**Files:**
- Create: `supabase/functions/_shared/session-event-props.js`
- Test: `tests/foundation/session-event-props.test.mjs`

**Interfaces:**
- Consumes: `looksIdentifying`, `cleanPath` from `supabase/functions/_shared/aggregate.js`.
- Produces:
  - `BLOCKED_KEYS: readonly string[]`.
  - `ECOMMERCE_KEYS: readonly string[]` = `['item_id','item_name','item_category','price','quantity','currency','value']`.
  - `cleanProps(raw: unknown, allow?: readonly string[]): Record<string, string|number|boolean> | null`. It returns `null` when the input must be rejected as a whole: a non-object, an array, any nested object/array value, or > 1024 bytes after cleaning. It returns `{}` for `undefined`/`null` input.
  - `eventNameFrom(raw: unknown): string | null` gives a lower-case `[a-z0-9_]{1,40}`, or null.
  - `pagePathFrom(raw: unknown): string | null` gives a path without query/fragment, with identifying segments → `:id`, ≤ 512 chars.

Plain JS so the Deno functions and the Node tests share one implementation (same as `aggregate.js`).

Rules (spec §4, Global Constraints):
- Keys must match `^[a-z0-9_]{1,40}$`; other keys are dropped (not lower-cased).
- Blocked keys never pass, even inside `allow`.
- Allowed values are strings (trimmed, ≤ 100 chars), finite numbers and booleans. Other scalar types are dropped.
- A string that `looksIdentifying()` becomes `':id'`. Exception: `item_id` and `form_id` are masked only when they look like an email. Product IDs and form GUIDs (HubSpot) are often long numbers or UUIDs, are not about a person, and they are what funnels filter on.

- [ ] **Step 1: Write the failing test**

`tests/foundation/session-event-props.test.mjs`:

```js
// tests/foundation/session-event-props.test.mjs
// props written to session_events: flat, safe keys, ≤ 1 kB, identifying values masked, click IDs,
// email and transaction IDs never pass (spec docs/superpowers/specs/2026-11-29-funnel-engine-design.md §4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanProps, eventNameFrom, pagePathFrom, BLOCKED_KEYS, ECOMMERCE_KEYS } from '../../supabase/functions/_shared/session-event-props.js';

test('empty input gives an empty object', () => {
  assert.deepEqual(cleanProps(undefined), {});
  assert.deepEqual(cleanProps(null), {});
});

test('non-objects, arrays and nested values reject the whole props', () => {
  assert.equal(cleanProps('plan=pro'), null);
  assert.equal(cleanProps([1, 2]), null);
  assert.equal(cleanProps({ plan: 'pro', meta: { a: 1 } }), null);
  assert.equal(cleanProps({ plan: 'pro', tags: ['a'] }), null);
});

test('bad keys are dropped, good keys kept', () => {
  assert.deepEqual(cleanProps({ plan: 'pro', 'Plan': 'x', 'a-b': 1, ['k'.repeat(41)]: 1, step_2: true }), { plan: 'pro', step_2: true });
});

test('blocked keys never pass, not even when allowed', () => {
  const raw = Object.fromEntries(BLOCKED_KEYS.map((k) => [k, 'abc']));
  assert.deepEqual(cleanProps({ ...raw, plan: 'pro' }), { plan: 'pro' });
  assert.deepEqual(cleanProps({ ...raw }, [...BLOCKED_KEYS]), {});
  for (const k of ['gclid', 'fbclid', 'msclkid', 'ttclid', 'li_fat_id', 'wbraid', 'gbraid', 'email', 'phone',
                   'transaction_id', 'order_id', 'user_id', 'visitor_id', 'ip']) {
    assert.ok(BLOCKED_KEYS.includes(k), `${k} blocked`);
  }
});

test('values: strings trimmed and capped, numbers finite, booleans kept, others dropped', () => {
  assert.deepEqual(cleanProps({ a: '  x  ', b: 'y'.repeat(150), c: 3.5, d: Infinity, e: false, f: undefined, g: null }),
    { a: 'x', b: 'y'.repeat(100), c: 3.5, e: false });
});

test('identifying values are masked', () => {
  assert.deepEqual(cleanProps({ who: 'jane@example.com', ref: '1234567', token: 'eyJhbGciOi.eyJzdWIi' }),
    { who: ':id', ref: ':id', token: ':id' });
});

test('item_id and form_id keep product numbers and GUIDs, mask only emails', () => {
  assert.deepEqual(cleanProps({ form_id: '0b9c3f0e-1a2b-4c3d-8e9f-001122334455' }), { form_id: '0b9c3f0e-1a2b-4c3d-8e9f-001122334455' });
  assert.deepEqual(cleanProps({ item_id: '10023456' }, ECOMMERCE_KEYS), { item_id: '10023456' });
  assert.deepEqual(cleanProps({ item_id: '0b9c3f0e-1a2b-4c3d-8e9f-001122334455' }, ECOMMERCE_KEYS),
    { item_id: '0b9c3f0e-1a2b-4c3d-8e9f-001122334455' });
  assert.deepEqual(cleanProps({ item_id: 'jane@example.com' }, ECOMMERCE_KEYS), { item_id: ':id' });
});

test('allow list limits the keys', () => {
  assert.deepEqual(
    cleanProps({ item_id: 'sku1', item_name: 'Boot', price: 99, quantity: 2, currency: 'SEK', value: 198, coupon: 'X', transaction_id: 't1' }, ECOMMERCE_KEYS),
    { item_id: 'sku1', item_name: 'Boot', price: 99, quantity: 2, currency: 'SEK', value: 198 });
});

test('more than 1 kB after cleaning rejects the props', () => {
  const big = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${i}`, 'v'.repeat(100)]));
  assert.equal(cleanProps(big), null);
  const ok = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`k${i}`, 'v'.repeat(100)]));
  assert.equal(Object.keys(cleanProps(ok)).length, 5);
});

test('eventNameFrom normalises or rejects', () => {
  assert.equal(eventNameFrom('Add To Cart'), 'add_to_cart');
  assert.equal(eventNameFrom('page_view'), 'page_view');
  assert.equal(eventNameFrom('x'.repeat(60)), 'x'.repeat(40));
  assert.equal(eventNameFrom('!!!'), null);
  assert.equal(eventNameFrom(5), null);
});

test('pagePathFrom drops query and masks identifying segments', () => {
  assert.equal(pagePathFrom('https://shop.example/checkout/?email=a@b.se#x'), '/checkout');
  assert.equal(pagePathFrom('/order/1234567/receipt'), '/order/:id/receipt');
  assert.equal(pagePathFrom(''), null);
  assert.equal(pagePathFrom(42), null);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test tests/foundation/session-event-props.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `session-event-props.js`.

- [ ] **Step 3: Write the implementation**

`supabase/functions/_shared/session-event-props.js`:

```js
// props, event names and paths written to session_events (funnel engine). Plain JS so Deno and the
// Node foundation tests share one implementation. Spec: docs/superpowers/specs/2026-11-29-funnel-engine-design.md §4.
import { looksIdentifying, cleanPath } from './aggregate.js';

/** Never stored, whatever the caller allows: click IDs, contact details, transaction and person IDs. */
export const BLOCKED_KEYS = Object.freeze([
  'gclid', 'fbclid', 'msclkid', 'ttclid', 'li_fat_id', 'wbraid', 'gbraid',
  'email', 'phone', 'transaction_id', 'order_id', 'user_id', 'visitor_id', 'ip',
]);

/** The only keys ecommerce-tracking may write. */
export const ECOMMERCE_KEYS = Object.freeze(['item_id', 'item_name', 'item_category', 'price', 'quantity', 'currency', 'value']);

const KEY = /^[a-z0-9_]{1,40}$/;
// Product and form identifiers are not about a person; only an email in them is masked.
const ID_KEYS = ['item_id', 'form_id'];
const EMAIL = /[^\s/@]+@[^\s/@]+\.[a-z]{2,}/i;
const MAX_BYTES = 1024;
const MAX_VALUE = 100;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Flat props → safe props, or null when the whole value must be rejected (not an object, nested
 * values, or over 1 kB after cleaning). Undefined/null → {}.
 */
export function cleanProps(raw, allow) {
  if (raw === undefined || raw === null) return {};
  if (!isPlainObject(raw)) return null;
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value !== null && typeof value === 'object') return null;
    if (!KEY.test(key) || BLOCKED_KEYS.includes(key)) continue;
    if (allow && !allow.includes(key)) continue;
    if (typeof value === 'string') {
      const v = value.trim().slice(0, MAX_VALUE);
      if (!v) continue;
      const identifying = ID_KEYS.includes(key) ? EMAIL.test(v) : looksIdentifying(v);
      out[key] = identifying ? ':id' : v;
    } else if (typeof value === 'number') {
      if (Number.isFinite(value)) out[key] = value;
    } else if (typeof value === 'boolean') {
      out[key] = value;
    }
  }
  return new TextEncoder().encode(JSON.stringify(out)).length <= MAX_BYTES ? out : null;
}

/** 'Add To Cart' → 'add_to_cart'; null when nothing usable is left. */
export function eventNameFrom(raw) {
  if (typeof raw !== 'string') return null;
  const v = raw.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  return v || null;
}

/** URL or path → path without query/fragment, identifying segments as ':id'; null when unusable. */
export function pagePathFrom(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    return cleanPath(new URL(raw.trim(), 'https://cortiq.invalid'));
  } catch {
    return null;
  }
}
```

Notes for the implementer:
- `octet_length(props::text) <= 1024` in the table CHECK (Task 1) measures Postgres's jsonb text, which adds a space after `:` and `,`. The JS bound measures compact JSON. Near the limit the insert can therefore still fail the CHECK. The write is in the background (Task 5), so that loses one event and never the request. This is accepted. Do not raise the DB bound.
- `cleanPath` masks with `looksIdentifying`, so `/products/10023456` becomes `/products/:id`. Funnel steps use `path_match: 'prefix'` for such pages, and the step editor hint says so (Task 10).

- [ ] **Step 4: Run it to verify it passes**

Run: `node --test tests/foundation/session-event-props.test.mjs`
Expected: PASS (11 tests).

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/session-event-props.js tests/foundation/session-event-props.test.mjs
git commit -m "feat(funnels): props, event name and path cleaning for session_events"
```

---

### Task 5: Write session events from track-event

**Files:**
- Create: `supabase/functions/_shared/session-events.ts`
- Modify: `supabase/functions/track-event/index.ts`:
  - Imports (lines 1–11).
  - The `form_session` branch, after the `formError` check (around line 270).
  - The main path, just before the final `return new Response(` (around line 604).
- Modify: `tests/foundation/edge-harness.mjs`, by adding `gte()` to the `mockDatabase` query (line ~95).
- Test: `tests/foundation/session-events-ingest.test.mjs`

**Interfaces:**
- Consumes:
  - `record_session_event(p_site_id, p_session, p_at, p_event_name, p_page_path, p_props, p_session_scope)` (Task 1).
  - `cleanProps`, `eventNameFrom`, `pagePathFrom` (Task 4).
  - `runShadow` (`_shared/jurisdiction-edge.ts`).
- Produces:
  - `type SessionEvent = { name: string; pagePath: string | null; props: Record<string, string | number | boolean>; at: string; scope: 'tab' | 'page' | null }`.
  - `sessionEventFrom(body: { event_type?: unknown; content_type?: unknown; metadata?: any; timestamp?: unknown }, now?: number): SessionEvent | null`.
  - `recordSessionEvent(client, siteId: string, sessionId: string, ev: SessionEvent): Promise<void>`. It never throws and logs on error.
  - `eventTime(ts: unknown, now?: number): string`. It returns ISO time; a missing or invalid timestamp, or one more than 5 minutes off the server clock, gives the server time.

  Task 6 uses `recordSessionEvent` and `eventTime`.

Mapping (spec §1, §4):

| track-event input | `event_name` | `props` |
|---|---|---|
| `view` + `content_type: 'page'` | `page_view` | `metadata.props` cleaned |
| `click` | `click` | `metadata.props` cleaned |
| `conversion` | `conversion` | `{ conversion_type }` (if present) + `metadata.props` cleaned |
| `form_session` `completed` / `abandoned` | `form_submit` / `form_abandon` | `{ form_id }` |
| `heatmap`, `content`, `interaction`, `submission`, anything else | — (not written) | — |

- `page_path` is `pagePathFrom(metadata.url)`.
- `scope` is `metadata.session_scope` when it is `'tab'` or `'page'`, else `null`.
- When `cleanProps` returns `null` (rejected), the event is still written with `{}`. A step can still match on event and page.

Write conditions (Global Constraints, Write gate):
- A `session_id` string is present. The tracker only has one after analytics consent.
- The site is resolved, and the parent write succeeded (`tracking_events` insert, or `record_form_session`).
- The jurisdiction gate did not drop the request. Every branch returns `skippedJurisdiction()` before reaching the write.
- The write is `runShadow(...)` and never awaited on the response path.

For page views, the write runs after the `ingest_pageview` bridge, which creates the `tracking_sessions` row that `record_session_event` looks up. Use `viewSiteId ?? eventSiteId`.

- [ ] **Step 1: Let the harness mock `.gte()`**

In `tests/foundation/edge-harness.mjs`, in `mockDatabase`, change:

```js
        in() { return query; }, or() { return query; },
```

to:

```js
        in() { return query; }, or() { return query; }, gte() { return query; },
```

The main track-event path calls `.gte('created_at', …)` for its rate limit. Without this, only the `form_session` branch can be tested.

- [ ] **Step 2: Write the failing test**

`tests/foundation/session-events-ingest.test.mjs`:

```js
// tests/foundation/session-events-ingest.test.mjs
// track-event writes one session_events row per funnel-relevant event, in the background, only when the parent
// write succeeded and the request was not dropped (spec docs/superpowers/specs/2026-11-29-funnel-engine-design.md §4, §6B).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadEdge, mockDatabase } from './edge-harness.mjs';
import { sessionEventFrom, eventTime } from '../../supabase/functions/_shared/session-events.ts';
import { resetPolicyCache } from '../../supabase/functions/_shared/jurisdiction-edge.ts';

const SITE = '11111111-1111-4111-8111-111111111111';
const NOW = Date.parse('2026-12-16T10:00:00Z');
const tighten = (t) => ({ profile: null, tighten: t, exceptions: [], testSite: false });

// ---------- pure mapping ----------
test('sessionEventFrom maps page views, clicks, conversions and form sessions', () => {
  assert.deepEqual(sessionEventFrom({ event_type: 'view', content_type: 'page', timestamp: NOW,
    metadata: { url: 'https://shop.example/checkout/?email=a@b.se', session_scope: 'tab', props: { plan: 'pro', gclid: 'x' } } }, NOW),
    { name: 'page_view', pagePath: '/checkout', props: { plan: 'pro' }, at: new Date(NOW).toISOString(), scope: 'tab' });
  assert.equal(sessionEventFrom({ event_type: 'click', metadata: { url: '/p' } }, NOW).name, 'click');
  assert.deepEqual(sessionEventFrom({ event_type: 'conversion', metadata: { url: '/thanks', conversion_type: 'form_submit' } }, NOW).props,
    { conversion_type: 'form_submit' });
  assert.deepEqual(sessionEventFrom({ event_type: 'form_session', metadata: { status: 'completed', form_id: 'contact', url: '/c' } }, NOW),
    { name: 'form_submit', pagePath: '/c', props: { form_id: 'contact' }, at: new Date(NOW).toISOString(), scope: null });
  assert.equal(sessionEventFrom({ event_type: 'form_session', metadata: { status: 'abandoned', form_id: 'contact' } }, NOW).name, 'form_abandon');
});

test('sessionEventFrom skips other event types and odd input', () => {
  for (const t of ['heatmap', 'content', 'interaction', 'submission', 'nope', undefined]) {
    assert.equal(sessionEventFrom({ event_type: t, metadata: {} }, NOW), null, String(t));
  }
  assert.equal(sessionEventFrom({ event_type: 'view', content_type: 'image', metadata: {} }, NOW), null, 'only page views');
  assert.equal(sessionEventFrom({ event_type: 'form_session', metadata: { status: 'started', form_id: 'f' } }, NOW), null);
});

test('rejected props still write the event, with empty props; bad scope is null', () => {
  const ev = sessionEventFrom({ event_type: 'view', content_type: 'page', metadata: { url: '/', props: { nested: { a: 1 } }, session_scope: 'window' } }, NOW);
  assert.deepEqual([ev.props, ev.scope], [{}, null]);
});

test('eventTime: client clock off by more than 5 minutes falls back to server time', () => {
  assert.equal(eventTime(NOW - 60_000, NOW), new Date(NOW - 60_000).toISOString());
  assert.equal(eventTime(NOW + 6 * 60_000, NOW), new Date(NOW).toISOString());
  assert.equal(eventTime(NOW - 6 * 60_000, NOW), new Date(NOW).toISOString());
  assert.equal(eventTime('soon', NOW), new Date(NOW).toISOString());
  assert.equal(eventTime(undefined, NOW), new Date(NOW).toISOString());
});

// ---------- track-event wiring ----------
const COMPANY = { id: 'c-1', is_active: true, consent_settings: {} };
function db({ policy = null, insertError = null, holdRecord = null } = {}) {
  const rpcCalls = [];
  const m = mockDatabase((op) => {
    if (op.table === 'companies') return { data: COMPANY, error: null };
    if (op.table === 'sites') return { data: { id: SITE, user_id: 'c-1', is_active: true }, error: null };
    if (op.table === 'cookie_consents') return { data: null, error: null };
    if (op.table === 'tracking_events' && op.type === 'insert') return insertError ? { data: null, error: insertError } : { data: { id: 'ev-1' }, error: null };
    return { data: null, error: null, count: 0 };
  }, async (name, args) => {
    rpcCalls.push({ name, args });
    if (name === 'get_site_jurisdiction') return { data: policy, error: null };
    if (name === 'resolve_site_by_domain') return { data: SITE, error: null };
    if (name === 'record_session_event') { if (holdRecord) await holdRecord; return { data: 1, error: null }; }
    return { data: null, error: null };
  });
  return { ...m, rpcCalls };
}
const recorded = (d) => d.rpcCalls.filter((c) => c.name === 'record_session_event').map((c) => c.args);
const post = (body) => new Request('https://fn.test/track-event', {
  method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer acct_' + 'b'.repeat(32) },
  body: JSON.stringify({ company_id: 'c-1', site_id: SITE, content_id: '/x', platform: 'web', ...body }) });
const view = (extra = {}) => post({ event_type: 'view', content_type: 'page', session_id: 's-1',
  metadata: { url: 'https://shop.example/checkout', session_scope: 'tab' }, ...extra });

test('track-event: a page view writes one page_view after the pageview bridge', async () => {
  resetPolicyCache();
  const d = db();
  const res = await loadEdge('track-event', d.client)(view());
  assert.equal(res.status, 200);
  const [a] = recorded(d);
  assert.deepEqual([a.p_site_id, a.p_session, a.p_event_name, a.p_page_path, a.p_session_scope, a.p_props],
    [SITE, 's-1', 'page_view', '/checkout', 'tab', {}]);
  const names = d.rpcCalls.map((c) => c.name);
  assert.ok(names.indexOf('ingest_pageview') < names.indexOf('record_session_event'), 'session row exists first');
});

test('track-event: form_session completed writes form_submit with the form id', async () => {
  resetPolicyCache();
  const d = db();
  await loadEdge('track-event', d.client)(post({ event_type: 'form_session', content_type: 'form', session_id: 's-1',
    metadata: { status: 'completed', form_id: 'contact', fields: [], url: 'https://shop.example/contact' } }));
  assert.deepEqual(recorded(d).map((a) => [a.p_event_name, a.p_props]), [['form_submit', { form_id: 'contact' }]]);
});

test('track-event: customer Off or no session id writes nothing', async () => {
  resetPolicyCache();
  const off = db({ policy: tighten({ statistics: 'off' }) });
  await loadEdge('track-event', off.client)(view());
  assert.equal(recorded(off).length, 0, 'Off');
  resetPolicyCache();
  const anon = db();
  await loadEdge('track-event', anon.client)(view({ session_id: undefined }));
  assert.equal(recorded(anon).length, 0, 'no session id = no consent');
});

test('track-event: a failed parent write writes nothing', async () => {
  resetPolicyCache();
  const d = db({ insertError: { message: 'boom' } });
  const res = await loadEdge('track-event', d.client)(view());
  assert.equal(res.status, 500);
  assert.equal(recorded(d).length, 0);
});

test('track-event: heatmap points are not session events', async () => {
  resetPolicyCache();
  const d = db();
  await loadEdge('track-event', d.client)(post({ event_type: 'heatmap', content_type: 'page', session_id: 's-1',
    metadata: { url: 'https://shop.example/', interaction_type: 'click', x: 1, y: 1, viewport_width: 100, viewport_height: 100 } }));
  assert.equal(recorded(d).length, 0);
});

test('track-event: a slow session-event write never holds the response', async () => {
  resetPolicyCache();
  let release;
  const hold = new Promise((r) => { release = r; });
  const d = db({ holdRecord: hold });
  const handler = loadEdge('track-event', d.client, { flushWaitUntil: false });
  const res = await handler(view());
  assert.equal(res.status, 200, 'answered while the write is still pending');
  release();
  await Promise.all(handler.waitUntilWork);
  assert.equal(recorded(d).length, 1);
});
```

- [ ] **Step 3: Run it to verify it fails**

Run: `node --test tests/foundation/session-events-ingest.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `session-events.ts`.

- [ ] **Step 4: Write `_shared/session-events.ts`**

```ts
// One session_events row per funnel-relevant event (funnel engine, spec
// docs/superpowers/specs/2026-11-29-funnel-engine-design.md). Callers run recordSessionEvent inside runShadow,
// after their own write succeeded and after their jurisdiction gate.
import { cleanProps, eventNameFrom, pagePathFrom } from './session-event-props.js';

export type SessionEvent = {
  name: string;
  pagePath: string | null;
  props: Record<string, string | number | boolean>;
  at: string;
  scope: 'tab' | 'page' | null;
};

const MAX_SKEW_MS = 5 * 60 * 1000;

/** Client timestamp as ISO; server time when missing, invalid or more than 5 minutes off. */
export function eventTime(ts: unknown, now = Date.now()): string {
  const t = typeof ts === 'number' ? ts : typeof ts === 'string' && ts.trim() ? Number(ts) : NaN;
  return Number.isFinite(t) && Math.abs(t - now) <= MAX_SKEW_MS ? new Date(t).toISOString() : new Date(now).toISOString();
}

// deno-lint-ignore no-explicit-any
export function sessionEventFrom(body: { event_type?: unknown; content_type?: unknown; metadata?: any; timestamp?: unknown }, now = Date.now()): SessionEvent | null {
  const m = body.metadata && typeof body.metadata === 'object' ? body.metadata : {};
  let name: string | null = null;
  let base: Record<string, unknown> = {};
  if (body.event_type === 'view' && body.content_type === 'page') name = 'page_view';
  else if (body.event_type === 'click') name = 'click';
  else if (body.event_type === 'conversion') {
    name = 'conversion';
    const type = eventNameFrom(m.conversion_type);
    if (type) base = { conversion_type: type };
  } else if (body.event_type === 'form_session') {
    if (m.status === 'completed') name = 'form_submit';
    else if (m.status === 'abandoned') name = 'form_abandon';
    if (name) {
      base = typeof m.form_id === 'string' ? { form_id: m.form_id } : {};
      return {
        name, pagePath: pagePathFrom(m.url), props: cleanProps(base) ?? {},
        at: eventTime(body.timestamp, now), scope: m.session_scope === 'tab' || m.session_scope === 'page' ? m.session_scope : null,
      };
    }
  }
  if (!name) return null;
  const extra = cleanProps(m.props) ?? {};
  return {
    name,
    pagePath: pagePathFrom(m.url),
    props: cleanProps({ ...extra, ...base }) ?? {},
    at: eventTime(body.timestamp, now),
    scope: m.session_scope === 'tab' || m.session_scope === 'page' ? m.session_scope : null,
  };
}

// deno-lint-ignore no-explicit-any
export async function recordSessionEvent(client: any, siteId: string, sessionId: string, ev: SessionEvent): Promise<void> {
  try {
    const { error } = await client.rpc('record_session_event', {
      p_site_id: siteId, p_session: sessionId, p_at: ev.at, p_event_name: ev.name,
      p_page_path: ev.pagePath, p_props: ev.props, p_session_scope: ev.scope,
    });
    if (error) console.error('record_session_event failed (non-fatal):', error.message ?? error);
  } catch (e) {
    console.error('record_session_event failed (non-fatal):', (e as Error)?.message);
  }
}
```

- [ ] **Step 5: Wire it into track-event**

In `supabase/functions/track-event/index.ts`, change the jurisdiction import line and add one import:

```ts
import { jurisdictionGate, runShadow, signalsFrom, visitorFrom } from '../_shared/jurisdiction-edge.ts';
import { cleanChannelMap, isReportedChannel } from '../_shared/reported-channel.ts';
import { sessionEventFrom, recordSessionEvent } from '../_shared/session-events.ts';
```

After `const num = (v: unknown) => …;` (just above `if (body.event_type === 'form_session') {`), add the helper:

```ts
    // Funnel engine: one session_events row per funnel-relevant event. Only after the parent write
    // succeeded and the gate passed; in the background, never on the response path.
    const writeSessionEvent = (siteId: string | null | undefined) => {
      if (!siteId || typeof body.session_id !== 'string' || !body.session_id) return;
      const ev = sessionEventFrom(body);
      if (ev) runShadow(recordSessionEvent(supabase, siteId, body.session_id, ev));
    };
```

In the `form_session` branch, after `if (status === 'completed') await touchTrackingSession(siteId);`, add:

```ts
      writeSessionEvent(siteId);
```

In the main path, just before the final `return new Response(` that builds `{ success: true, event_id: event.id, … }`, add:

```ts
    // After the page-view bridge: ingest_pageview creates the tracking_sessions row record_session_event needs.
    writeSessionEvent(viewSiteId ?? eventSiteId);
```

Notes for the implementer:
- The `heatmap`, `interaction` and `content` branches return early and are not changed. `sessionEventFrom` would return null for them anyway.
- The `conversion` branch does not return early. It falls through to the `tracking_events` insert, so the main-path call covers it.
- `metadata.props` is new. Nothing in the tracker sends it yet except the public `trackClick`/`trackConversion` API, where a site passes its own metadata. Document `props` in the runbook (Task 12), not in public docs, until release.

- [ ] **Step 6: Run the tests**

Run: `node --test tests/foundation/session-events-ingest.test.mjs tests/foundation/jurisdiction-customer-off.test.mjs`
Expected: PASS. The customer-off suite proves the existing track-event Off behaviour is unchanged.

If `resetPolicyCache` is not exported from `jurisdiction-edge.ts` under that name, use the name `jurisdiction-customer-off.test.mjs` imports (it imports `resetPolicyCache`).

- [ ] **Step 7: Run the whole foundation suite**

Run: `npm run test:foundation`
Expected: PASS. The `gte()` addition to the harness must not break other suites.

- [ ] **Step 8: Commit**

```bash
git add supabase/functions/_shared/session-events.ts supabase/functions/track-event/index.ts tests/foundation/edge-harness.mjs tests/foundation/session-events-ingest.test.mjs
git commit -m "feat(funnels): track-event writes session events in the background"
```

---

### Task 6: Write session events from ecommerce-tracking

**Files:**
- Modify: `supabase/functions/ecommerce-tracking/index.ts`:
  - Imports (lines 1–6).
  - After the `ecommerce_events` insert succeeded (after the `if (error) { … }` block, around line 238).
- Create: `supabase/functions/_shared/ecommerce-session-events.ts`
- Test: `tests/foundation/session-events-ingest.test.mjs` (append)

**Interfaces:**
- Consumes:
  - `recordSessionEvent`, `eventTime`, `type SessionEvent` (Task 5).
  - `cleanProps`, `ECOMMERCE_KEYS` (Task 4).
  - `runShadow` (`_shared/jurisdiction-edge.ts`).
- Produces: `ecommerceSessionEvents(req: { eventType: string; items?: unknown; productData?: any; currency?: unknown; total?: unknown }, now?: number): SessionEvent[]`. It returns one event per item (at most 20), with:
  - `name` = `eventType` (`view_item`, `add_to_cart`, `begin_checkout`, `purchase`).
  - `pagePath: null`.
  - `scope: null`.
  - Props limited to `ECOMMERCE_KEYS`, from `{ item_id: id, item_name: name, item_category: category, price, quantity, currency, value: total }`.

Rules:
- `orderId`, `transactionData`, `userId` and any click ID are never passed to `cleanProps`. `transaction_id` is also blocked inside it (Task 4).
- The write gate is unchanged: the existing ledger check (`noConsent`) and `jurisdictionGate` (`skipped: 'jurisdiction'`) both return before the insert, and the write runs only after the insert succeeded.
- Duplicates (same visit, event and `item_id` within 2 s) are dropped in `record_session_event` (Task 1). The tracker can fire a purchase from both a submit and a click handler.
- `sessionId` here is the tracker's session id (the same value track-event receives), so `record_session_event` finds the same `tracking_sessions` row.

- [ ] **Step 1: Write the failing test (append to `session-events-ingest.test.mjs`)**

```js
// ---------- ecommerce-tracking ----------
import { ecommerceSessionEvents } from '../../supabase/functions/_shared/ecommerce-session-events.ts';

const LEDGER_OK = { consent_given: true, consent_types: { analytics: true, marketing: false }, gpc_signal: false, expires_at: '2099-01-01T00:00:00Z' };
const purchase = (over = {}) => ({
  siteId: SITE, sessionId: 'sess_abc', eventType: 'purchase', orderId: 'order_1732100000000', currency: 'SEK', total: 598,
  items: [{ id: 'sku-1', name: 'Boot', price: 299, quantity: 1, category: 'Shoes', gclid: 'x' }, { id: 'sku-2', name: 'Sock', price: 299, quantity: 1 }],
  ...over,
});
async function shop(body, { ledger = LEDGER_OK, policy = null, insertError = null } = {}) {
  resetPolicyCache();
  const rpcCalls = [];
  const d = mockDatabase((op) => {
    if (op.table === 'sites') return { data: { id: SITE }, error: null };
    if (op.table === 'cookie_consents') return { data: ledger, error: null };
    if (op.table === 'ecommerce_events' && op.type === 'insert') return insertError ? { data: null, error: insertError } : { data: { id: 'e-1' }, error: null };
    return { data: null, error: null };
  }, async (name, args) => {
    rpcCalls.push({ name, args });
    if (name === 'get_site_jurisdiction') return { data: policy, error: null };
    return { data: 1, error: null };
  });
  const res = await loadEdge('ecommerce-tracking', d.client)(new Request('https://fn.test/ecommerce-tracking', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://shop.test' }, body: JSON.stringify(body) }));
  return { res, rec: rpcCalls.filter((c) => c.name === 'record_session_event').map((c) => c.args) };
}

test('ecommerceSessionEvents: one event per item, allowlist only, value = total', () => {
  const evs = ecommerceSessionEvents(purchase(), NOW);
  assert.equal(evs.length, 2);
  assert.deepEqual(evs[0], { name: 'purchase', pagePath: null, scope: null, at: new Date(NOW).toISOString(),
    props: { item_id: 'sku-1', item_name: 'Boot', item_category: 'Shoes', price: 299, quantity: 1, currency: 'SEK', value: 598 } });
  for (const ev of evs) {
    for (const k of Object.keys(ev.props)) assert.ok(['item_id', 'item_name', 'item_category', 'price', 'quantity', 'currency', 'value'].includes(k), k);
  }
  assert.ok(!JSON.stringify(evs).includes('order_1732100000000'), 'order id never passes');
});

test('ecommerceSessionEvents: productData shape, no items, and the 20-item cap', () => {
  assert.deepEqual(ecommerceSessionEvents({ eventType: 'add_to_cart', productData: { id: 'sku-9', name: 'Hat', price: 10, quantity: 2 }, currency: 'EUR' }, NOW)
    .map((e) => e.props), [{ item_id: 'sku-9', item_name: 'Hat', price: 10, quantity: 2, currency: 'EUR' }]);
  assert.deepEqual(ecommerceSessionEvents({ eventType: 'begin_checkout' }, NOW).map((e) => e.props), [{}], 'no item = one event without item props');
  const many = Array.from({ length: 30 }, (_, i) => ({ id: `s${i}` }));
  assert.equal(ecommerceSessionEvents({ eventType: 'view_item', items: many }, NOW).length, 20);
});

test('ecommerce-tracking: consented purchase writes one session event per item, after the insert', async () => {
  const { res, rec } = await shop(purchase());
  assert.equal(res.status, 200);
  assert.deepEqual(rec.map((a) => [a.p_site_id, a.p_session, a.p_event_name, a.p_props.item_id]),
    [[SITE, 'sess_abc', 'purchase', 'sku-1'], [SITE, 'sess_abc', 'purchase', 'sku-2']]);
});

test('ecommerce-tracking: no consent, customer Off or a failed insert = no session events', async () => {
  assert.equal((await shop(purchase(), { ledger: null })).rec.length, 0, 'no ledger row');
  assert.equal((await shop(purchase({ consentGranted: false }))).rec.length, 0, 'client refusal');
  assert.equal((await shop(purchase(), { policy: tighten({ statistics: 'off' }) })).rec.length, 0, 'customer Off');
  assert.equal((await shop(purchase(), { insertError: { message: 'boom' } })).rec.length, 0, 'insert failed');
});
```

Move the new `import` line to the top of the file next to the other imports. ES modules require imports at the top level, and keeping them together reads better.

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test tests/foundation/session-events-ingest.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `ecommerce-session-events.ts`.

- [ ] **Step 3: Write `_shared/ecommerce-session-events.ts`**

```ts
// ecommerce-tracking → session_events: one event per item, ecommerce allowlist only (funnel engine spec §4).
// Order/transaction IDs, user IDs and click IDs are never read here.
import { cleanProps, ECOMMERCE_KEYS } from './session-event-props.js';
import { eventTime, type SessionEvent } from './session-events.ts';

const MAX_ITEMS = 20;

// deno-lint-ignore no-explicit-any
export function ecommerceSessionEvents(req: { eventType: string; items?: unknown; productData?: any; currency?: unknown; total?: unknown }, now = Date.now()): SessionEvent[] {
  // deno-lint-ignore no-explicit-any
  const raw: any[] = Array.isArray(req.items) ? req.items.slice(0, MAX_ITEMS)
    : req.productData && typeof req.productData === 'object' ? [req.productData] : [{}];
  const at = eventTime(undefined, now);
  return raw.filter((it) => it && typeof it === 'object').map((it) => ({
    name: req.eventType,
    pagePath: null,
    scope: null,
    at,
    props: cleanProps({
      ...(it.id !== undefined && { item_id: String(it.id) }),
      ...(it.name !== undefined && { item_name: String(it.name) }),
      ...(it.category !== undefined && { item_category: String(it.category) }),
      ...(Number.isFinite(Number(it.price)) && it.price !== undefined && { price: Number(it.price) }),
      ...(Number.isFinite(Number(it.quantity)) && it.quantity !== undefined && { quantity: Number(it.quantity) }),
      ...(typeof (it.currency ?? req.currency) === 'string' && { currency: it.currency ?? req.currency }),
      ...(typeof req.total === 'number' && Number.isFinite(req.total) && { value: req.total }),
    }, ECOMMERCE_KEYS) ?? {},
  }));
}
```

The tracker's payload has no event time, so `at` is the server's time.

- [ ] **Step 4: Wire it into ecommerce-tracking**

In `supabase/functions/ecommerce-tracking/index.ts`, change the jurisdiction import and add two imports:

```ts
import { jurisdictionGate, runShadow, signalsFrom, visitorFrom } from "../_shared/jurisdiction-edge.ts";
import { getSessionConsent } from "../_shared/session-consent.ts";
import { recordSessionEvent } from "../_shared/session-events.ts";
import { ecommerceSessionEvents } from "../_shared/ecommerce-session-events.ts";
```

Directly after:

```ts
    if (error) {
      console.error('Database error:', error);
      throw new Error('Failed to insert event');
    }
```

add:

```ts
    // Funnel engine: one session event per item, in the background (same consent and jurisdiction gate as above).
    runShadow(Promise.all(ecommerceSessionEvents({ eventType, items, productData: requestData.productData, currency, total })
      .map((ev) => recordSessionEvent(supabase, site.id, sessionId, ev))));
```

- [ ] **Step 5: Run the tests**

Run: `node --test tests/foundation/session-events-ingest.test.mjs tests/foundation/ecommerce-tracking-consent.test.mjs`
Expected: PASS. The consent suite proves the existing ledger gate and row shape are unchanged.

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/ecommerce-session-events.ts supabase/functions/ecommerce-tracking/index.ts tests/foundation/session-events-ingest.test.mjs
git commit -m "feat(funnels): ecommerce-tracking writes one session event per item"
```

---

### Task 7: Tracker sends `session_scope` (5.5.25)

**Files:**
- Modify: `public/spa-tracking.js`:
  - Line 71: add a `SESSION_SCOPE` constant after `MEMORY_ONLY_SESSION`.
  - The `metadata` object in the event sender (~line 364).
  - The form_session `metadata` (~line 1043).
  - Version, line 4 and line 20.
- Modify (version bump to 5.5.25):
  - `wordpress-plugin/cortiq-analytics.php` (header + `CORTIQ_VERSION`).
  - `wordpress-plugin/readme.txt` (Stable tag + changelog).
  - `src/lib/plugin-version.ts`.
- Generated by `npm run build`, then committed:
  - `public/cortiq.js`.
  - `public/v/5.5.25/`.
  - `src/lib/sri-manifest.json`.
  - `public/cortiq-wordpress-plugin.zip`.
- Test: `tests/foundation/cookieless-session-storage.test.mjs` (append)

**Interfaces:**
- Produces: every `/track-event` body from the tracker has `metadata.session_scope`:
  - `'page'` when the session id lives in memory only. This is cookieless with `sessionStorage: false` or `data-session-storage="false"`.
  - `'tab'` otherwise.
- Consumes: `sessionEventFrom` reads `metadata.session_scope` (Task 5), and `record_session_event` stores it on `tracking_sessions` (Task 1).

A missing flag (trackers before 5.5.25, server adapters) means `tab` in the reports (spec §4).

- [ ] **Step 1: Write the failing test (append to `cookieless-session-storage.test.mjs`)**

```js
test('every event says how the session id is kept: tab (sessionStorage) or page (memory only)', async () => {
  const scopes = async (opts) => {
    const tab = newTab();
    storeConsent(tab, { analytics: true });
    const page = load(tab, opts);
    await settle();
    page.window.CortIQ.trackClick('cta');
    await settle();
    return [...new Set(page.calls.filter(c => c.url.endsWith('/track-event')).map(c => c.body.metadata?.session_scope))];
  };
  assert.deepEqual(await scopes({ config: { cookieless: true } }), ['tab']);
  assert.deepEqual(await scopes({ config: { cookieless: true, sessionStorage: false } }), ['page']);
  assert.deepEqual(await scopes({ config: { cookieless: true }, attributes: { 'data-session-storage': 'false' } }), ['page']);
  assert.deepEqual(await scopes({ config: {} }), ['tab'], 'full mode keeps the id in sessionStorage');
});
```

The third case passes only if the tracker already reads `data-session-storage` into `config.sessionStorage`. The existing "memory only" tests in this file depend on that. If it fails on the attribute alone, check how those tests pass the attribute and copy their form.

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test tests/foundation/cookieless-session-storage.test.mjs`
Expected: FAIL. The new test gets `[undefined]` instead of `['tab']`.

- [ ] **Step 3: Implement**

In `public/spa-tracking.js`, directly after line 71 (`const MEMORY_ONLY_SESSION = …`):

```js
  // Sent with every event: 'page' sessions (id in memory only) end at each full page load, so the
  // funnel reports leave them out and count them separately.
  const SESSION_SCOPE = MEMORY_ONLY_SESSION ? 'page' : 'tab';
```

In the `metadata` object of the event sender (~line 364), after `timezone: getTimeZone(),`:

```js
        session_scope: SESSION_SCOPE,
```

In the form_session body (~line 1043), change the metadata line to:

```js
            metadata: { form_id: id, form_name: s.formName, form_type: s.formType, status: status, session_scope: SESSION_SCOPE,
```

Check that no event sender builds its own `metadata` without going through the sender at ~line 364. Search for `metadata:` in the file; at the time of writing the hits are lines 741, 820, 968, 1043 and 1173. Add `session_scope: SESSION_SCOPE` to each one that posts to `/track-event`. Senders to other endpoints (e.g. ecommerce-tracking) don't need it, because the session row already has its scope from the page view.

- [ ] **Step 4: Bump the shared version to 5.5.25**

Change `5.5.24` to `5.5.25` in:
- `public/spa-tracking.js` (line 4 comment, line 20 `CORTIQ_VERSION`).
- `wordpress-plugin/cortiq-analytics.php` (header `Version:` and `define( 'CORTIQ_VERSION', … )`).
- `wordpress-plugin/readme.txt` (`Stable tag:`).
- `src/lib/plugin-version.ts`.

Add to the top of the readme changelog, above `= 5.5.24 =`:

```
= 5.5.25 =
* Each event says whether the visit is kept for the browser tab or only for the current page, so funnel reports can leave out visits that restart on every page load.
```

- [ ] **Step 5: Build, then run the tracker tests**

Run: `npm run build`
Expected: success. `pin-tracker.mjs` writes `public/v/5.5.25/` and the `5.5.25` entry in `src/lib/sri-manifest.json`, and `build-plugin.mjs` rewrites `public/cortiq-wordpress-plugin.zip`.

Run: `node --test tests/foundation/cookieless-session-storage.test.mjs tests/foundation/version-sync.test.mjs tests/foundation/tracker-config.test.mjs tests/foundation/session-timeout.test.mjs tests/foundation/tracking-consent.test.mjs`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add public/spa-tracking.js public/cortiq.js public/v/5.5.25 src/lib/sri-manifest.json src/lib/plugin-version.ts \
  wordpress-plugin/cortiq-analytics.php wordpress-plugin/readme.txt public/cortiq-wordpress-plugin.zip \
  tests/foundation/cookieless-session-storage.test.mjs
git commit -m "feat(tracker): send session_scope with every event (5.5.25)"
```

Do not commit other files the build touched (`dist/`, line-ending-only changes). Run `git status` and revert them.

---

### Task 8: Form funnel from `form_sessions` (`get_form_funnel`)

**Files:**
- Create: `supabase/migrations/20261218000004_form_funnel.sql`
- Create: `tests/foundation/form-ecommerce-summaries.sql` (Task 9 appends)
- Create: `tests/foundation/form-ecommerce-summaries.test.mjs` (Task 9 appends)
- Modify: `src/hooks/useFormAnalytics.tsx`:
  - Replace `useFormFunnelAnalysis` (lines ~122–167) with `useFormFunnel`.
  - Remove `useFormFieldAnalytics` (lines ~75–95); it has no consumer.
- Modify: `src/components/dashboard/FormFunnelVisualization.tsx` (full rewrite)

**Interfaces:**
- Produces:
  - `public.get_form_funnel(p_site_id uuid, p_form_id text, p_from date, p_to date) RETURNS jsonb`. SECURITY DEFINER with an owner check, authenticated only, range ≤ 366 days. Shape: `{"form_id": "contact", "from": "YYYY-MM-DD", "to": "YYYY-MM-DD", "starts": 4, "steps": [{"fields": 1, "sessions": 3}, …], "submitted": 1}`. `steps` runs 1..N, where N = the largest `total_fields` (or `fields_completed`) in range, capped at 50. `sessions` = form sessions with at least that many fields filled. `submitted` = rows with `completed_at`.
  - `useFormFunnel(siteId: string, formId: string)`. It is a TanStack query, keyed `['form-funnel', siteId, formId, p_from, p_to]` on the global date filter, and returns `FormFunnel = { formId: string; starts: number; submitted: number; steps: { fields: number; sessions: number }[]; period: { from: string; to: string } }`.
- Consumes: `form_sessions` as written by track-event's form_session branch. Rows are written only on completion or abandonment, so `starts` = completed + abandoned (same rule as `get_form_stats`).

Why: `form_field_analytics` has no writer, so the current funnel is always empty (spec §5). Dropping the table is a separate change. Before merging, run `select count(*) from form_field_analytics;` in the SQL editor and write the number in the PR description.

- [ ] **Step 1: Write the failing fixture**

`tests/foundation/form-ecommerce-summaries.sql`:

```sql
-- Run only in an EMPTY, disposable database. All fixtures roll back.
-- get_form_funnel (20261218000004) and get_ecommerce_summary (20261218000005). Spec 2026-11-29-funnel-engine-design.md §5.
BEGIN;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
GRANT USAGE ON SCHEMA auth TO authenticated, anon;
GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated, anon;
CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid NOT NULL);
GRANT SELECT ON public.sites TO authenticated;
CREATE TABLE public.form_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL, session_id text NOT NULL, form_id text NOT NULL,
  form_type text NOT NULL DEFAULT 'custom', started_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz,
  abandoned_at timestamptz, completion_time integer, fields_completed integer DEFAULT 0, total_fields integer DEFAULT 0
);
\ir ../../supabase/migrations/20261218000004_form_funnel.sql

INSERT INTO sites VALUES
 ('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
 ('22222222-2222-4222-8222-222222222222', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

-- ---------- get_form_funnel ----------
INSERT INTO form_sessions (site_id, session_id, form_id, started_at, completed_at, abandoned_at, fields_completed, total_fields) VALUES
 ('11111111-1111-4111-8111-111111111111', 's1', 'contact', '2026-12-10 10:00Z', '2026-12-10 10:02Z', NULL, 3, 3),
 ('11111111-1111-4111-8111-111111111111', 's2', 'contact', '2026-12-10 11:00Z', NULL, '2026-12-10 11:01Z', 2, 3),
 ('11111111-1111-4111-8111-111111111111', 's3', 'contact', '2026-12-11 09:00Z', NULL, '2026-12-11 09:01Z', 1, 3),
 ('11111111-1111-4111-8111-111111111111', 's4', 'contact', '2026-12-11 23:59Z', NULL, '2026-12-12 00:01Z', 0, 3),
 -- outside the range, another form, another site
 ('11111111-1111-4111-8111-111111111111', 's5', 'contact', '2026-11-01 10:00Z', '2026-11-01 10:02Z', NULL, 3, 3),
 ('11111111-1111-4111-8111-111111111111', 's6', 'newsletter', '2026-12-10 10:00Z', '2026-12-10 10:01Z', NULL, 1, 1),
 ('22222222-2222-4222-8222-222222222222', 's7', 'contact', '2026-12-10 10:00Z', '2026-12-10 10:01Z', NULL, 5, 5);

SET LOCAL request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
SET LOCAL ROLE authenticated;
DO $$
DECLARE r jsonb;
BEGIN
  r := public.get_form_funnel('11111111-1111-4111-8111-111111111111', 'contact', '2026-12-01', '2026-12-11');
  ASSERT (r ->> 'starts')::int = 4, format('starts %s', r);
  ASSERT r -> 'steps' = '[{"fields":1,"sessions":3},{"fields":2,"sessions":2},{"fields":3,"sessions":1}]'::jsonb, format('steps %s', r -> 'steps');
  ASSERT (r ->> 'submitted')::int = 1, format('submitted %s', r);
  ASSERT r ->> 'form_id' = 'contact' AND r ->> 'from' = '2026-12-01' AND r ->> 'to' = '2026-12-11', format('echo %s', r);

  -- An empty range gives zeros, not an error.
  r := public.get_form_funnel('11111111-1111-4111-8111-111111111111', 'contact', '2026-10-01', '2026-10-02');
  ASSERT r -> 'steps' = '[]'::jsonb AND (r ->> 'starts')::int = 0 AND (r ->> 'submitted')::int = 0, format('empty %s', r);

  -- Another owner's site is refused.
  BEGIN
    PERFORM public.get_form_funnel('22222222-2222-4222-8222-222222222222', 'contact', '2026-12-01', '2026-12-11');
    ASSERT false, 'non-owner must be refused';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  -- Ranges over 366 days and reversed ranges are refused.
  BEGIN
    PERFORM public.get_form_funnel('11111111-1111-4111-8111-111111111111', 'contact', '2025-01-01', '2026-12-11');
    ASSERT false, 'range > 366 days must be refused';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
END $$;
RESET ROLE;
DO $$
BEGIN
  ASSERT NOT has_function_privilege('anon', 'public.get_form_funnel(uuid, text, date, date)', 'EXECUTE'), 'anon may not call get_form_funnel';
END $$;

ROLLBACK;
```

`tests/foundation/form-ecommerce-summaries.test.mjs`:

```js
// tests/foundation/form-ecommerce-summaries.test.mjs
// Form funnel and ecommerce summary are counted in the database (spec 2026-11-29-funnel-engine-design.md §5):
// get_form_funnel replaces the empty form_field_analytics read, get_ecommerce_summary the capped client fetch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('PostgreSQL: get_form_funnel (and get_ecommerce_summary) count correctly, owner only, not anon', async () => {
  const db = new PGlite();
  const sql = read('./form-ecommerce-summaries.sql').replace(/^\\ir \.\.\/\.\.\/(.*)$/gm, (_, p) => read(`../../${p}`));
  try {
    await assert.doesNotReject(db.exec(sql));
  } finally {
    await db.close();
  }
});

test('the form funnel reads get_form_funnel on the global date filter, never form_field_analytics', () => {
  const hook = read('../../src/hooks/useFormAnalytics.tsx');
  assert.match(hook, /rpc\('get_form_funnel'/);
  assert.match(hook, /queryKey: \['form-funnel', siteId, formId, p_from, p_to\]/);
  assert.doesNotMatch(hook, /form_field_analytics/);
  const viz = read('../../src/components/dashboard/FormFunnelVisualization.tsx');
  assert.match(viz, /useFormFunnel\(/);
  assert.doesNotMatch(viz, /@xyflow\/react/);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test tests/foundation/form-ecommerce-summaries.test.mjs`
Expected: FAIL. The SQL test fails with `ENOENT` for `20261218000004_form_funnel.sql`, and the static test fails on `rpc('get_form_funnel'`.

- [ ] **Step 3: Write the migration**

`supabase/migrations/20261218000004_form_funnel.sql`:

```sql
-- Form funnel from form_sessions: number of fields filled 1..N, plus submitted.
-- Replaces the read from form_field_analytics, which has no writer.
-- Spec: docs/superpowers/specs/2026-11-29-funnel-engine-design.md §5.
-- form_sessions rows are only written on completion or abandonment, so starts = both (as in get_form_stats).

CREATE OR REPLACE FUNCTION public.get_form_funnel(p_site_id uuid, p_form_id text, p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_from timestamptz := (p_from::timestamp AT TIME ZONE 'UTC');
  v_to1 timestamptz := ((p_to + 1)::timestamp AT TIME ZONE 'UTC');
  v_starts bigint;
  v_submitted bigint;
  v_n integer;
  v_steps jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_form_id IS NULL OR p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid form or range' USING ERRCODE = '22023';
  END IF;

  SELECT count(*), count(*) FILTER (WHERE completed_at IS NOT NULL),
         least(coalesce(max(greatest(coalesce(total_fields, 0), coalesce(fields_completed, 0))), 0), 50)
    INTO v_starts, v_submitted, v_n
    FROM public.form_sessions
   WHERE site_id = p_site_id AND form_id = p_form_id AND started_at >= v_from AND started_at < v_to1;

  SELECT coalesce(jsonb_agg(jsonb_build_object('fields', g.k, 'sessions', g.c) ORDER BY g.k), '[]'::jsonb)
    INTO v_steps
    FROM (SELECT k.k, count(*) FILTER (WHERE coalesce(f.fields_completed, 0) >= k.k) AS c
            FROM generate_series(1, v_n) AS k(k)
            LEFT JOIN public.form_sessions f
              ON f.site_id = p_site_id AND f.form_id = p_form_id AND f.started_at >= v_from AND f.started_at < v_to1
           GROUP BY k.k) g;

  RETURN jsonb_build_object('form_id', p_form_id, 'from', p_from, 'to', p_to,
    'starts', v_starts, 'steps', v_steps, 'submitted', v_submitted);
END $$;

REVOKE ALL ON FUNCTION public.get_form_funnel(uuid, text, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_form_funnel(uuid, text, date, date) TO authenticated;
```

- [ ] **Step 4: Run the SQL test**

Run: `node --test --test-name-pattern=PostgreSQL tests/foundation/form-ecommerce-summaries.test.mjs`
Expected: PASS.

If an `ASSERT` fails, PGlite reports the `format(...)` message. Fix the SQL, not the expected numbers: the fixture follows the spec's definition.

- [ ] **Step 5: Replace the hook**

In `src/hooks/useFormAnalytics.tsx`:
- Delete `useFormFieldAnalytics`. Delete the `FormFieldAnalytics` type too if `grep -rn FormFieldAnalytics src` shows no other use.
- Replace `useFormFunnelAnalysis` with the code below. `useDashboardFilters` is already imported for `useFormStats`.

```ts
export type FormFunnel = {
  formId: string;
  /** Form sessions in range (completed + abandoned). */
  starts: number;
  /** Form sessions with at least `fields` fields filled, for 1..N. */
  steps: { fields: number; sessions: number }[];
  submitted: number;
  period: { from: string; to: string };
};

/** Fields filled 1..N + submitted for one form, counted in the database (get_form_funnel) for the global date filter. */
export function useFormFunnel(siteId: string, formId: string) {
  const { filters } = useDashboardFilters();
  const p_from = filters.from;
  const p_to = filters.to;
  return useQuery({
    queryKey: ['form-funnel', siteId, formId, p_from, p_to],
    queryFn: async (): Promise<FormFunnel> => {
      // Newer than the generated types; cast at the boundary.
      const { data, error } = await (supabase as any).rpc('get_form_funnel', {
        p_site_id: siteId, p_form_id: formId, p_from, p_to,
      });
      if (error) throw error;
      const r = data ?? {};
      return {
        formId,
        starts: Number(r.starts ?? 0),
        steps: (r.steps ?? []).map((s: any) => ({ fields: Number(s.fields), sessions: Number(s.sessions) })),
        submitted: Number(r.submitted ?? 0),
        period: { from: p_from, to: p_to },
      };
    },
    enabled: !!siteId && !!formId && !!p_from && !!p_to,
  });
}
```

- [ ] **Step 6: Rewrite the visualization**

Replace the whole of `src/components/dashboard/FormFunnelVisualization.tsx`:

```tsx
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { useFormFunnel } from '@/hooks/useFormAnalytics';

interface FormFunnelVisualizationProps {
  siteId: string;
  formId: string;
  formName?: string;
}

const pct = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : 0);

/** How far visitors with consent got in one form: fields filled 1..N, then submitted. */
export function FormFunnelVisualization({ siteId, formId, formName }: FormFunnelVisualizationProps) {
  const { data, isLoading, error } = useFormFunnel(siteId, formId);

  if (isLoading) return <Skeleton className="h-64 w-full" />;
  if (error) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Form funnel</CardTitle>
          <CardDescription>Could not load the form funnel. Try again later.</CardDescription>
        </CardHeader>
      </Card>
    );
  }
  if (!data || data.starts === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Form funnel</CardTitle>
          <CardDescription>No form sessions for {formName || formId} in the selected period.</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const rows = [
    ...data.steps.map((s) => ({ label: `${s.fields} ${s.fields === 1 ? 'field' : 'fields'} filled`, value: s.sessions })),
    { label: 'Submitted', value: data.submitted },
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle>Form funnel: {formName || formId}</CardTitle>
        <CardDescription>
          {data.starts.toLocaleString()} form sessions with consent, {data.period.from} – {data.period.to}.
          Each row counts sessions that got at least that far.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {rows.map((row) => (
          <div key={row.label} className="space-y-1">
            <div className="flex justify-between text-sm">
              <span>{row.label}</span>
              <span className="font-medium">
                {row.value.toLocaleString()} ({pct(row.value, data.starts).toFixed(1)}%)
              </span>
            </div>
            <Progress value={pct(row.value, data.starts)} className="h-2" />
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
```

`@xyflow/react` stays in `package.json`, because `FlowVisualization.tsx` still uses it.

- [ ] **Step 7: Run the tests and type check**

Run: `node --test tests/foundation/form-ecommerce-summaries.test.mjs tests/foundation/filters-remaining-tabs.test.mjs`
Expected: PASS.

Run: `npx tsc --noEmit -p tsconfig.app.json`
Expected: no new errors in `useFormAnalytics.tsx` or `FormFunnelVisualization.tsx`. The build skips tsc, so this run is the check.

- [ ] **Step 8: Commit**

```bash
git add supabase/migrations/20261218000004_form_funnel.sql tests/foundation/form-ecommerce-summaries.sql \
  tests/foundation/form-ecommerce-summaries.test.mjs src/hooks/useFormAnalytics.tsx src/components/dashboard/FormFunnelVisualization.tsx
git commit -m "feat(forms): form funnel from form_sessions via get_form_funnel"
```

---

### Task 9: Ecommerce summary in the database (`get_ecommerce_summary`)

**Files:**
- Create: `supabase/migrations/20261218000005_ecommerce_summary.sql`
- Create: `src/hooks/useEcommerceSummary.ts`
- Modify: `src/components/dashboard/tabs/EcommerceTab.tsx`. Replace the inline `useQuery` (lines 1–80) with the hook; the render stays.
- Modify: `tests/foundation/form-ecommerce-summaries.sql` (insert before `ROLLBACK;`)
- Modify: `tests/foundation/form-ecommerce-summaries.test.mjs` (append)

**Interfaces:**
- Produces:
  - `public.get_ecommerce_summary(p_site_id uuid, p_from date, p_to date) RETURNS jsonb`.
    - SECURITY INVOKER (spec §5): the existing SELECT policy on `ecommerce_events` limits rows to the caller's sites.
    - An explicit owner check also refuses other sites with `42501`.
    - Range ≤ 366 days. Only `consent_granted` rows count.
    - Shape: `{"from","to","product_views","add_to_carts","checkouts","purchases","revenue","avg_order_value","conversion_rate","top_products":[{"id","name","category","views","add_to_carts","purchases","revenue"}]}`.
    - `top_products` holds at most 10, sorted by revenue desc, then views desc, then id.
    - `conversion_rate` = purchases / product views × 100, rounded to 2 decimals, or 0 when there are no views.
  - `useEcommerceSummary(siteId: string | null)` returns `EcommerceSummary = { metrics: { totalRevenue: number; totalPurchases: number; avgOrderValue: number; conversionRate: number; productViews: number; addToCarts: number; checkouts: number }; topProducts: { id: string; name: string | null; category: string | null; views: number; addToCarts: number; purchases: number; revenue: number }[] }`. The query is keyed `['ecommerce-summary', siteId, from, to]`.
- Consumes: `ecommerce_events` with one row per request. A product's revenue is the purchase row's revenue, attributed to its `product_id` (the first item), the same rule as the client code it replaces.

Why: the tab fetched every row and counted in the browser. PostgREST returns at most 1000 rows, so busy shops saw too-low numbers (spec §5).

- [ ] **Step 1: Write the failing fixture block**

Insert into `tests/foundation/form-ecommerce-summaries.sql`, just before `ROLLBACK;`:

```sql
-- ---------- get_ecommerce_summary ----------
CREATE TABLE public.ecommerce_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL, session_id text NOT NULL, event_type text NOT NULL,
  product_id text, product_name text, product_category text, revenue numeric(10,2),
  consent_granted boolean DEFAULT false, created_at timestamptz DEFAULT now()
);
ALTER TABLE public.ecommerce_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can view their site ecommerce events" ON public.ecommerce_events FOR SELECT
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));
GRANT SELECT ON public.ecommerce_events TO authenticated;
\ir ../../supabase/migrations/20261218000005_ecommerce_summary.sql

-- More than 1000 rows: the old client fetch stopped at 1000.
INSERT INTO ecommerce_events (site_id, session_id, event_type, product_id, product_name, product_category, revenue, consent_granted, created_at)
SELECT '11111111-1111-4111-8111-111111111111', 'v' || g, 'view_item', 'p1', 'Boot', 'Shoes', NULL, true, '2026-12-10 10:00Z'
  FROM generate_series(1, 1500) g;
INSERT INTO ecommerce_events (site_id, session_id, event_type, product_id, product_name, product_category, revenue, consent_granted, created_at)
SELECT '11111111-1111-4111-8111-111111111111', 'b' || g, 'purchase', 'p1', 'Boot', 'Shoes', 10, true, '2026-12-11 10:00Z'
  FROM generate_series(1, 1200) g;
INSERT INTO ecommerce_events (site_id, session_id, event_type, product_id, product_name, product_category, revenue, consent_granted, created_at) VALUES
 ('11111111-1111-4111-8111-111111111111', 'x1', 'view_item', 'p2', 'Sock', 'Socks', NULL, true, '2026-12-10 10:00Z'),
 ('11111111-1111-4111-8111-111111111111', 'x2', 'view_item', 'p2', 'Sock', 'Socks', NULL, true, '2026-12-10 10:00Z'),
 ('11111111-1111-4111-8111-111111111111', 'x2', 'add_to_cart', 'p2', 'Sock', 'Socks', NULL, true, '2026-12-10 10:01Z'),
 ('11111111-1111-4111-8111-111111111111', 'x2', 'begin_checkout', NULL, NULL, NULL, NULL, true, '2026-12-10 10:02Z'),
 -- not counted: no consent, outside the range, another site
 ('11111111-1111-4111-8111-111111111111', 'n1', 'purchase', 'p1', 'Boot', 'Shoes', 999, false, '2026-12-10 10:00Z'),
 ('11111111-1111-4111-8111-111111111111', 'o1', 'purchase', 'p1', 'Boot', 'Shoes', 999, true, '2026-11-01 10:00Z'),
 ('22222222-2222-4222-8222-222222222222', 'z1', 'purchase', 'p9', 'Hat', 'Hats', 999, true, '2026-12-10 10:00Z');

SET LOCAL request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
SET LOCAL ROLE authenticated;
DO $$
DECLARE r jsonb;
BEGIN
  r := public.get_ecommerce_summary('11111111-1111-4111-8111-111111111111', '2026-12-01', '2026-12-11');
  ASSERT (r ->> 'product_views')::int = 1502, format('views %s', r ->> 'product_views');
  ASSERT (r ->> 'add_to_carts')::int = 1 AND (r ->> 'checkouts')::int = 1, format('cart/checkout %s', r);
  ASSERT (r ->> 'purchases')::int = 1200, format('purchases %s', r ->> 'purchases');
  ASSERT (r ->> 'revenue')::numeric = 12000, format('revenue %s', r ->> 'revenue');
  ASSERT (r ->> 'avg_order_value')::numeric = 10, format('aov %s', r ->> 'avg_order_value');
  ASSERT (r ->> 'conversion_rate')::numeric = 79.89, format('conversion %s', r ->> 'conversion_rate');
  ASSERT jsonb_array_length(r -> 'top_products') = 2, format('top %s', r -> 'top_products');
  ASSERT r -> 'top_products' -> 0 @> '{"id":"p1","name":"Boot","views":1500,"purchases":1200,"revenue":12000}', format('p1 %s', r -> 'top_products' -> 0);
  ASSERT r -> 'top_products' -> 1 @> '{"id":"p2","views":2,"add_to_carts":1,"purchases":0,"revenue":0}', format('p2 %s', r -> 'top_products' -> 1);

  r := public.get_ecommerce_summary('11111111-1111-4111-8111-111111111111', '2026-10-01', '2026-10-02');
  ASSERT (r ->> 'purchases')::int = 0 AND (r ->> 'conversion_rate')::numeric = 0 AND r -> 'top_products' = '[]'::jsonb,
    format('empty %s', r);

  BEGIN
    PERFORM public.get_ecommerce_summary('22222222-2222-4222-8222-222222222222', '2026-12-01', '2026-12-11');
    ASSERT false, 'non-owner must be refused';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;
RESET ROLE;
DO $$
BEGIN
  ASSERT NOT has_function_privilege('anon', 'public.get_ecommerce_summary(uuid, date, date)', 'EXECUTE'), 'anon may not call get_ecommerce_summary';
  ASSERT (SELECT NOT prosecdef FROM pg_proc WHERE proname = 'get_ecommerce_summary'), 'get_ecommerce_summary is SECURITY INVOKER';
END $$;
```

Append to `tests/foundation/form-ecommerce-summaries.test.mjs`. Put the three new imports at the top of the file, next to the existing ones:

```js
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('the ecommerce tab reads get_ecommerce_summary on the global date filter', () => {
  const hook = read('../../src/hooks/useEcommerceSummary.ts');
  assert.match(hook, /rpc\('get_ecommerce_summary'/);
  assert.match(hook, /queryKey: \['ecommerce-summary', siteId, filters\.from, filters\.to\]/);
  assert.match(read('../../src/components/dashboard/tabs/EcommerceTab.tsx'), /useEcommerceSummary\(selectedSiteId\)/);
});

function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : /\.(tsx?|jsx?)$/.test(n) ? [p] : [];
  });
}

test('no frontend code selects ecommerce_events rows (the capped client-side count is gone)', () => {
  const src = fileURLToPath(new URL('../../src', import.meta.url));
  const hits = walk(src).filter((f) => !f.includes('integrations') && /from\(['"]ecommerce_events['"]\)/.test(readFileSync(f, 'utf8')));
  assert.deepEqual(hits, []);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test tests/foundation/form-ecommerce-summaries.test.mjs`
Expected: FAIL.
- The PostgreSQL test fails with `ENOENT` for `20261218000005_ecommerce_summary.sql`.
- The static tests fail on the missing hook file and on `EcommerceTab.tsx`, which still contains `from('ecommerce_events')`.

- [ ] **Step 3: Write the migration**

`supabase/migrations/20261218000005_ecommerce_summary.sql`:

```sql
-- Ecommerce tab totals counted in the database. Replaces the client-side count, which PostgREST capped at 1000 rows.
-- SECURITY INVOKER: the SELECT policy on ecommerce_events applies; the owner check gives a clear error for other sites.
-- Product revenue = the purchase row's revenue on its product_id (first item), the rule the client code used.
-- Spec: docs/superpowers/specs/2026-11-29-funnel-engine-design.md §5.
CREATE INDEX IF NOT EXISTS idx_ecommerce_events_site_created ON public.ecommerce_events (site_id, created_at);

CREATE OR REPLACE FUNCTION public.get_ecommerce_summary(p_site_id uuid, p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_start timestamptz;
  v_end timestamptz;
  v_views bigint;
  v_carts bigint;
  v_checkouts bigint;
  v_purchases bigint;
  v_revenue numeric;
  v_top jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = p_site_id AND user_id = auth.uid()) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from + 1 > 366 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;
  v_start := p_from::timestamp AT TIME ZONE 'UTC';
  v_end := (p_to + 1)::timestamp AT TIME ZONE 'UTC';

  SELECT count(*) FILTER (WHERE event_type = 'view_item'),
         count(*) FILTER (WHERE event_type = 'add_to_cart'),
         count(*) FILTER (WHERE event_type = 'begin_checkout'),
         count(*) FILTER (WHERE event_type = 'purchase'),
         coalesce(sum(revenue) FILTER (WHERE event_type = 'purchase'), 0)
    INTO v_views, v_carts, v_checkouts, v_purchases, v_revenue
    FROM public.ecommerce_events
   WHERE site_id = p_site_id AND consent_granted AND created_at >= v_start AND created_at < v_end;

  SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.revenue DESC, t.views DESC, t.id), '[]'::jsonb) INTO v_top
    FROM (SELECT product_id AS id, max(product_name) AS name, max(product_category) AS category,
                 count(*) FILTER (WHERE event_type = 'view_item') AS views,
                 count(*) FILTER (WHERE event_type = 'add_to_cart') AS add_to_carts,
                 count(*) FILTER (WHERE event_type = 'purchase') AS purchases,
                 coalesce(sum(revenue) FILTER (WHERE event_type = 'purchase'), 0) AS revenue
            FROM public.ecommerce_events
           WHERE site_id = p_site_id AND consent_granted AND created_at >= v_start AND created_at < v_end
             AND product_id IS NOT NULL
           GROUP BY product_id
           ORDER BY 7 DESC, 4 DESC, 1
           LIMIT 10) t;

  RETURN jsonb_build_object(
    'from', p_from, 'to', p_to,
    'product_views', v_views, 'add_to_carts', v_carts, 'checkouts', v_checkouts,
    'purchases', v_purchases, 'revenue', v_revenue,
    'avg_order_value', CASE WHEN v_purchases = 0 THEN 0 ELSE round(v_revenue / v_purchases, 2) END,
    'conversion_rate', CASE WHEN v_views = 0 THEN 0 ELSE round(v_purchases * 100.0 / v_views, 2) END,
    'top_products', v_top);
END $$;

REVOKE ALL ON FUNCTION public.get_ecommerce_summary(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_ecommerce_summary(uuid, date, date) TO authenticated;
```

In `ORDER BY 7 DESC, 4 DESC, 1` the ordinals are revenue, views and id, the same order as the outer `jsonb_agg`.

- [ ] **Step 4: Run the SQL test**

Run: `node --test --test-name-pattern=PostgreSQL tests/foundation/form-ecommerce-summaries.test.mjs`
Expected: PASS. The fixture's 2700+ rows prove the count goes past the old 1000-row cap.

- [ ] **Step 5: Write the hook**

`src/hooks/useEcommerceSummary.ts`:

```ts
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useDashboardFilters } from '@/contexts/DashboardFiltersContext';

export type EcommerceSummary = {
  metrics: {
    totalRevenue: number;
    totalPurchases: number;
    avgOrderValue: number;
    /** Purchases / product views, in percent (2 decimals). */
    conversionRate: number;
    productViews: number;
    addToCarts: number;
    checkouts: number;
  };
  topProducts: {
    id: string;
    name: string | null;
    category: string | null;
    views: number;
    addToCarts: number;
    purchases: number;
    revenue: number;
  }[];
};

/** Ecommerce totals for the global date filter, counted in the database (get_ecommerce_summary): no 1000-row cap. */
export function useEcommerceSummary(siteId: string | null) {
  const { filters } = useDashboardFilters();
  return useQuery({
    queryKey: ['ecommerce-summary', siteId, filters.from, filters.to],
    queryFn: async (): Promise<EcommerceSummary> => {
      // Newer than the generated types; cast at the boundary.
      const { data, error } = await (supabase as any).rpc('get_ecommerce_summary', {
        p_site_id: siteId, p_from: filters.from, p_to: filters.to,
      });
      if (error) throw error;
      const r = data ?? {};
      return {
        metrics: {
          totalRevenue: Number(r.revenue ?? 0),
          totalPurchases: Number(r.purchases ?? 0),
          avgOrderValue: Number(r.avg_order_value ?? 0),
          conversionRate: Number(r.conversion_rate ?? 0),
          productViews: Number(r.product_views ?? 0),
          addToCarts: Number(r.add_to_carts ?? 0),
          checkouts: Number(r.checkouts ?? 0),
        },
        topProducts: (r.top_products ?? []).map((p: any) => ({
          id: String(p.id),
          name: p.name ?? null,
          category: p.category ?? null,
          views: Number(p.views ?? 0),
          addToCarts: Number(p.add_to_carts ?? 0),
          purchases: Number(p.purchases ?? 0),
          revenue: Number(p.revenue ?? 0),
        })),
      };
    },
    enabled: !!siteId,
  });
}
```

- [ ] **Step 6: Use it in `EcommerceTab.tsx`**

Replace lines 1–82 (the imports and the whole `useQuery` block, up to and including `  });`) with:

```tsx
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DollarSign, ShoppingCart, TrendingUp, Users } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { useEcommerceSummary } from "@/hooks/useEcommerceSummary";

interface EcommerceTabProps {
  selectedSiteId: string | null;
}

export const EcommerceTab = ({ selectedSiteId }: EcommerceTabProps) => {
  // Counted in the database: the old browser count stopped at PostgREST's 1000-row limit.
  const { data: ecommerceData, isLoading } = useEcommerceSummary(selectedSiteId);
```

The rest of the component stays as it is. It reads `ecommerceData?.metrics.*` and `ecommerceData?.topProducts` (`id`, `name`, `category`, `revenue`, `purchases`, `views`), and the hook returns them under the same names. `recentTransactions` was never rendered, so it is gone. If `tsc` reports a use of it, delete that use.

- [ ] **Step 7: Run the tests and the type check**

Run: `node --test tests/foundation/form-ecommerce-summaries.test.mjs`
Expected: PASS for every test in the file.

Run: `npx tsc --noEmit -p tsconfig.app.json`
Expected: no errors in `EcommerceTab.tsx` or `useEcommerceSummary.ts`.

- [ ] **Step 8: Commit**

```bash
git add supabase/migrations/20261218000005_ecommerce_summary.sql src/hooks/useEcommerceSummary.ts \
  src/components/dashboard/tabs/EcommerceTab.tsx \
  tests/foundation/form-ecommerce-summaries.sql tests/foundation/form-ecommerce-summaries.test.mjs
git commit -m "feat(ecommerce): count the ecommerce tab in get_ecommerce_summary (no 1000-row cap)"
```

---

### Task 10: Funnels tab

**Files:**
- Create: `src/lib/funnelSteps.ts`. Pure functions with no `@/` imports, so node tests can import them.
- Create: `src/hooks/useFunnels.ts`, `src/hooks/useFunnelReport.ts`, `src/hooks/useFunnelExplore.ts`
- Create: `src/components/dashboard/funnels/FunnelStepEditor.tsx`, `src/components/dashboard/funnels/FunnelChart.tsx`
- Create: `src/components/dashboard/tabs/FunnelsTab.tsx`
- Modify: `src/components/dashboard/nav/navSections.ts`. In the `conversions` section, after `{ value: 'conversion-goals', label: 'Goals' }`, add `{ value: 'funnels', label: 'Funnels' }`.
- Modify: `src/components/dashboard/DashboardTabs.tsx`:
  - The lazy import.
  - `'funnels'` in `DATE_AWARE`.
  - A `FILTER_NOTES` entry.
  - The `TabsContent`.
- Test: `tests/foundation/funnels-ui.test.mjs` (new)

**Interfaces:**
- Consumes:
  - From Task 2:
    - `funnels` RLS (`"Users can manage their site funnels"`, FOR ALL, owner's sites).
    - CHECK `funnels_steps_valid`.
    - The `steps_version`/`backfill_pending` trigger.
    - `get_funnel_report(p_site_id, p_funnel_id, p_from, p_to)`.
    - `explore_funnel(p_site_id, p_steps, p_from, p_to)` (≤ 31 days, `22023` otherwise).
    - The report JSON:
      - `steps[{index, name, visits, conversion_from_previous, conversion_from_first, drop_off}]`, with fractions 0–1 and `null` on step 1.
      - `page_scope_visits`.
      - `coverage` (`{kind:'exact', consented_visits, all_visits, rate}` | `{kind:'estimate', answers, rate}` | `null`).
      - `backfill_pending`.
      - `exploration`.
  - `useDashboardFilters()` → `filters.from` and `filters.to` (`YYYY-MM-DD`).
- Produces (`src/lib/funnelSteps.ts`):
  - **Types:**
    - `FunnelMatch = { event_name?: string; page_path?: string; path_match?: 'exact' | 'prefix'; props?: Record<string, string | number | boolean> }`.
    - `FunnelStep = { name: string; match: FunnelMatch }`.
    - `FunnelReport` (the JSON above).
  - `validateSteps(steps: FunnelStep[]): string | null`. Returns the first problem as a sentence, or `null`. It uses the same rules as `funnel_steps_valid`.
  - `newStep(): FunnelStep`.
  - `exploreRange(from: string, to: string): { from: string; to: string; clipped: boolean }`. Keeps the last 31 days of the range.
  - `coverageText(c: FunnelReport['coverage']): string | null`. Always contains the word "estimate" for `kind: 'estimate'`.
  - `pageScopeText(n: number): string | null`. Returns `null` when `n` is 0.
  - `percent(x: number | null): string`.
  - The constants `FUNNEL_COPY`.

Hidden-data rule: the frontend reads funnels only through `get_funnel_report` and `explore_funnel`, and saves definitions through the `funnels` table, whose RLS allows it. It never reads `session_events` or `funnel_daily` directly. Task 11's boundary test enforces this.

- [ ] **Step 1: Write the failing test**

`tests/foundation/funnels-ui.test.mjs`:

```js
// tests/foundation/funnels-ui.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  validateSteps, newStep, exploreRange, coverageText, pageScopeText, percent, FUNNEL_COPY,
} from '../../src/lib/funnelSteps.ts';
import { NAV_SECTIONS } from '../../src/components/dashboard/nav/navSections.ts';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const step = (name, match) => ({ name, match });

test('validateSteps mirrors funnel_steps_valid', () => {
  const ok = [step('Product', { page_path: '/products', path_match: 'prefix' }), step('Cart', { event_name: 'add_to_cart' })];
  assert.equal(validateSteps(ok), null);
  assert.match(validateSteps([ok[0]]), /2–10 steps/);
  assert.match(validateSteps(Array.from({ length: 11 }, () => ok[1])), /2–10 steps/);
  assert.match(validateSteps([ok[0], step(' ', { event_name: 'x' })]), /name/);
  assert.match(validateSteps([ok[0], step('A', {})]), /event or a page/);
  assert.match(validateSteps([ok[0], step('A', { event_name: 'Add To Cart' })]), /event name/);
  assert.match(validateSteps([ok[0], step('A', { page_path: 'products' })]), /start with \//);
  assert.match(validateSteps([ok[0], step('A', { event_name: 'x', props: { 'Bad-Key': 'v' } })]), /property name/);
  assert.match(validateSteps([ok[0], step('A', { event_name: 'x', props: { color: {} } })]), /text, a number or true\/false/);
  assert.equal(validateSteps([ok[0], step('A', { event_name: 'x', props: { item_category: 'shoes', price: 10, sale: true } })]), null);
  assert.deepEqual(newStep(), { name: '', match: { event_name: 'page_view', path_match: 'exact' } });
});

test('exploreRange keeps the last 31 days', () => {
  assert.deepEqual(exploreRange('2026-12-01', '2026-12-10'), { from: '2026-12-01', to: '2026-12-10', clipped: false });
  assert.deepEqual(exploreRange('2026-10-01', '2026-12-10'), { from: '2026-11-10', to: '2026-12-10', clipped: true });
  assert.deepEqual(exploreRange('2026-11-10', '2026-12-10'), { from: '2026-11-10', to: '2026-12-10', clipped: false }, '31 days inclusive');
});

test('coverage and page-scope copy', () => {
  assert.equal(coverageText(null), null);
  assert.match(coverageText({ kind: 'exact', consented_visits: 10, all_visits: 40, rate: 0.25 }), /25%.*10 of 40 visits/);
  assert.doesNotMatch(coverageText({ kind: 'exact', consented_visits: 10, all_visits: 40, rate: 0.25 }), /estimate/);
  assert.match(coverageText({ kind: 'estimate', answers: 4, rate: 0.75 }), /estimate/);
  assert.match(coverageText({ kind: 'estimate', answers: 4, rate: 0.75 }), /75%/);
  assert.equal(pageScopeText(0), null);
  assert.equal(pageScopeText(3), '3 visits were measured per page view and are not included.');
  assert.equal(pageScopeText(1), '1 visit was measured per page view and is not included.');
  assert.equal(percent(null), '–');
  assert.equal(percent(0.1234), '12.3%');
  assert.match(FUNNEL_COPY.subtitle, /visits with consent/);
  assert.match(FUNNEL_COPY.subtitle, /within the same visit/);
});

test('Funnels is in the Conversions menu, date-aware, and rendered', () => {
  const conv = NAV_SECTIONS.find((s) => s.id === 'conversions').items.map((i) => i.value);
  assert.ok(conv.includes('funnels'));
  const tabs = read('../../src/components/dashboard/DashboardTabs.tsx');
  assert.match(tabs.match(/DATE_AWARE = new Set\(\[([\s\S]*?)\]\)/)[1], /'funnels'/);
  assert.match(tabs, /TabsContent value="funnels"/);
  assert.match(tabs, /<FunnelsTab siteId=\{selectedSite\.id\} \/>/);
});

test('the tab has empty, loading, no-data, page-scope and estimate states', () => {
  const tab = read('../../src/components/dashboard/tabs/FunnelsTab.tsx');
  assert.match(tab, /FUNNEL_COPY\.empty/, 'empty state: no funnels');
  assert.match(tab, /FUNNEL_COPY\.noData/, 'no consented visits in the range');
  assert.match(tab, /<Skeleton/, 'loading state');
  assert.match(tab, /pageScopeText\(report\.page_scope_visits\)/);
  assert.match(tab, /coverageText\(report\.coverage\)/);
  assert.match(tab, /FUNNEL_COPY\.backfill/);
  assert.match(tab, /FUNNEL_COPY\.subtitle/);
  const lib = read('../../src/lib/funnelSteps.ts');
  for (const key of ['empty', 'noData', 'backfill', 'subtitle', 'prefixHint', 'exploreClipped']) assert.match(lib, new RegExp(`${key}:`));
  const editor = read('../../src/components/dashboard/funnels/FunnelStepEditor.tsx');
  assert.match(editor, /FUNNEL_COPY\.prefixHint/, 'hint about :id paths');
});

test('hooks: report and exploration through RPCs, saves through the funnels table', () => {
  assert.match(read('../../src/hooks/useFunnelReport.ts'), /rpc\('get_funnel_report'/);
  assert.match(read('../../src/hooks/useFunnelReport.ts'), /queryKey: \['funnel-report', siteId, funnelId, from, to\]/);
  assert.match(read('../../src/hooks/useFunnelExplore.ts'), /rpc\('explore_funnel'/);
  const f = read('../../src/hooks/useFunnels.ts');
  assert.match(f, /from\('funnels'\)/);
  assert.match(f, /\.eq\('is_active', true\)/);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test tests/foundation/funnels-ui.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `src/lib/funnelSteps.ts`.

- [ ] **Step 3: Write `src/lib/funnelSteps.ts`**

```ts
// Funnel step definitions on the client: validation mirrors public.funnel_steps_valid (migration 20261218000002),
// so the editor explains a problem before the CHECK constraint refuses the save. Plus the tab's copy.
// No '@/' imports: tests/foundation/funnels-ui.test.mjs imports this file directly.

export type FunnelMatch = {
  event_name?: string;
  page_path?: string;
  path_match?: 'exact' | 'prefix';
  props?: Record<string, string | number | boolean>;
};
export type FunnelStep = { name: string; match: FunnelMatch };

export type FunnelCoverage =
  | { kind: 'exact'; consented_visits: number; all_visits: number; rate: number }
  | { kind: 'estimate'; answers: number; rate: number }
  | null;

export type FunnelReportStep = {
  index: number;
  name: string;
  visits: number;
  /** Fraction 0–1; null on step 1. */
  conversion_from_previous: number | null;
  conversion_from_first: number;
  /** Visits lost since the previous step; null on step 1. */
  drop_off: number | null;
};

export type FunnelReport = {
  funnel_id: string | null;
  name: string | null;
  from: string;
  to: string;
  steps: FunnelReportStep[];
  page_scope_visits: number;
  coverage: FunnelCoverage;
  backfill_pending: boolean;
  exploration: boolean;
};

const KEY_RE = /^[a-z0-9_]{1,40}$/;
export const MAX_EXPLORE_DAYS = 31;

export const FUNNEL_COPY = {
  subtitle: 'Of the visits with consent that did step 1, how many went on to each next step within the same visit.',
  empty: 'No funnels yet. Add the steps a visitor takes, for example a product page, add to cart and purchase.',
  noData: 'No visits with consent reached step 1 in this period.',
  backfill: 'This funnel is new or was just edited. Earlier days are filled in tonight; today and yesterday are already counted.',
  prefixHint: 'Paths with IDs or emails are stored with :id in their place (for example /order/:id). Use "starts with" to match them.',
  exploreClipped: 'Exploration covers at most 31 days, so it shows the last 31 days of the selected period.',
} as const;

export function newStep(): FunnelStep {
  return { name: '', match: { event_name: 'page_view', path_match: 'exact' } };
}

/** The first problem with the steps as a sentence, or null when funnel_steps_valid would accept them. */
export function validateSteps(steps: FunnelStep[]): string | null {
  if (!Array.isArray(steps) || steps.length < 2 || steps.length > 10) return 'A funnel needs 2–10 steps.';
  for (const [i, s] of steps.entries()) {
    const n = i + 1;
    const name = typeof s?.name === 'string' ? s.name.trim() : '';
    if (name.length < 1 || name.length > 80) return `Step ${n} needs a name (up to 80 characters).`;
    const m = s.match ?? {};
    if (m.event_name === undefined && m.page_path === undefined) return `Step ${n} needs an event or a page.`;
    if (m.event_name !== undefined && !KEY_RE.test(m.event_name)) {
      return `Step ${n}: the event name may only use a–z, 0–9 and _ (up to 40 characters).`;
    }
    if (m.page_path !== undefined && (!m.page_path.startsWith('/') || m.page_path.length > 512)) {
      return `Step ${n}: the page path must start with / (up to 512 characters).`;
    }
    if (m.path_match !== undefined && m.path_match !== 'exact' && m.path_match !== 'prefix') {
      return `Step ${n}: the page match must be "is" or "starts with".`;
    }
    for (const [k, v] of Object.entries(m.props ?? {})) {
      if (!KEY_RE.test(k)) return `Step ${n}: the property name "${k}" may only use a–z, 0–9 and _.`;
      if (!['string', 'number', 'boolean'].includes(typeof v)) {
        return `Step ${n}: the value of "${k}" must be text, a number or true/false.`;
      }
    }
  }
  return null;
}

const DAY = 86_400_000;
const toDay = (d: string) => Date.parse(`${d}T00:00:00Z`);
const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** explore_funnel accepts at most 31 days: keep the last 31 days of the selected range. */
export function exploreRange(from: string, to: string): { from: string; to: string; clipped: boolean } {
  const days = (toDay(to) - toDay(from)) / DAY + 1;
  if (days <= MAX_EXPLORE_DAYS) return { from, to, clipped: false };
  return { from: fmt(toDay(to) - (MAX_EXPLORE_DAYS - 1) * DAY), to, clipped: true };
}

export function percent(x: number | null): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return '–';
  return `${(x * 100).toFixed(1)}%`;
}

/** How much of the traffic the funnel sees. The acceptance-rate fallback is always labelled "estimate". */
export function coverageText(c: FunnelCoverage): string | null {
  if (!c) return null;
  if (c.kind === 'exact') {
    return `Covers ${Math.round(c.rate * 100)}% of all visits (${c.consented_visits} of ${c.all_visits} visits had consent).`;
  }
  return `Covers about ${Math.round(c.rate * 100)}% of visits (estimate from the banner's acceptance rate, ${c.answers} answers).`;
}

export function pageScopeText(n: number): string | null {
  if (!n) return null;
  return n === 1
    ? '1 visit was measured per page view and is not included.'
    : `${n} visits were measured per page view and are not included.`;
}
```

- [ ] **Step 4: Run the pure-function tests**

Run: `node --test --test-name-pattern="validateSteps|exploreRange|coverage" tests/foundation/funnels-ui.test.mjs`
Expected: PASS (3 tests).

- [ ] **Step 5: Write the hooks**

`src/hooks/useFunnels.ts`:

```ts
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { FunnelStep } from '@/lib/funnelSteps';

export type SavedFunnel = { id: string; funnel_name: string; steps: FunnelStep[]; backfill_pending: boolean };

/** Saved funnels for a site. RLS on funnels limits rows to the owner's sites. */
export function useFunnels(siteId: string | null) {
  const qc = useQueryClient();
  const key = ['funnels', siteId];

  const list = useQuery({
    queryKey: key,
    queryFn: async (): Promise<SavedFunnel[]> => {
      // steps_version/backfill_pending are newer than the generated types; cast at the boundary.
      const { data, error } = await (supabase as any)
        .from('funnels')
        .select('id, funnel_name, steps, backfill_pending')
        .eq('site_id', siteId)
        .eq('is_active', true)
        .order('created_at', { ascending: true });
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!siteId,
  });

  const save = useMutation({
    mutationFn: async (f: { id?: string; funnel_name: string; steps: FunnelStep[] }) => {
      const row = { site_id: siteId, funnel_name: f.funnel_name.trim(), steps: f.steps, is_active: true };
      const q = f.id
        ? (supabase as any).from('funnels').update(row).eq('id', f.id).select('id').single()
        : (supabase as any).from('funnels').insert(row).select('id').single();
      const { data, error } = await q;
      if (error) throw error;
      return data.id as string;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: key });
      qc.invalidateQueries({ queryKey: ['funnel-report', siteId] });
    },
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      // ON DELETE CASCADE removes the funnel's funnel_daily rows.
      const { error } = await (supabase as any).from('funnels').delete().eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });

  return { ...list, save, remove };
}
```

Task 2 declares `funnel_daily.funnel_id … REFERENCES public.funnels(id) ON DELETE CASCADE`, so a delete needs no client access to `funnel_daily`.

`src/hooks/useFunnelReport.ts`:

```ts
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useDashboardFilters } from '@/contexts/DashboardFiltersContext';
import type { FunnelReport } from '@/lib/funnelSteps';

/** A saved funnel's report for the global date range, read from funnel_daily by get_funnel_report. */
export function useFunnelReport(siteId: string | null, funnelId: string | null) {
  const { filters } = useDashboardFilters();
  const { from, to } = filters;
  return useQuery({
    queryKey: ['funnel-report', siteId, funnelId, from, to],
    queryFn: async (): Promise<FunnelReport> => {
      const { data, error } = await (supabase as any).rpc('get_funnel_report', {
        p_site_id: siteId, p_funnel_id: funnelId, p_from: from, p_to: to,
      });
      if (error) throw error;
      return data as FunnelReport;
    },
    enabled: !!siteId && !!funnelId,
  });
}
```

`src/hooks/useFunnelExplore.ts`:

```ts
import { useMutation } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { exploreRange, type FunnelReport, type FunnelStep } from '@/lib/funnelSteps';

/** Runs an unsaved definition against raw session events (explore_funnel, at most 31 days, statement timeout). */
export function useFunnelExplore(siteId: string | null) {
  return useMutation({
    mutationFn: async (v: { steps: FunnelStep[]; from: string; to: string }) => {
      const range = exploreRange(v.from, v.to);
      const { data, error } = await (supabase as any).rpc('explore_funnel', {
        p_site_id: siteId, p_steps: v.steps, p_from: range.from, p_to: range.to,
      });
      if (error) throw error;
      return { report: data as FunnelReport, clipped: range.clipped };
    },
  });
}
```

- [ ] **Step 6: Write the chart and the step editor**

`src/components/dashboard/funnels/FunnelChart.tsx`:

```tsx
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { percent, type FunnelReportStep } from '@/lib/funnelSteps';

/** Visits per step, with conversion from the previous step and drop-off under each bar. */
export function FunnelChart({ steps }: { steps: FunnelReportStep[] }) {
  const rows = steps.map((s) => ({ ...s, label: `${s.index}. ${s.name}` }));
  return (
    <div className="space-y-4">
      <div className="h-72">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} margin={{ top: 8, right: 8, bottom: 8, left: 0 }}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="label" tick={{ fontSize: 12 }} interval={0} />
            <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
            <Tooltip
              formatter={(v: number) => [v, 'Visits']}
              labelFormatter={(l: string) => l}
            />
            <Bar dataKey="visits" fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <table className="w-full text-sm">
        <thead className="text-muted-foreground">
          <tr>
            <th className="text-left font-normal py-1">Step</th>
            <th className="text-right font-normal">Visits</th>
            <th className="text-right font-normal">From previous</th>
            <th className="text-right font-normal">From step 1</th>
            <th className="text-right font-normal">Drop-off</th>
          </tr>
        </thead>
        <tbody>
          {steps.map((s) => (
            <tr key={s.index} className="border-t">
              <td className="py-1">{s.index}. {s.name}</td>
              <td className="text-right">{s.visits}</td>
              <td className="text-right">{percent(s.conversion_from_previous)}</td>
              <td className="text-right">{percent(s.conversion_from_first)}</td>
              <td className="text-right">{s.drop_off ?? '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
```

`src/components/dashboard/funnels/FunnelStepEditor.tsx`:

```tsx
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { FUNNEL_COPY, newStep, type FunnelStep } from '@/lib/funnelSteps';

type Props = { steps: FunnelStep[]; onChange: (steps: FunnelStep[]) => void };

// Props are edited as one "key=value" per line; numbers and true/false keep their type.
function propsToText(p: FunnelStep['match']['props']): string {
  return Object.entries(p ?? {}).map(([k, v]) => `${k}=${v}`).join('\n');
}
function textToProps(t: string): FunnelStep['match']['props'] {
  const out: Record<string, string | number | boolean> = {};
  for (const line of t.split('\n')) {
    const i = line.indexOf('=');
    if (i < 1) continue;
    const k = line.slice(0, i).trim();
    const raw = line.slice(i + 1).trim();
    out[k] = raw === 'true' ? true : raw === 'false' ? false : raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : raw;
  }
  return Object.keys(out).length ? out : undefined;
}

export function FunnelStepEditor({ steps, onChange }: Props) {
  const set = (i: number, s: FunnelStep) => onChange(steps.map((x, j) => (j === i ? s : x)));
  const move = (i: number, d: -1 | 1) => {
    const next = [...steps];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    onChange(next);
  };
  const setMatch = (i: number, patch: Partial<FunnelStep['match']>) => {
    const match = { ...steps[i].match, ...patch };
    // An empty field means "any": drop the key so funnel_step_match ignores it.
    for (const k of ['event_name', 'page_path', 'props'] as const) {
      if (match[k] === '' || match[k] === undefined) delete match[k];
    }
    set(i, { ...steps[i], match });
  };

  return (
    <div className="space-y-4">
      {steps.map((s, i) => (
        <div key={i} className="rounded-md border p-3 space-y-3">
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground w-6">{i + 1}.</span>
            <Input aria-label={`Step ${i + 1} name`} placeholder="Step name" value={s.name}
              onChange={(e) => set(i, { ...s, name: e.target.value })} />
            <Button variant="ghost" size="icon" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up"><ArrowUp className="h-4 w-4" /></Button>
            <Button variant="ghost" size="icon" disabled={i === steps.length - 1} onClick={() => move(i, 1)} aria-label="Move down"><ArrowDown className="h-4 w-4" /></Button>
            <Button variant="ghost" size="icon" disabled={steps.length <= 2} onClick={() => onChange(steps.filter((_, j) => j !== i))} aria-label="Remove step"><Trash2 className="h-4 w-4" /></Button>
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            <div className="space-y-1">
              <Label>Event</Label>
              <Input placeholder="page_view, add_to_cart …" value={s.match.event_name ?? ''}
                onChange={(e) => setMatch(i, { event_name: e.target.value.trim() })} />
            </div>
            <div className="space-y-1">
              <Label>Page</Label>
              <div className="flex gap-2">
                <Select value={s.match.path_match ?? 'exact'} onValueChange={(v) => setMatch(i, { path_match: v as 'exact' | 'prefix' })}>
                  <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="exact">is</SelectItem>
                    <SelectItem value="prefix">starts with</SelectItem>
                  </SelectContent>
                </Select>
                <Input placeholder="/checkout" value={s.match.page_path ?? ''}
                  onChange={(e) => setMatch(i, { page_path: e.target.value.trim() })} />
              </div>
            </div>
            <div className="space-y-1">
              <Label>Properties (key=value per line)</Label>
              <textarea className="w-full rounded-md border bg-background px-3 py-2 text-sm" rows={2}
                placeholder="item_category=shoes" defaultValue={propsToText(s.match.props)}
                onBlur={(e) => setMatch(i, { props: textToProps(e.target.value) })} />
            </div>
          </div>
        </div>
      ))}
      <p className="text-xs text-muted-foreground">{FUNNEL_COPY.prefixHint}</p>
      <Button variant="outline" size="sm" disabled={steps.length >= 10} onClick={() => onChange([...steps, newStep()])}>
        <Plus className="h-4 w-4 mr-1" /> Add step
      </Button>
    </div>
  );
}
```

- [ ] **Step 7: Write `FunnelsTab.tsx`**

`src/components/dashboard/tabs/FunnelsTab.tsx`:

```tsx
import { useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useDashboardFilters } from '@/contexts/DashboardFiltersContext';
import { useFunnels, type SavedFunnel } from '@/hooks/useFunnels';
import { useFunnelReport } from '@/hooks/useFunnelReport';
import { useFunnelExplore } from '@/hooks/useFunnelExplore';
import { FunnelChart } from '../funnels/FunnelChart';
import { FunnelStepEditor } from '../funnels/FunnelStepEditor';
import {
  FUNNEL_COPY, coverageText, newStep, pageScopeText, validateSteps, type FunnelReport, type FunnelStep,
} from '@/lib/funnelSteps';

type Draft = { id?: string; funnel_name: string; steps: FunnelStep[] };

function ReportView({ report, clipped }: { report: FunnelReport; clipped?: boolean }) {
  const pageScope = pageScopeText(report.page_scope_visits);
  const coverage = coverageText(report.coverage);
  const reachedStep1 = (report.steps[0]?.visits ?? 0) > 0;
  return (
    <div className="space-y-3">
      {report.backfill_pending && <Alert><AlertDescription>{FUNNEL_COPY.backfill}</AlertDescription></Alert>}
      {clipped && <Alert><AlertDescription>{FUNNEL_COPY.exploreClipped}</AlertDescription></Alert>}
      {reachedStep1 ? <FunnelChart steps={report.steps} /> : <p className="text-sm text-muted-foreground">{FUNNEL_COPY.noData}</p>}
      {coverage && <p className="text-xs text-muted-foreground">{coverage}</p>}
      {pageScope && <p className="text-xs text-muted-foreground">{pageScope}</p>}
    </div>
  );
}

export function FunnelsTab({ siteId }: { siteId: string }) {
  const { filters } = useDashboardFilters();
  const funnels = useFunnels(siteId);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const report = useFunnelReport(siteId, draft ? null : selected);
  const explore = useFunnelExplore(siteId);

  // Site switch: drop the selection and any open draft (same pattern as the other tabs).
  useEffect(() => { setSelected(null); setDraft(null); explore.reset(); }, [siteId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!selected && funnels.data?.length) setSelected(funnels.data[0].id);
  }, [funnels.data, selected]);

  const problem = draft ? validateSteps(draft.steps) : null;
  const nameMissing = draft ? draft.funnel_name.trim() === '' : false;

  const startNew = () => { explore.reset(); setDraft({ funnel_name: '', steps: [newStep(), newStep()] }); };
  const startEdit = (f: SavedFunnel) => { explore.reset(); setDraft({ id: f.id, funnel_name: f.funnel_name, steps: f.steps }); };
  const saveDraft = async () => {
    if (!draft || problem || nameMissing) return;
    const id = await funnels.save.mutateAsync(draft);
    setDraft(null);
    setSelected(id);
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div>
            <CardTitle>Funnels</CardTitle>
            <CardDescription>{FUNNEL_COPY.subtitle}</CardDescription>
          </div>
          {!draft && <Button size="sm" onClick={startNew}>New funnel</Button>}
        </CardHeader>
        <CardContent className="space-y-4">
          {funnels.isLoading ? (
            <Skeleton className="h-24 w-full" />
          ) : !funnels.data?.length && !draft ? (
            <p className="text-sm text-muted-foreground">{FUNNEL_COPY.empty}</p>
          ) : !draft && (
            <div className="flex flex-wrap gap-2">
              {funnels.data!.map((f) => (
                <Button key={f.id} size="sm" variant={f.id === selected ? 'default' : 'outline'} onClick={() => setSelected(f.id)}>
                  {f.funnel_name}
                </Button>
              ))}
            </div>
          )}

          {draft && (
            <div className="space-y-4">
              <Input aria-label="Funnel name" placeholder="Funnel name" value={draft.funnel_name}
                onChange={(e) => setDraft({ ...draft, funnel_name: e.target.value })} />
              <FunnelStepEditor steps={draft.steps} onChange={(steps) => setDraft({ ...draft, steps })} />
              {(problem || nameMissing) && <p className="text-sm text-destructive">{problem ?? 'The funnel needs a name.'}</p>}
              {funnels.save.error && <p className="text-sm text-destructive">Could not save: {(funnels.save.error as Error).message}</p>}
              {explore.error && <p className="text-sm text-destructive">Exploration failed: {(explore.error as Error).message}</p>}
              <div className="flex gap-2">
                <Button size="sm" disabled={!!problem || nameMissing || funnels.save.isPending} onClick={saveDraft}>Save</Button>
                <Button size="sm" variant="outline" disabled={!!problem || explore.isPending}
                  onClick={() => explore.mutate({ steps: draft.steps, from: filters.from, to: filters.to })}>
                  Explore without saving
                </Button>
                <Button size="sm" variant="ghost" onClick={() => { setDraft(null); explore.reset(); }}>Cancel</Button>
                {draft.id && (
                  <Button size="sm" variant="ghost" className="ml-auto text-destructive"
                    onClick={async () => { await funnels.remove.mutateAsync(draft.id!); setDraft(null); setSelected(null); }}>
                    Delete funnel
                  </Button>
                )}
              </div>
              {explore.isPending && <Skeleton className="h-72 w-full" />}
              {explore.data && <ReportView report={explore.data.report} clipped={explore.data.clipped} />}
            </div>
          )}
        </CardContent>
      </Card>

      {!draft && selected && (
        <Card>
          <CardHeader className="flex flex-row items-start justify-between gap-4">
            <CardTitle>{funnels.data?.find((f) => f.id === selected)?.funnel_name}</CardTitle>
            <Button size="sm" variant="outline"
              onClick={() => { const f = funnels.data?.find((x) => x.id === selected); if (f) startEdit(f); }}>
              Edit
            </Button>
          </CardHeader>
          <CardContent>
            {report.isLoading ? (
              <Skeleton className="h-72 w-full" />
            ) : report.error ? (
              <p className="text-sm text-destructive">Could not load the funnel: {(report.error as Error).message}</p>
            ) : report.data && <ReportView report={report.data} />}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
```

`report` in `ReportView` is the variable the static test matches (`pageScopeText(report.page_scope_visits)`, `coverageText(report.coverage)`). Keep those names.

- [ ] **Step 8: Register the tab**

In `src/components/dashboard/nav/navSections.ts`, in the `conversions` section:

```ts
  { id: 'conversions', label: 'Conversions', items: [
    { value: 'conversion-goals', label: 'Goals' },
    { value: 'funnels', label: 'Funnels' },
    { value: 'user-ltv', label: 'LTV & cohorts' },
```

In `src/components/dashboard/DashboardTabs.tsx`:

1. After the `ConversionGoalsConfig` lazy import:

```tsx
const FunnelsTab                   = lazy(() => import('./tabs/FunnelsTab').then(m => ({ default: m.FunnelsTab })));
```

2. Add `'funnels'` to the end of `DATE_AWARE`:

```tsx
  'ecommerce', 'social-media', 'kpi', 'paid-ads', 'attribution', 'funnels',
```

3. Add to `FILTER_NOTES`:

```tsx
  funnels: { partial: 'Funnels use the date range only: a funnel follows whole visits, so URL and segment filters would cut visits in two.' },
```

4. Next to the `conversion-goals` `TabsContent` (search `value="conversion-goals"`), add:

```tsx
      <TabsContent value="funnels" className="space-y-6">
        <TabErrorBoundary tabName="Funnels">
          <FunnelsTab siteId={selectedSite.id} />
        </TabErrorBoundary>
      </TabsContent>
```

The outer `<Suspense>` around all tab contents (line ~146) covers the lazy import.

- [ ] **Step 9: Run the tests and the type check**

Run: `node --test tests/foundation/funnels-ui.test.mjs tests/foundation/nav-sections.test.mjs`
Expected: PASS. `nav-sections` proves that the new menu entry has a `TabsContent` and is listed once.

Run: `npx tsc --noEmit -p tsconfig.app.json`
Expected: no errors in the new files.

- [ ] **Step 10: Check it in the browser**

Run: `npm run dev`. Open `http://localhost:8080/dashboard?tab=funnels` on a test site, after Task 2's migration has been pushed to a Supabase branch, or against a project where it exists. Check:
- With no funnels, the empty text shows.
- Create a 2-step funnel (`page_view` on `/` → `page_view` starting with `/`). It saves, the report card shows the "filled in tonight" alert, and today's numbers appear after the next hourly job.
- "Explore without saving" with a 60-day global range shows the 31-day note.
- A step with no event and no page disables Save and names the step.
- Switching site clears the selection.

Note anything that does not match in the PR description. Do not deploy the dist: release gate F (Task 13) applies.

- [ ] **Step 11: Commit**

```bash
git add src/lib/funnelSteps.ts src/hooks/useFunnels.ts src/hooks/useFunnelReport.ts src/hooks/useFunnelExplore.ts \
  src/components/dashboard/funnels src/components/dashboard/tabs/FunnelsTab.tsx \
  src/components/dashboard/nav/navSections.ts src/components/dashboard/DashboardTabs.tsx tests/foundation/funnels-ui.test.mjs
git commit -m "feat(funnels): Funnels tab with saved funnels, step editor and exploration"
```

---

### Task 11: MCP on `funnel_report_core`, funnel-analyzer removed, boundary test

**Files:**
- Create: `supabase/functions/_shared/mcp-funnels.ts`
- Modify: `supabase/functions/mcp-server/index.ts`. Change these places:
  - `ToolInput` (line ~53): add `funnel_id`.
  - The `cortiq_funnel_completion` tool definition (lines ~272–282).
  - The `funnel_analytics` entry in `available_tables` (line ~451).
  - The `cortiq_funnel_completion` case (lines ~859–871).
- Delete: `supabase/functions/funnel-analyzer/` (the whole folder)
- Modify: `supabase/config.toml`. Remove the `[functions.funnel-analyzer]` block (2 lines plus the blank line after it).
- Test: `tests/foundation/funnel-boundaries.test.mjs` (new)

**Interfaces:**
- Consumes:
  - `public.funnel_report_core(p_site_id uuid, p_funnel_id uuid, p_from date, p_to date) RETURNS jsonb`. Service role only (Task 2). It raises `P0002` when the funnel is not on the site.
  - The MCP server's service-role client.
  - The site id, which the server resolved from the API key before calling `executeTool`.
- Produces:
  - `funnelCompletion(client, siteId: string, input: { since: string; until: string; funnel_id?: string }): Promise<unknown>`.
    - Without `funnel_id`, it returns `{ funnels: [{ funnel_id, name, steps }] , note }`, listing the active funnels and their step names.
    - With `funnel_id`, it returns `{ report, window: { from, to } }`.
    - `to` is the inclusive day before the exclusive `until`.
    - A funnel that is not on the site gives `{ error: 'funnel not found for this site' }`.
  - `mcpDateRange(since: string, until: string): { from: string; to: string }`.

Why a service-role RPC: the MCP server authenticates with an API key, not a user JWT, so `get_funnel_report`'s `auth.uid()` owner check would refuse it. `funnel_report_core` takes the site id the server has already resolved from the key, and its `WHERE id = p_funnel_id AND site_id = p_site_id` stops one site's key from reading another site's funnel.

- [ ] **Step 1: Write the failing test**

`tests/foundation/funnel-boundaries.test.mjs`:

```js
// tests/foundation/funnel-boundaries.test.mjs
// Funnel engine spec §4/§6C: raw session events and daily aggregates are read only through RPCs with an owner check
// (or, for MCP, the service-role core with the key's site id). funnel_analytics and funnel-analyzer are gone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mockDatabase } from './edge-harness.mjs';
import { funnelCompletion, mcpDateRange } from '../../supabase/functions/_shared/mcp-funnels.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel) => readFileSync(join(root, rel), 'utf8');
const walk = (dir) => readdirSync(join(root, dir)).flatMap((name) => {
  const rel = `${dir}/${name}`;
  return statSync(join(root, rel)).isDirectory() ? walk(rel) : [rel];
});

const SITE = '11111111-1111-4111-8111-111111111111';
const FUNNEL = 'f0000000-0000-4000-8000-000000000001';

test('no frontend code reads session_events or funnel_daily directly', () => {
  const files = walk('src').filter((f) => /\.(tsx?|jsx?)$/.test(f) && !f.startsWith('src/integrations/'));
  const hits = files.filter((f) => /from\(['"](session_events|funnel_daily)['"]\)/.test(read(f)));
  assert.deepEqual(hits, []);
});

test('no Edge Function selects session_events or funnel_daily rows', () => {
  // Writes go through record_session_event; reads through the report RPCs.
  const files = walk('supabase/functions').filter((f) => /\.(ts|js|mjs)$/.test(f));
  const hits = files.filter((f) => /from\(['"](session_events|funnel_daily)['"]\)/.test(read(f)));
  assert.deepEqual(hits, []);
});

test('MCP: funnel tool calls funnel_report_core; funnel_analytics and funnel-analyzer are gone', () => {
  const mcp = read('supabase/functions/mcp-server/index.ts');
  assert.match(mcp, /funnelCompletion\(supabase, siteId,/);
  assert.match(read('supabase/functions/_shared/mcp-funnels.ts'), /rpc\('funnel_report_core'/);
  assert.doesNotMatch(mcp, /funnel_analytics/);
  assert.ok(!existsSync(join(root, 'supabase/functions/funnel-analyzer')), 'funnel-analyzer folder deleted');
  assert.doesNotMatch(read('supabase/config.toml'), /funnel-analyzer/);
});

test('mcpDateRange: exclusive until becomes the inclusive day before', () => {
  assert.deepEqual(mcpDateRange('2026-12-01', '2026-12-11'), { from: '2026-12-01', to: '2026-12-10' });
  assert.deepEqual(mcpDateRange('2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z'), { from: '2026-12-01', to: '2026-12-01' });
});

test('funnelCompletion without funnel_id lists the active funnels of the key\'s site', async () => {
  const d = mockDatabase((op) => ({
    data: [{ id: FUNNEL, funnel_name: 'Checkout', steps: [{ name: 'Cart', match: {} }, { name: 'Paid', match: {} }] }],
    error: null,
  }));
  const r = await funnelCompletion(d.client, SITE, { since: '2026-12-01', until: '2026-12-11' });
  assert.deepEqual(r.funnels, [{ funnel_id: FUNNEL, name: 'Checkout', steps: ['Cart', 'Paid'] }]);
  assert.deepEqual(d.calls[0].filters, [['site_id', SITE], ['is_active', true]]);
});

test('funnelCompletion with funnel_id passes the key\'s site id and inclusive dates to funnel_report_core', async () => {
  const rpcCalls = [];
  const d = mockDatabase(() => ({ data: [], error: null }), async (name, args) => {
    rpcCalls.push({ name, args });
    return { data: { funnel_id: FUNNEL, steps: [] }, error: null };
  });
  const r = await funnelCompletion(d.client, SITE, { since: '2026-12-01', until: '2026-12-11', funnel_id: FUNNEL });
  assert.deepEqual(rpcCalls, [{ name: 'funnel_report_core', args: { p_site_id: SITE, p_funnel_id: FUNNEL, p_from: '2026-12-01', p_to: '2026-12-10' } }]);
  assert.deepEqual(r.window, { from: '2026-12-01', to: '2026-12-10' });
});

test('funnelCompletion: another site\'s funnel gives a not-found answer, not an exception', async () => {
  const d = mockDatabase(() => ({ data: [], error: null }), async () => ({ data: null, error: { code: 'P0002', message: 'funnel not found' } }));
  const r = await funnelCompletion(d.client, SITE, { since: '2026-12-01', until: '2026-12-11', funnel_id: FUNNEL });
  assert.deepEqual(r, { error: 'funnel not found for this site' });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test tests/foundation/funnel-boundaries.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `_shared/mcp-funnels.ts`.

- [ ] **Step 3: Write `_shared/mcp-funnels.ts`**

```ts
// MCP tool cortiq_funnel_completion. The MCP server authenticates with an API key (no user JWT), so it uses the
// service-role funnel_report_core with the site id resolved from the key. Funnel engine spec §5.

const DAY = 86_400_000;

/** MCP windows are [since, until) dates or timestamps; the report takes inclusive dates. */
export function mcpDateRange(since: string, until: string): { from: string; to: string } {
  const from = new Date(since).toISOString().slice(0, 10);
  const to = new Date(Date.parse(until) - 1).toISOString().slice(0, 10);
  return { from, to };
}

// deno-lint-ignore no-explicit-any
export async function funnelCompletion(client: any, siteId: string, input: { since: string; until: string; funnel_id?: string }) {
  if (!input.funnel_id) {
    const { data, error } = await client
      .from('funnels')
      .select('id, funnel_name, steps')
      .eq('site_id', siteId)
      .eq('is_active', true)
      .order('created_at');
    if (error) throw new Error(error.message);
    return {
      funnels: (data ?? []).map((f: { id: string; funnel_name: string; steps: { name: string }[] }) => ({
        funnel_id: f.id, name: f.funnel_name, steps: (f.steps ?? []).map((s) => s.name),
      })),
      note: 'Pass funnel_id to get visits per step, conversion and drop-off for visits with consent, within the same visit.',
    };
  }
  const { from, to } = mcpDateRange(input.since, input.until);
  if (Date.parse(to) < Date.parse(from)) return { error: 'until must be after since' };
  if ((Date.parse(to) - Date.parse(from)) / DAY > 366) return { error: 'the window may cover at most 366 days' };
  const { data, error } = await client.rpc('funnel_report_core', {
    p_site_id: siteId, p_funnel_id: input.funnel_id, p_from: from, p_to: to,
  });
  if (error?.code === 'P0002' || error?.code === '22P02') return { error: 'funnel not found for this site' };
  if (error) throw new Error(error.message);
  return { report: data, window: { from, to } };
}
```

`22P02` covers a `funnel_id` that is not a uuid. Postgres raises it on the cast, before the function body runs.

- [ ] **Step 4: Wire it into the MCP server**

In `supabase/functions/mcp-server/index.ts`:

1. Import at the top, next to the other `_shared` imports:

```ts
import { funnelCompletion } from '../_shared/mcp-funnels.ts';
```

2. Add to `interface ToolInput`:

```ts
  funnel_id?: string;
```

3. Replace the tool definition:

```ts
  {
    name: 'cortiq_funnel_completion',
    description: 'Saved funnels: visits per step, step conversion and drop-off, counted from visits with consent within the same visit. Call without funnel_id to list the saved funnels and their steps, then with funnel_id for the report. Also returns measurement coverage and how many visits were measured per page view and are not included.',
    inputSchema: {
      type: 'object',
      properties: {
        since: { type: 'string' },
        until: { type: 'string' },
        funnel_id: { type: 'string', description: 'A funnel id from the list (omit to list funnels)' },
      },
    },
  },
```

4. Delete the `funnel_analytics` line from `available_tables` (line ~451). It names no other funnel table. Raw session events are never offered to the SQL tool.

5. Replace the case:

```ts
    case 'cortiq_funnel_completion':
      return funnelCompletion(supabase, siteId, { since, until, funnel_id: input.funnel_id });
```

6. If the server's SQL tool keeps an allowlist of tables, check that `session_events` and `funnel_daily` are not on it. Search the file for `ALLOWED_TABLES` or `available_tables`. They must not be added.

- [ ] **Step 5: Delete funnel-analyzer**

```bash
git rm -r supabase/functions/funnel-analyzer
```

In `supabase/config.toml`, delete:

```toml
[functions.funnel-analyzer]
verify_jwt = true
```

Search for other callers: `grep -rn "funnel-analyzer" src supabase scripts .github docs/runbooks`. At the time of writing there are none. Any hit outside `docs/superpowers/` must be removed in this commit.

The deployed function stays live in Supabase until it is deleted there. That step is in the Task 13 deploy checklist (`supabase functions delete funnel-analyzer`).

- [ ] **Step 6: Run the tests**

Run: `node --test tests/foundation/funnel-boundaries.test.mjs tests/foundation/read-all.test.mjs tests/foundation/reported-channel-boundaries.test.mjs`
Expected: PASS. `read-all` checks that the MCP server still has no single-request `.limit()` above the response cap.

- [ ] **Step 7: Commit**

```bash
git add supabase/functions/_shared/mcp-funnels.ts supabase/functions/mcp-server/index.ts supabase/config.toml \
  tests/foundation/funnel-boundaries.test.mjs
git commit -m "feat(mcp): funnel tool on funnel_report_core; remove funnel-analyzer and funnel_analytics"
```

---

### Task 12: Load test on a Supabase branch + runbook

**Files:**
- Create: `scripts/funnel-loadtest/run.mjs`, the runner. It guards against production, runs psql and prints the result table.
- Create: `scripts/funnel-loadtest/seed.sql`, `ingest.sql`, `nightly.sql`, `reads.sql`, `summary.sql` and `cleanup.sql`.
- Create: `docs/runbooks/funnel-engine.md`
- Test: `tests/foundation/funnel-loadtest.test.mjs` (new)

**Interfaces:**
- Consumes (all from Tasks 1–2):
  - `public.ensure_session_event_partitions(date, int)`
  - `public.record_session_event(uuid, text, timestamptz, text, text, jsonb, text)`
  - `public.refresh_funnels_hourly(timestamptz)`
  - `public.refresh_funnels_nightly(date)`
  - `public.funnel_report_core(uuid, uuid, date, date)`
  - `public.explore_funnel(uuid, jsonb, date, date)`
  - Tables `public.session_events`, `public.tracking_sessions(session_scope)`, `public.funnels(steps_version, backfill_pending)`, `public.funnel_daily`.
- Produces:
  - `run.mjs` exports `TARGETS`, `prodRef(configToml)` and `guard(url, ref)`. `guard` returns an error string or null.
  - Results land in schema `loadtest` on the branch only: `loadtest.results(label, metric, ms, started_at, ended_at)` and `loadtest.timings(label, ms, failed)`.

This is spec §6E. It is manual, not CI, and it never runs against production. Volume: 1M sessions a month × ~10 events × 3 months, i.e. 33,334 sessions a day for 90 days. That is ~3M `tracking_sessions` rows and ~30M `session_events` rows.

| Metric | Target | How it is measured |
|---|---|---|
| `ingest_p95` | ≤ 5 ms | 2,000 single `record_session_event` calls, each committed on its own |
| `hourly_job` | < 60 s | `refresh_funnels_hourly()` with 5 active funnels |
| `nightly_job` | < 10 min | `refresh_funnels_nightly()` backfilling 5 pending funnels over the site retention (365 days by default; data covers the last 90) |
| `report` | < 500 ms | `funnel_report_core` over 90 days (p95 of 20 calls) |
| `explore` | < 15 s, and inside the 8 s `authenticated` statement timeout | `explore_funnel` over 31 days as the owner (`SET statement_timeout = '8s'`) |
| `ingest_p95_during_backfill` | ≤ 5 ms, 0 failed calls, runs overlap | the ingest loop with `lock_timeout = 1s` while the nightly backfill runs |

`explore` has a second limit: `explore_funnel` runs under the caller's timeout, and Supabase gives `authenticated` 8 s. A result between 8 and 15 s therefore fails in the product even though it meets the spec target, so the script applies 8 s and a timeout counts as a failure.

- [ ] **Step 1: Write the failing test**

`tests/foundation/funnel-loadtest.test.mjs`:

```js
// tests/foundation/funnel-loadtest.test.mjs
// The funnel load test (spec §6E) is manual, but its guard and its SQL are checked here: it must refuse the
// production project, call only functions the migrations define, and use the spec's targets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TARGETS, guard, prodRef } from '../../scripts/funnel-loadtest/run.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel) => readFileSync(join(root, rel), 'utf8');
const dir = 'scripts/funnel-loadtest';
const sqlFiles = readdirSync(join(root, dir)).filter((f) => f.endsWith('.sql'));

test('guard refuses production, a missing URL and anything that is not postgres', () => {
  const ref = prodRef(read('supabase/config.toml'));
  assert.match(ref, /^[a-z]{20}$/);
  assert.match(guard(undefined, ref), /not set/);
  assert.match(guard('https://example.com', ref), /postgres/);
  assert.match(guard(`postgresql://postgres:x@db.${ref}.supabase.co:5432/postgres`, ref), /production/);
  assert.match(guard('postgresql://postgres:x@db.abcdefghijklmnopqrst.supabase.co:5432/postgres', null), /production project ref/);
  assert.equal(guard('postgresql://postgres:x@db.abcdefghijklmnopqrst.supabase.co:5432/postgres', ref), null);
});

test('targets are the spec §5 numbers', () => {
  assert.deepEqual(TARGETS, { ingest_p95_ms: 5, hourly_job_ms: 60_000, nightly_job_ms: 600_000, report_ms: 500, explore_ms: 15_000 });
});

test('the SQL calls only public functions the migrations define', () => {
  const migrations = readdirSync(join(root, 'supabase/migrations')).map((f) => read(`supabase/migrations/${f}`)).join('\n');
  for (const f of sqlFiles) {
    for (const [, name] of read(`${dir}/${f}`).matchAll(/public\.([a-z_]+)\(/g)) {
      assert.match(migrations, new RegExp(`FUNCTION public\\.${name}\\(`), `${f}: public.${name} is defined by a migration`);
    }
  }
});

test('the load test writes only to its own site and schema', () => {
  for (const f of sqlFiles) {
    const sql = read(`${dir}/${f}`);
    for (const m of sql.matchAll(/\b(?:UPDATE|DELETE FROM)\s+public\.([a-z_]+)[\s\S]*?;/g)) {
      assert.match(m[0], /funnel-loadtest\.invalid|v_site|site_id = \(SELECT id FROM public\.sites WHERE domain = 'funnel-loadtest\.invalid'\)/,
        `${f}: every UPDATE/DELETE on public.${m[1]} is limited to the load-test site`);
    }
  }
  assert.match(read(`${dir}/seed.sql`), /'funnel-loadtest\.invalid'/);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test tests/foundation/funnel-loadtest.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `scripts/funnel-loadtest/run.mjs`.

- [ ] **Step 3: Write `run.mjs`**

```js
#!/usr/bin/env node
// Funnel engine load test (spec §5, §6E). Runs ONLY against a Supabase branch database — never production.
//   LOADTEST_DB_URL=postgresql://postgres:…@db.<branch-ref>.supabase.co:5432/postgres \
//   LOADTEST_OWNER_ID=<an auth.users id on the branch> node scripts/funnel-loadtest/run.mjs
// Optional: LOADTEST_SESSIONS_PER_DAY (default 33334 ≈ 1M sessions a month). Needs psql on PATH.
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export const TARGETS = { ingest_p95_ms: 5, hourly_job_ms: 60_000, nightly_job_ms: 600_000, report_ms: 500, explore_ms: 15_000 };

export function prodRef(configToml) {
  return /^project_id\s*=\s*"([^"]+)"/m.exec(configToml)?.[1] ?? null;
}

export function guard(url, ref) {
  if (!url) return 'LOADTEST_DB_URL is not set';
  if (!/^postgres(ql)?:\/\//.test(url)) return 'LOADTEST_DB_URL must be a postgres connection string';
  if (!ref) return 'refusing: could not read the production project ref from supabase/config.toml';
  if (url.includes(ref)) return `refusing: LOADTEST_DB_URL points at the production project (${ref}); use a branch`;
  return null;
}

function args(file, vars) {
  const a = [process.env.LOADTEST_DB_URL, '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', join(here, file)];
  for (const [k, v] of Object.entries(vars)) a.push('-v', `${k}=${v}`);
  return a;
}

function psql(file, vars = {}) {
  console.log(`→ ${file}`);
  const r = spawnSync('psql', args(file, vars), { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`${file} failed (exit ${r.status})`);
}

function psqlBackground(file, vars = {}) {
  console.log(`→ ${file} (background)`);
  const p = spawn('psql', args(file, vars), { stdio: 'inherit' });
  return new Promise((resolve, reject) => p.on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`${file} failed (exit ${c})`)))));
}

async function main() {
  const err = guard(process.env.LOADTEST_DB_URL, prodRef(readFileSync(join(here, '../../supabase/config.toml'), 'utf8')));
  if (err) throw new Error(err);
  const owner = process.env.LOADTEST_OWNER_ID ?? '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(owner)) {
    throw new Error('LOADTEST_OWNER_ID must be an auth.users id on the branch');
  }
  const perDay = Number(process.env.LOADTEST_SESSIONS_PER_DAY ?? 33334);
  if (!Number.isInteger(perDay) || perDay < 1) throw new Error('LOADTEST_SESSIONS_PER_DAY must be a positive integer');

  psql('seed.sql', { owner, per_day: perDay });
  psql('ingest.sql', { label: 'baseline' });
  psql('nightly.sql', { label: 'nightly_job' });
  psql('reads.sql', { owner });
  // Backfill again while ingest runs: the backfill must not block writes.
  const backfill = psqlBackground('nightly.sql', { label: 'nightly_concurrent' });
  await new Promise((r) => setTimeout(r, 3000));
  psql('ingest.sql', { label: 'during_backfill' });
  await backfill;
  psql('summary.sql', {
    ingest_p95_ms: TARGETS.ingest_p95_ms, hourly_job_ms: TARGETS.hourly_job_ms, nightly_job_ms: TARGETS.nightly_job_ms,
    report_ms: TARGETS.report_ms, explore_ms: TARGETS.explore_ms,
  });
  console.log('Copy the table above into docs/runbooks/funnel-engine.md. Run cleanup.sql or delete the branch.');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
```

- [ ] **Step 4: Write the SQL files**

`scripts/funnel-loadtest/seed.sql`:

```sql
-- Funnel load test seed (branch only). One site, :per_day sessions a day for 90 days, 10 events each, 5 funnels.
-- Each day is its own statement (\gexec), so the branch never holds 30M rows in one transaction.
SET statement_timeout = 0;
CREATE SCHEMA IF NOT EXISTS loadtest;
CREATE TABLE IF NOT EXISTS loadtest.results (label text, metric text, ms double precision,
  started_at timestamptz, ended_at timestamptz);
CREATE TABLE IF NOT EXISTS loadtest.timings (label text, ms double precision, failed boolean NOT NULL DEFAULT false);
TRUNCATE loadtest.results, loadtest.timings;
-- reads.sql times exploration as the owner (role authenticated), which then records its own timing.
GRANT USAGE ON SCHEMA loadtest TO authenticated;
GRANT INSERT ON loadtest.timings TO authenticated;

INSERT INTO public.sites (user_id, domain, site_name, tracking_id)
SELECT :'owner', 'funnel-loadtest.invalid', 'Funnel load test', 'funnel-loadtest-' || substr(md5(random()::text), 1, 12)
 WHERE NOT EXISTS (SELECT 1 FROM public.sites WHERE domain = 'funnel-loadtest.invalid');

SELECT public.ensure_session_event_partitions((date_trunc('month', current_date - 92))::date, 5);

-- 5 % of visits are page scope, like a site where some installs keep the id in memory only.
SELECT format($f$
  INSERT INTO public.tracking_sessions (site_id, session_id, started_at, last_activity, page_views, session_scope)
  SELECT s.id, 'lt-%1$s-' || g, t, t + interval '8 minutes', 10, CASE WHEN g %% 20 = 0 THEN 'page' ELSE 'tab' END
    FROM public.sites s, generate_series(1, %2$s) g,
         LATERAL (SELECT (current_date - %1$s)::timestamptz + random() * interval '23 hours' + g * interval '0 seconds' AS t) x
   WHERE s.domain = 'funnel-loadtest.invalid'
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
    FROM public.tracking_sessions t, generate_series(1, 10) k, LATERAL (SELECT abs(hashtext(t.session_id)) AS h) x
   WHERE t.site_id = (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid')
     AND t.session_id LIKE 'lt-%1$s-%%'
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
```

`scripts/funnel-loadtest/ingest.sql`:

```sql
-- 2,000 record_session_event calls, each committed on its own like a real track-event request. lock_timeout 1 s:
-- a call blocked by the backfill fails and is counted instead of hiding in the average.
SET statement_timeout = '10s';
SET lock_timeout = '1s';
SELECT set_config('loadtest.label', :'label', false);
UPDATE public.tracking_sessions SET started_at = now() - interval '1 minute', last_activity = now()
 WHERE site_id = (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid') AND session_id LIKE 'lt-live-%';

DO $$
DECLARE
  v_site uuid := (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid');
  v_label text := current_setting('loadtest.label');
  v_start timestamptz := clock_timestamp();
  t timestamptz;
  ok boolean;
BEGIN
  FOR i IN 1..2000 LOOP
    t := clock_timestamp();
    ok := true;
    BEGIN
      PERFORM public.record_session_event(v_site, 'lt-live-' || (i % 500), now(), 'add_to_cart',
        '/products/' || (i % 200), jsonb_build_object('item_id', 'live-' || i), 'tab');
    EXCEPTION WHEN others THEN
      ok := false;
    END;
    INSERT INTO loadtest.timings (label, ms, failed)
    VALUES (v_label, extract(epoch FROM clock_timestamp() - t) * 1000, NOT ok);
    COMMIT;
  END LOOP;
  INSERT INTO loadtest.results VALUES (v_label, 'ingest_window', extract(epoch FROM clock_timestamp() - v_start) * 1000,
    v_start, clock_timestamp());
END $$;
```

`scripts/funnel-loadtest/nightly.sql`:

```sql
-- Marks the load-test funnels pending and times the nightly job (partitions, recent days, backfill over the site retention, 365 days by default).
SET statement_timeout = 0;
SELECT set_config('loadtest.label', :'label', false);
UPDATE public.funnels SET backfill_pending = true
 WHERE site_id = (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid');

DO $$
DECLARE
  t timestamptz := clock_timestamp();
  r jsonb;
BEGIN
  r := public.refresh_funnels_nightly();
  INSERT INTO loadtest.results VALUES (current_setting('loadtest.label'), 'nightly_job',
    extract(epoch FROM clock_timestamp() - t) * 1000, t, clock_timestamp());
  RAISE NOTICE 'nightly: %', r;
END $$;
```

The nightly job loops over every active funnel, not only the load-test ones. On a fresh branch these are the only funnels. If the branch was seeded from production data, the numbers include those funnels too. Note it in the runbook.

`scripts/funnel-loadtest/reads.sql`:

```sql
-- Hourly job, the saved report (90 days, p95 of 20) and exploration (31 days, as the owner, 8 s like authenticated).
SET statement_timeout = 0;
DO $$
DECLARE t timestamptz := clock_timestamp();
BEGIN
  PERFORM public.refresh_funnels_hourly();
  INSERT INTO loadtest.results VALUES ('reads', 'hourly_job', extract(epoch FROM clock_timestamp() - t) * 1000, t, clock_timestamp());
END $$;

DO $$
DECLARE
  v_site uuid := (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid');
  v_funnel uuid := (SELECT id FROM public.funnels WHERE site_id = v_site AND funnel_name = 'Shop');
  t timestamptz;
BEGIN
  FOR i IN 1..20 LOOP
    t := clock_timestamp();
    PERFORM public.funnel_report_core(v_site, v_funnel, current_date - 90, current_date - 1);
    INSERT INTO loadtest.timings (label, ms) VALUES ('report', extract(epoch FROM clock_timestamp() - t) * 1000);
  END LOOP;
END $$;

SELECT set_config('request.jwt.claim.sub', :'owner', false),
       set_config('request.jwt.claims', json_build_object('sub', :'owner', 'role', 'authenticated')::text, false);
SET ROLE authenticated;
SET statement_timeout = '8s';
DO $$
DECLARE
  v_site uuid := (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid');
  t timestamptz := clock_timestamp();
  ok boolean := true;
BEGIN
  BEGIN
    PERFORM public.explore_funnel(v_site,
      '[{"name":"Product","match":{"page_path":"/products/","path_match":"prefix"}},{"name":"Cart","match":{"event_name":"add_to_cart"}},{"name":"Purchase","match":{"event_name":"purchase"}}]'::jsonb,
      current_date - 31, current_date - 1);
  EXCEPTION WHEN query_canceled THEN
    ok := false;
  END;
  INSERT INTO loadtest.timings (label, ms, failed) VALUES ('explore', extract(epoch FROM clock_timestamp() - t) * 1000, NOT ok);
END $$;
RESET ROLE;
```

The schema `loadtest` exists only on the branch, so the grant to `authenticated` never reaches production.

`scripts/funnel-loadtest/summary.sql`:

```sql
-- One row per target. Paste the output into docs/runbooks/funnel-engine.md.
WITH p AS (
  SELECT label, percentile_cont(0.95) WITHIN GROUP (ORDER BY ms) AS p95, count(*) FILTER (WHERE failed) AS failed
    FROM loadtest.timings GROUP BY label
), r AS (SELECT DISTINCT ON (label, metric) * FROM loadtest.results ORDER BY label, metric, ended_at DESC),
overlap AS (
  SELECT i.started_at < n.ended_at AND n.started_at < i.ended_at AS ok
    FROM r i, r n WHERE i.label = 'during_backfill' AND i.metric = 'ingest_window'
     AND n.label = 'nightly_concurrent' AND n.metric = 'nightly_job'
)
SELECT metric, round(value::numeric, 1) AS ms, target, CASE WHEN pass THEN 'PASS' ELSE 'FAIL' END AS result
  FROM (
    SELECT 'ingest_p95' AS metric, p95 AS value, '≤ ' || :ingest_p95_ms || ' ms' AS target,
           p95 <= :ingest_p95_ms AND failed = 0 AS pass FROM p WHERE label = 'baseline'
    UNION ALL
    SELECT 'ingest_p95_during_backfill', p95, '≤ ' || :ingest_p95_ms || ' ms, 0 failed, overlapping',
           p95 <= :ingest_p95_ms AND failed = 0 AND coalesce((SELECT ok FROM overlap), false) FROM p WHERE label = 'during_backfill'
    UNION ALL
    SELECT 'hourly_job', ms, '< ' || :hourly_job_ms || ' ms', ms < :hourly_job_ms FROM r WHERE metric = 'hourly_job'
    UNION ALL
    SELECT 'nightly_job', ms, '< ' || :nightly_job_ms || ' ms', ms < :nightly_job_ms FROM r WHERE label = 'nightly_job'
    UNION ALL
    SELECT 'report_p95', p95, '< ' || :report_ms || ' ms', p95 < :report_ms FROM p WHERE label = 'report'
    UNION ALL
    SELECT 'explore', p95, '< ' || :explore_ms || ' ms and < 8000 ms (authenticated timeout)',
           p95 < least(:explore_ms, 8000) AND failed = 0 FROM p WHERE label = 'explore'
  ) x
 ORDER BY metric;
```

`scripts/funnel-loadtest/cleanup.sql`:

```sql
-- Removes the load-test site and its data from the branch. Deleting the branch does the same.
SET statement_timeout = 0;
DELETE FROM public.session_events WHERE site_id = (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid');
DELETE FROM public.funnel_daily WHERE site_id = (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid');
DELETE FROM public.tracking_sessions WHERE site_id = (SELECT id FROM public.sites WHERE domain = 'funnel-loadtest.invalid');
DELETE FROM public.sites WHERE domain = 'funnel-loadtest.invalid';
DROP SCHEMA IF EXISTS loadtest CASCADE;
```

`funnels` rows go with the site (`ON DELETE CASCADE`), and `funnel_daily` rows go with their funnel; the explicit delete just makes the order clear.

- [ ] **Step 5: Run the tests**

Run: `node --test tests/foundation/funnel-loadtest.test.mjs`
Expected: PASS.

- [ ] **Step 6: Write the runbook**

`docs/runbooks/funnel-engine.md`:

````markdown
# Runbook: funnel engine (spec 1)

Spec: `docs/superpowers/specs/2026-11-29-funnel-engine-design.md`. Plan: `docs/superpowers/plans/2026-11-29-funnel-engine.md`.

## What runs

| Part | Where | When |
|---|---|---|
| `record_session_event` | `track-event`, `ecommerce-tracking` (background, service role) | every consented event the parent write accepted |
| `refresh_funnels_hourly()` | pg_cron `funnels-hourly`, `7 * * * *` | yesterday + today for every active funnel |
| `refresh_funnels_nightly()` | pg_cron `funnels-nightly`, `20 2 * * *` | partitions 3 months ahead, last 3 days, backfill of pending funnels |
| `run_data_retention()` | existing cron | `session_events` + `funnel_daily` per site; whole partitions after the longest retention |
| Reads | `get_funnel_report`, `explore_funnel` (owner check), `funnel_report_core` (MCP, service role) | dashboard, MCP |

## Sending properties from a site (`metadata.props`)

Clicks, conversions and page views can carry flat properties that funnel steps can filter on. Other event types are
not written to `session_events`.

```js
CortIQ.trackClick('pricing-cta', { props: { plan: 'pro' } });
CortIQ.trackConversion('/signup', { conversion_type: 'signup', props: { plan: 'pro', step: 2 } });
```

- Keys: lower-case letters, digits and `_`, 1–40 characters. Other keys are dropped.
- Values: strings (≤ 100 characters), finite numbers or booleans. Other scalar values are dropped.
- A nested object or array, or a total over 1 kB, rejects the whole `props`. The event is still written, with `{}`.
- Values that look like an email, ID or token become `:id` (`looksIdentifying`, `_shared/aggregate.js`). `item_id` and
  `form_id` are masked only when they look like an email.
- Never stored, whatever the key: click IDs, email, phone, transaction/order/user/visitor IDs, IP.
- A conversion's `conversion_type` is kept as a property. Ecommerce events keep only `item_id`, `item_name`,
  `item_category`, `price`, `quantity`, `currency`, `value`.

## Checks after deploy

```sql
-- Events are arriving (only consented sites with traffic):
select site_id, count(*), max(occurred_at) from session_events where occurred_at > now() - interval '1 hour' group by 1;
-- Jobs ran and nothing failed (look for WARNING refresh_funnels_* in the Postgres logs):
select jobname, status, start_time, end_time from cron.job_run_details
 where jobname like 'funnels-%' order by start_time desc limit 10;
-- Partitions exist three months ahead:
select inhrelid::regclass from pg_inherits where inhparent = 'public.session_events'::regclass order by 1;
-- Funnels still waiting for their backfill:
select id, site_id, steps_version from funnels where backfill_pending and coalesce(is_active, true);
```

## Problems

- **"Missing partition" error in ingest:** the nightly job did not run. Run `select public.ensure_session_event_partitions(current_date, 4);`, then check `cron.job_run_details`.
- **A funnel stays "Calculating history":** `backfill_pending` stays true until a nightly run finishes it with an unchanged `steps_version`. If the customer keeps editing, the backfill restarts. To run it now: `select public.refresh_funnels_nightly();`
- **Report numbers look low:** check the coverage line (consent) and the page-scope line (memory-only installs are left out by design).

## Load test (spec §6E)

Branch only. Never production; `run.mjs` refuses the production ref from `supabase/config.toml`.

1. Create a Supabase branch and push the migrations to it.
2. Create a user on the branch (Auth → Users) and copy its id.
3. `LOADTEST_DB_URL=… LOADTEST_OWNER_ID=… node scripts/funnel-loadtest/run.mjs`. Seeding ~30M rows takes a while; seed time is not a target.
4. Paste the summary table below, with the date, the branch compute size and the Postgres version.
5. `psql "$LOADTEST_DB_URL" -f scripts/funnel-loadtest/cleanup.sql`, or delete the branch.

`ingest_p95` is the time spent in the database. track-event runs the write in the background, so the visitor's response does not wait for it.

### Results

| Date | Compute | Metric | ms | Target | Result |
|---|---|---|---|---|---|
| (not run yet) | | | | | |

Release gate (spec §6F): no deploy until every row is PASS. If a target fails, record it here with the fix and run the test again. Never relax the target.
````

- [ ] **Step 7: Commit**

```bash
git add scripts/funnel-loadtest docs/runbooks/funnel-engine.md tests/foundation/funnel-loadtest.test.mjs
git commit -m "test(funnels): branch load test with production guard, and the funnel engine runbook"
```

- [ ] **Step 8: Run the load test on a branch (Daniel's go needed: a branch costs money)**

Ask before you create the branch. After the run, paste the results into the runbook and commit:

```bash
git add docs/runbooks/funnel-engine.md
git commit -m "docs(funnels): load-test results"
```

---

### Task 13: Legal texts, jurist review, CLAUDE.md and the release checklist

**Files:**
- Modify: `src/pages/Privacy.tsx`:
  - §5 list (~line 366–376): add one item after 'E-commerce events and conversions'.
  - `LAST_UPDATED` (line 11).
- Modify: `DPA.md`:
  - "Categories of data — visitor analytics" row (line ~29).
  - Version lines (9 and ~193).
  - New "Changes in …" paragraph after the 1.7 one.
- Modify: `GDPR.md`, "Visitor analytics — what is collected" list (after "E-commerce and conversion events"). This is the customer's template; spec §4 names only Privacy and the DPA, but customers copy this list into their own policies.
- Create: `docs/legal/2026-12-funnel-engine-review.md` (the jurist agent's review)
- Modify: `CLAUDE.md`: new section before `## Deployment`.
- Modify: `docs/runbooks/funnel-engine.md`: add a `## Release` section.
- Test: `tests/foundation/funnel-legal-texts.test.mjs` (new)

**Interfaces:**
- Consumes:
  - The behaviour of Tasks 1–12, as described in the runbook.
  - `FUNNEL_COPY` in `src/lib/funnelSteps.ts` (Task 10), for the copy check.
- Produces: no code interfaces.

**DPA version.** `DPA.md` is at 1.7. The CCPA addendum draft in `docs/legal/drafts/dpa-1.8-ccpa-service-provider-addendum.md` is not released, and DPA.md does not use the number 1.8. This change takes the next number after the one in DPA.md when it is committed (1.8 today). If the CCPA draft is released first, it keeps 1.8 and this becomes 1.9. The test reads the number from the file rather than hard-coding it.

- [ ] **Step 1: Write the failing test**

`tests/foundation/funnel-legal-texts.test.mjs`:

```js
// tests/foundation/funnel-legal-texts.test.mjs
// Funnel engine spec §4: Privacy §5 and the DPA name the step order within a visit; the customer template matches;
// no copy claims completeness. The jurist review is on file before release.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel) => readFileSync(join(root, rel), 'utf8');

test('Privacy §5 names funnel steps per visit', () => {
  const privacy = read('src/pages/Privacy.tsx');
  const s5 = privacy.slice(privacy.indexOf('5. Visitor Analytics'), privacy.indexOf('{/* Marketing with Consent */}'));
  assert.match(s5, /'Funnel steps: the order of events within one visit \(for example product page, cart, checkout\), so the site can see how many visits reach each step\. Reports count visits, not people\.'/);
});

test('DPA: funnel sentence in visitor analytics, version bumped past 1.7 with a changelog', () => {
  const dpa = read('DPA.md');
  const version = /\*\*Version:\*\* (1\.(\d+)), dated (\d{1,2} \w+ 20\d\d)\./.exec(dpa);
  assert.ok(version, 'version line');
  assert.ok(Number(version[2]) >= 8, 'version after 1.7');
  assert.match(dpa, new RegExp(`\\*Version: ${version[1].replace('.', '\\.')}, dated ${version[3]} \\(replaces version 1\\.\\d+`));
  assert.match(dpa, new RegExp(`\\*Changes in ${version[1].replace('.', '\\.')}: [^*]*sequence of events within one visit`));
  const row = dpa.split('\n').find((l) => l.startsWith('| **Categories of data — visitor analytics**'));
  assert.match(row, /the sequence of events within one visit \(event name, page path without query string and up to 1 kB of event properties the Customer sends, with values that look like email addresses or identifiers masked\), used for funnel reports/);
});

test('GDPR.md template lists funnel steps', () => {
  assert.match(read('GDPR.md'), /- \*\*Funnel steps\*\* — the order of page views, clicks, conversions, form and e-commerce events within one visit, so you can see how many visits reach each step of a funnel you set up\. Reports count visits, not people\./);
});

test('no funnel text claims completeness', () => {
  const texts = [read('src/lib/funnelSteps.ts'), read('src/components/dashboard/tabs/FunnelsTab.tsx'),
    read('docs/runbooks/funnel-engine.md')];
  for (const t of texts) assert.doesNotMatch(t, /all visitors|every visitor|100 ?%|\bcomplete picture\b/i);
});

test('the jurist review is on file and names the texts it covered', () => {
  const path = 'docs/legal/2026-12-funnel-engine-review.md';
  assert.ok(existsSync(join(root, path)), path);
  const review = read(path);
  for (const name of ['Privacy', 'DPA', 'GDPR.md']) assert.match(review, new RegExp(name));
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test tests/foundation/funnel-legal-texts.test.mjs`
Expected: FAIL on the Privacy, DPA, GDPR.md and review tests. The completeness test passes already; it guards later edits.

- [ ] **Step 3: Write the texts**

In `src/pages/Privacy.tsx`, add this item to the §5 list directly after `'E-commerce events and conversions',`:

```tsx
                  'Funnel steps: the order of events within one visit (for example product page, cart, checkout), so the site can see how many visits reach each step. Reports count visits, not people.',
```

Set `LAST_UPDATED` to the date of this commit, written like the current value (e.g. `"December 16, 2026"`).

In `DPA.md`, in the "Categories of data — visitor analytics" row, insert directly before ` The tracking script does not record sessions`:

```
; the sequence of events within one visit (event name, page path without query string and up to 1 kB of event properties the Customer sends, with values that look like email addresses or identifiers masked), used for funnel reports.
```

The sentence before it ends with "free text is never read for it". Replace that sentence's full stop with the `;` above so the list stays one sentence, and keep the full stop at the end of the new text.

Change the version on line 9 and in the closing italic line to the next number (1.8 today) and today's date. Example with 1.8 and 16 December 2026:

```
**Version:** 1.8, dated 16 December 2026.
```

```
*Version: 1.8, dated 16 December 2026 (replaces version 1.7 of 20 November 2026). Changes to this DPA follow the change procedure in section 12 of the Terms of Service.*
```

Add after the `*Changes in 1.7: …*` paragraph:

```
*Changes in 1.8: the sequence of events within one visit (event name, page path, limited event properties) added to the data categories for visitor analytics, used for funnel reports. Same purpose (a), same analytics consent, same retention as the events it is built from; visits a site keeps in memory only are not included. This is not a material change under section 12 of the Terms of Service: it is a new report on events CortIQ already processes under purpose (a), and no new category of personal data is collected.*
```

The last sentence is the position the jurist agent reviews in Step 4. If the review says it is material, replace that sentence with what the review recommends (notice period under section 12).

In `GDPR.md`, after `- **E-commerce and conversion events**`:

```
- **Funnel steps** — the order of page views, clicks, conversions, form and e-commerce events within one visit, so you can see how many visits reach each step of a funnel you set up. Reports count visits, not people.
```

- [ ] **Step 4: Jurist review**

Dispatch the `jurist` agent with this prompt (Swedish is fine; the texts are English):

> Granska tre texter för CortIQ:s nya trattrapporter (funnel engine, spec `docs/superpowers/specs/2026-11-29-funnel-engine-design.md` §4 och runbook `docs/runbooks/funnel-engine.md`): (1) den nya punkten i `src/pages/Privacy.tsx` §5, (2) den nya meningen och "Changes in"-stycket i `DPA.md`, (3) den nya punkten i `GDPR.md`. Behandlingen: efter analytics-samtycke sparas händelser per besök (händelsenamn, sökväg utan query, högst 1 kB egenskaper med e-post-/ID-liknande värden maskerade, inga klick-ID:n, e-post eller transaktions-ID) i `session_events`, raderas enligt sajtens lagringstid, och rapporterna räknar besök, inte personer. Kunden kan stänga av syftet (Off). Frågor: Är texterna korrekta och tillräckliga enligt art. 13 GDPR och art. 28.3 (DPA-bilagan)? Är DPA-ändringen väsentlig enligt Terms of Service avsnitt 12? Finns formuleringar som lovar mer än tekniken gör? Svara med konkreta textändringar.

Save the answer as `docs/legal/2026-12-funnel-engine-review.md`. Use this layout: date; reviewer "jurist agent"; texts reviewed (Privacy §5, DPA, GDPR.md); findings; changes applied. Apply every text change the review asks for to the three files, and update the test strings in Step 1 to match.

If the review raises a question the agent cannot settle (for example a material change that needs notice to customers), stop and ask Daniel before Step 7.

- [ ] **Step 5: CLAUDE.md section**

Insert before `## Deployment` in `CLAUDE.md`:

```markdown
## Funnel engine (added 2026-12)

Spec: `docs/superpowers/specs/2026-11-29-funnel-engine-design.md`. Plan: `docs/superpowers/plans/2026-11-29-funnel-engine.md`.
Runbook: `docs/runbooks/funnel-engine.md`.

- `session_events` (monthly partitions) is written only by `record_session_event` (service role), from `track-event`
  and `ecommerce-tracking`, in the background and only after the parent write succeeded (consent, Off and the
  jurisdiction gate already applied). No grants to anon/authenticated on `session_events` or `funnel_daily`.
- Reads only through RPCs: `get_funnel_report` / `explore_funnel` (owner check, exploration ≤ 31 days),
  `funnel_report_core` (service role, MCP with the key's site id), `get_form_funnel`, `get_ecommerce_summary`.
  `tests/foundation/funnel-boundaries.test.mjs` fails on a direct `from('session_events'|'funnel_daily')`.
- `props`: one cleaner, `_shared/session-event-props.js` (flat, keys `^[a-z0-9_]{1,40}$`, ≤ 1 kB, identifying values →
  `:id`, blocked keys never stored, ecommerce allowlist). Never a second copy.
- A visit = one `tracking_sessions` row. `session_scope = 'page'` (memory-only installs, tracker 5.5.25+) is left out
  of every funnel and counted on the page-scope line; `null` (older trackers) counts as `tab`.
- `funnel_daily` is filled by pg_cron `funnels-hourly` (yesterday + today) and `funnels-nightly` (partitions, last 3
  days, backfill of `backfill_pending` funnels). Editing steps bumps `steps_version`, deletes old aggregates and marks
  the funnel pending.
- Retention: `run_data_retention()` deletes per site and drops a partition only after the longest retention of any site.
- `funnel-analyzer` and `funnel_analytics` are gone; `form_field_analytics` has no writer (drop is a separate change).
- Copy: "visits with consent", "within the same visit", "estimate" for acceptance-rate coverage. Never "all visitors",
  "complete" or "100 %". Legal texts: Privacy §5, GDPR.md, DPA 1.8 (jurist review in `docs/legal/`).
- Release gate: no deploy until the foundation tests are green, the branch load test in the runbook is all PASS and the
  jurist review is on file.
```

If the DPA ended up as 1.9 (see the note on the DPA version above), write 1.9 in the section.

- [ ] **Step 6: Release section in the runbook**

Append to `docs/runbooks/funnel-engine.md`:

````markdown
## Release

Each step needs Daniel's go. Spec §6F: nothing is enabled for customers until the gate is met.

Gate:
- [ ] `npm run test:foundation` green on the branch.
- [ ] Load-test table above is all PASS.
- [ ] `docs/legal/2026-12-funnel-engine-review.md` is on file and its changes are applied.

Order:
1. Merge the PR to main.
2. `supabase db push --remote --yes` (migrations `20261218000001`–`20261218000005`).
3. `supabase functions deploy track-event ecommerce-tracking mcp-server`.
4. `supabase functions delete funnel-analyzer`.
5. `npm run build`, then FTP `dist/`. The tracker is 5.5.25 and the Funnels tab ships in the same dist.
6. GitHub release v5.5.25 (WordPress plugin zip).
7. Run the "Checks after deploy" queries above after one hour (hourly job) and the next morning (nightly job).

Rollback: the tab reads only the RPCs. To stop ingest without a deploy, unschedule nothing; instead redeploy
`track-event` and `ecommerce-tracking` from the previous commit. The tables stay, and retention cleans them.
````

- [ ] **Step 7: Update the reported-channel test, then run the tests**

`tests/foundation/reported-channel-boundaries.test.mjs:124` asserts `**Version:** 1.7, dated 20 November 2026.`, which the version bump breaks. Delete that line:

```js
  assert.match(dpa, /\*\*Version:\*\* 1\.7, dated 20 November 2026\./);
```

The test keeps `assert.match(dpa, /\*Changes in 1\.7:/);` (line 127), which still pins that 1.7 content. Its other DPA and Privacy strings ("no other field is read for this purpose and free text is never read for it", the §5 form item) are unchanged by Step 3.

Run: `node --test tests/foundation/funnel-legal-texts.test.mjs tests/foundation/reported-channel-boundaries.test.mjs`
Expected: PASS.

Then run the full suite: `npm run test:foundation`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add src/pages/Privacy.tsx DPA.md GDPR.md CLAUDE.md docs/legal/2026-12-funnel-engine-review.md \
  docs/runbooks/funnel-engine.md tests/foundation/funnel-legal-texts.test.mjs tests/foundation/reported-channel-boundaries.test.mjs
git commit -m "docs(funnels): privacy, DPA and template texts (jurist-reviewed), CLAUDE.md and release checklist"
```
