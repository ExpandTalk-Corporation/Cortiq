# Privacy Intelligence Implementation Plan (PR 0–6, PR 0 in detail)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver Privacy Intelligence as specified, starting with PR 0: a standalone security baseline that sanitises
Tracking Check evidence, hardens every server-side fetcher against SSRF, removes the fake cookie importer, makes share
links expire and pins isolation and retention with tests.

**Architecture:** PR 0 changes only existing code: the browser probe sanitises URLs before they leave the browser, the
worker sanitises again before storage, one shared `safeFetch` replaces three hand-rolled fetch loops, and new foundation
tests (Node test runner + PGlite) pin isolation and retention. PR 1–6 build the new subsystem on top. Each gets its own
detailed plan, written when the previous PR is merged, because its code depends on what that PR settled.

**Tech Stack:** Deno Edge Functions (TypeScript, erasable syntax only), plain JS probe serialised with `toString()`,
Node 22 `node --test`, `@electric-sql/pglite` for SQL tests, React 18 + TanStack Query for the two UI touches.

**Spec:** `docs/superpowers/specs/2026-12-02-privacy-intelligence-fact-registry-design.md` (rev 3, commit d42ef81).

## Global Constraints

- Commit only on a feature branch, never on `main`. PR 0 branch: `fix/privacy-intel-pr0-security` from `main`.
- Never commit credentials, tokens or `.env` files. Never use a real customer's data in fixtures (synthetic hosts only: `*.example`).
- Copy rules: "These are CortIQ's technical defaults, not legal advice."; never "compliant", no compliance score, never "no consent needed".
- Code and comments in English. UI copy in English.
- `cortiq.js` / `consent-banner.js` are not touched in PR 0 (no SRI version bump).
- Edge code must stay erasable TypeScript (it is imported directly by Node tests).
- No flag in Edge code may allow loopback or private targets (spec §13.2).
- Share links: expiry required, ≤ 90 days; revocation effective on the next request (spec §11.8).
- Stored observation data never contains query values, emails, tokens or cookie values (AC16).
- Commit trailer: `Co-Authored-By: Claude Opus 5.5 (1M context) <noreply@anthropic.com>`.
- Deploys, `db push`, function deletion and FTP happen only after Daniel says go (Task 12).

## Review Focus

1. **Old observations without the new marker strings.** Assessors must give the same verdicts on raw (pre-PR 0) and
   sanitised observations: diff.ts compares a new sanitised run with an old raw one. Test in Task 2 (raw vs sanitised assess parity).
2. **A Google Ads/GA4 tag ID inside `id`/`tid` that the sanitiser masks.** Vendor matching (`[?&]id=AW-`) would silently
   stop and tags would disappear from reports. Test in Task 1 (all vendor `query` regexes still match sanitised sample URLs).
3. **A redirect chain that ends on a private address after a public first hop**, and a host that resolves public, then
   private. Test in Task 5 (per fetcher).
4. **Existing share links with `share_expires_at = null`** must keep working until the backfilled expiry, not break on
   deploy. Test in Task 9 (migration backfill in PGlite).
5. **`form-detector` called with another customer's site id or a foreign host.** Test in Task 6.

---

## Delivery overview (spec §15)

| PR | Branch | Content (spec §15) | ACs proven | Detailed plan |
|---|---|---|---|---|
| 0 — security | `fix/privacy-intel-pr0-security` | Probe + storage sanitisation, existing-data cleanup, cookie-importer removal, browser-location wording, SSRF hardening + tests for every fetcher, isolation tests, share-link expiry, retention contract | AC16 (partial), AC28 | This file, Tasks 1–12 |
| 1 — engine | `feat/privacy-intel-engine` | Purposes, methods, vendor-signal map, vendor-terms layer + Google draft rules, `decide()` layers, `preconditions` (§7.7), information-requirements catalogue (§7.6), ontology SQL; aligned with PR #214 | AC8, AC9, AC23, AC24 | Written after PR 0 merges |
| 2 — registries | `feat/privacy-intel-registries` | Cookie registry, vendor fields (incl. IP processing per purpose), difference rules, attribute catalogue, `cmp-categories.ts`, `policy-terms.ts` | AC3, AC4, AC20 (fixtures) | After PR 1 |
| 3 — fact store | `feat/privacy-intel-facts` | `privacy_facts`, `privacy_intel_settings`, RPCs, RLS + isolation, staleness, absence wording, no-answer states, excerpt retention | AC5, AC6, AC15, AC17, AC18, AC19 | After PR 2 |
| 4 — collectors | `feat/privacy-intel-collectors` | Tracking Check extensions, signed test marker + `_shared/test-traffic.ts`, CI browser harness, fact writer, traffic job, CMP declarations, policy page fetch, Ads API after feasibility | AC2, AC11, AC12, AC25, AC26, AC27 (marker parts) | After PR 3 |
| 5 — outputs | `feat/privacy-intel-outputs` | Inventory, cookie policy draft, per-market report (§5.5, §7.7), policy comparison (§5.4), settings UI | AC1, AC7, AC10, AC21, AC22 | After PR 4 |
| 6 — snapshots | `feat/privacy-intel-snapshots` | Snapshots, comparison, export, share links with revocation | AC13, AC14 | After PR 5 |

**Gates (spec §15):** pilot starts after PR 0–4 are merged, the data protection note (spec §13.3) is written and the
GA4 internal-traffic filters are verified in Testing; accept-state runs continue once the filters are Active and the
first post-run check (AC27, including the 7-day recheck for late Ads conversions) is green. There are no customer runs before AC1–AC28 pass in their environments, L1–L11 are
answered by a human lawyer, the DPA is updated if needed, RLS tests are green and the runbook is written.

**Not in scope at any stage of this plan:** full privacy policy generation, a lawyer portal, other large subsystems.

---

## PR 0 file structure

| File | Responsibility |
|---|---|
| Create `supabase/functions/_shared/tracking-check/url-sanitise.js` | `makeSanitiser()` → `{ sanitiseUrl, sanitiseText, containsEmail }`, self-contained (serialised into the probe) |
| Modify `supabase/functions/_shared/tracking-check/browser-probe.js` | Sanitise the observation in `probeMain` before returning; include the sanitiser in `buildProbeSource()` |
| Create `supabase/functions/_shared/tracking-check/sanitise-observation.ts` | Server-side `sanitiseObservation()` for Fetch/Browser observations and `sanitiseFindingEvidence()` |
| Modify `supabase/functions/_shared/tracking-check/worker-core.ts` | Sanitise before `saveObservation`, sanitise error text |
| Modify `supabase/functions/_shared/tracking-check/assess/signals.ts` | `containsEmail` from the sanitiser; `emailParams` recognises `~email` |
| Create `scripts/security/sanitise-tracking-check.mjs` | Inventory (dry run) + apply for stored observations and finding evidence |
| Modify `supabase/functions/_shared/safe-url.ts` | More blocked ranges, trailing-dot names, NAT64 / 6to4 / IPv4-compatible IPv6 |
| Create `supabase/functions/_shared/safe-fetch.ts` | `safeFetch()` hop-by-hop with SSRF check per hop, streaming size cap, timeout, post-response re-resolve |
| Modify `supabase/functions/_shared/tracking-check/fetch-probe.ts`, `supabase/functions/_shared/uptime.ts`, `supabase/functions/form-detector/index.ts` | Use `safeFetch` |
| Modify `supabase/functions/form-detector/index.ts` | URL must be on the site's own registrable domain |
| Delete `supabase/functions/cookie-importer/`; modify `src/components/gdpr/GDPRSettings.tsx`, `supabase/config.toml` | Remove fake importer and its UI |
| Modify `supabase/functions/_shared/browser-access.ts`, `supabase/functions/tracking-check-start/index.ts` | True browser location |
| Create `supabase/functions/_shared/tracking-check/share.ts`; modify `tracking-check-start/index.ts`, `tracking-check-report/index.ts`, `src/pages/TrackingCheckRun.tsx` | Required expiry ≤ 90 d |
| Create `supabase/migrations/20261219000001_tracking_check_share_expiry.sql` | Backfill + CHECK |
| Create tests (see each task) | `tests/foundation/*.test.mjs` |

---

### Task 1: URL sanitiser

**Files:**
- Create: `supabase/functions/_shared/tracking-check/url-sanitise.js`
- Test: `tests/foundation/tracking-check-url-sanitise.test.mjs`

**Interfaces:**
- Produces: `makeSanitiser(): { sanitiseUrl(raw: string): string; sanitiseText(s: string): string; containsEmail(v: string): boolean }`.
  Masked query value → `~`; value containing an email → `~email`; path segment with an email → `~email`; identifying path segment → `:id`.

- [ ] **Step 1: Write the failing test**

```js
// tests/foundation/tracking-check-url-sanitise.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeSanitiser } from '../../supabase/functions/_shared/tracking-check/url-sanitise.js';
import { TRACKING_TEST_VALUES } from '../../supabase/functions/_shared/tracking-check/types.ts';
import { vendorForUrl } from '../../supabase/functions/_shared/tracking-vendors.ts';

const { sanitiseUrl, sanitiseText, containsEmail } = makeSanitiser();

test('masks query values, keeps names and order', () => {
  assert.equal(sanitiseUrl('https://a.example/p?cid=123.456&uid=abc'), 'https://a.example/p?cid=~&uid=~');
});

test('keeps consent and tag-id values the assessors read', () => {
  const u = 'https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC123XYZ&gcs=G100&gcd=13l3l3l3l1&npa=1&en=page_view&cid=1.2';
  assert.equal(sanitiseUrl(u), 'https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC123XYZ&gcs=G100&gcd=13l3l3l3l1&npa=1&en=page_view&cid=~');
});

test('masks id/tid values that are not tag ids', () => {
  assert.equal(sanitiseUrl('https://shop.example/x?id=987654'), 'https://shop.example/x?id=~');
});

test('vendor matching survives sanitisation', () => {
  for (const u of ['https://www.googletagmanager.com/gtag/js?id=G-ABC123XYZ&l=dataLayer',
    'https://www.googletagmanager.com/gtag/js?id=AW-123456789', 'https://x.example/g/collect?tid=G-ABC123XYZ&cid=1']) {
    assert.equal(vendorForUrl(sanitiseUrl(u))?.id, vendorForUrl(u)?.id, u);
  }
});

test('emails become ~email in values and path; identifiers become :id', () => {
  assert.equal(sanitiseUrl('https://a.example/u/anna%40example.se/order/123456789?dl=https%3A%2F%2Fs.example%2F%3Fe%3Danna%2540example.se'),
    'https://a.example/u/~email/order/:id?dl=~email');
  assert.equal(sanitiseUrl('https://a.example/r/550e8400-e29b-41d4-a716-446655440000'), 'https://a.example/r/:id');
});

test('signed-URL credentials and file names are not emails', () => {
  assert.equal(sanitiseUrl('https://b.s3.amazonaws.com/a.pdf?X-Amz-Credential=ops%40example.com%2Fx'), 'https://b.s3.amazonaws.com/a.pdf?X-Amz-Credential=~');
  assert.equal(sanitiseUrl('https://a.example/img/logo@2x.png'), 'https://a.example/img/logo@2x.png');
});

test('our own synthetic test values survive (redirect parameter check)', () => {
  const q = new URLSearchParams(TRACKING_TEST_VALUES).toString();
  assert.equal(sanitiseUrl(`https://a.example/?${q}`), `https://a.example/?${q}`); // '*' is unescaped by both encoders
});

test('drops fragment, userinfo and non-http schemes', () => {
  assert.equal(sanitiseUrl('https://u:p@a.example/x#token=abc'), 'https://a.example/x');
  assert.equal(sanitiseUrl('data:text/html,<b>x</b>'), 'data:');
});

test('sanitiseText rewrites URLs and bare emails inside free text', () => {
  assert.equal(sanitiseText('net::ERR at https://a.example/p?t=secret for anna@example.se'), 'net::ERR at https://a.example/p?t=~ for ~email');
});

test('containsEmail keeps the existing rules', () => {
  assert.equal(containsEmail('anna%40example.se'), true);
  assert.equal(containsEmail('https://key@o123.ingest.sentry.io/1'), false);
  assert.equal(containsEmail('123-compute@developer.gserviceaccount.com'), false);
});

test('makeSanitiser is self-contained (serialisable into the probe)', () => {
  const rebuilt = new Function(`return (${makeSanitiser.toString()})`)()();
  assert.equal(rebuilt.sanitiseUrl('https://a.example/?x=1'), 'https://a.example/?x=~');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/foundation/tracking-check-url-sanitise.test.mjs`
Expected: FAIL with `Cannot find module …/url-sanitise.js`

- [ ] **Step 3: Write minimal implementation**

```js
// supabase/functions/_shared/tracking-check/url-sanitise.js
// Sanitises URLs and free text before Tracking Check evidence leaves the browser probe or is stored
// (spec 2026-12-02 §4.5, §11, AC16). makeSanitiser() is serialised with toString() into the probe source,
// so it must not reference anything outside its own body.
export function makeSanitiser() {
  const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+/gi;
  const FILE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'avif', 'ico', 'css', 'js', 'json', 'pdf', 'html', 'php']);
  const SERVICE_ACCOUNT = /(^|\.)gserviceaccount\.com$/i;
  const SIGNED_URL_CREDENTIAL = /^x-(goog|amz)-credential$/i;
  const ID_SEGMENT = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,}|\d{9,}|[A-Za-z0-9_-]{32,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*)$/i;
  // Values the assessors and vendor matchers read. Anything else is masked.
  const KEEP = {
    id: /^(G|GT|AW|DC|GTM|UA)-[A-Z0-9-]{4,24}$/i,
    tid: /^(G|GT|AW|DC|UA)-[A-Z0-9-]{4,24}$/i,
    gcs: /^G[0-9]{3}$/, gcd: /^[0-9a-z.]{1,48}$/i, npa: /^[01]$/, dma: /^[01]$/, dma_cps: /^[a-z-]{0,16}$/i,
    v: /^\d{1,2}$/, en: /^[a-z0-9_]{1,40}$/i,
  };
  // Must equal TRACKING_TEST_VALUES in types.ts (test-enforced): synthetic values CortIQ adds itself.
  const TEST = { utm_source: 'cortiq_check', utm_medium: 'test', utm_campaign: 'tracking_check', gclid: 'TC_GCLID_TEST',
    gbraid: 'TC_GBRAID_TEST', wbraid: 'TC_WBRAID_TEST', fbclid: 'TC_FBCLID_TEST', msclkid: 'TC_MSCLKID_TEST', _gl: '1*tc*test' };

  function decodeDeep(v) {
    let s = v;
    for (let i = 0; i < 3; i++) {
      let next = s;
      try { next = decodeURIComponent(s.replace(/\+/g, ' ')); } catch (e) { break; }
      if (next === s) break;
      s = next;
    }
    return s;
  }

  function containsEmail(value) {
    const s = decodeDeep(value);
    for (const m of s.matchAll(EMAIL)) {
      // Not credentials in "https://key@host", and file extensions are not TLDs ("logo@2x.png").
      if (m.index && /[/:]/.test(s[m.index - 1])) continue;
      const domain = m[0].split('@')[1].replace(/\.+$/, '');
      if (SERVICE_ACCOUNT.test(domain)) continue;
      const labels = domain.split('.');
      const tld = labels[labels.length - 1].toLowerCase();
      if (labels.length >= 2 && labels.every(Boolean) && /^[a-z]{2,24}$/.test(tld) && !FILE_EXT.has(tld)) return true;
    }
    return false;
  }

  function segment(seg) {
    if (!seg) return seg;
    const d = decodeDeep(seg);
    if (containsEmail(d)) return '~email';
    return ID_SEGMENT.test(d) ? ':id' : seg;
  }

  function sanitiseUrl(raw) {
    if (typeof raw !== 'string') return '';
    let u;
    try { u = new URL(raw); } catch (e) { return sanitiseText(raw.replace(/[?#].*$/, '')); }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return u.protocol;
    const path = u.pathname.split('/').map(segment).join('/');
    const params = [];
    for (const [k, v] of u.searchParams) {
      const keep = (KEEP[k] && KEEP[k].test(v)) || TEST[k] === v;
      const masked = !SIGNED_URL_CREDENTIAL.test(k) && containsEmail(v) ? '~email' : '~';
      params.push(`${encodeURIComponent(k)}=${keep ? encodeURIComponent(v) : masked}`);
    }
    return `${u.protocol}//${u.host}${path}${params.length ? '?' + params.join('&') : ''}`;
  }

  function sanitiseText(s) {
    if (typeof s !== 'string') return s;
    return s.replace(/https?:\/\/[^\s"'<>)]+/g, (m) => sanitiseUrl(m))
      .replace(EMAIL, (m, offset, all) => (containsEmail(all.slice(Math.max(0, offset - 1), offset + m.length)) ? '~email' : m));
  }

  return { sanitiseUrl, sanitiseText, containsEmail };
}
```

Add to the same test file a parity check so the two copies of the test values cannot drift:

```js
test('TEST map equals TRACKING_TEST_VALUES', () => {
  const src = makeSanitiser.toString();
  for (const [k, v] of Object.entries(TRACKING_TEST_VALUES)) assert.ok(src.includes(`${k}: '${v}'`), k);
});
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/foundation/tracking-check-url-sanitise.test.mjs`
Expected: PASS (12 tests). If `sanitiseText`'s email step fails on the "net::ERR" case, check that the text pass runs on the already URL-sanitised string; the expected output above is authoritative.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/tracking-check/url-sanitise.js tests/foundation/tracking-check-url-sanitise.test.mjs
git commit -m "feat(tracking-check): self-contained URL sanitiser for probe evidence"
```

---

### Task 2: Sanitise in the probe and before storage

**Files:**
- Modify: `supabase/functions/_shared/tracking-check/browser-probe.js` (`probeMain`, `buildProbeSource`)
- Create: `supabase/functions/_shared/tracking-check/sanitise-observation.ts`
- Modify: `supabase/functions/_shared/tracking-check/worker-core.ts:76` and its `failTask` call
- Modify: `supabase/functions/_shared/tracking-check/assess/signals.ts` (email section, ~line 182–222)
- Test: `tests/foundation/tracking-check-sanitise-observation.test.mjs`

**Interfaces:**
- Consumes: `makeSanitiser()` from Task 1.
- Produces: `sanitiseObservation(o: FetchObservation | BrowserObservation): same type`; `sanitiseFindingEvidence(e: { pages: string[]; details: string[] }): same`.
  `emailParams(url)` returns a parameter name when its value is `~email`, and `'path'` when a segment is `~email`.

- [ ] **Step 1: Write the failing test**

```js
// tests/foundation/tracking-check-sanitise-observation.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitiseObservation, sanitiseFindingEvidence } from '../../supabase/functions/_shared/tracking-check/sanitise-observation.ts';
import { buildProbeSource } from '../../supabase/functions/_shared/tracking-check/browser-probe.js';
import { emailParams } from '../../supabase/functions/_shared/tracking-check/assess/signals.ts';
import { assess } from '../../supabase/functions/_shared/tracking-check/assess/index.ts';
import { sampleSite } from './tracking-check-fixtures.mjs';

const LEAK = /cid=1\.2|anna@example\.se|anna%40|secret-token/;

const browserObs = () => ({
  url: 'https://a.example/thanks?order=secret-token', cmp: 'cortiq', forms: [],
  states: [{ state: 'accept', method: 'adapter', status: 200, bannerSeen: true, challenge: false, enhancedConversions: false, error: 'failed at https://a.example/?t=secret-token',
    cookies: [{ name: '_ga', domain: '.a.example' }], storageKeys: [], consentCommands: [],
    requests: [{ url: 'https://region1.google-analytics.com/g/collect?v=2&tid=G-ABC123XYZ&cid=1.2&dl=https%3A%2F%2Fa.example%2F%3Fe%3Danna%2540example.se', type: 'xhr', initiator: 'https://www.googletagmanager.com/gtm.js?id=GTM-ABCD12&gtm_auth=secret-token' }],
    cspViolations: [{ blockedUrl: 'https://px.example/p?uid=secret-token', directive: 'img-src' }],
    scripts: [{ url: 'https://cdn.example/a.js?k=secret-token', integrity: null, crossorigin: null }] }],
});

test('stored browser observation carries no query values, emails or tokens', () => {
  assert.doesNotMatch(JSON.stringify(sanitiseObservation(browserObs())), LEAK);
});

test('fetch observation: hops and URLs sanitised, our test values kept', () => {
  const o = sanitiseObservation({ requestedUrl: 'https://a.example/?gclid=TC_GCLID_TEST&s=secret-token', hops: [{ url: 'https://a.example/?gclid=TC_GCLID_TEST&s=secret-token', status: 200 }],
    finalUrl: 'https://a.example/?gclid=TC_GCLID_TEST&s=secret-token', finalStatus: 200, paramsLost: [], csp: null, challenge: false, error: null });
  assert.doesNotMatch(JSON.stringify(o), LEAK);
  assert.match(o.finalUrl, /gclid=TC_GCLID_TEST/);
});

test('email-in-URL detection still works on sanitised URLs', () => {
  const sanitised = sanitiseObservation(browserObs()).states[0].requests[0].url;
  assert.deepEqual(emailParams(sanitised), ['dl']);
});

test('finding evidence details are sanitised', () => {
  const e = sanitiseFindingEvidence({ pages: ['/thanks'], details: ['gtm: https://cdn.example/a.js?k=secret-token'] });
  assert.deepEqual(e.details, ['gtm: https://cdn.example/a.js?k=~']);
});

test('the probe source sanitises before returning', () => {
  const src = buildProbeSource();
  assert.match(src, /makeSanitiser/);
  assert.match(src, /sanitiseProbeOutput\(/);
});

test('assessment verdicts are the same on raw and sanitised observations', () => {
  const raw = sampleSite();
  const clean = { ...raw, pages: raw.pages.map((p) => ({ ...p, fetch: p.fetch && sanitiseObservation(p.fetch), browser: p.browser && sanitiseObservation(p.browser) })) };
  const key = (fs) => fs.map((f) => `${f.checkKey}:${f.status}`).sort();
  assert.deepEqual(key(assess({ mode: 'policy', target: clean, baseline: null, policy: null })), key(assess({ mode: 'policy', target: raw, baseline: null, policy: null })));
});
```

Before running, check `tests/foundation/tracking-check-fixtures.mjs` for the exported fixture builder and the exact
`assess` export name in `assess/index.ts`; use those names in the last test (the shape above, `{ mode, target, baseline, policy }`, is `AssessInput` from `types.ts`).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/foundation/tracking-check-sanitise-observation.test.mjs`
Expected: FAIL with `Cannot find module …/sanitise-observation.ts`

- [ ] **Step 3: Implement**

```ts
// supabase/functions/_shared/tracking-check/sanitise-observation.ts
// Server-side pass over observations and finding evidence before storage. The probe already sanitises; this
// covers fetch observations, older probe sources and anything a future field adds (spec §11, AC16).
import { makeSanitiser } from './url-sanitise.js';
import type { BrowserObservation, FetchObservation, StateObservation } from './types.ts';

const { sanitiseUrl, sanitiseText } = makeSanitiser();

function sanitiseState(s: StateObservation): StateObservation {
  return {
    ...s,
    error: s.error == null ? s.error : sanitiseText(s.error),
    requests: s.requests.map((r) => ({ ...r, url: sanitiseUrl(r.url), ...(r.initiator && r.initiator !== 'page' ? { initiator: sanitiseUrl(r.initiator) } : {}) })),
    cspViolations: s.cspViolations.map((v) => ({ ...v, blockedUrl: sanitiseUrl(v.blockedUrl) })),
    ...(s.scripts ? { scripts: s.scripts.map((x) => ({ ...x, url: sanitiseUrl(x.url) })) } : {}),
  };
}

export function sanitiseObservation<T extends FetchObservation | BrowserObservation>(o: T): T {
  if ('states' in o) {
    const b = o as BrowserObservation;
    return { ...b, url: sanitiseUrl(b.url), states: b.states.map(sanitiseState) } as T;
  }
  const f = o as FetchObservation;
  return {
    ...f, requestedUrl: sanitiseUrl(f.requestedUrl), finalUrl: sanitiseUrl(f.finalUrl),
    hops: f.hops.map((h) => ({ ...h, url: sanitiseUrl(h.url) })), error: f.error == null ? f.error : sanitiseText(f.error),
  } as T;
}

export function sanitiseFindingEvidence(e: { pages: string[]; details: string[] }) {
  return { ...e, pages: e.pages.map((p) => sanitiseText(p)), details: (e.details ?? []).map((d) => sanitiseText(d)) };
}
```

In `browser-probe.js`, import the sanitiser, add a self-contained `sanitiseProbeOutput(data, s)` that applies the same
fields as `sanitiseState` (requests url + initiator, cspViolations.blockedUrl, scripts.url, error via `sanitiseText`, top-level `url`),
and call it in `probeMain` on the returned `data`:

```js
import { makeSanitiser } from './url-sanitise.js';
// …
/** Node context: strips query values, emails and identifiers before the observation leaves the browser service. */
export function sanitiseProbeOutput(data, s) {
  const st = (x) => ({
    ...x,
    error: x.error == null ? x.error : s.sanitiseText(x.error),
    requests: x.requests.map((r) => ({ ...r, url: s.sanitiseUrl(r.url), ...(r.initiator && r.initiator !== 'page' ? { initiator: s.sanitiseUrl(r.initiator) } : {}) })),
    cspViolations: x.cspViolations.map((v) => ({ ...v, blockedUrl: s.sanitiseUrl(v.blockedUrl) })),
    ...(x.scripts ? { scripts: x.scripts.map((y) => ({ ...y, url: s.sanitiseUrl(y.url) })) } : {}),
  });
  return { ...data, url: s.sanitiseUrl(data.url), states: data.states.map(st) };
}
```

`probeMain` return becomes `data: sanitiseProbeOutput({ url: context.url, cmp: …, states: …, html: … }, makeSanitiser())`
(the `html` stays: it is used in the worker for form detection and never stored). `buildProbeSource()` adds
`makeSanitiser.toString()` and `sanitiseProbeOutput.toString()` to the array before `probeMain.toString()`.

In `worker-core.ts`: `await store.saveObservation(task, sanitiseObservation(data));` and
`await store.failTask(task.id, sanitiseText(message(e)), …)` (import `makeSanitiser` for `sanitiseText`).

In `signals.ts`: delete the local `EMAIL`, `FILE_EXT`, `SERVICE_ACCOUNT`, `decodeDeep`, `containsEmail`; add
`const { containsEmail: ce } = makeSanitiser(); export const containsEmail = ce;` and change `emailParams`:

```ts
for (const [k, v] of u.searchParams) if (!SIGNED_URL_CREDENTIAL.test(k) && (v === '~email' || containsEmail(v))) names.add(k);
if (u.pathname.split('/').includes('~email') || containsEmail(u.pathname)) names.add('path');
```

- [ ] **Step 4: Run the new and the existing Tracking Check tests**

Run: `node --test tests/foundation/tracking-check-*.test.mjs`
Expected: all PASS. A failing existing assess test means an assessor reads a value the sanitiser masks — add that
parameter to `KEEP` with a strict pattern and a test line in Task 1; never widen to "keep all".

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/tracking-check tests/foundation/tracking-check-sanitise-observation.test.mjs
git commit -m "fix(tracking-check): sanitise probe evidence before transfer and storage (AC16)"
```

---

### Task 3: Inventory and clean existing stored data

**Files:**
- Create: `scripts/security/sanitise-tracking-check.mjs`
- Test: `tests/foundation/sanitise-tracking-check-script.test.mjs`

**Interfaces:**
- Consumes: `sanitiseObservation`, `sanitiseFindingEvidence` (Task 2).
- Produces: `planCleanup(rows: { observations: {id, data}[]; findings: {id, evidence}[] }) → { observations: {id, data}[]; findings: {id, evidence}[]; counts: { observationsChanged: number; findingsChanged: number; emailHits: number } }` (pure; the CLI wraps it).

- [ ] **Step 1: Write the failing test**

```js
// tests/foundation/sanitise-tracking-check-script.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planCleanup } from '../../scripts/security/sanitise-tracking-check.mjs';

test('plans updates only for rows that change, counts email hits, never returns raw values', () => {
  const dirty = { url: 'https://a.example/?e=anna%40example.se', cmp: null, forms: [], states: [] };
  const clean = { url: 'https://a.example/', cmp: null, forms: [], states: [] };
  const plan = planCleanup({
    observations: [{ id: 'o1', data: dirty }, { id: 'o2', data: clean }],
    findings: [{ id: 'f1', evidence: { pages: ['/'], details: ['https://x.example/a.js?k=tok'] } }],
  });
  assert.deepEqual(plan.observations.map((o) => o.id), ['o1']);
  assert.equal(plan.counts.emailHits, 1);
  assert.equal(plan.findings[0].evidence.details[0], 'https://x.example/a.js?k=~');
  assert.doesNotMatch(JSON.stringify(plan), /anna/);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --test tests/foundation/sanitise-tracking-check-script.test.mjs`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement**

```js
// scripts/security/sanitise-tracking-check.mjs
// One-off cleanup for PR 0 (spec §15): sanitises Tracking Check observations and finding evidence stored before
// probe-side sanitisation. Dry run by default: prints counts only, never values.
//   node scripts/security/sanitise-tracking-check.mjs            # inventory
//   node scripts/security/sanitise-tracking-check.mjs --apply    # write
// Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the environment (never in a file in the repo).
import { sanitiseObservation, sanitiseFindingEvidence } from '../../supabase/functions/_shared/tracking-check/sanitise-observation.ts';

export function planCleanup({ observations, findings }) {
  const counts = { observationsChanged: 0, findingsChanged: 0, emailHits: 0 };
  const obs = [];
  for (const o of observations) {
    const data = sanitiseObservation(o.data);
    const after = JSON.stringify(data);
    if (after !== JSON.stringify(o.data)) { obs.push({ id: o.id, data }); counts.observationsChanged++; }
    counts.emailHits += (after.match(/~email/g) ?? []).length;
  }
  const fnd = [];
  for (const f of findings) {
    const evidence = sanitiseFindingEvidence(f.evidence);
    if (JSON.stringify(evidence) !== JSON.stringify(f.evidence)) { fnd.push({ id: f.id, evidence }); counts.findingsChanged++; }
  }
  return { observations: obs, findings: fnd, counts };
}

async function main() {
  const { createClient } = await import('@supabase/supabase-js');
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY');
  const db = createClient(url, key, { auth: { persistSession: false } });
  const page = async (table, cols) => {
    const out = [];
    for (let from = 0; ; from += 500) {
      const { data, error } = await db.from(table).select(cols).order('id').range(from, from + 499);
      if (error) throw error;
      out.push(...data);
      if (data.length < 500) return out;
    }
  };
  const plan = planCleanup({ observations: await page('tracking_check_observations', 'id, data'), findings: await page('tracking_check_findings', 'id, evidence') });
  console.log(JSON.stringify(plan.counts));
  if (!process.argv.includes('--apply')) return;
  for (const o of plan.observations) { const { error } = await db.from('tracking_check_observations').update({ data: o.data }).eq('id', o.id); if (error) throw error; }
  for (const f of plan.findings) { const { error } = await db.from('tracking_check_findings').update({ evidence: f.evidence }).eq('id', f.id); if (error) throw error; }
  console.log('applied');
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/').replace(/^([A-Za-z]):/, '/$1:')}`) main().catch((e) => { console.error(e.message); process.exit(1); });
```

The script runs under Node 22 with `--experimental-strip-types` (needed for the `.ts` import):
`node --experimental-strip-types scripts/security/sanitise-tracking-check.mjs`. Check that `package.json` `test:foundation`
already passes the TS imports (it does for other tests); if it uses a loader flag, use the same flag here and in the header comment.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/foundation/sanitise-tracking-check-script.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add scripts/security/sanitise-tracking-check.mjs tests/foundation/sanitise-tracking-check-script.test.mjs
git commit -m "chore(security): inventory and clean stored Tracking Check evidence"
```

---

### Task 4: Harden `safe-url.ts`

**Files:**
- Modify: `supabase/functions/_shared/safe-url.ts`
- Test: `tests/foundation/tracking-check-safe-url.test.mjs` (extend)

**Interfaces:**
- Produces: unchanged signatures `isPrivateAddress(host)`, `assertSafeUrl(raw, resolve?) → URL`; `assertSafeUrl` now also
  rejects credentials in the URL and returns the punycode hostname.

- [ ] **Step 1: Add failing tests**

```js
test('blocks the extra special-purpose ranges and encodings', async () => {
  for (const url of ['http://0.0.0.0/', 'http://224.0.0.1/', 'http://255.255.255.255/', 'http://198.18.0.1/', 'http://192.0.0.8/',
    'http://240.0.0.1/', 'http://[::]/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:7f00:1]/', 'http://[64:ff9b::a00:1]/',
    'http://[2002:7f00:1::]/', 'http://[fec0::1]/', 'http://[ff02::1]/', 'http://localhost./', 'http://foo.localhost./',
    'http://0x7f.1/', 'http://017700000001/', 'https://user:pw@example.com/']) {
    await assert.rejects(assertSafeUrl(url, null), undefined, url);
  }
});

test('IDN hostnames are checked and returned as punycode', async () => {
  const u = await assertSafeUrl('https://itsäkerhet.com/', async () => ['93.184.215.14']);
  assert.equal(u.hostname, 'xn--itskerhet-x2a.com');
});

test('a resolver returning a mapped or NAT64 private address is blocked', async () => {
  await assert.rejects(assertSafeUrl('https://evil.example/', async (_h, t) => (t === 'AAAA' ? ['::ffff:10.0.0.1'] : [])), /resolved to private/);
  await assert.rejects(assertSafeUrl('https://evil.example/', async (_h, t) => (t === 'AAAA' ? ['64:ff9b::a9fe:a9fe'] : [])), /resolved to private/);
});

test('public IPv6 and public names stay allowed', async () => {
  assert.equal(isPrivateAddress('2606:4700::1111'), false);
  assert.equal(isPrivateAddress('[2a00:1450:4001::200e]'), false);
});
```

- [ ] **Step 2: Run to verify failures**

Run: `node --test tests/foundation/tracking-check-safe-url.test.mjs`
Expected: FAIL on the new cases (e.g. `http://224.0.0.1/`, `localhost.`, `64:ff9b::`).

- [ ] **Step 3: Implement**

```ts
// SSRF guard for server-side fetches: blocks non-http(s) schemes, credentials in URLs, and hosts that are, or
// resolve to, private / loopback / link-local / CGNAT / metadata / multicast / reserved addresses (IPv4 and IPv6,
// including IPv4-mapped, IPv4-compatible, NAT64 and 6to4 forms). Spec 2026-12-02 §11.9.
export type Resolver = (host: string, type: 'A' | 'AAAA') => Promise<string[]>;

const V4_BLOCKED: [number, number][] = [
  [0x00000000, 8], [0x0a000000, 8], [0x64400000, 10], [0x7f000000, 8], [0xa9fe0000, 16], [0xac100000, 12],
  [0xc0000000, 24], [0xc0000200, 24], [0xc0a80000, 16], [0xc6120000, 15], [0xc6336400, 24], [0xcb007100, 24],
  [0xe0000000, 4], [0xf0000000, 4],
];

function v4ToInt(h: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return null;
  const p = m.slice(1).map(Number);
  return p.some((n) => n > 255) ? null : ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}

function blockedV4(n: number): boolean {
  return V4_BLOCKED.some(([base, bits]) => (n >>> (32 - bits)) === (base >>> (32 - bits)));
}

/** Expands an IPv6 literal to 8 hextets; null when it is not one. */
function v6Hextets(h: string): number[] | null {
  if (!h.includes(':')) return null;
  let s = h;
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (v4) { const n = v4ToInt(v4[1]); if (n == null) return null; s = s.slice(0, -v4[1].length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`; }
  const [head, tail] = s.split('::');
  if (s.split('::').length > 2) return null;
  const a = head ? head.split(':') : [], b = tail !== undefined && tail ? tail.split(':') : [];
  const fill = tail !== undefined ? 8 - a.length - b.length : 0;
  const all = [...a, ...Array(Math.max(fill, 0)).fill('0'), ...b];
  if (all.length !== 8 || all.some((x) => !/^[0-9a-f]{1,4}$/i.test(x))) return null;
  return all.map((x) => parseInt(x, 16));
}

function blockedV6(x: number[]): boolean {
  const embedded = (hi: number, lo: number) => blockedV4(((hi << 16) >>> 0) + lo);
  if (x.slice(0, 6).every((n) => n === 0)) return true;                                  // ::, ::1, IPv4-compatible
  if (x.slice(0, 5).every((n) => n === 0) && x[5] === 0xffff) return true;               // IPv4-mapped: never fetched
  if (x[0] === 0x64 && x[1] === 0xff9b) return embedded(x[6], x[7]);                     // NAT64
  if (x[0] === 0x2002) return embedded(x[1], x[2]);                                       // 6to4
  if ((x[0] & 0xfe00) === 0xfc00) return true;                                            // unique local
  if ((x[0] & 0xffc0) === 0xfe80 || (x[0] & 0xffc0) === 0xfec0) return true;              // link / site local
  if ((x[0] & 0xff00) === 0xff00) return true;                                            // multicast
  return false;
}

export function isPrivateAddress(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.internal') || h.endsWith('.local')) return true;
  const n = v4ToInt(h);
  if (n != null) return blockedV4(n);
  const x = v6Hextets(h);
  return x != null && blockedV6(x);
}

// deno-lint-ignore no-explicit-any
const deno = (globalThis as any).Deno;
const denoResolver: Resolver | null = typeof deno?.resolveDns === 'function'
  ? (host, type) => deno.resolveDns(host, type)
  : null;

/** Resolves A and AAAA once; throws when any answer is private. Returns the addresses for a later re-check. */
export async function resolvePublic(hostname: string, resolve: Resolver | null = denoResolver): Promise<string[]> {
  if (!resolve) return [];
  let ips: string[] = [];
  for (const type of ['A', 'AAAA'] as const) {
    try { ips = ips.concat(await resolve(hostname, type)); } catch { /* no records or resolver unavailable */ }
  }
  if (ips.some(isPrivateAddress)) throw new Error('Blocked host (resolved to private IP)');
  return ips;
}

export async function assertSafeUrl(raw: string, resolve: Resolver | null = denoResolver): Promise<URL> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('Invalid URL'); }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Only http(s) URLs allowed');
  if (url.username || url.password) throw new Error('Credentials in URL not allowed');
  if (isPrivateAddress(url.hostname)) throw new Error('Blocked host');
  await resolvePublic(url.hostname, resolve);
  return url;
}
```

(The WHATWG `URL` parser already turns `0x7f.1`, `017700000001` and `2130706433` into dotted IPv4 and IDN names into
punycode; the tests pin that so a runtime change is caught.)

- [ ] **Step 4: Run tests**

Run: `node --test tests/foundation/tracking-check-safe-url.test.mjs tests/foundation/tracking-check-fetch-probe.test.mjs tests/foundation/site-uptime.test.mjs`
Expected: PASS (old cases unchanged: `fcbarcelona.com`, `fd.example.com` stay public).

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/safe-url.ts tests/foundation/tracking-check-safe-url.test.mjs
git commit -m "fix(security): block reserved, multicast, NAT64/6to4 and mapped addresses in SSRF guard"
```

---

### Task 5: One `safeFetch` for every server-side fetcher

**Files:**
- Create: `supabase/functions/_shared/safe-fetch.ts`
- Modify: `supabase/functions/_shared/tracking-check/fetch-probe.ts` (`safeGet` → wraps `safeFetch`)
- Modify: `supabase/functions/_shared/uptime.ts` (hop loop + body read)
- Modify: `supabase/functions/form-detector/index.ts:47-58`
- Test: `tests/foundation/safe-fetch.test.mjs`

**Interfaces:**
- Consumes: `assertSafeUrl`, `resolvePublic`, `Resolver` (Task 4).
- Produces:
  ```ts
  safeFetch(url: string, opts?: { fetchImpl?: typeof fetch; resolve?: Resolver | null; maxHops?: number; maxBytes?: number;
    timeoutMs?: number; headers?: (hopUrl: URL) => Record<string, string> }):
    Promise<{ hops: { url: string; status: number }[]; finalUrl: string; status: number; headers: Headers; body: string; truncated: boolean }>
  ```
  Throws `Error('Too many redirects')`, SSRF errors from Task 4, or `Error('Blocked host (re-resolved to private IP)')`.

**DNS pinning (spec §11.9).** Supabase Edge `fetch` resolves the name itself, and the runtime has no API to pass a
fixed address, so the request cannot be strictly pinned. `safeFetch` resolves before each hop and again after the
response. If the second answer contains a private address, the response is discarded. This narrows the rebinding
window but does not close it. Step 6 records this in the spec as a known limitation, and Daniel approves that line
before merge. Strict pinning becomes possible if the policy-page fetch moves to browser-service (Node `lookup` option)
in PR 4.

- [ ] **Step 1: Write the failing test**

```js
// tests/foundation/safe-fetch.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeFetch } from '../../supabase/functions/_shared/safe-fetch.ts';

const pub = async () => ['93.184.215.14'];
const reply = (status, body = '', headers = {}) => new Response(body, { status, headers });

test('follows redirects hop by hop and checks every hop', async () => {
  const fetchImpl = async (u) => (u === 'https://a.example/' ? reply(302, '', { location: 'http://169.254.169.254/latest' }) : reply(200, 'ok'));
  await assert.rejects(safeFetch('https://a.example/', { fetchImpl, resolve: pub }), /Blocked host/);
});

test('a redirect to a name that resolves privately is blocked', async () => {
  const resolve = async (h) => (h === 'internal.example' ? ['10.0.0.2'] : ['93.184.215.14']);
  const fetchImpl = async (u) => (u.startsWith('https://a.example') ? reply(301, '', { location: 'https://internal.example/' }) : reply(200));
  await assert.rejects(safeFetch('https://a.example/', { fetchImpl, resolve }), /resolved to private/);
});

test('rebinding between check and response discards the response', async () => {
  let n = 0;
  const resolve = async (_h, t) => (t === 'A' ? (n++ === 0 ? ['93.184.215.14'] : ['127.0.0.1']) : []);
  await assert.rejects(safeFetch('https://a.example/', { fetchImpl: async () => reply(200, 'secret'), resolve }), /re-resolved to private/);
});

test('body is capped while streaming and marked truncated', async () => {
  const big = 'x'.repeat(50_000);
  const r = await safeFetch('https://a.example/', { fetchImpl: async () => reply(200, big), resolve: pub, maxBytes: 1000 });
  assert.equal(r.body.length, 1000);
  assert.equal(r.truncated, true);
});

test('too many redirects', async () => {
  const fetchImpl = async (u) => reply(302, '', { location: u + 'x' });
  await assert.rejects(safeFetch('https://a.example/', { fetchImpl, resolve: pub, maxHops: 3 }), /Too many redirects/);
});
```

Add to `tests/foundation/tracking-check-fetch-probe.test.mjs` and `tests/foundation/site-uptime.test.mjs` one case each:
a first hop that redirects to `http://[::ffff:127.0.0.1]/` → fetch-probe rejects, uptime returns `problem: 'down'` with
no request to the private hop (assert the stub `fetchImpl` was called once).

- [ ] **Step 2: Run to verify it fails**

Run: `node --test tests/foundation/safe-fetch.test.mjs`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement `safe-fetch.ts`**

```ts
// Server-side GET with SSRF checks on every hop, a streaming size cap, a timeout and a post-response DNS re-check.
// Spec 2026-12-02 §11.9. Strict DNS pinning is not available in Supabase Edge fetch; see the spec's known limitation.
import { assertSafeUrl, resolvePublic, type Resolver } from './safe-url.ts';

export interface SafeFetchOptions {
  fetchImpl?: typeof fetch;
  resolve?: Resolver | null;
  maxHops?: number;
  maxBytes?: number;
  timeoutMs?: number;
  headers?: (hopUrl: URL) => Record<string, string>;
}

export async function readCapped(res: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  if (!res.body) return { text: '', truncated: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0, truncated = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
    if (size >= maxBytes) { truncated = size > maxBytes; await reader.cancel(); break; }
  }
  const bytes = new Uint8Array(Math.min(size, maxBytes));
  let off = 0;
  for (const c of chunks) { const part = c.subarray(0, bytes.length - off); bytes.set(part, off); off += part.length; if (off >= bytes.length) break; }
  return { text: new TextDecoder().decode(bytes), truncated };
}

export async function safeFetch(url: string, opts: SafeFetchOptions = {}) {
  const doFetch = opts.fetchImpl ?? fetch;
  const maxHops = opts.maxHops ?? 10, maxBytes = opts.maxBytes ?? 2_000_000, timeoutMs = opts.timeoutMs ?? 8000;
  const hops: { url: string; status: number }[] = [];
  let current = url;
  for (let i = 0; i <= maxHops; i++) {
    const safe = opts.resolve === undefined ? await assertSafeUrl(current) : await assertSafeUrl(current, opts.resolve);
    const res = await doFetch(safe.toString(), { redirect: 'manual', headers: opts.headers?.(safe) ?? {}, signal: AbortSignal.timeout(timeoutMs) });
    try {
      await (opts.resolve === undefined ? resolvePublic(safe.hostname) : resolvePublic(safe.hostname, opts.resolve));
    } catch {
      await res.body?.cancel();
      throw new Error('Blocked host (re-resolved to private IP)');
    }
    hops.push({ url: safe.toString(), status: res.status });
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel();
      current = new URL(location, safe).toString();
      continue;
    }
    const { text, truncated } = await readCapped(res, maxBytes);
    return { hops, finalUrl: safe.toString(), status: res.status, headers: res.headers, body: text, truncated };
  }
  throw new Error('Too many redirects');
}
```

Then:
- `fetch-probe.ts` `safeGet`: replace the loop with
  `const r = await safeFetch(url, { fetchImpl: opts.fetchImpl, resolve: opts.resolve, maxHops: opts.maxHops ?? 10, maxBytes: MAX_BODY, timeoutMs: 8000, headers: (u) => ({ 'User-Agent': USER_AGENT, ...(authHeader && u.origin === origin ? { Authorization: authHeader } : {}) }) });`
  and return `{ hops: r.hops, finalUrl: r.finalUrl, status: r.status, headers: r.headers, body: r.body }`. Keep the
  `resolve` passthrough semantics (`undefined` = Deno resolver, `null` = none).
- `uptime.ts`: replace the hop loop and its body reader with one `safeFetch(..., { maxHops: MAX_HOPS, maxBytes: MAX_BODY, timeoutMs: TIMEOUT_MS, headers: () => ({ 'User-Agent': USER_AGENT }) })`
  inside the existing `try`. Map the errors to the existing results: SSRF errors use the existing blocked-host result,
  `TimeoutError`/`AbortError` → `'No answer within 15 seconds'`, other → `'No connection'`. Keep the existing
  classification code after the response unchanged.
- `form-detector/index.ts`: replace lines 47–58 with
  `const r = await safeFetch(url, { maxHops: 5, maxBytes: 2_000_000, timeoutMs: 5000, headers: () => ({ 'User-Agent': 'CortIQ-FormDetector/1.0' }) }); html = r.body;`
  (redirects are now followed safely instead of refused).

- [ ] **Step 4: Run tests**

Run: `node --test tests/foundation/safe-fetch.test.mjs tests/foundation/tracking-check-fetch-probe.test.mjs tests/foundation/site-uptime.test.mjs tests/foundation/uptime-snippet-version.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/safe-fetch.ts supabase/functions/_shared/tracking-check/fetch-probe.ts supabase/functions/_shared/uptime.ts supabase/functions/form-detector/index.ts tests/foundation/safe-fetch.test.mjs tests/foundation/tracking-check-fetch-probe.test.mjs tests/foundation/site-uptime.test.mjs
git commit -m "fix(security): shared safeFetch with per-hop SSRF check, streaming cap and DNS re-check"
```

- [ ] **Step 6: Record the pinning limitation in the spec (needs Daniel's OK before merge)**

In the spec §11 item 9, replace "DNS resolved once and pinned for the request (no rebinding)" with:
"DNS resolved before each hop and again after the response; a private answer either time discards the response.
Supabase Edge `fetch` cannot be pinned to an address, so a rebinding window of one DNS TTL remains (known limitation;
strict pinning where the fetch runs in browser-service)."

```bash
git add docs/superpowers/specs/2026-12-02-privacy-intelligence-fact-registry-design.md
git commit -m "docs(spec): record Edge DNS pinning limitation (§11.9)"
```

---

### Task 6: `form-detector` stays on the customer's own site

**Files:**
- Modify: `supabase/functions/form-detector/index.ts`
- Create: `supabase/functions/_shared/registrable-domain.ts`
- Test: `tests/foundation/form-detector-scope.test.mjs`

**Interfaces:**
- Produces: `sameRegistrableDomain(siteDomain: string, url: string): boolean` (punycode-normalised; `www.` and subdomains
  of the site domain match; a different domain or a public suffix does not). The policy-page fetch in PR 4 reuses it (spec §5.4).

- [ ] **Step 1: Write the failing test**

```js
// tests/foundation/form-detector-scope.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sameRegistrableDomain } from '../../supabase/functions/_shared/registrable-domain.ts';

test('own domain, www and subdomains match; others do not', () => {
  assert.equal(sameRegistrableDomain('shop.example', 'https://www.shop.example/contact'), true);
  assert.equal(sameRegistrableDomain('shop.example', 'https://blog.shop.example/'), true);
  assert.equal(sameRegistrableDomain('itsäkerhet.com', 'https://www.xn--itskerhet-x2a.com/'), true);
  assert.equal(sameRegistrableDomain('shop.example', 'https://shop.example.evil.test/'), false);
  assert.equal(sameRegistrableDomain('shop.example', 'https://evilshop.example/'), false);
  assert.equal(sameRegistrableDomain('https://shop.example/', 'https://shop.example/a'), true, 'site domain stored as URL');
});
```

Add an edge-harness case in the same file (pattern from `tracking-check-edge.test.mjs`: `loadEdge('form-detector', …)`
with a mock client whose `sites` select returns `{ domain: 'shop.example' }` for site 1 and `null` for site 2): a request
for site 2 → 404 and no outbound fetch; a request for site 1 with `url: 'https://other.example/'` → 400 `URL must be on the site's own domain`.

- [ ] **Step 2: Run to verify failure**

Run: `node --test tests/foundation/form-detector-scope.test.mjs`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement**

```ts
// supabase/functions/_shared/registrable-domain.ts
// Is a URL on the site's own domain (the domain itself, www or a subdomain)? Hostnames are compared in punycode.
// Deliberately conservative: no public-suffix list, so only exact suffix matches on the stored site domain count.
function host(v: string): string | null {
  try { return new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`).hostname.replace(/\.+$/, '').toLowerCase(); } catch { return null; }
}

export function sameRegistrableDomain(siteDomain: string, url: string): boolean {
  const site = host(siteDomain)?.replace(/^www\./, '');
  const target = host(url);
  if (!site || !target || !site.includes('.')) return false;
  return target === site || target.endsWith(`.${site}`);
}
```

In `form-detector/index.ts`, after parsing the body and before any fetch: read the site through the caller's
(RLS-bound) client, `const { data: site } = await supabaseClient.from('sites').select('domain').eq('id', siteId).maybeSingle();`
return 404 when `!site`, and when `url` is given and `!sameRegistrableDomain(site.domain, url)` return 400
`{ error: "URL must be on the site's own domain" }`.

- [ ] **Step 4: Run tests** — `node --test tests/foundation/form-detector-scope.test.mjs` → PASS

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/registrable-domain.ts supabase/functions/form-detector/index.ts tests/foundation/form-detector-scope.test.mjs
git commit -m "fix(security): form-detector fetches only the caller's own site"
```

---

### Task 7: Remove the fake cookie importer

**Files:**
- Delete: `supabase/functions/cookie-importer/`
- Modify: `src/components/gdpr/GDPRSettings.tsx` (remove `importExternalCookies`, `isImporting` state, the "Cookie Import from External Providers" card around line 916–980)
- Modify: `supabase/config.toml` (remove a `[functions.cookie-importer]` block if present)
- Test: `tests/foundation/no-fake-cookie-importer.test.mjs`

- [ ] **Step 1: Write the failing test**

```js
// tests/foundation/no-fake-cookie-importer.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

test('the fake cookie-importer function and every call to it are gone (AC16)', () => {
  assert.equal(existsSync(new URL('../../supabase/functions/cookie-importer', import.meta.url)), false);
  const hits = execSync('git grep -n "cookie-importer" -- src supabase/functions supabase/config.toml || true', { encoding: 'utf8' }).trim();
  assert.equal(hits, '');
  assert.doesNotMatch(readFileSync(new URL('../../src/components/gdpr/GDPRSettings.tsx', import.meta.url), 'utf8'), /importExternalCookies/);
});
```

- [ ] **Step 2: Run** — `node --test tests/foundation/no-fake-cookie-importer.test.mjs` → FAIL

- [ ] **Step 3: Delete and edit**

```bash
git rm -r supabase/functions/cookie-importer
```

Remove the function, the state and the card from `GDPRSettings.tsx`. Keep the banner-type / Cookiebot ID / OneTrust ID
inputs if they are used elsewhere in the file (grep `cookiebotId`, `onetrustId`); remove only what the import card used.
Remove any now-unused imports (`tsc` is skipped in build, so run `npx eslint src/components/gdpr/GDPRSettings.tsx`).

- [ ] **Step 4: Run** — `node --test tests/foundation/no-fake-cookie-importer.test.mjs` → PASS; `npm run build` → succeeds.

- [ ] **Step 5: Commit**

```bash
git add -A supabase/functions/cookie-importer src/components/gdpr/GDPRSettings.tsx supabase/config.toml tests/foundation/no-fake-cookie-importer.test.mjs
git commit -m "fix(gdpr): remove cookie-importer, which returned fabricated Cookiebot data"
```

---

### Task 8: True browser location everywhere

**Files:**
- Modify: `supabase/functions/_shared/browser-access.ts` (header comment), `supabase/functions/tracking-check-start/index.ts:146-147`, `supabase/functions/_shared/tracking-check/browserless.ts:1-2`
- Test: `tests/foundation/browser-location-wording.test.mjs`

- [ ] **Step 1: Establish the fact.** `BROWSERLESS_URL` cannot be read back from Supabase secrets. Ask Daniel which host
  it points to today (hosted Browserless, USA, or self-hosted `browser-service/` on Hetzner, Germany) and write the
  answer into the commit message. Do not guess. Memory notes say Hetzner was postponed to the first customer, but
  `browserless.ts` says Germany, so the two disagree.

- [ ] **Step 2: Write the failing test** (example for the answer "self-hosted, Hetzner Germany"; swap the strings if it is Browserless USA)

```js
// tests/foundation/browser-location-wording.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const LOCATION = 'self-hosted browser-service (Hetzner, Germany)';
const files = ['supabase/functions/_shared/browser-access.ts', 'supabase/functions/tracking-check-start/index.ts', 'supabase/functions/_shared/tracking-check/browserless.ts'];

test('every place that names the browser location names the same one', () => {
  for (const f of files) {
    const src = readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /Browserless \(USA\)|hosted browser is not a listed sub-processor/, f);
  }
  assert.match(readFileSync(new URL('../../supabase/functions/_shared/browser-access.ts', import.meta.url), 'utf8'), new RegExp(LOCATION.replace(/[()]/g, '\\$&')));
});
```

- [ ] **Step 3: Edit the three comments** to name `LOCATION` and, in `browser-access.ts`, state the current reason for the
  allowlist in one line (DPA status as Daniel confirms it). Also grep user-facing copy:
  `git grep -n -i "browserless\|USA" -- src/pages src/components` and fix any public text that names a different location.

- [ ] **Step 4: Run** — `node --test tests/foundation/browser-location-wording.test.mjs` → PASS

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/browser-access.ts supabase/functions/tracking-check-start/index.ts supabase/functions/_shared/tracking-check/browserless.ts tests/foundation/browser-location-wording.test.mjs
git commit -m "fix(tracking-check): state the browser's true location everywhere"
```

---

### Task 9: Share links require an expiry (≤ 90 days)

**Files:**
- Create: `supabase/functions/_shared/tracking-check/share.ts`
- Create: `supabase/migrations/20261219000001_tracking_check_share_expiry.sql`
- Modify: `supabase/functions/tracking-check-start/index.ts` (`share`), `supabase/functions/tracking-check-report/index.ts:18`
- Modify: `src/pages/TrackingCheckRun.tsx:56-59,90-91`, `src/hooks/useTrackingCheck.ts:136`
- Test: `tests/foundation/tracking-check-share.test.mjs`; extend `tests/foundation/tracking-check-edge.test.mjs`

**Interfaces:**
- Produces: `SHARE_MAX_DAYS = 90`, `SHARE_DEFAULT_DAYS = 30`, `shareExpiryDays(v: unknown): number` (1–90, default 30).

- [ ] **Step 1: Write failing tests**

```js
// tests/foundation/tracking-check-share.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { shareExpiryDays, SHARE_MAX_DAYS } from '../../supabase/functions/_shared/tracking-check/share.ts';

test('expiry is always set, clamped to 1..90, default 30', () => {
  assert.equal(shareExpiryDays(null), 30);
  assert.equal(shareExpiryDays(undefined), 30);
  assert.equal(shareExpiryDays(365), SHARE_MAX_DAYS);
  assert.equal(shareExpiryDays(0), 1);
  assert.equal(shareExpiryDays(7.9), 7);
  assert.equal(shareExpiryDays('90'), 30);
});

const mig = (f) => readFileSync(new URL(`../../supabase/migrations/${f}`, import.meta.url), 'utf8');

test('migration backfills open-ended links to ≤ 90 days and forbids new ones', async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT null::uuid $$; CREATE TABLE auth.users (id uuid PRIMARY KEY);`);
    for (const f of ['20261012000001_tracking_check.sql', '20261013000001_tracking_check_liveness.sql']) await db.exec(mig(f));
    await db.exec(`INSERT INTO tracking_check_runs (user_id, mode, target_url, share_token, share_expires_at) VALUES
      (gen_random_uuid(), 'policy', 'https://a.example', 'never', null),
      (gen_random_uuid(), 'policy', 'https://a.example', 'year', now() + interval '365 days'),
      (gen_random_uuid(), 'policy', 'https://a.example', 'week', now() + interval '7 days');`);
    await db.exec(mig('20261219000001_tracking_check_share_expiry.sql'));
    const { rows } = await db.query(`SELECT share_token, share_expires_at <= now() + interval '90 days 1 minute' AS ok, share_expires_at > now() + interval '6 days' AS kept FROM tracking_check_runs ORDER BY share_token`);
    assert.deepEqual(rows.map((r) => [r.share_token, r.ok]), [['never', true], ['week', true], ['year', true]]);
    assert.equal(rows.find((r) => r.share_token === 'week').kept, true, 'shorter expiry kept');
    await assert.rejects(db.exec(`INSERT INTO tracking_check_runs (user_id, mode, target_url, share_token) VALUES (gen_random_uuid(), 'policy', 'https://a.example', 'x')`));
  } finally { await db.close(); }
});
```

In `tracking-check-edge.test.mjs`, extend the report test: a run with `share_expires_at: null` and a valid token → 404;
and add `share: always sets an expiry` (POST `{ action: 'share', runId, expiresInDays: null }` → `calls.updates[0].payload.share_expires_at` is a date ≤ 31 days ahead) and
`revoke: clears token and expiry` (payload `{ share_token: null, share_expires_at: null }`). Update the existing `ok`
fixture's `share_expires_at` from `null` to a future date.

- [ ] **Step 2: Run** — `node --test tests/foundation/tracking-check-share.test.mjs tests/foundation/tracking-check-edge.test.mjs` → FAIL

- [ ] **Step 3: Implement**

```ts
// supabase/functions/_shared/tracking-check/share.ts
// Share links always expire (spec 2026-12-02 §11.8): 1–90 days, 30 by default.
export const SHARE_MAX_DAYS = 90;
export const SHARE_DEFAULT_DAYS = 30;

export function shareExpiryDays(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : SHARE_DEFAULT_DAYS;
  return Math.min(Math.max(n, 1), SHARE_MAX_DAYS);
}
```

```sql
-- supabase/migrations/20261219000001_tracking_check_share_expiry.sql
-- Share links must expire (spec 2026-12-02 §11.8, AC28): open-ended or longer links are cut to 90 days from now.
UPDATE public.tracking_check_runs
   SET share_expires_at = LEAST(COALESCE(share_expires_at, now() + interval '90 days'), now() + interval '90 days')
 WHERE share_token IS NOT NULL;

ALTER TABLE public.tracking_check_runs
  ADD CONSTRAINT tracking_check_runs_share_expiry CHECK (share_token IS NULL OR share_expires_at IS NOT NULL);
```

`tracking-check-start` `share`: `const days = shareExpiryDays(body.expiresInDays);` and always write
`share_expires_at: new Date(Date.now() + days * 86400000).toISOString()`.
`tracking-check-report`: `if (!run || run.status !== 'done' || !run.share_expires_at || Date.parse(run.share_expires_at) < Date.now()) return json({ error: 'Not found' }, 404);`
UI: `copyShare` calls `share.mutateAsync(30)`; next to the button show `Expires ${new Date(r.share_expires_at).toLocaleDateString()}`
when a link exists. Hook type: `mutationFn: (expiresInDays: number) => …`.

- [ ] **Step 4: Run** — same command → PASS; `npm run build` → succeeds.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/tracking-check/share.ts supabase/migrations/20261219000001_tracking_check_share_expiry.sql supabase/functions/tracking-check-start/index.ts supabase/functions/tracking-check-report/index.ts src/pages/TrackingCheckRun.tsx src/hooks/useTrackingCheck.ts tests/foundation/tracking-check-share.test.mjs tests/foundation/tracking-check-edge.test.mjs
git commit -m "fix(tracking-check): share links always expire (max 90 days)"
```

---

### Task 10: Isolation tests for Tracking Check tables and `gdpr_settings`

**Files:**
- Test: `tests/foundation/tracking-check-isolation.test.mjs`, `tests/foundation/gdpr-settings-isolation.test.mjs`

**Interfaces:** none (tests only). If a test fails, the fix is a new migration, which goes in this task.

- [ ] **Step 1: Write the Tracking Check isolation test** (reuse the `setup`/`as` pattern from `tracking-check-db.test.mjs`; include `20261118000001_tracking_check_schedules.sql` and the new share migration)

```js
// tests/foundation/tracking-check-isolation.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const files = ['20261012000001_tracking_check.sql', '20261013000001_tracking_check_liveness.sql', '20261106000001_tracking_check_account_deletion.sql',
  '20261118000001_tracking_check_schedules.sql', '20261219000001_tracking_check_share_expiry.sql'];

async function setup() {
  const db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE auth.users (id uuid PRIMARY KEY); INSERT INTO auth.users VALUES ('${A}'), ('${B}');`);
  for (const f of files) await db.exec(readFileSync(new URL(`../../supabase/migrations/${f}`, import.meta.url), 'utf8'));
  const { rows } = await db.query(`INSERT INTO tracking_check_runs (user_id, mode, target_url, auth_ciphertext, share_token, share_expires_at)
    VALUES ('${B}', 'policy', 'https://b.example', 'sealed', 'tok', now() + interval '1 day') RETURNING id`);
  const run = rows[0].id;
  const t = (await db.query(`INSERT INTO tracking_check_tasks (run_id, site_role, path, kind) VALUES ($1, 'target', '/', 'fetch') RETURNING id`, [run])).rows[0].id;
  await db.query(`INSERT INTO tracking_check_observations (run_id, task_id, data) VALUES ($1, $2, '{}')`, [run, t]);
  await db.query(`INSERT INTO tracking_check_findings (run_id, sort_order, scope, check_key, title, status) VALUES ($1, 0, 'Tags', 'k', 't', 'pass')`, [run]);
  return { db, run };
}
async function as(db, role, user, fn) {
  await db.exec(`SET ROLE ${role}; SELECT set_config('request.jwt.claim.sub', '${user ?? ''}', false);`);
  try { return await fn(); } finally { await db.exec('RESET ROLE'); }
}

test('user A sees and changes nothing of user B; anon sees nothing', async () => {
  const { db, run } = await setup();
  try {
    for (const table of ['tracking_check_runs', 'tracking_check_tasks', 'tracking_check_observations', 'tracking_check_findings', 'tracking_check_schedules']) {
      const n = await as(db, 'authenticated', A, async () => (await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n);
      assert.equal(n, 0, `A reads ${table}`);
      await assert.rejects(as(db, 'anon', null, () => db.query(`SELECT 1 FROM ${table}`)), undefined, `anon reads ${table}`);
    }
    await as(db, 'authenticated', A, () => db.query(`DELETE FROM tracking_check_runs WHERE id = $1`, [run]));
    await as(db, 'authenticated', A, () => db.query(`UPDATE tracking_check_findings SET verified_at = now() WHERE run_id = $1`, [run]));
    const left = await db.query(`SELECT (SELECT count(*)::int FROM tracking_check_runs) AS runs, (SELECT count(*)::int FROM tracking_check_findings WHERE verified_at IS NOT NULL) AS verified`);
    assert.deepEqual(left.rows[0], { runs: 1, verified: 0 });
    await assert.rejects(as(db, 'authenticated', B, () => db.query(`SELECT auth_ciphertext FROM tracking_check_runs`)), /permission denied/);
    await assert.rejects(as(db, 'authenticated', B, () => db.query(`UPDATE tracking_check_runs SET share_token = 'mine'`)), /permission denied/);
  } finally { await db.close(); }
});
```

If `tracking_check_schedules` needs extra stubs (e.g. `cron` schema), copy them from `tracking-check-schedules-db.test.mjs`.

- [ ] **Step 2: Write the `gdpr_settings` test.** The original migration cannot run alone in PGlite. The test uses two parts:
  (a) a static guard over all migrations that finds every statement touching `gdpr_settings` row security and asserts
  the set is exactly what the test knows; (b) PGlite on a minimal table plus the policy text copied verbatim from the
  migration by regex.

```js
// tests/foundation/gdpr-settings-isolation.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const dir = new URL('../../supabase/migrations/', import.meta.url);
const all = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => [f, readFileSync(new URL(f, dir), 'utf8')]);

test('only the known statements change gdpr_settings row security', () => {
  const touching = all.flatMap(([f, sql]) => [...sql.matchAll(/(CREATE|DROP|ALTER)\s+POLICY[^;]*ON\s+(public\.)?gdpr_settings[^;]*;|ALTER TABLE\s+(public\.)?gdpr_settings\s+(DISABLE|ENABLE|NO FORCE|FORCE)\s+ROW LEVEL SECURITY/gi)].map(() => f));
  assert.deepEqual([...new Set(touching)], ['20250719054801_37e3c4d2-2ce9-42b8-8e12-5248ffbb60cb.sql'],
    'a migration changed gdpr_settings RLS: review it and extend this test');
});

test('the gdpr_settings policy isolates sites by owner', async () => {
  const src = all.find(([f]) => f.startsWith('20250719054801'))[1];
  const policy = /CREATE POLICY "Site owners can manage GDPR settings"[\s\S]*?\)\);/.exec(src)[0];
  const db = new PGlite();
  try {
    await db.exec(`CREATE ROLE authenticated; CREATE SCHEMA auth;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      CREATE TABLE public.sites (id uuid PRIMARY KEY, user_id uuid NOT NULL); GRANT SELECT ON public.sites TO authenticated;
      CREATE TABLE public.gdpr_settings (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), site_id uuid NOT NULL, privacy_policy_url text);
      ALTER TABLE public.gdpr_settings ENABLE ROW LEVEL SECURITY; GRANT ALL ON public.gdpr_settings TO authenticated;
      ${policy}
      INSERT INTO sites VALUES ('11111111-1111-4111-8111-111111111111','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'), ('22222222-2222-4222-8222-222222222222','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
      INSERT INTO gdpr_settings (site_id, privacy_policy_url) VALUES ('22222222-2222-4222-8222-222222222222', 'https://b.example/privacy');
      SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', false);`);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM gdpr_settings')).rows[0].n, 0);
    await db.query(`UPDATE gdpr_settings SET privacy_policy_url = 'https://evil.example/'`);
    await assert.rejects(db.query(`INSERT INTO gdpr_settings (site_id) VALUES ('22222222-2222-4222-8222-222222222222')`), /row-level security/);
    await db.exec('RESET ROLE');
    assert.equal((await db.query('SELECT privacy_policy_url FROM gdpr_settings')).rows[0].privacy_policy_url, 'https://b.example/privacy');
  } finally { await db.close(); }
});
```

If the static guard finds more files, read each one. A drop or a weaker policy is a finding: fix it with a new
migration in this task, then add the file to the expected list with a comment saying why.

- [ ] **Step 3: Run** — `node --test tests/foundation/tracking-check-isolation.test.mjs tests/foundation/gdpr-settings-isolation.test.mjs` → PASS (or a finding → fix → PASS)

- [ ] **Step 4: Production cross-check (read-only, part of Task 12):** in the SQL editor
  `select tablename, policyname, cmd, roles, qual from pg_policies where tablename in ('gdpr_settings') or tablename like 'tracking_check%' order by 1,2;`
  The result must match the migrations (no extra permissive policies).

- [ ] **Step 5: Commit**

```bash
git add tests/foundation/tracking-check-isolation.test.mjs tests/foundation/gdpr-settings-isolation.test.mjs
git commit -m "test(security): customer isolation for Tracking Check tables and gdpr_settings"
```

---

### Task 11: Retention contract test

**Files:**
- Create: `supabase/functions/_shared/retention-contract.ts`
- Test: `tests/foundation/retention-contract.test.mjs`

**Interfaces:**
- Produces: `EVIDENCE_TABLES: Record<string, { rule: 'retention_function'; fn: string; interval: string } | { rule: 'follows'; parent: string; reason: string }>`.
  PR 3 adds `privacy_facts` (excerpts) and PR 6 adds snapshots to this map. The test fails if they are not added.

- [ ] **Step 1: Write the failing test**

```js
// tests/foundation/retention-contract.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { EVIDENCE_TABLES } from '../../supabase/functions/_shared/retention-contract.ts';

const dir = new URL('../../supabase/migrations/', import.meta.url);
const sql = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => readFileSync(new URL(f, dir), 'utf8')).join('\n');

/** Latest body of a function across all migrations. */
function latestFn(name) {
  const bodies = [...sql.matchAll(new RegExp(`CREATE (OR REPLACE )?FUNCTION public\\.${name}\\(\\)[\\s\\S]*?\\$\\$([\\s\\S]*?)\\$\\$`, 'g'))];
  return bodies.at(-1)?.[2] ?? null;
}

test('every evidence table has a retention rule that exists in SQL', () => {
  for (const [table, r] of Object.entries(EVIDENCE_TABLES)) {
    if (r.rule === 'retention_function') {
      const body = latestFn(r.fn);
      assert.ok(body, `${table}: function ${r.fn} not found`);
      assert.match(body, new RegExp(`DELETE FROM public\\.${table}[\\s\\S]*?interval '${r.interval}'`), `${table}: no ${r.interval} delete in ${r.fn}`);
    } else {
      assert.match(sql, new RegExp(`${table}[\\s\\S]*?REFERENCES public\\.${r.parent}\\(id\\) ON DELETE CASCADE`), `${table}: no cascade from ${r.parent}`);
    }
  }
});

test('every table whose name says it holds evidence or excerpts is listed', () => {
  const created = [...sql.matchAll(/CREATE TABLE (IF NOT EXISTS )?public\.(\w+)/g)].map((m) => m[2]);
  const evidence = created.filter((t) => /observation|evidence|excerpt|privacy_fact|snapshot/.test(t) || t === 'tracking_check_findings');
  for (const t of evidence) assert.ok(t in EVIDENCE_TABLES, `${t} holds evidence but has no entry in retention-contract.ts`);
});
```

- [ ] **Step 2: Run** — FAIL (module not found)

- [ ] **Step 3: Implement**

```ts
// supabase/functions/_shared/retention-contract.ts
// Every table that holds observation evidence or policy excerpts and how it is pruned (spec 2026-12-02 §11.10, AC28).
// tests/foundation/retention-contract.test.mjs checks each rule against the migrations.
export const EVIDENCE_TABLES = {
  tracking_check_observations: { rule: 'retention_function', fn: 'tracking_check_retention', interval: '90 days' },
  // Sanitised host + path only (PR 0); deleted with its run (user delete or account deletion).
  tracking_check_findings: { rule: 'follows', parent: 'tracking_check_runs', reason: 'sanitised summary evidence, lives as long as the report' },
} as const;
```

If the second test lists more existing tables, for example a `*_snapshot*` table from another feature, give each one
an entry with its real rule. Where no rule exists, report it to Daniel and do not invent one.

- [ ] **Step 4: Run** — PASS

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/retention-contract.ts tests/foundation/retention-contract.test.mjs
git commit -m "test(security): retention contract for evidence tables"
```

---

### Task 12: Full suite, PR, and deploy (deploy only on Daniel's go)

- [ ] **Step 1: Full checks**

Run: `npm run test:foundation` → all PASS; `npm run build` → succeeds (includes ontology `--check` and pin-tracker; neither should change).
If the build rewrote the WP plugin zip with only line-ending changes, revert it (`git checkout -- <zip>`).

- [ ] **Step 2: Push and open the PR**

```bash
git push -u origin fix/privacy-intel-pr0-security
gh pr create --title "Privacy Intelligence PR 0: security baseline" --body "<summary of Tasks 1–11, AC16/AC28 coverage, deploy steps below>

🤖 Generated with [Claude Code](https://claude.com/claude-code)"
```

- [ ] **Step 3: After merge, on Daniel's go, in this order**
  1. `supabase db push --remote --yes` (share-expiry migration).
  2. `supabase functions deploy tracking-check-worker tracking-check-start tracking-check-report form-detector site-uptime` from `main`.
  3. `supabase functions delete cookie-importer`.
  4. Inventory: `node --experimental-strip-types scripts/security/sanitise-tracking-check.mjs` with the service role key in the shell env only. Show Daniel the counts, then run `--apply` on his go and re-run the inventory: `observationsChanged` and `findingsChanged` must be 0.
  5. Task 10 step 4 `pg_policies` query.
  6. `npm run build` from `main` and FTP `dist` (GDPRSettings + share UI); verify the new `index-*.js` is live.
  7. Run one Tracking Check on cortiq.se, then `select data::text ~ '[?&][a-z_]+=[^~&]' as leak from tracking_check_observations order by created_at desc limit 5;` → all `false` except kept values (gcs, tid, …). Check by reading one row.

---

## Self-review notes (done while writing)

- Spec coverage for PR 0:
  - probe-side sanitisation → T1, T2
  - stored URLs → T3
  - cookie-importer → T7
  - location wording → T8
  - SSRF for `safe-url`, `fetch-probe`, `uptime` and form-detector → T4, T5, T6
  - isolation for Tracking Check and `gdpr_settings` → T10
  - share expiry and revocation → T9
  - retention contract → T11
  - AC16 parts in T2 and T7.
- The AC16 tracker/banner inventory-code guard and the policy-excerpt sanitisation belong to PR 3 and PR 4. PR 3 extends `retention-contract.ts`.
- One spec deviation is flagged for approval: DNS pinning (T5 step 6).
