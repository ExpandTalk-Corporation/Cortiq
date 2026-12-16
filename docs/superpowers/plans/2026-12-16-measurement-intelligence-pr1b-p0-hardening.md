# Measurement Intelligence PR 1b — P0 hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the P0 gaps from spec rev 2 before the detector is built: a GA4 import run contract that cannot lose
newer data, series coverage graded per collector, API keys that stop working when their site changes owner, and an
evidence shape that is safe to show and to confirm from.

**Architecture:** Three idempotent migrations (one per concern, because each PGlite fixture loads different tables),
two small edits in `ga4-import`, and two pure TypeScript catalogue files (`series.ts`, `evidence.ts`) with tests.
Everything reuses existing tables, functions and callers; nothing new runs on a schedule.

**Tech Stack:** Postgres (Supabase, plpgsql), Deno Edge Functions (TypeScript), node:test + PGlite.

**Spec:** `docs/superpowers/specs/2026-12-16-measurement-intelligence-design.md` (rev 2) — §4.2 run contract,
§5.4 material settings, §6 evidence, §7.2 coverage per collector, §11.2 key ownership.

## Global Constraints

- Migration versions only from `node scripts/next-migration.mjs <name>`, run once per migration, in task order. Never
  "latest + 1 day". Expected names: `…_ga4_run_contract.sql`, `…_measurement_series_collectors.sql`,
  `…_api_key_site_owner.sql`.
- Every migration is idempotent (`IF NOT EXISTS`, `CREATE OR REPLACE`, `DROP … IF EXISTS`): db push may re-run it, and
  `scripts/mcp-test/apply-fixtures.sh` re-runs migrations ≥ 20261224000000 on the local stack.
- Read RPCs keep the site time zone header: `SET search_path = '' SET "TimeZone" = 'UTC'` and the first initialiser
  `v_site_tz text := public.use_site_timezone(p_site_id);` (`site-timezone.test.mjs`).
- `get_import_coverage` uses vendor days (GA4 property days): no time zone switch, labelled as vendor days wherever
  it is shown later.
- SECURITY DEFINER functions: `search_path = ''`, fully qualified names, grants to `service_role` only.
- `coverage` is `measured` / `not_measured` / `unknown`; value is null unless measured, never a stand-in 0.
- Evidence never holds raw values: `page` is a path without query or fragment; no URLs, emails, IDs or free text.
- No customer names, tested sites, people or IDs in code, tests, fixtures or docs. Synthetic UUIDs only.
- Code, comments, docs and UI copy in English.

## Review Focus

1. **A key whose site moves to another owner while a request is in flight.** Expected: the next call is 401; the old
   owner's key never reads the new owner's data. Pinned in Task 5 (PGlite transfer test + MCP e2e `XFER`).
2. **A GA4 import that GA4 truncates before a single day is complete.** Expected: nothing is deleted, the run is
   `truncated` with `complete_through` null, and coverage stays `unknown` for the range. Today `completeThrough([] ,
   true)` returns null and the RPC then replaces the whole range. Pinned in Task 3 (`replaceThrough` unit test + RPC
   test "truncated with p_through before the range").
3. **A day where the beacon is silent but the tracker sent page views (or the reverse).** Expected: the silent
   collector's series is `unknown`, not a measured zero. Pinned in Task 4.
4. **Two imports started at the same time for one site (double click, retry).** Expected: the second gets a clear
   409 `import_running`, never a 500 and never a second running row. Pinned in Task 3 (unique index test + static
   check on the 23505 branch).
5. **Evidence carrying a full URL or a query string as `page`.** Expected: rejected by `isDiagnosticEvidence`, so it
   never reaches a card, a tool or the AI. Pinned in Task 2.

---

### Task 1: Collector per series and material settings (`series.ts`)

**Files:**
- Modify: `supabase/functions/_shared/measurement-intel/series.ts`
- Test: `tests/foundation/measurement-intel-types.test.mjs`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `export type Collector = 'tracker' | 'aggregate_beacon' | 'banner' | 'server_adapter' | 'import'` (re-exported
    from `evidence.ts` in Task 2; defined here first, moved in Task 2 — see Task 2 Step 3).
  - `SeriesDef.collector: Collector`.
  - `export const MATERIAL_SETTINGS: readonly string[]` — the settings whose change is "material" (§5.4).
  - Task 4's SQL `v_collector` CASE must match `SERIES[k].collector` (tested in Task 4).

- [ ] **Step 1: Write the failing test** — append to `tests/foundation/measurement-intel-types.test.mjs`
  (add `MATERIAL_SETTINGS, CHANGE_SERIES, SERIES` to its existing `series.ts` import; add one if there is none):

```js
test('every series names its collector', () => {
  const want = {
    sessions: 'tracker', page_views: 'tracker', form_starts: 'tracker', form_completions: 'tracker',
    form_completion_rate: 'tracker', goal_conversions: 'tracker', aggregate_visits: 'aggregate_beacon',
    consent_choices: 'banner', analytics_accept_rate: 'banner', server_hits: 'server_adapter',
  };
  assert.deepEqual(Object.fromEntries(Object.entries(SERIES).map(([k, d]) => [k, d.collector])), want);
});

test('material settings are known changes that move at least one series', () => {
  assert.deepEqual([...MATERIAL_SETTINGS].sort(), ['aggregate_measurement', 'consent_cmp', 'consent_setup',
    'conversion_goals', 'cookie_consent_enabled', 'cookiefree_method', 'cookiefree_mode', 'session_timeout_minutes',
    'timezone', 'tracking_mode']);
  for (const s of MATERIAL_SETTINGS) {
    assert.ok(Object.hasOwn(CHANGE_SERIES, s), `${s} is in CHANGE_SERIES`);
    const v = CHANGE_SERIES[s];
    assert.ok(v === 'all' || v.length > 0, `${s} moves a series`);
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/foundation/measurement-intel-types.test.mjs`
Expected: FAIL — `MATERIAL_SETTINGS` is not exported / `collector` undefined.

- [ ] **Step 3: Implement** — in `series.ts`:

```ts
/** Which piece of CortIQ writes the series (§7.2): coverage asks whether THAT collector was alive. */
export type Collector = 'tracker' | 'aggregate_beacon' | 'banner' | 'server_adapter' | 'import';
```

Add `collector: Collector;` to `SeriesDef` (after `source`) and set it on every entry of `SERIES`:
sessions, page_views, form_starts, form_completions, form_completion_rate, goal_conversions → `'tracker'`;
aggregate_visits → `'aggregate_beacon'`; consent_choices, analytics_accept_rate → `'banner'`;
server_hits → `'server_adapter'`. After `CHANGE_SERIES` add:

```ts
/** Settings whose change is material (§5.4): the diagnosis may name them as a cause and the card always shows them. */
export const MATERIAL_SETTINGS = ['tracking_mode', 'aggregate_measurement', 'consent_setup', 'consent_cmp',
  'cookie_consent_enabled', 'cookiefree_mode', 'cookiefree_method', 'timezone', 'session_timeout_minutes',
  'conversion_goals'] as const;
```

Update the header comment's first line list: "get_measurement_series() grades coverage by `collector`".

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/foundation/measurement-intel-types.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/measurement-intel/series.ts tests/foundation/measurement-intel-types.test.mjs
git commit -m "feat(mi): collector per series and material settings"
```

---

### Task 2: Evidence v2 and the contract test (`evidence.ts`)

**Files:**
- Modify: `supabase/functions/_shared/measurement-intel/evidence.ts`
- Modify: `supabase/functions/_shared/measurement-intel/series.ts` (import `Collector`)
- Create: `tests/foundation/evidence-contract.test.mjs`

**Interfaces:**
- Consumes: Task 1's `Collector` union (values must stay identical).
- Produces:
  - `export const COLLECTORS = ['tracker', 'aggregate_beacon', 'banner', 'server_adapter', 'import'] as const;`
  - `export type Collector = typeof COLLECTORS[number];` (series.ts now does `import type { Collector } from './evidence.ts'`
    and `export type { Collector }`).
  - `DiagnosticEvidence.subject` gains `collector?: Collector; page?: string; checkKey?: string`.
  - `DiagnosticEvidence.direct?: boolean`.
  - `export const DIRECT_EVIDENCE_RULES = ['uptime.down', 'uptime.snippet_missing', 'import.failed',
    'tracking_check.tags.expected'] as const;`
  - `export const EVIDENCE_SCHEMA_VERSION = 2;`
  - PR 2's adapters must produce evidence that passes `isDiagnosticEvidence` and matches the fixtures here.

- [ ] **Step 1: Write the failing test** — create `tests/foundation/evidence-contract.test.mjs`:

```js
// Evidence contract (spec 2026-12-16 §6): one fixture per existing source shows the shape PR 2's adapters must
// produce; direct evidence is observed, confirmed and from a listed rule; subjects never carry raw values.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COLLECTORS, DIRECT_EVIDENCE_RULES, EVIDENCE_SCHEMA_VERSION, isDiagnosticEvidence }
  from '../../supabase/functions/_shared/measurement-intel/evidence.ts';
import { SERIES } from '../../supabase/functions/_shared/measurement-intel/series.ts';

const RUN = '00000000-0000-4000-9000-000000000001';
const base = { period: { from: '2026-12-01', to: '2026-12-01' }, rulesVersion: 'mi-1' };

// A Tracking Check finding { checkKey: 'tags.expected', status: 'fail', evidence: { pages: ['/contact'] } }.
const trackingCheck = {
  ...base, id: 'e1', kind: 'tracking_check_finding', source: 'tracking_check',
  subject: { collector: 'tracker', page: '/contact', checkKey: 'tags.expected' },
  level: 'observed', confidence: 'confirmed', ruleId: 'tracking_check.tags.expected', direct: true,
  refs: [{ table: 'tracking_check_runs', id: RUN }],
};
// A measurement health check { key: 'uptime', status: 'broken' }.
const healthCheck = {
  ...base, id: 'e2', kind: 'health_check', source: 'measurement_health', subject: { checkKey: 'uptime' },
  level: 'observed', confidence: 'suspected', ruleId: 'health.uptime',
};
// An open uptime_alerts row { kind: 'down' }.
const uptime = {
  ...base, id: 'e3', kind: 'existing_alert', source: 'uptime_alerts', subject: { collector: 'tracker' },
  level: 'observed', confidence: 'confirmed', ruleId: 'uptime.down', direct: true,
  refs: [{ table: 'uptime_alerts', id: '42' }],
};

test('schema version is 2', () => assert.equal(EVIDENCE_SCHEMA_VERSION, 2));

test('fixtures from each existing source pass the shape check', () => {
  for (const e of [trackingCheck, healthCheck, uptime]) assert.ok(isDiagnosticEvidence(e), e.kind);
});

test('direct evidence is observed, confirmed and from a listed rule', () => {
  assert.ok(!isDiagnosticEvidence({ ...uptime, level: 'inferred', confidence: 'suspected' }));
  assert.ok(!isDiagnosticEvidence({ ...uptime, level: 'configuration' }));
  assert.ok(!isDiagnosticEvidence({ ...uptime, confidence: 'suspected' }));
  assert.ok(!isDiagnosticEvidence({ ...healthCheck, confidence: 'confirmed', direct: true }), 'health.* is not direct');
  assert.ok(!isDiagnosticEvidence({ ...uptime, direct: 'yes' }));
  assert.ok(isDiagnosticEvidence({ ...uptime, direct: false }));
});

test('page is a path without query or fragment; collector is known', () => {
  const sub = (s) => ({ ...trackingCheck, subject: { ...trackingCheck.subject, ...s } });
  assert.ok(!isDiagnosticEvidence(sub({ page: '/contact?q=x' })));
  assert.ok(!isDiagnosticEvidence(sub({ page: '/contact#top' })));
  assert.ok(!isDiagnosticEvidence(sub({ page: 'https://example.test/contact' })));
  assert.ok(!isDiagnosticEvidence(sub({ page: '' })));
  assert.ok(!isDiagnosticEvidence(sub({ collector: 'gtm' })));
  assert.ok(!isDiagnosticEvidence(sub({ checkKey: '' })));
});

test('every series collector is a known collector', () => {
  for (const d of Object.values(SERIES)) assert.ok(COLLECTORS.includes(d.collector), d.collector);
});

test('each direct Tracking Check rule names a check key the engine emits', () => {
  const tags = readFileSync(new URL('../../supabase/functions/_shared/tracking-check/assess/tags.ts', import.meta.url), 'utf8');
  for (const r of DIRECT_EVIDENCE_RULES.filter((x) => x.startsWith('tracking_check.'))) {
    assert.ok(tags.includes(`'${r.slice('tracking_check.'.length)}'`), r);
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/foundation/evidence-contract.test.mjs`
Expected: FAIL — `COLLECTORS` / `DIRECT_EVIDENCE_RULES` / `EVIDENCE_SCHEMA_VERSION` not exported.

- [ ] **Step 3: Implement** — in `evidence.ts` (keep "No imports"):

```ts
export const EVIDENCE_SCHEMA_VERSION = 2;

/** Which piece of CortIQ produced a signal (§7.2). series.ts reads this union. */
export const COLLECTORS = ['tracker', 'aggregate_beacon', 'banner', 'server_adapter', 'import'] as const;
export type Collector = typeof COLLECTORS[number];

/**
 * Rules whose evidence observes the CortIQ collector itself (§6, §9): only these may set `direct: true`, and only
 * direct evidence can make an incident `confirmed`. A Tracking Check finding is direct only when its status is
 * 'fail'; PR 2 adds keys as it maps them.
 */
export const DIRECT_EVIDENCE_RULES = ['uptime.down', 'uptime.snippet_missing', 'import.failed',
  'tracking_check.tags.expected'] as const;
```

Interface: `subject: { metric?: string; dimension?: string; value?: string; goalId?: string; formId?: string;
collector?: Collector; page?: string; checkKey?: string };` and after `refs`: `direct?: boolean;  // see
DIRECT_EVIDENCE_RULES`.

Replace `SUBJECT_KEYS` and the subject loop, and add the direct check before `return true`:

```ts
const SUBJECT_KEYS = ['metric', 'dimension', 'value', 'goalId', 'formId', 'collector', 'page', 'checkKey'];
// A site path only: no scheme/host, query or fragment can carry an ID or an email.
const isPage = (s: string) => s.startsWith('/') && !/[?#]/.test(s);
```

```ts
  for (const [k, v] of Object.entries(e.subject)) {
    if (!SUBJECT_KEYS.includes(k) || typeof v !== 'string' || v === '') return false;
    if (k === 'collector' && !(COLLECTORS as readonly string[]).includes(v)) return false;
    if (k === 'page' && !isPage(v)) return false;
  }
```

```ts
  if (e.direct !== undefined) {
    if (typeof e.direct !== 'boolean') return false;
    if (e.direct && (e.level !== 'observed' || e.confidence !== 'confirmed'
      || !(DIRECT_EVIDENCE_RULES as readonly string[]).includes(e.ruleId as string))) return false;
  }
```

Note: `v === ''` is now rejected for every subject key. Check `tests/foundation/measurement-intel-types.test.mjs`
still passes (its `ok` fixture uses non-empty values); if one of its accept cases uses an empty string, that case was
accepting a meaningless subject — move it to the reject list.

In `series.ts`, delete the `Collector` type from Task 1 and add at the top (after the header comment):

```ts
import type { Collector } from './evidence.ts';
export type { Collector };
```

Change the header line "No imports." to "Imports only the Collector type from evidence.ts."

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/foundation/evidence-contract.test.mjs tests/foundation/measurement-intel-types.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/measurement-intel/ tests/foundation/evidence-contract.test.mjs tests/foundation/measurement-intel-types.test.mjs
git commit -m "feat(mi): evidence v2 (collector, page, checkKey, direct) and contract test"
```

---

### Task 3: GA4 import run contract

**Files:**
- Create: `supabase/migrations/<next>_ga4_run_contract.sql` (name from `node scripts/next-migration.mjs ga4_run_contract`)
- Modify: `supabase/functions/ga4-import/daily.ts` (add `replaceThrough` after `completeThrough`, lines 82–95)
- Modify: `supabase/functions/ga4-import/index.ts:7` (import), `:74-77` (409 branch), `:93` (`p_through`)
- Modify: `supabase/functions/_shared/ga4-guard.ts:9-36` (`import_running`)
- Modify: `tests/foundation/ga4-external-conversions.test.mjs` (load the new migration; fix one existing test; new tests)
- Modify: `tests/foundation/ga4-import-daily.test.mjs`
- Modify: `tests/foundation/measurement-intel-fixture.mjs:9` (append `'_ga4_run_contract.sql'`)

**Interfaces:**
- Consumes: `external_import_runs`, `external_conversions_daily`, `replace_external_conversions(uuid, jsonb, text, date)`
  from `20261231200018_ga4_external_conversions.sql`.
- Produces:
  - `external_import_runs.skipped_days int NOT NULL DEFAULT 0`, `external_import_runs.complete_through date`,
    status value `'superseded'`, unique partial index `external_import_runs_one_running (site_id, source) WHERE status = 'running'`.
  - `replace_external_conversions` (same signature): raises when `p_status = 'truncated'` and `p_through IS NULL`;
    never overwrites days a newer finished run covers.
  - `public.get_import_coverage(p_site_id uuid, p_source text, p_from date, p_to date) RETURNS TABLE(day date, coverage text)`
    — `measured` / `unknown`, vendor days. Consumer: PR 2 triangulation.
  - `replaceThrough(reportRows: any[], truncated: boolean, startDate: string): string | null` in `daily.ts`.
  - `GA4ErrorCode` gains `'import_running'` (HTTP 409).

- [ ] **Step 1: Create the migration file name**

Run: `node scripts/next-migration.mjs ga4_run_contract`
Expected: prints a path like `supabase/migrations/20261231200021_ga4_run_contract.sql`. Create that file empty for now.

- [ ] **Step 2: Write the failing RPC tests** — in `tests/foundation/ga4-external-conversions.test.mjs`:

Replace the single-file load with both files:

```js
const FILES = ['_ga4_external_conversions.sql', '_ga4_run_contract.sql']
  .map((s) => readdirSync(MIG).find((f) => f.endsWith(s)));
```

and in `db()`, replace the `assert.ok(FILE…)` + `pg.exec` lines with:

```js
  for (const f of FILES) {
    assert.ok(f, 'migration exists');
    await pg.exec(readFileSync(new URL(f, MIG), 'utf8'));
  }
```

Add helpers after `days()`:

```js
async function runAt(pg, site, from, to, ago) {   // a run that started `ago` before now
  const r = await pg.query(`INSERT INTO public.external_import_runs (site_id, source, date_from, date_to, started_at)
    VALUES ($1, 'ga4', $2, $3, now() - $4::interval) RETURNING id`, [site, from, to, ago]);
  return r.rows[0].id;
}
const runRow = async (pg, id) => (await pg.query(`SELECT status, rows, skipped_days,
  to_char(complete_through, 'YYYY-MM-DD') AS through FROM public.external_import_runs WHERE id = $1`, [id])).rows[0];
const coverage = (pg, from, to, user = OWNER) => asUser(pg, user, async () => (await pg.query(
  `SELECT day::text, coverage FROM public.get_import_coverage($1, 'ga4', $2::date, $3::date)`, [S1, from, to])).rows);
```

Change the existing test "rows outside the run range are ignored and equal keys are summed": pass
`'truncated', '2026-10-01'` to `replace` (a truncated run must now say how far it is complete).

Add:

```js
test('a truncated run without p_through is refused', async () => {
  const pg = await db();
  const id = await run(pg, S1, '2026-10-01', '2026-10-02');
  await assert.rejects(replace(pg, id, [row('2026-10-01', 1)], 'truncated'), /needs p_through/);
});

test('a truncated run with nothing complete deletes nothing and covers nothing', async () => {
  const pg = await db();
  await replace(pg, await run(pg, S1, '2026-10-01', '2026-10-02'), [row('2026-10-01', 3), row('2026-10-02', 4)]);
  const id = await run(pg, S1, '2026-10-01', '2026-10-02');
  assert.equal(await replace(pg, id, [], 'truncated', '2026-09-30'), 0);
  assert.deepEqual(await days(pg), [{ day: '2026-10-01', c: 3 }, { day: '2026-10-02', c: 4 }]);
  assert.deepEqual(await runRow(pg, id), { status: 'truncated', rows: 0, skipped_days: 0, through: null });
});

test('only one running import per site and source', async () => {
  const pg = await db();
  await run(pg, S1, '2026-10-01', '2026-10-02');
  await assert.rejects(run(pg, S1, '2026-10-03', '2026-10-04'), /external_import_runs_one_running/);
  await run(pg, S2, '2026-10-01', '2026-10-02');   // another site is independent
});

test('an older run never overwrites days a newer run finished', async () => {
  const pg = await db();
  const newer = await run(pg, S1, '2026-10-01', '2026-10-03');
  await replace(pg, newer, [row('2026-10-01', 5), row('2026-10-02', 5), row('2026-10-03', 5)]);
  const older = await runAt(pg, S1, '2026-10-01', '2026-10-03', '10 minutes');
  assert.equal(await replace(pg, older, [row('2026-10-01', 1), row('2026-10-02', 1), row('2026-10-03', 1)]), 0);
  assert.deepEqual((await days(pg)).map((d) => d.c), [5, 5, 5]);
  assert.deepEqual(await runRow(pg, older), { status: 'superseded', rows: 0, skipped_days: 3, through: '2026-10-03' });
});

test('a partly overlapping older run writes only the days no newer run covers', async () => {
  const pg = await db();
  const newer = await run(pg, S1, '2026-10-02', '2026-10-03');
  await replace(pg, newer, [row('2026-10-02', 5)]);   // 10-03 has no conversions: covered all the same
  const older = await runAt(pg, S1, '2026-10-01', '2026-10-04', '10 minutes');
  await replace(pg, older, ['01', '02', '03', '04'].map((d) => row(`2026-10-${d}`, 1)));
  assert.deepEqual(await days(pg), [
    { day: '2026-10-01', c: 1 }, { day: '2026-10-02', c: 5 }, { day: '2026-10-04', c: 1 },
  ]);
  assert.deepEqual(await runRow(pg, older), { status: 'ok', rows: 2, skipped_days: 2, through: '2026-10-04' });
});

test('import coverage follows complete_through; failed runs and other users see unknown', async () => {
  const pg = await db();
  await replace(pg, await run(pg, S1, '2026-10-01', '2026-10-04'), [row('2026-10-01', 1)], 'truncated', '2026-10-02');
  const failed = await run(pg, S1, '2026-10-05', '2026-10-06');
  await pg.query(`UPDATE public.external_import_runs SET status = 'failed' WHERE id = $1`, [failed]);
  assert.deepEqual(await coverage(pg, '2026-10-01', '2026-10-06'), [
    { day: '2026-10-01', coverage: 'measured' }, { day: '2026-10-02', coverage: 'measured' },
    { day: '2026-10-03', coverage: 'unknown' }, { day: '2026-10-04', coverage: 'unknown' },
    { day: '2026-10-05', coverage: 'unknown' }, { day: '2026-10-06', coverage: 'unknown' },
  ]);
  assert.ok((await coverage(pg, '2026-10-01', '2026-10-02', OTHER)).every((r) => r.coverage === 'unknown'));
  await assert.rejects(coverage(pg, '2026-10-02', '2026-10-01'), /invalid range/);
  await assert.rejects(coverage(pg, '2025-01-01', '2026-10-01'), /invalid range/);
});

test('an ok run is complete through its date_to', async () => {
  const pg = await db();
  const id = await run(pg, S1, '2026-10-01', '2026-10-02');
  await replace(pg, id, [row('2026-10-01', 1)]);
  assert.equal((await runRow(pg, id)).through, '2026-10-02');
});
```

Note: the `asUser` helper from `measurement-fixture.mjs` sets the role and JWT claim; the fixture here already grants
`authenticated` SELECT on `sites` and the migration grants SELECT on `external_import_runs`.

- [ ] **Step 3: Run tests to verify they fail**

Run: `node --test tests/foundation/ga4-external-conversions.test.mjs`
Expected: FAIL — new tests fail (`needs p_through` not raised, no unique index, no `skipped_days` column,
`get_import_coverage` does not exist). The empty migration file loads without error.

- [ ] **Step 4: Write the migration** — the file from Step 1:

```sql
-- Measurement Intelligence PR 1b (spec 2026-12-16-measurement-intelligence-design.md §4.2): GA4 import run contract.
-- * One running import per site and source (unique partial index); ga4-import answers 409 import_running.
-- * A truncated run must say how far it is complete (p_through); complete_through records it, so coverage can tell
--   a day GA4 returned in full from one it never returned.
-- * An older run that commits after a newer one never overwrites the newer run's days: those days are skipped and
--   counted in skipped_days; a run whose every day is skipped is 'superseded'.
-- * get_import_coverage(): which vendor days an import covers. Consumer: triangulation (PR 2).
-- Idempotent.

ALTER TABLE public.external_import_runs
  ADD COLUMN IF NOT EXISTS skipped_days integer NOT NULL DEFAULT 0 CHECK (skipped_days >= 0),
  ADD COLUMN IF NOT EXISTS complete_through date;

-- Runs finished before this migration: an ok run covered its whole range. A truncated run's limit was not stored,
-- so it stays null (= covers nothing).
UPDATE public.external_import_runs SET complete_through = date_to
 WHERE status = 'ok' AND complete_through IS NULL;

ALTER TABLE public.external_import_runs DROP CONSTRAINT IF EXISTS external_import_runs_status_check;
ALTER TABLE public.external_import_runs ADD CONSTRAINT external_import_runs_status_check
  CHECK (status IN ('running', 'ok', 'truncated', 'superseded', 'failed'));

CREATE UNIQUE INDEX IF NOT EXISTS external_import_runs_one_running
  ON public.external_import_runs (site_id, source) WHERE status = 'running';

-- Replaces the run's site/source/day range with p_rows and closes the run. Rows outside the range are ignored;
-- rows that share a key after path masking are summed. A run can be finished once.
-- p_through (required for a truncated run): the last day GA4 returned completely. Days after it are neither deleted
-- nor written. Days a newer finished run covers (its date_from..complete_through) are skipped as well.
CREATE OR REPLACE FUNCTION public.replace_external_conversions(p_run_id uuid, p_rows jsonb, p_status text,
                                                               p_through date DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_run  public.external_import_runs%ROWTYPE;
  v_n    integer;
  v_to   date;
  v_skip date[];
  v_days integer;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('ok', 'truncated') THEN
    RAISE EXCEPTION 'invalid status %', p_status;
  END IF;
  IF p_status = 'truncated' AND p_through IS NULL THEN
    RAISE EXCEPTION 'a truncated run needs p_through';
  END IF;
  SELECT * INTO v_run FROM public.external_import_runs WHERE id = p_run_id FOR UPDATE;
  IF NOT FOUND OR v_run.status <> 'running' THEN
    RAISE EXCEPTION 'run % is not running', p_run_id;
  END IF;
  -- Two imports of the same site and source commit one after the other.
  PERFORM pg_advisory_xact_lock(hashtextextended('external_conversions:' || v_run.site_id::text || ':' || v_run.source, 0));
  v_to := least(v_run.date_to, coalesce(p_through, v_run.date_to));
  v_days := greatest(v_to - v_run.date_from + 1, 0);

  SELECT coalesce(array_agg(g.d::date), '{}') INTO v_skip
    FROM generate_series(v_run.date_from, v_to, interval '1 day') AS g(d)
   WHERE EXISTS (SELECT 1 FROM public.external_import_runs r
                  WHERE r.site_id = v_run.site_id AND r.source = v_run.source AND r.id <> v_run.id
                    AND r.status IN ('ok', 'truncated') AND r.started_at > v_run.started_at
                    AND g.d::date BETWEEN r.date_from AND r.complete_through);

  DELETE FROM public.external_conversions_daily
   WHERE site_id = v_run.site_id AND source = v_run.source AND day BETWEEN v_run.date_from AND v_to
     AND NOT (day = ANY (v_skip));

  INSERT INTO public.external_conversions_daily
    (site_id, source, day, event_name, source_medium, device, page_path, conversions, event_count, run_id)
  SELECT v_run.site_id, v_run.source, x.day, x.event_name, coalesce(x.source_medium, ''), coalesce(x.device, ''),
         coalesce(nullif(x.page_path, ''), '/'), sum(x.conversions), sum(coalesce(x.event_count, 0)), v_run.id
    FROM jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb))
         AS x(day date, event_name text, source_medium text, device text, page_path text, conversions numeric, event_count bigint)
   WHERE x.day BETWEEN v_run.date_from AND v_to AND NOT (x.day = ANY (v_skip))
     AND coalesce(x.event_name, '') <> '' AND x.conversions > 0
   GROUP BY x.day, x.event_name, coalesce(x.source_medium, ''), coalesce(x.device, ''), coalesce(nullif(x.page_path, ''), '/');
  GET DIAGNOSTICS v_n = ROW_COUNT;

  UPDATE public.external_import_runs
     SET status = CASE WHEN v_days > 0 AND cardinality(v_skip) = v_days THEN 'superseded' ELSE p_status END,
         rows = v_n, skipped_days = cardinality(v_skip),
         complete_through = CASE WHEN v_to >= v_run.date_from THEN v_to END,
         finished_at = now()
   WHERE id = v_run.id;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION public.replace_external_conversions(uuid, jsonb, text, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_external_conversions(uuid, jsonb, text, date) TO service_role;

-- Which vendor days (GA4 property days, never shifted to the site zone) an import covers: measured when an ok or
-- truncated run returned the day in full, else unknown. RLS on external_import_runs: another user sees only unknown.
CREATE OR REPLACE FUNCTION public.get_import_coverage(p_site_id uuid, p_source text, p_from date, p_to date)
RETURNS TABLE(day date, coverage text)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = ''
AS $$
#variable_conflict use_column
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to OR p_to - p_from > 400 THEN
    RAISE EXCEPTION 'invalid range' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
  SELECT g.d::date,
         CASE WHEN EXISTS (SELECT 1 FROM public.external_import_runs r
                            WHERE r.site_id = p_site_id AND r.source = p_source AND r.status IN ('ok', 'truncated')
                              AND g.d::date BETWEEN r.date_from AND r.complete_through)
              THEN 'measured' ELSE 'unknown' END
    FROM generate_series(p_from, p_to, interval '1 day') AS g(d)
   ORDER BY 1;
END;
$$;
REVOKE ALL ON FUNCTION public.get_import_coverage(uuid, text, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_import_coverage(uuid, text, date, date) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
```

Note on the status CHECK name: Postgres names an inline column CHECK `<table>_<column>_check`, so
`external_import_runs_status_check` is the name 018 created; `DROP … IF EXISTS` keeps a re-run safe. If
`ga4-external-conversions.test.mjs` shows two status checks (a different auto name), look it up with
`SELECT conname FROM pg_constraint WHERE conrelid = 'public.external_import_runs'::regclass` and drop that name too.

- [ ] **Step 5: Run RPC tests to verify they pass**

Run: `node --test tests/foundation/ga4-external-conversions.test.mjs`
Expected: PASS (all old and new tests).

- [ ] **Step 6: Write the failing `replaceThrough` test** — in `tests/foundation/ga4-import-daily.test.mjs` add
  `replaceThrough` to the import and append:

```js
test('replaceThrough: null for a full report; never null for a truncated one', () => {
  const rows = [gaRow('20261002', '/', 'a', '', '', 1, 1), gaRow('20261004', '/', 'a', '', '', 1, 1)];
  assert.equal(replaceThrough(rows, false, RANGE.startDate), null);
  assert.equal(replaceThrough(rows, true, RANGE.startDate), '2026-10-03');
  assert.equal(replaceThrough([], true, RANGE.startDate), '2026-09-30', 'nothing read → the day before the range');
  assert.equal(replaceThrough([gaRow('20261001', '/', 'a', '', '', 1, 1)], true, RANGE.startDate), '2026-09-30');
});
```

- [ ] **Step 7: Run it to verify it fails**

Run: `node --test tests/foundation/ga4-import-daily.test.mjs`
Expected: FAIL — `replaceThrough` is not exported.

- [ ] **Step 8: Implement `replaceThrough`** — in `daily.ts`, after `completeThrough`:

```ts
/**
 * p_through for replace_external_conversions: null for a complete report; for a truncated one the last complete
 * day, or the day before the range when no day was read in full (so the RPC deletes nothing).
 */
// deno-lint-ignore no-explicit-any
export function replaceThrough(reportRows: any[], truncated: boolean, startDate: string): string | null {
  if (!truncated) return null;
  const through = completeThrough(reportRows, true);
  if (through) return through;
  const d = new Date(`${startDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  // A GA4 date minus one calendar day, not a timestamp cut to a UTC day.
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
```

- [ ] **Step 9: Wire `ga4-import`, add the error code, and pin it statically**

`supabase/functions/_shared/ga4-guard.ts`: add `| 'import_running'` to `GA4ErrorCode` (before `'internal_error'`) and
to `GA4_ERROR_MESSAGES`:

```ts
  import_running: 'An import is already running for this site. Try again when it has finished.',
```

`supabase/functions/ga4-import/index.ts`:
- line 7: `import { dailyRows, fetchAllPages, PAGE_SIZE, replaceThrough } from './daily.ts';` (drop `completeThrough`
  if nothing else in the file uses it — `grep -n completeThrough supabase/functions/ga4-import/index.ts`).
- run insert error branch (lines 74–77):

```ts
    if (runError?.code === '23505') throw new GA4Error('import_running', 409);   // external_import_runs_one_running
    if (runError || !run) {
      console.error('[ga4-import] run insert failed', runError?.code ?? '');
      throw new GA4Error('internal_error', 500);
    }
```

- the RPC call: `p_through: replaceThrough(report.rows, report.truncated, range.startDate),` (keep the comment above it).

Append to `tests/foundation/ga4-import-daily.test.mjs`:

```js
test('ga4-import answers 409 import_running on a second concurrent run and passes replaceThrough', () => {
  const src = readFileSync(new URL('../../supabase/functions/ga4-import/index.ts', import.meta.url), 'utf8');
  assert.match(src, /runError\?\.code === '23505'\) throw new GA4Error\('import_running', 409\)/);
  assert.match(src, /p_through: replaceThrough\(report\.rows, report\.truncated, range\.startDate\)/);
  const guard = readFileSync(new URL('../../supabase/functions/_shared/ga4-guard.ts', import.meta.url), 'utf8');
  assert.match(guard, /import_running: '/);
});
```

(add `import { readFileSync } from 'node:fs';` at the top of that test file.)

`tests/foundation/measurement-intel-fixture.mjs:9`: append `'_ga4_run_contract.sql'` to `INTEL_MIGRATIONS` (after
`'_measurement_series.sql'`; `upTo` counts from the front, so `site-change-log.test.mjs`'s `upTo: 2` is unchanged).

- [ ] **Step 10: Run the affected tests**

Run: `node --test tests/foundation/ga4-import-daily.test.mjs tests/foundation/ga4-external-conversions.test.mjs tests/foundation/ga4-import-target.test.mjs tests/foundation/ga4-kpi-access.test.mjs tests/foundation/site-day-static.test.mjs tests/foundation/measurement-series.test.mjs tests/foundation/site-change-log.test.mjs tests/foundation/migration-dates.test.mjs`
Expected: PASS.

- [ ] **Step 11: Commit**

```bash
git add supabase/migrations/*_ga4_run_contract.sql supabase/functions/ga4-import supabase/functions/_shared/ga4-guard.ts tests/foundation/ga4-*.test.mjs tests/foundation/measurement-intel-fixture.mjs
git commit -m "feat(mi): GA4 import run contract (one running run, complete_through, no older overwrite, coverage)"
```

---

### Task 4: Series coverage per collector

**Files:**
- Create: `supabase/migrations/<next>_measurement_series_collectors.sql` (`node scripts/next-migration.mjs measurement_series_collectors`)
- Modify: `tests/foundation/measurement-intel-fixture.mjs:9` (append `'_measurement_series_collectors.sql'`)
- Modify: `tests/foundation/measurement-series.test.mjs` (two existing tests, static tests, new tests)

**Interfaces:**
- Consumes: Task 1's `SERIES[k].collector`; `get_measurement_series` as defined in `20261231200020_measurement_series.sql`.
- Produces: `get_measurement_series` (same signature and return table) whose "another signal" rule only counts
  signals from the series' own collector. PR 2's detector reads this.

- [ ] **Step 1: Create the migration file name**

Run: `node scripts/next-migration.mjs measurement_series_collectors`
Expected: prints the next version after Task 3's file. Create the file as a verbatim copy of
`supabase/migrations/20261231200020_measurement_series.sql` (header comment, function, grants, NOTIFY). Append
`'_measurement_series_collectors.sql'` to `INTEL_MIGRATIONS` in the fixture.

- [ ] **Step 2: Write the failing tests** — in `tests/foundation/measurement-series.test.mjs`:

Replace the `SQL` constant (near line 141) so static tests read the newest definition:

```js
const SQL = readFileSync(new URL(readdirSync(MIG).sort().reverse().find((f) =>
  readFileSync(new URL(f, MIG), 'utf8').includes('CREATE OR REPLACE FUNCTION public.get_measurement_series')) ?? 'missing', MIG), 'utf8');
```

In "rates return numerator and denominator; forms filter by form_id", before the first `assert`, add a tracker
signal on d4 (the form_completions zero on d4 needs the tracker alive, not just the banner):

```js
  await pg.query(`INSERT INTO public.page_views (site_id, viewed_at) VALUES ($1, $2::timestamptz)`, [S1, noon(d4)]);
```

In "another user gets no rows; aggregate series follow the method", replace the final d5 assertion with:

```js
  assert.deepEqual(pick(rows, d5), { day: d5, value: null, denominator: null, coverage: 'unknown' },
    'a page view says nothing about the beacon');
  await pg.query(`INSERT INTO public.aggregate_filtered_daily (site_id, day, hits) VALUES ($1, $2, 3)`, [S1, d5]);
  rows = await series(pg, 'aggregate_visits', d6, d4);
  assert.deepEqual(pick(rows, d5), { day: d5, value: 0, denominator: null, coverage: 'measured' }, 'beacon hits, all filtered');
```

Add new tests (before the static tests):

```js
test('coverage asks the series\' own collector', async () => {
  const pg = await db();
  const [d8, d4, d3] = [await day(pg, 8), await day(pg, 4), await day(pg, 3)];
  await pg.query(`UPDATE public.sites SET aggregate_measurement = true, aggregate_enabled_at = $2::timestamptz WHERE id = $1`,
    [S1, noon(d8)]);
  await pg.query(`INSERT INTO public.tracking_sessions (site_id, started_at) VALUES ($1, $2::timestamptz)`, [S1, noon(d8)]);
  await pg.query(`INSERT INTO public.aggregate_sources_daily (site_id, day, visits) VALUES ($1, $2, 4), ($1, $3, 5)`, [S1, d8, d4]);
  await pg.query(`INSERT INTO public.page_views (site_id, viewed_at) VALUES ($1, $2::timestamptz)`, [S1, noon(d3)]);
  assert.equal(pick(await series(pg, 'sessions', d4, d4), d4).coverage, 'unknown', 'tracker silent, beacon active');
  assert.equal(pick(await series(pg, 'aggregate_visits', d4, d4), d4).coverage, 'measured');
  assert.equal(pick(await series(pg, 'aggregate_visits', d3, d3), d3).coverage, 'unknown', 'beacon silent, tracker active');
  assert.deepEqual(pick(await series(pg, 'sessions', d3, d3), d3), { day: d3, value: 0, denominator: null, coverage: 'measured' });
});

test('server hits: only the adapter counts, and a missing snippet does not affect it', async () => {
  const pg = await db();
  const [d9, d5, d4, d3, d2] = [await day(pg, 9), await day(pg, 5), await day(pg, 4), await day(pg, 3), await day(pg, 2)];
  const hit = (d) => pg.query(`INSERT INTO public.ai_bot_traffic (site_id, source, detected_at) VALUES ($1, 'server_log', $2::timestamptz)`, [S1, noon(d)]);
  await hit(d9);
  await pg.query(`INSERT INTO public.page_views (site_id, viewed_at) VALUES ($1, $2::timestamptz)`, [S1, noon(d5)]);
  await hit(d4);
  await hit(d3);
  const allDay = (kind, d) => pg.query(`INSERT INTO public.uptime_alerts (site_id, kind, opened_at, resolved_at) VALUES
    ($1, $2, ($3::date::timestamp AT TIME ZONE '${TZ}') - interval '1 hour', ($3::date::timestamp AT TIME ZONE '${TZ}') + interval '25 hours')`,
    [S1, kind, d]);
  await allDay('snippet_missing', d4);
  await allDay('down', d2);
  const rows = await series(pg, 'server_hits', d5, d2);
  assert.equal(pick(rows, d5).coverage, 'unknown', 'page views say nothing about the adapter');
  assert.deepEqual(pick(rows, d4), { day: d4, value: 1, denominator: null, coverage: 'measured' }, 'snippet gone, adapter fine');
  assert.equal(pick(rows, d3).value, 1);
  assert.equal(pick(rows, d2).coverage, 'not_measured', 'site down all day stops every collector');
});

test('the RPC collector map matches series.ts', () => {
  const m = SQL.match(/v_collector text := CASE([\s\S]*?)END;/)[1];
  for (const [key, def] of Object.entries(SERIES)) {
    const branch = m.split('WHEN').find((b) => b.includes(`'${key}'`));
    const got = branch ? branch.match(/THEN '([a-z_]+)'/)[1] : m.match(/ELSE '([a-z_]+)'/)[1];
    assert.equal(got, def.collector, key);
  }
});
```

Add `SERIES` to the `series.ts` import at the top of the file. Check the `ai_bot_traffic` stub in
`tests/foundation/measurement-fixture.mjs` has `site_id`, `source`, `detected_at` (it does in 020's tests; if it has
more NOT NULL columns, add them to `hit`).

- [ ] **Step 3: Run tests to verify they fail**

Run: `node --test tests/foundation/measurement-series.test.mjs`
Expected: FAIL — "tracker silent, beacon active" gets `measured`, "a page view says nothing about the beacon" gets
`measured`, server hits d5 gets `measured` and d4 gets `unknown`, collector map test cannot find `v_collector`.

- [ ] **Step 4: Edit the migration copy** — in the new file:

Replace the header's coverage line for `measured` with:

```sql
--   measured     — the series had data that day, or the series' own collector sent another signal that day and no
--                  snippet_missing alert covered the whole day (the server adapter ignores snippet_missing): value is
--                  real, zero included. Collectors (series.ts SERIES[k].collector):
--                    tracker          page_views, tracking_sessions
--                    aggregate_beacon aggregate_sources_daily (visits > 0), aggregate_filtered_daily (hits > 0)
--                    banner           cookie_consents (= the series itself: a zero day is always unknown)
--                    server_adapter   ai_bot_traffic source server_log (= the series itself: zero days are unknown)
```

and add to the top line: `-- PR 1b: coverage per collector (spec §7.2). Redefines 20261231200020's function.`

In `DECLARE`, after `v_rate`:

```sql
  v_collector text := CASE
    WHEN p_series IN ('aggregate_visits') THEN 'aggregate_beacon'
    WHEN p_series IN ('consent_choices', 'analytics_accept_rate') THEN 'banner'
    WHEN p_series = 'server_hits' THEN 'server_adapter'
    ELSE 'tracker' END;
```

Replace the whole `SELECT … INTO v_signal FROM ( … ) x;` statement with:

```sql
  SELECT coalesce(jsonb_object_agg(x.d::text, true), '{}'::jsonb) INTO v_signal FROM (
    SELECT p.viewed_at::date AS d FROM public.page_views p
     WHERE v_collector = 'tracker' AND p.site_id = p_site_id AND p.viewed_at >= v_start AND p.viewed_at < v_end GROUP BY 1
    UNION
    SELECT t.started_at::date FROM public.tracking_sessions t
     WHERE v_collector = 'tracker' AND t.site_id = p_site_id AND t.started_at >= v_start AND t.started_at < v_end GROUP BY 1
    UNION
    SELECT a.day FROM public.aggregate_sources_daily a
     WHERE v_collector = 'aggregate_beacon' AND a.site_id = p_site_id AND a.day BETWEEN p_from AND p_to AND a.visits > 0 GROUP BY 1
    UNION
    SELECT f.day FROM public.aggregate_filtered_daily f
     WHERE v_collector = 'aggregate_beacon' AND f.site_id = p_site_id AND f.day BETWEEN p_from AND p_to AND f.hits > 0 GROUP BY 1
    UNION
    SELECT c.created_at::date FROM public.cookie_consents c
     WHERE v_collector = 'banner' AND c.site_id = p_site_id AND c.created_at >= v_start AND c.created_at < v_end GROUP BY 1
    UNION
    SELECT b.detected_at::date FROM public.ai_bot_traffic b
     WHERE v_collector = 'server_adapter' AND b.site_id = p_site_id AND b.source = 'server_log'
       AND b.detected_at >= v_start AND b.detected_at < v_end GROUP BY 1
  ) x;
```

In the grading CASE, replace the `WHEN v_signal ? days.d::text AND NOT EXISTS (… 'snippet_missing' …) THEN 'measured'`
branch with:

```sql
        WHEN v_signal ? days.d::text
          AND (v_collector = 'server_adapter'
               OR NOT EXISTS (SELECT 1 FROM public.uptime_alerts u
                               WHERE u.site_id = p_site_id AND u.kind = 'snippet_missing' AND u.opened_at <= days.d::timestamptz
                                 AND coalesce(u.resolved_at, 'infinity'::timestamptz) >= (days.d + 1)::timestamptz))
          THEN 'measured'
```

Everything else (validation, `p_series NOT IN (…)` list, per-series CASE, `down` rule, grants, NOTIFY) stays
byte-for-byte as in 020.

- [ ] **Step 5: Run tests to verify they pass**

Run: `node --test tests/foundation/measurement-series.test.mjs tests/foundation/site-change-log.test.mjs tests/foundation/site-timezone.test.mjs tests/foundation/migration-dates.test.mjs`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/*_measurement_series_collectors.sql tests/foundation/measurement-series.test.mjs tests/foundation/measurement-intel-fixture.mjs
git commit -m "feat(mi): series coverage per collector"
```

---

### Task 5: API keys stop working when their site changes owner

**Files:**
- Create: `supabase/migrations/<next>_api_key_site_owner.sql` (`node scripts/next-migration.mjs api_key_site_owner`)
- Create: `tests/foundation/mcp-api-key-owner.test.mjs`
- Modify: `supabase/tests/fixtures/mcp-synthetic.sql:26-39` (per-key creator, `XFER` key)
- Modify: `tests/mcp-e2e/fixtures.mjs` (`KEYS.XFER`)
- Modify: `tests/mcp-e2e/auth.test.mjs` (401 test)
- Modify: `supabase/tests/database/mcp_api_key_v2.test.sql` (plan 12 → 13, XFER assertion)

**Interfaces:**
- Consumes: `validate_api_key(text)` from `20261224000001_api_key_v2.sql` (last definition; nothing later redefines it).
  Callers `supabase/functions/_shared/mcp/principal.ts:40` and `supabase/functions/sentrisk-api/index.ts:80` already
  treat zero rows as 401 — no code change there.
- Produces: `validate_api_key(text)` with the same return table, returning a row only when
  `sites.user_id = api_keys.created_by` for the key's site.

- [ ] **Step 1: Create the migration file name**

Run: `node scripts/next-migration.mjs api_key_site_owner`
Expected: prints the next version after Task 4's file. Create it empty.

- [ ] **Step 2: Write the failing test** — create `tests/foundation/mcp-api-key-owner.test.mjs`:

```js
// validate_api_key returns a key only while its creator still owns the key's site (spec 2026-12-16 §11.2): a site
// transfer or a key without a creator is a 401, and last_used_at is not touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const MIG = new URL('../../supabase/migrations/', import.meta.url);
const read = (suffix) => readFileSync(new URL(readdirSync(MIG).find((f) => f.endsWith(suffix)), MIG), 'utf8');
const h = (k) => `encode(sha256(convert_to('${k}','UTF8')),'hex')`;
const A = '00000000-0000-4000-a000-00000000000a', B = '00000000-0000-4000-a000-00000000000b';
const SITE = '00000000-0000-4000-b000-0000000000a1';

async function setup() {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid);
    CREATE TABLE public.api_keys (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, site_id uuid NOT NULL, key_hash text UNIQUE,
      permissions text[] DEFAULT '{read}', rate_limit integer DEFAULT 1000, last_used_at timestamptz,
      expires_at timestamptz, is_active boolean DEFAULT true, created_by uuid);
    CREATE TABLE public.api_key_usage (id bigserial PRIMARY KEY, api_key_id uuid, endpoint text, method text,
      status_code int, response_time_ms int, request_ip text, user_agent text);
    CREATE FUNCTION public.validate_api_key(p_key_hash text) RETURNS TABLE(api_key_id uuid) LANGUAGE sql AS $$ SELECT null::uuid $$;
    CREATE FUNCTION public.log_api_usage(p_api_key_id uuid, p_endpoint text, p_method text, p_status_code integer,
      p_response_time_ms integer, p_request_ip text, p_user_agent text) RETURNS void LANGUAGE sql AS $$ SELECT $$;
    INSERT INTO public.sites VALUES ('${SITE}', '${A}');
    INSERT INTO public.api_keys (site_id, key_hash, created_by, expires_at) VALUES
      ('${SITE}', ${h('own')}, '${A}', NULL), ('${SITE}', ${h('nocreator')}, NULL, NULL),
      ('${SITE}', ${h('expired')}, '${A}', '2020-01-01');
  `);
  await db.exec(read('_api_key_v2.sql'));
  await db.exec(read('_api_key_site_owner.sql'));
  await db.exec(read('_api_key_site_owner.sql'));   // idempotent
  return db;
}
const validate = async (db, k) => (await db.query(`SELECT * FROM public.validate_api_key(${h(k)})`)).rows;
const lastUsed = async (db, k) => (await db.query(`SELECT last_used_at FROM public.api_keys WHERE key_hash = ${h(k)}`)).rows[0].last_used_at;

test('the creator who owns the site gets the key', async () => {
  const db = await setup();
  assert.equal((await validate(db, 'own')).length, 1);
  assert.ok(await lastUsed(db, 'own'));
});

test('after a site transfer the key is refused and not touched', async () => {
  const db = await setup();
  await db.query(`UPDATE public.sites SET user_id = $1 WHERE id = $2`, [B, SITE]);
  assert.deepEqual(await validate(db, 'own'), []);
  assert.equal(await lastUsed(db, 'own'), null);
});

test('a key without a creator and an expired key are refused', async () => {
  const db = await setup();
  assert.deepEqual(await validate(db, 'nocreator'), []);
  assert.deepEqual(await validate(db, 'expired'), []);
});

test('only the service role may execute it', async () => {
  const db = await setup();
  const can = async (role) => (await db.query(
    `SELECT has_function_privilege($1, 'public.validate_api_key(text)', 'EXECUTE') AS ok`, [role])).rows[0].ok;
  assert.equal(await can('service_role'), true);
  assert.equal(await can('authenticated'), false);
  assert.equal(await can('anon'), false);
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `node --test tests/foundation/mcp-api-key-owner.test.mjs`
Expected: FAIL — "after a site transfer" returns one row (the empty migration changes nothing).

- [ ] **Step 4: Write the migration**

```sql
-- Measurement Intelligence PR 1b (spec 2026-12-16-measurement-intelligence-design.md §11.2): an API key works only
-- while the user who created it still owns the key's site. A site transfer (or a key without a creator) makes the
-- key invalid at once: zero rows = 401 in _shared/mcp/principal.ts and sentrisk-api. last_used_at is not touched
-- for a refused key. Same signature and return table as 20261224000001, so CREATE OR REPLACE keeps the grants;
-- they are set again anyway. Idempotent (scripts/mcp-test/apply-fixtures.sh re-runs it).

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.validate_api_key(p_key_hash text)
RETURNS TABLE(api_key_id uuid, company_id uuid, site_id uuid, permissions text[], rate_limit integer, expires_at timestamptz)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
  WITH hit AS (
    UPDATE public.api_keys k
       SET last_used_at = now()
      FROM public.sites s
     WHERE k.key_hash = p_key_hash
       AND k.is_active IS TRUE
       AND (k.expires_at IS NULL OR k.expires_at > now())
       AND s.id = k.site_id
       AND s.user_id = k.created_by
    RETURNING k.id, k.company_id, k.site_id, k.permissions, k.rate_limit, k.expires_at
  )
  SELECT hit.id, hit.company_id, hit.site_id, hit.permissions, hit.rate_limit, hit.expires_at FROM hit;
$$;

REVOKE ALL ON FUNCTION public.validate_api_key(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_api_key(text) TO service_role;

NOTIFY pgrst, 'reload schema';
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `node --test tests/foundation/mcp-api-key-owner.test.mjs tests/foundation/mcp-api-key-v2.test.mjs tests/foundation/mcp-api-key-create.test.mjs tests/foundation/migration-dates.test.mjs`
Expected: PASS.

- [ ] **Step 6: Synthetic fixture, e2e and pgTAP**

`supabase/tests/fixtures/mcp-synthetic.sql`: the INSERT takes the creator from VALUES. Replace the literal
`'00000000-0000-4000-a000-00000000000a'` at the end of the SELECT list with `k.creator::uuid`, add `creator` to the
`AS k(…)` column list, add `'00000000-0000-4000-a000-00000000000a'` as the last value of rows c…01–c…07,
`'00000000-0000-4000-a000-00000000000b'` for B1 read (c…08), and add:

```sql
  ('00000000-0000-4000-c000-000000000009', '00000000-0000-4000-b000-0000000000b1', 'ctq_test_XFER_0000000000000009', 'B1 transferred', '{read}', 1000, NULL, true, '00000000-0000-4000-a000-00000000000a')
```

Add one line to the file's header comment: `-- XFER: a key A created on B1 (B1 now belongs to B) — must be a 401 (spec §11.2).`
`ON CONFLICT (id) DO NOTHING` means a local stack seeded before this change keeps the old creators: reset it
(`supabase db reset` locally, then `scripts/mcp-test/apply-fixtures.sh`) before running e2e.

`tests/mcp-e2e/fixtures.mjs`: add `XFER: 'ctq_test_XFER_0000000000000009',` to `KEYS`.

`tests/mcp-e2e/auth.test.mjs` (next to the other 401 tests, same `skip` and `ping` as they use):

```js
test('key whose site moved to another owner → 401', { skip }, async () => {
  assert.equal((await mcpCall(KEYS.XFER, ping)).status, 401);
});
```

`supabase/tests/database/mcp_api_key_v2.test.sql`: `SELECT plan(12);` → `SELECT plan(13);` and before
`SELECT * FROM finish();` add:

```sql
SELECT is((SELECT count(*)::int FROM public.validate_api_key(encode(sha256(convert_to('ctq_test_XFER_0000000000000009', 'UTF8')), 'hex'))),
          0, 'a key whose site changed owner is refused');
```

Run: `node --test tests/foundation/mcp-fixture-coverage.test.mjs` (if present) and `node --test tests/foundation/`
filtered to `mcp-*`: `node --test tests/foundation/mcp-*.test.mjs`
Expected: PASS. (e2e and pgTAP need the local stack; run them if it is up: `npm run test:mcp-e2e` /
`supabase test db` — note in the PR if they were not run.)

- [ ] **Step 7: Commit**

```bash
git add supabase/migrations/*_api_key_site_owner.sql tests/foundation/mcp-api-key-owner.test.mjs supabase/tests tests/mcp-e2e
git commit -m "fix(api-keys): a key stops working when its site changes owner"
```

---

### Task 6: Docs, full suite, deploy

**Files:**
- Modify: `CLAUDE.md` (Measurement Intelligence section)
- Modify: `docs/superpowers/plans/2026-12-16-measurement-intelligence-index.md` (row 1b)

**Interfaces:**
- Consumes: everything above.
- Produces: nothing new in code.

- [ ] **Step 1: CLAUDE.md** — append to the "Measurement Intelligence (added 2026-12-16)" section:

```markdown
- **Import run contract (PR 1b):** one `running` row per site and source (`external_import_runs_one_running`;
  ga4-import answers 409 `import_running`). A truncated run must pass `p_through` (`replaceThrough`: the day before the
  range when nothing is complete); `complete_through` records it. An older run never overwrites days a newer finished
  run covers (`skipped_days`, status `superseded`). `get_import_coverage(site, source, from, to)` = vendor days.
- **Coverage per collector:** `SERIES[k].collector` (`series.ts`) = the `v_collector` CASE in `get_measurement_series`
  (test). "Another signal" counts only the series' own collector; banner and server-hit zero days are always
  `unknown`; the server adapter ignores `snippet_missing`, a whole-day `down` stops every collector.
- **API key ownership:** `validate_api_key` returns a key only while `sites.user_id = api_keys.created_by`.
- **Evidence v2:** `subject.collector/page/checkKey`, `direct` only for `DIRECT_EVIDENCE_RULES` (observed + confirmed);
  `page` is a path without query or fragment (`evidence-contract.test.mjs`).
```

- [ ] **Step 2: Index** — row 1b: replace "plan to write next" with
  "`2026-12-16-measurement-intelligence-pr1b-p0-hardening.md` — built" (the merge/deploy status is filled in after
  merge).

- [ ] **Step 3: Full suite and build check**

Run: `npm test > .superpowers/pr1b-suite.log 2>&1; tail -30 .superpowers/pr1b-suite.log`
Expected: all pass. Then `npm run build` (starts with the ontology `--check` and the tracker pin check; neither file
is touched, so both pass).

- [ ] **Step 4: Commit and open the PR**

```bash
git add CLAUDE.md docs/superpowers/plans/2026-12-16-measurement-intelligence-index.md
git commit -m "docs(mi): PR 1b in CLAUDE.md and the plan index"
git push -u origin HEAD
gh pr create --title "feat(mi): PR 1b P0 hardening" --body "…"
```

- [ ] **Step 5: Deploy (after merge)**

1. Pre-flight, read only, on prod (keys that stop working):

```sql
SELECT count(*) FROM public.api_keys k LEFT JOIN public.sites s ON s.id = k.site_id
 WHERE k.is_active AND (k.created_by IS NULL OR s.user_id IS DISTINCT FROM k.created_by);
```

   A non-zero count means those keys will get 401 after the push. Report the count; such a key must be re-issued by
   the site's current owner. This is expected behaviour, not data loss — continue.
2. `supabase db push --remote --yes` (three migrations).
3. `supabase functions deploy ga4-import`.
4. No other function needs a deploy: `mcp-server` and `sentrisk-api` call `validate_api_key` by name, so the push
   changes them. No dist change (no frontend file touched), so no FTP.
5. Update index row 1b to "merged #N, db pushed + deployed <date>".
