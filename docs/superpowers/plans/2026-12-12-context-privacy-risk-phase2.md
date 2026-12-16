# Context privacy risk — phase 2 (probe + public report section) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Tracking Check probe records what phase 1 left optional. The public Tracking Check report gains a
"CortIQ's technical risk assessment" section that shows levels 1–4 only. This is delivery step 2 of the spec.

**What the probe records:**
- the page title, first h1, `lang` and effective referrer policy;
- a long-lived / high-entropy verdict per cookie and localStorage key. The value itself never leaves the probe.

**Architecture:**
- **Probe and sanitising:** the probe (`browser-probe.js`) collects the new fields. Page text is sanitised by one
  helper in `url-sanitise.js` (`sanitisePageMeta`), which both the probe-side and the server-side sanitiser call.
- **Risk input:** `riskPageFrom()` passes the new fields into phase 1's `assessPage()`.
- **Report section:** a new `tracking-check/risk-section.ts` turns the target site into a public `RiskSection`,
  using `publicView()` (no sensitivity, term, category or level 5). The worker stores it as `summary.risk`. That is
  JSON, so no migration is needed.
- **UI:** `RiskSectionView.tsx` renders the section in `ReportView`.

**Phase 1 review fixes in this plan:**
- **M-2:** partial consent states ("Statistics only", "Marketing only") now give before-consent classes for the
  category that was not accepted.
- **M-3:** GA4 through server-side tagging on the site's own domain counts as GA4.

**Tech Stack:**
- TypeScript, limited to erasable syntax. It runs in Deno and in Node 24 type stripping.
- Plain JS for the serialised probe (`browser-probe.js`, `url-sanitise.js`).
- React 18 + shadcn/ui for the report.
- Tests use `node --test` with `node:assert/strict` and import `.ts` directly.

**Spec:** `docs/superpowers/specs/2026-12-12-context-privacy-risk-design.md`: §2.1, §4.1, §4.2, §5, §7, §8, §9
step 2. Parent spec: `docs/superpowers/specs/2026-12-02-privacy-intelligence-fact-registry-design.md` ("PI spec").
Phase 1 plan: `docs/superpowers/plans/2026-12-12-context-privacy-risk-phase1.md` (merged #267).

**Branch:** create a worktree from `main`:
`git worktree add .claude/worktrees/context-risk-p2 -b feat/context-privacy-risk-phase2 origin/main`. Work and
commit there. Never commit to `main`.

**Commands:**
- Single test file: `node --test tests/foundation/<file>.test.mjs`
- All foundation tests: `npm run test:foundation`
- Type check of the shared files. `npm run typecheck` only covers `src/`:
  ```bash
  npx tsc --noEmit --strict --target es2022 --module esnext --moduleResolution bundler --allowImportingTsExtensions --skipLibCheck --allowJs --lib es2022,dom supabase/functions/_shared/tracking-check/types.ts supabase/functions/_shared/tracking-check/sanitise-observation.ts supabase/functions/_shared/privacy-intel/observation-classes.ts supabase/functions/_shared/privacy-intel/risk.ts supabase/functions/_shared/tracking-check/risk-section.ts supabase/functions/_shared/tracking-check/worker-core.ts
  ```
  Expected: no new errors in the files this plan touches. Run it once on `main` first and note any errors that are
  already there; they are not yours. List only files that exist so far.
- Frontend: `npm run typecheck` and `npm run build`.

## Global Constraints

- **Copy:**
  - The section heading is `RISK_HEADING` ("CortIQ's technical risk assessment").
  - Every rendering ends with `DISCLAIMER`: "These are CortIQ's technical defaults, not legal advice."
  - Never write "unlawful", "illegal", "violates", "breach", "non-compliant", "compliance score" or
    "special-category data".
- **Public boundary (spec §5):**
  - The public report shows levels 1–4 only (`PUBLIC_CLASSES`).
  - It never shows sensitivity, level 5, `sensitive_transfer`, a matched term, a category, or "Very high".
  - "N pages tested." Pages not tested are not included. Never "no risk" or "no sensitive transfers".
- **Values never leave the probe (PI spec §11.3):** no cookie, storage or query value in any observation, summary or
  log. The probe computes the identifier verdict in the browser worker and sends only `{longLived, highEntropy}`.
- **Page text (spec §4.1):**
  - `title` and `h1` are at most 200 characters each.
  - Emails, phone-like digit runs and long letter+digit IDs are masked with `~`, the same way as excerpts.
  - `lang` is a BCP 47-shaped tag or null.
  - `referrerPolicy` is one of the eight standard tokens or null.
- **Probe code:**
  - Every function serialised into the probe is self-contained. It references nothing outside its own body except
    `window`, `document` and other probe functions passed through `buildProbeSource()`.
  - A new top-level helper goes in the `buildProbeSource()` toString list. A new in-page helper goes in the
    `window.__tc` object.
- **Sanitiser parity:** `sanitiseProbeOutput` (probe side) and `sanitiseObservation` (server side) must give equal
  results on the same browser observation (test-enforced). Keep both in sync.
- **Uncertainty:**
  - An absent field means "not measured": no class is derived from it.
  - Uncertainty never lowers a level.
  - A vendor without `pageParams` means "cannot determine", never "not sent".
- **Rules version:** `RISK_RULES_VERSION` changes whenever a class rule changes. This plan bumps it to `'2026.12.12-2'`.
- **Fixtures:** invented hosts only (`clinic.example`, `shop.example`, `new.example`). Never a customer site.
- **Term list:** party and religious community names never go in it (unchanged in this phase).
- **Language:** code, comments and UI copy are in English. Follow the header-comment style of the files you touch.
- **Legal review (spec §8):** the jurist agent reviews the public copy (Task 6) before the branch is merged.

## Review Focus

1. **Malformed `Referrer-Policy` header**, e.g. `unsafe-url, bogus` or `Unsafe-URL`. The last valid token wins,
   case-insensitively. A `<meta name="referrer">` overrides the header. Legacy meta keywords (`always`, `never`,
   `default`, `origin-when-crossorigin`) are mapped. All-invalid means null. → Task 2, `effectiveReferrerPolicy`
   tests.
2. **Title or h1 holding an email, phone number or order ID.** These are masked before storage on both the probe side
   and the server side, and the two sides stay in parity. → Task 1, `sanitisePageMeta` and parity tests.
3. **Page without `<title>`, `<h1>` or `lang`, or a DOM that throws.** The fields become null. The probe never fails
   a state over it. Existing fake-browser tests keep passing. → Task 2, the "bare page" probe test.
4. **Report from an older run without `summary.risk`, or a run with no browser pages.** The section is absent and the
   report renders as before. `riskSection` returns null. → Task 4 (null case) and Task 5 (`summary.risk &&` guard,
   typecheck).
5. **Partial-consent states and server-side tagging (M-2, M-3).** A marketing tool in "Statistics only" is tracking
   without consent. An analytics tool there is not. Unknown vendors in partial states are skipped. A first-party
   `/g/collect?tid=G-…` before consent is GA4 tracking. Other first-party URLs stay out. → Task 3 tests.

---

## File Structure

| File | Change | Responsibility |
|---|---|---|
| `supabase/functions/_shared/tracking-check/types.ts` | modify | `PageMeta`, `IdentifierVerdict`, `StateObservation.identifiers?`, `BrowserObservation.pageMeta?` |
| `supabase/functions/_shared/tracking-check/url-sanitise.js` | modify | `sanitisePageText`, `sanitisePageMeta` in `makeSanitiser()` |
| `supabase/functions/_shared/tracking-check/sanitise-observation.ts` | modify | server-side `pageMeta` pass |
| `supabase/functions/_shared/tracking-check/browser-probe.js` | modify | `effectiveReferrerPolicy`, `identifierVerdict`, `inPagePageMeta`, `inPageStorageVerdicts`; wiring in `observeState`, `probeMain`, `sanitiseProbeOutput`, `buildProbeSource` |
| `supabase/functions/_shared/privacy-intel/observation-classes.ts` | modify | `riskPageFrom` passes the new fields; M-2; M-3; `IdentifierVerdict` re-export |
| `supabase/functions/_shared/privacy-intel/risk.ts` | modify | version bump, `CLASS_TEXT` wording (M-2), `CLASS_TITLE` |
| `supabase/functions/_shared/tracking-vendors.ts` | modify | `vendorById()` |
| `supabase/functions/_shared/tracking-check/risk-section.ts` | create | `RiskSection`, `riskSection(target)` |
| `supabase/functions/_shared/tracking-check/report.ts` | modify | `ReportSummary.risk?` |
| `supabase/functions/_shared/tracking-check/worker-core.ts` | modify | `summary.risk` |
| `src/components/tracking-check/RiskSectionView.tsx` | create | the public section |
| `src/components/tracking-check/ReportView.tsx` | modify | render it |
| `tests/foundation/tracking-check-sanitise-observation.test.mjs` | modify | page meta + parity |
| `tests/foundation/tracking-check-browser-probe.test.mjs` | modify | helpers + fake-browser probe test |
| `tests/foundation/privacy-observation-classes.test.mjs` | modify | `riskPageFrom`, M-2, M-3 |
| `tests/foundation/tracking-check-risk-section.test.mjs` | create | section, public boundary, copy |
| `tests/foundation/tracking-check-worker-core.test.mjs` | modify | `summary.risk` stored |
| `docs/superpowers/specs/2026-12-12-context-privacy-risk-design.md` | modify | §4.2 note (M-4), §8 review result, §9 status |
| `CLAUDE.md` | modify | short "Context privacy risk" section |

**Deferred, by decision:**
- **Cookies present before the visit (`preexistingCookies`).** Every state runs in a fresh incognito context, so
  there are none. They need a "return visit" state, which belongs to PI PR 4. The field stays absent, so the
  `preexisting_cookie` class is not derived.
- **Event-name strong-term flag (spec §4.2).** It only feeds `sensitive_transfer` (level 5, logged-in only), so it
  moves to phase 3.
- **CI browser harness clinic page (spec §7).** It needs PI PR 4's `tests/fixtures/privacy-sites/` and
  `browser-service/`. Here the clinic case runs at unit level on a synthetic probe observation, through
  `riskPageFrom` → `assessPage` and `riskSection`.

---

### Task 1: Types and page-text sanitiser (both sides, in parity)

**Files:**
- Modify: `supabase/functions/_shared/tracking-check/types.ts` (after `StateObservation`, and `BrowserObservation`)
- Modify: `supabase/functions/_shared/tracking-check/url-sanitise.js` (inside `makeSanitiser`, before its `return`)
- Modify: `supabase/functions/_shared/tracking-check/sanitise-observation.ts`
- Modify: `supabase/functions/_shared/tracking-check/browser-probe.js` (`sanitiseProbeOutput` only)
- Modify: `supabase/functions/_shared/privacy-intel/observation-classes.ts` (move the `IdentifierVerdict` type)
- Test: `tests/foundation/tracking-check-sanitise-observation.test.mjs`

**Interfaces:**
- Produces:
  - In `types.ts`:
    ```ts
    export interface PageMeta { title: string | null; h1: string | null; lang: string | null; referrerPolicy: string | null }
    export interface IdentifierVerdict { name: string; domain: string | null; kind: 'cookie' | 'local_storage'; longLived: boolean; highEntropy: boolean }
    ```
  - `StateObservation.identifiers?: IdentifierVerdict[]`
  - `BrowserObservation.pageMeta?: PageMeta | null`
  - `makeSanitiser()` also returns `sanitisePageText(s: unknown): string | null` and
    `sanitisePageMeta(m: unknown): PageMeta | null`.
  - `observation-classes.ts` keeps exporting `IdentifierVerdict`, now as a re-export of the type in `types.ts`.

- [ ] **Step 1: Write the failing tests.** Append to `tests/foundation/tracking-check-sanitise-observation.test.mjs`:

```js
// Spec 2026-12-12 §4.1: the page's own title and h1, max 200 characters, sanitised like excerpts.
test('page meta: emails, phone numbers and long IDs masked; capped at 200; invalid lang and policy dropped', () => {
  const { sanitisePageMeta } = makeSanitiser();
  const m = sanitisePageMeta({
    title: 'Book IVF – call +46 70 123 45 67 or anna@example.se',
    h1: `Order ${'a1'.repeat(15)} ${'x'.repeat(300)}`,
    lang: ' sv-SE ', referrerPolicy: 'unsafe-url',
  });
  assert.equal(m.title, 'Book IVF – call ~ or ~email');
  assert.ok(m.h1.startsWith('Order ~ x'));
  assert.equal(m.h1.length, 200);
  assert.equal(m.lang, 'sv-se');
  assert.equal(m.referrerPolicy, 'unsafe-url');
  assert.deepEqual(sanitisePageMeta({ title: '   ', h1: 42, lang: 'not a lang!', referrerPolicy: 'always' }),
    { title: null, h1: null, lang: null, referrerPolicy: null });
  assert.equal(sanitisePageMeta(null), null);
  assert.equal(sanitisePageMeta('x'), null);
});

test('page meta: a personal identity number and a JWT in a title are masked', () => {
  const { sanitisePageText } = makeSanitiser();
  assert.equal(sanitisePageText('Patient 19800101-1234 results'), 'Patient ~ results');
  assert.doesNotMatch(sanitisePageText('Token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc'), /eyJ/);
  assert.equal(sanitisePageText('Fertility treatment'), 'Fertility treatment');
});

test('stored browser observation: page meta sanitised on both sides, in parity', () => {
  const obs = () => ({ ...browserObs(), pageMeta: { title: 'Mail anna@example.se', h1: 'Call 070-123 45 67', lang: 'en', referrerPolicy: 'no-referrer-when-downgrade' } });
  const server = sanitiseObservation(obs());
  assert.doesNotMatch(JSON.stringify(server), LEAK);
  assert.equal(server.pageMeta.h1, 'Call ~');
  assert.deepEqual(sanitiseProbeOutput(obs(), makeSanitiser()), server);
});

test('identifier verdicts pass through both sanitisers unchanged (names and booleans only)', () => {
  const ids = [{ name: 'xid', domain: null, kind: 'local_storage', longLived: true, highEntropy: true }];
  const obs = () => ({ ...browserObs(), states: browserObs().states.map((s) => ({ ...s, identifiers: ids })) });
  assert.deepEqual(sanitiseObservation(obs()).states[0].identifiers, ids);
  assert.deepEqual(sanitiseProbeOutput(obs(), makeSanitiser()), sanitiseObservation(obs()));
});

test('an observation without pageMeta gets none added (older probe sources)', () => {
  assert.equal('pageMeta' in sanitiseObservation(browserObs()), false);
  assert.equal('pageMeta' in sanitiseProbeOutput(browserObs(), makeSanitiser()), false);
});
```

- [ ] **Step 2: Run the tests and check they fail.**
  - Run: `node --test tests/foundation/tracking-check-sanitise-observation.test.mjs`
  - Expected: FAIL with `sanitisePageMeta is not a function` and the `pageMeta` assertions.

- [ ] **Step 3: Add the types.** In `types.ts`:
  - Add `/** Absent in observations from before phase 2 of context privacy risk. */ identifiers?: IdentifierVerdict[];`
    as the last field of `StateObservation`.
  - Add `/** The page's own title/h1/lang and effective referrer policy (spec 2026-12-12 §4.1–4.2). Absent in older
    observations. */ pageMeta?: PageMeta | null;` as the last field of `BrowserObservation`.
  - Add these two interfaces just above `StateObservation`:

```ts
/** Probe verdict on one cookie or localStorage key: only these booleans leave the browser, never the value
 * (spec 2026-12-12 §2.1, PI spec §11.3). domain is null for localStorage (the page's own origin). */
export interface IdentifierVerdict { name: string; domain: string | null; kind: 'cookie' | 'local_storage'; longLived: boolean; highEntropy: boolean }

/** The page's own text and referrer policy, sanitised (spec 2026-12-12 §4.1–4.2). null = not found on the page. */
export interface PageMeta { title: string | null; h1: string | null; lang: string | null; referrerPolicy: string | null }
```

  In `observation-classes.ts`:
  - Delete the local `export interface IdentifierVerdict …` line and its doc comment.
  - Change the first import to
    `import type { ConsentState, IdentifierVerdict, ObservedRequest, PageObservation } from '../tracking-check/types.ts';`
  - Add `export type { IdentifierVerdict };` right below the imports.

- [ ] **Step 4: Add the sanitiser helpers.** In `url-sanitise.js`, inside `makeSanitiser()`, after `sanitiseText`
  and before `return`, add the code below. Then change the return line to
  `return { sanitiseUrl, sanitiseText, containsEmail, sanitisePageText, sanitisePageMeta };`.

```js
  // Spec 2026-12-12 §4.1: the page's own title/h1, sanitised like excerpts. Phone-like digit runs (also dates and
  // number ranges — masking too much is the safe side) and long letter+digit IDs become '~'. Max 200 characters.
  function sanitisePageText(s) {
    if (typeof s !== 'string') return null;
    const out = sanitiseText(s)
      .replace(/\+?\d[\d\s().-]{5,}\d/g, '~')
      .replace(/[A-Za-z0-9_-]{24,}/g, (m) => (/\d/.test(m) && /[A-Za-z]/.test(m) ? '~' : m))
      .replace(/\s+/g, ' ').trim().slice(0, 200);
    return out || null;
  }

  const REFERRER_POLICIES = ['no-referrer', 'no-referrer-when-downgrade', 'origin', 'origin-when-cross-origin',
    'same-origin', 'strict-origin', 'strict-origin-when-cross-origin', 'unsafe-url'];
  function sanitisePageMeta(m) {
    if (!m || typeof m !== 'object') return null;
    const lang = typeof m.lang === 'string' ? m.lang.trim().toLowerCase() : '';
    return {
      title: sanitisePageText(m.title),
      h1: sanitisePageText(m.h1),
      lang: /^[a-z]{2,3}(-[a-z0-9]{1,8})*$/.test(lang) ? lang : null,
      referrerPolicy: REFERRER_POLICIES.includes(m.referrerPolicy) ? m.referrerPolicy : null,
    };
  }
```

- [ ] **Step 5: Wire both sanitisers.**
  - In `sanitise-observation.ts`, change the destructuring to
    `const { sanitiseUrl, sanitiseText, sanitisePageMeta } = makeSanitiser();`.
  - In `sanitiseObservation`, replace the `'states' in o` branch's return with the code below. `PageMeta` is a new
    type import from `./types.ts`.

```ts
    return {
      ...b, url: sanitiseUrl(b.url), states: Array.isArray(b.states) ? b.states.map(sanitiseState) : b.states,
      ...('pageMeta' in b ? { pageMeta: sanitisePageMeta(b.pageMeta) as PageMeta | null } : {}),
    } as T;
```

  In `browser-probe.js`, change the `return` line of `sanitiseProbeOutput` to:

```js
  return { ...data, url: s.sanitiseUrl(data.url), states: data.states.map(st), ...('pageMeta' in data ? { pageMeta: s.sanitisePageMeta(data.pageMeta) } : {}) };
```

  Also add this sentence to the doc comments of both `sanitiseState` (server) and `sanitiseProbeOutput` (probe):
  "`identifiers` carries names and booleans only and passes through; `pageMeta` goes through
  `makeSanitiser().sanitisePageMeta` on both sides."

- [ ] **Step 6: Run the tests and check they pass.**
  - Run: `node --test tests/foundation/tracking-check-sanitise-observation.test.mjs tests/foundation/privacy-observation-classes.test.mjs`
  - Expected: PASS, including the existing parity test.

- [ ] **Step 7: Commit.**

```bash
git add supabase/functions/_shared/tracking-check/types.ts supabase/functions/_shared/tracking-check/url-sanitise.js supabase/functions/_shared/tracking-check/sanitise-observation.ts supabase/functions/_shared/tracking-check/browser-probe.js supabase/functions/_shared/privacy-intel/observation-classes.ts tests/foundation/tracking-check-sanitise-observation.test.mjs
git commit -m "feat(tracking-check): page meta and identifier verdict types, page-text sanitiser on both sides"
```

---

### Task 2: Probe records page meta and identifier verdicts

**Files:**
- Modify: `supabase/functions/_shared/tracking-check/browser-probe.js`
- Test: `tests/foundation/tracking-check-browser-probe.test.mjs`

**Interfaces:**
- Consumes: `PageMeta` and `IdentifierVerdict` shapes (Task 1). `sanitiseProbeOutput` already sanitises `pageMeta`.
- Produces (exported from `browser-probe.js`):
  - `effectiveReferrerPolicy(header: string|null|undefined, metas: string[]|null|undefined): string|null`
  - `identifierVerdict(value: unknown, lifetimeSec: number|null): { longLived: boolean; highEntropy: boolean }`
  - `inPagePageMeta(): { title: string|null; h1: string|null; lang: string|null; metaReferrer: string[] }`
  - `inPageStorageVerdicts(): IdentifierVerdict[]`
  - The probe result `data` gains a top-level `pageMeta` (from the first state that read one), and each state gains
    `identifiers` (≤300).

- [ ] **Step 1: Write the failing tests.**
  - Add `effectiveReferrerPolicy, identifierVerdict, inPagePageMeta, inPageStorageVerdicts` to the import list at
    the top of `tests/foundation/tracking-check-browser-probe.test.mjs`.
  - Append the tests below.
  - Extend the fake browser at the three marked places:

```js
// ── context privacy risk phase 2: page meta and identifier verdicts ───────────────────────

test('effectiveReferrerPolicy: last valid header token wins, meta overrides, legacy meta keywords mapped', () => {
  assert.equal(effectiveReferrerPolicy(null, []), null);
  assert.equal(effectiveReferrerPolicy('unsafe-url, bogus', []), 'unsafe-url');
  assert.equal(effectiveReferrerPolicy('no-referrer, Strict-Origin', null), 'strict-origin');
  assert.equal(effectiveReferrerPolicy('bogus', ['']), null);
  assert.equal(effectiveReferrerPolicy('strict-origin-when-cross-origin', ['unsafe-url']), 'unsafe-url');
  assert.equal(effectiveReferrerPolicy('unsafe-url', ['no-referrer', 'nonsense']), 'no-referrer');
  assert.equal(effectiveReferrerPolicy(null, ['always']), 'unsafe-url');
  assert.equal(effectiveReferrerPolicy(null, ['never']), 'no-referrer');
  assert.equal(effectiveReferrerPolicy(null, ['default']), 'strict-origin-when-cross-origin');
  assert.equal(effectiveReferrerPolicy(null, ['origin-when-crossorigin']), 'origin-when-cross-origin');
});

test('identifierVerdict: long-lived from lifetime, high entropy from the value; never returns the value', () => {
  const DAY = 24 * 3600;
  assert.deepEqual(identifierVerdict('3f9a1c7e5b2d4f6a8c0e1b3d5f7a9c2e', 400 * DAY), { longLived: true, highEntropy: true });
  assert.deepEqual(identifierVerdict('123e4567-e89b-12d3-a456-426614174000', Infinity), { longLived: true, highEntropy: true });
  assert.deepEqual(identifierVerdict('3f9a1c7e5b2d4f6a8c0e1b3d5f7a9c2e', null), { longLived: false, highEntropy: true });
  assert.deepEqual(identifierVerdict('3f9a1c7e5b2d4f6a8c0e1b3d5f7a9c2e', 29 * DAY), { longLived: false, highEntropy: true });
  assert.equal(identifierVerdict('consent-given-v2-accepted-all', Infinity).highEntropy, false);
  assert.equal(identifierVerdict('1702400000000', Infinity).highEntropy, false);
  assert.equal(identifierVerdict('aaaaaaaaaaaaaaaa1111', Infinity).highEntropy, false);
  assert.equal(identifierVerdict('{"necessary":true,"analytics":false,"v":2}', Infinity).highEntropy, false);
  assert.equal(identifierVerdict('%7B%22id%22%3A%223f9a1c7e5b2d4f6a8c0e1b3d%22%7D', Infinity).highEntropy, true, 'URL-encoded JSON with an id');
  assert.equal(identifierVerdict('%E0%A4%A', Infinity).highEntropy, false, 'malformed encoding does not throw');
  assert.deepEqual(identifierVerdict(null, Infinity), { longLived: true, highEntropy: false });
});

test('inPagePageMeta reads title, first h1, lang and meta referrer; tolerates a bare DOM', () => {
  const metas = [{ getAttribute: (n) => ({ name: 'Referrer', content: 'unsafe-url' })[n] ?? null }, { getAttribute: (n) => ({ name: 'viewport' })[n] ?? null }];
  globalThis.window = { document: {
    title: '  IVF   treatment ', querySelector: (s) => (s === 'h1' ? { textContent: ' Fertility\n clinic ' } : null),
    documentElement: { getAttribute: (n) => (n === 'lang' ? 'sv-SE' : null) },
    getElementsByTagName: (t) => (t === 'meta' ? metas : []),
  } };
  assert.deepEqual(inPagePageMeta(), { title: 'IVF treatment', h1: 'Fertility clinic', lang: 'sv-SE', metaReferrer: ['unsafe-url'] });
  globalThis.window = { document: { title: '', querySelector: () => { throw new Error('x'); }, documentElement: {} } };
  assert.deepEqual(inPagePageMeta(), { title: null, h1: null, lang: null, metaReferrer: [] });
  delete globalThis.window;
});

test('inPageStorageVerdicts: localStorage only, names and booleans only', () => {
  const values = { xid: '3f9a1c7e5b2d4f6a8c0e1b3d5f7a9c2e', theme: 'dark' };
  globalThis.window = {
    localStorage: { length: 2, key: (i) => Object.keys(values)[i], getItem: (k) => values[k] },
    sessionStorage: { length: 1, key: () => 'sess', getItem: () => '3f9a1c7e5b2d4f6a8c0e1b3d5f7a9c2e' },
    __tc: { verdict: identifierVerdict },
  };
  assert.deepEqual(inPageStorageVerdicts(), [
    { name: 'xid', domain: null, kind: 'local_storage', longLived: true, highEntropy: true },
    { name: 'theme', domain: null, kind: 'local_storage', longLived: true, highEntropy: false },
  ]);
  globalThis.window = { get localStorage() { throw new Error('blocked'); }, __tc: { verdict: identifierVerdict } };
  assert.deepEqual(inPageStorageVerdicts(), []);
  delete globalThis.window;
});

test('probe: page meta from the page and header, identifier verdicts per state, no values in the output', async () => {
  const mod = await import('data:text/javascript,' + encodeURIComponent(buildProbeSource()));
  const far = Date.now() / 1000 + 400 * 24 * 3600;
  const browser = fakeBrowser(() => [{
    headers: { 'referrer-policy': 'no-referrer-when-downgrade' },
    title: 'Book IVF – anna@example.se', h1: 'IVF', lang: 'en',
    cookies: [{ name: 'vid', domain: '.tracker.example', value: '3f9a1c7e5b2d4f6a8c0e1b3d5f7a9c2e', expires: far }],
    storage: ['xid'], storageValues: { xid: '123e4567-e89b-12d3-a456-426614174000' },
  }]);
  const res = await mod.default({ page: { browser: () => browser }, context: { url: 'https://new.example/', states: ['none'], basicAuth: null, uaToken: 'CortIQ-TrackingCheck' } });
  assert.deepEqual(res.data.pageMeta, { title: 'Book IVF – ~email', h1: 'IVF', lang: 'en', referrerPolicy: 'no-referrer-when-downgrade' });
  assert.deepEqual(res.data.states[0].identifiers, [
    { name: 'vid', domain: '.tracker.example', kind: 'cookie', longLived: true, highEntropy: true },
    { name: 'xid', domain: null, kind: 'local_storage', longLived: true, highEntropy: true },
  ]);
  assert.doesNotMatch(JSON.stringify(res.data), /3f9a1c7e5b2d|123e4567|anna@/);
});

test('probe: a bare page gives null page meta fields and session cookies are not long-lived', async () => {
  const out = await probe(['none'], { none: [{ cookies: [{ name: 's', value: '3f9a1c7e5b2d4f6a8c0e1b3d5f7a9c2e' }] }] });
  assert.deepEqual(out.none.identifiers, [{ name: 's', domain: '.new.example', kind: 'cookie', longLived: false, highEntropy: true }]);
  const mod = await import('data:text/javascript,' + encodeURIComponent(buildProbeSource()));
  const res = await mod.default({ page: { browser: () => fakeBrowser(() => [{}]) }, context: { url: 'https://new.example/', states: ['none'], basicAuth: null, uaToken: 'x' } });
  assert.deepEqual(res.data.pageMeta, { title: null, h1: null, lang: null, referrerPolicy: null });
});
```

  Fake-browser changes inside `fakeBrowser` → `load(spec)`:
  1. Replace the `localStorage:` entry with
     `localStorage: { length: keys.length, key: (i) => keys[i], getItem: (k) => (spec.storageValues ?? {})[k] ?? null }`.
  2. In `win.document`:
     - change `title: ''` to `title: spec.title ?? ''`;
     - change `querySelector: () => null` to `querySelector: (s) => (s === 'h1' && spec.h1 ? { textContent: spec.h1 } : null)`;
     - change `documentElement: { outerHTML: '<html></html>' }` to
       `documentElement: { outerHTML: '<html></html>', getAttribute: (n) => (n === 'lang' ? spec.lang ?? null : null) }`;
     - add `getElementsByTagName: (t) => (t === 'meta' ? (spec.metaReferrer ?? []).map((c) => ({ getAttribute: (n) => ({ name: 'referrer', content: c })[n] ?? null })) : [])`.
  3. Change `return { status: () => spec.status ?? 200 };` to
     `return { status: () => spec.status ?? 200, headers: () => spec.headers ?? {} };`.

- [ ] **Step 2: Run the tests and check they fail.**
  - Run: `node --test tests/foundation/tracking-check-browser-probe.test.mjs`
  - Expected: FAIL. The new imports are undefined, and `res.data.pageMeta` is undefined.

- [ ] **Step 3: Add the four helpers.** Put them in `browser-probe.js` after `inPageCollect`:

```js
/**
 * The referrer policy in force for the page's own requests (spec 2026-12-12 §4.2): the last valid token of the
 * Referrer-Policy header, overridden by each <meta name="referrer"> in document order (last valid one wins). Legacy
 * meta keywords are mapped as the HTML standard does. null = none valid (browser default, which sends only the origin
 * cross-site). Serialised into the probe: must not reference anything outside its body.
 */
export function effectiveReferrerPolicy(header, metas) {
  const VALID = ['no-referrer', 'no-referrer-when-downgrade', 'origin', 'origin-when-cross-origin',
    'same-origin', 'strict-origin', 'strict-origin-when-cross-origin', 'unsafe-url'];
  const LEGACY = { never: 'no-referrer', default: 'strict-origin-when-cross-origin', always: 'unsafe-url', 'origin-when-crossorigin': 'origin-when-cross-origin' };
  const lastValid = (raw, legacy) => {
    let found = null;
    for (const part of String(raw || '').split(',')) {
      const t = part.trim().toLowerCase();
      if (VALID.includes(t)) found = t;
      else if (legacy && LEGACY[t]) found = LEGACY[t];
    }
    return found;
  };
  let policy = lastValid(header, false);
  for (const m of metas || []) { const v = lastValid(m, true); if (v) policy = v; }
  return policy;
}

/**
 * Verdict on one stored value (spec 2026-12-12 §2.1): long-lived = 30 days or more (null = session cookie,
 * Infinity = localStorage); high entropy = a UUID, or an alphanumeric run of 16+ characters with letters and digits
 * and at least 3 bits of Shannon entropy per character. Digit-only values (timestamps, counters) never count.
 * Only the two booleans leave the probe, never the value. Serialised: must not reference anything outside its body.
 */
export function identifierVerdict(value, lifetimeSec) {
  const LONG_LIVED_SEC = 30 * 24 * 3600;
  const longLived = typeof lifetimeSec === 'number' && lifetimeSec >= LONG_LIVED_SEC;
  let s = typeof value === 'string' ? value : '';
  try { s = decodeURIComponent(s); } catch (e) { /* keep raw */ }
  s = s.slice(0, 4096);
  const entropy = (t) => {
    const n = {};
    for (const ch of t) n[ch] = (n[ch] || 0) + 1;
    let h = 0;
    for (const k of Object.keys(n)) { const p = n[k] / t.length; h -= p * Math.log2(p); }
    return h;
  };
  const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(s);
  const highEntropy = uuid || s.split(/[^A-Za-z0-9]+/).some((t) => t.length >= 16 && /\d/.test(t) && /[A-Za-z]/.test(t) && entropy(t) >= 3);
  return { longLived, highEntropy };
}

/** in-page: the page's title, first h1, lang and <meta name="referrer"> contents, raw (sanitised before it leaves the
 * probe). A DOM that throws gives nulls, never an error. */
export function inPagePageMeta() {
  const d = window.document || {};
  const text = (s) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, 1000) : '');
  let h1 = '';
  try { const el = d.querySelector('h1'); h1 = el ? text(el.textContent) : ''; } catch (e) { /* DOM not readable */ }
  let lang = '';
  try { lang = text(d.documentElement.getAttribute('lang')); } catch (e) { /* no lang */ }
  const metaReferrer = [];
  try {
    const metas = d.getElementsByTagName('meta');
    for (let i = 0; i < metas.length && metaReferrer.length < 20; i++) {
      if (String(metas[i].getAttribute('name') || '').toLowerCase() === 'referrer') metaReferrer.push(String(metas[i].getAttribute('content') || ''));
    }
  } catch (e) { /* DOM not readable */ }
  return { title: text(d.title) || null, h1: h1 || null, lang: lang || null, metaReferrer };
}

/** in-page: identifier verdicts for localStorage keys (sessionStorage is not persistent). Uses window.__tc.verdict. */
export function inPageStorageVerdicts() {
  const out = [];
  try {
    const ls = window.localStorage;
    for (let i = 0; i < ls.length && out.length < 150; i++) {
      const name = ls.key(i);
      const v = window.__tc.verdict(ls.getItem(name), Infinity);
      out.push({ name, domain: null, kind: 'local_storage', longLived: v.longLived, highEntropy: v.highEntropy });
    }
  } catch (e) { /* storage blocked */ }
  return out;
}
```

- [ ] **Step 4: Wire them into `observeState`, `probeMain` and `buildProbeSource`.**
  - In `observeState`:
    1. Add `identifiers: []` to the initial `out` object, after `frameStorage: []`.
    2. After `let html = '';` add `let pageMeta = null;`.
    3. Change the challenge early return to `return { out, cmp, html, pageMeta };` and the final
       `return { out, cmp, html };` to `return { out, cmp, html, pageMeta };`.
    4. Right after `cmp = await p.evaluate(() => window.__tc.detect());` add:

       ```js
           // Page text and referrer policy of the first load (spec 2026-12-12 §4.1–4.2); sanitised in sanitiseProbeOutput.
           const meta = await p.evaluate(() => window.__tc.pageMeta());
           const policyHeader = res && typeof res.headers === 'function' ? (res.headers() || {})['referrer-policy'] : null;
           pageMeta = { title: meta.title, h1: meta.h1, lang: meta.lang, referrerPolicy: effectiveReferrerPolicy(policyHeader, meta.metaReferrer) };
       ```

    5. After the line `out.keptCookies = …` add:

       ```js
           // Identifier verdicts: the value and expiry are read here and never leave the probe (spec 2026-12-12 §2.1).
           const nowSec = Date.now() / 1000;
           const lifetime = (c) => (c.session || !(c.expires > 0) ? null : c.expires - nowSec);
           const cookieVerdicts = cookies.slice(0, 150).map((c) => {
             const v = identifierVerdict(c.value, lifetime(c));
             return { name: c.name, domain: c.domain, kind: 'cookie', longLived: v.longLived, highEntropy: v.highEntropy };
           });
           out.identifiers = [...cookieVerdicts, ...(await p.evaluate(() => window.__tc.storageVerdicts()))].slice(0, 300);
       ```

  - In `probeMain`, inside the object passed to `sanitiseProbeOutput`, add
    `pageMeta: results.map((r) => r.pageMeta).find(Boolean) || null,` after the `cmp:` line.
  - In `buildProbeSource`:
    - Add `, pageMeta: ${inPagePageMeta}, storageVerdicts: ${inPageStorageVerdicts}, verdict: ${identifierVerdict}`
      to the end of the `window.__tc = { … }` object, just before ` };`.
    - Add `effectiveReferrerPolicy.toString(),` and `identifierVerdict.toString(),` to the array, after
      `joinScripts.toString(),`.

- [ ] **Step 5: Run the tests and check they pass.**
  - Run: `node --test tests/foundation/tracking-check-browser-probe.test.mjs tests/foundation/tracking-check-sanitise-observation.test.mjs`
  - Expected: PASS. All earlier fake-browser tests pass unchanged.

- [ ] **Step 6: Commit.**

```bash
git add supabase/functions/_shared/tracking-check/browser-probe.js tests/foundation/tracking-check-browser-probe.test.mjs
git commit -m "feat(tracking-check): probe records title/h1/lang, referrer policy and identifier verdicts"
```

---

### Task 3: Risk input from the probe, partial consent states (M-2), server-side GA4 (M-3)

**Files:**
- Modify: `supabase/functions/_shared/privacy-intel/observation-classes.ts`
- Modify: `supabase/functions/_shared/privacy-intel/risk.ts`
- Modify: `supabase/functions/_shared/tracking-vendors.ts` (after `vendorForName`)
- Test: `tests/foundation/privacy-observation-classes.test.mjs`

**Interfaces:**
- Consumes: `BrowserObservation.pageMeta?` and `StateObservation.identifiers?` (Task 1).
- Produces:
  - `riskPageFrom(page)` now fills `title`, `h1`, `lang`, `referrerPolicy` and per-state `identifiers` when present.
  - `vendorById(id: string): Vendor | null` in `tracking-vendors.ts`.
  - `RISK_RULES_VERSION = '2026.12.12-2'`.
  - `CLASS_TITLE: Record<ObservationClass, string>` in `risk.ts`.

- [ ] **Step 1: Write the failing tests.** Append to `tests/foundation/privacy-observation-classes.test.mjs`:

```js
// ── phase 2: probe fields, partial consent states (M-2), server-side GA4 (M-3) ────────────

test('riskPageFrom passes page meta and identifier verdicts from the probe', () => {
  const ids = [{ name: 'xid', domain: null, kind: 'local_storage', longLived: true, highEntropy: true }];
  const p = riskPageFrom({ path: '/ivf/', legacy: false, fetch: null, failed: null, browser: {
    url: 'https://www.clinic.example/ivf/', cmp: null, forms: [],
    pageMeta: { title: 'IVF', h1: 'Fertility', lang: 'sv', referrerPolicy: 'unsafe-url' },
    states: [{ state: 'none', requests: [], cookies: [], identifiers: ids, error: null, challenge: false }] } });
  assert.deepEqual([p.title, p.h1, p.lang, p.referrerPolicy], ['IVF', 'Fertility', 'sv', 'unsafe-url']);
  assert.deepEqual(p.states[0].identifiers, ids);
  const old = riskPageFrom({ path: '/', legacy: false, fetch: null, failed: null, browser: { url: 'https://www.clinic.example/', cmp: null, forms: [],
    states: [{ state: 'none', requests: [], cookies: [], error: null, challenge: false }] } });
  assert.equal('title' in old, false, 'absent = not measured');
  assert.equal('identifiers' in old.states[0], false);
});

test('M-2: in "Statistics only" a marketing tool is tracking without consent; analytics and unknown vendors are not', () => {
  const r = assessPage(page('/', [state('analytics_only', [META_TR, GA4_HIT, UNKNOWN])]), clinic);
  assert.deepEqual(r.observations.map((o) => [o.cls, o.evidence.host, o.state]),
    [['tracking_before_consent', 'www.facebook.com', 'analytics_only']]);
  assert.equal(r.observations[0].assessment.level, 4);
});

test('M-2: in "Marketing only" an analytics tool is tracking without consent', () => {
  const r = assessPage(page('/', [state('marketing_only', [META_TR, GA4_HIT])]), clinic);
  assert.deepEqual(r.observations.map((o) => [o.cls, o.evidence.host]),
    [['tracking_before_consent', 'region1.google-analytics.com']]);
});

test('M-3: a GA4 hit through server-side tagging on the own domain is GA4 tracking before consent', () => {
  const r = assessPage(page('/', [state('none', [
    'https://sgtm.clinic.example/g/collect?v=2&tid=G-TEST123456&cid=~',
    'https://www.clinic.example/g/collect?v=2&cid=~',
    'https://clinic.example/collect?tid=G-TEST123456'])]), clinic);
  assert.deepEqual(r.observations.map((o) => [o.cls, o.evidence.host, o.evidence.vendorId, o.evidence.identifier]),
    [['tracking_before_consent', 'sgtm.clinic.example', 'ga4', 'param:cid']]);
});

test('rules version is bumped for the M-2/M-3 rule changes', () => {
  const r = assessPage(page('/', [state('none', [META_TR])]), clinic);
  assert.equal(r.observations[0].assessment.version, '2026.12.12-2');
});
```

  Also append to `tests/foundation/privacy-risk.test.mjs`:
  - add `CLASS_TITLE, CLASS_TEXT, OBSERVATION_CLASSES` to its import from `risk.ts` if they are missing;
  - append this test:

```js
test('every class has a title and a text; before-consent texts cover a category not accepted (M-2)', () => {
  for (const c of OBSERVATION_CLASSES) {
    assert.ok(CLASS_TITLE[c] && CLASS_TEXT[c], c);
  }
  assert.match(CLASS_TEXT.request_before_consent, /category the visitor did not accept/);
  assert.match(CLASS_TEXT.tracking_before_consent, /category the visitor did not accept/);
});
```

- [ ] **Step 2: Run the tests and check they fail.**
  - Run: `node --test tests/foundation/privacy-observation-classes.test.mjs tests/foundation/privacy-risk.test.mjs`
  - Expected: FAIL on the five new observation tests and the `CLASS_TITLE` test.

- [ ] **Step 3: Add `vendorById` to `tracking-vendors.ts`.** Put it after `vendorForName`:

```ts
export function vendorById(id: string): Vendor | null {
  return TRACKING_VENDORS.find((v) => v.id === id) ?? null;
}
```

- [ ] **Step 4: Update `risk.ts`.**
  - Change `RISK_RULES_VERSION` to `'2026.12.12-2'`.
  - Replace the two before-consent entries in `CLASS_TEXT` with:

```ts
  request_before_consent: "The page contacted another company's server before the visitor agreed (no choice made yet, after refusing, or for a category the visitor did not accept). Check what the request is for and on what basis it is sent.",
  tracking_before_consent: 'A statistics or marketing tool was contacted before the visitor agreed (no choice made yet, after refusing, or for a category the visitor did not accept), with an identifier or at its measurement endpoint.',
```

  After `CLASS_TEXT`, add:

```ts
/** Short row titles for reports. */
export const CLASS_TITLE: Record<ObservationClass, string> = {
  preexisting_cookie: 'Cookie from another domain before the visit',
  unknown_identifier: 'Unknown long-lived identifier',
  request_before_consent: 'Request without consent',
  tracking_before_consent: 'Tracking without consent',
  sensitive_transfer: 'Page address sent from a possibly sensitive page',
};
```

- [ ] **Step 5: Update `observation-classes.ts`.**
  - Change the header comment's sentence starting with "Inputs the probe does not record yet" to:
    "Inputs the probe may lack (title, h1, lang, referrer policy and identifier verdicts in older runs; cookies present
    before the visit until PI PR 4) are optional: absent = not measured, and the class they feed is not derived."
  - Add `vendorById` to the import from `'../tracking-vendors.ts'`.
  - Replace `riskPageFrom` with:

```ts
/** A probe page → risk input. Failed and challenged states are left out; absent probe fields stay absent. */
export function riskPageFrom(page: PageObservation): RiskPage | null {
  if (!page.browser) return null;
  const m = page.browser.pageMeta;
  return {
    path: page.path,
    ...(m ? { title: m.title, h1: m.h1, lang: m.lang, referrerPolicy: m.referrerPolicy } : {}),
    states: page.browser.states.filter((s) => !s.error && !s.challenge)
      .map((s) => ({ state: s.state, requests: s.requests, cookies: s.cookies, ...(s.identifiers ? { identifiers: s.identifiers } : {}) })),
  };
}
```

  Add these constants below `MEASUREMENT_ENDPOINTS`:

```ts
/** M-2: in a partial consent state, the category the visitor did not accept. */
const NOT_GRANTED: Partial<Record<ConsentState, 'analytics' | 'marketing'>> = { analytics_only: 'marketing', marketing_only: 'analytics' };
/** M-3: a GA4 hit through server-side tagging on the site's own domain (same test as the probe's ga4Hit). */
const isSstGa4Hit = (u: URL) => u.pathname === '/g/collect' && /^(G|GT)-/i.test(u.searchParams.get('tid') ?? '');
```

  In `assessPage`, replace the start of the request loop:

```ts
    for (const r of s.requests) {
      const u = httpUrl(r.url);
      if (!u || firstParty(u.hostname, base)) continue;
      const vendor = vendorForUrl(r.url);
```

  with:

```ts
    for (const r of s.requests) {
      const u = httpUrl(r.url);
      if (!u) continue;
      const sst = firstParty(u.hostname, base) && isSstGa4Hit(u);
      if (firstParty(u.hostname, base) && !sst) continue;
      const vendor = sst ? vendorById('ga4') : vendorForUrl(r.url);
```

  Then replace the before-consent block:

```ts
      if (BEFORE_CONSENT.includes(s.state) && vendor?.kind !== 'cmp') {
```

  with:

```ts
      const notGranted = NOT_GRANTED[s.state];
      const withoutConsent = BEFORE_CONSENT.includes(s.state) || (!!notGranted && vendor?.category === notGranted);
      if (withoutConsent && vendor?.kind !== 'cmp') {
```

  The body of that block is unchanged. Do not touch the `sensitivity.level !== 'none'` block. A server-side GA4 hit
  on a sensitive page is assessed with GA4's `pageParams`, like any GA4 hit.

- [ ] **Step 6: Run the tests and check they pass.**
  - Run: `node --test tests/foundation/privacy-observation-classes.test.mjs tests/foundation/privacy-risk.test.mjs tests/foundation/privacy-sensitivity-terms.test.mjs`
  - Expected: PASS. Earlier tests are unchanged. `'after accept … no before-consent classes'` still passes, because
    `accept` has no not-granted category.

- [ ] **Step 7: Run the type check and commit.**
  - Run the type-check command from the header on `observation-classes.ts`, `risk.ts` and `types.ts`. Expected: no
    new errors.

```bash
git add supabase/functions/_shared/privacy-intel/observation-classes.ts supabase/functions/_shared/privacy-intel/risk.ts supabase/functions/_shared/tracking-vendors.ts tests/foundation/privacy-observation-classes.test.mjs tests/foundation/privacy-risk.test.mjs
git commit -m "feat(privacy-intel): risk input from probe fields, partial consent states (M-2), server-side GA4 (M-3)"
```

---

### Task 4: Public risk section in the run summary

**Files:**
- Create: `supabase/functions/_shared/tracking-check/risk-section.ts`
- Modify: `supabase/functions/_shared/tracking-check/report.ts` (`ReportSummary`)
- Modify: `supabase/functions/_shared/tracking-check/worker-core.ts` (finalize, after `summary.scripts`)
- Create: `tests/foundation/tracking-check-risk-section.test.mjs`
- Modify: `tests/foundation/tracking-check-worker-core.test.mjs`

**Interfaces:**
- Consumes:
  - `riskPageFrom`, `assessPage`, `publicView` and `PublicRiskObservation` from `observation-classes.ts`;
  - `RISK_HEADING` and `RISK_RULES_VERSION` from `risk.ts`.
- Produces:
  ```ts
  export interface RiskSection { heading: string; version: string; pagesTested: number; observations: PublicRiskObservation[]; truncated: boolean }
  export const RISK_SECTION_MAX = 500;
  export function riskSection(target: SiteObservation): RiskSection | null
  ```
  It also adds `ReportSummary.risk?: RiskSection`.

- [ ] **Step 1: Write the failing tests.** Create `tests/foundation/tracking-check-risk-section.test.mjs`:

```js
// Spec 2026-12-12 §5, §7: the public Tracking Check risk section shows levels 1–4 only — never sensitivity, level 5,
// a matched term or a category. Fixtures are invented (new.example), never a customer site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { riskSection, RISK_SECTION_MAX } from '../../supabase/functions/_shared/tracking-check/risk-section.ts';
import { assessPage, riskPageFrom } from '../../supabase/functions/_shared/privacy-intel/observation-classes.ts';
import { PUBLIC_CLASSES, RISK_HEADING, RISK_RULES_VERSION } from '../../supabase/functions/_shared/privacy-intel/risk.ts';
import { page, req, site, st } from './tracking-check-fixtures.mjs';

const META_TR = 'https://www.facebook.com/tr/?id=1&ev=PageView&dl=~&rl=~&fbp=~';
const CORTIQ = 'https://abc.supabase.co/functions/v1/track-event?dl=~';
const withMeta = (p, pageMeta) => ({ ...p, browser: { ...p.browser, pageMeta } });

// The clinic case of spec §7 on a synthetic probe observation (the CI browser harness comes with PI PR 4).
const clinicPage = () => withMeta(page('/fertilitet/ivf/', { states: [
  st('none', { requests: [req(META_TR, 'image')] }),
  st('reject', { requests: [req(CORTIQ, 'xhr')] }),
  st('accept', { requests: [req(META_TR, 'image')] }),
] }), { title: 'IVF treatment', h1: 'Fertility clinic', lang: 'sv', referrerPolicy: null });

test('clinic case: logged-in view has level 5 (unconfirmed); public section has no level 5, term or category', () => {
  const full = assessPage(riskPageFrom(clinicPage()), { siteHost: 'new.example', preset: null });
  const s5 = full.observations.find((o) => o.cls === 'sensitive_transfer' && o.state === 'none');
  assert.equal(s5.assessment.level, 5);
  assert.equal(s5.assessment.confirmed, false);

  const section = riskSection(site('target', [clinicPage()]));
  const json = JSON.stringify(section);
  assert.ok(section.observations.length > 0);
  assert.ok(section.observations.every((o) => o.level <= 4 && PUBLIC_CLASSES.includes(o.cls)));
  assert.doesNotMatch(json, /"(term|category|sensitivity|confirmed|pageParams|referrer|undetermined)"/);
  assert.doesNotMatch(json, /sensitive_transfer|health|Very high/);
});

test('section: heading, version, pages tested, sorted by level then path', () => {
  const shop = page('/shop/', { states: [st('none', { requests: [req('https://cdn.unknown-widget.example/w.js')] }), st('reject'), st('accept')] });
  const section = riskSection(site('target', [shop, clinicPage(), page('/old/', { legacy: true })]));
  assert.equal(section.heading, RISK_HEADING);
  assert.equal(section.version, RISK_RULES_VERSION);
  assert.equal(section.pagesTested, 2);
  assert.equal(section.truncated, false);
  // The clinic's "reject" CortIQ request (processor, no identifier) is a plain request before consent.
  assert.deepEqual(section.observations.map((o) => [o.level, o.path, o.cls, o.state]), [
    [4, '/fertilitet/ivf/', 'tracking_before_consent', 'none'],
    [3, '/fertilitet/ivf/', 'request_before_consent', 'reject'],
    [3, '/shop/', 'request_before_consent', 'none'],
  ]);
});

test('a page with an errored state still counts with its usable states; failed and browser-less pages do not', () => {
  const partly = page('/a/', { states: [st('none', { requests: [req(META_TR, 'image')] }), st('reject', { error: 'timeout' }), st('accept')] });
  const section = riskSection(site('target', [partly, page('/b/', { failed: 'timeout' }), page('/c/', { states: null })]));
  assert.equal(section.pagesTested, 1);
  assert.deepEqual(section.observations.map((o) => o.state), ['none']);
});

test('no browser result at all gives no section (older runs, fetch-only)', () => {
  assert.equal(riskSection(site('target', [page('/', { states: null })])), null);
  assert.equal(riskSection(site('target', [])), null);
});

test('a site with browser pages but nothing observed gives an empty list, not null', () => {
  const section = riskSection(site('target', [page('/')]));
  assert.deepEqual([section.pagesTested, section.observations], [1, []]);
});

test('observations are capped and the cap is reported', () => {
  const many = Array.from({ length: RISK_SECTION_MAX + 5 }, (_, i) =>
    page(`/p${i}/`, { states: [st('none', { requests: [req(`https://t${i}.tracker.example/x.js`)] }), st('reject'), st('accept')] }));
  const section = riskSection(site('target', many));
  assert.equal(section.observations.length, RISK_SECTION_MAX);
  assert.equal(section.truncated, true);
});
```

  Append to `tests/foundation/tracking-check-worker-core.test.mjs`:

```js
test('the finished summary carries the public risk section (levels 1–4)', async () => {
  const probes = {
    fetchProbe: async () => fetchOk('/'),
    browserProbe: async (url) => ({ url, cmp: 'cookieyes', forms: [], pageMeta: { title: 'Home', h1: null, lang: 'en', referrerPolicy: null },
      states: [st('none', { requests: [req('https://www.facebook.com/tr/?id=1&ev=PageView&fbp=~', 'image')] }), st('reject'), st('accept')] }),
    openAuth: async () => null,
  };
  const store = fakeStore(policyRun({ id: 'r9' }), [{ site_role: 'target', path: '/', kind: 'fetch' }, { site_role: 'target', path: '/', kind: 'browser' }]);
  await drain(store, probes);
  const risk = store.results.summary.risk;
  assert.equal(risk.pagesTested, 1);
  assert.deepEqual(risk.observations.map((o) => [o.cls, o.level, o.host]), [['tracking_before_consent', 4, 'www.facebook.com']]);
});
```

  If `drain`, `fakeStore` or `policyRun` is defined below the place you append, move the new test to the end of the
  file. They are module-level `const`s, so they must be initialised before the test runs.

- [ ] **Step 2: Run the tests and check they fail.**
  - Run: `node --test tests/foundation/tracking-check-risk-section.test.mjs tests/foundation/tracking-check-worker-core.test.mjs`
  - Expected: FAIL with "Cannot find module …/risk-section.ts", and `summary.risk` undefined.

- [ ] **Step 3: Create `risk-section.ts`.**

```ts
// supabase/functions/_shared/tracking-check/risk-section.ts
// Spec 2026-12-12 §5: the public Tracking Check's "CortIQ's technical risk assessment" — levels 1–4 from the target
// site's browser pages, through publicView(). Sensitivity, level 5, matched terms and categories never reach this
// section: the page preset is null and publicView() drops them (tracking-check-risk-section.test.mjs). Erasable TS only.
import { assessPage, publicView, riskPageFrom } from '../privacy-intel/observation-classes.ts';
import type { PublicRiskObservation, RiskPage } from '../privacy-intel/observation-classes.ts';
import { RISK_HEADING, RISK_RULES_VERSION } from '../privacy-intel/risk.ts';
import type { SiteObservation } from './types.ts';

export interface RiskSection { heading: string; version: string; pagesTested: number; observations: PublicRiskObservation[]; truncated: boolean }
export const RISK_SECTION_MAX = 500;

export function riskSection(target: SiteObservation): RiskSection | null {
  if (!target.pages.some((p) => p.browser)) return null;
  const siteHost = new URL(target.origin).hostname;
  const pages = target.pages.filter((p) => !p.legacy && !p.failed)
    .map(riskPageFrom).filter((p): p is RiskPage => !!p && p.states.length > 0);
  const all = pages.flatMap((p) => publicView(assessPage(p, { siteHost, preset: null })));
  all.sort((a, b) => b.level - a.level || a.path.localeCompare(b.path) || a.cls.localeCompare(b.cls)
    || a.state.localeCompare(b.state) || a.host.localeCompare(b.host));
  return {
    heading: RISK_HEADING, version: RISK_RULES_VERSION, pagesTested: pages.length,
    observations: all.slice(0, RISK_SECTION_MAX), truncated: all.length > RISK_SECTION_MAX,
  };
}
```

- [ ] **Step 4: Wire it into the summary.**
  - In `report.ts`:
    - Add `import type { RiskSection } from './risk-section.ts';` to the imports.
    - Add `/** Public risk assessment, levels 1–4 (spec 2026-12-12 §5). Absent in runs from before it. */ risk?: RiskSection;`
      to `ReportSummary`, after `scripts?`.
  - In `worker-core.ts`:
    - Add `import { riskSection } from './risk-section.ts';` to the imports.
    - Add these lines after `if (scripts) summary.scripts = scripts;`:

```ts
      const risk = riskSection(target);
      if (risk) summary.risk = risk;
```

- [ ] **Step 5: Run the tests and check they pass.**
  - Run: `node --test tests/foundation/tracking-check-risk-section.test.mjs tests/foundation/tracking-check-worker-core.test.mjs`
  - Expected: PASS.
  - Then run: `npm run test:foundation`. Expected: PASS.

- [ ] **Step 6: Run the type check and commit.**
  - Run the type-check command from the header, including `risk-section.ts`, `report.ts` and `worker-core.ts`.
    Expected: no new errors.

```bash
git add supabase/functions/_shared/tracking-check/risk-section.ts supabase/functions/_shared/tracking-check/report.ts supabase/functions/_shared/tracking-check/worker-core.ts tests/foundation/tracking-check-risk-section.test.mjs tests/foundation/tracking-check-worker-core.test.mjs
git commit -m "feat(tracking-check): public risk section (levels 1–4) in the run summary"
```

---

### Task 5: Report UI, public boundary and copy tests

**Files:**
- Create: `src/components/tracking-check/RiskSectionView.tsx`
- Modify: `src/components/tracking-check/ReportView.tsx` (render after the `ScriptTable` block)
- Modify: `tests/foundation/tracking-check-risk-section.test.mjs` (static boundary and copy tests)

**Interfaces:**
- Consumes:
  - `RiskSection` (type) from `risk-section.ts`;
  - `LEVEL_LABEL`, `CLASS_TITLE`, `CLASS_TEXT`, `PUBLIC_CLASSES` from `risk.ts`;
  - `STATE_LABEL` from `report.ts`;
  - `DISCLAIMER` from `@/lib/jurisdiction`.
- Produces: `export function RiskSectionView({ section }: { section: RiskSection })`.

- [ ] **Step 1: Write the failing tests.** Append to `tests/foundation/tracking-check-risk-section.test.mjs`:

```js
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const read = (rel) => readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8');

const PUBLIC_FILES = ['src/components/tracking-check/RiskSectionView.tsx', 'supabase/functions/_shared/tracking-check/risk-section.ts'];

test('public boundary (spec §5): the section code never names sensitivity, terms, categories or level 5', () => {
  for (const f of PUBLIC_FILES) {
    const src = read(f).split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');   // comments may explain the rule
    assert.doesNotMatch(src, /sensitiv|\bterm\b|category|Very high|LEVEL_LABEL\[5\]|undetermined|sensitivity-terms/i, f);
  }
  assert.match(read('src/components/tracking-check/RiskSectionView.tsx'), /DISCLAIMER/);
  assert.match(read('src/components/tracking-check/RiskSectionView.tsx'), /pages tested/);
});

test('copy (spec §7): no legal verdicts in the risk copy or the public section', () => {
  const FORBIDDEN = /unlawful|illegal|violat|breach|non-compliant|compliance score|special-category data|GDPR-compliant/i;
  for (const f of [...PUBLIC_FILES, 'supabase/functions/_shared/privacy-intel/risk.ts']) {
    assert.doesNotMatch(read(f), FORBIDDEN, f);
  }
});

test('ReportView renders the section only when the summary has one (older runs unchanged)', () => {
  assert.match(read('src/components/tracking-check/ReportView.tsx'), /summary\.risk && <RiskSectionView section=\{summary\.risk\} \/>/);
});
```

  Move the two new `import` lines to the top of the file with the other imports. ES modules allow imports only at
  top level.

- [ ] **Step 2: Run the tests and check they fail.**
  - Run: `node --test tests/foundation/tracking-check-risk-section.test.mjs`
  - Expected: FAIL with ENOENT for `RiskSectionView.tsx`, and the `ReportView` match.

- [ ] **Step 3: Create `RiskSectionView.tsx`.**

```tsx
// Spec 2026-12-12 §5: the public "CortIQ's technical risk assessment" — levels 1–4 only. The boundary test in
// tracking-check-risk-section.test.mjs keeps the logged-in-only axis out of this file.
import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { DISCLAIMER } from '@/lib/jurisdiction';
import { CLASS_TEXT, CLASS_TITLE, LEVEL_LABEL, PUBLIC_CLASSES } from '../../../supabase/functions/_shared/privacy-intel/risk.ts';
import { STATE_LABEL } from '../../../supabase/functions/_shared/tracking-check/report.ts';
import type { RiskSection } from '../../../supabase/functions/_shared/tracking-check/risk-section.ts';

const ROWS_SHOWN = 15;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function RiskSectionView({ section }: { section: RiskSection }) {
  const [all, setAll] = useState(false);
  const rows = section.observations;
  const shown = all ? rows : rows.slice(0, ROWS_SHOWN);
  const present = PUBLIC_CLASSES.filter((c) => rows.some((r) => r.cls === c));
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">{section.heading}</CardTitle>
        <p className="text-sm text-muted-foreground">
          {plural(section.pagesTested, 'page', 'pages')} tested. Pages not tested are not included.
          {rows.length === 0 && ' None of the observations below were seen on the tested pages.'}
          {section.truncated && ` Showing the first ${rows.length} observations.`}
        </p>
      </CardHeader>
      <CardContent className="space-y-4 overflow-x-auto">
        {rows.length > 0 && (
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="py-2 pr-3 font-medium">Level</th>
                <th className="py-2 pr-3 font-medium">Observation</th>
                <th className="py-2 pr-3 font-medium">Page</th>
                <th className="py-2 pr-3 font-medium">When</th>
                <th className="py-2 font-medium">Where</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={`${r.cls}|${r.path}|${r.state}|${r.host}|${r.name ?? ''}`} className="border-b align-top last:border-0">
                  <td className="py-2 pr-3">
                    <Badge variant={r.level >= 4 ? 'destructive' : 'secondary'}>{r.level} · {LEVEL_LABEL[r.level]}</Badge>
                  </td>
                  <td className="py-2 pr-3">{CLASS_TITLE[r.cls]}</td>
                  <td className="max-w-[220px] break-all py-2 pr-3 text-muted-foreground">{r.path}</td>
                  <td className="py-2 pr-3">{STATE_LABEL[r.state]}</td>
                  <td className="max-w-[320px] py-2">
                    <div className="break-all font-medium">{r.host}{r.endpoint ?? ''}</div>
                    {(r.name || r.identifier) && (
                      <div className="text-xs text-muted-foreground">
                        {r.name ? `Name: ${r.name}` : ''}{r.name && r.identifier ? ' · ' : ''}
                        {r.identifier ? `Identifier: ${r.identifier.replace(/^(param|cookie):/, '')}` : ''}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {rows.length > ROWS_SHOWN && (
          <Button variant="ghost" className="px-0" onClick={() => setAll(!all)}>
            {all ? 'Show fewer' : `Show all ${rows.length}`}
          </Button>
        )}
        <dl className="space-y-2 text-sm">
          {(present.length ? present : PUBLIC_CLASSES).map((c) => (
            <div key={c}>
              <dt className="font-medium">{CLASS_TITLE[c]}</dt>
              <dd className="text-muted-foreground">{CLASS_TEXT[c]}</dd>
            </div>
          ))}
        </dl>
        <p className="text-xs text-muted-foreground">Rules version {section.version}. {DISCLAIMER}</p>
      </CardContent>
    </Card>
  );
}
```

  When nothing was observed, the definitions list shows all four public classes, so the reader sees what was checked.
  Do not write "no risk".

- [ ] **Step 4: Render it in `ReportView.tsx`.**
  - Add `import { RiskSectionView } from './RiskSectionView';` after the `ConsentJourney` import.
  - Add this line directly after the closing `)}` of the `summary.scripts && …` block:

```tsx
      {summary.risk && <RiskSectionView section={summary.risk} />}
```

- [ ] **Step 5: Run the tests, type check and build.**
  - Run: `node --test tests/foundation/tracking-check-risk-section.test.mjs`. Expected: PASS.
  - Run: `npm run typecheck`. Expected: exit 0.
  - Run: `npm run build`. Expected: exit 0.
  - If the build fails on an unrelated step (SRI pin, CSP hashes), read its message. Fix it only if it is caused by
    this branch.
  - Revert build churn not caused by this branch before committing (memory: plugin zip CRLF churn):
    `git status --short`, then `git checkout -- <path>`.

- [ ] **Step 6: Commit.**

```bash
git add src/components/tracking-check/RiskSectionView.tsx src/components/tracking-check/ReportView.tsx tests/foundation/tracking-check-risk-section.test.mjs
git commit -m "feat(tracking-check): risk section in the report, public boundary and copy tests"
```

---

### Task 6: Legal copy review, docs and CLAUDE.md

**Files:**
- Modify: `docs/superpowers/specs/2026-12-12-context-privacy-risk-design.md` (§4.2, §8, §9)
- Modify: `CLAUDE.md` (new section after "Privacy Intelligence registries")
- Modify, only if the review asks: `supabase/functions/_shared/privacy-intel/risk.ts`,
  `src/components/tracking-check/RiskSectionView.tsx`

- [ ] **Step 1: Run the jurist-agent review (spec §8.1).**
  - Dispatch the `jurist` agent. Give it:
    - the strings in `RISK_HEADING`, `LEVEL_LABEL` 1–4, `CLASS_TITLE` and `CLASS_TEXT` for the four public classes;
    - every literal string in `RiskSectionView.tsx`;
    - `DISCLAIMER`;
    - spec §2.1, §5 and §8.
  - Ask: does every sentence describe a technical observation or a risk, never a fact about the site's lawfulness? Is
    "Request/Tracking without consent" defensible for a partial consent state? Is anything misleading when shown
    publicly about any site?
  - Apply wording fixes it gives to `risk.ts` and `RiskSectionView.tsx`.
  - Re-run `node --test tests/foundation/tracking-check-risk-section.test.mjs tests/foundation/privacy-risk.test.mjs`.
    Expected: PASS.
  - The result is `reviewed_agent`, never approval.

- [ ] **Step 2: Update the spec.**
  - In §4.2, append:

    > *Note (2026-12-12, phase 2):* `pageParams` match query parameter names only. A vendor that sends the page
    > address in a POST body (TikTok `/api/v2/pixel`) is still "cannot determine" until request bodies are inspected
    > by name. The probe records the effective referrer policy (last valid header token, overridden by
    > `<meta name="referrer">`; legacy meta keywords mapped). Per-element `referrerpolicy` attributes are not read.

  - In §8, append a line with the date and outcome of step 1, e.g.
    "Public copy (levels 1–4): jurist agent 2026-12-1x — `reviewed_agent`; changes: …".
  - In §9, change step 2 to end with:
    "— **built 2026-12-1x** (branch feat/context-privacy-risk-phase2). Preexisting cookies wait for PI PR 4's return
    visit state; the event-name flag moves to step 3."

- [ ] **Step 3: Update the CLAUDE.md section.** The section "Context privacy risk (added 2026-12-12)" already exists
  from phase 1.
  - Change its first line's "Phase 1 = pure code, not shown anywhere yet." to
    "Phase 2 (probe fields + public report section) built; logged-in view is phase 3."
  - Change the bullet "Public Tracking Check: `publicView()` only (levels 1–4)…" to the third bullet below.
  - Append the other bullets at the end of the section:

```markdown
- The probe records `pageMeta` (title/h1 ≤200 chars, masked; lang; effective referrer policy) and per-state
  `identifiers` (`{longLived, highEntropy}` only — values never leave the probe). Both sanitisers call
  `makeSanitiser().sanitisePageMeta`; the parity test keeps them equal.
- Public Tracking Check: `summary.risk` (`tracking-check/risk-section.ts`, `RiskSectionView`) shows levels 1–4 only.
  Sensitivity, level 5, terms and categories never reach it (`tracking-check-risk-section.test.mjs`).
- Partial consent states count the category not accepted as "without consent"; a first-party `/g/collect?tid=G-…`
  is GA4 (server-side tagging).
- Copy: "CortIQ's technical risk assessment" + `DISCLAIMER`; never a legal verdict. Logged-in level 5 (phase 3)
  needs the jurist review + lawyer L14/L15 first.
```

- [ ] **Step 4: Run all checks and commit.**
  - Run: `npm run test:foundation`. Expected: PASS.

```bash
git add docs/superpowers/specs/2026-12-12-context-privacy-risk-design.md CLAUDE.md supabase/functions/_shared/privacy-intel/risk.ts src/components/tracking-check/RiskSectionView.tsx
git commit -m "docs(privacy-intel): phase 2 notes, jurist-agent copy review, CLAUDE.md section"
```

---

## After the last task

1. **Open the PR.** Push the branch and open a PR. The PR body lists:
   - the jurist-agent outcome;
   - what is deferred (preexisting cookies → PI PR 4; event-name flag → phase 3; CI harness → PI PR 4).
2. **Deploy** after merge, per memory "just run, don't ask". No migration.
   - Run `supabase functions deploy tracking-check-worker tracking-check-start`. Both import the probe or worker
     core: `grep -rl "tracking-check/\(browserless\|worker-core\|browser-probe\)" supabase/functions/*/index.ts`.
   - Run `npm run build`, then FTP the dist.
   - Check once, with no tight polling of cortiq.se (memory: Loopia polling limit).
3. **Manual check.** Run one Tracking Check on an own test site:
   - `summary.risk` is present, the section renders and older reports still open;
   - `select summary->'risk'->'pagesTested' from tracking_check_runs order by created_at desc limit 1`.
4. **Update memory** `context-privacy-risk.md` with the PR number, deploy state and next step (phase 3 plan).
