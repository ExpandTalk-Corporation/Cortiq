# Context privacy risk — phase 1 (pure code) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pure, tested code that turns one Tracking Check page into risk observations at five levels, using the
observation class and the page/recipient context. Covers delivery step 1 of the spec. No SQL, no probe, no UI.

**Architecture:** Three new modules in `supabase/functions/_shared/privacy-intel/`:
- `sensitivity-terms.ts` suggests whether a page concerns an art. 9 category. It does literal sv+en whole-word
  matching on the path, title and h1, plus an industry preset.
- `risk.ts` is the table-driven level function and its copy.
- `observation-classes.ts` turns a page's per-consent-state requests, cookies and identifier verdicts into classed
  observations with evidence, then assesses them.

The vendor registry gains two sourced fields, `recipientRole` and `pageParams`. Fields the probe does not record yet
(title, h1, lang, referrer policy, cookies present before the visit, identifier verdicts) are optional inputs. When a
field is absent it was not measured, and no class is derived from it. Phase 2 fills them.

**Tech Stack:** TypeScript limited to erasable syntax: no enums, no namespaces, no parameter properties. It runs
unchanged in Deno and in Node 24 (type stripping). Tests use `node --test` with `node:assert/strict` and import `.ts`
directly.

**Spec:** `docs/superpowers/specs/2026-12-12-context-privacy-risk-design.md` (PR #266). Parent spec:
`docs/superpowers/specs/2026-12-02-privacy-intelligence-fact-registry-design.md` ("PI spec").

**Branch:** create a worktree from `main`:
`git worktree add .claude/worktrees/context-risk -b feat/context-privacy-risk-phase1 origin/main`. Work and commit
there. Never commit to `main`.

**Commands:**
- Single test file: `node --test tests/foundation/<file>.test.mjs`
- All foundation tests: `npm run test:foundation`
- Type check of the new shared files. `npm run typecheck` only covers `src/`, which imports none of these modules:
  ```bash
  npx tsc --noEmit --strict --target es2022 --module esnext --moduleResolution bundler --allowImportingTsExtensions --skipLibCheck --lib es2022,dom supabase/functions/_shared/privacy-intel/sensitivity-terms.ts supabase/functions/_shared/privacy-intel/risk.ts supabase/functions/_shared/privacy-intel/observation-classes.ts supabase/functions/_shared/tracking-vendors.ts
  ```
  Expected: no output, exit 0. A file that does not exist yet is an error, so list only the files created so far.

## Global Constraints

- Copy rule: *"These are CortIQ's technical defaults, not legal advice."* (`DISCLAIMER`). The levels are "CortIQ's
  technical risk assessment". Never use "unlawful", "violates GDPR", "processes special-category data" or a
  compliance score.
- Level names are exact: 1 Information point · 2 Needs investigation · 3 Needs purpose analysis · 4 High · 5 Very high.
  Unconfirmed: "Very high (unconfirmed — review)".
- An unknown recipient role is treated as `own_purposes`. Uncertainty never lowers a level.
- The consent state never lowers the level of `sensitive_transfer`. Art. 6 consent is not art. 9(2)(a) explicit consent.
- Store `RISK_RULES_VERSION` with every assessment.
- Evidence never holds a cookie, storage or query value. It may hold host, sanitised endpoint path, parameter names,
  cookie/storage names, matched term and category (PI spec §11.3).
- A vendor without `pageParams` gives "cannot determine" (an `undetermined` entry). It never means "not sent".
- Every non-null `recipientRole` and `pageParams` value has a source (`https://` ref) and a checked date (`YYYY-MM-DD`).
- Political party and religious community names never go in the term list.
- The public view (levels 1–4) never contains sensitivity, level 5, matched terms or categories.
- Fixtures are invented (`clinic.example`, `shop.example`). Never use a real customer site (memory: no customer
  names in the repo).
- Code and comments are in English. Follow the header-comment style of `policy-terms.ts`.

## Review Focus

1. **Percent-encoded and non-ASCII paths** (`/f%C3%B6rsamling/`) must decode before matching and suggest
   `religious_beliefs`. Malformed encoding (`/%E0%A4%A/`) must not throw. Tests are in Task 1.
2. **`www` vs apex and subdomains of the site** (`www.clinic.example` site, request to `cdn.clinic.example` or
   `clinic.example`) are first party and produce no observation. Tests are in Task 4.
3. **Unparseable or non-http request URLs** (relative path, `data:`, `blob:`, empty string) are skipped without
   throwing. Tests are in Task 4.
4. **Pages without a browser result** (`browser: null`, a failed task, or a state with `error`/`challenge`) produce no
   observations and no throw. Tests are in Task 4.
5. **The same host requested many times in one state** gives one observation per class. A host that is both
   `request_before_consent` and `tracking_before_consent` in the same state keeps only the tracking one. Tests are in
   Task 4.

---

### Task 1: Sensitivity terms and page sensitivity

**Files:**
- Modify: `supabase/functions/_shared/privacy-intel/policy-terms.ts` (export `wordRe`, currently a private `const`)
- Create: `supabase/functions/_shared/privacy-intel/sensitivity-terms.ts`
- Test: `tests/foundation/privacy-sensitivity-terms.test.mjs`

**Interfaces:**
- Consumes: `normalise(text: string): string` and `wordRe(alias: string): RegExp` from `policy-terms.ts`.
- Produces:
  - `ART9_CATEGORIES` (readonly tuple)
  - `type Art9Category`
  - `type SensitivityLevel = 'none' | 'suggested' | 'confirmed'`
  - `type MatchedIn = 'path' | 'title' | 'h1'`
  - `interface SensitivityHit { category; term; where: MatchedIn; weak: boolean }`
  - `interface PageText { path: string; title?: string | null; h1?: string | null; lang?: string | null }`
  - `interface Sensitivity { level; category; source: 'preset' | 'term' | null; term; where; checkManually; hits }`
  - `findSensitiveTerms(text: string, where: MatchedIn): SensitivityHit[]`
  - `pageSensitivity(page: PageText, preset: Art9Category | null): Sensitivity`
  - `SENSITIVITY_TERMS_VERSION`

- [ ] **Step 1: Write the failing test**

`tests/foundation/privacy-sensitivity-terms.test.mjs`:

```js
// Spec 2026-12-12 §3: literal sv + en art. 9 terms; strong = suggestion, weak or other language = check manually.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ART9_CATEGORIES, SENSITIVITY_TERMS, findSensitiveTerms, pageSensitivity,
} from '../../supabase/functions/_shared/privacy-intel/sensitivity-terms.ts';
import { normalise } from '../../supabase/functions/_shared/privacy-intel/policy-terms.ts';

test('every art. 9 category has a strong sv and a strong en term', () => {
  for (const cat of ART9_CATEGORIES) {
    const entries = SENSITIVITY_TERMS.filter((t) => t.category === cat);
    const strong = (lang) => entries.flatMap((e) => e[lang].filter((x) => !e.weak?.includes(x)));
    assert.ok(strong('sv').length > 0, `${cat}: sv`);
    assert.ok(strong('en').length > 0, `${cat}: en`);
  }
});

test('terms are already normalised and weak terms belong to their entry', () => {
  for (const e of SENSITIVITY_TERMS) {
    for (const t of [...e.en, ...e.sv]) assert.equal(t, normalise(t), t);
    for (const w of e.weak ?? []) assert.ok(e.en.includes(w) || e.sv.includes(w), w);
  }
});

test('no party or religious community names (preset covers those sites)', () => {
  const all = SENSITIVITY_TERMS.flatMap((e) => [...e.en, ...e.sv]);
  for (const name of ['socialdemokraterna', 'moderaterna', 'sverigedemokraterna', 'svenska kyrkan', 'pingstkyrkan', 'labour party']) {
    assert.ok(!all.includes(name), name);
  }
});

test('whole-word matching: ivf does not match motivfoto', () => {
  assert.deepEqual(findSensitiveTerms('Motivfoto och porträtt', 'title'), []);
  assert.equal(findSensitiveTerms('IVF-behandling', 'title')[0].term, 'ivf');
});

test('clinic path is suggested health on the path', () => {
  const s = pageSensitivity({ path: '/fertilitet/ivf/' }, null);
  assert.equal(s.level, 'suggested');
  assert.equal(s.category, 'health');
  assert.equal(s.source, 'term');
  assert.equal(s.where, 'path');
  assert.ok(['fertilitet', 'ivf'].includes(s.term));
  assert.equal(s.checkManually, false);
});

test('title and h1 are matched too', () => {
  assert.equal(pageSensitivity({ path: '/om-oss/', title: 'Om vår församling' }, null).category, 'religious_beliefs');
  assert.equal(pageSensitivity({ path: '/x/', h1: 'Join your trade union' }, null).category, 'trade_union');
});

test('weak hit only is check manually, never a suggestion', () => {
  const s = pageSensitivity({ path: '/blogg/', title: 'Hälsa och välmående' }, null);
  assert.equal(s.level, 'none');
  assert.equal(s.checkManually, true);
  assert.equal(s.hits[0].weak, true);
});

test('a page in another language is check manually even with a strong literal hit', () => {
  const s = pageSensitivity({ path: '/klinik/', title: 'IVF Klinik', lang: 'de' }, null);
  assert.equal(s.level, 'none');
  assert.equal(s.checkManually, true);
  assert.equal(pageSensitivity({ path: '/ivf/', lang: 'sv-SE' }, null).level, 'suggested');
  assert.equal(pageSensitivity({ path: '/ivf/', lang: 'en' }, null).level, 'suggested');
});

test('industry preset confirms every page', () => {
  const s = pageSensitivity({ path: '/kontakt/' }, 'religious_beliefs');
  assert.deepEqual([s.level, s.category, s.source, s.checkManually], ['confirmed', 'religious_beliefs', 'preset', false]);
});

test('ordinary shop page is not sensitive and needs no manual check', () => {
  const s = pageSensitivity({ path: '/soffor/', title: 'Soffor och fåtöljer', h1: 'Soffor' }, null);
  assert.deepEqual([s.level, s.checkManually, s.hits.length], ['none', false, 0]);
});

test('percent-encoded paths are decoded; malformed encoding does not throw', () => {
  assert.equal(pageSensitivity({ path: '/f%C3%B6rsamling/' }, null).category, 'religious_beliefs');
  assert.equal(pageSensitivity({ path: '/%E0%A4%A/' }, null).level, 'none');
  assert.equal(pageSensitivity({ path: '/vard_hiv+test/' }, null).category, 'health');
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/foundation/privacy-sensitivity-terms.test.mjs`
Expected: FAIL. It cannot find module `sensitivity-terms.ts`.

- [ ] **Step 3: Export `wordRe` from policy-terms.ts**

In `supabase/functions/_shared/privacy-intel/policy-terms.ts` change
`const wordRe = (alias: string) =>` to `export const wordRe = (alias: string): RegExp =>`. Nothing else changes.

- [ ] **Step 4: Write the implementation**

`supabase/functions/_shared/privacy-intel/sensitivity-terms.ts`:

```ts
// supabase/functions/_shared/privacy-intel/sensitivity-terms.ts
// Spec 2026-12-12 §3: the art. 9 categories and the literal sv + en terms that suggest a page concerns one of them.
// Matching is literal on normalised text with whole-word boundaries (same approach as policy-terms.ts); no AI
// interpretation. A strong hit is a suggestion the customer confirms or rejects; a weak hit only, or a page in another
// language, is "check manually". Party and religious community names are deliberately absent: the industry preset
// covers those sites. The list is a draft until the jurist-agent review (spec §8). Erasable TS only.
import { normalise, wordRe } from './policy-terms.ts';

export const SENSITIVITY_TERMS_VERSION = '2026.12.12-1';
export const ART9_CATEGORIES = [
  'racial_ethnic_origin', 'political_opinions', 'religious_beliefs', 'trade_union',
  'genetic_data', 'biometric_data', 'health', 'sex_life_orientation',
] as const;
export type Art9Category = typeof ART9_CATEGORIES[number];
export interface SensitivityTerm { category: Art9Category; en: readonly string[]; sv: readonly string[]; weak?: readonly string[] }

export const SENSITIVITY_TERMS: readonly SensitivityTerm[] = [
  { category: 'health',
    en: ['ivf', 'fertility', 'fertility treatment', 'hiv', 'abortion', 'psychiatry', 'addiction', 'oncology', 'eating disorder', 'health', 'clinic'],
    sv: ['fertilitet', 'fertilitetsbehandling', 'provrörsbefruktning', 'abort', 'psykiatri', 'psykiatrisk', 'missbruk', 'beroendevård', 'onkologi', 'ätstörning', 'hälsa', 'klinik'],
    weak: ['health', 'clinic', 'hälsa', 'klinik'] },
  { category: 'sex_life_orientation',
    en: ['lgbt', 'lgbtq', 'transgender', 'gender affirming', 'dating'],
    sv: ['hbtq', 'hbtqi', 'transperson', 'könsbekräftande', 'dejting'],
    weak: ['dating', 'dejting'] },
  { category: 'political_opinions',
    en: ['party manifesto', 'party membership', 'politics'],
    sv: ['partiprogram', 'valmanifest', 'partimedlem', 'politik'],
    weak: ['politics', 'politik'] },
  { category: 'religious_beliefs',
    en: ['parish', 'mosque', 'synagogue', 'church'],
    sv: ['församling', 'moské', 'synagoga', 'gudstjänst', 'kyrka'],
    weak: ['church', 'kyrka'] },
  { category: 'trade_union',
    en: ['trade union', 'labour union', 'labor union'],
    sv: ['fackförbund', 'fackförening'] },
  { category: 'racial_ethnic_origin',
    en: ['ethnic origin', 'racial origin'],
    sv: ['etnisk tillhörighet', 'etniskt ursprung'] },
  { category: 'genetic_data',
    en: ['dna test', 'genetic testing'],
    sv: ['gentest', 'genetisk testning'] },
  { category: 'biometric_data',
    en: ['biometric data', 'facial recognition'],
    sv: ['biometrisk', 'biometriska uppgifter', 'ansiktsigenkänning'] },
];

export type SensitivityLevel = 'none' | 'suggested' | 'confirmed';
export type MatchedIn = 'path' | 'title' | 'h1';
export interface SensitivityHit { category: Art9Category; term: string; where: MatchedIn; weak: boolean }
/** The site's own page text. title/h1/lang are recorded by the probe from phase 2; absent = not measured. */
export interface PageText { path: string; title?: string | null; h1?: string | null; lang?: string | null }
export interface Sensitivity {
  level: SensitivityLevel; category: Art9Category | null; source: 'preset' | 'term' | null;
  term: string | null; where: MatchedIn | null;
  /** Weak hits only, or a page language outside sv/en: a person should look. */
  checkManually: boolean;
  hits: SensitivityHit[];
}

const SUPPORTED_LANG = /^(sv|en)(-|$)/i;

/** Path segments decoded (malformed encoding kept as is) and joined with spaces; _ + . separate words. */
function pathText(path: string): string {
  return path.split('/').map((seg) => { try { return decodeURIComponent(seg); } catch { return seg; } })
    .join(' ').replace(/[_+.]/g, ' ');
}

export function findSensitiveTerms(text: string, where: MatchedIn): SensitivityHit[] {
  const t = normalise(text);
  const hits: SensitivityHit[] = [];
  for (const entry of SENSITIVITY_TERMS) {
    for (const term of new Set([...entry.en, ...entry.sv])) {
      if (wordRe(term).test(t)) hits.push({ category: entry.category, term, where, weak: !!entry.weak?.includes(term) });
    }
  }
  return hits;
}

/** Spec §3: the industry preset confirms every page; else the first strong hit (path, title, h1) is a suggestion. */
export function pageSensitivity(page: PageText, preset: Art9Category | null): Sensitivity {
  const hits = [
    ...findSensitiveTerms(pathText(page.path), 'path'),
    ...(page.title ? findSensitiveTerms(page.title, 'title') : []),
    ...(page.h1 ? findSensitiveTerms(page.h1, 'h1') : []),
  ];
  if (preset) return { level: 'confirmed', category: preset, source: 'preset', term: null, where: null, checkManually: false, hits };
  const otherLang = !!page.lang && !SUPPORTED_LANG.test(page.lang);
  const strong = otherLang ? undefined : hits.find((h) => !h.weak);
  if (strong) {
    return { level: 'suggested', category: strong.category, source: 'term', term: strong.term, where: strong.where, checkManually: false, hits };
  }
  return { level: 'none', category: null, source: null, term: null, where: null, checkManually: otherLang || hits.length > 0, hits };
}
```

- [ ] **Step 5: Run the tests and the type check**

Run: `node --test tests/foundation/privacy-sensitivity-terms.test.mjs tests/foundation/policy-terms.test.mjs`
Expected: all PASS.
Run the type check command from the header with `sensitivity-terms.ts` and `tracking-vendors.ts`. Expected: exit 0.

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/privacy-intel/policy-terms.ts supabase/functions/_shared/privacy-intel/sensitivity-terms.ts tests/foundation/privacy-sensitivity-terms.test.mjs
git commit -m "feat(privacy-intel): art. 9 sensitivity terms and page sensitivity"
```

---

### Task 2: Vendor fields `recipientRole` and `pageParams`

**Files:**
- Modify: `supabase/functions/_shared/tracking-vendors.ts`. Change the types near `PrivacySource`/`VendorPrivacy`
  (lines ~51–72) and `UNKNOWN_PRIVACY`, and add `privacy` to the `meta` (~line 201) and `cortiq` (~line 345) entries.
  Add `pageParams` to `ga4` (~line 102).
- Modify: `tests/foundation/vendor-privacy.test.mjs` (append tests)

**Interfaces:**
- Produces:
  - `type RecipientRole = 'own_purposes' | 'processor'`
  - `interface SourcedRole { value: RecipientRole; source: PrivacySource }`
  - `interface SourcedPageParams { names: readonly string[]; basis: 'vendor_docs' | 'tag_script'; source: PrivacySource }`
  - `VendorPrivacy.recipientRole: SourcedRole | null`
  - `VendorPrivacy.pageParams: SourcedPageParams | null`
  - `vendorPrivacy(id)?.recipientRole?.value` and `vendorPrivacy(id)?.pageParams?.names` are read by Task 4.

**Verified values** (checked 2026-12-12, before this plan was written):
- `meta.recipientRole = own_purposes`. Source: Meta Business Tools Terms, https://www.facebook.com/legal/businesstech.
  Meta states it may link event data to people, use it for ad delivery and personalise ads and content on and off
  Meta products.
- `cortiq.recipientRole = processor`. Source: CortIQ Terms of Service and DPA, https://cortiq.se/terms/.
- `meta.pageParams = ['dl', 'rl']`, basis `tag_script`. Both names appear as keys in
  https://connect.facebook.net/en_US/fbevents.js. Meta's pixel docs do not document them.
- `ga4.pageParams = ['dl', 'dt']`, basis `tag_script`. Both names appear as keys in
  https://www.googletagmanager.com/gtag/js (HTTP 200 for a test ID). Google's v1 parameter reference was retired in
  July 2024.
- Not set, so left `null`:
  - `google-ads.recipientRole`: the Google controller-terms service list fetched 2026-12-12 did not name Google Ads.
    Null is still treated as `own_purposes`.
  - `ga4.recipientRole`: GA4 can act as processor or, with data sharing, as controller. This depends on configuration.

- [ ] **Step 1: Write the failing tests**

Append to `tests/foundation/vendor-privacy.test.mjs` (the imports at the top already include `TRACKING_VENDORS`,
`vendorPrivacy` and `UNKNOWN_PRIVACY`):

```js
test('every recipientRole and pageParams value is sourced and dated (spec 2026-12-12 §2.2, §4.2)', () => {
  for (const v of TRACKING_VENDORS) {
    const p = v.privacy;
    if (!p) continue;
    if (p.recipientRole) {
      assert.ok(['own_purposes', 'processor'].includes(p.recipientRole.value), v.id);
      assert.match(p.recipientRole.source.ref, /^https:\/\//, v.id);
      assert.match(p.recipientRole.source.checked, DAY, v.id);
    }
    if (p.pageParams) {
      assert.ok(p.pageParams.names.length > 0, v.id);
      assert.ok(['vendor_docs', 'tag_script'].includes(p.pageParams.basis), v.id);
      assert.match(p.pageParams.source.ref, /^https:\/\//, v.id);
      assert.match(p.pageParams.source.checked, DAY, v.id);
    }
  }
});

test('unknown privacy has no role and no page parameters', () => {
  assert.equal(UNKNOWN_PRIVACY.recipientRole, null);
  assert.equal(UNKNOWN_PRIVACY.pageParams, null);
  assert.equal(vendorPrivacy('hotjar').recipientRole, null);
});

test('verified roles and page parameters', () => {
  assert.equal(vendorPrivacy('meta').recipientRole.value, 'own_purposes');
  assert.equal(vendorPrivacy('cortiq').recipientRole.value, 'processor');
  assert.equal(vendorPrivacy('google-ads').recipientRole, null);
  assert.equal(vendorPrivacy('ga4').recipientRole, null);
  assert.deepEqual([...vendorPrivacy('meta').pageParams.names], ['dl', 'rl']);
  assert.deepEqual([...vendorPrivacy('ga4').pageParams.names], ['dl', 'dt']);
  assert.equal(vendorPrivacy('ga4').ipProcessing[0].condition, 'google_ads_link');
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test tests/foundation/vendor-privacy.test.mjs`
Expected: the three new tests FAIL (`recipientRole` is undefined); the existing tests PASS.

- [ ] **Step 3: Add the types and nulls**

In `tracking-vendors.ts`, directly after `export interface PrivacySource …`:

```ts
/** Spec 2026-12-12 §2.2: does the recipient use the data for its own purposes (or can it link visits across sites)? */
export type RecipientRole = 'own_purposes' | 'processor';
export interface SourcedRole { value: RecipientRole; source: PrivacySource }
/**
 * Spec 2026-12-12 §4.2: query parameter names in which the vendor's requests carry the page address, title or
 * referrer. basis 'tag_script': the names are keys in the vendor's own tag script, not documented by the vendor.
 */
export interface SourcedPageParams { names: readonly string[]; basis: 'vendor_docs' | 'tag_script'; source: PrivacySource }
```

In `interface VendorPrivacy`, after `termsRefs: readonly string[]; ipProcessing: readonly IpProcessing[];` add:

```ts
  /** null = unknown; read as own_purposes by the risk assessment (uncertainty never lowers a level). */
  recipientRole: SourcedRole | null;
  /** null = cannot determine whether the page address is sent, never "not sent". */
  pageParams: SourcedPageParams | null;
```

In `UNKNOWN_PRIVACY` add `recipientRole: null, pageParams: null` after `ipProcessing: []`.

- [ ] **Step 4: Add the verified values**

Above the `GOOGLE_IP` constant add:

```ts
const CHECKED_RISK = '2026-12-12';
const GTAG_SCRIPT: PrivacySource = { title: 'Google tag script (gtag.js): dl and dt keys', ref: 'https://www.googletagmanager.com/gtag/js', checked: CHECKED_RISK };
```

On the `ga4` entry change `privacy:` to:

```ts
    privacy: { ...GOOGLE_PRIVACY, termsRefs: ['google.ip_based_ads'], ipProcessing: [GA4_IP],
      pageParams: { names: ['dl', 'dt'], basis: 'tag_script', source: GTAG_SCRIPT } },
```

On the `meta` entry (after `googleTag: false, sriPossible: false,`) add:

```ts
    privacy: {
      ...UNKNOWN_PRIVACY,
      recipientRole: { value: 'own_purposes', source: { title: 'Meta Business Tools Terms: event data used for ad delivery and personalisation', ref: 'https://www.facebook.com/legal/businesstech', checked: CHECKED_RISK } },
      pageParams: { names: ['dl', 'rl'], basis: 'tag_script', source: { title: 'Meta Pixel script (fbevents.js): dl and rl keys', ref: 'https://connect.facebook.net/en_US/fbevents.js', checked: CHECKED_RISK } },
    },
```

On the `cortiq` entry (after `googleTag: false,`) add:

```ts
    privacy: {
      ...UNKNOWN_PRIVACY,
      recipientRole: { value: 'processor', source: { title: 'CortIQ Terms of Service and Data Processing Agreement', ref: 'https://cortiq.se/terms/', checked: CHECKED_RISK } },
    },
```

`UNKNOWN_PRIVACY` is declared before `TRACKING_VENDORS`, so the spreads resolve. `GOOGLE_PRIVACY` already spreads
`UNKNOWN_PRIVACY`, so google-ads gets the two nulls.

- [ ] **Step 5: Run the tests and the type check**

Run: `node --test tests/foundation/vendor-privacy.test.mjs tests/foundation/tracking-check-vendors.test.mjs tests/foundation/jurisdiction-vendor-terms.test.mjs`
Expected: all PASS.
Run the type check from the header with `tracking-vendors.ts` and `sensitivity-terms.ts`. Expected: exit 0.
Run: `npm run typecheck`. Expected: exit 0.

- [ ] **Step 6: Commit**

```bash
git add supabase/functions/_shared/tracking-vendors.ts tests/foundation/vendor-privacy.test.mjs
git commit -m "feat(vendors): sourced recipientRole and pageParams for the risk assessment"
```

---

### Task 3: Level function and copy (`risk.ts`)

**Files:**
- Create: `supabase/functions/_shared/privacy-intel/risk.ts`
- Test: `tests/foundation/privacy-risk.test.mjs`

**Interfaces:**
- Consumes: `ConsentState` (`../tracking-check/types.ts`), `RecipientRole` (`../tracking-vendors.ts`),
  `SensitivityLevel` (`./sensitivity-terms.ts`).
- Produces:
  - `RISK_RULES_VERSION`
  - `OBSERVATION_CLASSES` and `type ObservationClass`
  - `type RiskLevel = 1 | 2 | 3 | 4 | 5`
  - `interface RiskInput { cls; sensitivity: SensitivityLevel; role: RecipientRole | null; hasIdentifier: boolean; consentState: ConsentState }`
  - `interface RiskAssessment { level: RiskLevel; confirmed: boolean; ruleId: string; version: string }`
  - `assessRisk(input: RiskInput): RiskAssessment`
  - `LEVEL_LABEL: Record<RiskLevel, string>`
  - `levelText(a: RiskAssessment): string`
  - `CLASS_TEXT: Record<ObservationClass, string>`
  - `RISK_HEADING`
  - `PUBLIC_CLASSES: readonly ObservationClass[]`

- [ ] **Step 1: Write the failing test**

`tests/foundation/privacy-risk.test.mjs`:

```js
// Spec 2026-12-12 §2.3: table-driven level function; uncertainty and consent never lower a sensitive transfer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assessRisk, OBSERVATION_CLASSES, RISK_RULES_VERSION, LEVEL_LABEL, levelText, CLASS_TEXT, RISK_HEADING, PUBLIC_CLASSES,
} from '../../supabase/functions/_shared/privacy-intel/risk.ts';

const SENS = ['none', 'suggested', 'confirmed'];
const ROLES = ['own_purposes', 'processor', null];
const IDS = [true, false];
const STATES = ['none', 'reject', 'accept'];
const BASE = { preexisting_cookie: 1, unknown_identifier: 2, request_before_consent: 3, tracking_before_consent: 4 };

function* grid(classes) {
  for (const cls of classes) for (const sensitivity of SENS) for (const role of ROLES)
    for (const hasIdentifier of IDS) for (const consentState of STATES) yield { cls, sensitivity, role, hasIdentifier, consentState };
}

test('classes 1–4 take their base level whatever the context, always confirmed', () => {
  for (const input of grid(Object.keys(BASE))) {
    const a = assessRisk(input);
    assert.equal(a.level, BASE[input.cls], JSON.stringify(input));
    assert.equal(a.confirmed, true);
    assert.equal(a.ruleId, `risk.${input.cls}`);
    assert.equal(a.version, RISK_RULES_VERSION);
  }
});

test('sensitive_transfer table: own purposes or unknown 5, processor with id 4, without 3', () => {
  const expected = (role, id) => (role === 'processor' ? (id ? 4 : 3) : 5);
  for (const input of grid(['sensitive_transfer'])) {
    if (input.sensitivity === 'none') continue;
    const a = assessRisk(input);
    assert.equal(a.level, expected(input.role, input.hasIdentifier), JSON.stringify(input));
    assert.equal(a.confirmed, input.sensitivity === 'confirmed');
    assert.equal(a.version, RISK_RULES_VERSION);
  }
});

test('unknown role is never below own_purposes', () => {
  for (const input of grid(OBSERVATION_CLASSES)) {
    if (input.cls === 'sensitive_transfer' && input.sensitivity === 'none') continue;
    assert.ok(assessRisk({ ...input, role: null }).level >= assessRisk({ ...input, role: 'own_purposes' }).level);
  }
});

test('accept never lowers a sensitive transfer below reject or none', () => {
  for (const input of grid(['sensitive_transfer'])) {
    if (input.sensitivity === 'none') continue;
    const accept = assessRisk({ ...input, consentState: 'accept' }).level;
    assert.ok(accept >= assessRisk({ ...input, consentState: 'reject' }).level);
    assert.ok(accept >= assessRisk({ ...input, consentState: 'none' }).level);
  }
});

test('a sensitive transfer needs a suggested or confirmed page', () => {
  assert.throws(() => assessRisk({ cls: 'sensitive_transfer', sensitivity: 'none', role: null, hasIdentifier: true, consentState: 'none' }), RangeError);
});

test('level names and the unconfirmed wording', () => {
  assert.deepEqual(LEVEL_LABEL, { 1: 'Information point', 2: 'Needs investigation', 3: 'Needs purpose analysis', 4: 'High', 5: 'Very high' });
  const a = assessRisk({ cls: 'sensitive_transfer', sensitivity: 'suggested', role: null, hasIdentifier: true, consentState: 'accept' });
  assert.equal(levelText(a), 'Very high (unconfirmed — review)');
  assert.equal(levelText({ ...a, confirmed: true }), 'Very high');
  assert.equal(RISK_HEADING, "CortIQ's technical risk assessment");
});

test('copy never states a legal conclusion (spec copy rule)', () => {
  const FORBIDDEN = [/unlawful/i, /illegal/i, /violat/i, /breach/i, /compliant/i, /compliance score/i,
    /processes special.category/i, /olaglig/i, /bryter mot/i, /\bgdpr\b/i];
  const texts = [...Object.values(LEVEL_LABEL), ...Object.values(CLASS_TEXT), RISK_HEADING,
    levelText({ level: 5, confirmed: false, ruleId: 'x', version: 'x' })];
  for (const t of texts) for (const re of FORBIDDEN) assert.doesNotMatch(t, re, t);
  for (const cls of OBSERVATION_CLASSES) assert.ok(CLASS_TEXT[cls].length > 0, cls);
});

test('public classes are levels 1–4 only', () => {
  assert.deepEqual([...PUBLIC_CLASSES].sort(), Object.keys(BASE).sort());
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/foundation/privacy-risk.test.mjs`
Expected: FAIL. It cannot find module `risk.ts`.

- [ ] **Step 3: Write the implementation**

`supabase/functions/_shared/privacy-intel/risk.ts`:

```ts
// supabase/functions/_shared/privacy-intel/risk.ts
// Spec 2026-12-12 §2: CortIQ's technical risk assessment of one observation, from two axes: the observation class
// (what was seen) and its context (page sensitivity, recipient role, identifier). Pure and table-driven. Uncertainty
// never lowers a level (unknown role = own_purposes) and the consent state never lowers a sensitive transfer: consent
// under art. 6 is not the explicit consent of art. 9(2)(a). The consent state is shown next to the level, never used
// to change it. Every assessment carries RISK_RULES_VERSION. Copy is a draft until the jurist-agent review (spec §8).
// Erasable TS only.
import type { ConsentState } from '../tracking-check/types.ts';
import type { RecipientRole } from '../tracking-vendors.ts';
import type { SensitivityLevel } from './sensitivity-terms.ts';

export const RISK_RULES_VERSION = '2026.12.12-1';
export const OBSERVATION_CLASSES = [
  'preexisting_cookie', 'unknown_identifier', 'request_before_consent', 'tracking_before_consent', 'sensitive_transfer',
] as const;
export type ObservationClass = typeof OBSERVATION_CLASSES[number];
export type RiskLevel = 1 | 2 | 3 | 4 | 5;

export interface RiskInput {
  cls: ObservationClass; sensitivity: SensitivityLevel; role: RecipientRole | null; hasIdentifier: boolean;
  consentState: ConsentState;
}
export interface RiskAssessment { level: RiskLevel; confirmed: boolean; ruleId: string; version: string }

const BASE: Record<Exclude<ObservationClass, 'sensitive_transfer'>, RiskLevel> = {
  preexisting_cookie: 1, unknown_identifier: 2, request_before_consent: 3, tracking_before_consent: 4,
};

export function assessRisk(input: RiskInput): RiskAssessment {
  const { cls } = input;
  if (cls !== 'sensitive_transfer') return { level: BASE[cls], confirmed: true, ruleId: `risk.${cls}`, version: RISK_RULES_VERSION };
  if (input.sensitivity === 'none') throw new RangeError('sensitive_transfer needs a suggested or confirmed page');
  const role = input.role ?? 'own_purposes';
  const [level, rule]: [RiskLevel, string] = role === 'own_purposes' ? [5, 'own_purposes']
    : input.hasIdentifier ? [4, 'processor_identifier'] : [3, 'processor_no_identifier'];
  return { level, confirmed: input.sensitivity === 'confirmed', ruleId: `risk.sensitive_transfer.${rule}`, version: RISK_RULES_VERSION };
}

export const RISK_HEADING = "CortIQ's technical risk assessment";
export const LEVEL_LABEL: Record<RiskLevel, string> = {
  1: 'Information point', 2: 'Needs investigation', 3: 'Needs purpose analysis', 4: 'High', 5: 'Very high',
};
export const levelText = (a: RiskAssessment): string =>
  (a.confirmed ? LEVEL_LABEL[a.level] : `${LEVEL_LABEL[a.level]} (unconfirmed — review)`);

export const CLASS_TEXT: Record<ObservationClass, string> = {
  preexisting_cookie: 'A cookie from another domain was already in the browser before this visit set anything. Listed for information.',
  unknown_identifier: 'A long-lived key whose value looks like an identifier was stored, and CortIQ does not recognise it. Check what it is used for.',
  request_before_consent: "The page contacted another company's server before the visitor made a choice. Check what the request is for and on what basis it is sent.",
  tracking_before_consent: 'A statistics or marketing tool was contacted before the visitor made a choice, with an identifier or at its measurement endpoint.',
  sensitive_transfer: 'The address or title of a page that may concern a special category of personal data was sent to another company. Together with other data, a visit to such a page can reveal something about the visitor.',
};

/** Spec §5: the public Tracking Check shows these classes only; sensitivity and level 5 are for the site owner. */
export const PUBLIC_CLASSES: readonly ObservationClass[] = ['preexisting_cookie', 'unknown_identifier', 'request_before_consent', 'tracking_before_consent'];
```

- [ ] **Step 4: Run the tests and the type check**

Run: `node --test tests/foundation/privacy-risk.test.mjs`
Expected: all PASS.
Run the type check from the header with `sensitivity-terms.ts`, `risk.ts` and `tracking-vendors.ts`. Expected: exit 0.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/privacy-intel/risk.ts tests/foundation/privacy-risk.test.mjs
git commit -m "feat(privacy-intel): five-level risk function with versioned rules and copy"
```

---

### Task 4: Observation classes from a Tracking Check page, public view, docs

**Files:**
- Create: `supabase/functions/_shared/privacy-intel/observation-classes.ts`
- Test: `tests/foundation/privacy-observation-classes.test.mjs`
- Modify: `CLAUDE.md` (new section after "Privacy Intelligence registries")
- Modify: `docs/superpowers/specs/2026-12-12-context-privacy-risk-design.md` (§9 step 1 marked built). Merge
  `origin/docs/context-privacy-risk` into the branch first if PR #266 is not merged yet.

**Interfaces:**
- Consumes:
  - Task 1: `pageSensitivity`, `Sensitivity`, `Art9Category`
  - Task 2: `vendorPrivacy(id)?.recipientRole?.value`, `vendorPrivacy(id)?.pageParams?.names`, plus the existing
    `vendorForUrl(url): Vendor | null` with `Vendor.kind` and `Vendor.category`
  - Task 3: `assessRisk`, `ObservationClass`, `RiskAssessment`, `PUBLIC_CLASSES`
  - Existing: `cookieEntry(name)` from `../cookie-registry.ts`; `ConsentState`, `ObservedRequest`, `PageObservation`
    from `../tracking-check/types.ts`
- Produces:
  - `interface RiskPage`
  - `interface RiskState`
  - `interface IdentifierVerdict`
  - `interface RiskContext { siteHost: string; preset: Art9Category | null }`
  - `interface RiskEvidence`
  - `interface RiskObservation`
  - `interface PageRisk`
  - `riskPageFrom(page: PageObservation): RiskPage | null`
  - `assessPage(page: RiskPage, ctx: RiskContext): PageRisk`
  - `maxLevel(obs: RiskObservation[]): RiskLevel | null`
  - `publicView(r: PageRisk): PublicRiskObservation[]`

  Phase 2 will call `assessPage(riskPageFrom(page)!, ctx)` from the report.

- [ ] **Step 1: Write the failing test**

`tests/foundation/privacy-observation-classes.test.mjs`:

```js
// Spec 2026-12-12 §2.1, §4.2, §5: synthetic runs → classes, evidence, levels; public view never shows sensitivity.
// Fixtures are invented (clinic.example, shop.example), never a customer site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assessPage, riskPageFrom, maxLevel, publicView } from '../../supabase/functions/_shared/privacy-intel/observation-classes.ts';

const req = (url) => ({ url, type: 'xhr' });
const META_TR = 'https://www.facebook.com/tr/?id=1&ev=PageView&dl=~&rl=~&fbp=~';
const GA4_HIT = 'https://region1.google-analytics.com/g/collect?v=2&tid=G-TEST123456&cid=~&dl=~&dt=~';
const UNKNOWN = 'https://cdn.unknown-widget.example/w.js';
const CMP = 'https://consent.cookiebot.com/uc.js';
const CORTIQ = 'https://abc.supabase.co/functions/v1/track-event';
const clinic = { siteHost: 'www.clinic.example', preset: null };
const page = (path, states, extra = {}) => ({ path, states, ...extra });
const state = (s, urls, more = {}) => ({ state: s, requests: urls.map(req), cookies: [], ...more });
const find = (r, cls, host) => r.observations.filter((o) => o.cls === cls && (!host || o.evidence.host === host));

test('clinic page: Meta pixel with dl before consent is tracking (4) and a sensitive transfer (5, unconfirmed)', () => {
  const r = assessPage(page('/fertilitet/ivf/', [state('none', [META_TR])]), clinic);
  assert.equal(r.sensitivity.level, 'suggested');
  const [t] = find(r, 'tracking_before_consent');
  assert.equal(t.assessment.level, 4);
  assert.equal(t.evidence.identifier, 'param:fbp');
  const [s] = find(r, 'sensitive_transfer');
  assert.equal(s.assessment.level, 5);
  assert.equal(s.assessment.confirmed, false);
  assert.deepEqual(s.evidence.pageParams, ['dl', 'rl']);
  assert.equal(s.evidence.category, 'health');
  assert.equal(s.role, 'own_purposes');
  assert.equal(maxLevel(r.observations), 5);
});

test('after accept the sensitive transfer stays at level 5; no before-consent classes', () => {
  const r = assessPage(page('/fertilitet/ivf/', [state('accept', [META_TR, GA4_HIT])]), clinic);
  assert.deepEqual(r.observations.map((o) => [o.cls, o.assessment.level]).sort(),
    [['sensitive_transfer', 5], ['sensitive_transfer', 5]]);
});

test('GA4 hit: unknown role counts as own purposes; identifier from cid', () => {
  const r = assessPage(page('/ivf/', [state('reject', [GA4_HIT])]), clinic);
  assert.equal(find(r, 'sensitive_transfer')[0].role, null);
  assert.equal(find(r, 'sensitive_transfer')[0].assessment.level, 5);
  assert.equal(find(r, 'tracking_before_consent')[0].evidence.identifier, 'param:cid');
});

test('industry preset confirms the level', () => {
  const r = assessPage(page('/kontakt/', [state('none', [META_TR])]), { ...clinic, preset: 'health' });
  assert.equal(find(r, 'sensitive_transfer')[0].assessment.confirmed, true);
});

test('unknown vendor: request before consent (3) and cannot determine on a sensitive page', () => {
  const r = assessPage(page('/ivf/', [state('none', [UNKNOWN])]), clinic);
  assert.equal(find(r, 'request_before_consent')[0].assessment.level, 3);
  assert.equal(find(r, 'sensitive_transfer').length, 0);
  assert.deepEqual(r.undetermined, [{ state: 'none', host: 'cdn.unknown-widget.example', vendorId: null }]);
});

test('a vendor with known pageParams but none in the request is neither leaked nor undetermined', () => {
  const r = assessPage(page('/ivf/', [state('accept', ['https://www.facebook.com/tr/?id=1&ev=PageView'])]), clinic);
  assert.equal(find(r, 'sensitive_transfer').length, 0);
  assert.deepEqual(r.undetermined, []);
});

test('full-URL referrer policy: processor without identifier gives level 3', () => {
  const r = assessPage(page('/ivf/', [state('accept', [CORTIQ])], { referrerPolicy: 'unsafe-url' }), clinic);
  const [s] = find(r, 'sensitive_transfer');
  assert.equal(s.evidence.referrer, true);
  assert.equal(s.role, 'processor');
  assert.equal(s.assessment.level, 3);
  assert.equal(assessPage(page('/ivf/', [state('accept', [CORTIQ])], { referrerPolicy: 'strict-origin-when-cross-origin' }), clinic)
    .observations.length, 0);
});

test('processor with a vendor cookie in the same state gives level 4', () => {
  const r = assessPage(page('/ivf/', [state('accept', [CORTIQ], { cookies: [{ name: 'cortiq_session', domain: 'www.clinic.example' }] })],
    { referrerPolicy: 'no-referrer-when-downgrade' }), clinic);
  assert.equal(find(r, 'sensitive_transfer')[0].evidence.identifier, 'cookie:cortiq_session');
  assert.equal(find(r, 'sensitive_transfer')[0].assessment.level, 4);
});

test('non-sensitive shop page: no sensitive class, no undetermined', () => {
  const r = assessPage(page('/soffor/', [state('none', [META_TR, UNKNOWN])]), { siteHost: 'shop.example', preset: null });
  assert.equal(find(r, 'sensitive_transfer').length, 0);
  assert.deepEqual(r.undetermined, []);
  assert.equal(maxLevel(r.observations), 4);
});

test('CMP requests and first-party hosts (www, apex, subdomain) are not observations', () => {
  const r = assessPage(page('/', [state('none', [CMP, 'https://clinic.example/a.js', 'https://cdn.clinic.example/b.js', 'https://www.clinic.example/c'])]),
    clinic);
  assert.deepEqual(r.observations, []);
});

test('unparseable and non-http URLs are skipped', () => {
  const r = assessPage(page('/ivf/', [state('none', ['', '/relative.js', 'data:text/plain,x', 'blob:https://x/1', 'not a url'])]), clinic);
  assert.deepEqual([r.observations, r.undetermined], [[], []]);
});

test('one observation per class and host per state; tracking replaces request on the same host', () => {
  // /plugins/ on www.facebook.com is facebook-embed (preferences) → plain request; /tr on the same host is tracking.
  const r = assessPage(page('/', [state('none', [
    'https://www.facebook.com/plugins/like.php', META_TR, META_TR, UNKNOWN, UNKNOWN])]), clinic);
  assert.equal(find(r, 'tracking_before_consent', 'www.facebook.com').length, 1);
  assert.equal(find(r, 'request_before_consent', 'www.facebook.com').length, 0);
  assert.equal(find(r, 'request_before_consent', 'cdn.unknown-widget.example').length, 1);
});

test('measurement endpoint without identifier is tracking; a script load is a request', () => {
  const r = assessPage(page('/', [state('none', [
    'https://region1.google-analytics.com/g/collect?v=2&tid=G-TEST123456',
    'https://www.googletagmanager.com/gtag/js?id=G-TEST123456'])]), clinic);
  assert.equal(find(r, 'tracking_before_consent', 'region1.google-analytics.com')[0].hasIdentifier, false);
  assert.equal(find(r, 'request_before_consent', 'www.googletagmanager.com').length, 1);
});

test('preexisting third-party cookies and unknown identifiers (probe verdicts)', () => {
  const r = assessPage(page('/', [state('none', [], {
    preexistingCookies: [{ name: 'abc', domain: '.tracker.example' }, { name: 'own', domain: '.clinic.example' }],
    identifiers: [
      { name: 'xid', domain: null, kind: 'local_storage', longLived: true, highEntropy: true },
      { name: '_ga', domain: '.clinic.example', kind: 'cookie', longLived: true, highEntropy: true },
      { name: 'theme', domain: null, kind: 'local_storage', longLived: true, highEntropy: false },
    ],
  })]), clinic);
  assert.deepEqual(r.observations.map((o) => [o.cls, o.evidence.name, o.evidence.host, o.assessment.level]), [
    ['preexisting_cookie', 'abc', 'tracker.example', 1],
    ['unknown_identifier', 'xid', 'www.clinic.example', 2],
  ]);
});

test('evidence never carries query values', () => {
  const r = assessPage(page('/ivf/', [state('none', ['https://www.facebook.com/tr/?id=1&dl=https%3A%2F%2Fwww.clinic.example%2Fivf%2F'])]), clinic);
  assert.doesNotMatch(JSON.stringify(r.observations), /clinic\.example%2F|https%3A/);
  assert.equal(find(r, 'sensitive_transfer')[0].evidence.endpoint, '/tr/');
});

test('public view: levels 1–4 only, no sensitivity, term or category', () => {
  // Neutral path + preset: the sensitive axis comes from the preset, so any leak must come from a sensitivity field.
  const r = assessPage(page('/', [state('none', [META_TR, UNKNOWN])]), { ...clinic, preset: 'health' });
  assert.ok(r.observations.some((o) => o.cls === 'sensitive_transfer'));
  const pub = publicView(r);
  assert.ok(pub.length > 0);
  assert.ok(pub.every((o) => o.level <= 4));
  const text = JSON.stringify(pub);
  for (const banned of ['sensitive', 'category', 'term', 'health', 'fertilitet', 'ivf', 'undetermined']) {
    assert.ok(!text.includes(banned), banned);
  }
});

test('riskPageFrom: no browser result or failed states give nothing', () => {
  assert.equal(riskPageFrom({ path: '/', legacy: false, fetch: null, browser: null, failed: 'timeout' }), null);
  const p = riskPageFrom({ path: '/ivf/', legacy: false, fetch: null, failed: null, browser: { url: 'https://www.clinic.example/ivf/', cmp: null, forms: [],
    states: [
      { state: 'none', requests: [req(META_TR)], cookies: [], error: null, challenge: false },
      { state: 'reject', requests: [req(META_TR)], cookies: [], error: 'timeout', challenge: false },
      { state: 'accept', requests: [req(META_TR)], cookies: [], error: null, challenge: true },
    ] } });
  assert.deepEqual(p.states.map((s) => s.state), ['none']);
  assert.deepEqual(assessPage({ path: '/', states: [] }, clinic).observations, []);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test tests/foundation/privacy-observation-classes.test.mjs`
Expected: FAIL. It cannot find module `observation-classes.ts`.

- [ ] **Step 3: Write the implementation**

`supabase/functions/_shared/privacy-intel/observation-classes.ts`:

```ts
// supabase/functions/_shared/privacy-intel/observation-classes.ts
// Spec 2026-12-12 §2.1, §4.2: one Tracking Check page, per consent state, → classed observations with evidence and
// CortIQ's technical risk level. Evidence holds host, sanitised endpoint path, parameter names, cookie/storage names,
// matched term and category — never a cookie, storage or query value (PI spec §11.3). Inputs the probe does not
// record yet (title, h1, lang, referrer policy, cookies present before the visit, identifier verdicts) are optional:
// absent = not measured, and the class they feed is not derived. First party = the site host without "www." and its
// subdomains (no public-suffix list; a site on a sibling subdomain is treated as third party). Erasable TS only.
import type { ConsentState, ObservedRequest, PageObservation } from '../tracking-check/types.ts';
import { vendorForUrl, vendorPrivacy } from '../tracking-vendors.ts';
import type { RecipientRole } from '../tracking-vendors.ts';
import { cookieEntry } from '../cookie-registry.ts';
import { pageSensitivity } from './sensitivity-terms.ts';
import type { Art9Category, Sensitivity } from './sensitivity-terms.ts';
import { assessRisk, PUBLIC_CLASSES } from './risk.ts';
import type { ObservationClass, RiskAssessment, RiskLevel } from './risk.ts';

/** Verdict the probe computes in the browser worker; the value itself never leaves it (spec §2.1). */
export interface IdentifierVerdict { name: string; domain: string | null; kind: 'cookie' | 'local_storage'; longLived: boolean; highEntropy: boolean }
export interface RiskState {
  state: ConsentState;
  requests: ObservedRequest[];
  cookies: { name: string; domain: string }[];
  /** Cookies present before the first page load (phase 2 probe). */
  preexistingCookies?: { name: string; domain: string }[];
  identifiers?: IdentifierVerdict[];
}
export interface RiskPage {
  path: string; title?: string | null; h1?: string | null; lang?: string | null;
  /** Referrer-Policy in force on the page (header or <meta name="referrer">); absent = browser default. */
  referrerPolicy?: string | null;
  states: RiskState[];
}
export interface RiskContext { siteHost: string; preset: Art9Category | null }
export interface RiskEvidence {
  host: string; endpoint: string | null; vendorId: string | null;
  /** Names of the vendor's page parameters the request carried. */
  pageParams: string[];
  /** The page's referrer policy sends the full page address. */
  referrer: boolean;
  /** 'param:<name>' or 'cookie:<name>'. */
  identifier: string | null;
  /** Cookie or storage key name. */
  name: string | null;
  term: string | null; category: Art9Category | null;
}
export interface RiskObservation {
  cls: ObservationClass; path: string; state: ConsentState; role: RecipientRole | null; hasIdentifier: boolean;
  evidence: RiskEvidence; assessment: RiskAssessment;
}
export interface PageRisk {
  path: string; sensitivity: Sensitivity; observations: RiskObservation[];
  /** Third parties on a sensitive page for which CortIQ cannot determine whether the page address is sent. */
  undetermined: { state: ConsentState; host: string; vendorId: string | null }[];
}
export interface PublicRiskObservation {
  cls: ObservationClass; path: string; state: ConsentState; level: RiskLevel; ruleId: string; version: string;
  host: string; endpoint: string | null; vendorId: string | null; identifier: string | null; name: string | null;
}

const BEFORE_CONSENT: readonly ConsentState[] = ['none', 'reject'];
const FULL_URL_POLICIES = new Set(['unsafe-url', 'no-referrer-when-downgrade']);
/** Query parameter names that carry a visitor or browser identifier in vendor requests. */
const IDENTIFIER_PARAMS = new Set(['cid', 'uid', 'user_id', 'fbp', '_fbp', 'fbc', '_fbc', 'ttp', '_ttp']);
/** Known measurement endpoints (spec §2.1): a hit here is tracking even without an identifier parameter. */
const MEASUREMENT_ENDPOINTS: Record<string, RegExp> = { ga4: /\/(g|j)\/collect$/, meta: /^\/tr\/?$/, 'tiktok-pixel': /^\/api\/v2\/pixel/ };

const bare = (host: string) => host.toLowerCase().replace(/^\./, '');
const firstParty = (host: string, base: string) => { const h = bare(host); return h === base || h.endsWith('.' + base); };

function httpUrl(raw: string): URL | null {
  try { const u = new URL(raw); return u.protocol === 'https:' || u.protocol === 'http:' ? u : null; } catch { return null; }
}

/** Phase 2 entry point: a probe page → risk input. Failed and challenged states are left out. */
export function riskPageFrom(page: PageObservation): RiskPage | null {
  if (!page.browser) return null;
  return {
    path: page.path,
    states: page.browser.states.filter((s) => !s.error && !s.challenge)
      .map((s) => ({ state: s.state, requests: s.requests, cookies: s.cookies })),
  };
}

export function assessPage(page: RiskPage, ctx: RiskContext): PageRisk {
  const base = bare(ctx.siteHost).replace(/^www\./, '');
  const sensitivity = pageSensitivity(page, ctx.preset);
  const fullReferrer = FULL_URL_POLICIES.has((page.referrerPolicy ?? '').trim().toLowerCase());
  const observations: RiskObservation[] = [];
  const undetermined: PageRisk['undetermined'] = [];
  const seen = new Set<string>();

  const add = (cls: ObservationClass, state: ConsentState, role: RecipientRole | null, hasIdentifier: boolean,
    ev: Partial<RiskEvidence> & { host: string }) => {
    const evidence: RiskEvidence = { endpoint: null, vendorId: null, pageParams: [], referrer: false, identifier: null, name: null, term: null, category: null, ...ev };
    const key = `${cls}|${state}|${evidence.host}|${evidence.name ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    observations.push({ cls, path: page.path, state, role, hasIdentifier, evidence,
      assessment: assessRisk({ cls, sensitivity: sensitivity.level, role, hasIdentifier, consentState: state }) });
  };

  for (const s of page.states) {
    for (const c of s.preexistingCookies ?? []) {
      if (!firstParty(c.domain, base)) add('preexisting_cookie', s.state, null, true, { host: bare(c.domain), name: c.name });
    }
    for (const k of s.identifiers ?? []) {
      if (k.longLived && k.highEntropy && !cookieEntry(k.name)) {
        add('unknown_identifier', s.state, null, true, { host: bare(k.domain ?? ctx.siteHost), name: k.name });
      }
    }
    const vendorCookie = new Map<string, string>();
    for (const c of s.cookies) {
      const id = cookieEntry(c.name)?.vendorId;
      if (id && !vendorCookie.has(id)) vendorCookie.set(id, c.name);
    }
    for (const r of s.requests) {
      const u = httpUrl(r.url);
      if (!u || firstParty(u.hostname, base)) continue;
      const vendor = vendorForUrl(r.url);
      const privacy = vendor ? vendorPrivacy(vendor.id) : null;
      const role = privacy?.recipientRole?.value ?? null;
      const names = [...new Set(u.searchParams.keys())];
      const idParam = names.find((n) => IDENTIFIER_PARAMS.has(n));
      const idCookie = vendor ? vendorCookie.get(vendor.id) : undefined;
      const identifier = idParam ? `param:${idParam}` : idCookie ? `cookie:${idCookie}` : null;
      const hasIdentifier = identifier !== null;
      const ev = { host: u.hostname, endpoint: u.pathname, vendorId: vendor?.id ?? null, identifier };

      if (BEFORE_CONSENT.includes(s.state) && vendor?.kind !== 'cmp') {
        const measured = !!vendor && (vendor.category === 'analytics' || vendor.category === 'marketing')
          && (hasIdentifier || !!MEASUREMENT_ENDPOINTS[vendor.id]?.test(u.pathname));
        add(measured ? 'tracking_before_consent' : 'request_before_consent', s.state, role, hasIdentifier, ev);
      }
      if (sensitivity.level !== 'none') {
        const known = privacy?.pageParams?.names ?? null;
        const leaked = known ? names.filter((n) => known.includes(n)) : [];
        if (leaked.length || fullReferrer) {
          add('sensitive_transfer', s.state, role, hasIdentifier,
            { ...ev, pageParams: leaked, referrer: fullReferrer, term: sensitivity.term, category: sensitivity.category });
        } else if (!known && !undetermined.some((x) => x.state === s.state && x.host === u.hostname)) {
          undetermined.push({ state: s.state, host: u.hostname, vendorId: vendor?.id ?? null });
        }
      }
    }
  }
  // A host that was tracked in a state is not also listed as a plain request in that state.
  const tracked = new Set(observations.filter((o) => o.cls === 'tracking_before_consent').map((o) => `${o.state}|${o.evidence.host}`));
  const kept = observations.filter((o) => o.cls !== 'request_before_consent' || !tracked.has(`${o.state}|${o.evidence.host}`));
  return { path: page.path, sensitivity, observations: kept, undetermined };
}

export function maxLevel(obs: RiskObservation[]): RiskLevel | null {
  return obs.reduce<RiskLevel | null>((m, o) => (m === null || o.assessment.level > m ? o.assessment.level : m), null);
}

/** Spec §5: what the public Tracking Check may show — levels 1–4, no sensitivity, term, category or undetermined. */
export function publicView(r: PageRisk): PublicRiskObservation[] {
  return r.observations.filter((o) => PUBLIC_CLASSES.includes(o.cls)).map((o) => ({
    cls: o.cls, path: o.path, state: o.state, level: o.assessment.level, ruleId: o.assessment.ruleId, version: o.assessment.version,
    host: o.evidence.host, endpoint: o.evidence.endpoint, vendorId: o.evidence.vendorId, identifier: o.evidence.identifier, name: o.evidence.name,
  }));
}
```

- [ ] **Step 4: Run the tests and the type check**

Run: `node --test tests/foundation/privacy-observation-classes.test.mjs`
Expected: all PASS.
Run the type check from the header with all four files. Expected: exit 0.

- [ ] **Step 5: Document**

In `CLAUDE.md`, add this section directly after the "Privacy Intelligence registries" section:

```markdown
## Context privacy risk (added 2026-12-12)

Spec: `docs/superpowers/specs/2026-12-12-context-privacy-risk-design.md`. Phase 1 = pure code, not shown anywhere yet.

- Two axes: observation class (`preexisting_cookie` 1, `unknown_identifier` 2, `request_before_consent` 3,
  `tracking_before_consent` 4, `sensitive_transfer`) × context (page sensitivity, `VendorPrivacy.recipientRole`,
  identifier). `privacy-intel/risk.ts` `assessRisk()` is the only level function; `RISK_RULES_VERSION` travels with
  every assessment. Unknown role = own purposes; consent never lowers `sensitive_transfer` (art. 6 ≠ art. 9(2)(a)).
- `privacy-intel/sensitivity-terms.ts`: literal sv+en art. 9 terms on path/title/h1; strong = suggestion (customer
  confirms), weak or other language = check manually; `sites.sensitive_industry` preset (phase 3) confirms all pages.
  No party or religious community names.
- `privacy-intel/observation-classes.ts` `assessPage()`: page leak = the vendor's sourced `pageParams` in the request,
  or a full-URL referrer policy; no `pageParams` = "cannot determine", never "not sent". Evidence never holds values.
- Public Tracking Check: `publicView()` only (levels 1–4). Sensitivity, level 5 and suggestions are site-owner only.
- Copy: "CortIQ's technical risk assessment"; never "unlawful", "violates GDPR", "processes special-category data".
  Jurist-agent review + lawyer questions L14/L15 before any customer sees it.
```

In the spec's §9 append ` — **built 2026-12-12** (branch feat/context-privacy-risk-phase1).` to delivery step 1.

- [ ] **Step 6: Run the full suite**

Run: `npm run test:foundation`
Expected: all PASS. One known flaky test, "claiming is atomic and ordered", may fail; re-run once. Any other failure
is real.
Run: `npm run typecheck`. Expected: exit 0.

- [ ] **Step 7: Commit**

```bash
git add supabase/functions/_shared/privacy-intel/observation-classes.ts tests/foundation/privacy-observation-classes.test.mjs CLAUDE.md docs/superpowers/specs/2026-12-12-context-privacy-risk-design.md
git commit -m "feat(privacy-intel): observation classes, page risk and public view"
```

---

## Out of scope for this plan (phases 2–4 get their own plans)

- Probe:
  - record `title`, `h1`, `lang`, the referrer policy, cookies present before the first load, and identifier verdicts
    (entropy computed in the worker);
  - check event names, storing only whether a strong term matched;
  - the public report section;
  - the CI browser harness ("clinic" page).
- Logged-in product:
  - `site_sensitive_paths` and `sites.sensitive_industry` migrations with an RLS isolation test;
  - the worker writes suggestions;
  - confirm/reject UI and the Setup preset;
  - jurist-agent review.
- Storing assessments in `privacy_facts` once PI PR 3 lands.
