# Measurement Intelligence PR 1 — Data model Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** CortIQ can answer three questions in SQL for every site. What changed, and when? What did each series measure on each site day? Was each day measured, not measured, or unknown?

**Architecture:**
- Two migrations.
  - The first adds `site_change_log`, which is filled by triggers on the tables that own each setting. It also adds the `site_changes` read view over that log and the existing logs, the `measurement_quality_periods` table, and the redefined retention function.
  - The second adds `get_measurement_series()`, a SECURITY INVOKER read RPC on the site time zone pattern that returns one row per site day with a coverage value.
- Two pure TypeScript files hold the evidence shape and the series catalogue. The tests keep them equal to the SQL.
- Nothing in this PR reads these objects yet. PR 2's detector and diagnosis are the first readers.

**Tech Stack:** Supabase Postgres (RLS, plpgsql triggers, security_invoker view), node:test + PGlite foundation tests, TypeScript (type-stripped by Node 24 in tests).

**Spec:** `docs/superpowers/specs/2026-12-16-measurement-intelligence-design.md` §5, §6, §7.1–7.2, §10 (plus §15 retention). Index and planning decisions: `docs/superpowers/plans/2026-12-16-measurement-intelligence-index.md`. PR 0 (`…-pr0-ga4-import.md`) must be merged first: this PR redefines its `measurement_intel_retention()` and reads its `external_import_runs`.

## Global Constraints

- Migration versions come only from the script: `node scripts/next-migration.mjs site_change_log`, then `node scripts/next-migration.mjs measurement_series`. Each prints a path; create that file. Never pick a version by hand. Never edit a `*_ontology_sync.sql` migration.
- Every migration ends with `NOTIFY pgrst, 'reload schema';`. Every cron schedule sits inside `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN … END IF; END $$;`. This PR adds no new schedule.
- `site_change_log` columns `(id, site_id, changed_at, actor uuid null, actor_kind 'user'|'service', source_table, setting, old_value jsonb, new_value jsonb)`.
  - `actor = auth.uid()` when it is set; otherwise `actor_kind = 'service'`. No backfill.
- `conversion_goals` is logged as a diff: goals added or removed by `{id, name, type}`, changed goal ids with the names of the changed fields, and `is_primary` old/new. Selector values are never logged.
- `gdpr_settings` logs only the 8 named fields. It never logs contact emails or URLs.
- The `site_changes` view (SECURITY INVOKER) returns `(site_id, changed_at, kind, setting, summary jsonb, source)`.
  - It never exposes GA property IDs, legal-profile answers, policy URLs or log file names.
  - The diagnosis and the `cortiq_change_log` tool read only this view.
- `get_measurement_series(p_site_id, p_series, p_from, p_to, p_subject default null)` returns `(day, value, denominator, coverage)`. It is SECURITY INVOKER, with header `SET "TimeZone" = 'UTC'` and first initialiser `v_site_tz text := public.use_site_timezone(p_site_id);`.
- Coverage values are `measured`, `not_measured` and `unknown`. Only `measured` days carry a value, and zero counts only on those days. Missing data is never 0.
- Rates are binomial: `value` = numerator, `denominator` = denominator.
- RLS: owner select only (`site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid())`). There are no client writes.
- Retention:
  - `site_change_log` is kept for the site cutoff, but at least 400 days.
  - `measurement_quality_periods` follows the site cutoff (`coalesce(gdpr_settings.data_retention_days, 365)`).
- Code, comments and UI copy in English. Never name a customer, tested site or person in code, tests or commits (public repo). Never commit `.env`, keys or tokens.

## Review Focus

1. **Deleting a site that has jurisdiction tighten rows.** The cascade deletes the tighten rows after the site row is gone. A delete trigger that tries to log the change would break every site deletion with a foreign key error. Pinned in Task 2, test "deleting a site with tighten rows succeeds and leaves no log rows".
2. **`record_uptime_check` rewrites `snippet_version` every 5 minutes with the same value (or keeps it via `coalesce`).** The log must grow only when the version really changes. Otherwise the change log fills with about 288 rows per site per day, and every day looks like a "snippet change". Pinned in Task 2, test "snippet_version: a real change is logged, the same value or null is not".
3. **A day inside a short `down` alert (10 minutes at 03:00) that is otherwise a normal day.** It must stay `measured`. Only an alert covering the whole local day makes the day `not_measured`, or the detector would discard real zeros. Pinned in Task 3, test "a down alert covering the whole local day is not measured; a partial one is".
4. **The owner saves the goal list with the same goals in a new order, or opens and saves the dialog unchanged.** No change row should appear, or the diagnosis would blame a "goal change" that never happened. Pinned in Task 2, test "goal changes are a diff without selector values; a reorder logs nothing".
5. **Another signed-in user calls `get_measurement_series` on someone else's site id.** They get no rows and no error that reveals whether the site exists or what its data looks like. Pinned in Task 3, test "another user gets no rows; aggregate series follow the method".

---

## File structure

| File | Responsibility |
|---|---|
| `supabase/functions/_shared/measurement-intel/evidence.ts` (create) | `DiagnosticEvidence` type, `EVIDENCE_KINDS`, `isDiagnosticEvidence()` (no imports) |
| `supabase/functions/_shared/measurement-intel/series.ts` (create) | `SERIES` catalogue, `SERIES_KEYS`, `Coverage`, `SeriesPoint`, `CHANGE_SERIES`, `seriesForChange()` (no imports) |
| `supabase/migrations/<version>_site_change_log.sql` (create) | `site_change_log`, `goal_changes()`, the trigger functions and triggers, the `ga_property_changes` column grant, the `site_changes` view, `measurement_quality_periods`, the redefined `measurement_intel_retention()` |
| `supabase/migrations/<version>_measurement_series.sql` (create) | `get_measurement_series()` |
| `tests/foundation/measurement-intel-fixture.mjs` (create) | PGlite: `measurementDb()` plus stubs of the log tables, `use_site_timezone`, and the PR 0/PR 1 migrations |
| `tests/foundation/measurement-intel-types.test.mjs` (create) | Unit: `evidence.ts`, `series.ts` |
| `tests/foundation/site-change-log.test.mjs` (create) | PGlite: triggers, view, RLS, retention, quality periods |
| `tests/foundation/measurement-series.test.mjs` (create) | PGlite: series values and coverage; static checks of the time zone pattern and key parity |
| `CLAUDE.md` (modify) | A short "Measurement Intelligence" section |
| `docs/superpowers/plans/2026-12-16-measurement-intelligence-index.md` (modify) | Mark PR 1 status when shipped |

---

### Task 1: Evidence type and series catalogue (pure TypeScript)

**Files:**
- Create: `supabase/functions/_shared/measurement-intel/evidence.ts`
- Create: `supabase/functions/_shared/measurement-intel/series.ts`
- Test: `tests/foundation/measurement-intel-types.test.mjs`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - From `evidence.ts`:
    - `EVIDENCE_KINDS` (readonly tuple of 15 strings) and `type EvidenceKind`.
    - `EVIDENCE_LEVELS`, `EVIDENCE_CONFIDENCE`, `type EvidenceLevel`, `type EvidenceConfidence`.
    - `interface DiagnosticEvidence`, exactly as in spec §6.
    - `isDiagnosticEvidence(x: unknown): x is DiagnosticEvidence`.
  - From `series.ts`:
    - `type SeriesKey` (10 keys), `type SeriesMode = 'full' | 'cookieless' | 'aggregate' | 'banner' | 'adapter'`, `interface SeriesDef { label: string; source: string; modes: SeriesMode[]; rate: boolean; subject: 'form_id' | 'goal_id' | null }`.
    - `SERIES: Record<SeriesKey, SeriesDef>` and `SERIES_KEYS: SeriesKey[]`.
    - `type Coverage = 'measured' | 'not_measured' | 'unknown'` and `interface SeriesPoint { day: string; value: number | null; denominator: number | null; coverage: Coverage }`.
    - `CHANGE_SERIES: Record<string, SeriesKey[] | 'all'>` and `seriesForChange(setting: string): SeriesKey[]`.
  - Task 2 and Task 3 tests import `SERIES_KEYS` and `CHANGE_SERIES`.

- [ ] **Step 1: Write the failing test**

Create `tests/foundation/measurement-intel-types.test.mjs`:

```js
// Measurement Intelligence pure types (spec 2026-12-16 §6, §7.1, §8.1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EVIDENCE_KINDS, isDiagnosticEvidence } from '../../supabase/functions/_shared/measurement-intel/evidence.ts';
import { SERIES, SERIES_KEYS, CHANGE_SERIES, seriesForChange } from '../../supabase/functions/_shared/measurement-intel/series.ts';

const ok = {
  id: 'e1', kind: 'series_anomaly', source: 'form_sessions', subject: { metric: 'form_completions', formId: 'contact' },
  period: { from: '2026-12-01', to: '2026-12-07' }, observed: 0, expected: { median: 12, low: 5, high: 19 },
  level: 'observed', confidence: 'confirmed', ruleId: 'series.zero_while_active', rulesVersion: '1',
  refs: [{ table: 'measurement_anomalies', id: 'x' }],
};

test('the evidence kinds are the 15 in spec §6', () => {
  assert.deepEqual([...EVIDENCE_KINDS].sort(), [
    'breakdown_concentration', 'breakdown_spread', 'bot_signal', 'coverage_gap', 'existing_alert',
    'external_source_moved', 'external_source_steady', 'health_check', 'import_run', 'series_anomaly',
    'setting_change', 'sibling_signal_moved', 'sibling_signal_steady', 'snippet_version_change',
    'tracking_check_finding',
  ]);
});

test('isDiagnosticEvidence accepts a full item and a minimal one', () => {
  assert.equal(isDiagnosticEvidence(ok), true);
  const { observed, expected, refs, ...minimal } = ok;
  assert.equal(isDiagnosticEvidence(minimal), true);
  assert.equal(isDiagnosticEvidence({ ...ok, observed: null, expected: null }), true, 'null = not measured');
});

test('isDiagnosticEvidence rejects malformed items', () => {
  const bad = [
    null, 'e1', { ...ok, id: 'x1' }, { ...ok, id: 'e' }, { ...ok, kind: 'campaign' }, { ...ok, source: '' },
    { ...ok, subject: { metric: 3 } }, { ...ok, subject: { email: 'a' } }, { ...ok, subject: [] },
    { ...ok, period: { from: '2026-12-08', to: '2026-12-07' } }, { ...ok, period: { from: '2026-02-30', to: '2026-03-01' } },
    { ...ok, period: { from: '2026-12-01T00:00:00Z', to: '2026-12-07' } }, { ...ok, observed: '0' },
    { ...ok, observed: Number.NaN }, { ...ok, expected: { median: 1, low: 3, high: 2 } }, { ...ok, level: 'guess' },
    { ...ok, confidence: 'certain' }, { ...ok, ruleId: '' }, { ...ok, rulesVersion: 1 },
    { ...ok, refs: [{ table: 't' }] },
  ];
  for (const b of bad) assert.equal(isDiagnosticEvidence(b), false, JSON.stringify(b));
});

test('inferred evidence is never confirmed', () => {
  assert.equal(isDiagnosticEvidence({ ...ok, level: 'inferred', confidence: 'confirmed' }), false);
  assert.equal(isDiagnosticEvidence({ ...ok, level: 'inferred', confidence: 'suspected' }), true);
});

test('the series catalogue matches spec §7.1', () => {
  assert.deepEqual([...SERIES_KEYS].sort(), [
    'aggregate_visits', 'analytics_accept_rate', 'consent_choices', 'form_completion_rate', 'form_completions',
    'form_starts', 'goal_conversions', 'page_views', 'server_hits', 'sessions',
  ]);
  assert.deepEqual(SERIES_KEYS.filter((k) => SERIES[k].rate).sort(), ['analytics_accept_rate', 'form_completion_rate']);
  assert.equal(SERIES.goal_conversions.subject, 'goal_id');
  for (const k of ['form_starts', 'form_completions', 'form_completion_rate']) assert.equal(SERIES[k].subject, 'form_id');
  for (const k of ['form_starts', 'form_completions', 'form_completion_rate', 'goal_conversions']) {
    assert.deepEqual(SERIES[k].modes, ['full'], `${k} is full mode only`);
  }
});

test('every change maps to known series; unknown settings map to none', () => {
  for (const [setting, v] of Object.entries(CHANGE_SERIES)) {
    if (v === 'all') continue;
    for (const s of v) assert.ok(SERIES_KEYS.includes(s), `${setting} → ${s}`);
  }
  assert.deepEqual(seriesForChange('timezone'), SERIES_KEYS);
  assert.deepEqual(seriesForChange('conversion_goals'), ['goal_conversions']);
  assert.ok(seriesForChange('support_gpc').includes('analytics_accept_rate'));
  assert.deepEqual(seriesForChange('anonymize_ip'), []);
  assert.deepEqual(seriesForChange('no_such_setting'), []);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/foundation/measurement-intel-types.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `evidence.ts`.

- [ ] **Step 3: Write `evidence.ts`**

Create `supabase/functions/_shared/measurement-intel/evidence.ts`:

```ts
// Measurement Intelligence evidence (spec 2026-12-16-measurement-intelligence-design.md §6): one shape for every fact
// the diagnosis, the incident card, the tools and the AI text use. No imports: the dashboard, the Edge Functions and
// the tests import this file directly.

export const EVIDENCE_KINDS = [
  'series_anomaly', 'sibling_signal_steady', 'sibling_signal_moved', 'breakdown_concentration', 'breakdown_spread',
  'existing_alert', 'health_check', 'setting_change', 'snippet_version_change', 'import_run',
  'external_source_moved', 'external_source_steady', 'bot_signal', 'coverage_gap', 'tracking_check_finding',
] as const;
export type EvidenceKind = typeof EVIDENCE_KINDS[number];

export const EVIDENCE_LEVELS = ['observed', 'configuration', 'inferred'] as const;
export type EvidenceLevel = typeof EVIDENCE_LEVELS[number];
export const EVIDENCE_CONFIDENCE = ['confirmed', 'suspected', 'possible'] as const;
export type EvidenceConfidence = typeof EVIDENCE_CONFIDENCE[number];

export interface DiagnosticEvidence {
  id: string;                    // stable within an incident: e1, e2, …
  kind: EvidenceKind;
  source: string;                // table, check key or external source ('ga4', 'gsc', 'tracking_check', …)
  subject: { metric?: string; dimension?: string; value?: string; goalId?: string; formId?: string };
  period: { from: string; to: string };          // site days
  observed?: number | null;      // null = not measured, never 0
  expected?: { median: number; low: number; high: number } | null;
  level: EvidenceLevel;
  confidence: EvidenceConfidence;
  ruleId: string;                // which rule produced it
  rulesVersion: string;          // DIAGNOSIS_RULES_VERSION
  refs?: { table: string; id: string }[];        // alert row, change row, tracking check run
}

const SUBJECT_KEYS = ['metric', 'dimension', 'value', 'goalId', 'formId'];
const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const isDay = (s: unknown): s is string =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))
  && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/** Shape check for evidence read back from the database or produced by a rule. Inferred evidence is never confirmed. */
export function isDiagnosticEvidence(x: unknown): x is DiagnosticEvidence {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
  const e = x as Record<string, unknown>;
  if (typeof e.id !== 'string' || !/^e\d+$/.test(e.id)) return false;
  if (!(EVIDENCE_KINDS as readonly string[]).includes(e.kind as string)) return false;
  if (typeof e.source !== 'string' || e.source === '') return false;
  if (!e.subject || typeof e.subject !== 'object' || Array.isArray(e.subject)) return false;
  for (const [k, v] of Object.entries(e.subject)) if (!SUBJECT_KEYS.includes(k) || typeof v !== 'string') return false;
  const p = e.period as { from?: unknown; to?: unknown } | undefined;
  if (!p || typeof p !== 'object' || !isDay(p.from) || !isDay(p.to) || p.from > p.to) return false;
  if (e.observed !== undefined && e.observed !== null && !isNum(e.observed)) return false;
  if (e.expected !== undefined && e.expected !== null) {
    const r = e.expected as Record<string, unknown>;
    if (!isNum(r.median) || !isNum(r.low) || !isNum(r.high) || r.low > r.high) return false;
  }
  if (!(EVIDENCE_LEVELS as readonly string[]).includes(e.level as string)) return false;
  if (!(EVIDENCE_CONFIDENCE as readonly string[]).includes(e.confidence as string)) return false;
  if (e.level === 'inferred' && e.confidence === 'confirmed') return false;
  if (typeof e.ruleId !== 'string' || e.ruleId === '' || typeof e.rulesVersion !== 'string' || e.rulesVersion === '') return false;
  if (e.refs !== undefined) {
    if (!Array.isArray(e.refs)) return false;
    for (const r of e.refs) if (!r || typeof r.table !== 'string' || typeof r.id !== 'string') return false;
  }
  return true;
}
```

- [ ] **Step 4: Write `series.ts`**

Create `supabase/functions/_shared/measurement-intel/series.ts`:

```ts
// Measurement Intelligence series catalogue (spec 2026-12-16-measurement-intelligence-design.md §7.1, §8.1).
// get_measurement_series() accepts exactly SERIES_KEYS and site_changes emits only settings in CHANGE_SERIES
// (tests/foundation/measurement-series.test.mjs, site-change-log.test.mjs). No imports.
//
// modes: 'full' and 'aggregate' are enforced in SQL (sites.tracking_mode, sites.aggregate_measurement). 'banner' and
// 'adapter' have no site flag; there the series' own first data marks where measuring starts.

export type SeriesKey = 'sessions' | 'page_views' | 'aggregate_visits' | 'consent_choices' | 'analytics_accept_rate'
  | 'form_starts' | 'form_completions' | 'form_completion_rate' | 'goal_conversions' | 'server_hits';
export type SeriesMode = 'full' | 'cookieless' | 'aggregate' | 'banner' | 'adapter';
export interface SeriesDef {
  label: string;
  source: string;
  modes: SeriesMode[];
  rate: boolean;                           // binomial: value = numerator, denominator = denominator
  subject: 'form_id' | 'goal_id' | null;   // optional p_subject key; null = whole site
}

export const SERIES: Record<SeriesKey, SeriesDef> = {
  sessions: { label: 'Sessions', source: 'tracking_sessions', modes: ['full', 'cookieless'], rate: false, subject: null },
  page_views: { label: 'Page views', source: 'page_views', modes: ['full', 'cookieless'], rate: false, subject: null },
  aggregate_visits: { label: 'Visits (aggregate)', source: 'aggregate_sources_daily', modes: ['aggregate'], rate: false, subject: null },
  consent_choices: { label: 'Consent choices', source: 'cookie_consents', modes: ['banner'], rate: false, subject: null },
  analytics_accept_rate: { label: 'Analytics acceptance', source: 'cookie_consents', modes: ['banner'], rate: true, subject: null },
  form_starts: { label: 'Form starts', source: 'form_sessions', modes: ['full'], rate: false, subject: 'form_id' },
  form_completions: { label: 'Form completions', source: 'form_sessions', modes: ['full'], rate: false, subject: 'form_id' },
  form_completion_rate: { label: 'Form completion rate', source: 'form_sessions', modes: ['full'], rate: true, subject: 'form_id' },
  goal_conversions: { label: 'Goal conversions', source: 'conversion_events', modes: ['full'], rate: false, subject: 'goal_id' },
  server_hits: { label: 'Server-side hits', source: 'ai_bot_traffic', modes: ['adapter'], rate: false, subject: null },
};
export const SERIES_KEYS = Object.keys(SERIES) as SeriesKey[];

export type Coverage = 'measured' | 'not_measured' | 'unknown';
/** One row of get_measurement_series(). value and denominator are null unless coverage is 'measured'. */
export interface SeriesPoint { day: string; value: number | null; denominator: number | null; coverage: Coverage }

const CONSENT: SeriesKey[] = ['consent_choices', 'analytics_accept_rate', 'sessions', 'page_views', 'form_starts',
  'form_completions', 'form_completion_rate'];

/** Which series a change in site_changes.setting can move (§8.1). [] = recorded, never a cause. */
export const CHANGE_SERIES: Record<string, SeriesKey[] | 'all'> = {
  conversion_goals: ['goal_conversions'],
  tracking_mode: CONSENT,
  consent_setup: CONSENT,
  consent_cmp: CONSENT,
  banner_language: CONSENT,
  cookie_consent_enabled: CONSENT,
  support_gpc: CONSENT,
  cookiefree_mode: CONSENT,
  cookiefree_method: CONSENT,
  jurisdiction_tighten: CONSENT,
  legal_profile: CONSENT,
  policy_confirmation: CONSENT,
  aggregate_measurement: ['aggregate_visits'],
  timezone: 'all',
  snippet_version: 'all',
  is_active: 'all',
  session_timeout_minutes: ['sessions'],
  server_logs: ['server_hits'],
  anonymize_ip: [],
  data_retention_days: [],
  heatmap_tracking_enabled: [],
  click_to_load_enabled: [],
  ga_property_id: [],
  ga4: [],
  reported_channel: [],
};

export function seriesForChange(setting: string): SeriesKey[] {
  const v = Object.hasOwn(CHANGE_SERIES, setting) ? CHANGE_SERIES[setting] : [];
  return v === 'all' ? [...SERIES_KEYS] : [...v];
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `node --test tests/foundation/measurement-intel-types.test.mjs`
Expected: PASS (6 tests).

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/measurement-intel/evidence.ts supabase/functions/_shared/measurement-intel/series.ts tests/foundation/measurement-intel-types.test.mjs
git commit -m "feat(measurement-intel): evidence shape and series catalogue"
```

---

### Task 2: Change log, `site_changes` view, quality periods, retention

**Files:**
- Create: `supabase/migrations/<version>_site_change_log.sql` (path printed by the script)
- Create: `tests/foundation/measurement-intel-fixture.mjs`
- Test: `tests/foundation/site-change-log.test.mjs`

**Interfaces:**
- Consumes:
  - `CHANGE_SERIES` from Task 1.
  - From PR 0: `public.external_import_runs` and `public.measurement_intel_retention()`.
  - Existing tables: `sites`, `gdpr_settings`, `site_uptime.snippet_version`, `site_jurisdiction_tighten`, `ga_property_changes`, `site_legal_profile_log`, `policy_confirmations`, `server_log_imports`.
- Produces:
  - `public.site_change_log` (table).
  - `public.goal_changes(p_old jsonb, p_new jsonb) RETURNS jsonb`, which returns NULL when nothing changed.
  - `public.site_changes` view, columns `(site_id uuid, changed_at timestamptz, kind text, setting text, summary jsonb, source text)`.
    - `kind` is one of `'setting' | 'snippet_version' | 'import_run'`.
  - `public.measurement_quality_periods` (table; PR 2 writes it, and PR 2 adds the FK on `incident_id`).
  - `measurement_intel_retention()` now also returns the keys `site_change_log` and `measurement_quality_periods`.
  - Fixture: `intelDb({ upTo })` and the re-exported `OWNER`, `OTHER`, `S1`, `S2`, `asUser`.

- [ ] **Step 1: Create the migration file path**

Run: `node scripts/next-migration.mjs site_change_log`
Expected: prints `supabase/migrations/<version>_site_change_log.sql`. Use exactly that path.

- [ ] **Step 2: Write the fixture**

Create `tests/foundation/measurement-intel-fixture.mjs`:

```js
// PGlite schema for the Measurement Intelligence tests: the measurement health fixture plus stubs of the log tables
// (only the columns and policies the migrations read, matching prod) and the PR 0 / PR 1 migrations.
import { readdirSync, readFileSync } from 'node:fs';
import { measurementDb, asUser, OWNER, OTHER, S1, S2 } from './measurement-fixture.mjs';

export { asUser, OWNER, OTHER, S1, S2 };

const MIG = new URL('../../supabase/migrations/', import.meta.url);
export const INTEL_MIGRATIONS = ['_ga4_external_conversions.sql', '_site_change_log.sql', '_measurement_series.sql'];
const own = `site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid())`;

/** upTo = how many of INTEL_MIGRATIONS to load (Task 2 tests run before the series migration exists). */
export async function intelDb({ upTo = INTEL_MIGRATIONS.length } = {}) {
  const pg = await measurementDb();
  await pg.exec(`
    ALTER TABLE public.sites ADD COLUMN tracking_mode text NOT NULL DEFAULT 'full',
      ADD COLUMN aggregate_enabled_at timestamptz, ADD COLUMN reported_channel_enabled_at timestamptz,
      ADD COLUMN consent_setup text, ADD COLUMN consent_cmp text, ADD COLUMN banner_language text DEFAULT 'auto',
      ADD COLUMN session_timeout_minutes integer, ADD COLUMN ga_property_id text;
    CREATE POLICY own_update ON public.sites FOR UPDATE TO authenticated USING (user_id = auth.uid());
    GRANT UPDATE ON public.sites TO authenticated;
    ALTER TABLE public.conversion_events ADD COLUMN event_type text;

    CREATE TABLE public.gdpr_settings (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      site_id uuid UNIQUE REFERENCES public.sites(id) ON DELETE CASCADE,
      cookie_consent_enabled boolean DEFAULT true, support_gpc boolean DEFAULT true, cookiefree_mode boolean DEFAULT false,
      cookiefree_method text DEFAULT 'fingerprint', anonymize_ip boolean DEFAULT true, data_retention_days integer DEFAULT 365,
      heatmap_tracking_enabled boolean DEFAULT true, click_to_load_enabled boolean DEFAULT true, contact_email text);
    ALTER TABLE public.gdpr_settings ENABLE ROW LEVEL SECURITY;
    CREATE POLICY own ON public.gdpr_settings FOR ALL TO authenticated USING (${own}) WITH CHECK (${own});
    GRANT ALL ON public.gdpr_settings TO authenticated;

    CREATE TABLE public.site_jurisdiction_tighten (site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
      purpose text NOT NULL, setting text NOT NULL CHECK (setting IN ('opt_in', 'off')), set_by uuid,
      set_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (site_id, purpose));
    ALTER TABLE public.site_jurisdiction_tighten ENABLE ROW LEVEL SECURITY;
    CREATE POLICY own ON public.site_jurisdiction_tighten FOR ALL TO authenticated USING (${own}) WITH CHECK (${own});
    GRANT ALL ON public.site_jurisdiction_tighten TO authenticated;

    -- As 20261221000001_ga_property_guard.sql: service role only.
    CREATE TABLE public.ga_property_changes (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE, old_property_id text, new_property_id text,
      changed_by uuid, changed_role text, changed_at timestamptz NOT NULL DEFAULT now());
    ALTER TABLE public.ga_property_changes ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON public.ga_property_changes FROM PUBLIC, anon, authenticated;
    GRANT SELECT ON public.ga_property_changes TO service_role;

    CREATE TABLE public.site_legal_profile_log (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE, establishment_country text, markets text[],
      answers jsonb, changed_by uuid, changed_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.policy_confirmations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE, user_id uuid, consent_setup text NOT NULL,
      tracking_mode text NOT NULL, marketing boolean NOT NULL DEFAULT false, policy_url text,
      checklist_version text NOT NULL, checklist jsonb NOT NULL DEFAULT '{}', confirmed_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.server_log_imports (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE, filename text NOT NULL, log_format text NOT NULL,
      total_lines integer DEFAULT 0, processed_lines integer DEFAULT 0, failed_lines integer DEFAULT 0,
      status text DEFAULT 'processing', error_message text, created_at timestamptz DEFAULT now(), completed_at timestamptz);
    ALTER TABLE public.site_legal_profile_log ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.policy_confirmations ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.server_log_imports ENABLE ROW LEVEL SECURITY;
    CREATE POLICY own ON public.site_legal_profile_log FOR SELECT TO authenticated USING (${own});
    CREATE POLICY own ON public.policy_confirmations FOR SELECT TO authenticated USING (${own});
    CREATE POLICY own ON public.server_log_imports FOR SELECT TO authenticated USING (${own});
    GRANT SELECT ON public.site_legal_profile_log, public.policy_confirmations, public.server_log_imports TO authenticated;

    -- Same as 20261231200012_site_timezone.sql.
    CREATE FUNCTION public.use_site_timezone(p_site_id uuid) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY INVOKER
      SET search_path = '' AS $$
    DECLARE v_tz text := public.site_tz(p_site_id);
    BEGIN PERFORM pg_catalog.set_config('TimeZone', v_tz, true); RETURN v_tz; END; $$;
  `);
  const files = readdirSync(MIG);
  for (const suffix of INTEL_MIGRATIONS.slice(0, upTo)) {
    const f = files.find((n) => n.endsWith(suffix));
    if (!f) throw new Error(`migration *${suffix} missing`);
    await pg.exec(readFileSync(new URL(f, MIG), 'utf8'));
  }
  return pg;
}
```

- [ ] **Step 3: Write the failing test**

Create `tests/foundation/site-change-log.test.mjs`:

```js
// site_change_log, the site_changes view, measurement_quality_periods and their retention
// (spec 2026-12-16-measurement-intelligence-design.md §5, §10, §15).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { intelDb, asUser, OWNER, OTHER, S1, S2 } from './measurement-intel-fixture.mjs';
import { CHANGE_SERIES } from '../../supabase/functions/_shared/measurement-intel/series.ts';

const db = () => intelDb({ upTo: 2 });
const log = async (pg, site = S1) => (await pg.query(
  `SELECT setting, source_table, actor, actor_kind, old_value, new_value FROM public.site_change_log
    WHERE site_id = $1 ORDER BY id`, [site])).rows;

test('sites settings are logged with the actor; other columns are not', async () => {
  const pg = await db();
  await asUser(pg, OWNER, () => pg.query(
    `UPDATE public.sites SET tracking_mode = 'cookieless', banner_language = 'sv', domain = 'new.example.test' WHERE id = $1`, [S1]));
  let rows = await log(pg);
  assert.deepEqual(rows.map((r) => r.setting).sort(), ['banner_language', 'tracking_mode']);
  const tm = rows.find((r) => r.setting === 'tracking_mode');
  assert.deepEqual([tm.old_value, tm.new_value, tm.actor, tm.actor_kind, tm.source_table],
    ['full', 'cookieless', OWNER, 'user', 'sites']);

  await pg.query(`UPDATE public.sites SET is_active = false WHERE id = $1`, [S1]);   // no JWT = service
  rows = await log(pg);
  const act = rows.find((r) => r.setting === 'is_active');
  assert.deepEqual([act.old_value, act.new_value, act.actor, act.actor_kind], [true, false, null, 'service']);

  await pg.query(`UPDATE public.sites SET timezone = timezone WHERE id = $1`, [S1]);  // same value
  assert.equal((await log(pg)).length, 3);
});

test('goal changes are a diff without selector values; a reorder logs nothing', async () => {
  const pg = await db();
  const g1 = { id: 'g1', name: 'Lead', type: 'form_submission', selector: '#secret-form', is_primary: false };
  const g2 = { id: 'g2', name: 'Call', type: 'phone_click', selector: 'a[href^="tel:"]' };
  const set = (goals) => pg.query(`UPDATE public.sites SET conversion_goals = $2::jsonb WHERE id = $1`, [S1, JSON.stringify(goals)]);

  await set([g1]);
  await set([{ ...g1, name: 'Lead form', is_primary: true }, g2]);
  await set([g2, { ...g1, name: 'Lead form', is_primary: true }]);       // reorder only
  await set([g2, { ...g1, name: 'Lead form', is_primary: true, selector: '#other-secret' }]);
  await set([g2]);

  const rows = (await log(pg)).filter((r) => r.setting === 'conversion_goals');
  assert.equal(rows.length, 4, 'the reorder is not logged');
  assert.ok(rows.every((r) => r.old_value === null));
  assert.deepEqual(rows[0].new_value, { added: [{ id: 'g1', name: 'Lead', type: 'form_submission' }], removed: [], changed: [] });
  assert.deepEqual(rows[1].new_value, {
    added: [{ id: 'g2', name: 'Call', type: 'phone_click' }], removed: [],
    changed: [{ id: 'g1', name: 'Lead form', fields: ['is_primary', 'name'], is_primary: { old: false, new: true } }],
  });
  assert.deepEqual(rows[2].new_value.changed, [{ id: 'g1', name: 'Lead form', fields: ['selector'] }]);
  assert.deepEqual(rows[3].new_value.removed, [{ id: 'g1', name: 'Lead form', type: 'form_submission' }]);
  const text = JSON.stringify(rows);
  assert.ok(!text.includes('secret') && !text.includes('tel:'), 'selector values never logged');
});

test('gdpr_settings: insert and update are logged, the contact email never', async () => {
  const pg = await db();
  await asUser(pg, OWNER, () => pg.query(
    `INSERT INTO public.gdpr_settings (site_id, data_retention_days, contact_email) VALUES ($1, 30, 'dpo@example.test')`, [S1]));
  let rows = await log(pg);
  assert.deepEqual(rows.map((r) => r.setting).sort(), ['anonymize_ip', 'click_to_load_enabled', 'cookie_consent_enabled',
    'cookiefree_method', 'cookiefree_mode', 'data_retention_days', 'heatmap_tracking_enabled', 'support_gpc']);
  assert.ok(rows.every((r) => r.old_value === null && r.source_table === 'gdpr_settings'));

  await asUser(pg, OWNER, () => pg.query(`UPDATE public.gdpr_settings SET contact_email = 'new@example.test' WHERE site_id = $1`, [S1]));
  assert.equal((await log(pg)).length, 8);
  await asUser(pg, OWNER, () => pg.query(`UPDATE public.gdpr_settings SET support_gpc = false WHERE site_id = $1`, [S1]));
  rows = await log(pg);
  assert.deepEqual(rows.at(-1).setting, 'support_gpc');
  assert.deepEqual([rows.at(-1).old_value, rows.at(-1).new_value], [true, false]);
  assert.ok(!JSON.stringify(rows).includes('example.test'));
});

test('jurisdiction tighten: insert, update and delete are logged; a no-op update is not', async () => {
  const pg = await db();
  await asUser(pg, OWNER, async () => {
    await pg.query(`INSERT INTO public.site_jurisdiction_tighten (site_id, purpose, setting) VALUES ($1, 'analytics', 'opt_in')`, [S1]);
    await pg.query(`UPDATE public.site_jurisdiction_tighten SET setting = 'off' WHERE site_id = $1`, [S1]);
    await pg.query(`UPDATE public.site_jurisdiction_tighten SET set_at = now() WHERE site_id = $1`, [S1]);
    await pg.query(`DELETE FROM public.site_jurisdiction_tighten WHERE site_id = $1`, [S1]);
  });
  const rows = await log(pg);
  assert.deepEqual(rows.map((r) => [r.setting, r.old_value, r.new_value]), [
    ['jurisdiction_tighten', null, { purpose: 'analytics', setting: 'opt_in' }],
    ['jurisdiction_tighten', { purpose: 'analytics', setting: 'opt_in' }, { purpose: 'analytics', setting: 'off' }],
    ['jurisdiction_tighten', { purpose: 'analytics', setting: 'off' }, null],
  ]);
  assert.ok(rows.every((r) => r.actor === OWNER && r.source_table === 'site_jurisdiction_tighten'));
});

test('deleting a site with tighten rows succeeds and leaves no log rows', async () => {
  const pg = await db();
  await pg.query(`INSERT INTO public.site_jurisdiction_tighten (site_id, purpose, setting) VALUES ($1, 'analytics', 'off')`, [S2]);
  await pg.query(`UPDATE public.sites SET tracking_mode = 'cookieless' WHERE id = $1`, [S2]);
  await pg.query(`DELETE FROM public.sites WHERE id = $1`, [S2]);
  assert.equal((await log(pg, S2)).length, 0);
});

test('snippet_version: a real change is logged, the same value or null is not', async () => {
  const pg = await db();
  await pg.query(`INSERT INTO public.site_uptime (site_id, checked_at, snippet_version) VALUES ($1, now(), '5.5.20')`, [S1]);
  await pg.query(`UPDATE public.site_uptime SET snippet_version = '5.5.20', checked_at = now() WHERE site_id = $1`, [S1]);
  await pg.query(`UPDATE public.site_uptime SET snippet_version = NULL WHERE site_id = $1`, [S1]);
  await pg.query(`UPDATE public.site_uptime SET snippet_version = '5.5.26' WHERE site_id = $1`, [S1]);
  await pg.query(`UPDATE public.site_uptime SET checked_at = now() WHERE site_id = $1`, [S1]);
  const rows = await log(pg);
  assert.deepEqual(rows.map((r) => [r.setting, r.old_value, r.new_value]), [
    ['snippet_version', null, '5.5.20'],
    ['snippet_version', null, '5.5.26'],
  ]);
});

test('site_changes unions the logs for the owner only and never shows identifying fields', async () => {
  const pg = await db();
  await pg.query(`
    INSERT INTO public.ga_property_changes (site_id, old_property_id, new_property_id) VALUES ('${S1}', 'properties/987654', 'properties/876543');
    INSERT INTO public.site_legal_profile_log (site_id, establishment_country, markets, answers) VALUES ('${S1}', 'SE', '{SE,NO}', '{"secretanswer": true}');
    INSERT INTO public.policy_confirmations (site_id, consent_setup, tracking_mode, policy_url, checklist_version)
      VALUES ('${S1}', 'cortiq-banner', 'full', 'https://one.example.test/privacypage', 'v3');
    INSERT INTO public.server_log_imports (site_id, filename, log_format, status, processed_lines) VALUES ('${S1}', 'access-secretfile.log', 'combined', 'completed', 10);
    INSERT INTO public.external_import_runs (site_id, source, date_from, date_to, status, rows) VALUES ('${S1}', 'ga4', '2026-12-01', '2026-12-07', 'ok', 4);
    UPDATE public.sites SET aggregate_measurement = true, aggregate_enabled_at = now(), reported_channel_enabled_at = now() WHERE id = '${S1}';
    INSERT INTO public.ga_property_changes (site_id, new_property_id) VALUES ('${S2}', 'properties/111');
  `);
  const rows = await asUser(pg, OWNER, async () =>
    (await pg.query(`SELECT site_id, kind, setting, summary, source FROM public.site_changes`)).rows
      .sort((a, b) => (a.setting < b.setting ? -1 : 1)));   // code-unit order, independent of DB collation
  assert.ok(rows.every((r) => r.site_id === S1), 'only the owner\'s site');
  assert.deepEqual(rows.map((r) => r.setting), ['aggregate_measurement', 'ga4', 'ga_property_id', 'legal_profile',
    'policy_confirmation', 'reported_channel', 'server_logs']);
  assert.equal(rows.find((r) => r.setting === 'aggregate_measurement').source, 'site_change_log', 'enabled_at row deduplicated');
  assert.deepEqual(rows.find((r) => r.setting === 'legal_profile').summary, { establishment_country: 'SE', markets: ['SE', 'NO'] });
  assert.equal(rows.find((r) => r.setting === 'ga4').kind, 'import_run');
  const text = JSON.stringify(rows);
  for (const s of ['987654', '876543', 'secretanswer', 'privacypage', 'secretfile']) assert.ok(!text.includes(s), s);

  assert.equal(await asUser(pg, OTHER, async () =>
    (await pg.query(`SELECT count(*)::int AS n FROM public.site_changes WHERE site_id = $1`, [S1])).rows[0].n), 0);
  await asUser(pg, OWNER, () => assert.rejects(
    pg.query(`SELECT old_property_id FROM public.ga_property_changes`), /permission denied/));
});

test('clients cannot write the log or quality periods', async () => {
  const pg = await db();
  await asUser(pg, OWNER, async () => {
    await assert.rejects(pg.query(`INSERT INTO public.site_change_log (site_id, actor_kind, source_table, setting)
      VALUES ($1, 'user', 'sites', 'timezone')`, [S1]), /permission denied|row-level security/);
    await assert.rejects(pg.query(`INSERT INTO public.measurement_quality_periods (site_id, series, day_from, day_to, status, basis)
      VALUES ($1, 'sessions', '2026-12-01', '2026-12-02', 'missing', 'coverage')`, [S1]), /permission denied|row-level security/);
  });
});

test('quality periods: owner reads own rows; owner reports never confirm a fault', async () => {
  const pg = await db();
  await pg.query(`INSERT INTO public.measurement_quality_periods (site_id, series, subject, day_from, day_to, status, basis)
    VALUES ($1, 'form_completions', '{"form_id":"contact"}', '2026-12-01', '2026-12-03', 'suspected_fault', 'diagnosis'),
           ($2, 'all', NULL, '2026-12-01', '2026-12-01', 'missing', 'coverage')`, [S1, S2]);
  await assert.rejects(pg.query(`INSERT INTO public.measurement_quality_periods (site_id, series, day_from, day_to, status, basis)
    VALUES ($1, 'sessions', '2026-12-01', '2026-12-01', 'confirmed_fault', 'owner_reported')`, [S1]), /check/i);
  await assert.rejects(pg.query(`INSERT INTO public.measurement_quality_periods (site_id, series, day_from, day_to, status, basis)
    VALUES ($1, 'campaigns', '2026-12-01', '2026-12-01', 'missing', 'coverage')`, [S1]), /check/i);
  const n = await asUser(pg, OWNER, async () =>
    (await pg.query(`SELECT count(*)::int AS n FROM public.measurement_quality_periods`)).rows[0].n);
  assert.equal(n, 1);
});

test('retention: the change log keeps at least 400 days, quality periods follow the site cutoff', async () => {
  const pg = await db();
  await pg.query(`
    INSERT INTO public.gdpr_settings (site_id, data_retention_days) VALUES ('${S1}', 30);
    DELETE FROM public.site_change_log;
    INSERT INTO public.site_change_log (site_id, changed_at, actor_kind, source_table, setting) VALUES
      ('${S1}', now() - interval '399 days', 'service', 'sites', 'timezone'),
      ('${S1}', now() - interval '401 days', 'service', 'sites', 'timezone'),
      ('${S2}', now() - interval '401 days', 'service', 'sites', 'timezone');
    INSERT INTO public.measurement_quality_periods (site_id, series, day_from, day_to, status, basis) VALUES
      ('${S1}', 'sessions', current_date - 40, current_date - 35, 'missing', 'coverage'),
      ('${S1}', 'sessions', current_date - 40, current_date - 5, 'missing', 'coverage'),
      ('${S2}', 'sessions', current_date - 40, current_date - 35, 'missing', 'coverage');
  `);
  const r = (await pg.query(`SELECT public.measurement_intel_retention() AS r`)).rows[0].r;
  assert.equal(r.site_change_log, 2, 'S1 401 d and S2 401 d (S2 default 365 → floor 400)');
  assert.equal(r.measurement_quality_periods, 1, 'only S1 period that ended before its 30-day cutoff');
  assert.ok('external_conversions_daily' in r && 'runs_timed_out' in r, 'PR 0 keys kept');
  assert.equal((await pg.query(`SELECT count(*)::int AS n FROM public.site_change_log`)).rows[0].n, 1);
});

test('every setting the change log can emit maps to series', () => {
  const MIG = new URL('../../supabase/migrations/', import.meta.url);
  const sql = readFileSync(new URL(readdirSync(MIG).find((f) => f.endsWith('_site_change_log.sql')), MIG), 'utf8');
  const triggerArgs = [...sql.matchAll(/EXECUTE FUNCTION public\.log_site_setting_changes\(([^)]*)\)/g)]
    .flatMap((m) => m[1].split(',').map((s) => s.trim().replace(/'/g, '')));
  assert.ok(triggerArgs.includes('conversion_goals') && triggerArgs.includes('snippet_version'));
  const viewSettings = ['jurisdiction_tighten', 'ga_property_id', 'legal_profile', 'policy_confirmation', 'server_logs',
    'aggregate_measurement', 'reported_channel', 'ga4'];
  for (const s of viewSettings.slice(0, -1)) assert.ok(sql.includes(`'${s}'`), `migration emits ${s}`);
  for (const s of [...triggerArgs, ...viewSettings]) assert.ok(Object.hasOwn(CHANGE_SERIES, s), `CHANGE_SERIES has ${s}`);
});
```

`ga4` is the last entry in `viewSettings`. The view emits it as `external_import_runs.source`, not as a literal, so the literal check skips it. `CHANGE_SERIES` still has to contain it.

- [ ] **Step 4: Run the test to verify it fails**

Run: `node --test tests/foundation/site-change-log.test.mjs`
Expected: FAIL. Every DB test throws `migration *_site_change_log.sql missing`. The static test fails on reading `undefined`.

- [ ] **Step 5: Write the migration**

Write to the path from Step 1:

```sql
-- Measurement Intelligence change log (spec 2026-12-16-measurement-intelligence-design.md §5, §10).
-- site_change_log is written by triggers on the table that owns each setting, so every code path is covered.
-- site_changes is the one read path: it unions this log with the logs that already existed. It never exposes GA
-- property IDs, legal-profile answers, policy URLs or log file names. No backfill.

CREATE TABLE IF NOT EXISTS public.site_change_log (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  site_id      uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  changed_at   timestamptz NOT NULL DEFAULT now(),
  actor        uuid,
  actor_kind   text NOT NULL CHECK (actor_kind IN ('user', 'service')),
  source_table text NOT NULL,
  setting      text NOT NULL,
  old_value    jsonb,
  new_value    jsonb
);
CREATE INDEX IF NOT EXISTS site_change_log_site ON public.site_change_log (site_id, changed_at DESC);
ALTER TABLE public.site_change_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Owners read their change log" ON public.site_change_log;
CREATE POLICY "Owners read their change log" ON public.site_change_log FOR SELECT TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));
REVOKE ALL ON public.site_change_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.site_change_log TO authenticated;
GRANT ALL ON public.site_change_log TO service_role;

-- Goal list diff, matched by goal id: added/removed {id, name, type}; changed {id, name, fields, is_primary?}.
-- Never selector or value contents. NULL when nothing changed (a reorder, or saving the same list).
CREATE OR REPLACE FUNCTION public.goal_changes(p_old jsonb, p_new jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  WITH o AS (
    SELECT g.goal ->> 'id' AS id, g.goal
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_old) = 'array' THEN p_old ELSE '[]'::jsonb END) AS g(goal)
  ), n AS (
    SELECT g.goal ->> 'id' AS id, g.goal
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_new) = 'array' THEN p_new ELSE '[]'::jsonb END) AS g(goal)
  ), added AS (
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'name', n.goal -> 'name', 'type', n.goal -> 'type') ORDER BY n.id), '[]'::jsonb) AS a
      FROM n WHERE NOT EXISTS (SELECT 1 FROM o WHERE o.id = n.id)
  ), removed AS (
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'name', o.goal -> 'name', 'type', o.goal -> 'type') ORDER BY o.id), '[]'::jsonb) AS r
      FROM o WHERE NOT EXISTS (SELECT 1 FROM n WHERE n.id = o.id)
  ), changed AS (
    SELECT coalesce(jsonb_agg(
             jsonb_build_object('id', n.id, 'name', n.goal -> 'name',
               'fields', (SELECT jsonb_agg(k ORDER BY k) FROM jsonb_object_keys(o.goal || n.goal) AS k
                           WHERE k <> 'id' AND (o.goal -> k) IS DISTINCT FROM (n.goal -> k)))
             || CASE WHEN (coalesce(o.goal -> 'is_primary', 'false'::jsonb) = 'true'::jsonb)
                          <> (coalesce(n.goal -> 'is_primary', 'false'::jsonb) = 'true'::jsonb)
                     THEN jsonb_build_object('is_primary', jsonb_build_object(
                            'old', coalesce(o.goal -> 'is_primary', 'false'::jsonb) = 'true'::jsonb,
                            'new', coalesce(n.goal -> 'is_primary', 'false'::jsonb) = 'true'::jsonb))
                     ELSE '{}'::jsonb END
             ORDER BY n.id), '[]'::jsonb) AS c
      FROM o JOIN n ON o.id = n.id
     WHERE o.goal IS DISTINCT FROM n.goal
  )
  SELECT CASE WHEN a = '[]'::jsonb AND r = '[]'::jsonb AND c = '[]'::jsonb THEN NULL
              ELSE jsonb_build_object('added', a, 'removed', r, 'changed', c) END
    FROM added, removed, changed;
$$;
REVOKE ALL ON FUNCTION public.goal_changes(jsonb, jsonb) FROM PUBLIC, anon, authenticated;

-- One trigger function for sites, gdpr_settings and site_uptime: the logged columns come in as trigger arguments.
-- SECURITY DEFINER because the log has no client write grant (same as log_ga_property_change).
CREATE OR REPLACE FUNCTION public.log_site_setting_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_old   jsonb := CASE WHEN TG_OP = 'INSERT' THEN '{}'::jsonb ELSE to_jsonb(OLD) END;
  v_new   jsonb := to_jsonb(NEW);
  v_site  uuid  := (v_new ->> CASE WHEN TG_TABLE_NAME = 'sites' THEN 'id' ELSE 'site_id' END)::uuid;
  v_actor uuid  := auth.uid();
  v_col   text;
  v_o     jsonb;
  v_n     jsonb;
BEGIN
  FOR i IN 0 .. TG_NARGS - 1 LOOP
    v_col := TG_ARGV[i];
    v_o := nullif(v_old -> v_col, 'null'::jsonb);
    v_n := nullif(v_new -> v_col, 'null'::jsonb);
    CONTINUE WHEN v_o IS NOT DISTINCT FROM v_n;
    IF v_col = 'conversion_goals' THEN
      v_n := public.goal_changes(v_o, v_n);
      CONTINUE WHEN v_n IS NULL;
      v_o := NULL;
    ELSIF v_col = 'snippet_version' AND v_n IS NULL THEN
      CONTINUE;  -- record_uptime_check keeps the last version; a null is "not read", not a change
    END IF;
    INSERT INTO public.site_change_log (site_id, actor, actor_kind, source_table, setting, old_value, new_value)
    VALUES (v_site, v_actor, CASE WHEN v_actor IS NULL THEN 'service' ELSE 'user' END, TG_TABLE_NAME, v_col, v_o, v_n);
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.log_site_setting_changes() FROM PUBLIC, anon, authenticated;

-- snippet_version: when it is null, the old value from v_old would be logged as "changed to nothing". The function
-- skips it, and the next real version is logged with old_value = null.
DROP TRIGGER IF EXISTS log_site_changes ON public.sites;
CREATE TRIGGER log_site_changes
  AFTER UPDATE OF conversion_goals, tracking_mode, aggregate_measurement, consent_setup, consent_cmp, banner_language,
    timezone, session_timeout_minutes, is_active ON public.sites
  FOR EACH ROW EXECUTE FUNCTION public.log_site_setting_changes('conversion_goals', 'tracking_mode',
    'aggregate_measurement', 'consent_setup', 'consent_cmp', 'banner_language', 'timezone', 'session_timeout_minutes',
    'is_active');

DROP TRIGGER IF EXISTS log_gdpr_settings_changes ON public.gdpr_settings;
CREATE TRIGGER log_gdpr_settings_changes
  AFTER INSERT OR UPDATE ON public.gdpr_settings
  FOR EACH ROW EXECUTE FUNCTION public.log_site_setting_changes('cookie_consent_enabled', 'support_gpc',
    'cookiefree_mode', 'cookiefree_method', 'anonymize_ip', 'data_retention_days', 'heatmap_tracking_enabled',
    'click_to_load_enabled');

DROP TRIGGER IF EXISTS log_snippet_version_changes ON public.site_uptime;
CREATE TRIGGER log_snippet_version_changes
  AFTER INSERT OR UPDATE OF snippet_version ON public.site_uptime
  FOR EACH ROW EXECUTE FUNCTION public.log_site_setting_changes('snippet_version');
```

Note: the generic function compares old and new with `IS NOT DISTINCT FROM` first. A version that is set to null and then set again is therefore logged as `null → new`, not `old → new`. In production this never happens: `record_uptime_check` keeps the old value with `coalesce`. The test's direct null write only checks that a null is never logged as a change.

Continue the same migration file:

```sql
CREATE OR REPLACE FUNCTION public.log_jurisdiction_tighten_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_site  uuid;
  v_o     jsonb;
  v_n     jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_site := OLD.site_id;
    -- A site deletion cascades here after the site row is gone: nothing to log, and the log row would fail its FK.
    IF NOT EXISTS (SELECT 1 FROM public.sites WHERE id = v_site) THEN
      RETURN NULL;
    END IF;
    v_o := jsonb_build_object('purpose', OLD.purpose, 'setting', OLD.setting);
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.purpose IS NOT DISTINCT FROM OLD.purpose AND NEW.setting IS NOT DISTINCT FROM OLD.setting THEN
      RETURN NULL;
    END IF;
    v_site := NEW.site_id;
    v_o := jsonb_build_object('purpose', OLD.purpose, 'setting', OLD.setting);
    v_n := jsonb_build_object('purpose', NEW.purpose, 'setting', NEW.setting);
  ELSE
    v_site := NEW.site_id;
    v_n := jsonb_build_object('purpose', NEW.purpose, 'setting', NEW.setting);
  END IF;
  INSERT INTO public.site_change_log (site_id, actor, actor_kind, source_table, setting, old_value, new_value)
  VALUES (v_site, v_actor, CASE WHEN v_actor IS NULL THEN 'service' ELSE 'user' END, 'site_jurisdiction_tighten',
          'jurisdiction_tighten', v_o, v_n);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.log_jurisdiction_tighten_change() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS log_jurisdiction_tighten_changes ON public.site_jurisdiction_tighten;
CREATE TRIGGER log_jurisdiction_tighten_changes
  AFTER INSERT OR UPDATE OR DELETE ON public.site_jurisdiction_tighten
  FOR EACH ROW EXECUTE FUNCTION public.log_jurisdiction_tighten_change();

-- The view runs as the caller. ga_property_changes is service role only; the view needs only when a change
-- happened, so owners get those two columns of their own rows. Property IDs stay service role only.
GRANT SELECT (site_id, changed_at) ON public.ga_property_changes TO authenticated;
DROP POLICY IF EXISTS "Owners see when their GA property changed" ON public.ga_property_changes;
CREATE POLICY "Owners see when their GA property changed" ON public.ga_property_changes FOR SELECT TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));

CREATE OR REPLACE VIEW public.site_changes WITH (security_invoker = true) AS
  SELECT l.site_id, l.changed_at,
         CASE WHEN l.setting = 'snippet_version' THEN 'snippet_version' ELSE 'setting' END AS kind,
         l.setting,
         jsonb_build_object('old', l.old_value, 'new', l.new_value, 'actor_kind', l.actor_kind) AS summary,
         'site_change_log'::text AS source
    FROM public.site_change_log l
  UNION ALL
  SELECT g.site_id, g.changed_at, 'setting', 'ga_property_id', '{}'::jsonb, 'ga_property_changes'
    FROM public.ga_property_changes g
  UNION ALL
  SELECT p.site_id, p.changed_at, 'setting', 'legal_profile',
         jsonb_build_object('establishment_country', p.establishment_country, 'markets', to_jsonb(p.markets)),
         'site_legal_profile_log'
    FROM public.site_legal_profile_log p
  UNION ALL
  SELECT c.site_id, c.confirmed_at, 'setting', 'policy_confirmation',
         jsonb_build_object('tracking_mode', c.tracking_mode, 'consent_setup', c.consent_setup, 'marketing', c.marketing,
                            'checklist_version', c.checklist_version),
         'policy_confirmations'
    FROM public.policy_confirmations c
  UNION ALL
  SELECT i.site_id, i.created_at, 'import_run', 'server_logs',
         jsonb_build_object('status', i.status, 'processed_lines', i.processed_lines, 'failed_lines', i.failed_lines,
                            'log_format', i.log_format),
         'server_log_imports'
    FROM public.server_log_imports i
  UNION ALL
  SELECT r.site_id, r.started_at, 'import_run', r.source,
         jsonb_build_object('status', r.status, 'rows', r.rows, 'date_from', r.date_from, 'date_to', r.date_to),
         'external_import_runs'
    FROM public.external_import_runs r
  UNION ALL
  -- Enabled before the change log existed (or by a path that set only the timestamp): skip when the trigger logged it.
  SELECT s.id, s.aggregate_enabled_at, 'setting', 'aggregate_measurement', jsonb_build_object('new', true),
         'sites.aggregate_enabled_at'
    FROM public.sites s
   WHERE s.aggregate_enabled_at IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.site_change_log l
                      WHERE l.site_id = s.id AND l.setting = 'aggregate_measurement'
                        AND abs(extract(epoch FROM l.changed_at - s.aggregate_enabled_at)) <= 60)
  UNION ALL
  SELECT s.id, s.reported_channel_enabled_at, 'setting', 'reported_channel', jsonb_build_object('new', true),
         'sites.reported_channel_enabled_at'
    FROM public.sites s
   WHERE s.reported_channel_enabled_at IS NOT NULL;

REVOKE ALL ON public.site_changes FROM PUBLIC, anon;
GRANT SELECT ON public.site_changes TO authenticated, service_role;

-- Data quality periods (§10). Written by the service role (PR 2); PR 2 adds the incident_id FK with its table.
CREATE TABLE IF NOT EXISTS public.measurement_quality_periods (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id     uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  -- A series key from _shared/measurement-intel/series.ts, or 'all' for a site-wide gap.
  series      text NOT NULL CHECK (series IN ('all', 'sessions', 'page_views', 'aggregate_visits', 'consent_choices',
                'analytics_accept_rate', 'form_starts', 'form_completions', 'form_completion_rate', 'goal_conversions',
                'server_hits')),
  subject     jsonb,
  day_from    date NOT NULL,
  day_to      date NOT NULL CHECK (day_to >= day_from),
  status      text NOT NULL CHECK (status IN ('missing', 'partial', 'suspected_fault', 'confirmed_fault')),
  basis       text NOT NULL CHECK (basis IN ('diagnosis', 'coverage', 'owner_reported')),
  incident_id uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  -- "The owner reports …" never upgrades the data to a confirmed fault.
  CONSTRAINT measurement_quality_owner_not_confirmed CHECK (NOT (basis = 'owner_reported' AND status = 'confirmed_fault'))
);
CREATE INDEX IF NOT EXISTS measurement_quality_periods_site ON public.measurement_quality_periods (site_id, day_from, day_to);
ALTER TABLE public.measurement_quality_periods ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Owners read their quality periods" ON public.measurement_quality_periods;
CREATE POLICY "Owners read their quality periods" ON public.measurement_quality_periods FOR SELECT TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()));
REVOKE ALL ON public.measurement_quality_periods FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.measurement_quality_periods TO authenticated;
GRANT ALL ON public.measurement_quality_periods TO service_role;

-- Retention (§15): PR 0's parts unchanged, plus the change log (site cutoff, at least 400 days) and quality periods
-- (site cutoff: they describe data that is gone after it).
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
  v_changes   bigint;
  v_periods   bigint;
BEGIN
  UPDATE public.external_import_runs SET status = 'failed', error = 'timeout', finished_at = now()
   WHERE status = 'running' AND started_at < now() - interval '1 hour';
  GET DIAGNOSTICS v_timed_out = ROW_COUNT;

  DELETE FROM public.external_conversions_daily e
   USING public.sites s LEFT JOIN public.gdpr_settings g ON g.site_id = s.id
   WHERE e.site_id = s.id AND e.day < (now() - make_interval(days => coalesce(g.data_retention_days, 365)))::date;
  GET DIAGNOSTICS v_daily = ROW_COUNT;

  DELETE FROM public.external_import_runs WHERE started_at < now() - interval '400 days';
  GET DIAGNOSTICS v_runs = ROW_COUNT;

  DELETE FROM public.site_change_log l
   USING public.sites s LEFT JOIN public.gdpr_settings g ON g.site_id = s.id
   WHERE l.site_id = s.id
     AND l.changed_at < now() - make_interval(days => greatest(coalesce(g.data_retention_days, 365), 400));
  GET DIAGNOSTICS v_changes = ROW_COUNT;

  DELETE FROM public.measurement_quality_periods q
   USING public.sites s LEFT JOIN public.gdpr_settings g ON g.site_id = s.id
   WHERE q.site_id = s.id AND q.day_to < (now() - make_interval(days => coalesce(g.data_retention_days, 365)))::date;
  GET DIAGNOSTICS v_periods = ROW_COUNT;

  RETURN jsonb_build_object('external_conversions_daily', v_daily, 'external_import_runs', v_runs,
                            'runs_timed_out', v_timed_out, 'site_change_log', v_changes,
                            'measurement_quality_periods', v_periods);
END;
$$;
REVOKE ALL ON FUNCTION public.measurement_intel_retention() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.measurement_intel_retention() TO service_role;

NOTIFY pgrst, 'reload schema';
```

- [ ] **Step 6: Run the test to verify it passes**

Run: `node --test tests/foundation/site-change-log.test.mjs`
Expected: PASS (11 tests).

If "deleting a site" fails with a foreign key error, the cascade order differs from the one assumed: the log rows were deleted first and the tighten trigger then inserted. The `NOT EXISTS (… sites …)` guard must come before the insert; check that it does. If the snippet test logs `5.5.20 → null`, the null check must come after the `IS NOT DISTINCT FROM` check and before the insert.

- [ ] **Step 7: Run the neighbouring suites**

Run: `node --test tests/foundation/ga4-external-conversions.test.mjs tests/foundation/measurement-health.test.mjs tests/foundation/migration-dates.test.mjs tests/foundation/edge-function-tables.test.mjs tests/foundation/gdpr-settings-isolation.test.mjs`
Expected: PASS. The PR 0 test loads only its own migration, so the redefined retention function does not affect it. If a file name differs, run `ls tests/foundation | grep -i measurement-health` and use what it prints.

- [ ] **Step 8: Commit**

```bash
git add supabase/migrations/*_site_change_log.sql tests/foundation/measurement-intel-fixture.mjs tests/foundation/site-change-log.test.mjs
git commit -m "feat(measurement-intel): site change log, site_changes view, quality periods"
```

---

### Task 3: `get_measurement_series()`

**Files:**
- Create: `supabase/migrations/<version>_measurement_series.sql` (path printed by the script)
- Test: `tests/foundation/measurement-series.test.mjs`

**Interfaces:**
- Consumes:
  - `intelDb()` (all three migrations), `asUser`, `OWNER`, `OTHER`, `S1`, `S2` from the Task 2 fixture.
  - `SERIES_KEYS` from Task 1.
  - Existing: `public.use_site_timezone(uuid)`, `uptime_alerts(site_id, kind, opened_at, resolved_at)`, `gdpr_settings.data_retention_days`.
- Produces:
  - `public.get_measurement_series(p_site_id uuid, p_series text, p_from date, p_to date, p_subject jsonb DEFAULT NULL) RETURNS TABLE(day date, value numeric, denominator numeric, coverage text)`.
  - It raises SQLSTATE `22023` on an unknown series, an invalid range (null, `p_to < p_from`, more than 400 days) or an unknown `goal_id`.
  - It returns no rows when the caller cannot see the site.
  - `p_subject` keys: `form_id` (form series) and `goal_id` (`goal_conversions`).
  - The PR 2 detector and PR 3 tools call this function.

- [ ] **Step 1: Create the migration file path**

Run: `node scripts/next-migration.mjs measurement_series`
Expected: prints `supabase/migrations/<version>_measurement_series.sql`, a later version than `_site_change_log`. Use exactly that path.

- [ ] **Step 2: Write the failing test**

Create `tests/foundation/measurement-series.test.mjs`:

```js
// get_measurement_series(): values per site day and coverage (spec 2026-12-16-measurement-intelligence-design.md
// §7.1, §7.2). Missing data is never 0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { intelDb, asUser, OWNER, OTHER, S1 } from './measurement-intel-fixture.mjs';
import { SERIES_KEYS } from '../../supabase/functions/_shared/measurement-intel/series.ts';

const TZ = 'Europe/Stockholm';
async function db() {
  const pg = await intelDb();
  await pg.query(`UPDATE public.sites SET timezone = $2 WHERE id = $1`, [S1, TZ]);
  return pg;
}
/** Local day n days before today in Stockholm, as 'YYYY-MM-DD'. */
const day = async (pg, n) => (await pg.query(
  `SELECT ((now() AT TIME ZONE '${TZ}')::date - $1::int)::text AS d`, [n])).rows[0].d;
/** Local noon of a day, as an instant. */
const noon = (d) => `${d} 12:00:00 ${TZ}`;
const series = (pg, key, from, to, subject = null, user = OWNER) => asUser(pg, user, async () => (await pg.query(
  `SELECT day::text, value::float8 AS value, denominator::float8 AS denominator, coverage
     FROM public.get_measurement_series($1, $2, $3::date, $4::date, $5::jsonb)`,
  [S1, key, from, to, subject === null ? null : JSON.stringify(subject)])).rows);
const pick = (rows, d) => rows.find((r) => r.day === d);

test('unknown series and invalid ranges raise', async () => {
  const pg = await db();
  const d = await day(pg, 3);
  await assert.rejects(series(pg, 'campaigns', d, d), /unknown series/);
  await assert.rejects(series(pg, 'sessions', d, await day(pg, 4)), /invalid range/);
  await assert.rejects(series(pg, 'sessions', await day(pg, 405), d), /invalid range/);   // 402 days
});

test('days are site-local; missing is not zero', async () => {
  const pg = await db();
  const [d10, d6, d5, d4] = [await day(pg, 10), await day(pg, 6), await day(pg, 5), await day(pg, 4)];
  await pg.query(`INSERT INTO public.tracking_sessions (site_id, started_at) VALUES ($1, $2::timestamptz), ($1, $3::timestamptz)`,
    [S1, noon(d10), `${d5}T23:30:00Z`]);                          // 23:30 UTC = 00:30 or 01:30 next local day
  await pg.query(`INSERT INTO public.page_views (site_id, viewed_at) VALUES ($1, $2::timestamptz)`, [S1, noon(d5)]);
  const rows = await series(pg, 'sessions', d6, d4);
  assert.deepEqual(rows.map((r) => r.day), [d6, d5, d4]);
  assert.deepEqual(pick(rows, d4), { day: d4, value: 1, denominator: null, coverage: 'measured' });
  assert.deepEqual(pick(rows, d5), { day: d5, value: 0, denominator: null, coverage: 'measured' }, 'another signal → real zero');
  assert.deepEqual(pick(rows, d6), { day: d6, value: null, denominator: null, coverage: 'unknown' }, 'no signal → unknown');
  const before = await series(pg, 'sessions', await day(pg, 12), await day(pg, 11));
  assert.ok(before.every((r) => r.coverage === 'not_measured' && r.value === null), 'before the first data');
});

test('a down alert covering the whole local day is not measured; a partial one is', async () => {
  const pg = await db();
  const [d12, d8, d7, d6, d5] = [await day(pg, 12), await day(pg, 8), await day(pg, 7), await day(pg, 6), await day(pg, 5)];
  await pg.query(`INSERT INTO public.tracking_sessions (site_id, started_at) VALUES ($1, $2::timestamptz)`, [S1, noon(d12)]);
  for (const d of [d8, d7, d6, d5]) {
    await pg.query(`INSERT INTO public.page_views (site_id, viewed_at) VALUES ($1, $2::timestamptz)`, [S1, noon(d)]);
  }
  await pg.query(`INSERT INTO public.uptime_alerts (site_id, kind, opened_at, resolved_at) VALUES
    ($1, 'down', ($2::date::timestamp AT TIME ZONE '${TZ}') - interval '1 hour', ($3::date::timestamp AT TIME ZONE '${TZ}') + interval '10 minutes'),
    ($1, 'snippet_missing', ($4::date::timestamp AT TIME ZONE '${TZ}') - interval '1 hour', ($4::date::timestamp AT TIME ZONE '${TZ}') + interval '25 hours')`,
    [S1, d8, d6, d5]);
  const rows = await series(pg, 'sessions', d8, d5);
  assert.equal(pick(rows, d8).coverage, 'not_measured');
  assert.equal(pick(rows, d7).coverage, 'not_measured');
  assert.deepEqual(pick(rows, d6), { day: d6, value: 0, denominator: null, coverage: 'measured' }, '10 minutes down');
  assert.deepEqual(pick(rows, d5), { day: d5, value: null, denominator: null, coverage: 'unknown' }, 'snippet gone all day');
});

test('rates return numerator and denominator; forms filter by form_id', async () => {
  const pg = await db();
  const [d4, d3] = [await day(pg, 4), await day(pg, 3)];
  await pg.query(`INSERT INTO public.cookie_consents (site_id, created_at, consent_types) VALUES
    ($1, $2::timestamptz, '{"analytics": true}'), ($1, $2::timestamptz, '{"analytics": false}'), ($1, $2::timestamptz, '{}'),
    ($1, $3::timestamptz, '{"analytics": true}')`, [S1, noon(d3), noon(d4)]);
  await pg.query(`INSERT INTO public.form_sessions (site_id, form_id, started_at, completed_at) VALUES
    ($1, 'contact', $2::timestamptz, $2::timestamptz), ($1, 'contact', $2::timestamptz, NULL),
    ($1, 'newsletter', $2::timestamptz, $2::timestamptz), ($1, 'contact', $3::timestamptz, NULL)`, [S1, noon(d3), noon(d4)]);
  assert.deepEqual(pick(await series(pg, 'analytics_accept_rate', d4, d3), d3), { day: d3, value: 1, denominator: 3, coverage: 'measured' });
  assert.equal(pick(await series(pg, 'consent_choices', d4, d3), d3).value, 3);
  assert.deepEqual(pick(await series(pg, 'form_completion_rate', d4, d3, { form_id: 'contact' }), d3),
    { day: d3, value: 1, denominator: 2, coverage: 'measured' });
  assert.equal(pick(await series(pg, 'form_starts', d4, d3), d3).value, 3);
  assert.equal(pick(await series(pg, 'form_completions', d4, d3, { form_id: 'contact' }), d4).value, 0,
    'd4: a start but no completion, with signals → measured zero');
});

test('goal conversions: one goal, all goals, unknown goal, cookieless mode', async () => {
  const pg = await db();
  const d3 = await day(pg, 3);
  await pg.query(`UPDATE public.sites SET conversion_goals = $2::jsonb WHERE id = $1`, [S1, JSON.stringify([
    { id: 'g1', name: 'lead', type: 'form_submission', selector: '#contact-form, .alt' },
    { id: 'g2', name: 'call', type: 'phone_click', selector: '' },
  ])]);
  await pg.query(`INSERT INTO public.conversion_events (site_id, event_name, element_selector, created_at) VALUES
    ($1, 'lead', NULL, $2::timestamptz), ($1, 'submit', 'form#contact-form.big', $2::timestamptz),
    ($1, 'call', NULL, $2::timestamptz), ($1, 'other', 'div.x', $2::timestamptz)`, [S1, noon(d3)]);
  assert.equal(pick(await series(pg, 'goal_conversions', d3, d3, { goal_id: 'g1' }), d3).value, 2);
  assert.equal(pick(await series(pg, 'goal_conversions', d3, d3), d3).value, 3);
  await assert.rejects(series(pg, 'goal_conversions', d3, d3, { goal_id: 'g9' }), /unknown goal/);
  await pg.query(`UPDATE public.sites SET tracking_mode = 'cookieless' WHERE id = $1`, [S1]);
  const d2 = await day(pg, 2);
  await pg.query(`INSERT INTO public.page_views (site_id, viewed_at) VALUES ($1, $2::timestamptz)`, [S1, noon(d2)]);
  assert.equal(pick(await series(pg, 'goal_conversions', d2, d2), d2).coverage, 'not_measured', 'cookieless records no conversions');
});

test('another user gets no rows; aggregate series follow the method', async () => {
  const pg = await db();
  const [d6, d5, d4] = [await day(pg, 6), await day(pg, 5), await day(pg, 4)];
  await pg.query(`INSERT INTO public.page_views (site_id, viewed_at) VALUES ($1, $2::timestamptz)`, [S1, noon(d5)]);
  assert.deepEqual(await series(pg, 'page_views', d6, d4, null, OTHER), []);

  await pg.query(`INSERT INTO public.aggregate_sources_daily (site_id, day, visits) VALUES ($1, $2, 7), ($1, $3, 9)`, [S1, d6, d4]);
  let rows = await series(pg, 'aggregate_visits', d6, d4);
  assert.ok(rows.every((r) => r.coverage === 'measured' || r.coverage === 'not_measured'));
  assert.equal(pick(rows, d5).coverage, 'not_measured', 'aggregate off and no own data');

  await pg.query(`UPDATE public.sites SET aggregate_measurement = true, aggregate_enabled_at = $2::timestamptz WHERE id = $1`,
    [S1, noon(d5)]);
  rows = await series(pg, 'aggregate_visits', d6, d4);
  assert.equal(pick(rows, d6).value, 7, 'own data is measured');
  assert.deepEqual(pick(rows, d5), { day: d5, value: 0, denominator: null, coverage: 'measured' });
  assert.equal(pick(rows, d4).value, 9);
});

test('retention cutoff, inactive sites, today and the future', async () => {
  const pg = await db();
  const [d50, d40, d35, d1] = [await day(pg, 50), await day(pg, 40), await day(pg, 35), await day(pg, 1)];
  const today = await day(pg, 0), tomorrow = await day(pg, -1);
  await pg.query(`INSERT INTO public.gdpr_settings (site_id, data_retention_days) VALUES ($1, 30)`, [S1]);
  await pg.query(`INSERT INTO public.tracking_sessions (site_id, started_at) VALUES ($1, $2::timestamptz)`, [S1, noon(d50)]);
  for (const d of [d40, d1, today]) {
    await pg.query(`INSERT INTO public.page_views (site_id, viewed_at) VALUES ($1, $2::timestamptz)`, [S1, noon(d)]);
  }
  assert.ok((await series(pg, 'sessions', d40, d35)).every((r) => r.coverage === 'not_measured'), 'before the cutoff');
  const recent = await series(pg, 'sessions', d1, tomorrow);
  assert.equal(pick(recent, d1).coverage, 'measured');
  assert.equal(pick(recent, today).coverage, 'unknown', 'today is not closed');
  assert.equal(pick(recent, tomorrow).coverage, 'not_measured');
  await pg.query(`UPDATE public.sites SET is_active = false WHERE id = $1`, [S1]);
  assert.equal(pick(await series(pg, 'sessions', d1, d1), d1).coverage, 'not_measured', 'inactive site');
});

const MIG = new URL('../../supabase/migrations/', import.meta.url);
const SQL = readFileSync(new URL(readdirSync(MIG).find((f) => f.endsWith('_measurement_series.sql')) ?? 'missing', MIG), 'utf8');

test('the RPC follows the site time zone pattern', () => {
  const head = SQL.slice(SQL.indexOf('CREATE OR REPLACE FUNCTION public.get_measurement_series'), SQL.search(/\bAS \$\$/));
  assert.match(head, /SECURITY INVOKER/);
  assert.match(head, /SET "TimeZone" = 'UTC'/);
  assert.match(SQL, /DECLARE\s+v_site_tz text := public\.use_site_timezone\(p_site_id\);/);
  assert.doesNotMatch(SQL.replace(/SET "TimeZone" = 'UTC'/, ''), /'UTC'/, 'no hard-coded UTC day');
});

test('the RPC accepts exactly SERIES_KEYS', () => {
  const list = SQL.match(/p_series NOT IN \(([^)]*)\)/)[1].split(',').map((s) => s.trim().replace(/'/g, ''));
  assert.deepEqual(list.sort(), [...SERIES_KEYS].sort());
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `node --test tests/foundation/measurement-series.test.mjs`
Expected: FAIL. The DB tests throw `migration *_measurement_series.sql missing`, and the file-level `readFileSync` throws ENOENT on `missing`.

- [ ] **Step 4: Write the migration**

Write to the path from Step 1:

```sql
-- Measurement Intelligence series (spec 2026-12-16-measurement-intelligence-design.md §7.1, §7.2).
-- One row per site day for one series. coverage:
--   measured     — the series had data that day, or the site sent another signal (page view, aggregate visit, consent
--                  choice, server hit) and no snippet_missing alert covered the whole day: value is real, zero included;
--   not_measured — outside the site's mode, before the series' first data (or aggregate_enabled_at), before the
--                  retention cutoff, site inactive, a future day, or a down alert covering the whole local day;
--   unknown      — neither can be shown (today counts as unknown until it has data; it is not closed).
-- value/denominator are null unless measured. Rates: value = numerator, denominator = denominator.
-- Uptime alert intervals stand in for per-day uptime checks (site_uptime keeps only the latest check): see
-- docs/superpowers/plans/2026-12-16-measurement-intelligence-index.md. The keys are SERIES_KEYS in
-- supabase/functions/_shared/measurement-intel/series.ts (measurement-series.test.mjs keeps them equal).

CREATE OR REPLACE FUNCTION public.get_measurement_series(
  p_site_id uuid, p_series text, p_from date, p_to date, p_subject jsonb DEFAULT NULL)
RETURNS TABLE(day date, value numeric, denominator numeric, coverage text)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = '' SET "TimeZone" = 'UTC'
AS $$
#variable_conflict use_column
DECLARE
  v_site_tz text := public.use_site_timezone(p_site_id);
  v_site    record;
  v_today   date;
  v_cutoff  date;
  v_since   date;
  v_mode_ok boolean := true;
  v_rate    boolean := p_series IN ('analytics_accept_rate', 'form_completion_rate');
  v_counts  jsonb := '{}'::jsonb;   -- 'YYYY-MM-DD' -> [numerator] or [numerator, denominator]
  v_signal  jsonb := '{}'::jsonb;   -- 'YYYY-MM-DD' -> true when the site sent any signal that day
  v_start   timestamptz;
  v_end     timestamptz;
  v_form    text := nullif(p_subject ->> 'form_id', '');
  v_goal    text := nullif(p_subject ->> 'goal_id', '');
  v_goals   jsonb;
BEGIN
  IF p_series IS NULL OR p_series NOT IN ('sessions', 'page_views', 'aggregate_visits', 'consent_choices', 'analytics_accept_rate', 'form_starts', 'form_completions', 'form_completion_rate', 'goal_conversions', 'server_hits') THEN
    RAISE EXCEPTION 'unknown series %', p_series USING ERRCODE = '22023';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 400 THEN
    RAISE EXCEPTION 'invalid range % to %', p_from, p_to USING ERRCODE = '22023';
  END IF;

  SELECT s.is_active, s.tracking_mode, s.aggregate_measurement, s.aggregate_enabled_at, s.conversion_goals
    INTO v_site FROM public.sites s WHERE s.id = p_site_id;
  IF NOT FOUND THEN
    RETURN;   -- not the caller's site (RLS) or no such site: no rows, nothing revealed
  END IF;

  v_today  := now()::date;          -- local: use_site_timezone set the zone
  v_cutoff := v_today - coalesce((SELECT g.data_retention_days FROM public.gdpr_settings g WHERE g.site_id = p_site_id LIMIT 1), 365);
  v_start  := p_from::timestamptz;
  v_end    := (p_to + 1)::timestamptz;

  IF p_series IN ('form_starts', 'form_completions', 'form_completion_rate', 'goal_conversions') THEN
    v_mode_ok := v_site.tracking_mode = 'full';
  ELSIF p_series = 'aggregate_visits' THEN
    v_mode_ok := coalesce(v_site.aggregate_measurement, false);
  END IF;

  CASE p_series
  WHEN 'sessions' THEN
    SELECT min(t.started_at)::date INTO v_since FROM public.tracking_sessions t WHERE t.site_id = p_site_id;
    SELECT coalesce(jsonb_object_agg(x.d::text, jsonb_build_array(x.n)), '{}'::jsonb) INTO v_counts
      FROM (SELECT t.started_at::date AS d, count(*) AS n FROM public.tracking_sessions t
             WHERE t.site_id = p_site_id AND t.started_at >= v_start AND t.started_at < v_end GROUP BY 1) x;
  WHEN 'page_views' THEN
    SELECT min(p.viewed_at)::date INTO v_since FROM public.page_views p WHERE p.site_id = p_site_id;
    SELECT coalesce(jsonb_object_agg(x.d::text, jsonb_build_array(x.n)), '{}'::jsonb) INTO v_counts
      FROM (SELECT p.viewed_at::date AS d, count(*) AS n FROM public.page_views p
             WHERE p.site_id = p_site_id AND p.viewed_at >= v_start AND p.viewed_at < v_end GROUP BY 1) x;
  WHEN 'aggregate_visits' THEN
    -- greatest() ignores nulls: the enable date when there is no data yet, the first day when enabled_at is unknown.
    SELECT greatest(min(a.day), v_site.aggregate_enabled_at::date) INTO v_since
      FROM public.aggregate_sources_daily a WHERE a.site_id = p_site_id;
    SELECT coalesce(jsonb_object_agg(x.d::text, jsonb_build_array(x.n)), '{}'::jsonb) INTO v_counts
      FROM (SELECT a.day AS d, sum(a.visits) AS n FROM public.aggregate_sources_daily a
             WHERE a.site_id = p_site_id AND a.day BETWEEN p_from AND p_to GROUP BY 1) x;
  WHEN 'consent_choices', 'analytics_accept_rate' THEN
    SELECT min(c.created_at)::date INTO v_since FROM public.cookie_consents c WHERE c.site_id = p_site_id;
    SELECT coalesce(jsonb_object_agg(x.d::text,
             CASE WHEN v_rate THEN jsonb_build_array(x.acc, x.n) ELSE jsonb_build_array(x.n) END), '{}'::jsonb) INTO v_counts
      FROM (SELECT c.created_at::date AS d, count(*) AS n,
                   count(*) FILTER (WHERE c.consent_types ->> 'analytics' = 'true') AS acc
              FROM public.cookie_consents c
             WHERE c.site_id = p_site_id AND c.created_at >= v_start AND c.created_at < v_end GROUP BY 1) x;
  WHEN 'form_starts', 'form_completion_rate' THEN
    SELECT min(f.started_at)::date INTO v_since FROM public.form_sessions f
     WHERE f.site_id = p_site_id AND (v_form IS NULL OR f.form_id = v_form);
    -- The rate counts completions of the sessions started that day, so numerator ≤ denominator.
    SELECT coalesce(jsonb_object_agg(x.d::text,
             CASE WHEN v_rate THEN jsonb_build_array(x.done, x.n) ELSE jsonb_build_array(x.n) END), '{}'::jsonb) INTO v_counts
      FROM (SELECT f.started_at::date AS d, count(*) AS n, count(*) FILTER (WHERE f.completed_at IS NOT NULL) AS done
              FROM public.form_sessions f
             WHERE f.site_id = p_site_id AND (v_form IS NULL OR f.form_id = v_form)
               AND f.started_at >= v_start AND f.started_at < v_end GROUP BY 1) x;
  WHEN 'form_completions' THEN
    SELECT min(f.started_at)::date INTO v_since FROM public.form_sessions f
     WHERE f.site_id = p_site_id AND (v_form IS NULL OR f.form_id = v_form);
    SELECT coalesce(jsonb_object_agg(x.d::text, jsonb_build_array(x.n)), '{}'::jsonb) INTO v_counts
      FROM (SELECT f.completed_at::date AS d, count(*) AS n FROM public.form_sessions f
             WHERE f.site_id = p_site_id AND (v_form IS NULL OR f.form_id = v_form)
               AND f.completed_at >= v_start AND f.completed_at < v_end GROUP BY 1) x;
  WHEN 'goal_conversions' THEN
    v_goals := CASE WHEN jsonb_typeof(v_site.conversion_goals) = 'array' THEN v_site.conversion_goals ELSE '[]'::jsonb END;
    IF v_goal IS NOT NULL THEN
      v_goals := coalesce((SELECT jsonb_agg(g.goal) FROM jsonb_array_elements(v_goals) AS g(goal)
                            WHERE g.goal ->> 'id' = v_goal), '[]'::jsonb);
      IF v_goals = '[]'::jsonb THEN
        RAISE EXCEPTION 'unknown goal %', v_goal USING ERRCODE = '22023';
      END IF;
    END IF;
    IF v_goals = '[]'::jsonb THEN
      v_mode_ok := false;   -- no goals set up: nothing is measured
    END IF;
    -- Same goal match as get_measurement_health(): event name = goal name, or the first selector part in the selector.
    SELECT min(e.created_at)::date INTO v_since FROM public.conversion_events e
     WHERE e.site_id = p_site_id
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_goals) AS g(goal)
                    WHERE e.event_name = g.goal ->> 'name'
                       OR (nullif(btrim(split_part(coalesce(g.goal ->> 'selector', ''), ',', 1)), '') IS NOT NULL
                           AND strpos(coalesce(e.element_selector, ''), btrim(split_part(g.goal ->> 'selector', ',', 1))) > 0));
    SELECT coalesce(jsonb_object_agg(x.d::text, jsonb_build_array(x.n)), '{}'::jsonb) INTO v_counts
      FROM (SELECT e.created_at::date AS d, count(*) AS n FROM public.conversion_events e
             WHERE e.site_id = p_site_id AND e.created_at >= v_start AND e.created_at < v_end
               AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_goals) AS g(goal)
                            WHERE e.event_name = g.goal ->> 'name'
                               OR (nullif(btrim(split_part(coalesce(g.goal ->> 'selector', ''), ',', 1)), '') IS NOT NULL
                                   AND strpos(coalesce(e.element_selector, ''), btrim(split_part(g.goal ->> 'selector', ',', 1))) > 0))
             GROUP BY 1) x;
  WHEN 'server_hits' THEN
    SELECT min(b.detected_at)::date INTO v_since FROM public.ai_bot_traffic b
     WHERE b.site_id = p_site_id AND b.source = 'server_log';
    SELECT coalesce(jsonb_object_agg(x.d::text, jsonb_build_array(x.n)), '{}'::jsonb) INTO v_counts
      FROM (SELECT b.detected_at::date AS d, count(*) AS n FROM public.ai_bot_traffic b
             WHERE b.site_id = p_site_id AND b.source = 'server_log'
               AND b.detected_at >= v_start AND b.detected_at < v_end GROUP BY 1) x;
  END CASE;

  SELECT coalesce(jsonb_object_agg(x.d::text, true), '{}'::jsonb) INTO v_signal FROM (
    SELECT p.viewed_at::date AS d FROM public.page_views p
     WHERE p.site_id = p_site_id AND p.viewed_at >= v_start AND p.viewed_at < v_end GROUP BY 1
    UNION
    SELECT a.day FROM public.aggregate_sources_daily a
     WHERE a.site_id = p_site_id AND a.day BETWEEN p_from AND p_to AND a.visits > 0 GROUP BY 1
    UNION
    SELECT c.created_at::date FROM public.cookie_consents c
     WHERE c.site_id = p_site_id AND c.created_at >= v_start AND c.created_at < v_end GROUP BY 1
    UNION
    SELECT b.detected_at::date FROM public.ai_bot_traffic b
     WHERE b.site_id = p_site_id AND b.source = 'server_log' AND b.detected_at >= v_start AND b.detected_at < v_end GROUP BY 1
  ) x;

  RETURN QUERY
  WITH days AS (
    SELECT g.d::date AS d, v_counts -> (g.d::date)::text AS c
      FROM generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') AS g(d)
  ), graded AS (
    SELECT days.d, days.c,
      CASE
        WHEN coalesce((days.c ->> 0)::numeric, 0) > 0 OR coalesce((days.c ->> 1)::numeric, 0) > 0 THEN 'measured'
        WHEN NOT v_mode_ok OR v_since IS NULL OR days.d < v_since OR days.d < v_cutoff
          OR NOT coalesce(v_site.is_active, true) OR days.d > v_today
          OR EXISTS (SELECT 1 FROM public.uptime_alerts u
                      WHERE u.site_id = p_site_id AND u.kind = 'down' AND u.opened_at <= days.d::timestamptz
                        AND coalesce(u.resolved_at, 'infinity'::timestamptz) >= (days.d + 1)::timestamptz)
          THEN 'not_measured'
        WHEN days.d = v_today THEN 'unknown'
        WHEN v_signal ? days.d::text
          AND NOT EXISTS (SELECT 1 FROM public.uptime_alerts u
                           WHERE u.site_id = p_site_id AND u.kind = 'snippet_missing' AND u.opened_at <= days.d::timestamptz
                             AND coalesce(u.resolved_at, 'infinity'::timestamptz) >= (days.d + 1)::timestamptz)
          THEN 'measured'
        ELSE 'unknown'
      END AS cov
    FROM days
  )
  SELECT graded.d,
         CASE WHEN graded.cov = 'measured' THEN coalesce((graded.c ->> 0)::numeric, 0) END,
         CASE WHEN graded.cov = 'measured' AND v_rate THEN coalesce((graded.c ->> 1)::numeric, 0) END,
         graded.cov
    FROM graded
   ORDER BY graded.d;
END;
$$;

REVOKE ALL ON FUNCTION public.get_measurement_series(uuid, text, date, date, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_measurement_series(uuid, text, date, date, jsonb) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
```

Keep the `p_series NOT IN (…)` list on one line, as above. The parity test reads it with a single-line regex.

- [ ] **Step 5: Run the test to verify it passes**

Run: `node --test tests/foundation/measurement-series.test.mjs`
Expected: PASS (9 tests).

If "days are site-local" puts the 23:30 UTC session on `d5`, the zone switch did not happen. Check that `v_site_tz` is the first DECLARE initialiser and that the fixture's `use_site_timezone` exists. If the snippet_missing day comes out `measured`, check the alert interval: it must start before local midnight and end after the next one.

- [ ] **Step 6: Run the time zone and neighbouring suites**

Run: `node --test tests/foundation/site-timezone.test.mjs tests/foundation/site-change-log.test.mjs tests/foundation/measurement-intel-types.test.mjs tests/foundation/migration-dates.test.mjs`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add supabase/migrations/*_measurement_series.sql tests/foundation/measurement-series.test.mjs
git commit -m "feat(measurement-intel): get_measurement_series with coverage per site day"
```

---

### Task 4: Docs and ship

**Files:**
- Modify: `CLAUDE.md` (new section after `## Measurement health & conversion alerts (added 2026-11-19)`)
- Modify: `docs/superpowers/plans/2026-12-16-measurement-intelligence-index.md` (status column)

**Interfaces:**
- Consumes: everything above.
- Produces: the conventions that PR 2–4 rely on, written where every session reads them.

- [ ] **Step 1: Add the CLAUDE.md section**

Insert this section directly after the `## Measurement health & conversion alerts (added 2026-11-19)` section, before `## Self-reported attribution`:

```markdown
## Measurement Intelligence (added 2026-12-16)

Spec: `docs/superpowers/specs/2026-12-16-measurement-intelligence-design.md`. Plans: `docs/superpowers/plans/2026-12-16-measurement-intelligence-*.md`.

- **Change log:** `site_change_log`, written only by triggers (`log_site_setting_changes(cols…)` on `sites`,
  `gdpr_settings`, `site_uptime.snippet_version`; `log_jurisdiction_tighten_change` on `site_jurisdiction_tighten`).
  A new setting worth explaining a data change = add it to the trigger's column list and argument list, and to
  `CHANGE_SERIES` in `_shared/measurement-intel/series.ts` (`site-change-log.test.mjs`). Goals are logged as a diff,
  never selector values; never log contact emails, URLs, IDs or free text.
- **Read path:** `site_changes` view (SECURITY INVOKER) = the change log + `ga_property_changes` (time only; owners
  have a column grant on `site_id, changed_at`), legal profile (country/markets, never answers), policy confirmations
  (never the URL), server log imports (never the file name), `external_import_runs`, `aggregate_enabled_at`,
  `reported_channel_enabled_at`. The diagnosis and tools read only this view.
- **Series:** `get_measurement_series(site, series, from, to, subject)` → `(day, value, denominator, coverage)` per
  site day. `coverage`: `measured` / `not_measured` / `unknown`; value is null unless measured, never a stand-in 0.
  Keys = `SERIES_KEYS` (test). A down alert makes a day `not_measured` only when it covers the whole local day.
- **Quality periods:** `measurement_quality_periods` (service role writes; owner reports never `confirmed_fault`).
- **Evidence:** one shape, `_shared/measurement-intel/evidence.ts`; inferred evidence is never `confirmed`.
- Retention: `measurement_intel_retention()` (cron `25 4 * * *`): change log site cutoff but ≥ 400 days; quality
  periods and external conversions at the site cutoff.
```

- [ ] **Step 2: Full suites, type check, build**

Run: `npm run test:foundation && npm run test:unit && npx tsc --noEmit -p tsconfig.app.json && npm run build`
Expected: all green. Nothing under `src/` imports the new files yet, so the type check is unaffected, and so are the build's ontology `--check` and SRI pin.

- [ ] **Step 3: Commit**

```bash
git add CLAUDE.md
git commit -m "docs: Measurement Intelligence conventions (change log, series, coverage)"
```

- [ ] **Step 4: PR**

Push the branch `feat/mi-pr1-data-model`. Open a PR titled "Measurement Intelligence data model: change log, series, coverage (MI PR 1)" that links spec §5, §6, §7.1–7.2 and §10. The body ends with the attribution line.

- [ ] **Step 5: After CI is green — merge and push the DB**

```bash
gh pr merge --merge
git checkout main && git pull
supabase db push --remote --yes
```

No Edge Function or dist changes in this PR, so there is nothing to deploy or FTP.

- [ ] **Step 6: Verify in prod (read-only)**

Run:

```bash
supabase db query --remote --read-only "select count(*) from site_change_log"
supabase db query --remote --read-only "select tgname from pg_trigger where tgname in ('log_site_changes','log_gdpr_settings_changes','log_snippet_version_changes','log_jurisdiction_tighten_changes') order by 1"
```

Expected: the count is 0 or small (no backfill; only changes since the push), and all four triggers are listed. Within 5 minutes of the push, no `snippet_version` rows should appear for sites whose version did not change. Re-run the count once after about 10 minutes; it must not grow by about 1 row per site per check.

- [ ] **Step 7: Update the index**

In `docs/superpowers/plans/2026-12-16-measurement-intelligence-index.md`, set PR 1's status to `merged + db pushed <date>`. Commit on `main` with `docs: MI index — PR 1 shipped`, then push.
