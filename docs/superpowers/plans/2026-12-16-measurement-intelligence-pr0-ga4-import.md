# Measurement Intelligence PR 0 — GA4 import fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** GA4 conversions are stored once per GA4 day in `external_conversions_daily`, never in `conversion_events`. Re-importing a range replaces it.

**Architecture:** `ga4-import` asks GA4 for the `date` dimension and pages through the report. Pure helpers in
`ga4-import/daily.ts` turn the GA4 rows into masked daily rows. One SECURITY DEFINER RPC deletes the run's day range
and inserts the new rows in one transaction. Every import is recorded in `external_import_runs`. A CHECK constraint
keeps `ga4_import` rows out of `conversion_events` for good.

**Tech Stack:** Supabase Postgres (RLS, plpgsql), Deno Edge Function, node:test + PGlite foundation tests, React (one toast).

**Spec:** `docs/superpowers/specs/2026-12-16-measurement-intelligence-design.md` §4 (plus §15 retention). Index and planning decisions: `docs/superpowers/plans/2026-12-16-measurement-intelligence-index.md`.

## Global Constraints

- The migration version comes only from `node scripts/next-migration.mjs ga4_external_conversions`. It prints the file path; create that file. Never pick a version by hand.
- `source` CHECK `('ga4')`. `day` = GA4 `date` dimension (vendor day, property time zone). Never convert it to a site day.
- `page_path` goes through the existing masker (`cleanPath` in `supabase/functions/_shared/aggregate.js`). Query strings are never stored.
- Unique on `(site_id, source, day, event_name, source_medium, device, page_path)`.
- GA4 paging: `limit` 10 000, at most 5 pages; a run with more rows is stored with `status = 'truncated'`.
- `conversion_events` gets `CHECK (event_type <> 'ga4_import')`. Prod has 0 such rows (checked 2026-12-16), so no cleanup is needed.
- RLS: owner select only (`site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid())`). Writes go through the service role.
- Retention: `external_conversions_daily` follows the site cutoff (`coalesce(data_retention_days, 365)`); runs are kept 400 days.
- Code, comments and UI copy in English. Never name a customer, tested site or person in code, tests or commits (public repo).
- Never commit `.env`, keys or tokens.

## Review Focus

1. **Two imports of overlapping ranges in quick succession** (the test button clicked twice, a day apart). Each must replace only its own days. The second must never wipe the first's days outside its range. Pinned in Task 1, test "an overlapping range only replaces its own days".
2. **GA4 paths that differ only in an ID** (`/order/123456`, `/order/234567`). After masking they share a key. Their counts must be summed, not rejected by the primary key. Pinned in Task 1 (SQL `GROUP BY`) and Task 2 (`dailyRows` sums).
3. **A function crash between creating a run and finishing it.** The run must not stay `running` forever, and a stuck run must never be finished later by mistake. Pinned in Task 1: a finished run cannot be replayed, and retention times out running runs after 1 h.
4. **Missing GA4 credentials.** The existing `ga4-kpi-access` test expects `ga4_credentials_missing`, not a 500. The access token must be fetched before the run row is created. Pinned in Task 3, which runs the existing test file.
5. **Identifying text in GA4 dimensions** (an email in `sessionSourceMedium` from a utm tag, or as an event name). It must be dropped, never stored. Pinned in Task 2, test "identifying source/medium is blanked, identifying event names are skipped".

---

## File structure

| File | Responsibility |
|---|---|
| `supabase/migrations/<version>_ga4_external_conversions.sql` (create) | Tables, RLS, the replace RPC, the `conversion_events` CHECK, `measurement_intel_retention()` + cron |
| `supabase/functions/ga4-import/daily.ts` (create) | Pure: GA4 date parsing, path masking, row aggregation, paging loop |
| `supabase/functions/ga4-import/index.ts` (modify) | Request with `date` + paging, run row, RPC call, response shape |
| `src/components/dashboard/GoogleAnalyticsIntegration.tsx:166-171` (modify) | Toast text for the new response |
| `tests/foundation/ga4-external-conversions.test.mjs` (create) | PGlite: replace semantics, CHECK, RLS, retention |
| `tests/foundation/ga4-import-daily.test.mjs` (create) | Unit: `daily.ts` |
| `tests/foundation/ga4-import-target.test.mjs` (create) | Static: nothing writes or reads `ga4_import`; ga4-import uses the RPC |
| `CLAUDE.md` (modify) | One convention line |

---

### Task 1: Migration — tables, replace RPC, CHECK, retention

**Files:**
- Create: `supabase/migrations/<version>_ga4_external_conversions.sql` (path printed by the script)
- Test: `tests/foundation/ga4-external-conversions.test.mjs`

**Interfaces:**
- Produces:
  - table `public.external_import_runs(id uuid, site_id uuid, source text, date_from date, date_to date, started_at timestamptz, finished_at timestamptz, status text 'running'|'ok'|'truncated'|'failed', rows integer, error text)`
  - table `public.external_conversions_daily(site_id, source, day date, event_name, source_medium, device, page_path, conversions numeric, event_count bigint, run_id uuid null, imported_at)`
  - `public.replace_external_conversions(p_run_id uuid, p_rows jsonb, p_status text) RETURNS integer`. Rows stored; service_role only. `p_rows` is a JSON array of `{day, event_name, source_medium, device, page_path, conversions, event_count}`.
  - `public.measurement_intel_retention() RETURNS jsonb`. Service_role only; later PRs redefine it.

- [ ] **Step 1: Get the migration path**

Run: `node scripts/next-migration.mjs ga4_external_conversions`
Expected: prints `supabase/migrations/2026123120XXXX_ga4_external_conversions.sql`. Use exactly that path for the rest of the task.

- [ ] **Step 2: Write the failing test**

Create `tests/foundation/ga4-external-conversions.test.mjs`:

```js
// external_conversions_daily (spec 2026-12-16 §4): re-import replaces the run's day range, rows outside it are
// ignored, masked duplicates are summed, conversion_events refuses ga4_import, owners read only their own rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { asUser, OWNER, OTHER, S1, S2 } from './measurement-fixture.mjs';

const MIG = new URL('../../supabase/migrations/', import.meta.url);
const FILE = readdirSync(MIG).find((f) => f.endsWith('_ga4_external_conversions.sql'));

async function db() {
  const pg = new PGlite();
  await pg.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid NOT NULL);
    CREATE TABLE public.gdpr_settings (site_id uuid, data_retention_days integer);
    CREATE TABLE public.conversion_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid, event_type text, created_at timestamptz DEFAULT now());
    INSERT INTO public.sites VALUES ('${S1}', '${OWNER}'), ('${S2}', '${OTHER}');
  `);
  assert.ok(FILE, 'migration *_ga4_external_conversions.sql exists');
  await pg.exec(readFileSync(new URL(FILE, MIG), 'utf8'));
  return pg;
}

async function run(pg, site, from, to) {
  const r = await pg.query(`INSERT INTO public.external_import_runs (site_id, source, date_from, date_to)
    VALUES ($1, 'ga4', $2, $3) RETURNING id`, [site, from, to]);
  return r.rows[0].id;
}
const row = (day, conversions, extra = {}) => ({
  day, event_name: 'generate_lead', source_medium: 'google / organic', device: 'desktop', page_path: '/contact',
  conversions, event_count: conversions, ...extra,
});
async function replace(pg, runId, rows, status = 'ok') {
  return (await pg.query(`SELECT public.replace_external_conversions($1, $2::jsonb, $3) AS n`,
    [runId, JSON.stringify(rows), status])).rows[0].n;
}
async function days(pg, site = S1) {
  return (await pg.query(`SELECT to_char(day, 'YYYY-MM-DD') AS day, conversions::int AS c
    FROM public.external_conversions_daily WHERE site_id = $1 ORDER BY day`, [site])).rows;
}

test('re-importing the same range replaces it, never adds', async () => {
  const pg = await db();
  await replace(pg, await run(pg, S1, '2026-10-01', '2026-10-02'), [row('2026-10-01', 3), row('2026-10-02', 4)]);
  await replace(pg, await run(pg, S1, '2026-10-01', '2026-10-02'), [row('2026-10-01', 5)]);
  assert.deepEqual(await days(pg), [{ day: '2026-10-01', c: 5 }]);
});

test('an overlapping range only replaces its own days', async () => {
  const pg = await db();
  await replace(pg, await run(pg, S1, '2026-10-01', '2026-10-07'),
    ['01', '02', '03', '04', '05', '06', '07'].map((d) => row(`2026-10-${d}`, 2)));
  await replace(pg, await run(pg, S1, '2026-10-05', '2026-10-11'), [row('2026-10-05', 9), row('2026-10-11', 1)]);
  assert.deepEqual(await days(pg), [
    { day: '2026-10-01', c: 2 }, { day: '2026-10-02', c: 2 }, { day: '2026-10-03', c: 2 }, { day: '2026-10-04', c: 2 },
    { day: '2026-10-05', c: 9 }, { day: '2026-10-11', c: 1 },
  ]);
});

test('rows outside the run range are ignored and equal keys are summed', async () => {
  const pg = await db();
  const id = await run(pg, S1, '2026-10-01', '2026-10-01');
  const n = await replace(pg, id, [row('2026-10-01', 2), row('2026-10-01', 3), row('2026-09-30', 7)], 'truncated');
  assert.equal(n, 1);
  assert.deepEqual(await days(pg), [{ day: '2026-10-01', c: 5 }]);
  const r = (await pg.query(`SELECT status, rows, finished_at IS NOT NULL AS done FROM public.external_import_runs WHERE id = $1`, [id])).rows[0];
  assert.deepEqual(r, { status: 'truncated', rows: 1, done: true });
});

test('a finished run cannot be replayed and the status is validated', async () => {
  const pg = await db();
  const id = await run(pg, S1, '2026-10-01', '2026-10-01');
  await replace(pg, id, [row('2026-10-01', 1)]);
  await assert.rejects(replace(pg, id, [row('2026-10-01', 8)]), /not running/);
  await assert.rejects(replace(pg, await run(pg, S1, '2026-10-01', '2026-10-01'), [], 'failed'), /invalid status/);
});

test('conversion_events refuses ga4_import rows', async () => {
  const pg = await db();
  await assert.rejects(pg.query(`INSERT INTO public.conversion_events (site_id, event_type) VALUES ($1, 'ga4_import')`, [S1]),
    /conversion_events_not_ga4_import/);
  await pg.query(`INSERT INTO public.conversion_events (site_id, event_type) VALUES ($1, 'form_submission')`, [S1]);
});

test('owners read only their own rows; signed-in users cannot write or call the RPC', async () => {
  const pg = await db();
  await replace(pg, await run(pg, S1, '2026-10-01', '2026-10-01'), [row('2026-10-01', 1)]);
  await asUser(pg, OWNER, async () => {
    assert.equal((await pg.query(`SELECT count(*)::int AS n FROM public.external_conversions_daily`)).rows[0].n, 1);
    assert.equal((await pg.query(`SELECT count(*)::int AS n FROM public.external_import_runs`)).rows[0].n, 1);
    await assert.rejects(pg.query(`INSERT INTO public.external_import_runs (site_id, source, date_from, date_to) VALUES ('${S1}', 'ga4', '2026-10-01', '2026-10-01')`));
    await assert.rejects(pg.query(`SELECT public.replace_external_conversions(gen_random_uuid(), '[]', 'ok')`));
  });
  await asUser(pg, OTHER, async () => {
    assert.equal((await pg.query(`SELECT count(*)::int AS n FROM public.external_conversions_daily`)).rows[0].n, 0);
    assert.equal((await pg.query(`SELECT count(*)::int AS n FROM public.external_import_runs`)).rows[0].n, 0);
  });
});

test('retention trims by the site cutoff, keeps runs 400 days and times out stuck runs', async () => {
  const pg = await db();
  await pg.query(`INSERT INTO public.gdpr_settings VALUES ($1, 30)`, [S1]);
  const old = (await pg.query(`SELECT (now() - interval '40 days')::date::text AS d`)).rows[0].d;
  const recent = (await pg.query(`SELECT (now() - interval '5 days')::date::text AS d`)).rows[0].d;
  await replace(pg, await run(pg, S1, old, recent), [row(old, 1), row(recent, 1)]);
  await replace(pg, await run(pg, S2, old, old), [row(old, 1)]);           // S2: default 365 days, kept
  const stuck = await run(pg, S1, recent, recent);
  await pg.query(`UPDATE public.external_import_runs SET started_at = now() - interval '2 hours' WHERE id = $1`, [stuck]);
  const ancient = await run(pg, S1, recent, recent);
  await pg.query(`UPDATE public.external_import_runs SET started_at = now() - interval '401 days', status = 'ok' WHERE id = $1`, [ancient]);

  const r = (await pg.query(`SELECT public.measurement_intel_retention() AS r`)).rows[0].r;
  assert.equal(r.external_conversions_daily, 1);
  assert.equal(r.external_import_runs, 1);
  assert.equal(r.runs_timed_out, 1);
  assert.deepEqual((await days(pg)).map((d) => d.day), [recent]);
  assert.equal((await days(pg, S2)).length, 1);
  assert.equal((await pg.query(`SELECT status FROM public.external_import_runs WHERE id = $1`, [stuck])).rows[0].status, 'failed');
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `node --test tests/foundation/ga4-external-conversions.test.mjs`
Expected: FAIL. Every test fails at `migration *_ga4_external_conversions.sql exists`.

- [ ] **Step 4: Write the migration**

Create the file from Step 1:

```sql
-- GA4 import target (spec 2026-12-16-measurement-intelligence-design.md §4).
-- GA4 conversions are stored per GA4 day (the property's own time zone: a vendor day, never a site day) in
-- external_conversions_daily, not in conversion_events. A re-import replaces the run's day range in one transaction,
-- so running any range again refreshes it instead of adding to it. Prod had 0 ga4_import rows when this was written.

CREATE TABLE IF NOT EXISTS public.external_import_runs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id     uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  source      text NOT NULL CHECK (source IN ('ga4')),
  date_from   date NOT NULL,
  date_to     date NOT NULL CHECK (date_to >= date_from),
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  status      text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'ok', 'truncated', 'failed')),
  rows        integer NOT NULL DEFAULT 0 CHECK (rows >= 0),
  error       text CHECK (error IS NULL OR length(error) <= 100)
);
CREATE INDEX IF NOT EXISTS external_import_runs_site ON public.external_import_runs (site_id, started_at DESC);

CREATE TABLE IF NOT EXISTS public.external_conversions_daily (
  site_id       uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  source        text NOT NULL CHECK (source IN ('ga4')),
  day           date NOT NULL,
  event_name    text NOT NULL CHECK (length(event_name) BETWEEN 1 AND 200),
  source_medium text NOT NULL DEFAULT '' CHECK (length(source_medium) <= 200),
  device        text NOT NULL DEFAULT '' CHECK (length(device) <= 50),
  page_path     text NOT NULL DEFAULT '/' CHECK (length(page_path) BETWEEN 1 AND 512),
  conversions   numeric NOT NULL CHECK (conversions >= 0),
  event_count   bigint NOT NULL DEFAULT 0 CHECK (event_count >= 0),
  -- SET NULL: runs are kept 400 days, daily rows as long as the site's retention.
  run_id        uuid REFERENCES public.external_import_runs(id) ON DELETE SET NULL,
  imported_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, source, day, event_name, source_medium, device, page_path)
);

ALTER TABLE public.external_import_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.external_conversions_daily ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Owners read import runs" ON public.external_import_runs;
CREATE POLICY "Owners read import runs" ON public.external_import_runs FOR SELECT TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));
DROP POLICY IF EXISTS "Owners read external conversions" ON public.external_conversions_daily;
CREATE POLICY "Owners read external conversions" ON public.external_conversions_daily FOR SELECT TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));
REVOKE ALL ON public.external_import_runs, public.external_conversions_daily FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.external_import_runs, public.external_conversions_daily TO authenticated;
GRANT ALL ON public.external_import_runs, public.external_conversions_daily TO service_role;

-- Replaces the run's site/source/day range with p_rows and closes the run. Rows outside the range are ignored;
-- rows that share a key after path masking are summed. A run can be finished once.
CREATE OR REPLACE FUNCTION public.replace_external_conversions(p_run_id uuid, p_rows jsonb, p_status text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_run public.external_import_runs%ROWTYPE;
  v_n   integer;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('ok', 'truncated') THEN
    RAISE EXCEPTION 'invalid status %', p_status;
  END IF;
  SELECT * INTO v_run FROM public.external_import_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND OR v_run.status <> 'running' THEN
    RAISE EXCEPTION 'run % is not running', p_run_id;
  END IF;
  -- Two imports of the same site and source run one after the other.
  PERFORM pg_advisory_xact_lock(hashtext('external_conversions:' || v_run.site_id::text || ':' || v_run.source));

  DELETE FROM public.external_conversions_daily
   WHERE site_id = v_run.site_id AND source = v_run.source AND day BETWEEN v_run.date_from AND v_run.date_to;

  INSERT INTO public.external_conversions_daily
    (site_id, source, day, event_name, source_medium, device, page_path, conversions, event_count, run_id)
  SELECT v_run.site_id, v_run.source, x.day, x.event_name, coalesce(x.source_medium, ''), coalesce(x.device, ''),
         coalesce(nullif(x.page_path, ''), '/'), sum(x.conversions), sum(coalesce(x.event_count, 0)), v_run.id
    FROM jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb))
         AS x(day date, event_name text, source_medium text, device text, page_path text, conversions numeric, event_count bigint)
   WHERE x.day BETWEEN v_run.date_from AND v_run.date_to
     AND coalesce(x.event_name, '') <> '' AND x.conversions > 0
   GROUP BY x.day, x.event_name, coalesce(x.source_medium, ''), coalesce(x.device, ''), coalesce(nullif(x.page_path, ''), '/');
  GET DIAGNOSTICS v_n = ROW_COUNT;

  UPDATE public.external_import_runs SET status = p_status, rows = v_n, finished_at = now() WHERE id = v_run.id;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.replace_external_conversions(uuid, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_external_conversions(uuid, jsonb, text) TO service_role;

-- First-party conversion counts never mix in imported rows again (every reader of conversion_events counts rows).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conversion_events_not_ga4_import') THEN
    ALTER TABLE public.conversion_events
      ADD CONSTRAINT conversion_events_not_ga4_import CHECK (event_type <> 'ga4_import');
  END IF;
END $$;

-- Retention for Measurement Intelligence tables (later PRs redefine this function to add theirs). Same site cutoff
-- as run_data_retention(): gdpr_settings.data_retention_days, default 365.
CREATE OR REPLACE FUNCTION public.measurement_intel_retention()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_timed_out bigint;
  v_daily     bigint;
  v_runs      bigint;
BEGIN
  -- A function that died mid-import leaves its run 'running'; close it so it can never be finished later.
  UPDATE public.external_import_runs SET status = 'failed', error = 'timeout', finished_at = now()
   WHERE status = 'running' AND started_at < now() - interval '1 hour';
  GET DIAGNOSTICS v_timed_out = ROW_COUNT;

  DELETE FROM public.external_conversions_daily e
   USING public.sites s LEFT JOIN public.gdpr_settings g ON g.site_id = s.id
   WHERE e.site_id = s.id AND e.day < (now() - make_interval(days => coalesce(g.data_retention_days, 365)))::date;
  GET DIAGNOSTICS v_daily = ROW_COUNT;

  DELETE FROM public.external_import_runs WHERE started_at < now() - interval '400 days';
  GET DIAGNOSTICS v_runs = ROW_COUNT;

  RETURN jsonb_build_object('external_conversions_daily', v_daily, 'external_import_runs', v_runs,
                            'runs_timed_out', v_timed_out);
END;
$$;
REVOKE ALL ON FUNCTION public.measurement_intel_retention() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.measurement_intel_retention() TO service_role;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('measurement-intel-retention', '25 4 * * *', 'SELECT public.measurement_intel_retention()');
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `node --test tests/foundation/ga4-external-conversions.test.mjs`
Expected: PASS (7 tests).

- [ ] **Step 6: Run the migration guards**

Run: `node --test tests/foundation/migration-dates.test.mjs tests/foundation/edge-function-tables.test.mjs tests/foundation/site-timezone.test.mjs`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add supabase/migrations/*_ga4_external_conversions.sql tests/foundation/ga4-external-conversions.test.mjs
git commit -m "feat(ga4): external_conversions_daily with replace-per-range import runs"
```

---

### Task 2: Pure GA4 daily helpers

**Files:**
- Create: `supabase/functions/ga4-import/daily.ts`
- Test: `tests/foundation/ga4-import-daily.test.mjs`

**Interfaces:**
- Consumes: `cleanPath(url: URL): string` and `cleanText(value, max): string` from `supabase/functions/_shared/aggregate.js`.
- Produces (used by Task 3):
  - `export const PAGE_SIZE = 10_000; export const MAX_PAGES = 5;`
  - `export interface DailyRow { day: string; event_name: string; source_medium: string; device: string; page_path: string; conversions: number; event_count: number }`
  - `export function ga4Day(value: string): string | null` (`'20261001'` → `'2026-10-01'`)
  - `export function maskedPath(pagePath: string): string`
  - `export function dailyRows(reportRows: any[], range: { startDate: string; endDate: string }): DailyRow[]`. The dimension order is `date, pagePath, eventName, sessionSourceMedium, deviceCategory`; the metric order is `eventCount, conversions`.
  - `export async function fetchAllPages(fetchPage: (offset: number) => Promise<any>): Promise<{ rows: any[]; truncated: boolean }>`

- [ ] **Step 1: Write the failing test**

Create `tests/foundation/ga4-import-daily.test.mjs`:

```js
// ga4-import/daily.ts: GA4 rows → masked daily rows; paging stops at 5 pages and reports truncation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dailyRows, fetchAllPages, ga4Day, maskedPath, MAX_PAGES, PAGE_SIZE } from '../../supabase/functions/ga4-import/daily.ts';

const RANGE = { startDate: '2026-10-01', endDate: '2026-10-07' };
const gaRow = (date, path, event, sm, device, eventCount, conversions) => ({
  dimensionValues: [date, path, event, sm, device].map((value) => ({ value })),
  metricValues: [eventCount, conversions].map((value) => ({ value: String(value) })),
});

test('ga4Day parses YYYYMMDD and rejects anything else', () => {
  assert.equal(ga4Day('20261001'), '2026-10-01');
  assert.equal(ga4Day('2026-10-01'), null);
  assert.equal(ga4Day('(other)'), null);
});

test('maskedPath drops the query string and masks IDs', () => {
  assert.equal(maskedPath('/thanks?email=a@b.se'), '/thanks');
  assert.equal(maskedPath('/order/123456/receipt'), '/order/:id/receipt');
  assert.equal(maskedPath(''), '/');
});

test('one row per GA4 day; masked duplicates are summed', () => {
  const rows = dailyRows([
    gaRow('20261001', '/order/123456', 'purchase', 'google / cpc', 'mobile', 2, 1),
    gaRow('20261001', '/order/234567', 'purchase', 'google / cpc', 'mobile', 3, 2),
    gaRow('20261002', '/contact', 'generate_lead', 'direct / (none)', 'desktop', 1, 1),
  ], RANGE);
  assert.deepEqual(rows, [
    { day: '2026-10-01', event_name: 'purchase', source_medium: 'google / cpc', device: 'mobile', page_path: '/order/:id', conversions: 3, event_count: 5 },
    { day: '2026-10-02', event_name: 'generate_lead', source_medium: 'direct / (none)', device: 'desktop', page_path: '/contact', conversions: 1, event_count: 1 },
  ]);
});

test('rows without conversions, outside the range or without an event name are skipped', () => {
  const rows = dailyRows([
    gaRow('20261001', '/', 'page_view', 'x', 'desktop', 50, 0),
    gaRow('20260930', '/', 'purchase', 'x', 'desktop', 1, 1),
    gaRow('20261001', '/', '(not set)', 'x', 'desktop', 1, 1),
    gaRow('bad', '/', 'purchase', 'x', 'desktop', 1, 1),
  ], RANGE);
  assert.deepEqual(rows, []);
});

test('identifying source/medium is blanked, identifying event names are skipped', () => {
  const rows = dailyRows([
    gaRow('20261001', '/', 'purchase', 'jane@example.com / email', 'desktop', 1, 1),
    gaRow('20261001', '/', 'lead_jane@example.com', 'x', 'desktop', 1, 1),
  ], RANGE);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source_medium, '');
});

test('fetchAllPages pages by offset until GA4 has no more rows', async () => {
  const offsets = [];
  const res = await fetchAllPages(async (offset) => {
    offsets.push(offset);
    const left = 15_000 - offset;
    return { rowCount: 15_000, rows: Array.from({ length: Math.min(PAGE_SIZE, left) }, () => ({})) };
  });
  assert.deepEqual(offsets, [0, PAGE_SIZE]);
  assert.equal(res.rows.length, 15_000);
  assert.equal(res.truncated, false);
});

test('fetchAllPages stops after MAX_PAGES and reports truncation', async () => {
  let calls = 0;
  const res = await fetchAllPages(async () => { calls++; return { rowCount: 999_999, rows: Array.from({ length: PAGE_SIZE }, () => ({})) }; });
  assert.equal(calls, MAX_PAGES);
  assert.equal(res.truncated, true);
});

test('fetchAllPages handles an empty report', async () => {
  assert.deepEqual(await fetchAllPages(async () => ({})), { rows: [], truncated: false });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/foundation/ga4-import-daily.test.mjs`
Expected: FAIL with `Cannot find module …/ga4-import/daily.ts`.

- [ ] **Step 3: Write the implementation**

Create `supabase/functions/ga4-import/daily.ts`:

```ts
// GA4 report rows → one row per GA4 day, event, source/medium, device and masked page path
// (spec 2026-12-16 §4). Pure: ga4-import and the foundation tests import it.
import { cleanPath, cleanText } from '../_shared/aggregate.js';

/** Rows per runReport page, and the most pages one import reads. */
export const PAGE_SIZE = 10_000;
export const MAX_PAGES = 5;

export interface DailyRow {
  day: string;
  event_name: string;
  source_medium: string;
  device: string;
  page_path: string;
  conversions: number;
  event_count: number;
}

/** GA4 'YYYYMMDD' → 'YYYY-MM-DD' (a vendor day in the property's time zone), or null. */
export function ga4Day(value: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** GA4 pagePath without query string, ID-like segments masked as ':id'. */
export function maskedPath(pagePath: string): string {
  try {
    return cleanPath(new URL(pagePath || '/', 'https://ga4.invalid'));
  } catch {
    return '/';
  }
}

/**
 * Dimensions in request order: date, pagePath, eventName, sessionSourceMedium, deviceCategory.
 * Metrics: eventCount, conversions. Rows without conversions, outside the range or with an empty or
 * identifying event name are dropped; identifying source/medium text becomes ''.
 */
// deno-lint-ignore no-explicit-any
export function dailyRows(reportRows: any[], range: { startDate: string; endDate: string }): DailyRow[] {
  const out = new Map<string, DailyRow>();
  for (const row of reportRows) {
    // deno-lint-ignore no-explicit-any
    const dims: string[] = (row?.dimensionValues ?? []).map((v: any) => String(v?.value ?? ''));
    // deno-lint-ignore no-explicit-any
    const metrics: string[] = (row?.metricValues ?? []).map((v: any) => String(v?.value ?? '0'));
    const [date = '', pagePath = '', eventName = '', sourceMedium = '', device = ''] = dims;
    const day = ga4Day(date);
    const conversions = Number(metrics[1]);
    if (!day || day < range.startDate || day > range.endDate || !(conversions > 0)) continue;
    const event = eventName === '(not set)' ? '' : cleanText(eventName, 200);
    if (!event) continue;

    const r: DailyRow = {
      day,
      event_name: event,
      source_medium: cleanText(sourceMedium, 200),
      device: cleanText(device, 50),
      page_path: maskedPath(pagePath),
      conversions: 0,
      event_count: 0,
    };
    const key = [r.day, r.event_name, r.source_medium, r.device, r.page_path].join('\u001f');
    const acc = out.get(key) ?? r;
    acc.conversions += conversions;
    acc.event_count += Math.max(0, Math.trunc(Number(metrics[0])) || 0);
    out.set(key, acc);
  }
  return [...out.values()];
}

/** Reads runReport pages by offset until GA4 has no more rows, at most MAX_PAGES. */
// deno-lint-ignore no-explicit-any
export async function fetchAllPages(fetchPage: (offset: number) => Promise<any>): Promise<{ rows: any[]; truncated: boolean }> {
  // deno-lint-ignore no-explicit-any
  const rows: any[] = [];
  let total = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await fetchPage(page * PAGE_SIZE);
    // deno-lint-ignore no-explicit-any
    const got: any[] = res?.rows ?? [];
    total = Number(res?.rowCount ?? got.length) || 0;
    rows.push(...got);
    if (got.length < PAGE_SIZE || rows.length >= total) return { rows, truncated: false };
  }
  return { rows, truncated: rows.length < total };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test tests/foundation/ga4-import-daily.test.mjs`
Expected: PASS (8 tests).

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/ga4-import/daily.ts tests/foundation/ga4-import-daily.test.mjs
git commit -m "feat(ga4): pure daily-row and paging helpers for ga4-import"
```

---

### Task 3: Wire ga4-import to the RPC, plus the boundary test and UI toast

**Files:**
- Modify: `supabase/functions/ga4-import/index.ts`. Replace lines 13-16 (constants), 69-79 (handler body after the site lookup), 86-137 (`fetchGA4Analytics`) and 197-285 (`rowKey`, `processGA4Data`).
- Modify: `src/components/dashboard/GoogleAnalyticsIntegration.tsx:166-171`
- Modify: `CLAUDE.md` (Conversion & Attribution section)
- Test: `tests/foundation/ga4-import-target.test.mjs` (create); `tests/foundation/ga4-kpi-access.test.mjs` (existing, must stay green)

**Interfaces:**
- Consumes: `replace_external_conversions(p_run_id, p_rows, p_status)` (Task 1); `dailyRows`, `fetchAllPages`, `PAGE_SIZE` (Task 2).
- Produces: a ga4-import response `{ success: true, data: { runId: string, status: 'ok'|'truncated', rows: number, stored: number, days: number, conversions: number } }`.

- [ ] **Step 1: Write the failing boundary test**

Create `tests/foundation/ga4-import-target.test.mjs`:

```js
// GA4 conversions live in external_conversions_daily (spec 2026-12-16 §4). No function or dashboard file may write
// or read conversion_events rows of type ga4_import, and ga4-import must store through the replace RPC.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === 'node_modules' ? [] : files(p);
    return /\.(ts|tsx|js|mjs)$/.test(name) ? [p] : [];
  });
}

test('no function or dashboard file mentions the ga4_import event type', () => {
  const hits = [...files(join(ROOT, 'supabase/functions')), ...files(join(ROOT, 'src'))]
    .filter((f) => readFileSync(f, 'utf8').includes('ga4_import'));
  assert.deepEqual(hits, []);
});

test('ga4-import stores through replace_external_conversions and never touches conversion_events', () => {
  const src = readFileSync(join(ROOT, 'supabase/functions/ga4-import/index.ts'), 'utf8');
  assert.match(src, /rpc\('replace_external_conversions'/);
  assert.doesNotMatch(src, /from\('conversion_events'\)/);
  assert.match(src, /name: 'date'/, 'GA4 request carries the date dimension');
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test tests/foundation/ga4-import-target.test.mjs`
Expected: FAIL. Hits list `supabase/functions/ga4-import/index.ts`, and the RPC is not called.

- [ ] **Step 3: Rewrite ga4-import**

In `supabase/functions/ga4-import/index.ts`:

(a) Add the import after line 6:

```ts
import { dailyRows, fetchAllPages, PAGE_SIZE } from './daily.ts';
```

(b) Replace lines 13-16 with:

```ts
/** Longest range one import may ask GA4 for. */
const MAX_IMPORT_DAYS = 92;
```

(c) Replace lines 69-79 (from `const ga4Data = await fetchGA4Analytics({` through the success `return json(...)`) with the block below. The access token is fetched **before** the run row is created, so missing credentials still answer `ga4_credentials_missing` (`ga4-kpi-access.test.mjs`).

```ts
    const accessToken = await getGA4AccessToken();

    const { data: run, error: runError } = await supabase
      .from('external_import_runs')
      .insert({ site_id: siteId, source: 'ga4', date_from: range.startDate, date_to: range.endDate })
      .select('id')
      .single();
    if (runError || !run) {
      console.error('[ga4-import] run insert failed', runError?.code ?? '');
      throw new GA4Error('internal_error', 500);
    }

    try {
      const report = await fetchGA4Report({
        accessToken,
        propertyId: siteData.ga_property_id,
        startDate: range.startDate,
        endDate: range.endDate,
        domain: siteData.domain,
      });
      const rows = dailyRows(report.rows, range);
      const status = report.truncated ? 'truncated' : 'ok';
      const { data: stored, error } = await supabase.rpc('replace_external_conversions', {
        p_run_id: run.id, p_rows: rows, p_status: status,
      });
      if (error) {
        console.error('[ga4-import] replace failed', error.code ?? '');
        throw new GA4Error('internal_error', 500);
      }
      const data = {
        runId: run.id,
        status,
        rows: report.rows.length,
        stored: Number(stored ?? 0),
        days: new Set(rows.map((r) => r.day)).size,
        conversions: rows.reduce((n, r) => n + r.conversions, 0),
      };
      console.log('[ga4-import] done', { status, rows: data.rows, stored: data.stored });
      return json({ success: true, data, message: 'GA4 data imported' });
    } catch (error) {
      await supabase.from('external_import_runs')
        .update({ status: 'failed', finished_at: new Date().toISOString(), error: error instanceof GA4Error ? error.code : 'internal_error' })
        .eq('id', run.id)
        .eq('status', 'running');
      throw error;
    }
```

(d) Replace `fetchGA4Analytics` (lines 86-137) with:

```ts
async function fetchGA4Report({
  accessToken,
  propertyId,
  startDate,
  endDate,
  domain,
}: {
  accessToken: string;
  propertyId: string;
  startDate: string;
  endDate: string;
  domain: string;
}) {
  const apiUrl = `https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`;

  return await fetchAllPages(async (offset) => {
    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        dateRanges: [{ startDate, endDate }],
        // Order matters: dailyRows() reads dimensions and metrics by position.
        dimensions: [
          { name: 'date' },
          { name: 'pagePath' },
          { name: 'eventName' },
          { name: 'sessionSourceMedium' },
          { name: 'deviceCategory' },
        ],
        metrics: [{ name: 'eventCount' }, { name: 'conversions' }],
        dimensionFilter: {
          filter: { fieldName: 'hostName', stringFilter: { matchType: 'CONTAINS', value: domain } },
        },
        metricFilter: {
          filter: { fieldName: 'conversions', numericFilter: { operation: 'GREATER_THAN', value: { doubleValue: 0 } } },
        },
        orderBys: [{ dimension: { dimensionName: 'date' } }],
        limit: PAGE_SIZE,
        offset,
      }),
    });
    if (!response.ok) throw await upstreamError(response, 'ga4-import runReport');
    return await response.json();
  });
}
```

(e) Delete `rowKey` and `processGA4Data` (lines 197-285). `getGA4AccessToken` and `base64url` stay as they are.

- [ ] **Step 4: Update the UI toast**

In `src/components/dashboard/GoogleAnalyticsIntegration.tsx`, replace lines 166-171 (the `if (data.success) { toast({ … }) }` block's toast) with:

```tsx
      if (data.success) {
        const d = data.data;
        toast({
          title: "✅ Test complete!",
          description: `GA4: ${d.conversions} conversions on ${d.days} GA4 days stored for the last 7 days.`
            + (d.status === 'truncated' ? ' GA4 returned more rows than one import reads; the newest days may be incomplete.' : ''),
        });
```

The closing `}` and the `else` branch stay as they are. `VendorDaysNote` at line 203 already labels GA4 days.

- [ ] **Step 5: Add the convention line to CLAUDE.md**

In `CLAUDE.md`, under `## Conversion & Attribution (added 2026-06-24)`, add this paragraph after the `### New tables` table:

```markdown
### GA4 import target (2026-12-16)
`ga4-import` writes `external_conversions_daily` (one row per GA4 day = vendor day, event, source/medium, device,
masked path) through `replace_external_conversions`: a re-import replaces its day range. Runs are logged in
`external_import_runs`. `conversion_events` refuses `event_type = 'ga4_import'` (CHECK); `ga4-import-target.test.mjs`
fails if any code mentions it. Retention: `measurement_intel_retention()` (site cutoff; runs 400 days).
```

- [ ] **Step 6: Run the GA4 tests**

Run: `node --test tests/foundation/ga4-import-target.test.mjs tests/foundation/ga4-kpi-access.test.mjs tests/foundation/ga4-import-daily.test.mjs tests/foundation/edge-function-tables.test.mjs`
Expected: PASS. If `ga4-kpi-access` "lets an organization admin through" fails, check that the token fetch still comes before the run insert. With an empty `GA4_SERVICE_ACCOUNT_KEY` it throws `ga4_credentials_missing` after the `sites` lookup.

- [ ] **Step 7: Full suites, type check, build**

Run: `npm run test:foundation && npm run test:unit && npx tsc --noEmit -p tsconfig.app.json && npm run build`
Expected: all green. The build includes the ontology `--check` and the SRI pin, and neither is affected.

- [ ] **Step 8: Commit**

```bash
git add supabase/functions/ga4-import/index.ts src/components/dashboard/GoogleAnalyticsIntegration.tsx CLAUDE.md tests/foundation/ga4-import-target.test.mjs
git commit -m "fix(ga4): import per GA4 day into external_conversions_daily, replace per range"
```

---

### Task 4: Ship

- [ ] **Step 1: PR**

Push the branch `feat/mi-pr0-ga4-import`. Open a PR titled "GA4 import: daily rows in external_conversions_daily (MI PR 0)" that links spec §4. The body ends with the attribution line.

- [ ] **Step 2: After CI is green — merge, push the DB, deploy**

```bash
gh pr merge --merge
git checkout main && git pull
supabase db push --remote --yes
supabase functions deploy ga4-import
npm run build
```

Copy `dist/` to the main checkout's `dist/` if you built in a worktree. The user uploads it by FTP; check the live site once afterwards, never poll.

- [ ] **Step 3: Verify in prod (read-only)**

Run: `supabase db query --remote --read-only "select conname from pg_constraint where conname = 'conversion_events_not_ga4_import'"`
Expected: one row. If a site has a GA4 property, the user clicks "Test" in Settings → Integrations → GA4. `select status, rows from external_import_runs order by started_at desc limit 1` should then show `ok` or `truncated`.
