# Privacy Intelligence PR 2 — Registries Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the pure-code registries Privacy Intelligence reads from: one cookie registry (replacing three legacy lists), vendor privacy fields with IP processing per purpose, the attribute catalogue, difference rules with the fact comparison, the CMP category map and the policy term list (sv + en).

**Architecture:** Everything is pure, erasable TypeScript under `supabase/functions/_shared/` and has no database or network access. `cookie-registry.ts` becomes the only source of cookie patterns: `tracking-vendors.ts` reads its per-vendor cookie lists from it, and `cookie-scanner` looks cookies up in it. The remaining files are new and no Edge Function calls them yet (the fact store is PR 3, collectors PR 4, outputs PR 5). Only two behaviours change at runtime: cookie-scanner's labels, and the dropped `_gtag` entry.

**Tech Stack:** TypeScript (erasable only), `node --test` with built-in type stripping (Node 24), the `edge-harness.mjs` loader for the cookie-scanner handler test.

**Spec:** `docs/superpowers/specs/2026-12-02-privacy-intelligence-fact-registry-design.md`, covering §4.1–§4.3, §4.6, §5.4, §6.1–§6.4, §7.5, §13a and ACs 3, 4, 20 (mapping part), 22 (terms part) and 23 (concepts exist). It lives on the local branch `docs/privacy-intelligence-spec`. Read it with `git show docs/privacy-intelligence-spec:docs/superpowers/specs/2026-12-02-privacy-intelligence-fact-registry-design.md`.

**Worktree / branch:** `C:\Users\Lenovo\projects\cortiq-pr2`, branch `feat/privacy-intel-registries`, from main dcddc6e (PR 1 #219 merged).

## Global Constraints

- Never commit credentials or `.env`. Never change `.env`. Synthetic hosts in tests are `*.example`, and fixtures are synthetic.
- Copy rule: "These are CortIQ's technical defaults, not legal advice." Never write "compliant", "no consent needed", "consent-free" or "no banner needed". Never say a policy is complete or fulfilled.
- Code, comments and copy are in English. Swedish appears only as policy-term aliases.
- Edge code must be erasable TypeScript: `import type` for type-only imports, and no `enum`, `namespace` or parameter properties.
- `null` = unknown, shown as unknown (§6.4). Never fill a vendor fact that was not verified at a source with a checked date.
- A documented lifetime is the vendor's own published value with source URL + checked date. Observed values never go in the registry.
- No SQL, no migration, no Edge deploy needed in this PR. `cookie-scanner` changes behaviour only in labels (see Task 1), and its deploy waits for Daniel's go.
- `.gitignore` is not touched. All new files sit under already-tracked directories.

## Review Focus

1. **A cookie name matching two patterns.** For example `heatmap_consent` matches both CortIQ's `/^heatmap_/` and a legacy fallback. The first entry in registry order wins, the same as Tracking Check's vendor order today. The test is in Task 1.
2. **Unknown cookie.** The registry returns `null` and never `'necessary'`. Only cookie-scanner's legacy row keeps its stored "manual categorization needed" fallback. The test is in Task 1.
3. **Same cookie, different consent states, markets or browsers.** This is never a `conflict`: the result is `not_comparable` with reason `different_context` (AC4). The test is in Task 4.
4. **A OneTrust custom group with an unknown name.** It maps to no purposes, `checkManually: true` and mapping `unknown`, never an assumed purpose. A standard group whose site name points elsewhere is flagged too. The test is in Task 5.
5. **Policy text in another language, or a hit only on a generic word.** The result is `check_manually`, never `mentioned`. The test is in Task 6.

---

## File structure

| File | Responsibility |
|---|---|
| `supabase/functions/_shared/cookie-registry.ts` (new) | Cookie patterns → vendor, category, purposes, method, documented lifetime; `cookieEntry`, `cookieCategory`, `cookiePatterns`, `cookieKey` |
| `supabase/functions/_shared/tracking-vendors.ts` (modify) | Cookie lists come from the registry; `FALLBACK_COOKIES` and `cookieCategory` move out; adds `privacy?: VendorPrivacy`, `vendorPrivacy`, `ipProcessingPurposes` |
| `supabase/functions/cookie-scanner/index.ts` (modify) | `COOKIE_DATABASE` is replaced by a registry lookup |
| `supabase/functions/_shared/privacy-intel/attributes.ts` (new) | Source kinds, subject kinds, attribute catalogue, value validation, `contextKey` |
| `supabase/functions/_shared/privacy-intel/differences.ts` (new) | Catalogued expected differences + `compareFacts` |
| `supabase/functions/_shared/cmp-categories.ts` (new) | CMP category → purposes/signals map, config parsers, bundling finding |
| `supabase/functions/_shared/privacy-intel/policy-terms.ts` (new) | Concept terms (en + sv), normalising, matching, language, lifetime parsing |
| `tests/foundation/cookie-registry.test.mjs` (new) | Task 1 |
| `tests/foundation/cookie-scanner-registry.test.mjs` (new) | Task 1 |
| `tests/foundation/tracking-check-vendors.test.mjs` (modify) | Task 1: `cookieCategory` import moves |
| `tests/foundation/vendor-privacy.test.mjs` (new) | Task 2 |
| `tests/foundation/privacy-intel-attributes.test.mjs` (new) | Task 3 |
| `tests/foundation/privacy-intel-differences.test.mjs` (new) | Task 4 |
| `tests/foundation/cmp-categories.test.mjs` (new) | Task 5 |
| `tests/foundation/policy-terms.test.mjs` (new) | Task 6 |
| `CLAUDE.md` (modify) | Task 7: section "Privacy Intelligence registries" |

---

### Task 1: Cookie registry (single source)

**Files:**
- Create: `supabase/functions/_shared/cookie-registry.ts`
- Modify: `supabase/functions/_shared/tracking-vendors.ts`: every vendor's `cookies: [...]` literal, `FALLBACK_COOKIES` (~l.645) and `cookieCategory` (~l.697)
- Modify: `supabase/functions/cookie-scanner/index.ts:38-61` (COOKIE_DATABASE) and `:332-375` (categorizeCookie)
- Modify: `tests/foundation/tracking-check-vendors.test.mjs:3,81-88`
- Test: `tests/foundation/cookie-registry.test.mjs`, `tests/foundation/cookie-scanner-registry.test.mjs`

**Interfaces:**
- Consumes: `ConsentCategory` (`tracking-check/types.ts`), `Purpose` (`jurisdiction/types.ts`), `Method` (`jurisdiction/methods.ts`)
- Produces:
  - `COOKIE_REGISTRY_VERSION: string`
  - `interface DocumentedLifetime { seconds: number | 'session'; source: string; checked: string }`
  - `interface CookieEntry { pattern: RegExp; vendorId: string | null; category: ConsentCategory; purposes: readonly Purpose[]; method: Method; documented: DocumentedLifetime | null; renewedOnActivity: boolean | null; provider?: string; description?: string }`
  - `COOKIE_REGISTRY: readonly CookieEntry[]`
  - `cookieEntry(name: string): CookieEntry | null`
  - `cookieCategory(name: string): ConsentCategory | null`
  - `cookiePatterns(vendorId: string): RegExp[]`
  - `cookieKey(c: { name: string; domain: string; path?: string; partitionedTopLevelSite?: string | null }): string`

- [ ] **Step 1: Write the failing registry test**

`tests/foundation/cookie-registry.test.mjs`:

```js
// Spec 2026-12-02 §6.1–§6.2: one cookie registry; Tracking Check's vendor cookie lists are read from it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COOKIE_REGISTRY, cookieEntry, cookieCategory, cookiePatterns, cookieKey } from '../../supabase/functions/_shared/cookie-registry.ts';
import { TRACKING_VENDORS, vendorById, vendorForName } from '../../supabase/functions/_shared/tracking-vendors.ts';

const DAY = 86400;

test("every vendor's cookie list is exactly its registry entries, same RegExp objects, same order", () => {
  for (const v of TRACKING_VENDORS) {
    const fromRegistry = COOKIE_REGISTRY.filter((e) => e.vendorId === v.id).map((e) => e.pattern);
    assert.equal(v.cookies.length, fromRegistry.length, v.id);
    v.cookies.forEach((re, i) => assert.strictEqual(re, fromRegistry[i], `${v.id} pattern ${i}`));
  }
});

test('every registry vendor id exists and the entry category equals the vendor category', () => {
  for (const e of COOKIE_REGISTRY) {
    if (e.vendorId === null) { assert.ok(e.provider, `${e.pattern} without vendor needs a provider`); continue; }
    const v = vendorById(e.vendorId);
    assert.ok(v, `${e.vendorId} missing from tracking-vendors.ts`);
    assert.equal(e.category, v.category, String(e.pattern));
  }
});

test('purposes follow the category and every entry is a cookie_or_storage method', () => {
  const expected = { analytics: ['statistics'], marketing: ['ad_measurement', 'ad_personalization'], necessary: [], preferences: [] };
  for (const e of COOKIE_REGISTRY) {
    assert.deepEqual([...e.purposes], expected[e.category], String(e.pattern));
    assert.equal(e.method, 'cookie_or_storage');
  }
});

test('documented lifetimes carry a source URL and a checked date', () => {
  for (const e of COOKIE_REGISTRY) {
    if (!e.documented) continue;
    assert.match(e.documented.source, /^https:\/\//, String(e.pattern));
    assert.match(e.documented.checked, /^\d{4}-\d{2}-\d{2}$/, String(e.pattern));
    assert.ok(e.documented.seconds === 'session' || e.documented.seconds > 0, String(e.pattern));
  }
  assert.equal(cookieEntry('_ga').documented.seconds, 730 * DAY);
  assert.equal(cookieEntry('_ga').renewedOnActivity, true);
  assert.equal(cookieEntry('_ga_TEST123456').documented.seconds, 730 * DAY);
  assert.equal(cookieEntry('_gcl_aw').documented.seconds, 90 * DAY);
  assert.equal(cookieEntry('_gcl_gb').documented, null, 'only _gcl_au/_aw/_dc are documented at 90 days');
  assert.equal(cookieEntry('_fbc').documented.seconds, 90 * DAY);
  assert.equal(cookieEntry('_fbp').documented, null, 'Meta documents no _fbp lifetime');
  assert.equal(cookieEntry('IDE').documented, null, 'IDE varies by region');
});

test('one sample name per vendor resolves to the same vendor as before the move', () => {
  const samples = {
    _ga: 'ga4', YSC: 'youtube', _gcl_au: 'google-ads', __hstc: 'hubspot', _fbp: 'meta', li_fat_id: 'linkedin',
    _rdt_uuid: 'reddit', _uetsid: 'microsoft-ads', _clck: 'clarity', _extellio_id: 'extellio', RT: 'akamai-mpulse',
    s_vi: 'adobe-analytics', kndctr_X_identity: 'adobe-edge', AMCV_X: 'adobe-ecid', mbox: 'adobe-target',
    demdex: 'adobe-audience-manager', _cs_id: 'contentsquare', _hjSessionUser_1: 'hotjar', optimizelyEndUserId: 'optimizely',
    cortiq_session_id: 'cortiq', _lfa: 'leadfeeder', _zitok: 'zoominfo', izcid: 'inzynk', _ttp: 'tiktok-pixel',
    _pin_unauth: 'pinterest-pixel', _scid: 'snap-pixel', personalization_id: 'x-pixel', cto_bundle: 'criteo',
    _vwo_uuid: 'vwo', om_user_token: '1mind', wistia: 'wistia', vuid: 'vimeo', 'cookieyes-consent': 'cookieyes',
    CookieConsent: 'cookiebot', OptanonConsent: 'onetrust', cmplz_banner: 'complianz',
    'Dynamicweb.CookieOptInLevel': 'dynamicweb', uc_settings: 'usercentrics', CookieInformationConsent: 'cookie-information',
    _GRECAPTCHA: 'recaptcha',
  };
  for (const [name, id] of Object.entries(samples)) {
    assert.equal(cookieEntry(name)?.vendorId, id, name);
    assert.equal(vendorForName(name)?.id, id, name);
  }
});

test('Review Focus 1: a name matching two patterns takes the first entry in registry order', () => {
  // /^heatmap_/ (CortIQ, analytics) comes before any other heatmap pattern, as in Tracking Check's vendor order.
  assert.equal(cookieEntry('heatmap_consent').vendorId, 'cortiq');
  assert.equal(cookieCategory('heatmap_consent'), 'analytics');
  // The specific documented _gcl_ entry comes before the generic one.
  assert.equal(cookieEntry('_gcl_dc').documented.seconds, 90 * DAY);
});

test('Review Focus 2: an unknown cookie is null, never necessary', () => {
  assert.equal(cookieEntry('totally_unknown'), null);
  assert.equal(cookieCategory('totally_unknown'), null);
  assert.equal(cookieCategory(''), null);
});

test('fallback cookies without a vendor keep their category', () => {
  assert.equal(cookieCategory('wp-settings-1'), 'necessary');
  assert.equal(cookieEntry('wordpress_logged_in_abc').provider, 'WordPress');
  assert.equal(cookieEntry('PHPSESSID').provider, 'PHP');
  assert.equal(cookieCategory('cookieconsent_status'), 'preferences');
});

test('cookiePatterns returns [] for an unknown vendor or one without cookies', () => {
  assert.deepEqual(cookiePatterns('nope'), []);
  assert.deepEqual(cookiePatterns('gtm'), []);
});

test('cookieKey is the §6.1 identity: name@domain+path, partition appended, never name-only', () => {
  assert.equal(cookieKey({ name: '_ga', domain: '.Shop.Example', path: '/' }), 'cookie:_ga@.shop.example/');
  assert.equal(cookieKey({ name: '_ga', domain: 'shop.example' }), 'cookie:_ga@shop.example/');
  assert.equal(cookieKey({ name: 'x', domain: 'cdn.example', path: '/a', partitionedTopLevelSite: 'https://shop.example' }),
    'cookie:x@cdn.example/a#partitioned:https://shop.example');
  assert.notEqual(cookieKey({ name: '_ga', domain: 'a.example' }), cookieKey({ name: '_ga', domain: 'b.example' }));
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd /c/Users/Lenovo/projects/cortiq-pr2 && node --test tests/foundation/cookie-registry.test.mjs`
Expected: FAIL with `Cannot find module` for `cookie-registry.ts`.

- [ ] **Step 3: Write the registry**

`supabase/functions/_shared/cookie-registry.ts`:

```ts
// supabase/functions/_shared/cookie-registry.ts
// Spec 2026-12-02 §6.2: the one cookie registry. It replaces tracking-vendors' per-vendor lists, its FALLBACK_COOKIES and
// cookie-scanner's COOKIE_DATABASE. Name patterns are for registry lookup only, never identity (§6.1: cookieKey).
// Order matters: the first matching entry wins, in the vendor order Tracking Check has always used.
// documented = the vendor's own published lifetime with source and checked date; null = none found. Never an observed
// value. Must not import tracking-vendors.ts (that file reads its cookie lists from here). Erasable TS only.
import type { ConsentCategory } from './tracking-check/types.ts';
import type { Purpose } from './jurisdiction/types.ts';
import type { Method } from './jurisdiction/methods.ts';

export const COOKIE_REGISTRY_VERSION = '2026.12.03-1';

export interface DocumentedLifetime { seconds: number | 'session'; source: string; checked: string }
export interface CookieEntry {
  pattern: RegExp; vendorId: string | null; category: ConsentCategory; purposes: readonly Purpose[]; method: Method;
  documented: DocumentedLifetime | null; renewedOnActivity: boolean | null; provider?: string; description?: string;
}

const DAY = 86_400;
const CHECKED = '2026-12-03';
const GA_COOKIES = 'https://support.google.com/analytics/answer/11397207';
const GOOGLE_ADS_COOKIES = 'https://business.safety.google/adscookies/';
const META_FBC = 'https://developers.facebook.com/docs/marketing-api/conversions-api/parameters/fbp-and-fbc/';
const doc = (seconds: number, source: string): DocumentedLifetime => ({ seconds, source, checked: CHECKED });

const PURPOSES_BY_CATEGORY: Record<ConsentCategory, readonly Purpose[]> = {
  necessary: [], preferences: [], analytics: ['statistics'], marketing: ['ad_measurement', 'ad_personalization'],
};

type Extra = Partial<Pick<CookieEntry, 'documented' | 'renewedOnActivity' | 'provider' | 'description'>>;
type Pattern = RegExp | [RegExp, Extra];
const entry = (vendorId: string | null, category: ConsentCategory, p: Pattern): CookieEntry => {
  const [pattern, extra] = p instanceof RegExp ? [p, {}] : p;
  return { pattern, vendorId, category, purposes: PURPOSES_BY_CATEGORY[category], method: 'cookie_or_storage',
    documented: null, renewedOnActivity: null, ...extra };
};
const vendor = (vendorId: string, category: ConsentCategory, patterns: Pattern[]): CookieEntry[] =>
  patterns.map((p) => entry(vendorId, category, p));
const other = (pattern: RegExp, category: ConsentCategory, provider: string, description: string): CookieEntry =>
  entry(null, category, [pattern, { provider, description }]);

export const COOKIE_REGISTRY: readonly CookieEntry[] = [
  ...vendor('ga4', 'analytics', [
    // GA4 default 2 years, configurable "relative to most recent visit" (renewed) or "to first visit".
    [/^_ga$/, { documented: doc(730 * DAY, GA_COOKIES), renewedOnActivity: true, description: 'Distinguishes users' }],
    [/^_ga_/, { documented: doc(730 * DAY, GA_COOKIES), renewedOnActivity: true, description: 'Persists session state' }],
    [/^_gid$/, { documented: doc(DAY, GOOGLE_ADS_COOKIES), description: 'Distinguishes users' }],
    [/^_gat/, { description: 'Throttles request rate' }],
    [/^FPID$/, { documented: doc(730 * DAY, GOOGLE_ADS_COOKIES) }],
    [/^FPLC$/, { documented: doc(20 * 3600, GOOGLE_ADS_COOKIES) }],
    /^FPGSID$/,
  ]),
  ...vendor('youtube', 'preferences', [/^YSC$/, /^VISITOR_INFO1_LIVE$/, /^VISITOR_PRIVACY_METADATA$/, /^__Secure-YNID$/, /^__Secure-ROLLOUT_TOKEN$/]),
  ...vendor('google-ads', 'marketing', [
    [/^_gcl_(au|aw|dc)$/, { documented: doc(90 * DAY, GOOGLE_ADS_COOKIES), description: 'Stores ad click and conversion information' }],
    /^_gcl_/,
    // IDE: 13 months in the EEA/UK, 24 months elsewhere, so no single documented value.
    [/^IDE$/, { description: 'Ad targeting and measurement' }],
    [/^test_cookie$/, { documented: doc(15 * 60, GOOGLE_ADS_COOKIES) }],
  ]),
  ...vendor('hubspot', 'analytics', [/^__hstc$/, /^hubspotutk$/, /^__hssc$/, /^__hssrc$/]),
  ...vendor('meta', 'marketing', [
    [/^_fbp$/, { description: 'Identifies browsers for ad delivery and measurement' }],
    [/^_fbc$/, { documented: doc(90 * DAY, META_FBC), description: 'Stores the ad click id (fbclid)' }],
    [/^fr$/, { description: 'Ad delivery' }],
  ]),
  ...vendor('linkedin', 'marketing', [/^li_fat_id$/, /^li_sugr$/, /^li_gc$/, /^bcookie$/, /^lidc$/, /^UserMatchHistory$/, /^AnalyticsSyncHistory$/, /^ln_or$/]),
  ...vendor('reddit', 'marketing', [/^_rdt_uuid$/, /^_rdt_cid$/]),
  ...vendor('microsoft-ads', 'marketing', [/^_uetsid$/, /^_uetvid$/]),
  ...vendor('clarity', 'analytics', [/^_clck$/, /^_clsk$/, /^CLID$/, /^ANONCHK$/, /^SM$/, /^MR$/]),
  ...vendor('extellio', 'analytics', [/^_?extellio/i]),
  ...vendor('akamai-mpulse', 'analytics', [/^RT$/]),
  ...vendor('adobe-analytics', 'analytics', [/^s_(cc|sq|vi|fid|ecid|tp|ips|plt|lv|lv_s|vnum|invisit|nr\d*|ppvl?)$/, /^gpv(_|$)/]),
  ...vendor('adobe-edge', 'analytics', [/^kndctr_/]),
  ...vendor('adobe-ecid', 'analytics', [/^AMCVS?_/]),
  ...vendor('adobe-target', 'marketing', [/^mbox$/, /^at_check$/, /^mboxEdgeCluster$/]),
  ...vendor('adobe-audience-manager', 'marketing', [/^demdex$/, /^dpm$/, /^dextp$/, /^dst$/, /^aam_uuid$/]),
  ...vendor('contentsquare', 'analytics', [/^_cs_/]),
  ...vendor('hotjar', 'analytics', [/^_hj/]),
  ...vendor('optimizely', 'analytics', [/^optimizely/]),
  ...vendor('cortiq', 'analytics', [/^cortiq_/, [/^heatmap_/, { description: 'User behaviour and heatmap tracking' }]]),
  ...vendor('leadfeeder', 'marketing', [/^_lfa/]),
  ...vendor('zoominfo', 'marketing', [/^_zitok$/]),
  ...vendor('inzynk', 'marketing', [/^izcid$/, /^iztid$/]),
  ...vendor('tiktok-pixel', 'marketing', [/^_ttp$/]),
  ...vendor('pinterest-pixel', 'marketing', [/^_pin_unauth$/, /^_epik$/]),
  ...vendor('snap-pixel', 'marketing', [/^_scid/]),
  ...vendor('x-pixel', 'marketing', [/^personalization_id$/]),
  ...vendor('criteo', 'marketing', [/^cto_/]),
  ...vendor('vwo', 'analytics', [/^_vwo/, /^_vis_opt/]),
  ...vendor('1mind', 'preferences', [/^om_user_token$/]),
  ...vendor('wistia', 'preferences', [/^wistia$/]),
  ...vendor('vimeo', 'preferences', [/^vuid$/]),
  ...vendor('cookieyes', 'necessary', [/^cookieyes-consent$/]),
  ...vendor('cookiebot', 'necessary', [/^CookieConsent$/]),
  ...vendor('onetrust', 'necessary', [/^OptanonConsent$/, /^OptanonAlertBoxClosed$/]),
  ...vendor('complianz', 'necessary', [/^cmplz_/]),
  ...vendor('dynamicweb', 'necessary', [/^Dynamicweb\.CookieOptInLevel$/]),
  ...vendor('usercentrics', 'necessary', [/^uc_/]),
  ...vendor('cookie-information', 'necessary', [/^CookieInformationConsent$/]),
  ...vendor('recaptcha', 'necessary', [/^_GRECAPTCHA$/, /^rc::[a-f]/]),
  // Cookies with no vendor in tracking-vendors.ts (formerly FALLBACK_COOKIES / cookie-scanner's database).
  other(/^wordpress_/, 'necessary', 'WordPress', 'Core functionality and user sessions'),
  other(/^wp-settings-/, 'necessary', 'WordPress', 'User interface customisation'),
  other(/^PHPSESSID$/, 'necessary', 'PHP', 'Session management'),
  other(/^cookieconsent_status$/, 'preferences', 'Cookie Consent', 'Remembers the cookie choice'),
];

export const cookieEntry = (name: string): CookieEntry | null => COOKIE_REGISTRY.find((e) => e.pattern.test(name)) ?? null;
/** Registry category of a cookie name; null when unknown (never defaulted to 'necessary'). */
export const cookieCategory = (name: string): ConsentCategory | null => cookieEntry(name)?.category ?? null;
export const cookiePatterns = (vendorId: string): RegExp[] =>
  COOKIE_REGISTRY.filter((e) => e.vendorId === vendorId).map((e) => e.pattern);

/** §6.1 identity: cookie:<name>@<domain><path>[#partitioned:<top-level-site>]. Domain is lower-cased, name is not. */
export function cookieKey(c: { name: string; domain: string; path?: string; partitionedTopLevelSite?: string | null }): string {
  const base = `cookie:${c.name}@${c.domain.toLowerCase()}${c.path || '/'}`;
  return c.partitionedTopLevelSite ? `${base}#partitioned:${c.partitionedTopLevelSite}` : base;
}
```

- [ ] **Step 4: Point tracking-vendors at the registry**

In `tracking-vendors.ts`:
- Add `import { cookiePatterns } from './cookie-registry.ts';` after the `ConsentCategory` import.
- In every vendor whose `cookies:` literal is non-empty, replace the literal with `cookiePatterns('<that vendor id>')`. Leave the `cookies: []` literals as they are. Do this with a script that walks each `id: '<x>'` block, so no pattern is retyped by hand.
- Delete `FALLBACK_COOKIES` together with its comment, and delete `cookieCategory`.

In `tests/foundation/tracking-check-vendors.test.mjs`:
- Remove `cookieCategory` from the tracking-vendors import.
- Add `import { cookieCategory } from '../../supabase/functions/_shared/cookie-registry.ts';`.
- Rename the test at l.81 to `'attributes cookies and storage keys and falls back to registry entries without a vendor'`.

- [ ] **Step 5: Run the registry and vendor tests**

Run: `cd /c/Users/Lenovo/projects/cortiq-pr2 && node --test tests/foundation/cookie-registry.test.mjs tests/foundation/tracking-check-vendors.test.mjs`
Expected: PASS for all tests.

- [ ] **Step 6: Write the failing cookie-scanner test**

`tests/foundation/cookie-scanner-registry.test.mjs`:

```js
// cookie-scanner labels cookies from the shared cookie registry (spec 2026-12-02 §6.2), not its own list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadEdge, mockDatabase } from './edge-harness.mjs';

const SITE = '11111111-1111-4111-8111-111111111111';
const HTML = '<html><head><link href="/wp-content/x.css"><script>gtag("config","G-TEST")</script></head></html>';

async function scan() {
  const d = mockDatabase((op) => {
    if (op.table === 'sites' && op.type === 'select') return { data: { domain: 'shop.example' }, error: null };
    return { data: op.type === 'select' ? null : { id: 'row-1' }, error: null };
  });
  const fetch = async () => new Response(HTML, { status: 200, headers: { 'content-type': 'text/html' } });
  const handler = loadEdge('cookie-scanner', d.client, { fetch });
  const res = await handler(new Request('https://fn.test/', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer t' },
    body: JSON.stringify({ site_id: SITE, url: 'https://shop.example/' }),
  }));
  assert.equal(res.status, 200);
  const rows = d.calls.find((c) => c.table === 'detected_cookies' && c.type === 'upsert').payload;
  return Object.fromEntries(rows.map((r) => [r.cookie_name, r]));
}

test('known cookies get the registry category and the vendor name as provider', async () => {
  const rows = await scan();
  assert.equal(rows._ga.cookie_category, 'analytics');
  assert.equal(rows._ga.cookie_provider, 'Google Analytics 4');
  assert.equal(rows._ga.cookie_purpose, 'Distinguishes users');
  assert.equal(rows.PHPSESSID.cookie_category, 'necessary');
  assert.equal(rows.PHPSESSID.cookie_provider, 'PHP');
});

test('the source no longer keeps its own cookie list', () => {
  const src = readFileSync(new URL('../../supabase/functions/cookie-scanner/index.ts', import.meta.url), 'utf8');
  assert.equal(src.includes('COOKIE_DATABASE'), false);
  assert.ok(src.includes('cookieEntry('));
  const vendors = readFileSync(new URL('../../supabase/functions/_shared/tracking-vendors.ts', import.meta.url), 'utf8');
  assert.equal(vendors.includes('FALLBACK_COOKIES'), false);
});
```

- [ ] **Step 7: Run it to verify it fails**

Run: `cd /c/Users/Lenovo/projects/cortiq-pr2 && node --test tests/foundation/cookie-scanner-registry.test.mjs`
Expected: FAIL. The provider is `'Google Analytics'` from the old database rather than `'Google Analytics 4'`, and `COOKIE_DATABASE` is still present.

- [ ] **Step 8: Replace COOKIE_DATABASE and categorizeCookie**

In `cookie-scanner/index.ts`:
- Add the imports `import { cookieEntry } from "../_shared/cookie-registry.ts";` and `import { vendorById } from "../_shared/tracking-vendors.ts";`.
- Delete `COOKIE_DATABASE` and its comment.
- Replace the whole `categorizeCookie` with:

```ts
function categorizeCookie(cookieName: string, domain: string): DetectedCookie {
  const entry = cookieEntry(cookieName);
  // Legacy row contract (detected_cookies): an unknown cookie is stored as 'necessary' with a manual-categorisation
  // note. The registry itself never defaults an unknown name to 'necessary'.
  if (!entry) {
    return { name: cookieName, domain, category: 'necessary', purpose: 'Unknown purpose - manual categorization needed', provider: domain, is_third_party: false };
  }
  const provider = (entry.vendorId ? vendorById(entry.vendorId)?.name : entry.provider) ?? domain;
  return { name: cookieName, domain, category: entry.category, purpose: entry.description ?? 'Unknown purpose', provider, is_third_party: false };
}
```

The callers' `if (cookie)` checks stay correct, because the function still returns a cookie for every name.

- [ ] **Step 9: Run the scanner tests**

Run: `cd /c/Users/Lenovo/projects/cortiq-pr2 && node --test tests/foundation/cookie-scanner-registry.test.mjs tests/foundation/cookie-scanner-scope.test.mjs`
Expected: PASS for all tests.

- [ ] **Step 10: Commit**

```bash
git add supabase/functions/_shared/cookie-registry.ts supabase/functions/_shared/tracking-vendors.ts supabase/functions/cookie-scanner/index.ts tests/foundation/cookie-registry.test.mjs tests/foundation/cookie-scanner-registry.test.mjs tests/foundation/tracking-check-vendors.test.mjs
git commit -m "feat(registry): one cookie registry for Tracking Check and cookie-scanner"
```

---

### Task 2: Vendor privacy fields and IP processing per purpose

**Files:**
- Modify: `supabase/functions/_shared/tracking-vendors.ts`: the `Vendor` interface, the `ga4` and `google-ads` entries, plus new exports after `vendorById`
- Test: `tests/foundation/vendor-privacy.test.mjs`

**Interfaces:**
- Consumes: `Purpose` and `Market` (`jurisdiction/types.ts`), `VENDOR_TERMS_PACK` (`jurisdiction/vendor-terms.ts`, test only)
- Produces:
  - `interface PrivacySource { title: string; ref: string; checked: string }`
  - `interface VendorTransfer { dpf: boolean | null; scc: boolean | null; other: string | null; source: PrivacySource }`
  - `interface IpProcessing { purposes: readonly Purpose[]; from: string; markets: readonly Market[] | null; source: PrivacySource; termsRef: string | null }`
  - `interface VendorPrivacy { legalEntity: Record<string, string> | null; processingCountries: string[] | null; storageCountries: string[] | null; remoteAccessCountries: string[] | null; transfer: VendorTransfer | null; retention: string | null; privacyUrl: string | null; termsRefs: readonly string[]; ipProcessing: readonly IpProcessing[] }`
  - `Vendor.privacy?: VendorPrivacy`
  - `UNKNOWN_PRIVACY: VendorPrivacy`
  - `vendorPrivacy(id: string): VendorPrivacy | null`. It returns null for an unknown vendor id and `UNKNOWN_PRIVACY` for a vendor with no data.
  - `ipProcessingPurposes(vendorId: string, date: string, market: Market): Purpose[]`

- [ ] **Step 1: Write the failing test**

`tests/foundation/vendor-privacy.test.mjs`:

```js
// Spec 2026-12-02 §6.4 + §5.5: vendor privacy fields (null = unknown) and IP processing per purpose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TRACKING_VENDORS, vendorPrivacy, ipProcessingPurposes, UNKNOWN_PRIVACY } from '../../supabase/functions/_shared/tracking-vendors.ts';
import { VENDOR_TERMS_PACK } from '../../supabase/functions/_shared/jurisdiction/vendor-terms.ts';

const ruleIds = new Set(VENDOR_TERMS_PACK.rules.map((r) => r.id));
const DAY = /^\d{4}-\d{2}-\d{2}$/;

test('every termsRef resolves to a vendor-terms rule and every IP entry is sourced', () => {
  for (const v of TRACKING_VENDORS) {
    if (!v.privacy) continue;
    for (const ref of v.privacy.termsRefs) assert.ok(ruleIds.has(ref), `${v.id}: ${ref}`);
    for (const ip of v.privacy.ipProcessing) {
      assert.ok(ip.purposes.length > 0, v.id);
      assert.match(ip.from, DAY);
      assert.match(ip.source.ref, /^https:\/\//);
      assert.match(ip.source.checked, DAY);
      if (ip.termsRef) assert.ok(ruleIds.has(ip.termsRef), `${v.id}: ${ip.termsRef}`);
    }
  }
});

test('Google IP processing cites the same source as the google.ip_based_ads rule', () => {
  const rule = VENDOR_TERMS_PACK.rules.find((r) => r.id === 'google.ip_based_ads');
  for (const id of ['ga4', 'google-ads']) {
    const [ip] = vendorPrivacy(id).ipProcessing;
    assert.ok(rule.sources.some((s) => s.ref === ip.source.ref), id);
    assert.equal(ip.from, rule.effectiveFrom);
    assert.deepEqual([...ip.markets], [...rule.markets]);
  }
  assert.deepEqual([...vendorPrivacy('google-ads').termsRefs].sort(),
    ['google.consent_signals', 'google.ec_terms', 'google.eucp.measurement', 'google.eucp.personalization', 'google.ip_based_ads']);
});

test('IP purposes start on the effective date and only in the listed markets', () => {
  assert.deepEqual(ipProcessingPurposes('google-ads', '2026-08-02', 'eu'), []);
  assert.deepEqual(ipProcessingPurposes('google-ads', '2026-08-03', 'eu'), ['ad_measurement', 'ad_personalization']);
  assert.deepEqual(ipProcessingPurposes('ga4', '2026-12-03', 'ch'), ['ad_measurement', 'ad_personalization']);
  assert.deepEqual(ipProcessingPurposes('google-ads', '2026-12-03', 'us_other'), []);
  assert.deepEqual(ipProcessingPurposes('meta', '2026-12-03', 'eu'), [], 'no documented IP processing = none listed');
  assert.deepEqual(ipProcessingPurposes('nope', '2026-12-03', 'eu'), []);
});

test('unverified facts stay null: unknown is shown as unknown', () => {
  const g = vendorPrivacy('google-ads');
  assert.equal(g.legalEntity, null);
  assert.equal(g.transfer, null);
  assert.equal(g.privacyUrl, 'https://policies.google.com/privacy');
  assert.deepEqual(vendorPrivacy('meta'), UNKNOWN_PRIVACY);
  assert.equal(vendorPrivacy('nope'), null);
  assert.equal(UNKNOWN_PRIVACY.processingCountries, null);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd /c/Users/Lenovo/projects/cortiq-pr2 && node --test tests/foundation/vendor-privacy.test.mjs`
Expected: FAIL with `vendorPrivacy` not exported (SyntaxError on the named import).

- [ ] **Step 3: Implement**

In `tracking-vendors.ts`, add `import type { Market, Purpose } from './jurisdiction/types.ts';` below the existing imports, and add these declarations before `TRACKING_VENDORS`:

```ts
export interface PrivacySource { title: string; ref: string; checked: string }
export interface VendorTransfer { dpf: boolean | null; scc: boolean | null; other: string | null; source: PrivacySource }
/** Purposes the vendor documents for IP addresses it receives (spec §5.5: method ip_address without storage). */
export interface IpProcessing { purposes: readonly Purpose[]; from: string; markets: readonly Market[] | null; source: PrivacySource; termsRef: string | null }
/** Spec §6.4. Every field is null (or empty) until verified at a source; null = unknown, shown as unknown. */
export interface VendorPrivacy {
  /** Contracting entity per region, where it differs ({ eea: '…', us: '…' }). */
  legalEntity: Record<string, string> | null;
  processingCountries: string[] | null; storageCountries: string[] | null; remoteAccessCountries: string[] | null;
  transfer: VendorTransfer | null; retention: string | null; privacyUrl: string | null;
  /** Ids into the vendor-terms pack (jurisdiction/vendor-terms.ts). */
  termsRefs: readonly string[]; ipProcessing: readonly IpProcessing[];
}
export const UNKNOWN_PRIVACY: VendorPrivacy = {
  legalEntity: null, processingCountries: null, storageCountries: null, remoteAccessCountries: null,
  transfer: null, retention: null, privacyUrl: null, termsRefs: [], ipProcessing: [],
};
// Same source and start date as vendor-terms' google.ip_based_ads (a test keeps them equal).
const GOOGLE_IP: IpProcessing = {
  purposes: ['ad_measurement', 'ad_personalization'], from: '2026-08-03', markets: ['eu', 'uk', 'ch'], termsRef: 'google.ip_based_ads',
  source: { title: 'Google Analytics Help: Updates to Google Analytics Data Controls (IP addresses flow to linked Google Ads)', ref: 'https://support.google.com/analytics/answer/17016975', checked: '2026-12-03' },
};
// Legal entity and transfer basis were not confirmed at a Google source on 2026-12-03: left null.
const GOOGLE_PRIVACY = { ...UNKNOWN_PRIVACY, privacyUrl: 'https://policies.google.com/privacy', ipProcessing: [GOOGLE_IP] };
```

In the `Vendor` interface, add:

```ts
  /** Spec §6.4 privacy facts; absent = all unknown (see vendorPrivacy). */
  privacy?: VendorPrivacy;
```

In the `ga4` entry, add `privacy: { ...GOOGLE_PRIVACY, termsRefs: ['google.ip_based_ads'] },`.
In the `google-ads` entry, add `privacy: { ...GOOGLE_PRIVACY, termsRefs: ['google.eucp.personalization', 'google.eucp.measurement', 'google.consent_signals', 'google.ip_based_ads', 'google.ec_terms'] },`.

After `vendorById`, add:

```ts
/** Privacy facts for a vendor: UNKNOWN_PRIVACY when none are recorded, null for an id that is not a vendor. */
export function vendorPrivacy(id: string): VendorPrivacy | null {
  const v = byId.get(id);
  return v ? v.privacy ?? UNKNOWN_PRIVACY : null;
}

/** Purposes the vendor documents for received IP addresses on that date (YYYY-MM-DD) in that market. */
export function ipProcessingPurposes(vendorId: string, date: string, market: Market): Purpose[] {
  const out = new Set<Purpose>();
  for (const ip of vendorPrivacy(vendorId)?.ipProcessing ?? []) {
    if (date < ip.from || (ip.markets && !ip.markets.includes(market))) continue;
    for (const p of ip.purposes) out.add(p);
  }
  return [...out];
}
```

- [ ] **Step 4: Run the tests**

Run: `cd /c/Users/Lenovo/projects/cortiq-pr2 && node --test tests/foundation/vendor-privacy.test.mjs tests/foundation/tracking-check-vendors.test.mjs tests/foundation/vendor-signals.test.mjs`
Expected: PASS for all tests.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/tracking-vendors.ts tests/foundation/vendor-privacy.test.mjs
git commit -m "feat(registry): vendor privacy fields and Google IP processing per purpose"
```

---

### Task 3: Attribute catalogue

**Files:**
- Create: `supabase/functions/_shared/privacy-intel/attributes.ts`
- Test: `tests/foundation/privacy-intel-attributes.test.mjs`

**Interfaces:**
- Consumes: `PURPOSES`, `MARKETS` and `Market` (`jurisdiction/types.ts`)
- Produces:
  - `ATTRIBUTES_VERSION`
  - `SOURCE_KINDS`, `type SourceKind`, `SUBJECT_KINDS`, `type SubjectKind`, `type ValueType`
  - `interface AttributeDef { id; subjects: readonly SubjectKind[]; valueType: ValueType; unit: 'seconds' | 'ratio' | null; values?: readonly string[]; sourceKinds: readonly SourceKind[]; shareable: boolean; description: string }`
  - `ATTRIBUTES: readonly AttributeDef[]`
  - `attribute(id): AttributeDef | null`, `isAttribute(id): boolean`
  - `allowsSource(id, kind): boolean`, `allowsSubject(id, kind): boolean`
  - `validateFactValue(id, value): string[]`
  - `interface FactContext { market?: Market; consent_state?: string; environment?: { test_location?: string; browser?: string; engine_version?: string }; period?: { from: string; to: string } }`
  - `contextKey(ctx: FactContext): string`

- [ ] **Step 1: Write the failing test**

`tests/foundation/privacy-intel-attributes.test.mjs`:

```js
// Spec 2026-12-02 §4.1, §4.2, §4.6: source kinds, subject kinds and the attribute catalogue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ATTRIBUTES, SOURCE_KINDS, SUBJECT_KINDS, attribute, isAttribute, allowsSource, allowsSubject, validateFactValue, contextKey } from '../../supabase/functions/_shared/privacy-intel/attributes.ts';

test('the five source kinds and ten subject kinds of the spec', () => {
  assert.deepEqual([...SOURCE_KINDS], ['observed_test', 'observed_traffic', 'configured', 'customer_declared', 'legal_assessment']);
  assert.deepEqual([...SUBJECT_KINDS], ['cookie', 'storage_key', 'vendor', 'tag', 'request', 'consent_signal', 'setting', 'transfer', 'contract', 'market_traffic']);
});

test('catalogue entries are unique and well-formed', () => {
  const ids = new Set();
  for (const a of ATTRIBUTES) {
    assert.ok(!ids.has(a.id), a.id); ids.add(a.id);
    assert.match(a.id, /^[a-z_]+$/);
    assert.ok(a.subjects.length && a.subjects.every((s) => SUBJECT_KINDS.includes(s)), a.id);
    assert.ok(a.sourceKinds.length && a.sourceKinds.every((s) => SOURCE_KINDS.includes(s)), a.id);
    if (a.valueType === 'enum' || a.valueType === 'enum_list') assert.ok(a.values?.length, a.id);
    assert.ok(a.description.length > 10, a.id);
  }
  for (const id of ['lifetime', 'presence', 'category', 'purposes', 'vendor', 'partitioned', 'third_party', 'set_by', 'renewed_on_activity', 'retention', 'consent_signal', 'enhanced_conversions', 'traffic_share', 'consent_answers', 'policy_hash', 'transfer_countries', 'contract_terms_accepted']) {
    assert.ok(isAttribute(id), id);
  }
  assert.equal(isAttribute('compliance_score'), false);
  assert.equal(attribute('nope'), null);
});

test('source and subject guards', () => {
  assert.equal(allowsSource('lifetime', 'observed_test'), true);
  assert.equal(allowsSource('lifetime', 'observed_traffic'), false);
  assert.equal(allowsSource('traffic_share', 'observed_traffic'), true);
  assert.equal(allowsSource('nope', 'configured'), false);
  assert.equal(allowsSubject('lifetime', 'cookie'), true);
  assert.equal(allowsSubject('lifetime', 'vendor'), false);
});

test('validateFactValue checks the value against its type', () => {
  assert.deepEqual(validateFactValue('lifetime', 34560000), []);
  assert.deepEqual(validateFactValue('lifetime', 'session'), []);
  assert.ok(validateFactValue('lifetime', -1).length);
  assert.ok(validateFactValue('lifetime', '2 years').length);
  assert.deepEqual(validateFactValue('presence', 'absent'), []);
  assert.ok(validateFactValue('presence', 'removed').length, 'never "removed" as a fact');
  assert.deepEqual(validateFactValue('purposes', ['statistics', 'ad_measurement']), []);
  assert.ok(validateFactValue('purposes', ['statistics', 'statistics']).length);
  assert.ok(validateFactValue('purposes', ['retargeting']).length);
  assert.deepEqual(validateFactValue('traffic_share', 0.41), []);
  assert.ok(validateFactValue('traffic_share', 41).length);
  assert.deepEqual(validateFactValue('consent_answers', 12), []);
  assert.ok(validateFactValue('consent_answers', 1.5).length);
  assert.deepEqual(validateFactValue('transfer_countries', ['US', 'IE']), []);
  assert.ok(validateFactValue('transfer_countries', ['usa']).length);
  assert.deepEqual(validateFactValue('policy_hash', 'a'.repeat(64)), []);
  assert.ok(validateFactValue('policy_hash', 'xyz').length);
  assert.deepEqual(validateFactValue('partitioned', false), []);
  assert.ok(validateFactValue('partitioned', 'false').length);
  assert.deepEqual(validateFactValue('vendor', 'ga4'), []);
  assert.ok(validateFactValue('vendor', '').length);
  assert.ok(validateFactValue('nope', 1).length);
});

test('contextKey is canonical: key order and undefined fields do not change identity', () => {
  const a = contextKey({ market: 'eu', consent_state: 'accepted', environment: { browser: 'chromium', test_location: 'DE' } });
  const b = contextKey({ environment: { test_location: 'DE', browser: 'chromium' }, consent_state: 'accepted', market: 'eu', period: undefined });
  assert.equal(a, b);
  assert.notEqual(a, contextKey({ market: 'uk', consent_state: 'accepted', environment: { browser: 'chromium', test_location: 'DE' } }));
  assert.equal(contextKey({}), '{}');
});

test('only attributes marked shareable may reach a share link', () => {
  assert.equal(attribute('policy_hash').shareable, false);
  assert.equal(attribute('contract_terms_accepted').shareable, false, 'declared contract details stay out of share links (AC14)');
  assert.equal(attribute('lifetime').shareable, true);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd /c/Users/Lenovo/projects/cortiq-pr2 && node --test tests/foundation/privacy-intel-attributes.test.mjs`
Expected: FAIL with `Cannot find module` for `attributes.ts`.

- [ ] **Step 3: Implement**

`supabase/functions/_shared/privacy-intel/attributes.ts`:

```ts
// supabase/functions/_shared/privacy-intel/attributes.ts
// Spec 2026-12-02 §4.1–§4.2, §4.6: what a fact can say. A fact = subject + attribute + source + context; this catalogue
// defines each attribute's value type, unit, allowed subjects and source kinds, and whether it may appear in a share
// link. The privacy_facts SQL CHECKs are generated from it in PR 3 (ontology-generator approach). Erasable TS only.
import { PURPOSES } from '../jurisdiction/types.ts';
import type { Market } from '../jurisdiction/types.ts';

export const ATTRIBUTES_VERSION = '2026.12.03-1';
export const SOURCE_KINDS = ['observed_test', 'observed_traffic', 'configured', 'customer_declared', 'legal_assessment'] as const;
export type SourceKind = typeof SOURCE_KINDS[number];
export const SUBJECT_KINDS = ['cookie', 'storage_key', 'vendor', 'tag', 'request', 'consent_signal', 'setting', 'transfer', 'contract', 'market_traffic'] as const;
export type SubjectKind = typeof SUBJECT_KINDS[number];
// duration: whole seconds ≥ 0 or 'session'. ratio: 0–1. country_list: ISO 3166-1 alpha-2, upper case.
export type ValueType = 'duration' | 'enum' | 'enum_list' | 'string' | 'boolean' | 'ratio' | 'count' | 'country_list' | 'hash';

export interface AttributeDef {
  id: string; subjects: readonly SubjectKind[]; valueType: ValueType; unit: 'seconds' | 'ratio' | null;
  values?: readonly string[]; sourceKinds: readonly SourceKind[]; shareable: boolean; description: string;
}

const CATEGORIES = ['necessary', 'analytics', 'marketing', 'preferences'];
const TEST = ['observed_test'] as const;
const CONFIG_DECLARED = ['configured', 'customer_declared'] as const;

export const ATTRIBUTES: readonly AttributeDef[] = [
  { id: 'lifetime', subjects: ['cookie'], valueType: 'duration', unit: 'seconds', sourceKinds: ['observed_test', 'configured', 'customer_declared'], shareable: true,
    description: 'Cookie lifetime: expiry minus the time it was set, or session.' },
  { id: 'presence', subjects: ['cookie', 'storage_key', 'tag', 'request'], valueType: 'enum', unit: null, values: ['present', 'absent'], sourceKinds: TEST, shareable: true,
    description: 'Seen or not seen in a comparable run (§4.5); never "removed".' },
  { id: 'category', subjects: ['cookie', 'storage_key', 'tag', 'vendor'], valueType: 'enum', unit: null, values: CATEGORIES, sourceKinds: CONFIG_DECLARED, shareable: true,
    description: 'Consent category a CMP or the customer assigns.' },
  { id: 'purposes', subjects: ['cookie', 'storage_key', 'tag', 'vendor', 'request'], valueType: 'enum_list', unit: null, values: PURPOSES, sourceKinds: CONFIG_DECLARED, shareable: true,
    description: 'Purposes (jurisdiction engine PURPOSES) a configuration or the customer states.' },
  { id: 'vendor', subjects: ['cookie', 'storage_key', 'tag', 'request'], valueType: 'string', unit: null, sourceKinds: ['observed_test', 'configured', 'customer_declared'], shareable: true,
    description: 'Vendor id from tracking-vendors.ts.' },
  { id: 'partitioned', subjects: ['cookie'], valueType: 'boolean', unit: null, sourceKinds: TEST, shareable: true,
    description: 'Cookie set with the Partitioned attribute (CHIPS).' },
  { id: 'third_party', subjects: ['cookie', 'request'], valueType: 'boolean', unit: null, sourceKinds: TEST, shareable: true,
    description: 'Set by or sent to a host outside the site\'s registrable domain.' },
  { id: 'set_by', subjects: ['cookie'], valueType: 'enum', unit: null, values: ['http', 'js'], sourceKinds: TEST, shareable: true,
    description: 'Set by a Set-Cookie header or by document.cookie (browser caps differ).' },
  { id: 'renewed_on_activity', subjects: ['cookie'], valueType: 'boolean', unit: null, sourceKinds: CONFIG_DECLARED, shareable: true,
    description: 'Expiry is reset on each visit.' },
  { id: 'retention', subjects: ['setting'], valueType: 'duration', unit: 'seconds', sourceKinds: CONFIG_DECLARED, shareable: true,
    description: 'Data retention period of a configured tool (e.g. GA4 event data).' },
  { id: 'consent_signal', subjects: ['consent_signal'], valueType: 'enum', unit: null, values: ['granted', 'denied', 'not_set'], sourceKinds: TEST, shareable: true,
    description: 'State of a vendor consent signal (e.g. Consent Mode ad_user_data) in a request.' },
  { id: 'enhanced_conversions', subjects: ['setting'], valueType: 'boolean', unit: null, sourceKinds: CONFIG_DECLARED, shareable: true,
    description: 'Enhanced Conversions switched on (method hashed_contact).' },
  { id: 'traffic_share', subjects: ['market_traffic'], valueType: 'ratio', unit: 'ratio', sourceKinds: ['observed_traffic'], shareable: true,
    description: 'Share of consent answers from a market in the period.' },
  { id: 'consent_answers', subjects: ['market_traffic'], valueType: 'count', unit: null, sourceKinds: ['observed_traffic'], shareable: true,
    description: 'Number of consent answers from a market in the period.' },
  { id: 'policy_hash', subjects: ['setting'], valueType: 'hash', unit: null, sourceKinds: ['configured'], shareable: false,
    description: 'SHA-256 of a fetched policy document.' },
  { id: 'transfer_countries', subjects: ['transfer', 'vendor'], valueType: 'country_list', unit: null, sourceKinds: CONFIG_DECLARED, shareable: true,
    description: 'Countries personal data is transferred to or accessed from.' },
  { id: 'contract_terms_accepted', subjects: ['contract'], valueType: 'boolean', unit: null, sourceKinds: CONFIG_DECLARED, shareable: false,
    description: 'Vendor terms (e.g. Google customer data terms) accepted.' },
];

const byId = new Map(ATTRIBUTES.map((a) => [a.id, a]));
export const attribute = (id: string): AttributeDef | null => byId.get(id) ?? null;
export const isAttribute = (id: string): boolean => byId.has(id);
export const allowsSource = (id: string, kind: SourceKind): boolean => !!byId.get(id)?.sourceKinds.includes(kind);
export const allowsSubject = (id: string, kind: SubjectKind): boolean => !!byId.get(id)?.subjects.includes(kind);

const COUNTRY = /^[A-Z]{2}$/;
const HASH = /^[a-f0-9]{64}$/;

/** Errors for a value of this attribute; [] = valid. */
export function validateFactValue(id: string, value: unknown): string[] {
  const a = byId.get(id);
  if (!a) return [`unknown attribute ${id}`];
  const isList = (check: (v: unknown) => boolean) => Array.isArray(value) && value.every(check) && new Set(value).size === value.length;
  let ok: boolean;
  switch (a.valueType) {
    case 'duration': ok = value === 'session' || (Number.isInteger(value) && (value as number) >= 0); break;
    case 'enum': ok = typeof value === 'string' && a.values!.includes(value); break;
    case 'enum_list': ok = isList((v) => typeof v === 'string' && a.values!.includes(v)); break;
    case 'string': ok = typeof value === 'string' && value.length > 0 && value.length <= 500; break;
    case 'boolean': ok = typeof value === 'boolean'; break;
    case 'ratio': ok = typeof value === 'number' && value >= 0 && value <= 1; break;
    case 'count': ok = Number.isInteger(value) && (value as number) >= 0; break;
    case 'country_list': ok = isList((v) => typeof v === 'string' && COUNTRY.test(v)); break;
    case 'hash': ok = typeof value === 'string' && HASH.test(value); break;
  }
  return ok ? [] : [`${id}: invalid ${a.valueType} value`];
}

export interface FactContext {
  market?: Market; consent_state?: string;
  environment?: { test_location?: string; browser?: string; engine_version?: string };
  period?: { from: string; to: string };
}

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) {
      const c = (v as Record<string, unknown>)[k];
      if (c !== undefined) out[k] = canonical(c);
    }
    return out;
  }
  return v;
}
/** Canonical string of a context (§4.2): part of a fact's identity. */
export const contextKey = (ctx: FactContext): string => JSON.stringify(canonical(ctx));
```

- [ ] **Step 4: Run the test**

Run: `cd /c/Users/Lenovo/projects/cortiq-pr2 && node --test tests/foundation/privacy-intel-attributes.test.mjs`
Expected: PASS for all tests.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/privacy-intel/attributes.ts tests/foundation/privacy-intel-attributes.test.mjs
git commit -m "feat(privacy-intel): attribute catalogue, source and subject kinds, context key"
```

---

### Task 4: Difference rules and fact comparison

**Files:**
- Create: `supabase/functions/_shared/privacy-intel/differences.ts`
- Test: `tests/foundation/privacy-intel-differences.test.mjs`

**Interfaces:**
- Consumes: `SourceKind`, `FactContext` and `attribute` (Task 3)
- Produces:
  - `DIFFERENCE_RULES_VERSION`
  - `interface DifferenceRule { id: string; attribute: 'lifetime'; engines: readonly string[]; setBy: 'http' | 'js' | null; capSeconds: number; reason: string; source: { title: string; ref: string; checked: string } }`
  - `DIFFERENCE_RULES`
  - `interface FactSide { sourceKind: SourceKind | 'documented'; subjectKey: string; attribute: string; value: unknown; context: FactContext; setBy?: 'http' | 'js' | null }`
  - `type ComparisonClass = 'match' | 'expected_difference' | 'configuration_mismatch' | 'conflict' | 'not_comparable'`
  - `interface Comparison { class: ComparisonClass; reason: string | null; ruleId: string | null; source: DifferenceRule['source'] | null; values: [{ sourceKind; value }, { sourceKind; value }] }`
  - `compareFacts(a: FactSide, b: FactSide): Comparison`
  - `inDraft(c: Comparison): boolean`
  - `openItem(c: Comparison): boolean`

- [ ] **Step 1: Write the failing test**

`tests/foundation/privacy-intel-differences.test.mjs`:

```js
// Spec 2026-12-02 §4.3 + AC3/AC4: comparison classes with no suggested winner; expected differences are catalogued rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DIFFERENCE_RULES, compareFacts, inDraft, openItem } from '../../supabase/functions/_shared/privacy-intel/differences.ts';

const DAY = 86400;
const SUBJECT = 'cookie:_ga@.shop.example/';
const side = (sourceKind, value, context = {}, extra = {}) => ({ sourceKind, subjectKey: SUBJECT, attribute: 'lifetime', value, context, ...extra });
const chromium = { consent_state: 'accepted', environment: { browser: 'chromium', test_location: 'DE' } };

test('every rule has a source with URL and checked date', () => {
  assert.ok(DIFFERENCE_RULES.length >= 2);
  for (const r of DIFFERENCE_RULES) {
    assert.match(r.source.ref, /^https:\/\//, r.id);
    assert.match(r.source.checked, /^\d{4}-\d{2}-\d{2}$/, r.id);
  }
});

test('AC3: documented 730 d vs observed 400 d in Chromium is an expected difference, used in the draft with both values', () => {
  const c = compareFacts(side('documented', 730 * DAY), side('observed_test', 400 * DAY, chromium));
  assert.equal(c.class, 'expected_difference');
  assert.equal(c.ruleId, 'chrome.cookie_max_age_400d');
  assert.match(c.source.ref, /developer\.chrome\.com/);
  assert.deepEqual(c.values.map((v) => v.value), [730 * DAY, 400 * DAY]);
  assert.equal(inDraft(c), true);
  assert.equal(openItem(c), false);
});

test('AC3: CMP configured 365 d vs observed 30 d is a configuration mismatch, kept out of the draft', () => {
  const c = compareFacts(side('configured', 365 * DAY), side('observed_test', 30 * DAY, chromium));
  assert.equal(c.class, 'configuration_mismatch');
  assert.equal(inDraft(c), false);
  assert.equal(openItem(c), true);
});

test('AC3: declared GA4 retention 2 months vs configured 14 months is a conflict', () => {
  const s = (k, v) => ({ sourceKind: k, subjectKey: 'setting:ga4.retention', attribute: 'retention', value: v, context: {} });
  const c = compareFacts(s('customer_declared', 61 * DAY), s('configured', 426 * DAY));
  assert.equal(c.class, 'conflict');
  assert.equal(c.ruleId, null);
  assert.equal(openItem(c), true);
});

test('Safari caps script-set cookies at 7 days; an HTTP-set cookie gets no such excuse', () => {
  const webkit = { environment: { browser: 'webkit' } };
  assert.equal(compareFacts(side('documented', 730 * DAY), side('observed_test', 7 * DAY, webkit, { setBy: 'js' })).ruleId, 'safari.js_cookie_7d');
  assert.equal(compareFacts(side('documented', 730 * DAY), side('observed_test', 7 * DAY, webkit, { setBy: 'http' })).class, 'conflict');
  assert.equal(compareFacts(side('documented', 730 * DAY), side('observed_test', 400 * DAY, { environment: { browser: 'gecko' } })).class, 'conflict',
    'the Chrome cap does not explain another engine');
});

test('the cap only explains a documented value above it', () => {
  assert.equal(compareFacts(side('documented', 90 * DAY), side('observed_test', 400 * DAY, chromium)).class, 'conflict');
});

test('lifetimes within tolerance match; session matches session', () => {
  assert.equal(compareFacts(side('documented', 730 * DAY), side('observed_test', 730 * DAY - 3600, chromium)).class, 'match');
  assert.equal(compareFacts(side('documented', 900), side('observed_test', 930, chromium)).class, 'match');
  assert.equal(compareFacts(side('documented', 900), side('observed_test', 1200, chromium)).class, 'conflict');
  assert.equal(compareFacts(side('configured', 'session'), side('observed_test', 'session', chromium)).class, 'match');
  assert.equal(compareFacts(side('configured', 'session'), side('observed_test', 400 * DAY, chromium)).class, 'configuration_mismatch');
});

test('Review Focus 3 / AC4: the same cookie in another consent state, market or browser is not comparable, never a conflict', () => {
  const accepted = side('observed_test', 400 * DAY, { consent_state: 'accepted', environment: { browser: 'chromium' } });
  const rejected = side('observed_test', 30 * DAY, { consent_state: 'rejected', environment: { browser: 'chromium' } });
  assert.deepEqual([compareFacts(accepted, rejected).class, compareFacts(accepted, rejected).reason], ['not_comparable', 'different_context']);
  const eu = side('observed_test', 400 * DAY, { market: 'eu' });
  const us = side('observed_test', 30 * DAY, { market: 'us_other' });
  assert.equal(compareFacts(eu, us).class, 'not_comparable');
  const webkit = side('observed_test', 7 * DAY, { environment: { browser: 'webkit' } });
  assert.equal(compareFacts(accepted, webkit).class, 'not_comparable');
  assert.equal(inDraft(compareFacts(eu, us)), false);
  assert.equal(openItem(compareFacts(eu, us)), false);
});

test('a context field set on one side only is comparable (documented values have no context)', () => {
  assert.equal(compareFacts(side('documented', 730 * DAY), side('observed_test', 730 * DAY, chromium)).class, 'match');
});

test('different subject or attribute is not comparable', () => {
  assert.equal(compareFacts(side('documented', 1), { ...side('documented', 1), subjectKey: 'cookie:_gid@.shop.example/' }).class, 'not_comparable');
  assert.equal(compareFacts(side('documented', 1), { ...side('documented', 1), attribute: 'presence' }).class, 'not_comparable');
});

test('lists compare as sets', () => {
  const p = (k, v) => ({ sourceKind: k, subjectKey: 'vendor:ga4', attribute: 'purposes', value: v, context: {} });
  assert.equal(compareFacts(p('configured', ['statistics', 'ad_measurement']), p('customer_declared', ['ad_measurement', 'statistics'])).class, 'match');
  assert.equal(compareFacts(p('configured', ['statistics']), p('customer_declared', ['ad_measurement'])).class, 'conflict');
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd /c/Users/Lenovo/projects/cortiq-pr2 && node --test tests/foundation/privacy-intel-differences.test.mjs`
Expected: FAIL with `Cannot find module` for `differences.ts`.

- [ ] **Step 3: Implement**

`supabase/functions/_shared/privacy-intel/differences.ts`:

```ts
// supabase/functions/_shared/privacy-intel/differences.ts
// Spec 2026-12-02 §4.3: comparison classes with no suggested winner. A difference is "expected" only when a catalogued
// rule below explains it (each with source + checked date); everything else that is not a configuration mismatch is a
// conflict. Drafts never pick between values. Documented renewal behaviour is not a rule yet: the probe does not record
// first-set vs renewed expiry until PR 4. Erasable TS only.
import type { FactContext, SourceKind } from './attributes.ts';

export const DIFFERENCE_RULES_VERSION = '2026.12.03-1';
const DAY = 86_400;

export interface DifferenceRule {
  id: string; attribute: 'lifetime'; engines: readonly string[]; setBy: 'http' | 'js' | null; capSeconds: number;
  reason: string; source: { title: string; ref: string; checked: string };
}

export const DIFFERENCE_RULES: readonly DifferenceRule[] = [
  { id: 'chrome.cookie_max_age_400d', attribute: 'lifetime', engines: ['chromium'], setBy: null, capSeconds: 400 * DAY,
    reason: 'Chromium browsers cap cookie expiry at 400 days from when the cookie is set (Chrome 104, August 2022).',
    source: { title: 'Chrome for Developers: Cookie Expires and Max-Age attributes now have upper limit', ref: 'https://developer.chrome.com/blog/cookie-max-age-expires', checked: '2026-12-03' } },
  { id: 'safari.js_cookie_7d', attribute: 'lifetime', engines: ['webkit'], setBy: 'js', capSeconds: 7 * DAY,
    reason: 'Safari (ITP 2.1) caps persistent cookies set by script (document.cookie) at seven days.',
    source: { title: 'WebKit: Intelligent Tracking Prevention 2.1', ref: 'https://webkit.org/blog/8613/intelligent-tracking-prevention-2-1/', checked: '2026-12-03' } },
];

export interface FactSide {
  sourceKind: SourceKind | 'documented'; subjectKey: string; attribute: string; value: unknown; context: FactContext;
  setBy?: 'http' | 'js' | null;
}
export type ComparisonClass = 'match' | 'expected_difference' | 'configuration_mismatch' | 'conflict' | 'not_comparable';
export interface Comparison {
  class: ComparisonClass; reason: string | null; ruleId: string | null; source: DifferenceRule['source'] | null;
  values: [{ sourceKind: FactSide['sourceKind']; value: unknown }, { sourceKind: FactSide['sourceKind']; value: unknown }];
}

const OBSERVED = new Set(['observed_test', 'observed_traffic']);
const STATED = new Set(['configured', 'customer_declared']);

// A field set on both sides with different values = different context (§4.2: context is part of identity).
function differentContext(a: FactContext, b: FactContext): boolean {
  const differs = (x: unknown, y: unknown) => x !== undefined && y !== undefined && x !== y;
  return differs(a.market, b.market) || differs(a.consent_state, b.consent_state)
    || differs(a.environment?.browser, b.environment?.browser) || differs(a.environment?.test_location, b.environment?.test_location)
    || differs(a.period?.from, b.period?.from) || differs(a.period?.to, b.period?.to);
}

const isSeconds = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
function sameValue(x: unknown, y: unknown, duration: boolean): boolean {
  if (duration && isSeconds(x) && isSeconds(y)) return Math.abs(x - y) <= (Math.max(x, y) >= DAY ? DAY : 60);
  if (Array.isArray(x) && Array.isArray(y)) return x.length === y.length && JSON.stringify([...x].sort()) === JSON.stringify([...y].sort());
  return JSON.stringify(x) === JSON.stringify(y);
}

function ruleFor(observed: FactSide, stated: FactSide): DifferenceRule | null {
  if (observed.sourceKind !== 'observed_test' || !isSeconds(observed.value) || !isSeconds(stated.value)) return null;
  const engine = observed.context.environment?.browser;
  return DIFFERENCE_RULES.find((r) => r.attribute === observed.attribute && !!engine && r.engines.includes(engine)
    && (r.setBy === null || r.setBy === observed.setBy)
    && (stated.value as number) > r.capSeconds && sameValue(observed.value, r.capSeconds, true)) ?? null;
}

export function compareFacts(a: FactSide, b: FactSide): Comparison {
  const values: Comparison['values'] = [{ sourceKind: a.sourceKind, value: a.value }, { sourceKind: b.sourceKind, value: b.value }];
  const out = (cls: ComparisonClass, reason: string | null = null, rule: DifferenceRule | null = null): Comparison =>
    ({ class: cls, reason, ruleId: rule?.id ?? null, source: rule?.source ?? null, values });
  if (a.subjectKey !== b.subjectKey || a.attribute !== b.attribute) return out('not_comparable', 'different_subject');
  if (differentContext(a.context, b.context)) return out('not_comparable', 'different_context');
  const duration = a.attribute === 'lifetime' || a.attribute === 'retention';
  if (sameValue(a.value, b.value, duration)) return out('match');
  const aObserved = OBSERVED.has(a.sourceKind), bObserved = OBSERVED.has(b.sourceKind);
  if (aObserved !== bObserved) {
    const [observed, stated] = aObserved ? [a, b] : [b, a];
    const rule = ruleFor(observed, stated);
    if (rule) return out('expected_difference', rule.reason, rule);
    if (STATED.has(stated.sourceKind)) return out('configuration_mismatch');
  }
  return out('conflict');
}

/** Usable in a draft sentence (both values and the reason are stated for an expected difference). */
export const inDraft = (c: Comparison): boolean => c.class === 'match' || c.class === 'expected_difference';
/** Goes to Open items as a finding or owner question. */
export const openItem = (c: Comparison): boolean => c.class === 'configuration_mismatch' || c.class === 'conflict';
```

- [ ] **Step 4: Run the test**

Run: `cd /c/Users/Lenovo/projects/cortiq-pr2 && node --test tests/foundation/privacy-intel-differences.test.mjs`
Expected: PASS for all tests.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/privacy-intel/differences.ts tests/foundation/privacy-intel-differences.test.mjs
git commit -m "feat(privacy-intel): difference rules and fact comparison classes (AC3, AC4)"
```

---

### Task 5: CMP categories

**Files:**
- Create: `supabase/functions/_shared/cmp-categories.ts`
- Test: `tests/foundation/cmp-categories.test.mjs`

**Interfaces:**
- Consumes: `Purpose` (`jurisdiction/types.ts`)
- Produces:
  - `CMP_CATEGORIES_VERSION`
  - `CMP_IDS`, `type CmpId`
  - `type ConsentModeSignal`
  - `interface CmpCategoryDef { id: string; label: string; purposes: readonly Purpose[]; signals: readonly ConsentModeSignal[]; necessary: boolean; checkManually: boolean }`
  - `type MappingSource = 'site_configuration' | 'default_mapping' | 'group_name' | 'unknown'`
  - `interface ResolvedCategory extends CmpCategoryDef { mapping: MappingSource; note: string | null }`
  - `interface CmpConfig { categories: { id: string; name?: string; purposes?: readonly Purpose[]; signals?: readonly ConsentModeSignal[] }[] }`
  - `DEFAULT_CATEGORIES: Record<CmpId, readonly CmpCategoryDef[]>`
  - `cortiqBannerConfig(dataCategories: string | null | undefined): CmpConfig`
  - `oneTrustConfig(domainJson: unknown): CmpConfig | null`
  - `resolveCmpCategories(cmp: CmpId, config?: CmpConfig | null): ResolvedCategory[]`
  - `BUNDLING_SOURCES`
  - `bundledChoices(cats): { categoryId: string; purposes: readonly Purpose[]; text: string; sources }[]`

- [ ] **Step 1: Write the failing test**

`tests/foundation/cmp-categories.test.mjs`:

```js
// Spec 2026-12-02 §13a + AC20 (mapping part) + §7.5 bundling.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CMP_IDS, DEFAULT_CATEGORIES, cortiqBannerConfig, oneTrustConfig, resolveCmpCategories, bundledChoices } from '../../supabase/functions/_shared/cmp-categories.ts';
import { PURPOSES } from '../../supabase/functions/_shared/jurisdiction/types.ts';

const ONETRUST_FIXTURE = { DomainData: { Groups: [
  { OptanonGroupId: 'C0001', GroupName: 'Strictly Necessary Cookies' },
  { OptanonGroupId: 'C0002', GroupName: 'Performance Cookies' },
  { OptanonGroupId: 'C0003', GroupName: 'Functional Cookies' },
  { OptanonGroupId: 'C0004', GroupName: 'Targeting Cookies' },
  { OptanonGroupId: 'C0005', GroupName: 'Social Media Cookies' },
  { OptanonGroupId: 'C0009', GroupName: 'Analytics Partners' },
  { OptanonGroupId: 'C0010', GroupName: 'Kundresa' },
] } };

test('every default category uses known purposes and every CMP has a necessary category', () => {
  for (const id of CMP_IDS) {
    assert.ok(DEFAULT_CATEGORIES[id].some((c) => c.necessary), id);
    for (const c of DEFAULT_CATEGORIES[id]) assert.ok(c.purposes.every((p) => PURPOSES.includes(p)), `${id}.${c.id}`);
  }
});

test('the CortIQ banner map mirrors consent-banner.js Consent Mode signals', () => {
  const m = Object.fromEntries(DEFAULT_CATEGORIES.cortiq.map((c) => [c.id, c.signals]));
  assert.deepEqual([...m.analytics], ['analytics_storage']);
  assert.deepEqual([...m.marketing], ['ad_storage', 'ad_user_data', 'ad_personalization']);
  assert.deepEqual([...m.preferences], ['functionality_storage', 'personalization_storage']);
  assert.deepEqual([...m.necessary], ['security_storage']);
});

test('only the categories the site configured exist (CortIQ data-categories)', () => {
  const cats = resolveCmpCategories('cortiq', cortiqBannerConfig('analytics'));
  assert.deepEqual(cats.map((c) => c.id), ['necessary', 'analytics']);
  assert.deepEqual(resolveCmpCategories('cortiq', cortiqBannerConfig(' Marketing , bogus ')).map((c) => c.id), ['necessary', 'marketing']);
  assert.deepEqual(cortiqBannerConfig(null), cortiqBannerConfig('analytics'), 'same default as parseCategories');
  assert.ok(cats.every((c) => c.mapping === 'default_mapping' && c.note === 'default mapping — not read from the site\'s configuration'));
});

test('AC20: OneTrust C0001–C0005 map by id, labelled as default mapping', () => {
  const cats = resolveCmpCategories('onetrust', oneTrustConfig(ONETRUST_FIXTURE));
  const by = Object.fromEntries(cats.map((c) => [c.id, c]));
  assert.equal(by.C0001.necessary, true);
  assert.deepEqual([...by.C0002.purposes], ['statistics']);
  assert.deepEqual([...by.C0003.purposes], []);
  assert.ok(by.C0004.purposes.includes('ad_personalization'));
  assert.equal(by.C0005.checkManually, true);
  for (const id of ['C0001', 'C0002', 'C0003', 'C0004']) assert.equal(by[id].mapping, 'default_mapping', id);
});

test('AC20: a custom OneTrust group maps by its name and is always checked manually', () => {
  const by = Object.fromEntries(resolveCmpCategories('onetrust', oneTrustConfig(ONETRUST_FIXTURE)).map((c) => [c.id, c]));
  assert.equal(by.C0009.mapping, 'group_name');
  assert.deepEqual([...by.C0009.purposes], ['statistics']);
  assert.equal(by.C0009.checkManually, true);
});

test('Review Focus 4: a custom group with an unknown name is never given a purpose', () => {
  const by = Object.fromEntries(resolveCmpCategories('onetrust', oneTrustConfig(ONETRUST_FIXTURE)).map((c) => [c.id, c]));
  assert.equal(by.C0010.mapping, 'unknown');
  assert.deepEqual([...by.C0010.purposes], []);
  assert.equal(by.C0010.checkManually, true);
  assert.equal(by.C0010.necessary, false);
});

test('Review Focus 4: a standard group whose site name points elsewhere is flagged for a manual check', () => {
  const cfg = oneTrustConfig({ DomainData: { Groups: [{ OptanonGroupId: 'C0002', GroupName: 'Marketing Cookies' }] } });
  const [c] = resolveCmpCategories('onetrust', cfg);
  assert.equal(c.checkManually, true);
  assert.match(c.note, /group name suggests other purposes/);
});

test('AC20: the site configuration wins over the default map', () => {
  const cfg = { categories: [{ id: 'necessary' }, { id: 'analytics', purposes: ['statistics'] }] };
  const by = Object.fromEntries(resolveCmpCategories('cortiq', cfg).map((c) => [c.id, c]));
  assert.deepEqual([...by.analytics.purposes], ['statistics'], 'default would add conversion');
  assert.equal(by.analytics.mapping, 'site_configuration');
  assert.equal(by.analytics.note, null);
  assert.equal(by.necessary.mapping, 'default_mapping');
});

test('no configuration: the default map for every category, each labelled', () => {
  const cats = resolveCmpCategories('cookiebot');
  assert.deepEqual(cats.map((c) => c.id), ['necessary', 'preferences', 'statistics', 'marketing']);
  assert.ok(cats.every((c) => c.mapping === 'default_mapping'));
});

test('oneTrustConfig returns null for anything that is not a domain JSON', () => {
  assert.equal(oneTrustConfig(null), null);
  assert.equal(oneTrustConfig({ DomainData: {} }), null);
  assert.equal(oneTrustConfig('x'), null);
});

test('§7.5: several purposes under one choice needs review, with PTS as the source; no approval wording', () => {
  const findings = bundledChoices(resolveCmpCategories('cortiq', cortiqBannerConfig('analytics,marketing')));
  const marketing = findings.find((f) => f.categoryId === 'marketing');
  assert.equal(marketing.text, 'Several purposes under one choice — needs review');
  assert.ok(marketing.sources.some((s) => s.ref === 'https://pts.se/internet-och-telefoni/kakor-cookies/'));
  assert.equal(findings.some((f) => f.categoryId === 'necessary'), false);
  for (const f of findings) assert.doesNotMatch(f.text, /compliant|approved|no consent needed/i);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd /c/Users/Lenovo/projects/cortiq-pr2 && node --test tests/foundation/cmp-categories.test.mjs`
Expected: FAIL with `Cannot find module` for `cmp-categories.ts`.

- [ ] **Step 3: Implement**

`supabase/functions/_shared/cmp-categories.ts`:

```ts
// supabase/functions/_shared/cmp-categories.ts
// Spec 2026-12-02 §13a: each CMP's categories → purposes (and Consent Mode signals where the CMP sets them). The site's
// own configuration decides which categories exist and, where it says so, what each covers; the default map fills the
// rest and every such mapping is labelled. Unknown custom groups are never given a purpose. Erasable TS only.
// CortIQ's technical defaults, not legal advice.
import type { Purpose } from './jurisdiction/types.ts';

export const CMP_CATEGORIES_VERSION = '2026.12.03-1';
export const CMP_IDS = ['cortiq', 'cortiq_wp', 'cookiebot', 'onetrust'] as const;
export type CmpId = typeof CMP_IDS[number];
export type ConsentModeSignal = 'ad_storage' | 'ad_user_data' | 'ad_personalization' | 'analytics_storage'
  | 'functionality_storage' | 'personalization_storage' | 'security_storage';

export interface CmpCategoryDef {
  id: string; label: string; purposes: readonly Purpose[]; signals: readonly ConsentModeSignal[]; necessary: boolean; checkManually: boolean;
}
export type MappingSource = 'site_configuration' | 'default_mapping' | 'group_name' | 'unknown';
export interface ResolvedCategory extends CmpCategoryDef { mapping: MappingSource; note: string | null }
export interface CmpConfig {
  categories: { id: string; name?: string; purposes?: readonly Purpose[]; signals?: readonly ConsentModeSignal[] }[];
}

const STATS: readonly Purpose[] = ['statistics', 'conversion'];
const ADS: readonly Purpose[] = ['ad_measurement', 'ad_personalization', 'ad_platform_sharing', 'attribution'];
const AD_SIGNALS: readonly ConsentModeSignal[] = ['ad_storage', 'ad_user_data', 'ad_personalization'];
const PREF_SIGNALS: readonly ConsentModeSignal[] = ['functionality_storage', 'personalization_storage'];
const cat = (id: string, label: string, purposes: readonly Purpose[], signals: readonly ConsentModeSignal[], necessary = false, checkManually = false): CmpCategoryDef =>
  ({ id, label, purposes, signals, necessary, checkManually });

// CortIQ banner (public/consent-banner.js Consent Mode map) and the WP plugin banner use the same four categories.
const CORTIQ: readonly CmpCategoryDef[] = [
  cat('necessary', 'Necessary', [], ['security_storage'], true),
  cat('analytics', 'Analytics', STATS, ['analytics_storage']),
  cat('marketing', 'Marketing', ADS, AD_SIGNALS),
  cat('preferences', 'Preferences', [], PREF_SIGNALS),
];

export const DEFAULT_CATEGORIES: Record<CmpId, readonly CmpCategoryDef[]> = {
  cortiq: CORTIQ,
  cortiq_wp: CORTIQ,
  cookiebot: [
    cat('necessary', 'Necessary', [], [], true),
    cat('preferences', 'Preferences', [], PREF_SIGNALS),
    cat('statistics', 'Statistics', STATS, ['analytics_storage']),
    cat('marketing', 'Marketing', ADS, AD_SIGNALS),
  ],
  // OneTrust's Consent Mode mapping is set per site in OneTrust, so no default signals.
  onetrust: [
    cat('C0001', 'Strictly necessary', [], [], true),
    cat('C0002', 'Performance', ['statistics'], []),
    cat('C0003', 'Functional', [], []),
    cat('C0004', 'Targeting', ADS, []),
    cat('C0005', 'Social media', [], [], false, true),
  ],
};

const DEFAULT_NOTE = 'default mapping — not read from the site\'s configuration';
// Literal keyword map for custom group names (en + sv). A hit is a guess: always checked manually.
const NAME_KEYWORDS: [RegExp, { purposes: readonly Purpose[]; necessary: boolean }][] = [
  [/necessary|essential|strictly|nödvändig/i, { purposes: [], necessary: true }],
  [/target|advertis|marketing|marknadsföring|reklam/i, { purposes: ADS, necessary: false }],
  [/performance|analytic|statistic|statistik|analys/i, { purposes: ['statistics'], necessary: false }],
  [/functional|preference|funktion|inställning/i, { purposes: [], necessary: false }],
];
const byName = (name: string | undefined) => (name ? NAME_KEYWORDS.find(([re]) => re.test(name))?.[1] ?? null : null);
const samePurposes = (a: readonly Purpose[], b: readonly Purpose[]) => a.length === b.length && a.every((p) => b.includes(p));

/** Same parsing as consent-banner.js parseCategories; 'necessary' always exists. */
export function cortiqBannerConfig(dataCategories: string | null | undefined): CmpConfig {
  const known = ['analytics', 'marketing', 'preferences'];
  const picked = String(dataCategories || 'analytics').toLowerCase().split(',').map((s) => s.trim()).filter((s) => known.includes(s));
  return { categories: ['necessary', ...(picked.length ? picked : ['analytics'])].map((id) => ({ id })) };
}

/** Groups from a OneTrust domain JSON (DomainData.Groups[].OptanonGroupId / GroupName); null when it is not one. */
export function oneTrustConfig(domainJson: unknown): CmpConfig | null {
  const groups = (domainJson as { DomainData?: { Groups?: unknown } } | null)?.DomainData?.Groups;
  if (!Array.isArray(groups)) return null;
  const categories = groups
    .filter((g) => g && typeof g.OptanonGroupId === 'string')
    .map((g) => ({ id: g.OptanonGroupId as string, name: typeof g.GroupName === 'string' ? g.GroupName : undefined }));
  return { categories };
}

export function resolveCmpCategories(cmp: CmpId, config?: CmpConfig | null): ResolvedCategory[] {
  const defaults = DEFAULT_CATEGORIES[cmp];
  const wanted = config ? config.categories : defaults.map((d) => ({ id: d.id }));
  return wanted.map((c): ResolvedCategory => {
    const def = defaults.find((d) => d.id === c.id);
    const label = c.name ?? def?.label ?? c.id;
    if (c.purposes) {
      return { id: c.id, label, purposes: c.purposes, signals: c.signals ?? def?.signals ?? [], necessary: def?.necessary ?? false,
        checkManually: false, mapping: 'site_configuration', note: null };
    }
    if (def) {
      const named = byName(c.name);
      const disagrees = !!named && (named.necessary !== def.necessary || !samePurposes(named.purposes, def.purposes));
      return { ...def, label, checkManually: def.checkManually || disagrees, mapping: 'default_mapping',
        note: disagrees ? `${DEFAULT_NOTE}; the group name suggests other purposes — check manually` : DEFAULT_NOTE };
    }
    const named = byName(c.name);
    if (named) {
      return { id: c.id, label, purposes: named.purposes, signals: [], necessary: named.necessary, checkManually: true,
        mapping: 'group_name', note: 'mapped from the group name — check manually' };
    }
    return { id: c.id, label, purposes: [], signals: [], necessary: false, checkManually: true, mapping: 'unknown',
      note: 'unknown category — check manually' };
  });
}

export const BUNDLING_SOURCES = [
  { title: 'PTS: Kakor (cookies) — consent specific to each purpose; withdrawing as easy as giving', ref: 'https://pts.se/internet-och-telefoni/kakor-cookies/', checked: '2026-12-03' },
] as const;

/** §7.5: one choice that grants several purposes. A review prompt, never a verdict. */
export function bundledChoices(cats: readonly ResolvedCategory[]): { categoryId: string; purposes: readonly Purpose[]; text: string; sources: typeof BUNDLING_SOURCES }[] {
  return cats.filter((c) => !c.necessary && c.purposes.length > 1)
    .map((c) => ({ categoryId: c.id, purposes: c.purposes, text: 'Several purposes under one choice — needs review', sources: BUNDLING_SOURCES }));
}
```

- [ ] **Step 4: Run the test**

Run: `cd /c/Users/Lenovo/projects/cortiq-pr2 && node --test tests/foundation/cmp-categories.test.mjs`
Expected: PASS for all tests.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/cmp-categories.ts tests/foundation/cmp-categories.test.mjs
git commit -m "feat(registry): CMP category map, config parsers and bundling finding (AC20 mapping)"
```

---

### Task 6: Policy terms (sv + en)

**Files:**
- Create: `supabase/functions/_shared/privacy-intel/policy-terms.ts`
- Test: `tests/foundation/policy-terms.test.mjs`

**Interfaces:**
- Consumes: `requiredConcepts()` (`jurisdiction/information-requirements.ts`, test only)
- Produces:
  - `POLICY_TERMS_VERSION`
  - `interface PolicyTerm { id: string; en: readonly string[]; sv: readonly string[]; weak?: readonly string[] }`
  - `POLICY_TERMS`
  - `type PolicyLang = 'en' | 'sv' | 'other'`
  - `normalise(text: string): string`
  - `findConcepts(text: string, lang: PolicyLang): { id: string; alias: string; index: number; weak: boolean }[]`
  - `conceptStatus(text: string, lang: PolicyLang, concept: string): 'mentioned' | 'not_mentioned' | 'check_manually'`
  - `termResolves(concept: string): boolean`
  - `detectLang(htmlLang: string | null | undefined, text: string): PolicyLang`
  - `parseLifetimes(text: string): { seconds: number | 'session'; text: string; index: number }[]`

- [ ] **Step 1: Write the failing test**

`tests/foundation/policy-terms.test.mjs`:

```js
// Spec 2026-12-02 §5.4 + AC22 (terms part) + AC23 (catalogue concepts exist in policy-terms.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { POLICY_TERMS, normalise, findConcepts, conceptStatus, termResolves, detectLang, parseLifetimes } from '../../supabase/functions/_shared/privacy-intel/policy-terms.ts';
import { requiredConcepts } from '../../supabase/functions/_shared/jurisdiction/information-requirements.ts';

const DAY = 86400;

test('AC23 hand-off: every concept the information-requirements catalogue names resolves to a term', () => {
  for (const c of requiredConcepts()) assert.ok(termResolves(c), c);
  assert.equal(termResolves('right.nope'), false);
  assert.equal(termResolves('nope.*'), false);
});

test('terms are unique, well-formed and have at least one alias', () => {
  const ids = new Set();
  for (const t of POLICY_TERMS) {
    assert.ok(!ids.has(t.id), t.id); ids.add(t.id);
    assert.match(t.id, /^[a-z_]+\.[a-z0-9_]+$/);
    assert.ok(t.en.length + t.sv.length > 0, t.id);
    for (const w of t.weak ?? []) assert.ok([...t.en, ...t.sv].includes(w), `${t.id}: weak alias ${w} not an alias`);
  }
});

test('Swedish and English key terms', () => {
  const sv = 'Personuppgiftsansvarig är Exempel AB. Du kan kontakta vårt dataskyddsombud. Du har rätt att lämna klagomål till Integritetsskyddsmyndigheten.';
  const ids = findConcepts(sv, 'sv').map((h) => h.id);
  for (const id of ['controller.identity', 'dpo.contact', 'right.complaint']) assert.ok(ids.includes(id), id);
  const en = 'You may lodge a complaint with a supervisory authority, or complain to us first.';
  const enIds = findConcepts(en, 'en').map((h) => h.id);
  assert.ok(enIds.includes('right.complaint'));
  assert.ok(enIds.includes('right.complaint_controller'));
});

test('matching is literal on whole words after normalising', () => {
  assert.equal(normalise('  Data\u00A0Protection   OFFICER '), 'data protection officer');
  assert.equal(normalise('IP\u2011adress'), 'ip adress');
  assert.ok(findConcepts('Vi sparar din IP-adress.', 'sv').some((h) => h.id === 'data_category.ip_address'));
  assert.equal(findConcepts('profilingsverktyg', 'sv').some((h) => h.id === 'automated_decision.profiling'), false, 'no partial-word hits');
});

test('Review Focus 5: another language, or only a generic word, is check_manually — never mentioned', () => {
  assert.equal(conceptStatus('Wir verwenden Cookies und den Datenschutzbeauftragten.', 'other', 'dpo.contact'), 'check_manually');
  assert.equal(conceptStatus('Uppgifterna sparas.', 'sv', 'retention.*'), 'check_manually', '"sparas" alone is a weak hit');
  assert.equal(conceptStatus('Lagringstiden är 13 månader.', 'sv', 'retention.*'), 'mentioned');
  assert.equal(conceptStatus('Nothing relevant here.', 'en', 'dpo.contact'), 'not_mentioned');
  assert.equal(conceptStatus('Contact our data protection officer.', 'en', 'dpo.contact'), 'mentioned');
});

test('language: <html lang> first, otherwise term hits', () => {
  assert.equal(detectLang('sv-SE', 'anything'), 'sv');
  assert.equal(detectLang('en', 'anything'), 'en');
  assert.equal(detectLang('de-DE', 'personuppgifter'), 'other');
  assert.equal(detectLang(null, 'Vi behandlar personuppgifter med ditt samtycke och du har rätt till radering.'), 'sv');
  assert.equal(detectLang('', 'We process personal data with your consent and you have a right to erasure.'), 'en');
  assert.equal(detectLang(undefined, 'Lorem ipsum dolor sit amet.'), 'other');
});

test('lifetime patterns in both languages', () => {
  const s = (t) => parseLifetimes(t).map((l) => l.seconds);
  assert.deepEqual(s('_ga: 2 years. _gid: 24 hours. test_cookie: 15 minutes.'), [730 * DAY, DAY, 900]);
  assert.deepEqual(s('_ga sparas i 2 år, IDE i 13 månader och _fbc i 90 dagar.'), [730 * DAY, 390 * DAY, 90 * DAY]);
  assert.deepEqual(s('1 year, 1 month, 1 day, 1 hour'), [365 * DAY, 30 * DAY, DAY, 3600]);
  assert.deepEqual(s('Session cookie / sessionscookie, raderas när sessionen avslutas'), ['session', 'session']);
  assert.deepEqual(s('in 2 timmar och 5 minuter'), [7200, 300]);
  assert.deepEqual(s('version 2 of the yearbook'), []);
  assert.equal(parseLifetimes('expires after 2 years')[0].text, '2 years');
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `cd /c/Users/Lenovo/projects/cortiq-pr2 && node --test tests/foundation/policy-terms.test.mjs`
Expected: FAIL with `Cannot find module` for `policy-terms.ts`.

- [ ] **Step 3: Implement**

`supabase/functions/_shared/privacy-intel/policy-terms.ts`:

```ts
// supabase/functions/_shared/privacy-intel/policy-terms.ts
// Spec 2026-12-02 §5.4: concepts a policy comparison looks for, with English and Swedish aliases, plus lifetime
// patterns. Matching is literal on normalised text with whole-word boundaries; no AI interpretation. A hit on a weak
// (generic) alias only, or text in another language, is "check manually", never a pass. Ids are the concept ids the
// information-requirements catalogue uses (a test keeps every required concept resolvable). Erasable TS only.

export const POLICY_TERMS_VERSION = '2026.12.03-1';
export interface PolicyTerm { id: string; en: readonly string[]; sv: readonly string[]; weak?: readonly string[] }
export type PolicyLang = 'en' | 'sv' | 'other';

export const POLICY_TERMS: readonly PolicyTerm[] = [
  { id: 'controller.identity', en: ['data controller', 'controller of your personal data'], sv: ['personuppgiftsansvarig', 'personuppgiftsansvarige'] },
  { id: 'controller.contact', en: ['contact us', 'contact details'], sv: ['kontakta oss', 'kontaktuppgifter'] },
  { id: 'dpo.contact', en: ['data protection officer'], sv: ['dataskyddsombud', 'dataskyddsombudet'] },
  { id: 'purpose.processing', en: ['purpose', 'purposes'], sv: ['ändamål', 'ändamålet', 'syfte', 'syftet'], weak: ['purpose', 'syfte', 'syftet'] },
  { id: 'purpose.statistics', en: ['statistics', 'analytics'], sv: ['statistik', 'analys'] },
  { id: 'purpose.marketing', en: ['marketing', 'advertising'], sv: ['marknadsföring', 'annonsering', 'reklam'] },
  { id: 'legal_basis.consent', en: ['consent'], sv: ['samtycke'] },
  { id: 'legal_basis.legitimate_interest', en: ['legitimate interest', 'legitimate interests'], sv: ['berättigat intresse', 'berättigade intressen'] },
  { id: 'legal_basis.contract', en: ['performance of a contract'], sv: ['fullgöra avtal', 'fullgörande av avtal'] },
  { id: 'legal_basis.legal_obligation', en: ['legal obligation'], sv: ['rättslig förpliktelse'] },
  { id: 'legitimate_interest.balancing', en: ['balancing test', 'legitimate interests assessment'], sv: ['intresseavvägning'] },
  { id: 'data_category.personal_data', en: ['personal data', 'categories of personal data'], sv: ['personuppgifter', 'kategorier av personuppgifter'], weak: ['personal data', 'personuppgifter'] },
  { id: 'data_category.ip_address', en: ['ip address'], sv: ['ip adress', 'ip adressen'] },
  { id: 'data_category.cookie', en: ['cookie', 'cookies'], sv: ['kaka', 'kakor', 'cookie', 'cookies'] },
  { id: 'recipient.processor', en: ['processor', 'processors', 'recipients'], sv: ['personuppgiftsbiträde', 'personuppgiftsbiträden', 'mottagare'] },
  { id: 'recipient.third_party', en: ['third party', 'third parties'], sv: ['tredje part', 'tredje parter'] },
  { id: 'transfer.third_country', en: ['third country', 'third countries', 'outside the eu', 'outside the eea'], sv: ['tredjeland', 'utanför eu', 'utanför ees'] },
  { id: 'transfer.safeguards', en: ['standard contractual clauses', 'adequacy decision', 'data privacy framework'], sv: ['standardavtalsklausuler', 'adekvat skyddsnivå'] },
  { id: 'retention.period', en: ['retention period', 'retain', 'stored for', 'storage period', 'deleted after'], sv: ['lagringstid', 'lagringstiden', 'sparas', 'bevaras', 'raderas efter'], weak: ['retain', 'sparas', 'bevaras'] },
  { id: 'right.access', en: ['right of access', 'access to your personal data'], sv: ['rätt till tillgång', 'registerutdrag'] },
  { id: 'right.rectification', en: ['rectification'], sv: ['rättelse'] },
  { id: 'right.erasure', en: ['erasure', 'right to be forgotten'], sv: ['radering', 'bli bortglömd'] },
  { id: 'right.restriction', en: ['restriction of processing'], sv: ['begränsning av behandling', 'begränsning av behandlingen'] },
  { id: 'right.objection', en: ['right to object', 'object to'], sv: ['invända', 'invändning', 'göra invändningar'] },
  { id: 'right.portability', en: ['data portability'], sv: ['dataportabilitet'] },
  { id: 'right.withdraw_consent', en: ['withdraw your consent', 'withdraw consent'], sv: ['återkalla ditt samtycke', 'återkalla samtycket', 'återkalla'], weak: ['återkalla'] },
  { id: 'right.complaint', en: ['supervisory authority', 'lodge a complaint', 'information commissioner'], sv: ['tillsynsmyndighet', 'tillsynsmyndigheten', 'integritetsskyddsmyndigheten', 'imy'] },
  { id: 'right.complaint_controller', en: ['complain to us', 'complaint to us'], sv: ['klaga till oss', 'klagomål till oss'] },
  { id: 'provision.requirement', en: ['statutory requirement', 'contractual requirement', 'obliged to provide'], sv: ['lagstadgat krav', 'avtalsenligt krav', 'skyldig att lämna'] },
  { id: 'source.origin', en: ['source of the personal data', 'obtained from', 'collected from'], sv: ['hämtats från', 'inhämtats från', 'källa'], weak: ['collected from', 'källa'] },
  { id: 'automated_decision.profiling', en: ['automated decision', 'automated decision making', 'profiling'], sv: ['automatiserat beslutsfattande', 'profilering'] },
  { id: 'collection_means.technology', en: ['similar technologies', 'tracking technologies'], sv: ['liknande tekniker', 'spårningsteknik'] },
  { id: 'sale_or_share.ccpa', en: ['sell or share', 'do not sell or share', 'sale of personal information'], sv: [] },
];

/** NFKC, lower case, dashes and hyphens → space, collapsed whitespace. */
export const normalise = (text: string): string =>
  text.normalize('NFKC').toLowerCase().replace(/[\u2010-\u2015\-]/g, ' ').replace(/\s+/g, ' ').trim();

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRe = (alias: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escape(normalise(alias))}(?![\\p{L}\\p{N}])`, 'gu');

export function findConcepts(text: string, lang: PolicyLang): { id: string; alias: string; index: number; weak: boolean }[] {
  if (lang === 'other') return [];
  const t = normalise(text);
  const hits: { id: string; alias: string; index: number; weak: boolean }[] = [];
  for (const term of POLICY_TERMS) {
    for (const alias of term[lang]) {
      for (const m of t.matchAll(wordRe(alias))) hits.push({ id: term.id, alias, index: m.index ?? 0, weak: !!term.weak?.includes(alias) });
    }
  }
  return hits.sort((a, b) => a.index - b.index);
}

const conceptMatches = (concept: string, id: string) => concept.endsWith('.*') ? id.startsWith(concept.slice(0, -1)) : id === concept;

/** Presence of one concept ('ns.*' = any term in the namespace). Never a pass on uncertain evidence. */
export function conceptStatus(text: string, lang: PolicyLang, concept: string): 'mentioned' | 'not_mentioned' | 'check_manually' {
  if (lang === 'other') return 'check_manually';
  const hits = findConcepts(text, lang).filter((h) => conceptMatches(concept, h.id));
  if (!hits.length) return 'not_mentioned';
  return hits.some((h) => !h.weak) ? 'mentioned' : 'check_manually';
}

export const termResolves = (concept: string): boolean => POLICY_TERMS.some((t) => conceptMatches(concept, t.id));

/** From <html lang>, else from strong term hits (more Swedish than English → sv, and vice versa; none or a tie → other). */
export function detectLang(htmlLang: string | null | undefined, text: string): PolicyLang {
  const code = String(htmlLang || '').trim().slice(0, 2).toLowerCase();
  if (code) return code === 'sv' ? 'sv' : code === 'en' ? 'en' : 'other';
  const strong = (lang: 'en' | 'sv') => findConcepts(text, lang).filter((h) => !h.weak).length;
  const sv = strong('sv'), en = strong('en');
  return sv > en ? 'sv' : en > sv ? 'en' : 'other';
}

const DAY = 86_400;
const UNITS: [RegExp, number][] = [
  [/^(years?|år)$/, 365 * DAY], [/^(months?|månad|månader)$/, 30 * DAY], [/^(days?|dag|dagar|dygn)$/, DAY],
  [/^(hours?|timme|timmar)$/, 3600], [/^(minutes?|minut|minuter)$/, 60],
];
const LIFETIME = /(?<![\p{L}\p{N}])(\d+)\s(years?|år|months?|månad|månader|days?|dag|dagar|dygn|hours?|timme|timmar|minutes?|minut|minuter)(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(session|sessionscookie|sessionen|sessionskaka)(?![\p{L}\p{N}])/gu;

/** Lifetimes written in a policy ("2 years", "13 månader", "session"). Months count as 30 days, years as 365. */
export function parseLifetimes(text: string): { seconds: number | 'session'; text: string; index: number }[] {
  const out: { seconds: number | 'session'; text: string; index: number }[] = [];
  for (const m of normalise(text).matchAll(LIFETIME)) {
    if (m[3]) { out.push({ seconds: 'session', text: m[0], index: m.index ?? 0 }); continue; }
    const unit = UNITS.find(([re]) => re.test(m[2]))![1];
    out.push({ seconds: Number(m[1]) * unit, text: m[0], index: m.index ?? 0 });
  }
  return out;
}
```

- [ ] **Step 4: Run the test**

Run: `cd /c/Users/Lenovo/projects/cortiq-pr2 && node --test tests/foundation/policy-terms.test.mjs`
Expected: PASS for all tests.

- [ ] **Step 5: Commit**

```bash
git add supabase/functions/_shared/privacy-intel/policy-terms.ts tests/foundation/policy-terms.test.mjs
git commit -m "feat(privacy-intel): policy terms sv+en, lifetime patterns, catalogue hand-off (AC23)"
```

---

### Task 7: Docs and full suite

**Files:**
- Modify: `CLAUDE.md` (a new section after "Privacy Intelligence engine", or after "Jurisdiction rule engine" if that section is missing)

**Interfaces:**
- Consumes: every name from Tasks 1–6
- Produces: nothing

- [ ] **Step 1: Add the CLAUDE.md section**

```markdown
## Privacy Intelligence registries (added 2026-12-03)

Spec: `docs/superpowers/specs/2026-12-02-privacy-intelligence-fact-registry-design.md` (§4, §5.4, §6, §13a). Pure code, no SQL yet.

- **Cookie registry** `_shared/cookie-registry.ts` is the only cookie list: `tracking-vendors.ts` reads each vendor's
  `cookies` from it (`cookiePatterns`) and cookie-scanner looks names up in it. First match wins (vendor order). Unknown
  name = `null`, never `necessary` (cookie-scanner alone keeps its legacy "manual categorization needed" row).
  `documented` = vendor's own published lifetime with source + checked date, else null. Identity = `cookieKey()`
  (name@domain+path[#partitioned]); name-only matching is for lookup only.
- **Vendor privacy** `Vendor.privacy` (§6.4): null = unknown, shown as unknown; only verified values. `ipProcessing`
  lists purposes per date/market (`ipProcessingPurposes`); Google's mirrors `google.ip_based_ads` (test keeps them equal).
- **Attribute catalogue** `_shared/privacy-intel/attributes.ts`: source/subject kinds, value types, `shareable`,
  `contextKey`. PR 3 generates the `privacy_facts` CHECKs from it.
- **Comparison** `_shared/privacy-intel/differences.ts`: `compareFacts` → match / expected_difference (catalogued rule
  with source) / configuration_mismatch / conflict / not_comparable (`different_context`: same cookie in another state,
  market or browser is never a conflict). No precedence order; drafts never pick a value.
- **CMP categories** `_shared/cmp-categories.ts`: site configuration decides which categories exist; default-map entries
  are labelled; unknown custom groups get no purpose and `checkManually`. `bundledChoices` = "Several purposes under one
  choice — needs review" (PTS source), never a verdict.
- **Policy terms** `_shared/privacy-intel/policy-terms.ts`: sv + en aliases, literal whole-word matching, weak aliases
  and other languages → `check_manually`. Every `requiredConcepts()` id must resolve (test).
```

- [ ] **Step 2: Run the full suite**

Run: `cd /c/Users/Lenovo/projects/cortiq-pr2 && npm run test:foundation > .superpowers/sdd/2026-12-03-privacy-intel-pr2-registries/full.log 2>&1; tail -15 .superpowers/sdd/2026-12-03-privacy-intel-pr2-registries/full.log`
Expected: `# fail 0`.

- [ ] **Step 3: Commit**

```bash
git add CLAUDE.md
git commit -m "docs: Privacy Intelligence registries section in CLAUDE.md"
```
