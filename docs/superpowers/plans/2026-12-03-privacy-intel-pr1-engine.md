# Privacy Intelligence PR 1 — Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend the jurisdiction engine with purposes `ad_measurement`/`ad_personalization`, methods, a vendor-signal map, a vendor-terms layer with five Google draft rules, a layered decision, the preconditions catalogue and the information-requirements catalogue. Runtime `decide()` behaviour stays the same for every existing caller.

**Architecture:** Everything is pure, erasable TypeScript in `supabase/functions/_shared/jurisdiction/` plus `_shared/vendor-signals.ts`, which the Edge Functions and the dashboard (through `src/lib/jurisdiction.ts`) both read. `decide()` gains only a method filter, and no existing rule or caller uses it. The new layers (`decideLayers`, `assessRoom`, `selectRequirements`) are report-only functions for PR 5, and no collector calls them. The purpose list reaches SQL CHECKs through `scripts/gen-ontology-sql.mjs`.

**Tech Stack:** TypeScript (erasable only: no enums, namespaces or parameter properties), `node --test` with built-in type stripping (Node 24), PGlite for the SQL test.

**Spec:** `docs/superpowers/specs/2026-12-02-privacy-intelligence-fact-registry-design.md`, §7.1–§7.7, §9, §12 and ACs 8, 9, 23 and 24. It lives on the local branch `docs/privacy-intelligence-spec` (c8c3083), which is not on main. Read it with `git show docs/privacy-intelligence-spec:docs/superpowers/specs/2026-12-02-privacy-intelligence-fact-registry-design.md`. Overall plan: `git show docs/privacy-intelligence-spec:docs/superpowers/plans/2026-12-02-privacy-intelligence-implementation.md`. Alignment: PR #214, `docs/superpowers/specs/2026-12-02-jurisdiction-engine-v2-design.md` on `origin/docs/jurisdiction-engine-v2-spec`.

**Worktree / branch:** `C:\Users\Lenovo\projects\cortiq-pr1`, branch `feat/privacy-intel-engine`, from main 0774755.

## Global Constraints

- Never commit credentials or `.env`. Never change `.env`. Synthetic hosts in tests are `*.example`.
- Copy rule: "These are CortIQ's technical defaults, not legal advice." Never say "compliant", never show a compliance score, never write "no consent needed", "GDPR-compliant without consent" or "no banner needed".
- Code, comments and UI copy are in English.
- Edge code must be erasable TypeScript: `import type` for type-only imports, and no `enum`, `namespace` or constructor parameter properties.
- Every legal statement is a hypothesis. New rules and catalogue entries are `status: 'draft'` with `approval: null`. Raising a status is a separate, reviewed commit.
- Customers can only tighten. Vendor terms can never be relaxed by a customer or by an exception.
- Runtime `decide()` stays unchanged for existing callers. `PACK_VERSION` stays `'2026.11.21-1'`.
- Deploys, `supabase db push` and FTP happen only after Daniel's go. This PR adds one generated migration and needs no Edge deploy for behaviour.
- `.gitignore` is not touched. All new files sit under already-tracked directories.

## Review Focus

1. **Unknown method + method-scoped law rule.** A caller that passes no `method` must never pick up a looser rule that is scoped to one method. The expected result is the baseline. The test is in Task 2.
2. **Vendor rule before its effective date.** `google.ip_based_ads` must not appear for `now` before 2026-08-01. The test is in Task 4.
3. **Unknown geo and no profile.** Vendor terms are evaluated over the fallback markets (`eu`, `uk`, `ca_qc`), so the EU consent-signal requirement still shows. The test is in Task 4.
4. **Assessment that almost covers.** An assessment that is expired, `ai_agent`-only, for another market or for another method must never meet `assessment:*`. The test is in Task 5.
5. **Non-Google or empty vendor list.** This gives no vendor hits, `decidingLayer: 'law'` and a `result` equal to the law outcome. The test is in Task 4.

---

## File structure

| File | Responsibility |
|---|---|
| `supabase/functions/_shared/jurisdiction/methods.ts` (new) | `METHODS`, `Method`, `isMethod`, `DETECTED_ONLY_METHODS` |
| `supabase/functions/_shared/jurisdiction/types.ts` (modify) | New purposes, `COLLECTOR_PURPOSES`, Rule fields `kind`/`methods`/`vendor`/`requirements`/`preconditions`/`lawyerQuestions`, `DecideInput.method` |
| `supabase/functions/_shared/jurisdiction/baseline.ts` (modify) | Baseline, category and sharing for the new purposes |
| `supabase/functions/_shared/jurisdiction/decide.ts` (modify) | `methodMatches`; law layer ignores `vendor_terms` rules |
| `supabase/functions/_shared/vendor-signals.ts` (new) | Google Consent Mode signal map, `googleSignalsFor`, `isEnhancedConversions`, `TERMS_OWNERS`, `termsOwnerFor` |
| `supabase/functions/_shared/jurisdiction/vendor-terms.ts` (new) | `VENDOR_TERMS_PACK` (5 Google draft rules), `RECOMMENDATIONS` |
| `supabase/functions/_shared/jurisdiction/layers.ts` (new) | `decideLayers()` → `{ law, vendorTerms, recommendations, result, decidingLayer }` |
| `supabase/functions/_shared/jurisdiction/preconditions.ts` (new) | Catalogue parser, `assessRoom()`, `roomLabel()` |
| `supabase/functions/_shared/jurisdiction/information-requirements.ts` (new) | Catalogue, `validateCatalogue()`, `selectRequirements()`, `requiredConcepts()` |
| `supabase/functions/_shared/jurisdiction/index.ts` (modify) | Re-export the new modules |
| `src/lib/marketStatus.ts`, `src/lib/effectiveByMarket.ts`, `src/components/dashboard/jurisdiction/TightenControls.tsx`, `supabase/functions/geo-check/index.ts` (modify) | Iterate `COLLECTOR_PURPOSES`; add the two labels |
| `scripts/gen-ontology-sql.mjs` (modify) | Purpose CHECKs on 3 tables + `is_jurisdiction_method()` |
| `supabase/migrations/20261219000002_ontology_sync.sql` (generated; exact prefix from the script) | New full-state sync |
| `tests/foundation/jurisdiction-methods.test.mjs`, `vendor-signals.test.mjs`, `jurisdiction-vendor-terms.test.mjs`, `jurisdiction-preconditions.test.mjs`, `jurisdiction-info-requirements.test.mjs` (new) | Tests per module |
| `tests/foundation/jurisdiction-markets.test.mjs`, `jurisdiction-packs.test.mjs`, `jurisdiction-decide.test.mjs`, `ontology-sql.test.mjs` (modify) | Updated constants; method filter; SQL |
| `CLAUDE.md` (modify) | Short "Privacy Intelligence engine" section |

---

### Task 1: Purposes, methods, collector purposes

**Files:**
- Create: `supabase/functions/_shared/jurisdiction/methods.ts`
- Modify: `supabase/functions/_shared/jurisdiction/types.ts:4-5`
- Modify: `supabase/functions/_shared/jurisdiction/baseline.ts`
- Modify: `src/lib/marketStatus.ts:3,13-16,42,52,55`
- Modify: `src/lib/effectiveByMarket.ts:3,20`
- Modify: `src/components/dashboard/jurisdiction/TightenControls.tsx:3,15`
- Modify: `supabase/functions/geo-check/index.ts:6,43`
- Modify: `tests/foundation/jurisdiction-markets.test.mjs:38`, `tests/foundation/jurisdiction-packs.test.mjs:9-13`
- Test: `tests/foundation/jurisdiction-methods.test.mjs`

**Interfaces:**
- Produces:
  - `METHODS`, `type Method`, `isMethod(v: unknown): v is Method` and `DETECTED_ONLY_METHODS: readonly Method[]`, from `methods.ts`;
  - `PURPOSES`, now with 7 entries;
  - `COLLECTOR_PURPOSES: readonly Purpose[]`, with the 5 wired purposes, from `types.ts`.

- [ ] **Step 1: Write the failing test** in `tests/foundation/jurisdiction-methods.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { METHODS, DETECTED_ONLY_METHODS, isMethod } from '../../supabase/functions/_shared/jurisdiction/methods.ts';
import { PURPOSES, COLLECTOR_PURPOSES } from '../../supabase/functions/_shared/jurisdiction/types.ts';
import { BASELINE, CATEGORY, SHARING_PURPOSES } from '../../supabase/functions/_shared/jurisdiction/baseline.ts';
import { decide } from '../../supabase/functions/_shared/jurisdiction/decide.ts';
import { PURPOSE_LABEL } from '../../src/lib/marketStatus.ts';
import { effectiveByMarket } from '../../src/lib/effectiveByMarket.ts';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('methods: closed list from spec §7.2; device_signals is detected only', () => {
  assert.deepEqual([...METHODS], ['cookie_or_storage', 'ip_address', 'click_id', 'hashed_contact', 'server_upload', 'device_signals']);
  assert.deepEqual([...DETECTED_ONLY_METHODS], ['device_signals']);
  assert.equal(isMethod('hashed_contact'), true);
  assert.equal(isMethod('enhanced_conversions'), false, 'Enhanced Conversions is not a method');
  assert.equal(isMethod(undefined), false);
});

test('new purposes: ad_measurement and ad_personalization start at opt-in, marketing, sharing; EC is not a purpose', () => {
  for (const p of ['ad_measurement', 'ad_personalization']) {
    assert.ok(PURPOSES.includes(p), p);
    assert.ok(!COLLECTOR_PURPOSES.includes(p), `${p} has no collector yet`);
    assert.equal(BASELINE[p], 'needs_opt_in', p);
    assert.equal(CATEGORY[p], 'marketing', p);
    assert.ok(SHARING_PURPOSES.has(p), p);
    assert.ok(PURPOSE_LABEL[p], p);
  }
  assert.ok(!PURPOSES.includes('enhanced_conversions'));
  assert.ok(!PURPOSES.includes('retargeting'), 'v2 retargeting is named ad_personalization (PR #214)');
});

test('new purposes under GPC: never permitted, even with marketing consent', () => {
  for (const purpose of ['ad_measurement', 'ad_personalization']) {
    const d = decide({
      visitor: { country: 'US', region: 'CA', geoSource: 'ip' }, customer: { establishment: 'US', markets: ['us_ca'], appliesLaws: {} },
      purpose, signals: { consent: { analytics: true, marketing: true }, evidence: 'ledger', gpc: true },
      technique: { storage: 'none', identifiers: 'none' }, exceptions: [],
    });
    assert.equal(d.permit, false, purpose);
    assert.equal(d.reason, 'gpc', purpose);
  }
});

test('collector-facing lists stay on the five wired purposes (public pages and banner response unchanged)', () => {
  assert.deepEqual([...COLLECTOR_PURPOSES], ['statistics', 'conversion', 'attribution', 'ad_platform_sharing', 'agent_measurement']);
  const rows = effectiveByMarket({ customer: null, tighten: {} });
  assert.deepEqual([...new Set(rows.map((r) => r.purpose))], [...COLLECTOR_PURPOSES]);
  assert.match(read('../../src/components/dashboard/jurisdiction/TightenControls.tsx'), /COLLECTOR_PURPOSES\.map/);
  assert.match(read('../../supabase/functions/geo-check/index.ts'), /for \(const purpose of COLLECTOR_PURPOSES\)/);
  assert.doesNotMatch(read('../../src/lib/marketStatus.ts'), /\bPURPOSES\.(filter|length)/);
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `node --test tests/foundation/jurisdiction-methods.test.mjs`
Expected: FAIL. `methods.ts` cannot be resolved (ERR_MODULE_NOT_FOUND).

- [ ] **Step 3: Implement**

Create `supabase/functions/_shared/jurisdiction/methods.ts`:

```ts
// supabase/functions/_shared/jurisdiction/methods.ts
// Spec 2026-12-02 §7.1–7.2: how data is processed, kept apart from why (purpose) and from how a vendor carries the
// visitor's choice (vendor-signals.ts). Erasable TS only.
export const METHODS = ['cookie_or_storage', 'ip_address', 'click_id', 'hashed_contact', 'server_upload', 'device_signals'] as const;
export type Method = typeof METHODS[number];
// Detected on customer sites, never used by CortIQ itself.
export const DETECTED_ONLY_METHODS: readonly Method[] = ['device_signals'];
export const isMethod = (v: unknown): v is Method => typeof v === 'string' && (METHODS as readonly string[]).includes(v);
```

In `types.ts`, replace lines 4–5 with:

```ts
// ad_measurement and ad_personalization: spec 2026-12-02 §7.2 (ad_personalization = v2's retargeting, PR #214).
// Enhanced Conversions is not a purpose: it is method hashed_contact serving ad_measurement.
export const PURPOSES = ['statistics', 'conversion', 'attribution', 'ad_platform_sharing', 'agent_measurement', 'ad_measurement', 'ad_personalization'] as const;
export type Purpose = typeof PURPOSES[number];
// Purposes a CortIQ collector processes today. The two ad purposes are report-only until a collector is wired to
// them, so tighten controls, geo-check and the market pages list only these.
export const COLLECTOR_PURPOSES: readonly Purpose[] = ['statistics', 'conversion', 'attribution', 'ad_platform_sharing', 'agent_measurement'];
```

Replace the body of `baseline.ts` (keep the header comment):

```ts
import type { Outcome, Purpose } from './types.ts';

export const BASELINE: Readonly<Record<Purpose, Outcome>> = {
  statistics: 'needs_opt_in', conversion: 'needs_opt_in', attribution: 'needs_opt_in',
  ad_platform_sharing: 'needs_opt_in', agent_measurement: 'needs_opt_in',
  ad_measurement: 'needs_opt_in', ad_personalization: 'needs_opt_in',
};
// Which consent category answers a needs_opt_in outcome.
export const CATEGORY: Readonly<Record<Purpose, 'analytics' | 'marketing'>> = {
  statistics: 'analytics', conversion: 'analytics', agent_measurement: 'analytics',
  attribution: 'marketing', ad_platform_sharing: 'marketing', ad_measurement: 'marketing', ad_personalization: 'marketing',
};
// GPC stops these. The ad purposes are included fail-closed: spec §9 classifies ad requests under GPC as
// "needs review", and CortIQ's own processing stops rather than guesses.
export const SHARING_PURPOSES: ReadonlySet<Purpose> = new Set(['attribution', 'ad_platform_sharing', 'ad_measurement', 'ad_personalization']);
```

In `src/lib/marketStatus.ts`:
- line 3: `import { COLLECTOR_PURPOSES, MARKETS, PACK } from './jurisdiction.ts';` (drop `PURPOSES` unless it is still used elsewhere in the file; grep first);
- `PURPOSE_LABEL`: add `ad_measurement: 'Ad measurement', ad_personalization: 'Ad personalization',`;
- lines 42, 52 and 55: replace `PURPOSES` with `COLLECTOR_PURPOSES`.

In `src/lib/effectiveByMarket.ts`: import `COLLECTOR_PURPOSES` instead of `PURPOSES`, and loop `for (const purpose of COLLECTOR_PURPOSES)`.

In `TightenControls.tsx`: `import { COLLECTOR_PURPOSES } from '@/lib/jurisdiction';` and `{COLLECTOR_PURPOSES.map((p) => (`. Add this comment above the component: `// Only purposes a collector processes: Off on a report-only purpose would claim to stop data nothing collects.`

In `geo-check/index.ts`: `import { decide, COLLECTOR_PURPOSES } from '../_shared/jurisdiction/index.ts';` and `for (const purpose of COLLECTOR_PURPOSES) {`.

Update existing tests:
- `jurisdiction-markets.test.mjs:38` → `assert.deepEqual([...PURPOSES], ['statistics', 'conversion', 'attribution', 'ad_platform_sharing', 'agent_measurement', 'ad_measurement', 'ad_personalization']);`
- `jurisdiction-packs.test.mjs:11-12` → `CATEGORY` gains `ad_measurement: 'marketing', ad_personalization: 'marketing'`, and the sorted `SHARING_PURPOSES` becomes `['ad_measurement', 'ad_personalization', 'ad_platform_sharing', 'attribution']`.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `node --test tests/foundation/jurisdiction-*.test.mjs`
Expected: all PASS. `jurisdiction-geo-check.test.mjs` still sees the same five `outcomes` keys.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/jurisdiction/methods.ts supabase/functions/_shared/jurisdiction/types.ts supabase/functions/_shared/jurisdiction/baseline.ts src/lib/marketStatus.ts src/lib/effectiveByMarket.ts src/components/dashboard/jurisdiction/TightenControls.tsx supabase/functions/geo-check/index.ts tests/foundation/jurisdiction-methods.test.mjs tests/foundation/jurisdiction-markets.test.mjs tests/foundation/jurisdiction-packs.test.mjs
git commit -m "feat(jurisdiction): ad_measurement + ad_personalization purposes, METHODS, collector purposes"
```

---

### Task 2: Rule fields and the method filter in the law layer

**Files:**
- Modify: `supabase/functions/_shared/jurisdiction/types.ts` (Rule, DecideInput)
- Modify: `supabase/functions/_shared/jurisdiction/decide.ts`
- Test: `tests/foundation/jurisdiction-decide.test.mjs` (append)

**Interfaces:**
- Consumes: `Method` from Task 1.
- Produces:
  - `type RuleKind = 'law' | 'vendor_terms'`;
  - `interface RuleRequirement { id: string; text: string }`;
  - optional `Rule` fields `kind`, `methods`, `vendor`, `requirements`, `preconditions`, `lawyerQuestions`;
  - `DecideInput.method?: Method`;
  - `methodMatches(rule: Rule, method: Method | undefined): boolean`, exported from `decide.ts`.

- [ ] **Step 1: Write the failing test.** Append to `tests/foundation/jurisdiction-decide.test.mjs`, reusing the file's existing helpers if present; this block is self-contained:

```js
import { methodMatches } from '../../supabase/functions/_shared/jurisdiction/decide.ts';

const mRule = (over) => ({
  id: 'test.method', version: 1, markets: ['eu'], purposes: ['statistics'], technique: { storage: 'persistent', identifiers: 'cross_site' },
  outcome: 'allowed_unless_opt_out', status: 'approved_internal', law: null, relaxable: false, requiredLegalBasis: null,
  sources: [{ title: 't', ref: 'r', checked: '2026-12-03' }], uncertainties: ['u'], assessment: 'Hypothesis: test.',
  effectiveFrom: '2026-01-01', approval: { approvedBy: 'x', approvedAt: '2026-12-01', reviewDue: '2027-02-01' }, ...over,
});
const mInput = (over) => ({
  visitor: { country: 'SE', region: null, geoSource: 'ip' }, customer: { establishment: 'SE', markets: ['eu'], appliesLaws: {} },
  purpose: 'statistics', signals: { consent: { analytics: null, marketing: null }, evidence: 'none', gpc: false },
  technique: { storage: 'none', identifiers: 'none' }, exceptions: [], ...over,
});

test('methodMatches: no methods = every method; scoped rule only for a named, listed method', () => {
  assert.equal(methodMatches(mRule({}), undefined), true);
  assert.equal(methodMatches(mRule({}), 'ip_address'), true);
  assert.equal(methodMatches(mRule({ methods: ['ip_address'] }), 'ip_address'), true);
  assert.equal(methodMatches(mRule({ methods: ['ip_address'] }), 'cookie_or_storage'), false);
  assert.equal(methodMatches(mRule({ methods: ['ip_address'] }), undefined), false);
});

test('Review focus 1: an unknown method never picks up a looser method-scoped law rule (fail closed to baseline)', () => {
  const pack = { version: 't', rules: [mRule({ methods: ['ip_address'] })] };
  assert.equal(decide(mInput({ pack })).outcome, 'needs_opt_in');
  assert.equal(decide(mInput({ pack })).ruleIds[0], 'baseline.statistics');
  assert.equal(decide(mInput({ pack, method: 'ip_address' })).outcome, 'allowed_unless_opt_out');
  assert.equal(decide(mInput({ pack, method: 'cookie_or_storage' })).outcome, 'needs_opt_in');
});

test('law layer ignores vendor_terms rules even in a mixed pack', () => {
  const pack = { version: 't', rules: [mRule({ kind: 'vendor_terms', vendor: 'google', outcome: 'blocked' })] };
  assert.equal(decide(mInput({ pack })).outcome, 'needs_opt_in');
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `node --test tests/foundation/jurisdiction-decide.test.mjs`
Expected: FAIL. The module does not provide an export named `methodMatches`.

- [ ] **Step 3: Implement.** In `types.ts`, add `import type { Method } from './methods.ts';` at the top. Add these before `export interface Rule`:

```ts
export type RuleKind = 'law' | 'vendor_terms';
// A check against observed behaviour (vendor terms), not an outcome.
export interface RuleRequirement { id: string; text: string }
```

Extend `Rule` by appending these fields inside the interface:

```ts
  kind?: RuleKind;                            // absent = 'law'
  methods?: readonly Method[];                // absent = every method (spec §7.2)
  vendor?: string;                            // vendor_terms only: terms owner (vendor-signals.ts TERMS_OWNERS)
  requirements?: readonly RuleRequirement[];  // vendor_terms only
  preconditions?: readonly string[];          // spec §7.7 catalogue (preconditions.ts); report only, never runtime
  lawyerQuestions?: readonly string[];        // spec §12 ids, e.g. 'L7'
```

Extend `DecideInput` with `method?: Method;` after `technique: Technique;`.

In `decide.ts`, import the type with `import type { Method } from './methods.ts';` and add after `covers`:

```ts
// A method-scoped rule applies only when the caller names that method: an unknown method must not pick up a looser
// method-specific rule (fail closed). Rules without methods cover every method.
export const methodMatches = (rule: Rule, method: Method | undefined): boolean =>
  !rule.methods || (method !== undefined && rule.methods.includes(method));
```

In `marketOutcome`, extend the `candidates` filter to:

```ts
  const candidates = pack.rules.filter((r) => (r.kind ?? 'law') === 'law' && r.markets.includes(market) && r.purposes.includes(input.purpose)
    && covers(r, input.technique) && methodMatches(r, input.method) && lawApplies(r, input.customer) && Date.parse(r.effectiveFrom) <= now);
```

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `node --test tests/foundation/jurisdiction-*.test.mjs`
Expected: all PASS. Existing callers pass no method, and no pack rule has `methods`, so behaviour is unchanged.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/jurisdiction/types.ts supabase/functions/_shared/jurisdiction/decide.ts tests/foundation/jurisdiction-decide.test.mjs
git commit -m "feat(jurisdiction): rule kind/methods/requirements fields; method filter fails closed"
```

---

### Task 3: Vendor-signal map and the Enhanced Conversions rule (AC9)

**Files:**
- Create: `supabase/functions/_shared/vendor-signals.ts`
- Test: `tests/foundation/vendor-signals.test.mjs`

**Interfaces:**
- Consumes: `Purpose` (types.ts), `Method` (methods.ts).
- Produces:
  - `GOOGLE_SIGNALS`, `type GoogleSignal` and `GOOGLE_CONSENT_MODE: readonly SignalMapping[]`;
  - `googleSignalsFor(purpose: Purpose, method: Method): GoogleSignal[]`;
  - `isEnhancedConversions(observed: { signals?: Partial<Record<GoogleSignal, 'granted' | 'denied'>>; methods: readonly Method[] }): boolean`;
  - `TERMS_OWNERS: Readonly<Record<string, string>>` and `termsOwnerFor(vendorId: string): string | null`.

- [ ] **Step 1: Write the failing test** in `tests/foundation/vendor-signals.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GOOGLE_SIGNALS, GOOGLE_CONSENT_MODE, googleSignalsFor, isEnhancedConversions, TERMS_OWNERS, termsOwnerFor } from '../../supabase/functions/_shared/vendor-signals.ts';
import { PURPOSES } from '../../supabase/functions/_shared/jurisdiction/types.ts';
import { METHODS } from '../../supabase/functions/_shared/jurisdiction/methods.ts';
import { vendorById } from '../../supabase/functions/_shared/tracking-vendors.ts';

test('Consent Mode map: four signals, known purposes and methods only', () => {
  assert.deepEqual([...GOOGLE_SIGNALS], ['ad_storage', 'ad_user_data', 'ad_personalization', 'analytics_storage']);
  assert.deepEqual(GOOGLE_CONSENT_MODE.map((m) => m.signal).sort(), [...GOOGLE_SIGNALS].sort());
  for (const m of GOOGLE_CONSENT_MODE) {
    if (m.purposes !== 'all') for (const p of m.purposes) assert.ok(PURPOSES.includes(p), `${m.signal}: ${p}`);
    if (m.methods !== 'all') for (const x of m.methods) assert.ok(METHODS.includes(x), `${m.signal}: ${x}`);
    assert.ok(m.meaning.length > 10);
  }
});

test('googleSignalsFor: many-to-many per spec §7.3', () => {
  assert.deepEqual(googleSignalsFor('ad_measurement', 'hashed_contact'), ['ad_user_data']);
  assert.deepEqual(googleSignalsFor('ad_personalization', 'cookie_or_storage'), ['ad_storage', 'ad_personalization']);
  assert.deepEqual(googleSignalsFor('statistics', 'cookie_or_storage'), ['analytics_storage']);
  assert.deepEqual(googleSignalsFor('agent_measurement', 'ip_address'), []);
});

test('AC9: ad_user_data granted without hashed contact is not Enhanced Conversions; EC only from hashed_contact evidence', () => {
  assert.equal(isEnhancedConversions({ signals: { ad_user_data: 'granted' }, methods: ['click_id', 'server_upload'] }), false);
  assert.equal(isEnhancedConversions({ signals: { ad_user_data: 'granted' }, methods: [] }), false);
  assert.equal(isEnhancedConversions({ methods: ['hashed_contact'] }), true);
  assert.equal(isEnhancedConversions({ signals: { ad_user_data: 'denied' }, methods: ['hashed_contact'] }), true,
    'the observation is reported as EC; whether it was allowed is a separate finding');
});

test('terms owners: registry ids exist; unknown vendors have no owner', () => {
  for (const id of Object.keys(TERMS_OWNERS)) assert.ok(vendorById(id), `${id} missing from tracking-vendors.ts`);
  assert.equal(termsOwnerFor('google-ads'), 'google');
  assert.equal(termsOwnerFor('ga4'), 'google');
  assert.equal(termsOwnerFor('meta'), null);
  assert.equal(termsOwnerFor(''), null);
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `node --test tests/foundation/vendor-signals.test.mjs`
Expected: FAIL with ERR_MODULE_NOT_FOUND.

- [ ] **Step 3: Implement** `supabase/functions/_shared/vendor-signals.ts`

```ts
// supabase/functions/_shared/vendor-signals.ts
// Spec 2026-12-02 §7.3: how an integration carries the visitor's choice. Signals are an implementation check, never a
// purpose. Many-to-many: one (purpose, method) can need several signals, and one signal serves several. Erasable TS only.
import type { Purpose } from './jurisdiction/types.ts';
import type { Method } from './jurisdiction/methods.ts';

export const GOOGLE_SIGNALS = ['ad_storage', 'ad_user_data', 'ad_personalization', 'analytics_storage'] as const;
export type GoogleSignal = typeof GOOGLE_SIGNALS[number];

export interface SignalMapping {
  signal: GoogleSignal; purposes: readonly Purpose[] | 'all'; methods: readonly Method[] | 'all'; meaning: string;
}
const AD_PURPOSES: readonly Purpose[] = ['ad_measurement', 'ad_personalization', 'attribution', 'ad_platform_sharing'];

export const GOOGLE_CONSENT_MODE: readonly SignalMapping[] = [
  { signal: 'ad_storage', purposes: AD_PURPOSES, methods: ['cookie_or_storage'],
    meaning: 'Storage of and access to advertising identifiers on the device.' },
  // Broader than Enhanced Conversions: any user data sent to Google for advertising.
  { signal: 'ad_user_data', purposes: AD_PURPOSES, methods: ['hashed_contact', 'server_upload', 'click_id', 'ip_address'],
    meaning: 'Sending user data to Google for advertising purposes.' },
  { signal: 'ad_personalization', purposes: ['ad_personalization'], methods: 'all',
    meaning: 'Personalised advertising, such as remarketing and audiences.' },
  { signal: 'analytics_storage', purposes: ['statistics'], methods: ['cookie_or_storage'],
    meaning: 'Storage of analytics identifiers on the device.' },
];

export function googleSignalsFor(purpose: Purpose, method: Method): GoogleSignal[] {
  return GOOGLE_CONSENT_MODE
    .filter((m) => (m.purposes === 'all' || m.purposes.includes(purpose)) && (m.methods === 'all' || m.methods.includes(method)))
    .map((m) => m.signal);
}

// AC9: Enhanced Conversions is reported only from hashed_contact evidence. A granted ad_user_data signal alone says
// nothing about which data was sent.
export function isEnhancedConversions(observed: { signals?: Partial<Record<GoogleSignal, 'granted' | 'denied'>>; methods: readonly Method[] }): boolean {
  return observed.methods.includes('hashed_contact');
}

// tracking-vendors.ts id → the party whose terms apply (vendor-terms rules carry this as `vendor`).
export const TERMS_OWNERS: Readonly<Record<string, string>> = { 'google-ads': 'google', ga4: 'google' };
export const termsOwnerFor = (vendorId: string): string | null => TERMS_OWNERS[vendorId] ?? null;
```

- [ ] **Step 4: Run the test and confirm it passes**

Run: `node --test tests/foundation/vendor-signals.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/vendor-signals.ts tests/foundation/vendor-signals.test.mjs
git commit -m "feat(privacy-intel): Google Consent Mode signal map; EC only from hashed_contact (AC9)"
```

---

### Task 4: Vendor-terms pack and the layered decision (AC8)

**Files:**
- Create: `supabase/functions/_shared/jurisdiction/vendor-terms.ts`
- Create: `supabase/functions/_shared/jurisdiction/layers.ts`
- Modify: `supabase/functions/_shared/jurisdiction/index.ts`
- Test: `tests/foundation/jurisdiction-vendor-terms.test.mjs`

**Interfaces:**
- Consumes:
  - `decide`, `usable` and `PACK`;
  - `termsOwnerFor` (Task 3);
  - Rule fields (Task 2).
- Produces:
  - `VENDOR_TERMS_VERSION: string` and `VENDOR_TERMS_PACK: Pack`;
  - `interface Recommendation { id: string; vendor: string; markets: readonly Market[]; purposes: readonly Purpose[]; text: string; label: 'CortIQ recommendation' }` and `RECOMMENDATIONS: readonly Recommendation[]`;
  - `interface LayerInput extends DecideInput { vendors?: readonly string[] }`;
  - `interface VendorTermsHit { ruleId: string; vendor: string; market: Market; outcome: Outcome; status: RuleStatus; applies: boolean; requirements: readonly RuleRequirement[]; lawyerQuestions: readonly string[] }`;
  - `interface RecommendationHit { id: string; vendor: string; market: Market; text: string; label: 'CortIQ recommendation' }`;
  - `interface LayeredDecision { law: Decision; vendorTerms: VendorTermsHit[]; recommendations: RecommendationHit[]; result: Outcome; decidingLayer: 'law' | 'vendor_terms'; vendorTermsVersion: string }`;
  - `decideLayers(input: LayerInput, terms?: Pack, recommendations?: readonly Recommendation[]): LayeredDecision`.

- [ ] **Step 1: Write the failing test** in `tests/foundation/jurisdiction-vendor-terms.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VENDOR_TERMS_PACK, VENDOR_TERMS_VERSION, RECOMMENDATIONS } from '../../supabase/functions/_shared/jurisdiction/vendor-terms.ts';
import { decideLayers } from '../../supabase/functions/_shared/jurisdiction/layers.ts';
import { MARKETS, PURPOSES } from '../../supabase/functions/_shared/jurisdiction/types.ts';
import { METHODS } from '../../supabase/functions/_shared/jurisdiction/methods.ts';
import { PACK } from '../../supabase/functions/_shared/jurisdiction/packs.ts';

const BANNED = [/no consent needed/i, /gdpr[- ]compliant without consent/i, /no banner needed/i, /\bcompliant\b/i];
const ip = (country, region = null) => ({ country, region, geoSource: 'ip' });
const input = (over) => ({
  visitor: ip('DE'), customer: { establishment: 'SE', markets: ['eu'], appliesLaws: {} }, purpose: 'ad_measurement',
  signals: { consent: { analytics: null, marketing: null }, evidence: 'none', gpc: false },
  technique: { storage: 'none', identifiers: 'none' }, exceptions: [], vendors: ['google-ads'], testSite: true,
  now: new Date('2026-12-03T12:00:00Z'), ...over,
});
const ids = (d) => d.vendorTerms.map((h) => `${h.ruleId}:${h.market}`).sort();

test('pack snapshot: five Google draft rules, version, invariants', () => {
  assert.equal(VENDOR_TERMS_PACK.version, VENDOR_TERMS_VERSION);
  assert.deepEqual(VENDOR_TERMS_PACK.rules.map((r) => [`${r.id}@${r.version}`, r.status]), [
    ['google.eucp.personalization@1', 'draft'], ['google.eucp.measurement@1', 'draft'], ['google.consent_signals@1', 'draft'],
    ['google.ip_based_ads@1', 'draft'], ['google.ec_terms@1', 'draft'],
  ]);
  for (const r of VENDOR_TERMS_PACK.rules) {
    assert.equal(r.kind, 'vendor_terms', r.id);
    assert.equal(r.vendor, 'google', r.id);
    assert.equal(r.relaxable, false, `${r.id}: customers cannot relax vendor terms`);
    assert.equal(r.approval, null, r.id);
    assert.ok(r.markets.every((m) => MARKETS.includes(m)) && r.purposes.every((p) => PURPOSES.includes(p)), r.id);
    assert.ok(!r.methods || r.methods.every((m) => METHODS.includes(m)), r.id);
    assert.ok(r.sources.length && r.sources.every((s) => s.title && s.ref && /^\d{4}-\d{2}-\d{2}$/.test(s.checked)), r.id);
    assert.ok(r.uncertainties.length > 0, r.id);
    assert.match(r.assessment, /^Hypothesis/, r.id);
    for (const re of BANNED) assert.doesNotMatch(JSON.stringify(r), re, r.id);
  }
  for (const re of BANNED) assert.doesNotMatch(JSON.stringify(RECOMMENDATIONS), re);
  assert.ok(PACK.rules.every((r) => (r.kind ?? 'law') === 'law'), 'law pack holds no vendor terms');
});

test('AC8: EU shows Google consent-signal requirement; UK and CH get a CortIQ recommendation instead', () => {
  const eu = decideLayers(input({}));
  const sig = eu.vendorTerms.find((h) => h.ruleId === 'google.consent_signals@1');
  assert.ok(sig && sig.market === 'eu' && sig.requirements.some((q) => q.id === 'google.verified_consent_signals'));
  assert.equal(eu.recommendations.length, 0);
  for (const [country, market] of [['GB', 'uk'], ['CH', 'ch']]) {
    const d = decideLayers(input({ visitor: ip(country), customer: { establishment: 'SE', markets: [market], appliesLaws: {} } }));
    assert.ok(!d.vendorTerms.some((h) => h.ruleId === 'google.consent_signals@1'), market);
    assert.deepEqual(d.recommendations.map((r) => [r.id, r.market, r.label]), [['cortiq.google.consent_signals', market, 'CortIQ recommendation']]);
  }
});

test('AC8: google.ip_based_ads appears for eu/uk/ch with lawyer question L7, under both ad purposes', () => {
  for (const [country, market] of [['DE', 'eu'], ['GB', 'uk'], ['CH', 'ch']]) {
    for (const purpose of ['ad_measurement', 'ad_personalization']) {
      const d = decideLayers(input({ visitor: ip(country), customer: { establishment: 'SE', markets: [market], appliesLaws: {} }, purpose, method: 'ip_address' }));
      const h = d.vendorTerms.find((x) => x.ruleId === 'google.ip_based_ads@1');
      assert.ok(h, `${market} ${purpose}`);
      assert.deepEqual(h.lawyerQuestions, ['L7']);
    }
  }
  const us = decideLayers(input({ visitor: ip('US', 'TX'), customer: { establishment: 'US', markets: ['us_other'], appliesLaws: {} }, method: 'ip_address' }));
  assert.ok(!us.vendorTerms.some((x) => x.ruleId === 'google.ip_based_ads@1'));
});

test('Review focus 2: ip_based_ads is not shown before 2026-08-01', () => {
  const d = decideLayers(input({ method: 'ip_address', now: new Date('2026-07-31T23:59:59Z') }));
  assert.ok(!d.vendorTerms.some((x) => x.ruleId === 'google.ip_based_ads@1'));
});

test('ec_terms: all markets, only hashed_contact under ad_measurement; method-scoped vendor rule applies when method unknown', () => {
  const ec = (over) => decideLayers(input({ visitor: ip('JP'), customer: { establishment: 'JP', markets: ['other'], appliesLaws: {} }, ...over }));
  assert.ok(ec({ method: 'hashed_contact' }).vendorTerms.some((h) => h.ruleId === 'google.ec_terms@1'));
  assert.ok(!ec({ method: 'click_id' }).vendorTerms.some((h) => h.ruleId === 'google.ec_terms@1'));
  assert.ok(ec({}).vendorTerms.some((h) => h.ruleId === 'google.ec_terms@1'), 'unknown method: show the stricter vendor layer');
  assert.ok(!ec({ purpose: 'ad_personalization', method: 'hashed_contact' }).vendorTerms.some((h) => h.ruleId === 'google.ec_terms@1'));
});

test('strictest wins: personalization rule decides when stricter than the law layer; drafts only count on test sites', () => {
  const lawLoose = { version: 't', rules: [{ ...PACK.rules[0], id: 'test.loose', markets: ['eu'], purposes: ['ad_personalization'], outcome: 'allowed', status: 'draft' }] };
  const d = decideLayers(input({ purpose: 'ad_personalization', pack: lawLoose }));
  assert.equal(d.law.outcome, 'allowed');
  assert.equal(d.result, 'needs_opt_in');
  assert.equal(d.decidingLayer, 'vendor_terms');
  const prod = decideLayers(input({ purpose: 'ad_personalization', pack: lawLoose, testSite: false }));
  assert.ok(prod.vendorTerms.every((h) => h.applies === false), 'draft vendor rules are listed but do not apply on customer sites');
  assert.equal(prod.decidingLayer, 'law');
});

test('no relax: exceptions never touch vendor terms; tighten Off still wins through the law layer', () => {
  const exc = [{ ruleId: 'google.eucp.personalization@1', jurisdiction: 'eu', purpose: 'ad_personalization', legalBasis: 'x', assessmentRef: 'x',
    approvedBy: 'x', approvedAt: '2026-12-01T00:00:00Z', expiresAt: '2027-06-01T00:00:00Z' }];
  const d = decideLayers(input({ purpose: 'ad_personalization', exceptions: exc }));
  assert.ok(d.vendorTerms.some((h) => h.ruleId === 'google.eucp.personalization@1' && h.applies && h.outcome === 'needs_opt_in'));
  assert.equal(d.result, 'needs_opt_in');
  const off = decideLayers(input({ tighten: { ad_measurement: 'off' } }));
  assert.equal(off.result, 'blocked');
  assert.equal(off.decidingLayer, 'law');
});

test('Review focus 3: unknown geo, no profile → fallback markets still show the EU requirement', () => {
  const d = decideLayers(input({ visitor: { country: null, region: null, geoSource: 'unknown' }, customer: null }));
  assert.deepEqual(d.law.markets.sort(), ['ca_qc', 'eu', 'uk']);
  assert.ok(d.vendorTerms.some((h) => h.ruleId === 'google.consent_signals@1' && h.market === 'eu'));
  assert.ok(d.recommendations.some((r) => r.market === 'uk'));
});

test('Review focus 5: non-Google or empty vendor list → law layer only', () => {
  for (const vendors of [['meta'], [], undefined]) {
    const d = decideLayers(input({ vendors }));
    assert.deepEqual(d.vendorTerms, []);
    assert.deepEqual(d.recommendations, []);
    assert.equal(d.decidingLayer, 'law');
    assert.equal(d.result, d.law.outcome);
  }
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `node --test tests/foundation/jurisdiction-vendor-terms.test.mjs`
Expected: FAIL with ERR_MODULE_NOT_FOUND.

- [ ] **Step 3: Verify the sources before writing them.** Use WebFetch to open each URL below, confirm that the page says what the rule claims, and set `checked` to the day you fetched it. If a URL has moved, use the official Google page that replaces it. If a claim cannot be confirmed, keep the rule `draft` and add the gap to `uncertainties`. Do not drop the rule.
  - `https://www.google.com/about/company/user-consent-policy/` (EU user consent policy)
  - Google's help-centre page on the EU user consent policy covering the consent-signal expectation for EEA, UK and Swiss traffic (search support.google.com for "EU user consent policy" and "consent mode").
  - Google's announcement or help page on IP-based ads measurement and personalization (from August 2026).
  - `https://business.safety.google/adscustomerdataterms/` (Google Ads customer data terms).

- [ ] **Step 4: Implement** `supabase/functions/_shared/jurisdiction/vendor-terms.ts`. Replace the `ref` and `checked` values with what Step 3 confirmed.

```ts
// supabase/functions/_shared/jurisdiction/vendor-terms.ts
// Spec 2026-12-02 §7.4: the vendor-terms layer. Same Rule shape as the law pack plus kind/vendor/requirements.
// Customers cannot relax vendor terms (relaxable is always false; exceptions are never read for them).
// effectiveFrom is the day CortIQ recorded the terms unless a source names a later start. Every statement is a
// hypothesis until reviewed. CortIQ's technical defaults, not legal advice.
import type { Market, Pack, Purpose, Rule } from './types.ts';
import { MARKETS } from './types.ts';

export const VENDOR_TERMS_VERSION = '2026.12.03-1';
const EUCP = { title: 'Google EU user consent policy', ref: 'https://www.google.com/about/company/user-consent-policy/', checked: '2026-12-02' };
const EUCP_HELP = { title: 'Google Ads Help: EU user consent policy (EEA, UK and Switzerland)', ref: 'https://support.google.com/', checked: '2026-12-02' };
const IP_ADS = { title: 'Google: IP-based ads measurement and personalization (from August 2026)', ref: 'https://support.google.com/', checked: '2026-12-02' };
const CDT = { title: 'Google Ads Data Processing / customer data terms', ref: 'https://business.safety.google/adscustomerdataterms/', checked: '2026-12-02' };
const EEA_UK_CH: readonly Market[] = ['eu', 'uk', 'ch'];

const BASE = {
  version: 1, kind: 'vendor_terms' as const, vendor: 'google', status: 'draft' as const, law: null, relaxable: false,
  requiredLegalBasis: null, approval: null, effectiveFrom: '2026-12-02',
  // Vendor terms are not technique-scoped: they cover the most invasive technique.
  technique: { storage: 'persistent' as const, identifiers: 'cross_site' as const },
};

const RULES: Rule[] = [
  { ...BASE, id: 'google.eucp.personalization', markets: EEA_UK_CH, purposes: ['ad_personalization'], outcome: 'needs_opt_in',
    sources: [EUCP, EUCP_HELP],
    uncertainties: ['Google applies the policy to EEA, UK and Swiss end users; how it treats visitors outside these markets of an EU-established advertiser is not covered by the policy text.'],
    assessment: 'Hypothesis: under Google\'s EU user consent policy, personalised advertising for EEA, UK and Swiss end users needs consent, whatever the method (cookies, identifiers or IP address).' },
  { ...BASE, id: 'google.eucp.measurement', markets: EEA_UK_CH, purposes: ['ad_measurement'], outcome: 'allowed',
    sources: [EUCP, EUCP_HELP],
    uncertainties: ['"Where legally required" leaves the outcome to the law layer; this rule never decides on its own.'],
    assessment: 'Hypothesis: Google requires consent for ad measurement where the law requires it, so this layer adds no outcome of its own and the law layer decides.' },
  { ...BASE, id: 'google.consent_signals', markets: ['eu'], purposes: ['ad_measurement', 'ad_personalization'], outcome: 'allowed',
    requirements: [{ id: 'google.verified_consent_signals', text: 'For EEA traffic, the advertiser sends consent signals Google can use (Consent Mode or TCF).' }],
    sources: [EUCP_HELP],
    uncertainties: ['Google states it has no such expectation for UK or Swiss traffic; any CortIQ check there is a CortIQ recommendation, not a Google requirement.'],
    assessment: 'Hypothesis: for EEA traffic Google expects verified consent signals from the advertiser; a missing signal is a requirement gap under the vendor terms, not a legal finding.' },
  { ...BASE, id: 'google.ip_based_ads', markets: EEA_UK_CH, purposes: ['ad_measurement', 'ad_personalization'], methods: ['ip_address'],
    outcome: 'allowed', effectiveFrom: '2026-08-01', lawyerQuestions: ['L7'],
    requirements: [{ id: 'google.ip_use_disclosed', text: 'IP addresses received through Google tags are used for ads measurement and personalization; the notice and consent texts should cover that use.' }],
    sources: [IP_ADS],
    uncertainties: ['Exact rollout date per market not verified; 2026-08-01 is the start of the announced month.', 'Effect on rule packs and notices is lawyer question L7.'],
    assessment: 'Hypothesis: since Google began launching IP-based ads measurement and personalization, an IP address sent to Google through a tag serves both ad purposes; the outcome stays with the other layers until L7 is answered.' },
  { ...BASE, id: 'google.ec_terms', markets: [...MARKETS], purposes: ['ad_measurement'], methods: ['hashed_contact'], outcome: 'allowed',
    requirements: [
      { id: 'google.customer_data_terms', text: 'Google\'s customer data terms are accepted in the Google Ads account.' },
      { id: 'google.ec_notice', text: 'The privacy notice mentions sharing hashed contact data with Google for ad measurement.' },
    ],
    sources: [CDT],
    uncertainties: ['Whether the terms are accepted is visible only through the Google Ads API or the customer\'s declaration (spec §8.4).'],
    assessment: 'Hypothesis: sending hashed contact data (Enhanced Conversions) requires the advertiser to accept Google\'s customer data terms and to mention the sharing in its notice.' },
];

export const VENDOR_TERMS_PACK: Pack = { version: VENDOR_TERMS_VERSION, rules: RULES };

export interface Recommendation {
  id: string; vendor: string; markets: readonly Market[]; purposes: readonly Purpose[]; text: string; label: 'CortIQ recommendation';
}
export const RECOMMENDATIONS: readonly Recommendation[] = [
  { id: 'cortiq.google.consent_signals', vendor: 'google', markets: ['uk', 'ch'], purposes: ['ad_measurement', 'ad_personalization'],
    text: 'Send Consent Mode signals for UK and Swiss traffic as well. Google states it has no such expectation there.',
    label: 'CortIQ recommendation' },
];
```

Fill the two `https://support.google.com/` refs with the exact page URLs from Step 3. The snapshot test does not pin these URLs.

Create `supabase/functions/_shared/jurisdiction/layers.ts`:

```ts
// supabase/functions/_shared/jurisdiction/layers.ts
// Spec 2026-12-02 §7.4: law layer (decide()) + vendor-terms layer; the strictest outcome wins. Report only: no
// collector calls this, and runtime decide() is unchanged. CortIQ's technical defaults, not legal advice.
import { OUTCOME_RANK } from './types.ts';
import type { DecideInput, Decision, Market, Outcome, Pack, RuleRequirement, RuleStatus } from './types.ts';
import { decide } from './decide.ts';
import { usable } from './packs.ts';
import { RECOMMENDATIONS, VENDOR_TERMS_PACK } from './vendor-terms.ts';
import type { Recommendation } from './vendor-terms.ts';
import { termsOwnerFor } from '../vendor-signals.ts';

export interface LayerInput extends DecideInput { vendors?: readonly string[] } // tracking-vendors.ts ids
export interface VendorTermsHit {
  ruleId: string; vendor: string; market: Market; outcome: Outcome; status: RuleStatus; applies: boolean;
  requirements: readonly RuleRequirement[]; lawyerQuestions: readonly string[];
}
export interface RecommendationHit { id: string; vendor: string; market: Market; text: string; label: 'CortIQ recommendation' }
export interface LayeredDecision {
  law: Decision; vendorTerms: VendorTermsHit[]; recommendations: RecommendationHit[];
  result: Outcome; decidingLayer: 'law' | 'vendor_terms'; vendorTermsVersion: string;
}

export function decideLayers(input: LayerInput, terms: Pack = VENDOR_TERMS_PACK, recommendations: readonly Recommendation[] = RECOMMENDATIONS): LayeredDecision {
  const law = decide(input);
  const now = (input.now ?? new Date()).getTime();
  const owners = new Set((input.vendors ?? []).map(termsOwnerFor).filter((o): o is string => o !== null));
  const vendorTerms: VendorTermsHit[] = [];
  const recs: RecommendationHit[] = [];
  for (const market of law.markets) {
    for (const r of terms.rules) {
      if (r.kind !== 'vendor_terms' || !r.vendor || !owners.has(r.vendor)) continue;
      if (!r.markets.includes(market) || !r.purposes.includes(input.purpose)) continue;
      // Unknown method: a method-scoped vendor rule is shown (it can only add requirements or tighten).
      if (r.methods && input.method !== undefined && !r.methods.includes(input.method)) continue;
      if (Date.parse(r.effectiveFrom) > now) continue;
      vendorTerms.push({ ruleId: `${r.id}@${r.version}`, vendor: r.vendor, market, outcome: r.outcome, status: r.status,
        applies: usable(r, !!input.testSite), requirements: r.requirements ?? [], lawyerQuestions: r.lawyerQuestions ?? [] });
    }
    for (const c of recommendations) {
      if (owners.has(c.vendor) && c.markets.includes(market) && c.purposes.includes(input.purpose)) {
        recs.push({ id: c.id, vendor: c.vendor, market, text: c.text, label: c.label });
      }
    }
  }
  let result: Outcome = law.outcome;
  let decidingLayer: LayeredDecision['decidingLayer'] = 'law';
  for (const h of vendorTerms) {
    if (h.applies && OUTCOME_RANK[h.outcome] > OUTCOME_RANK[result]) { result = h.outcome; decidingLayer = 'vendor_terms'; }
  }
  return { law, vendorTerms, recommendations: recs, result, decidingLayer, vendorTermsVersion: terms.version };
}
```

Add to `index.ts`:

```ts
export * from './methods.ts';
export * from './vendor-terms.ts';
export * from './layers.ts';
```

- [ ] **Step 5: Run the tests and confirm they pass**

Run: `node --test tests/foundation/jurisdiction-vendor-terms.test.mjs tests/foundation/jurisdiction-*.test.mjs`
Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/jurisdiction/vendor-terms.ts supabase/functions/_shared/jurisdiction/layers.ts supabase/functions/_shared/jurisdiction/index.ts tests/foundation/jurisdiction-vendor-terms.test.mjs
git commit -m "feat(jurisdiction): vendor-terms layer with five Google draft rules + decideLayers (AC8)"
```

---

### Task 5: Preconditions and room (AC24)

**Files:**
- Create: `supabase/functions/_shared/jurisdiction/preconditions.ts`
- Modify: `supabase/functions/_shared/jurisdiction/index.ts`
- Test: `tests/foundation/jurisdiction-preconditions.test.mjs`

**Interfaces:**
- Consumes:
  - `Rule`, `Market`, `Purpose`, `Technique`, `Answer`, `PRODUCTION_STATUSES` and `OUTCOME_RANK` (types.ts);
  - `BASELINE` and `SHARING_PURPOSES` (baseline.ts);
  - `Method` (methods.ts);
  - `PACK` (packs.ts) and `VENDOR_TERMS_PACK` (vendor-terms.ts).
- Produces:
  - `ASSESSMENT_KINDS` (`'lia' | 'dpia' | 'tia'`) and `AUTHOR_KINDS` (`'customer' | 'customer_counsel' | 'cortiq_counsel' | 'ai_agent'`), with types `AssessmentKind` and `AuthorKind`;
  - `parsePrecondition(s: string): ParsedPrecondition | null`;
  - `interface Assessment { kind; author; purposes; methods: readonly Method[] | 'all'; markets; validUntil: string; documentRef: string }`;
  - `interface DatedState { state: 'met' | 'unmet' | 'not_verified'; observedAt: string }`;
  - `interface PreconditionFacts { profile; assessments; notices; optOutChannel; gpcHonoured; vendorTermsStricter: boolean | null; coverage }`;
  - `STALE_AFTER_DAYS = 35`;
  - `interface Missing { precondition: string; why: 'unmet' | 'not_verified' | 'insufficient_coverage' | 'stale' | 'unknown_precondition' }`;
  - `type Room = { status: 'opportunity'; floors: string[] } | { status: 'possible_room'; missing: Missing[]; floors: string[] } | { status: 'no_room'; reason: 'not_looser' | 'tighten' | 'floor.eu_cross_site' }`;
  - `assessRoom(input: RoomInput): Room`, where `RoomInput = { rule; market; purpose; method?; technique; tighten?: string; facts; now?: Date }`;
  - `roomLabel(room: Room): string`.

- [ ] **Step 1: Write the failing test** in `tests/foundation/jurisdiction-preconditions.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePrecondition, assessRoom, roomLabel, STALE_AFTER_DAYS } from '../../supabase/functions/_shared/jurisdiction/preconditions.ts';
import { PACK } from '../../supabase/functions/_shared/jurisdiction/packs.ts';
import { VENDOR_TERMS_PACK } from '../../supabase/functions/_shared/jurisdiction/vendor-terms.ts';

const NOW = new Date('2026-12-03T12:00:00Z');
const FRESH = '2026-12-01T00:00:00Z';
const rule = (over) => ({
  id: 'us_ca.statistics.notice', version: 1, markets: ['us_ca'], purposes: ['statistics'], technique: { storage: 'persistent', identifiers: 'session' },
  outcome: 'allowed_unless_opt_out', status: 'approved_internal', law: 'us_ccpa', relaxable: false, requiredLegalBasis: null,
  sources: [{ title: 't', ref: 'r', checked: '2026-12-03' }], uncertainties: ['u'], assessment: 'Hypothesis: test.', effectiveFrom: '2026-01-01',
  approval: { approvedBy: 'x', approvedAt: '2026-12-01', reviewDue: '2027-02-01' },
  preconditions: ['profile:us_ccpa=yes', 'assessment:lia', 'notice:right.opt_out', 'opt_out_channel', 'gpc_honoured', 'vendor_terms_allow', 'coverage_sufficient'],
  ...over,
});
const lia = (over) => ({ kind: 'lia', author: 'customer_counsel', purposes: ['statistics'], methods: 'all', markets: ['us_ca'], validUntil: '2027-06-01', documentRef: 'LIA-1', ...over });
const facts = (over) => ({
  profile: { us_ccpa: 'yes' }, assessments: [lia({})],
  notices: { 'right.opt_out': { mentioned: true, documentComplete: true, observedAt: FRESH } },
  optOutChannel: { statistics: { state: 'met', observedAt: FRESH } }, gpcHonoured: { statistics: { state: 'met', observedAt: FRESH } },
  vendorTermsStricter: false, coverage: { us_ca: 'sufficient' }, ...over,
});
const room = (over = {}, f = {}) => assessRoom({ rule: rule(over.rule ?? {}), market: 'us_ca', purpose: 'statistics',
  technique: { storage: 'persistent', identifiers: 'session' }, facts: facts(f), now: NOW, ...over.input });
const why = (r) => r.missing.map((m) => `${m.precondition}:${m.why}`);

test('catalogue parser: the seven forms, nothing else', () => {
  assert.deepEqual(parsePrecondition('profile:us_ccpa=no'), { kind: 'profile', law: 'us_ccpa', answer: 'no' });
  assert.deepEqual(parsePrecondition('assessment:dpia'), { kind: 'assessment', assessment: 'dpia' });
  assert.deepEqual(parsePrecondition('notice:recipient.google'), { kind: 'notice', concept: 'recipient.google' });
  for (const k of ['opt_out_channel', 'gpc_honoured', 'vendor_terms_allow', 'coverage_sufficient']) assert.deepEqual(parsePrecondition(k), { kind: k });
  for (const bad of ['assessment:ai_review', 'profile:us_ccpa=maybe', 'notice:', 'notice:purpose.*', 'opt_out', '']) assert.equal(parsePrecondition(bad), null, bad);
});

test('every precondition in the packs parses', () => {
  for (const r of [...PACK.rules, ...VENDOR_TERMS_PACK.rules]) for (const p of r.preconditions ?? []) assert.ok(parsePrecondition(p), `${r.id}: ${p}`);
});

test('AC24: all preconditions met by fresh facts on an approved rule → opportunity', () => {
  const r = room();
  assert.equal(r.status, 'opportunity');
  assert.match(roomLabel(r), /^Opportunity/);
});

test('AC24: one unmet precondition → possible room with what is missing', () => {
  const r = room({}, { optOutChannel: { statistics: { state: 'unmet', observedAt: FRESH } } });
  assert.equal(r.status, 'possible_room');
  assert.deepEqual(why(r), ['opt_out_channel:unmet']);
  assert.equal(roomLabel(r), 'Possible room — missing: opt_out_channel (unmet)');
});

test('AC24: ai_agent assessment never meets assessment:*', () => {
  const r = room({}, { assessments: [lia({ author: 'ai_agent' })] });
  assert.deepEqual(why(r), ['assessment:lia:unmet']);
});

test('Review focus 4: expired, other market, other method or wrong kind never meets assessment:*', () => {
  assert.deepEqual(why(room({}, { assessments: [lia({ validUntil: '2026-12-01' })] })), ['assessment:lia:stale']);
  assert.deepEqual(why(room({}, { assessments: [lia({ markets: ['eu'] })] })), ['assessment:lia:unmet']);
  assert.deepEqual(why(room({}, { assessments: [lia({ kind: 'dpia' })] })), ['assessment:lia:unmet']);
  const scoped = lia({ methods: ['cookie_or_storage'] });
  assert.deepEqual(why(room({ input: { method: 'ip_address' } }, { assessments: [scoped] })), ['assessment:lia:unmet']);
  assert.deepEqual(why(room({}, { assessments: [scoped] })), ['assessment:lia:unmet'], 'unknown method needs an all-methods assessment');
  assert.equal(room({ input: { method: 'cookie_or_storage' } }, { assessments: [scoped] }).status, 'opportunity');
});

test('not_verified, stale, insufficient coverage and incomplete documents are kept apart', () => {
  const old = new Date(NOW.getTime() - (STALE_AFTER_DAYS + 1) * 86400e3).toISOString();
  const r = room({}, {
    profile: { us_ccpa: 'dont_know' }, notices: { 'right.opt_out': { mentioned: true, documentComplete: false, observedAt: FRESH } },
    optOutChannel: {}, gpcHonoured: { statistics: { state: 'met', observedAt: old } }, vendorTermsStricter: null, coverage: { us_ca: 'partial' },
  });
  assert.deepEqual(why(r), ['profile:us_ccpa=yes:not_verified', 'notice:right.opt_out:not_verified', 'opt_out_channel:not_verified',
    'gpc_honoured:stale', 'vendor_terms_allow:not_verified', 'coverage_sufficient:insufficient_coverage']);
  assert.deepEqual(why(room({}, { vendorTermsStricter: true, coverage: { us_ca: 'not_measured' } })),
    ['vendor_terms_allow:unmet', 'coverage_sufficient:not_verified']);
});

test('draft rule is never an opportunity; unknown precondition fails closed', () => {
  assert.deepEqual(why(room({ rule: { status: 'draft', approval: null } })), ['rule_approved:unmet']);
  assert.deepEqual(why(room({ rule: { preconditions: ['magic'] } })), ['magic:unknown_precondition']);
});

test('AC24: tighten and hard floor always win; a rule no looser than baseline is no room', () => {
  assert.deepEqual(room({ input: { tighten: 'off' } }), { status: 'no_room', reason: 'tighten' });
  assert.deepEqual(room({ input: { tighten: 'opt_in' } }), { status: 'no_room', reason: 'tighten' });
  const eu = assessRoom({ rule: rule({ markets: ['eu'] }), market: 'eu', purpose: 'statistics', technique: { storage: 'persistent', identifiers: 'cross_site' }, facts: facts({}), now: NOW });
  assert.deepEqual(eu, { status: 'no_room', reason: 'floor.eu_cross_site' });
  assert.deepEqual(room({ rule: { outcome: 'needs_opt_in' } }), { status: 'no_room', reason: 'not_looser' });
});

test('sharing purposes carry the GPC floor as a standing constraint', () => {
  const r = assessRoom({ rule: rule({ purposes: ['attribution'] }), market: 'us_ca', purpose: 'attribution', technique: { storage: 'persistent', identifiers: 'session' },
    facts: facts({ optOutChannel: { attribution: { state: 'met', observedAt: FRESH } }, gpcHonoured: { attribution: { state: 'met', observedAt: FRESH } },
      assessments: [lia({ purposes: ['attribution'] })] }), now: NOW });
  assert.equal(r.status, 'opportunity');
  assert.deepEqual(r.floors, ['floor.gpc_sharing']);
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `node --test tests/foundation/jurisdiction-preconditions.test.mjs`
Expected: FAIL with ERR_MODULE_NOT_FOUND.

- [ ] **Step 3: Implement** `supabase/functions/_shared/jurisdiction/preconditions.ts`

```ts
// supabase/functions/_shared/jurisdiction/preconditions.ts
// Spec 2026-12-02 §7.7: an approved rule is not automatically room. Report only: runtime decide() never reads this
// and nothing is relaxed. Opportunity = approved rule + every precondition met by current facts. Hard floors and the
// customer's tighten settings always win. CortIQ's technical defaults, not legal advice.
import { OUTCOME_RANK, PRODUCTION_STATUSES } from './types.ts';
import type { Answer, Market, Purpose, Rule, Technique } from './types.ts';
import type { Method } from './methods.ts';
import { BASELINE, SHARING_PURPOSES } from './baseline.ts';

export const ASSESSMENT_KINDS = ['lia', 'dpia', 'tia'] as const;
export type AssessmentKind = typeof ASSESSMENT_KINDS[number];
export const AUTHOR_KINDS = ['customer', 'customer_counsel', 'cortiq_counsel', 'ai_agent'] as const;
export type AuthorKind = typeof AUTHOR_KINDS[number];

export type ParsedPrecondition =
  | { kind: 'profile'; law: string; answer: Answer }
  | { kind: 'assessment'; assessment: AssessmentKind }
  | { kind: 'notice'; concept: string }
  | { kind: 'opt_out_channel' } | { kind: 'gpc_honoured' } | { kind: 'vendor_terms_allow' } | { kind: 'coverage_sufficient' };

const SIMPLE = ['opt_out_channel', 'gpc_honoured', 'vendor_terms_allow', 'coverage_sufficient'] as const;

export function parsePrecondition(s: string): ParsedPrecondition | null {
  let m = /^profile:([a-z0-9_]+)=(yes|no|dont_know)$/.exec(s);
  if (m) return { kind: 'profile', law: m[1], answer: m[2] as Answer };
  m = /^assessment:([a-z]+)$/.exec(s);
  if (m) return (ASSESSMENT_KINDS as readonly string[]).includes(m[1]) ? { kind: 'assessment', assessment: m[1] as AssessmentKind } : null;
  // A notice precondition names one exact concept (no wildcard): it is checked against one policy-comparison result.
  m = /^notice:([a-z_]+(?:\.[a-z0-9_]+)+)$/.exec(s);
  if (m) return { kind: 'notice', concept: m[1] };
  const simple = SIMPLE.find((k) => k === s);
  return simple ? { kind: simple } : null;
}

export interface Assessment {
  kind: AssessmentKind; author: AuthorKind; purposes: readonly Purpose[]; methods: readonly Method[] | 'all';
  markets: readonly Market[]; validUntil: string; documentRef: string;
}
export interface DatedState { state: 'met' | 'unmet' | 'not_verified'; observedAt: string }
export interface PreconditionFacts {
  profile: Record<string, Answer>;
  assessments: readonly Assessment[];
  notices: Record<string, { mentioned: boolean; documentComplete: boolean; observedAt: string }>;
  optOutChannel: Partial<Record<Purpose, DatedState>>;
  gpcHonoured: Partial<Record<Purpose, DatedState>>;
  vendorTermsStricter: boolean | null; // from decideLayers(): decidingLayer === 'vendor_terms'; null = not evaluated
  coverage: Partial<Record<Market, 'sufficient' | 'partial' | 'insufficient' | 'not_measured'>>;
}
// Spec §4.5: observed and configured facts are stale after 35 days without a comparable run or re-read.
export const STALE_AFTER_DAYS = 35;

export interface Missing { precondition: string; why: 'unmet' | 'not_verified' | 'insufficient_coverage' | 'stale' | 'unknown_precondition' }
export type Room =
  | { status: 'opportunity'; floors: string[] }
  | { status: 'possible_room'; missing: Missing[]; floors: string[] }
  | { status: 'no_room'; reason: 'not_looser' | 'tighten' | 'floor.eu_cross_site' };
export interface RoomInput {
  rule: Rule; market: Market; purpose: Purpose; method?: Method; technique: Technique; tighten?: string;
  facts: PreconditionFacts; now?: Date;
}

type Check = Missing['why'] | 'met';

function dated(s: DatedState | undefined, now: number): Check {
  if (!s) return 'not_verified';
  const at = Date.parse(s.observedAt);
  if (!Number.isFinite(at) || now - at > STALE_AFTER_DAYS * 86400e3) return 'stale';
  return s.state;
}

function check(p: ParsedPrecondition, input: RoomInput, now: number): Check {
  const f = input.facts;
  switch (p.kind) {
    case 'profile': {
      const a = f.profile[p.law];
      if (a === p.answer) return 'met';
      return a === undefined || a === 'dont_know' ? 'not_verified' : 'unmet';
    }
    case 'assessment': {
      const covering = f.assessments.filter((a) => a.kind === p.assessment && a.author !== 'ai_agent'
        && a.purposes.includes(input.purpose) && a.markets.includes(input.market)
        && (a.methods === 'all' || (input.method !== undefined && a.methods.includes(input.method))));
      if (covering.some((a) => Date.parse(a.validUntil) > now)) return 'met';
      return covering.length ? 'stale' : 'unmet';
    }
    case 'notice': {
      const n = f.notices[p.concept];
      if (!n) return 'not_verified';
      const at = Date.parse(n.observedAt);
      if (!Number.isFinite(at) || now - at > STALE_AFTER_DAYS * 86400e3) return 'stale';
      if (!n.documentComplete) return 'not_verified';
      return n.mentioned ? 'met' : 'unmet';
    }
    case 'opt_out_channel': return dated(f.optOutChannel[input.purpose], now);
    case 'gpc_honoured': return dated(f.gpcHonoured[input.purpose], now);
    case 'vendor_terms_allow': return f.vendorTermsStricter === null ? 'not_verified' : f.vendorTermsStricter ? 'unmet' : 'met';
    case 'coverage_sufficient': {
      const c = f.coverage[input.market];
      if (c === 'sufficient') return 'met';
      return c === undefined || c === 'not_measured' ? 'not_verified' : 'insufficient_coverage';
    }
  }
}

export function assessRoom(input: RoomInput): Room {
  const { rule, market, purpose } = input;
  const now = (input.now ?? new Date()).getTime();
  if (OUTCOME_RANK[rule.outcome] >= OUTCOME_RANK[BASELINE[purpose]]) return { status: 'no_room', reason: 'not_looser' };
  if (input.tighten === 'off' || (input.tighten === 'opt_in' && OUTCOME_RANK[rule.outcome] < OUTCOME_RANK.needs_opt_in)) {
    return { status: 'no_room', reason: 'tighten' };
  }
  if (market === 'eu' && input.technique.identifiers === 'cross_site' && OUTCOME_RANK[rule.outcome] < OUTCOME_RANK.needs_opt_in) {
    return { status: 'no_room', reason: 'floor.eu_cross_site' };
  }
  const floors = SHARING_PURPOSES.has(purpose) ? ['floor.gpc_sharing'] : [];
  const missing: Missing[] = [];
  if (!PRODUCTION_STATUSES.includes(rule.status)) missing.push({ precondition: 'rule_approved', why: 'unmet' });
  for (const raw of rule.preconditions ?? []) {
    const p = parsePrecondition(raw);
    const result: Check = p ? check(p, input, now) : 'unknown_precondition';
    if (result !== 'met') missing.push({ precondition: raw, why: result });
  }
  return missing.length ? { status: 'possible_room', missing, floors } : { status: 'opportunity', floors };
}

export function roomLabel(room: Room): string {
  if (room.status === 'no_room') return `No room (${room.reason})`;
  if (room.status === 'opportunity') return 'Opportunity: every precondition is met by current facts';
  return `Possible room — missing: ${room.missing.map((m) => `${m.precondition} (${m.why.replace(/_/g, ' ')})`).join(', ')}`;
}
```

The `opportunity` and `possible_room` wording is provisional. Lawyer question L3 decides the final copy before PR 5 shows it to customers. Put this comment above `roomLabel`: `// Wording is provisional until lawyer question L3 (spec §12); PR 5 owns the customer-facing copy.`

Add `export * from './preconditions.ts';` to `index.ts`.

- [ ] **Step 4: Run the test and confirm it passes**

Run: `node --test tests/foundation/jurisdiction-preconditions.test.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/jurisdiction/preconditions.ts supabase/functions/_shared/jurisdiction/index.ts tests/foundation/jurisdiction-preconditions.test.mjs
git commit -m "feat(jurisdiction): preconditions catalogue + assessRoom, report only (AC24)"
```

---

### Task 6: Information-requirements catalogue (AC23)

**Files:**
- Create: `supabase/functions/_shared/jurisdiction/information-requirements.ts`
- Modify: `supabase/functions/_shared/jurisdiction/index.ts`
- Test: `tests/foundation/jurisdiction-info-requirements.test.mjs`

**Interfaces:**
- Consumes: `Market`, `RuleStatus`, `RuleSource`, `Answer`, `MARKETS`, `RULE_STATUSES` and `PRODUCTION_STATUSES` (types.ts).
- Produces:
  - `INFO_REQUIREMENTS_VERSION`;
  - `type Condition = 'has_dpo' | 'legitimate_interest' | 'third_country_transfer' | 'consent_basis' | 'automated_decisions'`;
  - `interface InfoRequirement { id; markets; law: string | null; document: 'privacy' | 'cookie'; element: string; appliesWhen: 'collected_from_subject' | 'not_from_subject'; condition: Condition | null; concepts: readonly string[]; sources: readonly RuleSource[]; status: RuleStatus; uncertainties: readonly string[] }`;
  - `INFORMATION_REQUIREMENTS: readonly InfoRequirement[]`;
  - `validateCatalogue(entries): string[]`;
  - `interface SiteProcessing { markets: readonly Market[]; notFromSubject: boolean; appliesLaws?: Record<string, Answer>; conditions: Partial<Record<Condition, { value: boolean; fact: string }>> }`;
  - `interface SelectedRequirement { entry: InfoRequirement; state: 'applies' | 'not_applicable' | 'not_verified'; citedFact: string | null; label: 'draft requirement list' | null }`;
  - `selectRequirements(site, entries?): SelectedRequirement[]`;
  - `requiredConcepts(entries?): string[]`. PR 2's `policy-terms.ts` test must cover every value it returns.

- [ ] **Step 1: Write the failing test** in `tests/foundation/jurisdiction-info-requirements.test.mjs`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { INFORMATION_REQUIREMENTS, validateCatalogue, selectRequirements, requiredConcepts } from '../../supabase/functions/_shared/jurisdiction/information-requirements.ts';

const BANNED = [/no consent needed/i, /\bcompliant\b/i, /no banner needed/i];
const byId = (rows) => Object.fromEntries(rows.map((r) => [r.entry.id, r]));

test('AC23: catalogue validates (unique ids, markets, statuses, concept syntax, sources, uncertainties)', () => {
  assert.deepEqual(validateCatalogue(INFORMATION_REQUIREMENTS), []);
  for (const re of BANNED) assert.doesNotMatch(JSON.stringify(INFORMATION_REQUIREMENTS), re);
});

test('validateCatalogue catches each defect', () => {
  const e = INFORMATION_REQUIREMENTS[0];
  assert.match(validateCatalogue([e, e]).join(), /duplicate id/);
  assert.match(validateCatalogue([{ ...e, markets: ['mars'] }]).join(), /market/);
  assert.match(validateCatalogue([{ ...e, status: 'approved' }]).join(), /status/);
  assert.match(validateCatalogue([{ ...e, concepts: ['Purpose'] }]).join(), /concept/);
  assert.match(validateCatalogue([{ ...e, sources: [] }]).join(), /source/);
  assert.match(validateCatalogue([{ ...e, uncertainties: [] }]).join(), /uncertaint/);
});

test('MVP fill: GDPR art. 13(1)-(2) and 14(1)-(2) for eu, same elements for uk; drafts for ch, us_ca, ca_qc, br', () => {
  const ids = new Set(INFORMATION_REQUIREMENTS.map((e) => e.id));
  for (const a of ['13.1.a', '13.1.b', '13.1.c', '13.1.d', '13.1.e', '13.1.f', '13.2.a', '13.2.b', '13.2.c', '13.2.d', '13.2.e', '13.2.f',
    '14.1.a', '14.1.b', '14.1.c', '14.1.d', '14.1.e', '14.1.f', '14.2.a', '14.2.b', '14.2.c', '14.2.d', '14.2.e', '14.2.f', '14.2.g']) {
    assert.ok(ids.has(`eu.gdpr.${a}`), `eu ${a}`);
    assert.ok(ids.has(`uk.ukgdpr.${a}`), `uk ${a}`);
  }
  for (const m of ['ch', 'us_ca', 'ca_qc', 'br']) assert.ok(INFORMATION_REQUIREMENTS.some((e) => e.markets.includes(m)), m);
  assert.equal(INFORMATION_REQUIREMENTS.find((e) => e.id === 'eu.gdpr.13.1.c').element, 'purposes_and_legal_basis');
  assert.deepEqual(INFORMATION_REQUIREMENTS.find((e) => e.id === 'eu.gdpr.13.1.c').concepts, ['purpose.*', 'legal_basis.*']);
});

test('AC23: art. 14 entries only when the site declares data not from the visitor; market selection', () => {
  const base = { markets: ['eu'], notFromSubject: false, conditions: {} };
  const only13 = selectRequirements(base);
  assert.ok(only13.length > 0 && only13.every((r) => r.entry.markets.includes('eu') && r.entry.appliesWhen === 'collected_from_subject'));
  const with14 = selectRequirements({ ...base, notFromSubject: true });
  assert.ok(with14.some((r) => r.entry.id === 'eu.gdpr.14.2.f'));
  assert.ok(!selectRequirements({ ...base, markets: ['us_other'] }).length);
  assert.ok(selectRequirements({ ...base, markets: ['uk'] }).every((r) => r.entry.id.startsWith('uk.')));
});

test('conditions: true → applies with fact, false → not_applicable with fact, unknown → not_verified (never not_applicable without a fact)', () => {
  const rows = byId(selectRequirements({ markets: ['eu'], notFromSubject: false,
    conditions: { has_dpo: { value: false, fact: 'fact:dpo-none' }, legitimate_interest: { value: true, fact: 'fact:li' } } }));
  assert.deepEqual([rows['eu.gdpr.13.1.b'].state, rows['eu.gdpr.13.1.b'].citedFact], ['not_applicable', 'fact:dpo-none']);
  assert.deepEqual([rows['eu.gdpr.13.1.d'].state, rows['eu.gdpr.13.1.d'].citedFact], ['applies', 'fact:li']);
  assert.deepEqual([rows['eu.gdpr.13.1.f'].state, rows['eu.gdpr.13.1.f'].citedFact], ['not_verified', null]);
  assert.deepEqual([rows['eu.gdpr.13.1.c'].state, rows['eu.gdpr.13.1.c'].citedFact], ['applies', null]);
  for (const r of Object.values(rows)) if (r.state === 'not_applicable') assert.ok(r.citedFact);
});

test('law-scoped entries: CCPA answered no → not_applicable citing the profile answer', () => {
  const rows = selectRequirements({ markets: ['us_ca'], notFromSubject: false, appliesLaws: { us_ccpa: 'no' }, conditions: {} });
  assert.ok(rows.length && rows.every((r) => r.state === 'not_applicable' && r.citedFact === 'profile:us_ccpa=no'));
  const unknown = selectRequirements({ markets: ['us_ca'], notFromSubject: false, conditions: {} });
  assert.ok(unknown.every((r) => r.state === 'applies'));
});

test('AC23: every element below approved_internal shows "draft requirement list"; no policy text is generated', () => {
  for (const r of selectRequirements({ markets: ['eu', 'uk', 'ch', 'us_ca', 'ca_qc', 'br'], notFromSubject: true, conditions: {} })) {
    assert.equal(r.label, 'draft requirement list', r.entry.id);
    assert.ok(!('text' in r.entry), 'catalogue holds requirements, not policy text');
  }
});

test('requiredConcepts: sorted, unique, the hand-off list for policy-terms.ts (PR 2)', () => {
  const c = requiredConcepts();
  assert.deepEqual(c, [...new Set(c)].sort());
  for (const x of ['purpose.*', 'legal_basis.*', 'controller.identity', 'right.complaint', 'source.*']) assert.ok(c.includes(x), x);
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `node --test tests/foundation/jurisdiction-info-requirements.test.mjs`
Expected: FAIL with ERR_MODULE_NOT_FOUND.

- [ ] **Step 3: Verify the sources.** Use WebFetch on each official text, check the article and element mapping below, and set `checked` to the fetch day. If an element differs, fix it. If a text cannot be reached, keep the entry with an extra uncertainty.
  - GDPR: `https://eur-lex.europa.eu/eli/reg/2016/679/oj` (art. 13 and 14).
  - UK GDPR: `https://www.legislation.gov.uk/eur/2016/679/contents`. Also check the Data (Use and Access) Act 2025 amendments to art. 13–14.
  - revFADP (SR 235.1): `https://www.fedlex.admin.ch/eli/cc/2022/491/en` (art. 19).
  - CCPA: Cal. Civ. Code §1798.100, `https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=CIV&sectionNum=1798.100`.
  - Québec, Act respecting the protection of personal information in the private sector (P-39.1) s. 8: `https://www.legisquebec.gouv.qc.ca/en/document/cs/P-39.1`.
  - LGPD (Lei 13.709/2018) art. 9: `https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm`.

- [ ] **Step 4: Implement** `supabase/functions/_shared/jurisdiction/information-requirements.ts`

```ts
// supabase/functions/_shared/jurisdiction/information-requirements.ts
// Spec 2026-12-02 §7.6: which information a privacy notice must contain, per market. Prepared for the policy
// comparison (§5.4, third level) only; nothing generates policy text from it. Same status ladder and sources /
// uncertainties as the law pack; below approved_internal every element is shown as a draft requirement list.
// Lawyer question L11 covers the catalogue. CortIQ's technical defaults, not legal advice.
import { MARKETS, PRODUCTION_STATUSES, RULE_STATUSES } from './types.ts';
import type { Answer, Market, RuleSource, RuleStatus } from './types.ts';

export const INFO_REQUIREMENTS_VERSION = '2026.12.03-1';
export type Condition = 'has_dpo' | 'legitimate_interest' | 'third_country_transfer' | 'consent_basis' | 'automated_decisions';
export interface InfoRequirement {
  id: string; markets: readonly Market[]; law: string | null; document: 'privacy' | 'cookie'; element: string;
  appliesWhen: 'collected_from_subject' | 'not_from_subject'; condition: Condition | null;
  concepts: readonly string[]; // term ids in policy-terms.ts (PR 2); 'ns.*' = any term in the namespace
  sources: readonly RuleSource[]; status: RuleStatus; uncertainties: readonly string[];
}

const GDPR: RuleSource = { title: 'Regulation (EU) 2016/679 (GDPR) art. 13 and 14', ref: 'CELEX:32016R0679', checked: '2026-12-03' };
const UK_GDPR: RuleSource = { title: 'UK GDPR art. 13 and 14', ref: 'https://www.legislation.gov.uk/eur/2016/679/contents', checked: '2026-12-03' };
const RIGHTS = ['right.access', 'right.rectification', 'right.erasure', 'right.restriction', 'right.objection', 'right.portability'];

// [art. 13 ref, art. 14 ref, element, concepts, condition]
type Row = [string | null, string | null, string, string[], Condition | null];
const ROWS: Row[] = [
  ['13.1.a', '14.1.a', 'controller_identity', ['controller.identity', 'controller.contact'], null],
  ['13.1.b', '14.1.b', 'dpo_contact', ['dpo.contact'], 'has_dpo'],
  ['13.1.c', '14.1.c', 'purposes_and_legal_basis', ['purpose.*', 'legal_basis.*'], null],
  [null, '14.1.d', 'data_categories', ['data_category.*'], null],
  ['13.1.d', '14.2.b', 'legitimate_interests', ['legitimate_interest.*'], 'legitimate_interest'],
  ['13.1.e', '14.1.e', 'recipients', ['recipient.*'], null],
  ['13.1.f', '14.1.f', 'third_country_transfers', ['transfer.*'], 'third_country_transfer'],
  ['13.2.a', '14.2.a', 'retention', ['retention.*'], null],
  ['13.2.b', '14.2.c', 'data_subject_rights', RIGHTS, null],
  ['13.2.c', '14.2.d', 'withdraw_consent', ['right.withdraw_consent'], 'consent_basis'],
  ['13.2.d', '14.2.e', 'complaint', ['right.complaint'], null],
  ['13.2.e', null, 'provision_requirement', ['provision.requirement'], null],
  [null, '14.2.f', 'source', ['source.*'], null],
  ['13.2.f', '14.2.g', 'automated_decisions', ['automated_decision.*'], 'automated_decisions'],
];

function gdprFamily(prefix: string, market: Market, source: RuleSource, uncertainty: string): InfoRequirement[] {
  const out: InfoRequirement[] = [];
  for (const [a13, a14, element, concepts, condition] of ROWS) {
    for (const [art, appliesWhen] of [[a13, 'collected_from_subject'], [a14, 'not_from_subject']] as const) {
      if (!art) continue;
      out.push({ id: `${prefix}.${art}`, markets: [market], law: null, document: 'privacy', element, appliesWhen, condition,
        concepts, sources: [source], status: 'draft', uncertainties: [uncertainty] });
    }
  }
  return out;
}

const DRAFTS: InfoRequirement[] = [
  { id: 'ch.fadp.19.2', markets: ['ch'], law: null, document: 'privacy', element: 'notice_at_collection', appliesWhen: 'collected_from_subject',
    condition: null, concepts: ['controller.identity', 'controller.contact', 'purpose.*', 'recipient.*'],
    sources: [{ title: 'Federal Act on Data Protection (revFADP, SR 235.1) art. 19(2)', ref: 'https://www.fedlex.admin.ch/eli/cc/2022/491/en', checked: '2026-12-03' }],
    status: 'draft', uncertainties: ['Draft from the statute text; exceptions in art. 20 revFADP not modelled.'] },
  { id: 'ch.fadp.19.3', markets: ['ch'], law: null, document: 'privacy', element: 'data_categories', appliesWhen: 'not_from_subject',
    condition: null, concepts: ['data_category.*'],
    sources: [{ title: 'Federal Act on Data Protection (revFADP, SR 235.1) art. 19(3)', ref: 'https://www.fedlex.admin.ch/eli/cc/2022/491/en', checked: '2026-12-03' }],
    status: 'draft', uncertainties: ['Draft from the statute text.'] },
  { id: 'ch.fadp.19.4', markets: ['ch'], law: null, document: 'privacy', element: 'third_country_transfers', appliesWhen: 'collected_from_subject',
    condition: 'third_country_transfer', concepts: ['transfer.*'],
    sources: [{ title: 'Federal Act on Data Protection (revFADP, SR 235.1) art. 19(4)', ref: 'https://www.fedlex.admin.ch/eli/cc/2022/491/en', checked: '2026-12-03' }],
    status: 'draft', uncertainties: ['Draft from the statute text.'] },
  { id: 'us_ca.ccpa.1798_100.a', markets: ['us_ca'], law: 'us_ccpa', document: 'privacy', element: 'notice_at_collection',
    appliesWhen: 'collected_from_subject', condition: null,
    concepts: ['data_category.*', 'purpose.*', 'sale_or_share.*', 'retention.*'],
    sources: [{ title: 'Cal. Civ. Code §1798.100(a) (CCPA notice at collection)', ref: 'https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=CIV&sectionNum=1798.100', checked: '2026-12-03' }],
    status: 'draft', uncertainties: ['CCPA regulations (11 CCR §7012) add format and content details not modelled here.', 'Applies only when the business meets the CCPA thresholds (profile question us_ccpa).'] },
  { id: 'ca_qc.p39_1.s8', markets: ['ca_qc'], law: null, document: 'privacy', element: 'notice_at_collection', appliesWhen: 'collected_from_subject',
    condition: null, concepts: ['purpose.*', 'collection_means.*', 'right.access', 'right.rectification', 'right.withdraw_consent', 'recipient.*', 'transfer.*'],
    sources: [{ title: 'Act respecting the protection of personal information in the private sector (CQLR c P-39.1) s. 8 (Law 25)', ref: 'https://www.legisquebec.gouv.qc.ca/en/document/cs/P-39.1', checked: '2026-12-03' }],
    status: 'draft', uncertainties: ['Draft from the statute text; s. 8.1 (technology that identifies, locates or profiles) not modelled.'] },
  { id: 'br.lgpd.9', markets: ['br'], law: null, document: 'privacy', element: 'notice_at_collection', appliesWhen: 'collected_from_subject',
    condition: null, concepts: ['purpose.*', 'retention.*', 'controller.identity', 'controller.contact', 'recipient.*', 'right.*'],
    sources: [{ title: 'Lei nº 13.709/2018 (LGPD) art. 9', ref: 'https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm', checked: '2026-12-03' }],
    status: 'draft', uncertainties: ['Draft from the statute text; ANPD guidance not reviewed.'] },
];

export const INFORMATION_REQUIREMENTS: readonly InfoRequirement[] = [
  ...gdprFamily('eu.gdpr', 'eu', GDPR, 'Conditions ("where applicable") are modelled as facts; art. 13(4) and 14(5) exceptions are not modelled.'),
  ...gdprFamily('uk.ukgdpr', 'uk', UK_GDPR, 'Data (Use and Access) Act 2025 amendments to UK GDPR art. 13-14 not yet reflected; verify before review.'),
  ...DRAFTS,
];

const CONCEPT = /^[a-z_]+\.(?:[a-z0-9_]+|\*)$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function validateCatalogue(entries: readonly InfoRequirement[]): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (seen.has(e.id)) errors.push(`${e.id}: duplicate id`);
    seen.add(e.id);
    if (!e.markets.length || !e.markets.every((m) => (MARKETS as readonly string[]).includes(m))) errors.push(`${e.id}: invalid market`);
    if (!(RULE_STATUSES as readonly string[]).includes(e.status)) errors.push(`${e.id}: invalid status`);
    if (!e.concepts.length || !e.concepts.every((c) => CONCEPT.test(c))) errors.push(`${e.id}: invalid concept`);
    if (!e.sources.length || !e.sources.every((s) => s.title && s.ref && DAY.test(s.checked))) errors.push(`${e.id}: missing source`);
    if (!e.uncertainties.length) errors.push(`${e.id}: missing uncertainties`);
  }
  return errors;
}

export interface SiteProcessing {
  markets: readonly Market[]; notFromSubject: boolean; appliesLaws?: Record<string, Answer>;
  conditions: Partial<Record<Condition, { value: boolean; fact: string }>>; // fact = id of the cited fact or setting
}
export interface SelectedRequirement {
  entry: InfoRequirement; state: 'applies' | 'not_applicable' | 'not_verified'; citedFact: string | null;
  label: 'draft requirement list' | null;
}

export function selectRequirements(site: SiteProcessing, entries: readonly InfoRequirement[] = INFORMATION_REQUIREMENTS): SelectedRequirement[] {
  const out: SelectedRequirement[] = [];
  for (const entry of entries) {
    if (!entry.markets.some((m) => site.markets.includes(m))) continue;
    if (entry.appliesWhen === 'not_from_subject' && !site.notFromSubject) continue;
    const label = PRODUCTION_STATUSES.includes(entry.status) ? null : 'draft requirement list';
    if (entry.law && site.appliesLaws?.[entry.law] === 'no') {
      out.push({ entry, state: 'not_applicable', citedFact: `profile:${entry.law}=no`, label });
      continue;
    }
    if (!entry.condition) { out.push({ entry, state: 'applies', citedFact: null, label }); continue; }
    const c = site.conditions[entry.condition];
    if (!c) out.push({ entry, state: 'not_verified', citedFact: null, label });
    else out.push({ entry, state: c.value ? 'applies' : 'not_applicable', citedFact: c.fact, label });
  }
  return out;
}

export const requiredConcepts = (entries: readonly InfoRequirement[] = INFORMATION_REQUIREMENTS): string[] =>
  [...new Set(entries.flatMap((e) => e.concepts))].sort();
```

Add `export * from './information-requirements.ts';` to `index.ts`.

The AC23 clause "concepts exist in `policy-terms.ts`" cannot be tested until PR 2 creates `policy-terms.ts`. Record the hand-off in the ledger: "PR 2: add a test that every `requiredConcepts()` value resolves in policy-terms.ts (a `ns.*` value needs at least one term in `ns`)."

- [ ] **Step 5: Run the test and confirm it passes**

Run: `node --test tests/foundation/jurisdiction-info-requirements.test.mjs`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/jurisdiction/information-requirements.ts supabase/functions/_shared/jurisdiction/index.ts tests/foundation/jurisdiction-info-requirements.test.mjs
git commit -m "feat(jurisdiction): information-requirements catalogue, GDPR/UK GDPR + draft markets (AC23)"
```

---

### Task 7: Ontology SQL — purpose CHECKs and `is_jurisdiction_method`

**Files:**
- Modify: `scripts/gen-ontology-sql.mjs`
- Generate: `supabase/migrations/<prefix>_ontology_sync.sql` (the script picks the prefix, expected `20261219000002`)
- Modify: `tests/foundation/ontology-sql.test.mjs` (FIXTURE + assertions)

**Interfaces:**
- Consumes: `PURPOSES` (types.ts) and `METHODS` (methods.ts).
- Produces:
  - SQL CHECK `<table>_purpose_check` on `site_jurisdiction_tighten`, `jurisdiction_exceptions` and `jurisdiction_decisions_daily`;
  - `public.is_jurisdiction_method(text) → boolean`, which PR 3's fact tables use in their CHECKs.

- [ ] **Step 1: Write the failing test.** In `tests/foundation/ontology-sql.test.mjs`, add imports:

```js
import { PURPOSES } from '../../supabase/functions/_shared/jurisdiction/types.ts';
import { METHODS } from '../../supabase/functions/_shared/jurisdiction/methods.ts';
```

Append to the `FIXTURE` string, before the closing backtick:

```sql
CREATE TABLE public.site_jurisdiction_tighten (site_id uuid, purpose text NOT NULL
  CONSTRAINT site_jurisdiction_tighten_purpose_check CHECK (purpose IN ('statistics','conversion','attribution','ad_platform_sharing','agent_measurement')),
  setting text);
CREATE TABLE public.jurisdiction_exceptions (id serial PRIMARY KEY, purpose text NOT NULL
  CONSTRAINT jurisdiction_exceptions_purpose_check CHECK (purpose IN ('statistics','conversion','attribution','ad_platform_sharing','agent_measurement')));
CREATE TABLE public.jurisdiction_decisions_daily (id serial PRIMARY KEY, purpose text NOT NULL
  CONSTRAINT jurisdiction_decisions_daily_purpose_check CHECK (purpose IN ('statistics','conversion','attribution','ad_platform_sharing','agent_measurement')));
INSERT INTO public.jurisdiction_decisions_daily (purpose) VALUES ('statistics'), ('agent_measurement');
```

Add a new test:

```js
test('PostgreSQL: purpose CHECKs follow PURPOSES; is_jurisdiction_method follows METHODS', async () => {
  const db = new PGlite();
  try {
    await db.exec(FIXTURE);
    await db.exec(read('../../supabase/migrations/20261214000001_bot_catalog_match_order.sql'));
    await db.exec(latestSyncMigration().sql);
    for (const table of ['site_jurisdiction_tighten', 'jurisdiction_exceptions', 'jurisdiction_decisions_daily']) {
      for (const p of PURPOSES) await db.query(`INSERT INTO public.${table} (purpose) VALUES ($1)`, [p]);
      await assert.rejects(db.query(`INSERT INTO public.${table} (purpose) VALUES ('security')`), /purpose_check/, table);
      await assert.rejects(db.query(`INSERT INTO public.${table} (purpose) VALUES ('enhanced_conversions')`), /purpose_check/, table);
    }
    for (const m of METHODS) {
      const { rows } = await db.query('SELECT public.is_jurisdiction_method($1) AS ok', [m]);
      assert.equal(rows[0].ok, true, m);
    }
    const { rows: bad } = await db.query("SELECT public.is_jurisdiction_method('fingerprint') AS ok, public.is_jurisdiction_method(NULL) AS n");
    assert.deepEqual(bad[0], { ok: false, n: false });
  } finally {
    await db.close();
  }
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `node --test tests/foundation/ontology-sql.test.mjs`
Expected: FAIL. `the latest *_ontology_sync.sql is what the ontology renders` passes until the generator changes. The new test fails on `is_jurisdiction_method` (function does not exist) or on inserting `ad_measurement` (purpose_check).

- [ ] **Step 3: Implement.** In `scripts/gen-ontology-sql.mjs`:

Update the header comment's first line to: `// Generates the SQL that the agent, integration and jurisdiction ontologies own: bot_catalog rows, its category`. Add to line 2: `// CHECK, the visitor_type CHECKs, the company_integrations.integration_type CHECK, the jurisdiction purpose CHECKs and is_jurisdiction_method().`

Add imports:

```js
import { PURPOSES } from '../supabase/functions/_shared/jurisdiction/types.ts';
import { METHODS } from '../supabase/functions/_shared/jurisdiction/methods.ts';
```

Add next to the other constants:

```js
// Tables whose purpose column holds a jurisdiction purpose (_shared/jurisdiction/types.ts).
export const PURPOSE_TABLES = ['site_jurisdiction_tighten', 'jurisdiction_exceptions', 'jurisdiction_decisions_daily'];
```

In `renderOntologySql()`, extend the header comment to `-- GENERATED by scripts/gen-ontology-sql.mjs from supabase/functions/_shared/agent-ontology.ts,` / `-- src/ontology/integrations.ts and _shared/jurisdiction/{types,methods}.ts. Do not edit: …`. Then append after the integration_type block, inside the template literal:

```js
-- ── jurisdiction purposes and methods ────────────────────────────────────────
${PURPOSE_TABLES.map((t) => checkConstraint(t, 'purpose', PURPOSES, 'Jurisdiction purpose. Generated from _shared/jurisdiction/types.ts.')).join('\n\n')}

CREATE OR REPLACE FUNCTION public.is_jurisdiction_method(p_method text) RETURNS boolean
  LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = ''
  AS $$ SELECT coalesce(p_method = ANY (${textArray(METHODS)}), false) $$;
COMMENT ON FUNCTION public.is_jurisdiction_method(text) IS
  ${lit('Processing method (spec 2026-12-02 §7.2). Generated from _shared/jurisdiction/methods.ts.')};
```

- [ ] **Step 4: Generate the migration and run the tests**

Run: `node scripts/gen-ontology-sql.mjs`
Expected: `wrote supabase/migrations/20261219000002_ontology_sync.sql` (or the next free prefix). Open the file and check three things: it contains the three purpose CHECKs with all 7 purposes, it contains the function, and the bot_catalog and visitor_type parts are unchanged from `20261214000002_ontology_sync.sql` (`git diff --no-index supabase/migrations/20261214000002_ontology_sync.sql supabase/migrations/20261219000002_ontology_sync.sql`).

Run: `node scripts/gen-ontology-sql.mjs --check && node --test tests/foundation/ontology-sql.test.mjs`
Expected: `ontology SQL in sync (...)`, then all PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/gen-ontology-sql.mjs supabase/migrations/*_ontology_sync.sql tests/foundation/ontology-sql.test.mjs
git commit -m "feat(ontology): generate jurisdiction purpose CHECKs and is_jurisdiction_method()"
```

The migration only widens CHECKs and adds a function. `db push` waits for Daniel's go.

---

### Task 8: Docs, full suite, PR

**Files:**
- Modify: `CLAUDE.md` (new section after "Jurisdiction rule engine")
- Modify: ledger `C:\Users\Lenovo\projects\cortiq\.superpowers\sdd\2026-12-02-privacy-intelligence-implementation\progress.md` (outside the repo, not committed)

- [ ] **Step 1: Add to `CLAUDE.md`** after the "Jurisdiction rule engine" section:

```markdown
## Privacy Intelligence engine (added 2026-12-03)

Spec: `docs/superpowers/specs/2026-12-02-privacy-intelligence-fact-registry-design.md` §7 (branch `docs/privacy-intelligence-spec`).

- Purposes `ad_measurement` and `ad_personalization` (= v2 `retargeting`) are report-only: no collector uses them, so
  `COLLECTOR_PURPOSES` (tighten controls, geo-check, market pages) lists the five wired ones. Enhanced Conversions is
  method `hashed_contact`, never a purpose; `isEnhancedConversions()` needs hashed_contact evidence (AC9).
- `METHODS` (`_shared/jurisdiction/methods.ts`): a method-scoped law rule applies only when the caller names the method.
- Vendor terms: `VENDOR_TERMS_PACK` (`vendor-terms.ts`, five Google drafts), never relaxable; `decideLayers()` returns
  `{ law, vendorTerms, recommendations, result, decidingLayer }`. UK/CH consent signals = "CortIQ recommendation".
- `assessRoom()` (§7.7 preconditions) and `selectRequirements()` (§7.6 catalogue) are report only; runtime `decide()`
  is unchanged and nothing is relaxed. Room wording is provisional until lawyer question L3.
- `PURPOSES` and `METHODS` reach SQL through `scripts/gen-ontology-sql.mjs` (purpose CHECKs, `is_jurisdiction_method()`).
```

- [ ] **Step 2: Run the full foundation suite and the build check**

Run: `npm run test:foundation`
Expected: all PASS. If something unrelated to this branch fails, compare against main (`git stash; npm run test:foundation`) and report it. Do not "fix" unrelated tests.

Run: `node scripts/gen-ontology-sql.mjs --check`
Expected: in sync.

- [ ] **Step 3: Commit and update the ledger**

```bash
git add CLAUDE.md
git commit -m "docs: Privacy Intelligence engine section in CLAUDE.md"
```

Append to the ledger: the PR 1 commits, the test result, the PR 2 hand-off for `requiredConcepts()` ↔ `policy-terms.ts`, and "db push of <prefix>_ontology_sync.sql pending Daniel's go".

- [ ] **Step 4: Push and open the PR only after Daniel's go**

```bash
git push -u origin feat/privacy-intel-engine
gh pr create --title "feat(privacy-intel): PR 1 engine — purposes, methods, vendor terms, preconditions, info requirements" --body "<summary of the tasks, ACs 8/9/23/24, runtime unchanged, one generated migration needing db push; ends with the Claude Code line>"
```
