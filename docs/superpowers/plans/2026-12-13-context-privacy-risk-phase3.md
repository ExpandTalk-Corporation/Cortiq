# Context Privacy Risk — Phase 3 (Logged-in Sensitivity) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a site owner see the sensitivity axis and level 5 of CortIQ's technical risk assessment for their own Tracking Check runs, and confirm or reject CortIQ's suggested sensitive pages. Only sites flagged by an admin see any of it until lawyer questions L14/L15 are answered.

**Architecture:**
- Pure TS in `_shared/privacy-intel/` adds three things:
  - customer path decisions;
  - a GA4 event-name flag;
  - an owner-only risk section with copy constants.
- One migration adds:
  - an admin-only gate table `privacy_risk_test_sites` and the `privacy_risk_enabled()` function;
  - `sites.sensitive_industry`;
  - `site_sensitive_paths` (the customer's decisions plus CortIQ's suggestions);
  - `tracking_check_owner_risk`: owner-only, one row per run, never part of `summary`.
- The worker links a run to a site by `user_id` and normalised host. It computes the owner section and writes it and the suggestions only for flagged sites. A failure here never fails the run.
- The UI reads only under RLS: a Setup card for the preset, suggestions and paths, plus an owner section on the logged-in run page. Nothing goes on the shared report.

**Tech Stack:** Deno Edge Functions (TS, erasable syntax only), Supabase Postgres + RLS, PGlite for RLS tests, React 18 + TanStack Query + shadcn/ui, `node --test` (tests import `.ts` directly).

**Spec:** `docs/superpowers/specs/2026-12-12-context-privacy-risk-design.md` (§3.2 preset, §3.3 `site_sensitive_paths`, §4.2 event names, §5 logged-in UI, §7 tests, §8 lawyer questions, §9 step 3).

## Global Constraints

- **Gate:** the sensitivity axis, level 5, matched terms, suggestions and the preset UI are shown only on sites in `privacy_risk_test_sites` (admin-flagged) until lawyer questions L14/L15 are answered. The worker computes and writes nothing sensitive for other sites.
- The public Tracking Check (`summary.risk`, `tracking-check-report`, `ReportView`, `TrackingCheckShared`) is unchanged: levels 1–4 through `publicView()` only. Owner data never goes into `tracking_check_runs.summary`.
- Evidence never holds a cookie, storage, query or event-name value. For events, only `eventName: true` plus the category is stored.
- Copy: "CortIQ's technical risk assessment". Never use "unlawful", "illegal", "violates", "breach", "non-compliant", "GDPR-compliant", "compliance score", "processes special-category data" or "no sensitive transfers". Use "special categories of data (art. 9)", never "special-category data".
- Required scope line: "N pages tested. Sensitive pages not tested are not included."
- No party or religious community names in terms or fixtures. Fixtures use invented `*.example` hosts and never name a customer.
- RLS convention: `site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid())`. Edge Function writes use the service role, with `site_id` taken from the run's resolved site only.
- Migration version: `20261231200015` (from `node scripts/next-migration.mjs context_risk_sensitivity`). Run the script and use what it prints if the day has moved on.
- Code and comments in English; UI copy in English.
- Jurist-agent review of all new copy before merge (Task 8).

## Review Focus

1. **The domain is stored as `www.clinic.example` but the run targets `https://clinic.example/`, or the domain is an IDN.** The run should still link to the site: `matchSite` normalises both sides with `URL` (punycode) and strips `www.`. Test: Task 5 Step 1.
2. **A user has two sites with the same host, or none.** Nothing should be written: `matchSite` returns null unless exactly one site matches. Test: Task 5 Step 1.
3. **The customer rejected `/blog/` for `health`, and a later run finds "health" terms on `/blog/ivf-myths`.** No suggestion is re-created: the upsert ignores duplicates on `(site_id, path_pattern, category)`, and `pageSensitivity` drops hits for a rejected category. Test: Task 1 Step 1 and Task 4 Step 1.
4. **The owner opens the shared link of their own run.** They see no owner section: the boundary test scans `TrackingCheckShared`, `ReportView`, `RiskSectionView` and `tracking-check-report`. Test: Task 7 Step 1.
5. **The admin removes the site from the test programme after runs exist.** Rows stay in the database but stop being readable: RLS requires `privacy_risk_enabled(site_id)`. Test: Task 4 Step 1.

## Rulings made while planning

- **Meta `ev` is not checked in this phase.** `url-sanitise.js` masks it, and it is serialised into the probe, so it cannot import the term list. Checking it would need a term matcher inside the probe before masking. GA4 `en` is already kept by the sanitiser (`KEEP.en`), so the event flag covers GA4 only. Spec §4.2 asks for both. Meta is listed under "Not in this phase" in CLAUDE.md (Task 8). Cost if wrong: Meta custom events with sensitive names go unflagged until a probe change.
- **The preset wins over customer path decisions.** It confirms every page (spec §3.2). The Setup card says so.
- **Decisions made after a run** are overlaid in the UI (`applyDecisions`):
  - a confirmed page marks its rows confirmed;
  - a rejected category hides its term-based rows.
  - A page confirmed after the run, with no suggestion at run time, has no `sensitive_transfer` rows until the next run. The UI says "from the next run".

---

## File structure

| File | Responsibility |
|---|---|
| `supabase/functions/_shared/privacy-intel/sensitive-paths.ts` (new) | Path pattern normalising and matching, plus decision lookup |
| `supabase/functions/_shared/privacy-intel/sensitivity-terms.ts` | `pageSensitivity` takes decisions; `MatchedIn` gets `'event'`; `eventSensitivity()` |
| `supabase/functions/_shared/privacy-intel/observation-classes.ts` | `RiskContext.decisions`; event-name flag; `RiskEvidence.eventName` |
| `supabase/functions/_shared/privacy-intel/owner-copy.ts` (new) | Owner-only copy constants and `ART9_LABEL` |
| `supabase/functions/_shared/tracking-check/owner-risk.ts` (new) | `ownerRiskSection()` and `applyDecisions()` |
| `supabase/functions/_shared/tracking-check/site-match.ts` (new) | `normHost()` and `matchSite()` |
| `supabase/migrations/20261231200015_context_risk_sensitivity.sql` (new) | Gate, preset column, `site_sensitive_paths`, `tracking_check_owner_risk` |
| `supabase/functions/_shared/retention-contract.ts` | `tracking_check_owner_risk` follows `tracking_check_runs` |
| `supabase/functions/_shared/tracking-check/worker-core.ts` | Optional store methods and the owner-risk step |
| `supabase/functions/tracking-check-worker/store.ts` | `getRun` selects `user_id`; three new methods |
| `src/hooks/usePrivacyRisk.ts` (new) | Gate, paths, mutations and owner risk queries |
| `src/components/dashboard/setup/SensitivePagesSetting.tsx` (new) | Preset, suggestions and paths UI |
| `src/components/dashboard/setup/SetupStatus.tsx` | Mounts the card |
| `src/types/dashboard.ts` | `sensitive_industry?: string \| null` |
| `src/components/tracking-check/OwnerRiskSection.tsx` (new) | Owner section on the run page |
| `src/pages/TrackingCheckRun.tsx` | Mounts it under `ReportView` |
| Tests | `tests/foundation/sensitive-paths.test.mjs`, `privacy-risk.test.mjs` (extend), `owner-risk.test.mjs`, `privacy-risk-rls.test.mjs`, `tracking-check-worker-core.test.mjs` (extend), `owner-risk-boundaries.test.mjs` |

---

### Task 1: Customer path decisions in page sensitivity

**Files:**
- Create: `supabase/functions/_shared/privacy-intel/sensitive-paths.ts`
- Modify: `supabase/functions/_shared/privacy-intel/sensitivity-terms.ts` (`Sensitivity.source`, `pageSensitivity`)
- Test: `tests/foundation/sensitive-paths.test.mjs`

**Interfaces:**
- Produces:
  - `type DecisionStatus = 'suggested' | 'confirmed' | 'rejected'`
  - `interface SensitivePathDecision { pattern: string; category: Art9Category; status: DecisionStatus }`
  - `normalisePathPattern(input: string): string | null`
  - `matchesPathPattern(pattern: string, path: string): boolean`
  - `decisionsFor(path: string, decisions: readonly SensitivePathDecision[]): SensitivePathDecision[]`, most specific (longest pattern) first
  - `pageSensitivity(page, preset, decisions?: readonly SensitivePathDecision[]): Sensitivity`
  - `Sensitivity.source: 'preset' | 'term' | 'customer' | null`
  - `MAX_PATTERN_LENGTH = 200`

- [ ] **Step 1: Write the failing test**

```js
// tests/foundation/sensitive-paths.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalisePathPattern, matchesPathPattern, decisionsFor } from '../../supabase/functions/_shared/privacy-intel/sensitive-paths.ts';
import { pageSensitivity } from '../../supabase/functions/_shared/privacy-intel/sensitivity-terms.ts';

test('normalisePathPattern: lowercases, drops query/fragment, collapses slashes, rejects bad input', () => {
  assert.equal(normalisePathPattern('/Behandling/IVF?x=1#a'), '/behandling/ivf');
  assert.equal(normalisePathPattern('//a///b/'), '/a/b/');
  assert.equal(normalisePathPattern('/a/*/c'), '/a/*/c');
  assert.equal(normalisePathPattern('no-slash'), null);
  assert.equal(normalisePathPattern('/has space'), null);
  assert.equal(normalisePathPattern('/' + 'a'.repeat(200)), null);
  assert.equal(normalisePathPattern('/*/*/*/*'), null, 'max three wildcards');
  assert.equal(normalisePathPattern(''), null);
});

test('matchesPathPattern: trailing slash = prefix, * = one or more characters within the path, else exact', () => {
  assert.ok(matchesPathPattern('/behandling/', '/behandling/ivf'));
  assert.ok(matchesPathPattern('/behandling/', '/behandling'));
  assert.ok(!matchesPathPattern('/behandling/', '/behandlingar'));
  assert.ok(matchesPathPattern('/ivf', '/IVF/'));
  assert.ok(!matchesPathPattern('/ivf', '/ivf/pris'));
  assert.ok(matchesPathPattern('/klinik/*/abort', '/klinik/sthlm/abort'));
  assert.ok(!matchesPathPattern('/klinik/*/abort', '/klinik/abort'));
  assert.ok(!matchesPathPattern('/a.b', '/axb'), 'dots are literal');
});

test('decisionsFor: most specific pattern first', () => {
  const d = [
    { pattern: '/', category: 'health', status: 'rejected' },
    { pattern: '/behandling/ivf', category: 'health', status: 'confirmed' },
    { pattern: '/behandling/', category: 'health', status: 'suggested' },
  ];
  assert.deepEqual(decisionsFor('/behandling/ivf', d).map((x) => x.pattern), ['/behandling/ivf', '/behandling/', '/']);
});

test('pageSensitivity: a confirmed decision confirms the page as customer-sourced', () => {
  const s = pageSensitivity({ path: '/kontakt' }, null, [{ pattern: '/kontakt', category: 'health', status: 'confirmed' }]);
  assert.equal(s.level, 'confirmed');
  assert.equal(s.source, 'customer');
  assert.equal(s.category, 'health');
  assert.equal(s.term, null);
});

test('pageSensitivity: a rejected category drops the matching strong hits (Review Focus 3)', () => {
  const page = { path: '/blog/ivf-myths', title: 'IVF myths' };
  assert.equal(pageSensitivity(page, null).level, 'suggested');
  const s = pageSensitivity(page, null, [{ pattern: '/blog/', category: 'health', status: 'rejected' }]);
  assert.equal(s.level, 'none');
  assert.equal(s.checkManually, true, 'hits remain visible as check-manually');
});

test('pageSensitivity: a rejection for another category leaves the suggestion', () => {
  const s = pageSensitivity({ path: '/ivf' }, null, [{ pattern: '/ivf', category: 'trade_union', status: 'rejected' }]);
  assert.equal(s.level, 'suggested');
});

test('pageSensitivity: the preset wins over a rejection', () => {
  const s = pageSensitivity({ path: '/blog/' }, 'health', [{ pattern: '/blog/', category: 'health', status: 'rejected' }]);
  assert.equal(s.level, 'confirmed');
  assert.equal(s.source, 'preset');
});

test('pageSensitivity: suggested-status decisions change nothing', () => {
  const s = pageSensitivity({ path: '/om-oss' }, null, [{ pattern: '/om-oss', category: 'health', status: 'suggested' }]);
  assert.equal(s.level, 'none');
});
```

- [ ] **Step 2: Run the test and check that it fails**

Run: `node --test tests/foundation/sensitive-paths.test.mjs`
Expected: FAIL. `sensitive-paths.ts` does not exist yet.

- [ ] **Step 3: Implement `sensitive-paths.ts`**

```ts
// supabase/functions/_shared/privacy-intel/sensitive-paths.ts
// Spec 2026-12-12 §3.3: the customer's decisions on sensitive pages (site_sensitive_paths). A pattern is a path that
// starts with "/": a trailing "/" matches that path and everything under it, "*" matches one or more characters
// other than "/", anything else matches the path exactly (trailing slash and case ignored). Erasable TS only.
import type { Art9Category } from './sensitivity-terms.ts';

export type DecisionStatus = 'suggested' | 'confirmed' | 'rejected';
export interface SensitivePathDecision { pattern: string; category: Art9Category; status: DecisionStatus }
export const MAX_PATTERN_LENGTH = 200;
const MAX_WILDCARDS = 3;

export function normalisePathPattern(input: string): string | null {
  const cut = input.trim().split(/[?#]/)[0].toLowerCase().replace(/\/{2,}/g, '/');
  if (!cut.startsWith('/') || /\s/.test(cut) || cut.length > MAX_PATTERN_LENGTH) return null;
  if ((cut.match(/\*/g) ?? []).length > MAX_WILDCARDS) return null;
  return cut;
}

const escape = (s: string) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
const trimSlash = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p);

export function matchesPathPattern(pattern: string, path: string): boolean {
  const p = pattern.toLowerCase();
  const target = trimSlash(path.split(/[?#]/)[0].toLowerCase());
  const prefix = p.length > 1 && p.endsWith('/');
  const body = escape(trimSlash(p)).replace(/\*/g, '[^/]+');
  if (p === '/') return true;
  return new RegExp(prefix ? `^${body}(?:/.*)?$` : `^${body}$`).test(target);
}

export function decisionsFor(path: string, decisions: readonly SensitivePathDecision[]): SensitivePathDecision[] {
  return decisions.filter((d) => matchesPathPattern(d.pattern, path)).sort((a, b) => b.pattern.length - a.pattern.length);
}
```

Note: `'/'` as a pattern matches every page (the site root plus everything under it). That is intended for "reject the whole site for category X".

- [ ] **Step 4: Change `pageSensitivity` in `sensitivity-terms.ts`**

Change the `Sensitivity` source union to `source: 'preset' | 'term' | 'customer' | null;` and replace `pageSensitivity` with:

```ts
import { decisionsFor } from './sensitive-paths.ts';
import type { SensitivePathDecision } from './sensitive-paths.ts';

/** Preset → confirmed for every page; else a confirmed customer decision on the path → confirmed; else the first
 * strong hit whose category the customer has not rejected for this path → suggested. */
export function pageSensitivity(page: PageText, preset: Art9Category | null,
  decisions: readonly SensitivePathDecision[] = []): Sensitivity {
  const hits = [
    ...findSensitiveTerms(pathText(page.path), 'path'),
    ...(page.title ? findSensitiveTerms(page.title, 'title') : []),
    ...(page.h1 ? findSensitiveTerms(page.h1, 'h1') : []),
  ];
  if (preset) return { level: 'confirmed', category: preset, source: 'preset', term: null, where: null, checkManually: false, hits };
  const own = decisionsFor(page.path, decisions);
  const confirmed = own.find((d) => d.status === 'confirmed');
  if (confirmed) {
    return { level: 'confirmed', category: confirmed.category, source: 'customer', term: null, where: null, checkManually: false, hits };
  }
  const rejected = new Set(own.filter((d) => d.status === 'rejected').map((d) => d.category));
  const otherLang = !!page.lang && !SUPPORTED_LANG.test(page.lang);
  const strong = otherLang ? undefined : hits.find((h) => !h.weak && !rejected.has(h.category));
  if (strong) {
    return { level: 'suggested', category: strong.category, source: 'term', term: strong.term, where: strong.where, checkManually: false, hits };
  }
  return { level: 'none', category: null, source: null, term: null, where: null, checkManually: otherLang || hits.length > 0, hits };
}
```

`sensitive-paths.ts` imports only a type from `sensitivity-terms.ts`, so the cycle is type-only and erased.

- [ ] **Step 5: Run this test and the existing risk tests**

Run: `node --test tests/foundation/sensitive-paths.test.mjs tests/foundation/privacy-risk.test.mjs tests/foundation/tracking-check-risk-section.test.mjs`
Expected: PASS. The existing tests still pass because `decisions` defaults to `[]`.

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/privacy-intel/sensitive-paths.ts supabase/functions/_shared/privacy-intel/sensitivity-terms.ts tests/foundation/sensitive-paths.test.mjs
git commit -m "feat(privacy-intel): customer path decisions in page sensitivity"
```

---

### Task 2: GA4 event-name flag

**Files:**
- Modify: `supabase/functions/_shared/privacy-intel/sensitivity-terms.ts` (`MatchedIn`, `eventSensitivity`)
- Modify: `supabase/functions/_shared/privacy-intel/observation-classes.ts` (`RiskContext.decisions`, `RiskEvidence.eventName`, sensitive branch)
- Test: `tests/foundation/privacy-risk.test.mjs` (add tests at the end)

**Interfaces:**
- Consumes (Task 1): `pageSensitivity(page, preset, decisions)` and `SensitivePathDecision`
- Produces:
  - `MatchedIn = 'path' | 'title' | 'h1' | 'event'`
  - `EVENT_NAME_PARAM: Readonly<Record<string, string>>` = `{ ga4: 'en' }`
  - `eventSensitivity(vendorId: string | null, params: URLSearchParams): SensitivityHit | null`
  - `RiskContext { siteHost: string; preset: Art9Category | null; decisions?: readonly SensitivePathDecision[] }`
  - `RiskEvidence.eventName: boolean` (default `false`)

Rules:
- An event hit makes the request a `sensitive_transfer` even on a page that is not sensitive. It is then treated as `suggested`, unless the page itself is confirmed.
- On a sensitive page, the event hit only sets `eventName: true` on the merged row.
- A rejected category for the path also drops event hits of that category.

- [ ] **Step 1: Write the failing tests** (append to `tests/foundation/privacy-risk.test.mjs`; reuse its existing imports and add `eventSensitivity` to the `sensitivity-terms.ts` import)

```js
const GA4_EVENT = (en) => `https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC1234&cid=~&en=${en}&dl=~`;
const pageWith = (path, url, state = 'accept') => ({ path, states: [{ state, requests: [{ url }], cookies: [] }] });
const plain = { siteHost: 'www.shop.example', preset: null };

test('eventSensitivity: GA4 en with a strong term → hit with where=event; weak or unknown vendor → null', () => {
  const hit = eventSensitivity('ga4', new URLSearchParams('en=ivf_booking'));
  assert.equal(hit.category, 'health');
  assert.equal(hit.where, 'event');
  assert.equal(eventSensitivity('ga4', new URLSearchParams('en=health_quiz')), null, 'weak term only');
  assert.equal(eventSensitivity('ga4', new URLSearchParams('en=~')), null, 'masked value');
  assert.equal(eventSensitivity('meta', new URLSearchParams('ev=ivf_booking')), null, 'Meta ev not checked in phase 3');
  assert.equal(eventSensitivity(null, new URLSearchParams('en=ivf')), null);
});

test('assessPage: a sensitive GA4 event on a plain page → sensitive_transfer, eventName true, no term, never the value', () => {
  const r = assessPage(pageWith('/checkout', GA4_EVENT('ivf_booking')), plain);
  const st = r.observations.find((o) => o.cls === 'sensitive_transfer');
  assert.ok(st, 'event hit creates a sensitive_transfer');
  assert.equal(st.evidence.eventName, true);
  assert.equal(st.evidence.category, 'health');
  assert.equal(st.evidence.term, null);
  assert.equal(st.assessment.confirmed, false);
  assert.ok(!JSON.stringify(r).includes('ivf_booking'), 'the event name never reaches the result');
});

test('assessPage: event hit + rejected category for the path → no sensitive_transfer', () => {
  const r = assessPage(pageWith('/checkout', GA4_EVENT('ivf_booking')),
    { ...plain, decisions: [{ pattern: '/', category: 'health', status: 'rejected' }] });
  assert.ok(!r.observations.some((o) => o.cls === 'sensitive_transfer'));
});

test('assessPage: event hit on a confirmed page → one merged row, confirmed, eventName true', () => {
  const r = assessPage(pageWith('/ivf', GA4_EVENT('ivf_booking')), { ...plain, preset: 'health' });
  const rows = r.observations.filter((o) => o.cls === 'sensitive_transfer');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].assessment.confirmed, true);
  assert.equal(rows[0].evidence.eventName, true);
});

test('publicView never carries eventName or sensitive_transfer', () => {
  const r = assessPage(pageWith('/checkout', GA4_EVENT('ivf_booking'), 'none'), plain);
  const pub = publicView(r);
  assert.ok(pub.every((o) => o.cls !== 'sensitive_transfer' && !('eventName' in o)));
});
```

- [ ] **Step 2: Run the tests and check that they fail**

Run: `node --test tests/foundation/privacy-risk.test.mjs`
Expected: FAIL. `eventSensitivity` is not exported.

- [ ] **Step 3: Add `eventSensitivity` to `sensitivity-terms.ts`**

Change `MatchedIn` to `export type MatchedIn = 'path' | 'title' | 'h1' | 'event';` and add:

```ts
/** Spec §4.2: the event-name parameter per vendor. Only parameters the sanitiser keeps (url-sanitise.js KEEP) can be
 * read; Meta's `ev` is masked there, so it is not listed (phase 3 ruling). */
export const EVENT_NAME_PARAM: Readonly<Record<string, string>> = { ga4: 'en' };

/** The first strong term in the vendor's event name, or null. The caller stores only the category — never the name. */
export function eventSensitivity(vendorId: string | null, params: URLSearchParams): SensitivityHit | null {
  const param = vendorId ? EVENT_NAME_PARAM[vendorId] : undefined;
  const value = param ? params.get(param) : null;
  if (!value || value.startsWith('~')) return null;
  return findSensitiveTerms(value.replace(/[_-]+/g, ' '), 'event').find((h) => !h.weak) ?? null;
}
```

- [ ] **Step 4: Wire it into `assessPage` in `observation-classes.ts`**

1. Imports: add `eventSensitivity` to the `./sensitivity-terms.ts` import. Add `import { decisionsFor } from './sensitive-paths.ts';` and `import type { SensitivePathDecision } from './sensitive-paths.ts';`.
2. `RiskContext` becomes `export interface RiskContext { siteHost: string; preset: Art9Category | null; decisions?: readonly SensitivePathDecision[] }`.
3. `RiskEvidence`: add `/** The vendor's event name matched a strong term (the name itself is never kept). */ eventName: boolean;`. In `add()`, the evidence default object gets `eventName: false`.
4. `SensitiveBest`: add `eventName: boolean; eventCategory: Art9Category | null;`.
5. At the top of `assessPage`:

```ts
  const decisions = ctx.decisions ?? [];
  const sensitivity = pageSensitivity(page, ctx.preset, decisions);
  const rejectedHere = new Set(decisionsFor(page.path, decisions).filter((d) => d.status === 'rejected').map((d) => d.category));
```

6. `add()` takes an optional level override, so an event-only row is assessed as `suggested`:

```ts
  const add = (cls: ObservationClass, state: ConsentState, role: RecipientRole | null, hasIdentifier: boolean,
    ev: Partial<RiskEvidence> & { host: string }, level: SensitivityLevel = sensitivity.level) => {
    ...
      assessment: assessRisk({ cls, sensitivity: level, role, hasIdentifier, consentState: state }) });
  };
```

(Import `SensitivityLevel` as a type from `./sensitivity-terms.ts`.)

7. Replace the `if (sensitivity.level !== 'none') { ... }` block inside the request loop with exactly this block:

```ts
      const rawEvent = eventSensitivity(vendor?.id ?? null, u.searchParams);
      const evHit = rawEvent && !rejectedHere.has(rawEvent.category) ? rawEvent : null;
      const pageSensitive = sensitivity.level !== 'none';
      if (pageSensitive || evHit) {
        const known = privacy?.pageParams?.names ?? null;
        const leaked = pageSensitive && known ? names.filter((n) => known.includes(n)) : [];
        const pageLeak = pageSensitive && (leaked.length > 0 || fullReferrer);
        if (pageLeak || evHit) {
          const levelIn = pageSensitive ? sensitivity.level : 'suggested';
          const level = assessRisk({ cls: 'sensitive_transfer', sensitivity: levelIn, role, hasIdentifier, consentState: s.state }).level;
          const key = `${s.state}|${u.hostname}`;
          const existing = sensitiveBest.get(key);
          if (!existing) {
            sensitiveBest.set(key, { role, hasIdentifier, vendorId: vendor?.id ?? null, endpoint: u.pathname, identifier,
              pageParams: new Set(leaked), referrer: pageSensitive && fullReferrer, level,
              eventName: !!evHit, eventCategory: evHit?.category ?? null });
          } else {
            leaked.forEach((p) => existing.pageParams.add(p));
            existing.referrer = existing.referrer || (pageSensitive && fullReferrer);
            if (evHit && !existing.eventName) { existing.eventName = true; existing.eventCategory = evHit.category; }
            if (level > existing.level) {
              existing.role = role; existing.hasIdentifier = hasIdentifier; existing.vendorId = vendor?.id ?? null;
              existing.endpoint = u.pathname; existing.identifier = identifier; existing.level = level;
            }
          }
        } else if (pageSensitive && !known && !undetermined.some((x) => x.state === s.state && x.host === u.hostname)) {
          undetermined.push({ state: s.state, host: u.hostname, vendorId: vendor?.id ?? null });
        }
      }
```

8. Replace the flush loop's `add(...)` call with:

```ts
    const pageSensitive = sensitivity.level !== 'none';
    add('sensitive_transfer', state, best.role, best.hasIdentifier,
      { host, endpoint: best.endpoint, vendorId: best.vendorId, identifier: best.identifier, pageParams: [...best.pageParams],
        referrer: best.referrer, eventName: best.eventName,
        term: pageSensitive ? sensitivity.term : null,
        category: pageSensitive ? sensitivity.category : best.eventCategory },
      pageSensitive ? sensitivity.level : 'suggested');
```

- [ ] **Step 5: Run all risk tests**

Run: `node --test tests/foundation/privacy-risk.test.mjs tests/foundation/sensitive-paths.test.mjs tests/foundation/tracking-check-risk-section.test.mjs`
Expected: PASS. Phase-1/2 tests are unchanged in behaviour: with no event hit, the block is equivalent to the old one.

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/privacy-intel/ tests/foundation/privacy-risk.test.mjs
git commit -m "feat(privacy-intel): GA4 event-name flag and path decisions in assessPage"
```

---

### Task 3: Owner risk section, decision overlay and owner copy

**Files:**
- Create: `supabase/functions/_shared/privacy-intel/owner-copy.ts`
- Create: `supabase/functions/_shared/tracking-check/owner-risk.ts`
- Test: `tests/foundation/owner-risk.test.mjs`

**Interfaces:**
- Consumes:
  - `assessPage`, `riskPageFrom`, `maxLevel`, `RiskContext` (Task 2)
  - `pageSensitivity`, `SENSITIVITY_TERMS_VERSION`
  - `normalisePathPattern`, `decisionsFor`, `SensitivePathDecision` (Task 1)
- Produces:

```ts
export interface OwnerRiskObservation {
  cls: ObservationClass; state: ConsentState; level: RiskLevel; confirmed: boolean; ruleId: string;
  host: string; endpoint: string | null; vendorId: string | null; identifier: string | null; name: string | null;
  pageParams: string[]; referrer: boolean; eventName: boolean; category: Art9Category | null; term: string | null;
}
export interface OwnerRiskPage {
  path: string;
  sensitivity: { level: SensitivityLevel; category: Art9Category | null; source: Sensitivity['source']; term: string | null; where: MatchedIn | null; checkManually: boolean };
  maxLevel: RiskLevel | null; observations: OwnerRiskObservation[];
  undetermined: { state: ConsentState; host: string; vendorId: string | null }[];
}
export interface SensitiveSuggestion { path_pattern: string; category: Art9Category; matched_term: string }
export interface OwnerRiskSection {
  version: string; termsVersion: string; pagesTested: number; pages: OwnerRiskPage[];
  suggestions: SensitiveSuggestion[]; truncated: boolean;
}
export const OWNER_RISK_MAX_OBSERVATIONS = 1000;
export const OWNER_SUGGESTIONS_MAX = 50;
export function ownerRiskSection(target: SiteObservation, ctx: { preset: Art9Category | null; decisions: readonly SensitivePathDecision[] }): OwnerRiskSection | null;
export function applyDecisions(section: OwnerRiskSection, decisions: readonly SensitivePathDecision[]): OwnerRiskSection;
```

Copy exports from `owner-copy.ts`: `OWNER_RISK_HEADING`, `scopeLine(n)`, `PREVIEW_NOTE`, `UNCONFIRMED_NOTE`, `ACCEPT_STATE_NOTE`, `EVENT_NOTE`, `UNDETERMINED_NOTE`, `DECISIONS_NOTE`, `PRESET_NOTE`, `ART9_LABEL`.

- [ ] **Step 1: Write the failing test**

```js
// tests/foundation/owner-risk.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ownerRiskSection, applyDecisions, OWNER_SUGGESTIONS_MAX } from '../../supabase/functions/_shared/tracking-check/owner-risk.ts';
import { scopeLine, ART9_LABEL } from '../../supabase/functions/_shared/privacy-intel/owner-copy.ts';
import { ART9_CATEGORIES } from '../../supabase/functions/_shared/privacy-intel/sensitivity-terms.ts';

const GA4 = 'https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC1234&cid=~&en=page_view&dl=~';
const browserPage = (path, url, meta = {}) => ({
  path, legacy: false, failed: false,
  browser: { pageMeta: { title: meta.title ?? null, h1: null, lang: 'sv', referrerPolicy: null },
    states: [{ state: 'accept', requests: [{ url }], cookies: [] }] },
});
const site = (pages) => ({ origin: 'https://www.clinic.example', pages });

test('ownerRiskSection: suggested page → sensitive_transfer level 5 unconfirmed + one suggestion', () => {
  const s = ownerRiskSection(site([browserPage('/ivf', GA4), browserPage('/om-oss', GA4)]), { preset: null, decisions: [] });
  assert.equal(s.pagesTested, 2);
  const ivf = s.pages.find((p) => p.path === '/ivf');
  assert.equal(ivf.sensitivity.level, 'suggested');
  const st = ivf.observations.find((o) => o.cls === 'sensitive_transfer');
  assert.equal(st.level, 5);
  assert.equal(st.confirmed, false);
  assert.deepEqual(s.suggestions, [{ path_pattern: '/ivf', category: 'health', matched_term: 'ivf' }]);
  assert.ok(!s.pages.some((p) => p.path === '/om-oss'), 'pages with nothing to show are left out');
});

test('ownerRiskSection: hits array never leaves the section; no query values', () => {
  const s = ownerRiskSection(site([browserPage('/ivf', GA4)]), { preset: null, decisions: [] });
  const json = JSON.stringify(s);
  assert.ok(!json.includes('"hits"'));
  assert.ok(!json.includes('G-ABC1234'), 'no parameter values');
});

test('ownerRiskSection: preset → confirmed, no suggestions', () => {
  const s = ownerRiskSection(site([browserPage('/ivf', GA4)]), { preset: 'health', decisions: [] });
  assert.equal(s.suggestions.length, 0);
  assert.equal(s.pages[0].observations.find((o) => o.cls === 'sensitive_transfer').confirmed, true);
});

test('ownerRiskSection: an already-decided path is not suggested again', () => {
  const s = ownerRiskSection(site([browserPage('/ivf', GA4)]),
    { preset: null, decisions: [{ pattern: '/ivf', category: 'health', status: 'suggested' }] });
  assert.equal(s.suggestions.length, 0);
});

test('ownerRiskSection: suggestions are capped', () => {
  const pages = Array.from({ length: OWNER_SUGGESTIONS_MAX + 5 }, (_, i) => browserPage(`/ivf-${i}`, GA4));
  assert.equal(ownerRiskSection(site(pages), { preset: null, decisions: [] }).suggestions.length, OWNER_SUGGESTIONS_MAX);
});

test('ownerRiskSection: no browser pages → null', () => {
  assert.equal(ownerRiskSection(site([{ path: '/', legacy: false, failed: false, fetch: {} }]), { preset: null, decisions: [] }), null);
});

test('applyDecisions: confirm marks rows confirmed; reject hides term rows and clears the suggestion', () => {
  const s = ownerRiskSection(site([browserPage('/ivf', GA4)]), { preset: null, decisions: [] });
  const c = applyDecisions(s, [{ pattern: '/ivf', category: 'health', status: 'confirmed' }]);
  assert.equal(c.pages[0].sensitivity.level, 'confirmed');
  assert.ok(c.pages[0].observations.filter((o) => o.cls === 'sensitive_transfer').every((o) => o.confirmed));
  const r = applyDecisions(s, [{ pattern: '/ivf', category: 'health', status: 'rejected' }]);
  assert.equal(r.pages[0]?.sensitivity.level ?? 'none', 'none');
  assert.ok(!(r.pages[0]?.observations ?? []).some((o) => o.cls === 'sensitive_transfer'));
  assert.ok(!r.suggestions.some((x) => x.path_pattern === '/ivf'));
  assert.equal(s.pages[0].sensitivity.level, 'suggested', 'input not mutated');
});

test('scopeLine and ART9_LABEL', () => {
  assert.equal(scopeLine(12), '12 pages tested. Sensitive pages not tested are not included.');
  assert.equal(scopeLine(1), '1 page tested. Sensitive pages not tested are not included.');
  for (const c of ART9_CATEGORIES) assert.ok(ART9_LABEL[c], c);
});

test('owner copy avoids forbidden wording', () => {
  const FORBIDDEN = /unlawful|illegal|violat|breach|non-compliant|compliance score|special-category data|GDPR-compliant|no sensitive transfers/i;
  for (const f of ['supabase/functions/_shared/privacy-intel/owner-copy.ts', 'supabase/functions/_shared/tracking-check/owner-risk.ts']) {
    assert.doesNotMatch(readFileSync(f, 'utf8'), FORBIDDEN, f);
  }
});
```

- [ ] **Step 2: Run the test and check that it fails**

Run: `node --test tests/foundation/owner-risk.test.mjs`
Expected: FAIL (module not found).

- [ ] **Step 3: Write `owner-copy.ts`**

```ts
// supabase/functions/_shared/privacy-intel/owner-copy.ts
// Spec 2026-12-12 §5: copy for the logged-in, site-owner-only risk section and the Sensitive pages setting.
// Draft until the jurist-agent review (plan Task 8) and lawyer questions L14/L15; shown only on admin-flagged test sites.
import type { Art9Category } from './sensitivity-terms.ts';

export const OWNER_RISK_HEADING = "CortIQ's technical risk assessment — pages that may be sensitive";
export const scopeLine = (n: number): string =>
  `${n} ${n === 1 ? 'page' : 'pages'} tested. Sensitive pages not tested are not included.`;
export const PREVIEW_NOTE = "Preview: this section is shown only on sites in CortIQ's test programme while its wording is under legal review.";
export const UNCONFIRMED_NOTE = 'CortIQ suggested that this page may concern special categories of data (art. 9) because a term in its address, title or heading matched CortIQ\'s list. Confirm or reject it under Setup → Sensitive pages. Until then the level is unconfirmed.';
export const ACCEPT_STATE_NOTE = 'Seen after the test browser accepted all categories. CortIQ does not lower this level after a banner choice: a banner choice may not be the explicit consent that art. 9(2)(a) asks for. This point is with a lawyer for review.';
export const EVENT_NOTE = "The event name matched a sensitive term in CortIQ's list. The name itself is not stored.";
export const UNDETERMINED_NOTE = 'CortIQ cannot determine whether the page address is sent to these recipients.';
export const DECISIONS_NOTE = 'Your decisions are applied to this report now. Pages you confirm after this run are assessed in full from the next run.';
export const PRESET_NOTE = 'An industry preset treats every page of the site as concerning that category. Path decisions below do not override it.';

export const ART9_LABEL: Record<Art9Category, string> = {
  racial_ethnic_origin: 'Racial or ethnic origin',
  political_opinions: 'Political opinions',
  religious_beliefs: 'Religious or philosophical beliefs',
  trade_union: 'Trade union membership',
  genetic_data: 'Genetic data',
  biometric_data: 'Biometric data',
  health: 'Health',
  sex_life_orientation: 'Sex life or sexual orientation',
};
```

- [ ] **Step 4: Write `owner-risk.ts`**

```ts
// supabase/functions/_shared/tracking-check/owner-risk.ts
// Spec 2026-12-12 §5: the site owner's view — all five levels, page sensitivity and CortIQ's suggestions. Stored in
// tracking_check_owner_risk (owner-only RLS, gated by privacy_risk_enabled), never in the run summary or the shared
// report. Erasable TS only.
import { assessPage, maxLevel, riskPageFrom } from '../privacy-intel/observation-classes.ts';
import type { RiskObservation, RiskPage } from '../privacy-intel/observation-classes.ts';
import { RISK_RULES_VERSION } from '../privacy-intel/risk.ts';
import type { ObservationClass, RiskLevel } from '../privacy-intel/risk.ts';
import { SENSITIVITY_TERMS_VERSION } from '../privacy-intel/sensitivity-terms.ts';
import type { Art9Category, MatchedIn, Sensitivity, SensitivityLevel } from '../privacy-intel/sensitivity-terms.ts';
import { decisionsFor, normalisePathPattern } from '../privacy-intel/sensitive-paths.ts';
import type { SensitivePathDecision } from '../privacy-intel/sensitive-paths.ts';
import type { ConsentState, SiteObservation } from './types.ts';

export interface OwnerRiskObservation {
  cls: ObservationClass; state: ConsentState; level: RiskLevel; confirmed: boolean; ruleId: string;
  host: string; endpoint: string | null; vendorId: string | null; identifier: string | null; name: string | null;
  pageParams: string[]; referrer: boolean; eventName: boolean; category: Art9Category | null; term: string | null;
}
export interface OwnerRiskPage {
  path: string;
  sensitivity: { level: SensitivityLevel; category: Art9Category | null; source: Sensitivity['source']; term: string | null; where: MatchedIn | null; checkManually: boolean };
  maxLevel: RiskLevel | null; observations: OwnerRiskObservation[];
  undetermined: { state: ConsentState; host: string; vendorId: string | null }[];
}
export interface SensitiveSuggestion { path_pattern: string; category: Art9Category; matched_term: string }
export interface OwnerRiskSection {
  version: string; termsVersion: string; pagesTested: number; pages: OwnerRiskPage[];
  suggestions: SensitiveSuggestion[]; truncated: boolean;
}
export const OWNER_RISK_MAX_OBSERVATIONS = 1000;
export const OWNER_SUGGESTIONS_MAX = 50;

const flat = (o: RiskObservation): OwnerRiskObservation => ({
  cls: o.cls, state: o.state, level: o.assessment.level, confirmed: o.assessment.confirmed, ruleId: o.assessment.ruleId,
  host: o.evidence.host, endpoint: o.evidence.endpoint ? o.evidence.endpoint.slice(0, 200) : null,
  vendorId: o.evidence.vendorId, identifier: o.evidence.identifier, name: o.evidence.name ? o.evidence.name.slice(0, 100) : null,
  pageParams: o.evidence.pageParams, referrer: o.evidence.referrer, eventName: o.evidence.eventName,
  category: o.evidence.category, term: o.evidence.term,
});
const topLevel = (obs: OwnerRiskObservation[]): RiskLevel | null =>
  obs.reduce<RiskLevel | null>((m, o) => (m === null || o.level > m ? o.level : m), null);

export function ownerRiskSection(target: SiteObservation,
  ctx: { preset: Art9Category | null; decisions: readonly SensitivePathDecision[] }): OwnerRiskSection | null {
  if (!target.pages.some((p) => p.browser)) return null;
  const siteHost = new URL(target.origin).hostname;
  const input = target.pages.filter((p) => !p.legacy && !p.failed)
    .map(riskPageFrom).filter((p): p is RiskPage => !!p && p.states.length > 0);
  if (input.length === 0) return null;
  let budget = OWNER_RISK_MAX_OBSERVATIONS;
  let truncated = false;
  const pages: OwnerRiskPage[] = [];
  const suggestions: SensitiveSuggestion[] = [];
  const seenSuggestion = new Set<string>();
  for (const p of input) {
    const r = assessPage(p, { siteHost, preset: ctx.preset, decisions: ctx.decisions });
    const s = r.sensitivity;
    if (s.level === 'suggested' && s.source === 'term' && s.category && s.term) {
      const pattern = normalisePathPattern(p.path);
      const key = `${pattern}|${s.category}`;
      const decided = pattern && decisionsFor(p.path, ctx.decisions).some((d) => d.category === s.category);
      if (pattern && !decided && !seenSuggestion.has(key) && suggestions.length < OWNER_SUGGESTIONS_MAX) {
        seenSuggestion.add(key);
        suggestions.push({ path_pattern: pattern, category: s.category, matched_term: s.term });
      }
    }
    if (r.observations.length === 0 && r.undetermined.length === 0 && s.level === 'none' && !s.checkManually) continue;
    const obs = r.observations.map(flat).sort((a, b) => b.level - a.level || a.cls.localeCompare(b.cls) || a.host.localeCompare(b.host));
    const kept = obs.slice(0, Math.max(0, budget));
    if (kept.length < obs.length) truncated = true;
    budget -= kept.length;
    pages.push({
      path: p.path,
      sensitivity: { level: s.level, category: s.category, source: s.source, term: s.term, where: s.where, checkManually: s.checkManually },
      maxLevel: maxLevel(r.observations), observations: kept, undetermined: r.undetermined,
    });
  }
  pages.sort((a, b) => (b.maxLevel ?? 0) - (a.maxLevel ?? 0) || a.path.localeCompare(b.path));
  return { version: RISK_RULES_VERSION, termsVersion: SENSITIVITY_TERMS_VERSION, pagesTested: input.length, pages, suggestions, truncated };
}

/** UI overlay for decisions made after the run (the preset is applied at run time only). */
export function applyDecisions(section: OwnerRiskSection, decisions: readonly SensitivePathDecision[]): OwnerRiskSection {
  const pages = section.pages.map((p) => {
    const own = decisionsFor(p.path, decisions);
    if (p.sensitivity.source === 'preset' || own.length === 0) return p;
    const confirmed = own.find((d) => d.status === 'confirmed');
    if (confirmed) {
      const observations = p.observations.map((o) => (o.cls === 'sensitive_transfer' ? { ...o, confirmed: true } : o));
      return { ...p, sensitivity: { ...p.sensitivity, level: 'confirmed' as const, source: 'customer' as const, category: confirmed.category }, observations };
    }
    const rejected = new Set(own.filter((d) => d.status === 'rejected').map((d) => d.category));
    const observations = p.observations.filter((o) => !(o.cls === 'sensitive_transfer' && o.category && rejected.has(o.category)));
    const sensitivity = p.sensitivity.category && rejected.has(p.sensitivity.category) && p.sensitivity.level === 'suggested'
      ? { ...p.sensitivity, level: 'none' as const, category: null, source: null, term: null, where: null, checkManually: true }
      : p.sensitivity;
    return { ...p, sensitivity, observations, maxLevel: topLevel(observations) };
  });
  const suggestions = section.suggestions.filter((s) =>
    !decisionsFor(s.path_pattern, decisions).some((d) => d.category === s.category && d.status !== 'suggested'));
  return { ...section, pages, suggestions };
}
```

- [ ] **Step 5: Run the test**

Run: `node --test tests/foundation/owner-risk.test.mjs`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/privacy-intel/owner-copy.ts supabase/functions/_shared/tracking-check/owner-risk.ts tests/foundation/owner-risk.test.mjs
git commit -m "feat(tracking-check): owner-only risk section, decision overlay and copy"
```

---

### Task 4: Migration (gate, preset, `site_sensitive_paths`, `tracking_check_owner_risk`) with RLS tests

**Files:**
- Create: `supabase/migrations/20261231200015_context_risk_sensitivity.sql` (confirm the version with `node scripts/next-migration.mjs context_risk_sensitivity`; the script creates the file)
- Modify: `supabase/functions/_shared/retention-contract.ts`
- Test: `tests/foundation/privacy-risk-rls.test.mjs`

**Interfaces:**
- Produces:
  - SQL table `privacy_risk_test_sites(site_id)`, admin-only
  - SQL function `public.privacy_risk_enabled(p_site uuid) → boolean`, granted to `authenticated`
  - SQL column `sites.sensitive_industry text`, an art. 9 category or NULL
  - SQL table `site_sensitive_paths(id, site_id, path_pattern, category, status, source, matched_term, decided_by, decided_at, created_at)`, unique `(site_id, path_pattern, category)`
  - SQL table `tracking_check_owner_risk(run_id PK, site_id, version, data jsonb, created_at)`

- [ ] **Step 1: Write the failing RLS test**

```js
// tests/foundation/privacy-risk-rls.test.mjs
// Spec 2026-12-12 §7: RLS isolation for the owner-only sensitivity data and the test-programme gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', ADMIN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const files = ['20261012000001_tracking_check.sql', '20261013000001_tracking_check_liveness.sql', '20261106000001_tracking_check_account_deletion.sql',
  '20261118000001_tracking_check_schedules.sql', '20261219000001_tracking_check_share_expiry.sql', '20261231200015_context_risk_sensitivity.sql'];

async function setup() {
  const db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE auth.users (id uuid PRIMARY KEY); INSERT INTO auth.users VALUES ('${A}'), ('${B}'), ('${ADMIN}');
    CREATE TYPE public.app_role AS ENUM ('admin', 'user');
    CREATE TABLE public.user_roles (user_id uuid, role public.app_role);
    INSERT INTO public.user_roles VALUES ('${ADMIN}', 'admin');
    CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
      AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role) $$;
    CREATE TABLE public.sites (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, domain text NOT NULL);
    ALTER TABLE public.sites ENABLE ROW LEVEL SECURITY;
    CREATE POLICY sites_owner ON public.sites FOR ALL TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
    GRANT SELECT, UPDATE ON public.sites TO authenticated;`);
  for (const f of files) await db.exec(readFileSync(new URL(`../../supabase/migrations/${f}`, import.meta.url), 'utf8'));
  const site = async (user, domain) => (await db.query(`INSERT INTO sites (user_id, domain) VALUES ($1, $2) RETURNING id`, [user, domain])).rows[0].id;
  const run = async (user, url) => (await db.query(`INSERT INTO tracking_check_runs (user_id, mode, target_url) VALUES ($1, 'policy', $2) RETURNING id`, [user, url])).rows[0].id;
  const siteA = await site(A, 'a.example'), siteB = await site(B, 'b.example'), siteA2 = await site(A, 'a2.example');
  const runA = await run(A, 'https://a.example/'), runB = await run(B, 'https://b.example/'), runA2 = await run(A, 'https://a2.example/');
  await db.query(`INSERT INTO privacy_risk_test_sites (site_id) VALUES ($1), ($2)`, [siteA, siteB]); // siteA2 not flagged
  for (const [s, r] of [[siteA, runA], [siteB, runB], [siteA2, runA2]]) {
    await db.query(`INSERT INTO site_sensitive_paths (site_id, path_pattern, category, status, source, matched_term) VALUES ($1, '/ivf', 'health', 'suggested', 'term', 'ivf')`, [s]);
    await db.query(`INSERT INTO tracking_check_owner_risk (run_id, site_id, version, data) VALUES ($1, $2, 'v', '{}')`, [r, s]);
  }
  return { db, siteA, siteB, siteA2, runA, runB, runA2 };
}
async function as(db, role, user, fn) {
  await db.exec(`SET ROLE ${role}; SELECT set_config('request.jwt.claim.sub', '${user ?? ''}', false);`);
  try { return await fn(); } finally { await db.exec('RESET ROLE'); }
}
const count = async (db, sql, params) => (await db.query(sql, params)).rows[0].n;

test('owner sees own flagged rows, nothing of B, nothing of an unflagged own site; anon nothing', async () => {
  const { db, siteA, siteB, siteA2, runA, runB, runA2 } = await setup();
  try {
    await as(db, 'authenticated', A, async () => {
      assert.equal(await count(db, `SELECT count(*)::int n FROM site_sensitive_paths WHERE site_id = $1`, [siteA]), 1, 'own flagged');
      assert.equal(await count(db, `SELECT count(*)::int n FROM site_sensitive_paths WHERE site_id = $1`, [siteB]), 0, "B's");
      assert.equal(await count(db, `SELECT count(*)::int n FROM site_sensitive_paths WHERE site_id = $1`, [siteA2]), 0, 'own unflagged');
      assert.equal(await count(db, `SELECT count(*)::int n FROM tracking_check_owner_risk WHERE run_id = $1`, [runA]), 1);
      assert.equal(await count(db, `SELECT count(*)::int n FROM tracking_check_owner_risk WHERE run_id = $1`, [runB]), 0);
      assert.equal(await count(db, `SELECT count(*)::int n FROM tracking_check_owner_risk WHERE run_id = $1`, [runA2]), 0);
      assert.equal((await db.query(`SELECT public.privacy_risk_enabled($1) e`, [siteA])).rows[0].e, true);
      assert.equal((await db.query(`SELECT public.privacy_risk_enabled($1) e`, [siteB])).rows[0].e, false, "B's flagged site is not A's");
      assert.equal(await count(db, `SELECT count(*)::int n FROM privacy_risk_test_sites`), 0, 'gate table is admin-only');
    });
    for (const t of ['site_sensitive_paths', 'tracking_check_owner_risk', 'privacy_risk_test_sites']) {
      await assert.rejects(as(db, 'anon', null, () => db.query(`SELECT 1 FROM ${t}`)), undefined, `anon reads ${t}`);
    }
  } finally { await db.close(); }
});

test('owner cannot write owner risk, cannot write into B, cannot forge a term suggestion; decisions are stamped', async () => {
  const { db, siteA, siteB, runA } = await setup();
  try {
    await as(db, 'authenticated', A, async () => {
      await assert.rejects(db.query(`INSERT INTO tracking_check_owner_risk (run_id, site_id, version, data) VALUES ($1, $2, 'v', '{}')`, [runA, siteA]));
      await assert.rejects(db.query(`INSERT INTO site_sensitive_paths (site_id, path_pattern, category, status) VALUES ($1, '/x', 'health', 'confirmed')`, [siteB]));
      await db.query(`INSERT INTO site_sensitive_paths (site_id, path_pattern, category, status, source, matched_term) VALUES ($1, '/kontakt', 'health', 'confirmed', 'term', 'forged')`, [siteA]);
      const row = (await db.query(`SELECT source, matched_term, decided_by FROM site_sensitive_paths WHERE site_id = $1 AND path_pattern = '/kontakt'`, [siteA])).rows[0];
      assert.equal(row.source, 'customer');
      assert.equal(row.matched_term, null);
      assert.equal(row.decided_by, A);
      await assert.rejects(db.query(`INSERT INTO site_sensitive_paths (site_id, path_pattern, category, status) VALUES ($1, '/y', 'health', 'suggested')`, [siteA]), undefined, 'customers cannot add suggestions');
      await db.query(`UPDATE site_sensitive_paths SET status = 'rejected' WHERE site_id = $1 AND path_pattern = '/ivf'`, [siteA]);
      const ivf = (await db.query(`SELECT status, decided_by, decided_at FROM site_sensitive_paths WHERE site_id = $1 AND path_pattern = '/ivf'`, [siteA])).rows[0];
      assert.equal(ivf.status, 'rejected');
      assert.equal(ivf.decided_by, A);
      assert.ok(ivf.decided_at);
      await assert.rejects(db.query(`UPDATE site_sensitive_paths SET path_pattern = '/other' WHERE site_id = $1 AND path_pattern = '/ivf'`, [siteA]), undefined, 'pattern is immutable');
      await assert.rejects(db.query(`INSERT INTO site_sensitive_paths (site_id, path_pattern, category, status) VALUES ($1, 'nope', 'health', 'confirmed')`, [siteA]), undefined, 'bad pattern');
      await assert.rejects(db.query(`UPDATE sites SET sensitive_industry = 'astrology' WHERE id = $1`, [siteA]), undefined, 'bad preset');
      await db.query(`UPDATE sites SET sensitive_industry = 'health' WHERE id = $1`, [siteA]);
    });
  } finally { await db.close(); }
});

test('rejected suggestion survives a re-suggest upsert (Review Focus 3) and unflagging hides rows (Review Focus 5)', async () => {
  const { db, siteA, runA } = await setup();
  try {
    await db.query(`UPDATE site_sensitive_paths SET status = 'rejected' WHERE site_id = $1`, [siteA]);
    await db.query(`INSERT INTO site_sensitive_paths (site_id, path_pattern, category, status, source, matched_term) VALUES ($1, '/ivf', 'health', 'suggested', 'term', 'ivf') ON CONFLICT (site_id, path_pattern, category) DO NOTHING`, [siteA]);
    assert.equal((await db.query(`SELECT status FROM site_sensitive_paths WHERE site_id = $1`, [siteA])).rows[0].status, 'rejected');
    await db.query(`DELETE FROM privacy_risk_test_sites WHERE site_id = $1`, [siteA]);
    await as(db, 'authenticated', A, async () => {
      assert.equal(await count(db, `SELECT count(*)::int n FROM tracking_check_owner_risk WHERE run_id = $1`, [runA]), 0);
      assert.equal(await count(db, `SELECT count(*)::int n FROM site_sensitive_paths WHERE site_id = $1`, [siteA]), 0);
    });
  } finally { await db.close(); }
});

test('admin manages the gate table; deleting a run deletes its owner risk', async () => {
  const { db, siteA2, runA } = await setup();
  try {
    await as(db, 'authenticated', ADMIN, () => db.query(`INSERT INTO privacy_risk_test_sites (site_id) VALUES ($1)`, [siteA2]));
    assert.equal(await count(db, `SELECT count(*)::int n FROM privacy_risk_test_sites WHERE site_id = $1`, [siteA2]), 1);
    await db.query(`DELETE FROM tracking_check_runs WHERE id = $1`, [runA]);
    assert.equal(await count(db, `SELECT count(*)::int n FROM tracking_check_owner_risk WHERE run_id = $1`, [runA]), 0);
  } finally { await db.close(); }
});
```

- [ ] **Step 2: Run the test and check that it fails**

Run: `node --test tests/foundation/privacy-risk-rls.test.mjs`
Expected: FAIL (migration file missing).

- [ ] **Step 3: Create the migration**

Run `node scripts/next-migration.mjs context_risk_sensitivity` and put this in the file it prints. If the version differs from `20261231200015`, also update the file name in the test.

```sql
-- Context privacy risk, phase 3 (spec docs/superpowers/specs/2026-12-12-context-privacy-risk-design.md §3.2, §3.3, §5).
-- Owner-only sensitivity data. Until lawyer questions L14/L15 are answered, everything here is readable only for sites
-- an admin has put in privacy_risk_test_sites; the worker writes only for those sites.

-- Gate: admin-flagged test sites (same shape as jurisdiction_test_sites).
CREATE TABLE public.privacy_risk_test_sites (
  site_id uuid PRIMARY KEY REFERENCES public.sites(id) ON DELETE CASCADE,
  flagged_by uuid DEFAULT auth.uid(),
  flagged_at timestamptz NOT NULL DEFAULT now(),
  note text CHECK (note IS NULL OR length(note) <= 200)
);
ALTER TABLE public.privacy_risk_test_sites ENABLE ROW LEVEL SECURITY;
CREATE POLICY privacy_risk_test_sites_admin ON public.privacy_risk_test_sites FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin')) WITH CHECK (public.has_role(auth.uid(), 'admin'));
REVOKE ALL ON public.privacy_risk_test_sites FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.privacy_risk_test_sites TO authenticated;

-- True only when the site is in the test programme and the caller owns it (or is an admin).
CREATE OR REPLACE FUNCTION public.privacy_risk_enabled(p_site uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.privacy_risk_test_sites t JOIN public.sites s ON s.id = t.site_id
    WHERE t.site_id = p_site AND (s.user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'))
  );
$$;
REVOKE ALL ON FUNCTION public.privacy_risk_enabled(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.privacy_risk_enabled(uuid) TO authenticated, service_role;

-- §3.2 industry preset: confirms every page of the site for one art. 9 category.
ALTER TABLE public.sites ADD COLUMN IF NOT EXISTS sensitive_industry text
  CHECK (sensitive_industry IS NULL OR sensitive_industry IN ('racial_ethnic_origin', 'political_opinions', 'religious_beliefs',
    'trade_union', 'genetic_data', 'biometric_data', 'health', 'sex_life_orientation'));

-- §3.3 the customer's decisions and CortIQ's suggestions per path pattern.
CREATE TABLE public.site_sensitive_paths (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  path_pattern text NOT NULL CHECK (path_pattern ~ '^/' AND length(path_pattern) <= 200 AND path_pattern !~ '\s'),
  category text NOT NULL CHECK (category IN ('racial_ethnic_origin', 'political_opinions', 'religious_beliefs',
    'trade_union', 'genetic_data', 'biometric_data', 'health', 'sex_life_orientation')),
  status text NOT NULL CHECK (status IN ('suggested', 'confirmed', 'rejected')),
  source text NOT NULL DEFAULT 'customer' CHECK (source IN ('term', 'customer')),
  matched_term text CHECK (matched_term IS NULL OR length(matched_term) <= 60),
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (site_id, path_pattern, category)
);
CREATE INDEX site_sensitive_paths_site_idx ON public.site_sensitive_paths (site_id);
ALTER TABLE public.site_sensitive_paths ENABLE ROW LEVEL SECURITY;
CREATE POLICY site_sensitive_paths_owner ON public.site_sensitive_paths FOR ALL TO authenticated
  USING (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()) AND public.privacy_risk_enabled(site_id))
  WITH CHECK (site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid()) AND public.privacy_risk_enabled(site_id));
REVOKE ALL ON public.site_sensitive_paths FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.site_sensitive_paths TO authenticated;

-- A signed-in user's insert is always the customer's own decision; only the service role (no auth.uid()) writes
-- term suggestions. Identity columns never change; a status change is stamped.
CREATE OR REPLACE FUNCTION public.site_sensitive_paths_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NOT NULL THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.status = 'suggested' THEN RAISE EXCEPTION 'customers decide (confirmed or rejected); suggestions come from CortIQ'; END IF;
      NEW.source := 'customer'; NEW.matched_term := NULL; NEW.decided_by := auth.uid(); NEW.decided_at := now();
    ELSE
      IF NEW.site_id <> OLD.site_id OR NEW.path_pattern <> OLD.path_pattern OR NEW.category <> OLD.category
         OR NEW.source <> OLD.source OR NEW.matched_term IS DISTINCT FROM OLD.matched_term THEN
        RAISE EXCEPTION 'only status can change';
      END IF;
      IF NEW.status <> OLD.status THEN NEW.decided_by := auth.uid(); NEW.decided_at := now(); END IF;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER site_sensitive_paths_guard BEFORE INSERT OR UPDATE ON public.site_sensitive_paths
  FOR EACH ROW EXECUTE FUNCTION public.site_sensitive_paths_guard();

-- §5 owner-only risk section per run. Written by the worker (service role); never part of tracking_check_runs.summary,
-- so the shared report cannot reach it. Deleted with its run.
CREATE TABLE public.tracking_check_owner_risk (
  run_id uuid PRIMARY KEY REFERENCES public.tracking_check_runs(id) ON DELETE CASCADE,
  site_id uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  version text NOT NULL,
  data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.tracking_check_owner_risk ENABLE ROW LEVEL SECURITY;
CREATE POLICY tracking_check_owner_risk_owner ON public.tracking_check_owner_risk FOR SELECT TO authenticated
  USING (
    run_id IN (SELECT id FROM public.tracking_check_runs WHERE user_id = auth.uid())
    AND site_id IN (SELECT id FROM public.sites WHERE user_id = auth.uid())
    AND public.privacy_risk_enabled(site_id)
  );
REVOKE ALL ON public.tracking_check_owner_risk FROM anon;
GRANT SELECT ON public.tracking_check_owner_risk TO authenticated;
```

If PGlite rejects `gen_random_uuid()` without pgcrypto, it is built into PG13+, so it works in PGlite too. If `auth.uid()` in `DEFAULT` fails because the column is created before `auth` exists, that cannot happen: the harness creates `auth` first.

- [ ] **Step 4: Add the retention contract entry**

In `supabase/functions/_shared/retention-contract.ts`, add inside `EVIDENCE_TABLES` after `tracking_check_findings`:

```ts
  // Owner-only risk section (phase 3); deleted with its run.
  tracking_check_owner_risk: { rule: 'follows', parent: 'tracking_check_runs', reason: 'owner-only risk section, lives as long as the report' },
```

- [ ] **Step 5: Run the tests**

Run: `node --test tests/foundation/privacy-risk-rls.test.mjs tests/foundation/retention-contract.test.mjs tests/foundation/migration-dates.test.mjs tests/foundation/tracking-check-isolation.test.mjs`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/20261231200015_context_risk_sensitivity.sql supabase/functions/_shared/retention-contract.ts tests/foundation/privacy-risk-rls.test.mjs
git commit -m "feat(db): sensitive paths, industry preset, owner risk table behind a test-programme gate"
```

---

### Task 5: Worker links the run to a site and writes owner risk and suggestions

**Files:**
- Create: `supabase/functions/_shared/tracking-check/site-match.ts`
- Modify: `supabase/functions/_shared/tracking-check/worker-core.ts` (`RunRow.user_id`, store interface, finalize step)
- Modify: `supabase/functions/tracking-check-worker/store.ts`
- Test: `tests/foundation/tracking-check-worker-core.test.mjs` (append), `tests/foundation/site-match.test.mjs` (new)

**Interfaces:**
- Consumes (Task 3): `ownerRiskSection`, `OwnerRiskSection`, `SensitiveSuggestion`, `SensitivePathDecision`
- Produces:
  - `normHost(input: string): string | null`
  - `matchSite<T extends { id: string; domain: string }>(sites: readonly T[], targetUrl: string): T | null`
  - `RunRow.user_id?: string | null`
  - `interface OwnerRiskContext { siteId: string; preset: Art9Category | null; decisions: SensitivePathDecision[] }`
  - optional `TrackingCheckStore` methods:
    - `ownerRiskContext?(run: RunRow): Promise<OwnerRiskContext | null>`
    - `saveOwnerRisk?(runId: string, siteId: string, data: OwnerRiskSection): Promise<void>`
    - `saveSensitiveSuggestions?(siteId: string, rows: SensitiveSuggestion[]): Promise<void>`

- [ ] **Step 1: Write the failing tests**

```js
// tests/foundation/site-match.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normHost, matchSite } from '../../supabase/functions/_shared/tracking-check/site-match.ts';

test('normHost: scheme, www, port, case, IDN', () => {
  assert.equal(normHost('https://WWW.Clinic.example:8443/x'), 'clinic.example');
  assert.equal(normHost('www.clinic.example'), 'clinic.example');
  assert.equal(normHost('båtar.example'), 'xn--btar-roa.example');
  assert.equal(normHost('not a host'), null);
});

test('matchSite: exactly one match, else null (Review Focus 1 and 2)', () => {
  const sites = [{ id: '1', domain: 'www.clinic.example' }, { id: '2', domain: 'other.example' }];
  assert.equal(matchSite(sites, 'https://clinic.example/')?.id, '1');
  assert.equal(matchSite(sites, 'https://shop.clinic.example/'), null, 'subdomain is another site');
  assert.equal(matchSite([...sites, { id: '3', domain: 'clinic.example' }], 'https://clinic.example/'), null, 'ambiguous');
  assert.equal(matchSite([], 'https://clinic.example/'), null);
  assert.equal(matchSite([{ id: '4', domain: 'båtar.example' }], 'https://xn--btar-roa.example/')?.id, '4');
});
```

Append to `tests/foundation/tracking-check-worker-core.test.mjs`. Reuse the file's existing `fakeStore`, `policyRun`, `processQueue` import and probe fakes; check the names at the top of the file and use the ones the earlier tests use for a browser task on a page.

```js
test('owner risk: flagged site → saved separately, suggestions written, summary has no owner data', async () => {
  const run = policyRun({ id: 'ro1', user_id: 'u1' });
  const store = fakeStore(run, [{ site_role: 'target', path: '/ivf', kind: 'browser' }]);
  const saved = {};
  store.ownerRiskContext = async (r) => { assert.equal(r.user_id, 'u1'); return { siteId: 's1', preset: null, decisions: [] }; };
  store.saveOwnerRisk = async (runId, siteId, data) => { saved.owner = { runId, siteId, data }; };
  store.saveSensitiveSuggestions = async (siteId, rows) => { saved.suggestions = { siteId, rows }; };
  await processQueue(store, probesWithGa4Hit()); // a probe fake whose browser observation has one GA4 request with dl=~
  assert.equal(saved.owner.runId, 'ro1');
  assert.equal(saved.owner.siteId, 's1');
  assert.ok(saved.owner.data.pages.some((p) => p.observations.some((o) => o.cls === 'sensitive_transfer')));
  assert.deepEqual(saved.suggestions.rows.map((r) => r.path_pattern), ['/ivf']);
  const summaryJson = JSON.stringify(store.results.summary);
  assert.ok(!summaryJson.includes('sensitive_transfer'));
  assert.ok(!summaryJson.includes('"suggestions"'));
});

test('owner risk: no context (unflagged or no site) → nothing written', async () => {
  const store = fakeStore(policyRun({ id: 'ro2', user_id: 'u1' }), [{ site_role: 'target', path: '/ivf', kind: 'browser' }]);
  let wrote = false;
  store.ownerRiskContext = async () => null;
  store.saveOwnerRisk = async () => { wrote = true; };
  store.saveSensitiveSuggestions = async () => { wrote = true; };
  await processQueue(store, probesWithGa4Hit());
  assert.equal(wrote, false);
  assert.equal(store.run.status, 'done');
});

test('owner risk: a failing owner-risk store never fails the run', async () => {
  const store = fakeStore(policyRun({ id: 'ro3', user_id: 'u1' }), [{ site_role: 'target', path: '/ivf', kind: 'browser' }]);
  store.ownerRiskContext = async () => { throw new Error('db down for https://x.example/?token=abc'); };
  await processQueue(store, probesWithGa4Hit());
  assert.equal(store.run.status, 'done');
  assert.equal(store.failed, null);
});
```

Define `probesWithGa4Hit()` in the test file next to the existing probe fakes. Copy the existing browser-probe fake's shape, and make its `browserProbe` return one state per requested state, each with `requests: [{ url: 'https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC1234&cid=~&en=page_view&dl=~' }]`, `cookies: []` and `pageMeta: { title: 'IVF', h1: null, lang: 'sv', referrerPolicy: null }`. Also add a test for `createStore`, using the file's fake chainable db, asserting that `getRun` returns `user_id`.

- [ ] **Step 2: Run the tests and check that they fail**

Run: `node --test tests/foundation/site-match.test.mjs tests/foundation/tracking-check-worker-core.test.mjs`
Expected: FAIL (module missing; owner risk never saved).

- [ ] **Step 3: Write `site-match.ts`**

```ts
// supabase/functions/_shared/tracking-check/site-match.ts
// Links a Tracking Check run to one of the run owner's sites by host (spec 2026-12-12 §3.3: site_id only from the
// run). URL() normalises case and IDN (punycode); "www." and the port are dropped. Exactly one match, else null.
export function normHost(input: string): string | null {
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `http://${input}`);
    const h = u.hostname.toLowerCase().replace(/^www\./, '');
    return h.includes('.') ? h : null;
  } catch { return null; }
}

export function matchSite<T extends { id: string; domain: string }>(sites: readonly T[], targetUrl: string): T | null {
  const want = normHost(targetUrl);
  if (!want) return null;
  const hits = sites.filter((s) => normHost(s.domain) === want);
  return hits.length === 1 ? hits[0] : null;
}
```

- [ ] **Step 4: Extend `worker-core.ts`**

Imports:

```ts
import { ownerRiskSection } from './owner-risk.ts';
import type { OwnerRiskSection, SensitiveSuggestion } from './owner-risk.ts';
import type { SensitivePathDecision } from '../privacy-intel/sensitive-paths.ts';
import type { Art9Category } from '../privacy-intel/sensitivity-terms.ts';
```

Add `/** The run's owner; links the run to a site for the owner-only risk section. */ user_id?: string | null;` to `RunRow`. Add the following after the interface and the store methods:

```ts
/** Phase 3 gate: returned only for a site in privacy_risk_test_sites that the run owner owns. */
export interface OwnerRiskContext { siteId: string; preset: Art9Category | null; decisions: SensitivePathDecision[] }
```

```ts
  /** Owner-only risk section (phase 3). Optional; a failure here never fails the run. */
  ownerRiskContext?(run: RunRow): Promise<OwnerRiskContext | null>;
  saveOwnerRisk?(runId: string, siteId: string, data: OwnerRiskSection): Promise<void>;
  saveSensitiveSuggestions?(siteId: string, rows: SensitiveSuggestion[]): Promise<void>;
```

In finalize, directly after `await store.saveResults(runId, findings, summary);`:

```ts
      if (store.ownerRiskContext && store.saveOwnerRisk) {
        // Owner-only; the public report is already saved and never depends on this.
        try {
          const ctx = await store.ownerRiskContext(run);
          const owner = ctx ? ownerRiskSection(target, { preset: ctx.preset, decisions: ctx.decisions }) : null;
          if (ctx && owner) {
            await store.saveOwnerRisk(runId, ctx.siteId, owner);
            if (owner.suggestions.length && store.saveSensitiveSuggestions) await store.saveSensitiveSuggestions(ctx.siteId, owner.suggestions);
          }
        } catch (e) { console.error('tracking-check owner risk', sanitiseText(message(e))); }
      }
```

- [ ] **Step 5: Extend `store.ts`**

- `getRun`: add `user_id` to the select string and `user_id: run.user_id ?? null,` to the returned object.
- Imports: `import { matchSite } from '../_shared/tracking-check/site-match.ts';`, `import { ART9_CATEGORIES } from '../_shared/privacy-intel/sensitivity-terms.ts';` and the types.
- Add the methods:

```ts
    async ownerRiskContext(run) {
      if (!run.user_id) return null;
      const sites: { id: string; domain: string; sensitive_industry: string | null }[] =
        check(await db.from('sites').select('id, domain, sensitive_industry').eq('user_id', run.user_id)) ?? [];
      const site = matchSite(sites, run.target_url);
      if (!site) return null;
      const flagged = check(await db.from('privacy_risk_test_sites').select('site_id').eq('site_id', site.id).maybeSingle());
      if (!flagged) return null;
      const rows: { path_pattern: string; category: string; status: string }[] =
        check(await db.from('site_sensitive_paths').select('path_pattern, category, status').eq('site_id', site.id).limit(1000)) ?? [];
      const isCat = (c: string | null): c is Art9Category => !!c && (ART9_CATEGORIES as readonly string[]).includes(c);
      return {
        siteId: site.id,
        preset: isCat(site.sensitive_industry) ? site.sensitive_industry : null,
        decisions: rows.filter((r) => isCat(r.category)).map((r) => ({ pattern: r.path_pattern, category: r.category as Art9Category, status: r.status as DecisionStatus })),
      };
    },
    async saveOwnerRisk(runId, siteId, data) {
      check(await db.from('tracking_check_owner_risk').upsert({ run_id: runId, site_id: siteId, version: data.version, data }, { onConflict: 'run_id' }));
    },
    async saveSensitiveSuggestions(siteId, rows) {
      check(await db.from('site_sensitive_paths').upsert(
        rows.map((r) => ({ site_id: siteId, path_pattern: r.path_pattern, category: r.category, status: 'suggested', source: 'term', matched_term: r.matched_term })),
        { onConflict: 'site_id,path_pattern,category', ignoreDuplicates: true }));
    },
```

- [ ] **Step 6: Run the tests**

Run: `node --test tests/foundation/site-match.test.mjs tests/foundation/tracking-check-worker-core.test.mjs tests/foundation/owner-risk.test.mjs`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add supabase/functions/_shared/tracking-check/site-match.ts supabase/functions/_shared/tracking-check/worker-core.ts supabase/functions/tracking-check-worker/store.ts tests/foundation/site-match.test.mjs tests/foundation/tracking-check-worker-core.test.mjs
git commit -m "feat(tracking-check): worker writes owner risk and suggestions for test-programme sites"
```

---

### Task 6: Setup card — industry preset, suggestions and paths

**Files:**
- Create: `src/hooks/usePrivacyRisk.ts`
- Create: `src/components/dashboard/setup/SensitivePagesSetting.tsx`
- Modify: `src/components/dashboard/setup/SetupStatus.tsx` (mount under the time zone setting, ~line 182)
- Modify: `src/types/dashboard.ts` (`Site.sensitive_industry?: string | null`)
- Test: `tests/foundation/owner-risk-boundaries.test.mjs` (created here; extended in Task 7)

**Interfaces:**
- Consumes:
  - `privacy_risk_enabled(p_site)` and `site_sensitive_paths` (Task 4)
  - `normalisePathPattern` (Task 1)
  - `ART9_LABEL`, `PRESET_NOTE`, `PREVIEW_NOTE`, `UNCONFIRMED_NOTE` (Task 3)
  - `ART9_CATEGORIES`
- Produces:
  - `usePrivacyRiskEnabled(siteId?: string): UseQueryResult<boolean>`
  - `useSensitivePaths(siteId: string | undefined, enabled: boolean): UseQueryResult<SensitivePathRow[]>`
  - `useSensitivePathMutations(siteId: string)` → `{ decide(id, status), add({ path_pattern, category, status }), remove(id) }`
  - `useOwnerRisk(runId: string, enabled: boolean): UseQueryResult<{ site_id: string; data: OwnerRiskSection } | null>`
  - `interface SensitivePathRow { id: string; path_pattern: string; category: Art9Category; status: DecisionStatus; source: 'term' | 'customer'; matched_term: string | null; decided_at: string | null }`

- [ ] **Step 1: Write the failing boundary and gate test**

```js
// tests/foundation/owner-risk-boundaries.test.mjs
// Spec 2026-12-12 §5/§7: owner-only sensitivity data stays on logged-in, gated surfaces.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (f) => readFileSync(f, 'utf8');

test('the Sensitive pages card renders nothing unless privacy_risk_enabled is true', () => {
  const src = read('src/components/dashboard/setup/SensitivePagesSetting.tsx');
  assert.match(src, /usePrivacyRiskEnabled\(/);
  assert.match(src, /if \(!enabled\.data\) return null;/);
  assert.match(src, /PREVIEW_NOTE/);
});

test('hooks read sensitivity data only through RLS-protected tables and the gate RPC', () => {
  const src = read('src/hooks/usePrivacyRisk.ts');
  assert.match(src, /rpc\('privacy_risk_enabled'/);
  assert.doesNotMatch(src, /functions\.invoke/, 'no edge function path that could bypass RLS');
});
```

- [ ] **Step 2: Run the test and check that it fails**

Run: `node --test tests/foundation/owner-risk-boundaries.test.mjs`
Expected: FAIL (files missing).

- [ ] **Step 3: Write `usePrivacyRisk.ts`**

```ts
// Owner-only sensitivity data (spec 2026-12-12 §5). Everything is read under RLS; rows exist only for sites in
// CortIQ's test programme (privacy_risk_enabled), so the hooks return nothing elsewhere.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Art9Category } from '../../supabase/functions/_shared/privacy-intel/sensitivity-terms.ts';
import type { DecisionStatus } from '../../supabase/functions/_shared/privacy-intel/sensitive-paths.ts';
import type { OwnerRiskSection } from '../../supabase/functions/_shared/tracking-check/owner-risk.ts';

// The generated types do not know the phase 3 tables yet.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = supabase as any;

export interface SensitivePathRow {
  id: string; path_pattern: string; category: Art9Category; status: DecisionStatus;
  source: 'term' | 'customer'; matched_term: string | null; decided_at: string | null;
}

export function usePrivacyRiskEnabled(siteId?: string) {
  return useQuery({
    queryKey: ['privacy-risk', 'enabled', siteId],
    enabled: !!siteId,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await db.rpc('privacy_risk_enabled', { p_site: siteId });
      if (error) throw error;
      return data === true;
    },
  });
}

export function useSensitivePaths(siteId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['privacy-risk', 'paths', siteId],
    enabled: !!siteId && enabled,
    queryFn: async () => {
      const { data, error } = await db.from('site_sensitive_paths')
        .select('id, path_pattern, category, status, source, matched_term, decided_at')
        .eq('site_id', siteId).order('created_at', { ascending: false }).limit(500);
      if (error) throw error;
      return (data ?? []) as SensitivePathRow[];
    },
  });
}

export function useSensitivePathMutations(siteId: string) {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ['privacy-risk', 'paths', siteId] });
  const decide = useMutation({
    mutationFn: async ({ id, status }: { id: string; status: 'confirmed' | 'rejected' }) => {
      const { error } = await db.from('site_sensitive_paths').update({ status }).eq('id', id);
      if (error) throw error;
    },
    onSuccess: done,
  });
  const add = useMutation({
    mutationFn: async (row: { path_pattern: string; category: Art9Category; status: 'confirmed' | 'rejected' }) => {
      const { error } = await db.from('site_sensitive_paths').insert({ site_id: siteId, ...row });
      if (error) throw error;
    },
    onSuccess: done,
  });
  const remove = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await db.from('site_sensitive_paths').delete().eq('id', id);
      if (error) throw error;
    },
    onSuccess: done,
  });
  return { decide, add, remove };
}

export function useOwnerRisk(runId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['privacy-risk', 'owner', runId],
    enabled: !!runId && enabled,
    queryFn: async () => {
      const { data, error } = await db.from('tracking_check_owner_risk').select('site_id, data').eq('run_id', runId).maybeSingle();
      if (error) throw error;
      return (data ?? null) as { site_id: string; data: OwnerRiskSection } | null;
    },
  });
}
```

Note: deleting a suggestion lets the next run suggest it again. That is why the UI offers "Reject", not "Delete", for suggestions; "Remove" appears only on customer-added rows.

- [ ] **Step 4: Write `SensitivePagesSetting.tsx`**

```tsx
// Sensitive pages (spec 2026-12-12 §3.2, §3.3, §5): industry preset, CortIQ's suggestions with the matched term, and
// the customer's own path decisions. Shown only for sites in CortIQ's test programme.
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { usePrivacyRiskEnabled, useSensitivePathMutations, useSensitivePaths } from '@/hooks/usePrivacyRisk';
import type { SitePatch } from '@/hooks/useSites';
import type { Site } from '@/types/dashboard';
import { ART9_CATEGORIES } from '../../../../supabase/functions/_shared/privacy-intel/sensitivity-terms.ts';
import type { Art9Category } from '../../../../supabase/functions/_shared/privacy-intel/sensitivity-terms.ts';
import { normalisePathPattern } from '../../../../supabase/functions/_shared/privacy-intel/sensitive-paths.ts';
import { ART9_LABEL, PRESET_NOTE, PREVIEW_NOTE } from '../../../../supabase/functions/_shared/privacy-intel/owner-copy.ts';

interface Props { site: Site; onSiteUpdated?: (patch: SitePatch) => void }

const select = 'h-9 max-w-full rounded-md border border-input bg-background px-2 text-sm';

export function SensitivePagesSetting({ site, onSiteUpdated }: Props) {
  const enabled = usePrivacyRiskEnabled(site.id);
  const paths = useSensitivePaths(site.id, !!enabled.data);
  const { decide, add, remove } = useSensitivePathMutations(site.id);
  const { toast } = useToast();
  const [preset, setPreset] = useState<string>(site.sensitive_industry ?? '');
  const [path, setPath] = useState('');
  const [category, setCategory] = useState<Art9Category>('health');

  if (!enabled.data) return null;

  const savePreset = async () => {
    const value = preset || null;
    const { error } = await supabase.from('sites').update({ sensitive_industry: value } as never).eq('id', site.id);
    if (error) { toast({ title: 'Industry not saved', description: error.message, variant: 'destructive' }); return; }
    onSiteUpdated?.({ sensitive_industry: value });
    toast({ title: 'Industry saved', description: 'Applies from the next Tracking Check run.' });
  };
  const addPath = (status: 'confirmed' | 'rejected') => {
    const p = normalisePathPattern(path);
    if (!p) { toast({ title: 'Invalid path', description: 'Start with "/", no spaces, at most 200 characters and three "*".', variant: 'destructive' }); return; }
    add.mutate({ path_pattern: p, category, status }, {
      onSuccess: () => setPath(''),
      onError: (e) => toast({ title: 'Path not saved', description: (e as Error).message, variant: 'destructive' }),
    });
  };
  const suggested = (paths.data ?? []).filter((r) => r.status === 'suggested');
  const decided = (paths.data ?? []).filter((r) => r.status !== 'suggested');

  return (
    <div className="space-y-3">
      <p className="font-medium">Sensitive pages</p>
      <p className="text-xs text-muted-foreground">{PREVIEW_NOTE}</p>

      <div className="space-y-1">
        <label htmlFor={`industry-${site.id}`} className="text-sm">Industry preset</label>
        <p className="text-xs text-muted-foreground">{PRESET_NOTE}</p>
        <div className="flex flex-wrap items-center gap-2">
          <select id={`industry-${site.id}`} className={select} value={preset} onChange={(e) => setPreset(e.target.value)}>
            <option value="">None</option>
            {ART9_CATEGORIES.map((c) => <option key={c} value={c}>{ART9_LABEL[c]}</option>)}
          </select>
          <Button size="sm" onClick={savePreset} disabled={preset === (site.sensitive_industry ?? '')}>Save</Button>
        </div>
      </div>

      <div className="space-y-1">
        <p className="text-sm">Suggested by CortIQ</p>
        {suggested.length === 0 && <p className="text-xs text-muted-foreground">No open suggestions.</p>}
        <ul className="space-y-1">
          {suggested.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2 text-sm">
              <code className="break-all">{r.path_pattern}</code>
              <span>{ART9_LABEL[r.category]}</span>
              {r.matched_term && <span className="text-xs text-muted-foreground">matched term "{r.matched_term}"</span>}
              <Button size="sm" variant="outline" onClick={() => decide.mutate({ id: r.id, status: 'confirmed' })}>Confirm</Button>
              <Button size="sm" variant="ghost" onClick={() => decide.mutate({ id: r.id, status: 'rejected' })}>Reject</Button>
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-1">
        <p className="text-sm">Your decisions</p>
        <ul className="space-y-1">
          {decided.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2 text-sm">
              <code className="break-all">{r.path_pattern}</code>
              <span>{ART9_LABEL[r.category]}</span>
              <span className="text-xs">{r.status === 'confirmed' ? 'Confirmed' : 'Rejected'}</span>
              {r.source === 'term'
                ? <Button size="sm" variant="ghost" onClick={() => decide.mutate({ id: r.id, status: r.status === 'confirmed' ? 'rejected' : 'confirmed' })}>
                    {r.status === 'confirmed' ? 'Reject instead' : 'Confirm instead'}
                  </Button>
                : <Button size="sm" variant="ghost" onClick={() => remove.mutate(r.id)}>Remove</Button>}
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <Input className="h-9 w-56" placeholder="/treatments/ or /clinic/*/booking" value={path} onChange={(e) => setPath(e.target.value)} aria-label="Path" />
          <select className={select} value={category} onChange={(e) => setCategory(e.target.value as Art9Category)} aria-label="Category">
            {ART9_CATEGORIES.map((c) => <option key={c} value={c}>{ART9_LABEL[c]}</option>)}
          </select>
          <Button size="sm" onClick={() => addPath('confirmed')} disabled={!path || add.isPending}>Mark sensitive</Button>
          <Button size="sm" variant="ghost" onClick={() => addPath('rejected')} disabled={!path || add.isPending}>Mark not sensitive</Button>
        </div>
        <p className="text-xs text-muted-foreground">A path ending in "/" covers everything under it; "*" stands for one path segment.</p>
      </div>
    </div>
  );
}
```

- [ ] **Step 5: Mount it and extend the `Site` type**

- `src/types/dashboard.ts`: add `sensitive_industry?: string | null;` next to `timezone?: string`.
- `SetupStatus.tsx`: add `import { SensitivePagesSetting } from '@/components/dashboard/setup/SensitivePagesSetting';` and directly after the time zone line (~182) add:

```tsx
              <div className="pt-3 border-t empty:hidden"><SensitivePagesSetting site={site} onSiteUpdated={onSiteUpdated} /></div>
```

The component returns `null` when the site is not flagged. `empty:hidden` then hides the border wrapper.

- [ ] **Step 6: Run the test and the build**

Run: `node --test tests/foundation/owner-risk-boundaries.test.mjs` and `npm run build`
Expected: PASS; the build succeeds. In a worktree, the build needs the `VITE_` vars: copy `.env` from the main checkout if it is missing.

- [ ] **Step 7: Commit**

```bash
git add src/hooks/usePrivacyRisk.ts src/components/dashboard/setup/SensitivePagesSetting.tsx src/components/dashboard/setup/SetupStatus.tsx src/types/dashboard.ts tests/foundation/owner-risk-boundaries.test.mjs
git commit -m "feat(setup): sensitive pages card for test-programme sites"
```

---

### Task 7: Owner risk section on the logged-in run page

**Files:**
- Create: `src/components/tracking-check/OwnerRiskSection.tsx`
- Modify: `src/pages/TrackingCheckRun.tsx` (below `<ReportView … />`, ~line 87)
- Test: `tests/foundation/owner-risk-boundaries.test.mjs` (extend)

**Interfaces:**
- Consumes:
  - `useOwnerRisk`, `useSensitivePaths` (Task 6)
  - `applyDecisions`, `OwnerRiskSection` (Task 3)
  - `LEVEL_LABEL`, `levelText`, `CLASS_TITLE`, `RISK_DISCLAIMER` from `risk.ts`
  - the owner-copy constants
  - `STATE_LABEL` from `tracking-check/report.ts`
- Produces: `export function OwnerRiskSection({ runId }: { runId: string }): JSX.Element | null`

- [ ] **Step 1: Extend the boundary test**

```js
test('shared/public surfaces never reach owner-only data (Review Focus 4)', () => {
  const FORBIDDEN = /owner_risk|OwnerRisk|owner-risk|site_sensitive_paths|privacy_risk|usePrivacyRisk|sensitive_industry/;
  for (const f of [
    'supabase/functions/tracking-check-report/index.ts',
    'src/pages/TrackingCheckShared.tsx',
    'src/components/tracking-check/ReportView.tsx',
    'src/components/tracking-check/RiskSectionView.tsx',
    'supabase/functions/_shared/tracking-check/risk-section.ts',
    'src/lib/trackingCheckXlsx.ts',
  ]) assert.doesNotMatch(read(f), FORBIDDEN, f);
});

test('the run page mounts the owner section outside ReportView, and the section carries the required copy', () => {
  const page = read('src/pages/TrackingCheckRun.tsx');
  assert.match(page, /<OwnerRiskSection runId=\{runId\} \/>/);
  const view = read('src/components/tracking-check/OwnerRiskSection.tsx');
  for (const name of ['scopeLine', 'PREVIEW_NOTE', 'UNCONFIRMED_NOTE', 'ACCEPT_STATE_NOTE', 'EVENT_NOTE', 'UNDETERMINED_NOTE', 'DECISIONS_NOTE', 'RISK_DISCLAIMER']) {
    assert.match(view, new RegExp(name), name);
  }
  assert.doesNotMatch(view, /no sensitive transfers/i);
});
```

If `src/lib/trackingCheckXlsx.ts` has another extension (`.tsx`), use the real file name. Find it with `ls src/lib | grep -i xlsx`.

- [ ] **Step 2: Run the test and check that it fails**

Run: `node --test tests/foundation/owner-risk-boundaries.test.mjs`
Expected: FAIL (component missing, not mounted).

- [ ] **Step 3: Write `OwnerRiskSection.tsx`**

```tsx
// Owner-only risk section (spec 2026-12-12 §5): all five levels, page sensitivity and CortIQ's suggestions for the
// signed-in owner's own run. Never rendered by ReportView or the shared report (owner-risk-boundaries.test.mjs).
import { Link } from 'react-router-dom';
import { useOwnerRisk, useSensitivePaths } from '@/hooks/usePrivacyRisk';
import { applyDecisions } from '../../../supabase/functions/_shared/tracking-check/owner-risk.ts';
import type { OwnerRiskObservation } from '../../../supabase/functions/_shared/tracking-check/owner-risk.ts';
import { CLASS_TITLE, LEVEL_LABEL, RISK_DISCLAIMER } from '../../../supabase/functions/_shared/privacy-intel/risk.ts';
import { STATE_LABEL } from '../../../supabase/functions/_shared/tracking-check/report.ts';
import {
  ACCEPT_STATE_NOTE, ART9_LABEL, DECISIONS_NOTE, EVENT_NOTE, OWNER_RISK_HEADING, PREVIEW_NOTE, UNCONFIRMED_NOTE, UNDETERMINED_NOTE, scopeLine,
} from '../../../supabase/functions/_shared/privacy-intel/owner-copy.ts';

const levelClass = (l: number) => (l >= 5 ? 'text-destructive font-semibold' : l === 4 ? 'font-semibold' : '');

function Row({ o }: { o: OwnerRiskObservation }) {
  return (
    <li className="space-y-1 border-t py-2 text-sm">
      <div className="flex flex-wrap gap-2">
        <span className={levelClass(o.level)}>{LEVEL_LABEL[o.level]}{o.confirmed ? '' : ' (unconfirmed — review)'}</span>
        <span>{CLASS_TITLE[o.cls]}</span>
        <span className="text-muted-foreground">{STATE_LABEL[o.state]}</span>
        <code className="break-all">{o.host}{o.endpoint ?? ''}</code>
      </div>
      {o.cls === 'sensitive_transfer' && (
        <ul className="list-disc pl-5 text-xs text-muted-foreground">
          {o.category && <li>{ART9_LABEL[o.category]}{o.term ? ` — matched term "${o.term}"` : ''}</li>}
          {o.pageParams.length > 0 && <li>Page parameters sent: {o.pageParams.join(', ')}</li>}
          {o.referrer && <li>The page's referrer policy sends the full page address.</li>}
          {o.eventName && <li>{EVENT_NOTE}</li>}
          {!o.confirmed && <li>{UNCONFIRMED_NOTE}</li>}
          {o.state === 'accept' && <li>{ACCEPT_STATE_NOTE}</li>}
        </ul>
      )}
    </li>
  );
}

export function OwnerRiskSection({ runId }: { runId: string }) {
  const owner = useOwnerRisk(runId, true);
  const paths = useSensitivePaths(owner.data?.site_id, !!owner.data);
  if (!owner.data) return null;
  const section = applyDecisions(owner.data.data,
    (paths.data ?? []).map((r) => ({ pattern: r.path_pattern, category: r.category, status: r.status })));

  return (
    <section className="mt-8 space-y-3 rounded-md border p-4" aria-labelledby="owner-risk-heading">
      <h2 id="owner-risk-heading" className="text-lg font-semibold">{OWNER_RISK_HEADING}</h2>
      <p className="text-xs text-muted-foreground">{PREVIEW_NOTE}</p>
      <p className="text-sm">{scopeLine(section.pagesTested)}</p>
      <p className="text-xs text-muted-foreground">{DECISIONS_NOTE}</p>
      {section.suggestions.length > 0 && (
        <p className="text-sm">
          CortIQ suggests {section.suggestions.length} {section.suggestions.length === 1 ? 'page' : 'pages'} for review.{' '}
          <Link to="/dashboard?tab=setup" className="underline">Review under Setup → Sensitive pages</Link>
        </p>
      )}
      {section.pages.map((p) => (
        <div key={p.path} className="space-y-1">
          <h3 className="font-medium"><code className="break-all">{p.path}</code>
            {p.sensitivity.category && <span className="ml-2 text-sm font-normal">{ART9_LABEL[p.sensitivity.category]}
              {p.sensitivity.level === 'suggested' ? ' (suggested)' : p.sensitivity.source === 'preset' ? ' (industry preset)' : ' (confirmed)'}</span>}
            {p.sensitivity.checkManually && p.sensitivity.level === 'none' && <span className="ml-2 text-xs text-muted-foreground">Check manually</span>}
          </h3>
          <ul>{p.observations.map((o, i) => <Row key={`${o.cls}-${o.state}-${o.host}-${i}`} o={o} />)}</ul>
          {p.undetermined.length > 0 && (
            <p className="text-xs text-muted-foreground">{UNDETERMINED_NOTE} {[...new Set(p.undetermined.map((u) => u.host))].join(', ')}</p>
          )}
        </div>
      ))}
      {section.truncated && <p className="text-xs text-muted-foreground">Only the first observations are shown.</p>}
      <p className="text-xs text-muted-foreground">{RISK_DISCLAIMER}</p>
    </section>
  );
}
```

Check the Setup tab link with `grep -rn "tab=setup\|'setup'" src/components/dashboard | head`. If the dashboard uses another URL for the Setup tab, use that one.

- [ ] **Step 4: Mount it in `TrackingCheckRun.tsx`**

Add `import { OwnerRiskSection } from '@/components/tracking-check/OwnerRiskSection';`. Directly after the closing `/>` of the `<ReportView … />` element, inside the same `{r.status === 'done' && r.summary && findings.data && (…)}` block, wrap both in a fragment:

```tsx
      {r.status === 'done' && r.summary && findings.data && (
        <>
          <ReportView ... unchanged ... />
          <OwnerRiskSection runId={runId} />
        </>
      )}
```

- [ ] **Step 5: Run the tests and the build**

Run: `node --test tests/foundation/owner-risk-boundaries.test.mjs tests/foundation/tracking-check-risk-section.test.mjs` and `npm run build`
Expected: PASS; the build succeeds.

- [ ] **Step 6: Commit**

```bash
git add src/components/tracking-check/OwnerRiskSection.tsx src/pages/TrackingCheckRun.tsx tests/foundation/owner-risk-boundaries.test.mjs
git commit -m "feat(tracking-check): owner-only risk section on the signed-in run page"
```

---

### Task 8: CLAUDE.md, full test run and jurist-agent review

**Files:**
- Modify: `CLAUDE.md` ("Context privacy risk" section)
- Create: `docs/superpowers/notes/2026-12-13-context-risk-phase3-jurist-review.md`

- [ ] **Step 1: Update CLAUDE.md**

Replace the line "Jurist-agent review + lawyer questions L14/L15 before any customer sees it." in the "Context privacy risk" section with:

```markdown
- Phase 3 (logged-in): `sites.sensitive_industry` (preset), `site_sensitive_paths` (customer decisions + CortIQ term
  suggestions; customers insert only confirmed/rejected, the trigger stamps `decided_by`/`decided_at`; a rejected row is
  never re-suggested), `tracking_check_owner_risk` (one row per run, owner-only, never in `summary`). The worker links a
  run to a site by `user_id` + host (`site-match.ts`, exactly one match). Owner UI: Setup → Sensitive pages and the
  section under the report on the signed-in run page; never in the shared report (`owner-risk-boundaries.test.mjs`).
- **Gate until lawyer L14/L15:** all of it only for sites in `privacy_risk_test_sites` (admin, via SQL:
  `insert into privacy_risk_test_sites (site_id) values ('<uuid>')`); `privacy_risk_enabled()` guards RLS and the UI.
- Event names: GA4 `en` only (`EVENT_NAME_PARAM`); Meta `ev` is masked by the sanitiser and not checked (needs a term
  matcher in the probe). Only `eventName: true` + category is stored, never the name.
- Copy in `privacy-intel/owner-copy.ts`; required scope line "N pages tested. Sensitive pages not tested are not
  included."; never "no sensitive transfers".
```

- [ ] **Step 2: Run the full foundation suite and the build**

Run: `npm test` (or `node --test tests/foundation/` if that is how `package.json` defines it) and `npm run build`
Expected: all pass. Fix any failure in the task that owns the file, not here.

- [ ] **Step 3: Jurist-agent review**

Dispatch the `jurist` agent with:
- `owner-copy.ts`
- `OwnerRiskSection.tsx`
- `SensitivePagesSetting.tsx`
- the event-name rule
- spec §5 and §8

Ask it to check:
1. the copy describes observations, never a legal conclusion;
2. the unconfirmed (L14) and accept-state (L15) wording is a defensible interim until the lawyer answers;
3. the art. 9 category labels match the GDPR art. 9(1) wording;
4. nothing implies CortIQ determines that a site processes special categories of data.

Save the verdict to `docs/superpowers/notes/2026-12-13-context-risk-phase3-jurist-review.md`, apply required changes in `owner-copy.ts` only, and re-run Step 2.

- [ ] **Step 4: Commit**

```bash
git add CLAUDE.md docs/superpowers/notes/2026-12-13-context-risk-phase3-jurist-review.md supabase/functions/_shared/privacy-intel/owner-copy.ts
git commit -m "docs: context privacy risk phase 3 in CLAUDE.md + jurist-agent review"
```

---

### After merge (release)

1. `supabase db push --remote --yes` applies the migration.
2. `supabase functions deploy tracking-check-worker`.
3. `npm run build` in the main checkout. The user FTPs `C:\Users\Lenovo\projects\cortiq\dist`, choosing Overwrite.
4. Flag one of the owner's own sites: `insert into privacy_risk_test_sites (site_id) values ('<own site uuid>');`
5. Run one Tracking Check on that site and check two things:
   - `select data->'pagesTested', jsonb_array_length(data->'suggestions') from tracking_check_owner_risk order by created_at desc limit 1;`
   - the section shows on the signed-in run page and not on the shared link.
