# Privacy Intelligence — fact registry, cookie inventory and per-market audit material

Status: rev 5 — direction approved 2026-12-02, cookie policy draft rev 4 + rev 5 2026-12-04, with the rev 3 additions below · owner: Daniel
Rev 2: review corrections 1–11 (conflict classes, fact identity and absence, Google rules per region and IP-based ads,
purpose / method / vendor-signal split, withdrawal and return-visit tests, GPC nuance, market verification levels,
URL sanitisation as its own security PR, extended lawyer questions, AC1 renamed) and per-customer
configuration (§10). Rev 3: no lab domain — CI fixtures + live read-only pilot on our six sites (§13), CMP category
map, OneTrust per category, both CortIQ banners, sites without a banner (§13a), existing policy comparison (§5.4).
Rev 3 additions (owner review 2026-12-02): cookie vs privacy policy and presence / factual consistency / information
requirements kept apart (§5.4); information-requirements catalogue in the rule architecture, prepared only (§7.6);
Swedish + English term list with exact excerpts and a readability status; no cookies or banner never means "no consent
needed" — cookieless and IP-based methods go through `decide()` (§5.5); CI browser harness with synthetic pages on a
local HTTP server (§13.2); test traffic kept out of our statistics, ad conversions and audiences with a verified marker
that cannot change tested behaviour (§13.3); "no longer observed" is not "removed"; not applicable / not verified /
insufficient coverage kept apart (§4.4–4.5); an approved rule becomes an opportunity only when the customer's
preconditions are met (§7.7); PR 0 also covers SSRF, customer isolation, share links and excerpt retention (§15).
Rev 4 (owner decision 2026-12-04): the cookie policy draft becomes a complete draft document in Swedish and English
for the customer's lawyer — reviewed fixed blocks plus fact-backed generated sentences, consent-state rules, an Open
items and a Fact basis appendix (§5.2); controller details and policy settings (§10); lawyer questions L12–L13 (§12);
AC29. Publishing from CortIQ stays out.
Rev 5 (owner decision 2026-12-04, checked against a second set of law-firm questions, Q10–Q16 in §2): longest lifetime
per category (§5.2 section 3); login cookies declared or an Open item; formally appointed DPO vs privacy contact
(§10, B10); link check for policy URLs and the cookie settings link (§5.4); call tracking: configuration, number swap
detection and a sourced vendor attribute for call data (§6.4, §8.5); art. 14 and business questions in the declared
form, exported as "Questions for the business" (§5.2 appendix A, §8.5). Privacy policy text stays out; its answers
are collected as input. AC30.
No further scope: full privacy policy generation, lawyer portal and other large subsystems stay out.
Related: jurisdiction v2 spec (PR #214, `2026-12-02-jurisdiction-engine-v2-design.md`), banner mode per market
(`2026-11-21-banner-mode-per-market-design.md`), GTM audit specs (2026-11-17/20), Tracking Check (migration
`20261012000001`).

Copy rule for everything below: *"These are CortIQ's technical defaults, not legal advice."* (`DISCLAIMER`). No
"compliant", no compliance score, no "no consent needed".

---

## 1. Problem and goal

A customer that advertises in several countries (for example the US first, then the EU, Norway, the UK, Brazil, Canada)
needs, per market, technical material its lawyer can rely on: which cookies and tags exist, what they do before and
after each consent choice, which consent signals are sent, which vendors receive data and where, what the law and the
vendor terms require, and what the lawyer still has to decide. Today that material is assembled by hand.

**Goal:** CortIQ produces that material from one shared **fact registry**, dated and versioned, with sources, test
results, limitations and remaining lawyer questions — and shows per market both the legal risks and the marketing
room (what can be done now, what needs consent, what needs a lawyer). Every customer configures its own sites,
markets, test pages, CMP and declared facts (§10).

**MVP deliverables:** cookie inventory, cookie policy draft (Swedish + English, §5.2), technical audit material per market, comparison against
the site's existing cookie and privacy policies, snapshots with comparison, share link and export. The
information-requirements catalogue (§7.6) is prepared and used for the comparison; it generates no policy text.
**Later:** full privacy policy draft, publishing an approved cookie policy version from CortIQ (hosted page or embed,
with alerts when the site drifts from it), lawyer portal, monitoring and notifications, geo-located tests, GA4 Admin API,
banner per-purpose UI, synthetic form tests.

**What the MVP is not:** it is not a legal approval of any site's current setup — including CortIQ's own banner, which
today grants three Google ad signals with one marketing choice — and it enables no new processing. It describes and
flags; it never switches anything on.

## 2. Acceptance test: law-firm question coverage

The MVP is accepted when, on the fixtures and the live pilot (§13), CortIQ produces a useful answer to each question in a
representative set of law-firm questions about a customer site, and states for each answer how far it is verified. It
cannot verify every answer — for example it cannot yet prove that contact data is hashed correctly in a completed conversion. No real customer data is used.

Each answer carries a **verification label**: `verified` (CortIQ observed or read it from an API), `configured`
(read from a configuration, behaviour not proven), `declared` (customer's word), `not verified` (CortIQ cannot know).

| # | Law firm question | MVP answer source | Best label in MVP |
|---|---|---|---|
| Q1 | Proposed privacy policy text | out of MVP; fact list + cookie policy draft (sv/en, §5.2) | — |
| Q2 | GA4 data retention | customer-declared (GA4 Admin API = phase 2) | declared |
| Q3 | Cookie lifetimes vs vendor retention | browser test + cookie registry + vendor registry | verified (lifetime) / declared or documented (retention) |
| Q4 | Do Google tags follow the banner choice, including withdrawal? | Tracking Check states incl. withdraw + return visit | verified, from the test location only |
| Q5 | Consent Mode signals | Tracking Check consent commands, gcs/gcd, regional defaults | verified (test location) + configured (regional defaults) |
| Q6 | Enhanced Conversions: hashing + consent | network on page loads + Google Ads API (feasibility, §8.4) | configured / declared; hashing not verified |
| Q7 | Call tracking | Google Ads API conversion actions | configured where the API returns it, else declared |
| Q8 | Vendor agreements, transfers, art. 13.1 f | vendor registry + customer-declared contract status | documented + declared; TIA = lawyer question |
| Q9 | Final check | "Limitations", "Not verified" and "Lawyer questions" sections | — |
| Q10 | Longest lifetime of marketing (and every other) cookie category | cookie list, longest lifetime per category (§5.2 section 3) | verified (lifetime) |
| Q11 | Lifetimes of the consent record and login cookies match the policy | consent cookie from the inventory; login cookies declared (no logged-in test in MVP) | verified / declared |
| Q12 | Separate consent for ad measurement and ad personalisation | CMP category map (`bundledChoices`), `ad_user_data` / `ad_personalization` signals per state, `google.eucp.personalization` | verified (signals) + configured (categories); the choice is the lawyer's |
| Q13 | Does Google process the caller's full number or only the area code? | call conversions in Google Ads API, number swap seen in the browser test, vendor attribute `callData` with source | configured + documented, else question to the vendor; never verified |
| Q14 | Formally appointed DPO or a privacy contact | controller settings (§10) | declared |
| Q15 | Art. 14 sources (credit reference agencies etc.), mandatory data for a quote or order and the consequence of not giving it, recipient categories | declared form (§8.5); recipients also compared with observed vendors (§5.4) | declared / verified (recipients) |
| Q16 | Swedish policy published, links work, choice easy to change, per-cookie information available | policy comparison (§5.4) incl. link check; B7 reopen-link condition | verified |

## 3. What already exists and is reused

Reviewed before proposing anything new (code, tables, migrations up to `20261218000001`).

| Need | Existing | Reuse / change |
|---|---|---|
| Controlled browser tests | Tracking Check: runs/tasks/observations/findings, browser probe, states none/reject/accept/analytics_only/marketing_only, CMP adapters, gcs/gcd parsing, EC detection, schedules, share token, CSV/Excel | **The browser collector.** Changes in §8.1 |
| Policy evaluation | `PolicyTemplate`, `assess/consent.ts`, `signals.ts`, `tags.ts` | Findings become facts; no second evaluator |
| GTM configuration | GTM audit engine v3 (browser-only) | Phase 2: logged-in entry storing derived facts only |
| Legal requirements | Jurisdiction engine: packs, rule statuses, `decide()`, `site_legal_profiles`, `site_jurisdiction_tighten`, `jurisdiction_exceptions`, `DISCLAIMER` | **The law layer.** Vendor-terms layer + purposes/methods added in the same engine (§7) |
| Market of a visitor | `marketOf()`, `MARKETS`; `eu` = all EEA incl. NO, IS, LI (`EEA_COUNTRIES`, checked) | Unchanged |
| Real-traffic aggregates | `cookie_consents`, `coverage_by_country()`, `consent_acceptance_by_country_lang()`, `jurisdiction_decisions_daily` | Read into facts (§8.2); no new collection |
| Vendors | `_shared/tracking-vendors.ts` | Extended (§6.4) |
| Cookies | Three unshared lists: `cookie_definitions`, `detected_cookies`, `COOKIE_DATABASE`; `cookie-importer` returns **fake Cookiebot data and is called from `GDPRSettings.tsx:225`** | One code registry (§6.4); fake importer removed in the security PR (§15, PR 0) |
| Google Ads | `google_ads_connections` + encrypted tokens, GAQL v26 | Read-only queries (§8.4) |
| Per-site settings | `site_legal_profiles` (markets, answers), `site_jurisdiction_tighten`, `tracking_check_schedules` | Reused for customer configuration (§10) |
| Fact citation | `_shared/insight-facts.ts` | Same pattern: every draft sentence cites fact ids |
| Append-only records | `policy_confirmations` | Same pattern for snapshots |
| Share links | Tracking Check token + expiry | Same pattern, plus revocation and required expiry |

No second rule engine, register or cookie list is created. PR #214 (v2 spec) is aligned with §7 before either merges.

## 4. Fact model

### 4.1 Five kinds of statement

| `source_kind` | Meaning | Example |
|---|---|---|
| `observed_test` | Seen in a controlled CortIQ browser test | `_ga` set after accept, lifetime 400 d, tested from DE |
| `observed_traffic` | Aggregated from real visitors on a site running CortIQ | 41 % of answers from `us_ca` in Nov |
| `configured` | Read from a configuration: API, public CMP declaration, CortIQ banner settings | Cookiebot declares `_ga` 2 years |
| `customer_declared` | Entered by the customer, with who/when | GA4 retention 2 months |
| `legal_assessment` | A documented judgement with scope and author (§6.5) | LIA for agent measurement, by customer's counsel |

Legal requirements and vendor terms are **not facts**. They live in versioned packs in code (§7); a snapshot records
which versions it used.

### 4.2 Identity and context

A fact is identified by **subject + attribute + source + context**. Context is part of identity, so different
behaviour in different markets, states or environments is never read as a contradiction.

```
privacy_facts
  id uuid, site_id uuid → sites (RLS via sites)
  subject_kind  text   -- cookie | storage_key | vendor | tag | request | consent_signal | setting | transfer | contract | market_traffic
  subject_key   text   -- normalised, §6.1 for cookies; 'vendor:google_ads'; 'setting:ga4.retention'
  attribute     text   -- from the attribute catalogue (§4.6)
  value         jsonb  -- typed per attribute
  source_kind   text
  source_ref    jsonb  -- {run_id, page, state} | {api, customer_id, query} | {user_id} | {cmp, id, file_sha256}
  context       jsonb  -- {market?, consent_state?, environment: {test_location, browser, engine_version}?, period: {from, to}?}
  context_key   text   -- canonical string of context; identity = (site, subject_key, attribute, source_kind, origin, context_key)
  evidence      jsonb  -- minimal excerpt kept with the fact (§4.5)
  coverage      jsonb  -- §4.4
  observed_at, recorded_at, recorded_by (null for collectors), superseded_at, stale_at
```

Append-only: a new value for the same identity sets `superseded_at` on the previous row in the same transaction.

### 4.3 Comparison classes (no suggested winner)

When two current facts describe the same subject and attribute in a comparable context, the comparison gets one of:

| Class | Meaning | Example | In drafts? |
|---|---|---|---|
| `match` | Values agree | documented 90 d, observed 90 d | yes |
| `expected_difference` | Values differ for a known, catalogued reason | documented 730 d, observed 400 d (Chrome 400-day cap); JS cookie 7 d in Safari | yes, both values stated with the reason |
| `configuration_mismatch` | Configuration or declaration says one thing, behaviour shows another | CMP lists `_gcl_au` as marketing, test sees it before consent; customer declares EC off, `em=` seen after accept | no → finding + owner question |
| `conflict` | Two sources about the same thing disagree, no known reason | GA4 retention declared 2 months, API 14 months | no → open item + question |

Expected differences are rules in code (`_shared/privacy-intel/differences.ts`: browser lifetime caps, documented
renewal behaviour), each with a source and checked date; anything not covered there is a `conflict`. Drafts never
pick between values; there is no precedence order.

### 4.4 Coverage

```
coverage: { pages_tested, pages_configured, states_tested: [...], test_location, markets_observed: [...],
            sample: { answers, days }, limits: ['no form submit', ...] }
```

States shown: `sufficient`, `partial`, `insufficient`, `not_measured`. Default thresholds are code constants
(traffic: ≥ 50 consent answers in 30 days per market; browser: every configured page tested in all required states);
customers may raise them, not lower them (§10). Below threshold → shown greyed, used in no draft sentence and no
opportunity.

**Three "no answer" states are never merged.** Every report cell without a positive result says which one applies:

| State | Meaning | Example |
|---|---|---|
| `not_applicable` | The question does not apply to this site per its configuration or facts | Call tracking when the customer declares no call ads; a banner category the site does not use; a market not in scope |
| `not_verified` | Applies, but CortIQ has no way to check it in the MVP | Hashing in a completed conversion; a vendor's internal retention |
| `insufficient_coverage` | Applies and is measurable, but the data is below threshold or the scope is partial | 12 consent answers from `uk` in 30 days; two of five test pages run |

`not_applicable` needs a fact or setting that says so (cited); without one the state is `not_verified`. Only
`not_applicable` may be left out of the "Not verified" and "Open items" lists.

### 4.5 Freshness, absence and evidence

- **Stale:** `observed_test` facts are stale after 35 days without a comparable run; traffic facts belong to their
  period; `configured` facts after 35 days without a re-read; `customer_declared` after 12 months ("re-confirm");
  assessments at their `valid_until`. Stale facts appear marked and are not used in drafts.
- **Run manifest:** every site-linked browser run records its scope (pages × states × environment × engine version).
- **Absence:** after a run, every previously current `observed_test` fact whose page × state lies inside the new run's
  scope and was not seen again gets a new fact `presence = absent` (same identity, supersedes). Not seeing something is
  never proof that it is gone: tags can fire on other pages, after a delay, by A/B split or by geo. Report states per
  cookie / tag:
  - **present** — seen in the latest comparable run;
  - **no longer observed** — seen before, absent in the latest comparable run;
  - **not observed in N comparable runs** — absent in the last N ≥ 2 comparable runs, shown with N and dates. This is
    the strongest absence statement CortIQ makes; it never states "removed" as a fact. The customer may confirm removal
    as a `customer_declared` fact ("removed from GTM on …"), shown as declared;
  - **not observed** — in scope, never seen;
  - **not tested** — outside the latest run's scope.
  A partial run never marks anything absent outside its scope. Snapshot diffs use the same wording.
- **Evidence survives log pruning:** raw observations are deleted after 90 days (existing rule). Each fact keeps a
  minimal, sanitised excerpt (cookie name/domain/path/lifetime; request host + path + parameter names; consent
  parameters), and snapshots freeze facts with their evidence.

### 4.6 Versioning

Each fact stores the versions that produced it (test engine = probe + assess, attribute catalogue, registries).
Snapshots store: test engine, attribute catalogue, cookie registry, vendor registry, difference rules, law pack,
vendor-terms pack, report renderer. The attribute catalogue (`_shared/privacy-intel/attributes.ts`) defines value
type, unit, allowed source kinds and whether the attribute may appear in a share link; a guard test keeps SQL CHECKs
equal to it (ontology-generator approach).

## 5. Outputs (MVP)

### 5.1 Cookie inventory

One row per cookie / storage key, from current facts:

| Column | From |
|---|---|
| Name, domain, path, partitioned (CHIPS), first/third party | `observed_test` |
| Vendor, category, purpose(s), method | cookie registry → vendor registry |
| Set in states (none, reject, accept, analytics only, marketing only, GPC, after withdrawal, return visit) | `observed_test` |
| Status | present / no longer observed / not observed in N comparable runs / not observed / not tested (§4.5) |
| Observed lifetime (rounded days; session) | `observed_test` |
| Documented lifetime + source + checked date | cookie registry |
| CMP-declared category + lifetime | `configured` |
| Renewed on activity | cookie registry (documented) |
| Vendor data retention | vendor registry / customer-declared |
| Comparison | match / expected difference / configuration mismatch / conflict |

Unknown cookies are listed with "unknown — identify owner", never dropped.

### 5.2 Cookie policy draft

Rev 4 (2026-12-04). A **complete draft cookie policy** that the customer's lawyer edits — not a policy CortIQ
publishes. Swedish and English, chosen per export. Generated from the inventory (§5.1), the registries and the
customer's settings (§10); fixed legal text comes from reviewed blocks. Export only, never in share links (AC14).
Publishing an approved version from CortIQ is out of the MVP (§1 "Later").

**Two kinds of text, never mixed in one sentence:**

- **Fixed blocks** — `_shared/privacy-intel/policy-blocks.ts`, one entry per block id × language, versioned as a pack
  with the same status ladder as the law pack (`draft` → `reviewed_agent` → `approved_internal` → `reviewed_counsel`),
  `sources` and `uncertainties`. Wording source: `2026-12-04-cookie-policy-blocks.md`. A block below
  `approved_internal` is listed in Open items ("fixed text not yet reviewed").
- **Generated sentences** — built only from current, sufficient facts with comparison class `match` or
  `expected_difference` (§4.3). Every generated sentence cites fact ids. No fact → no sentence: the place is a
  bracketed placeholder (`[Fyll i: …]` / `[Fill in: …]`) and an Open item. `configuration_mismatch`, `conflict`,
  stale and insufficient facts go to Open items, never into text.

**Document structure** (sv headings follow the owner's template; en mirrors them):

| # | Section | Kind | Content and rules |
|---|---|---|---|
| 0 | Header | generated | Controller name, site URL, "Senast uppdaterad" = export date, draft label: **Utkast — tekniskt underlag för er jurist, inte juridisk rådgivning** / **Draft — technical input for your lawyer, not legal advice** |
| 1 | Introduction | fixed + generated | Controller and site URL from settings; says third parties also place cookies only when the inventory has third-party cookies or third-party requests |
| 2 | What cookies are | fixed | Variant naming local/session storage and pixels only when the inventory has `storage_key` rows or pixel requests |
| 3 | Cookies per category | generated, fixed framing | One subsection per category the site uses (CMP configuration first, §13a). Per category: purpose(s), vendors and the types of data collected from the registries (missing data types → Open item), consent wording, legal framing (below), and the longest lifetime in the category with the cookie it belongs to ("Den längsta giltighetstiden är 2 år (_ga)"; same documented / `expected_difference` rule as section 4; a category containing an unknown-lifetime cookie gets the sentence only with "of the cookies with a known lifetime" and an Open item). Login cookies are never observed (tests run logged out): declared login cookies are listed as declared, otherwise "Login cookies not tested" is an Open item when the site has a login. Categories without cookies or requests are left out |
| 3.x | Enhanced conversions | generated, under marketing | Only with `hashed_contact` evidence or a declared EC fact (AC9). Field types only from observed parameter names or declarations; "names and other form content are not sent" only when declared, labelled declared in the fact basis. Fixed sentence: hashing is not anonymisation; the form can be sent without consenting |
| 4 | Cookie list | generated | Table from §5.1: name, vendor, purpose, first/third party, category, lifetime. Lifetime = documented value with its `expected_difference` reason when observed differs (e.g. "2 år (högst 400 dagar i Chrome)"). Unknown cookies stay in the table as "[Okänd — ange ägare och ändamål]" + Open item |
| 5 | Retention | generated | The four concepts kept apart: cookie lifetime; vendor data retention (declared or documented); renewal on activity (documented); aggregated statistics (documented). A concept without a fact is left out and listed in Open items |
| 6 | Recipients and transfers | generated | Per vendor from `Vendor.privacy`: role per function (processor / independent controller) and transfer basis (DPF / SCC) only where the registry holds a verified value with source and checked date; else placeholder + L10. Links to the vendor's privacy pages from the registry. IP: when the vendor registry documents IP processing for a purpose, a sentence that the IP address is processed when the browser connects, even where it is not stored. Heading "Mottagare och leverantörer" / "Recipients and vendors" — never "Personuppgiftsbiträde" for all |
| 7 | Consent and withdrawal | fixed + generated | Consent sentences per state rules below. Consent record lifetime and re-ask time from the consent cookie or storage key in the inventory; else placeholder. Link or method to reopen cookie settings from settings (§10); missing → placeholder. "As easy to refuse" needs a first-layer refuse option, "usable if you refuse" needs no cookie wall in `reject`, "as easy to withdraw" needs the reopen link on every tested page; each sentence is dropped with an Open item when its condition is not verified |
| 8 | Browser settings | fixed | Includes: necessary cookies may be placed again without consent |
| 9 | Your rights | fixed per market | EU/EEA GDPR rights (art. 21.1 wording; art. 21.2 sentence only for direct marketing on legitimate interests); complaint to the supervisory authority from the customer's establishment (`site_legal_profiles`), e.g. IMY for SE, or in the country where the visitor lives or works (art. 77.1); other establishment without a block → placeholder. Profiling sentence when a category has purpose `ad_personalization`. Points to the privacy policy for the full art. 13 information |
| 10 | Contact | generated | Legal name, org number, address, email. Privacy contact per the declared kind: "Dataskyddsombud" only for a formally appointed DPO, "Kontaktperson för dataskyddsfrågor" otherwise; kind not declared → placeholder |
| 11 | Version | generated | Policy draft version, snapshot id, date of the latest comparable test run, pack versions (§4.6) |
| A | Open items (appendix) | generated | Mismatches, conflicts, stale and insufficient facts, placeholders, unreviewed fixed blocks, lawyer questions, and a group **"Frågor till verksamheten" / "Questions for the business"**: unanswered declared-form questions (§8.5) that the lawyer needs for the cookie or privacy policy, each with the GDPR article it serves. Exportable on its own as a list. Marked "remove before publishing" |
| B | Fact basis (appendix) | generated | Per generated sentence: fact ids, verification label (§2), source, date, test location and scope |

**Legal framing per category** (wording in fixed blocks, L12):

- **Necessary:** the storage exemption (sv: LEK 9 kap. 28 §; other EU markets: national ePrivacy rule) and the GDPR
  legal basis are stated separately. The legal basis per necessary purpose, and the legitimate interest where art.
  6.1 f is used, are `customer_declared`; without a declaration → placeholder. Art. 6.1 f is never a default. A
  lifetime ceiling ("upp till ett år") is stated only when every necessary cookie in the inventory has a fact
  supporting it.
- **Consent categories:** the storage consent rule (sv: LEK 9 kap. 28 § första stycket) plus art. 6.1 a.
- The exemption covers only the storage; necessary-cookie examples in the text are generated from the inventory, and a
  necessary-categorised cookie whose registry purpose is statistics, A/B testing, ads or social tracking is a
  `configuration_mismatch`.

**Consent-state rules** (the sentences that most often make a real policy wrong):

| Observed (per category, every configured page, required states) | Text |
|---|---|
| No cookies, storage or vendor requests of the category in `none` and `reject` | "Taggarna hålls blockerade tills du har samtyckt" |
| No cookies, but vendor requests in `none`/`reject` with denied consent signals (Consent Mode advanced, cookieless pings) | Variant naming the cookieless requests, what they contain (from the vendor registry) and that the IP address is processed; its legal basis is **always** a placeholder that CortIQ never fills, with a high-priority Open item (may require consent under LEK 9:28 / ePrivacy art. 5.3, EDPB 2/2023; L13); never "blockerade" |
| Cookies or ungated requests of the category before consent | `configuration_mismatch` → no consent sentence for the category, Open item |
| `withdraw` state verified | Which tags stop after withdrawal (generated); else the fixed withdrawal sentence only |
| Coverage partial or below threshold | No state sentence, Open item |

**Never generated:** a retention value, legal basis, vendor role or transfer basis without a fact or registry value
with source; "compliant", "uppfyller", "GDPR-säker" or any other approval wording (AC18 guard covers sv strings);
"no consent needed" in any form (§5.5); a default lifetime copied from a template (e.g. "13 months" for `_gcl_*`).

**Self-check:** before export the draft runs through the policy comparison (§5.4) as if it were the site's cookie
policy. Every verified inventory item must be "mentioned", and no lifetime may be "inconsistent". A failure blocks
the export and is a bug.

Strings via i18n keys (`privacyIntel.policy.*`), sv and en.

### 5.3 Per-market audit material

Markets in scope = the customer's configured markets ∪ markets with traffic above threshold (flagged when missing from
the configuration).

**Verification level per market** — shown at the top of each market section:

| Level | Meaning | Example |
|---|---|---|
| Technically tested | Browser test run from a location in this market, all required states | EU when tested from DE |
| Partly verified | Regional configuration read and/or traffic statistics available, regional tag behaviour not tested | US: regional defaults read, consent statistics available, behaviour for US visitors not tested |
| Not verified | Rules only, no technical evidence | BR with no traffic and no test |

Fixed wording under every market section: *Consent statistics from real traffic show visitors' choices and the rule
engine's decisions. They do not show that external tags (Google, Meta, …) followed those choices.* A test from one
EEA country is shown as tested for that country; other EEA countries count as tested only when the configuration read
shows no country-specific rules (CMP geo rules, `region` arrays) — otherwise partly verified.

Per market × purpose:

| Column | Meaning |
|---|---|
| Current setup | What the site does (with verification level and test location) |
| Law layer | `decide()` outcome + rule id, status, sources — or "baseline opt-in (no approved rule)" |
| Vendor-terms layer | e.g. Google: consent for ad personalization (EEA, UK, CH); verified consent signals required (EEA only) |
| Result | strictest of both, naming the deciding layer |
| Gap → risk | current setup looser than the result, **only when verified**; otherwise "needs review" |
| Room → opportunity | setup stricter than an *approved* rule allows **and** every precondition of that rule is met by this customer's current, sufficient facts (§7.7) |
| Possible room | setup stricter than a draft/agent-reviewed rule would allow, or an approved rule with unmet preconditions → "needs lawyer review" or "missing: …", never an opportunity |
| Lawyer question | from rule uncertainties, mismatches, conflicts, missing assessments |

The customer reads three buckets first per market: **Can do now** · **Needs consent** · **Needs a lawyer before you
do it**. CortIQ's own stricter recommendations are labelled "CortIQ recommendation" and never presented as a vendor or
legal requirement.

### 5.4 Existing policy comparison

Most sites already have a privacy policy and often a cookie policy that may be out of date (true for our own pilot
sites). The comparison describes gaps; it never rewrites, publishes or approves a policy and never says one is complete.

**Two documents, kept apart.** Settings hold a privacy policy URL (`gdpr_settings.privacy_policy_url`, existing) and an
optional cookie policy URL (`privacy_intel_settings.policy_urls.cookie`). Each check knows which document it expects
the item in: cookie-level detail (names, lifetimes, categories, vendors setting cookies) in the cookie policy;
controller identity, purposes, legal bases, recipients, transfers, retention and rights in the privacy policy. When
both URLs are the same page, one document is read for both. With no cookie policy URL, cookie items are searched in the
privacy policy and the report states "no separate cookie policy given" (a fact, not a finding).

**Three levels, never merged:**

| Level | Question | Result values |
|---|---|---|
| Presence | Is the item named? (vendor, cookie, purpose, transfer country, …) | mentioned / not mentioned / check manually |
| Factual consistency | Does what is written match what CortIQ observed or read? (lifetime, category, consent state, vendor, country) | consistent / inconsistent / not comparable, with the comparison class of §4.3 |
| Information requirements | Does the document contain each element of the catalogue (§7.6) for the site's markets? | element found / element not found / check manually — never "fulfilled" or "meets art. 13" |

Presence runs in both directions: **observed but not mentioned** and **mentioned but not observed** (named in the
policy, not seen in any tested state — wording per §4.5, never "remove it"). Factual consistency uses the inventory's
comparison classes: a policy lifetime of "2 years" against an observed 400 days is an `expected_difference` (Chrome
cap), not an inconsistency.

**Swedish and English.** `_shared/privacy-intel/policy-terms.ts`: a short concept list (purposes, categories, rights,
retention, transfers, legal bases, withdrawal, complaint to a supervisory authority, …) with English and Swedish
aliases, plus lifetime patterns ("2 years / 2 år", "13 months / 13 månader", "session"). Vendor and cookie names come
from the registries and are language-neutral. Language from `<html lang>`, else from the term hits. Other languages:
names only, everything else "check manually". Matching is literal on normalised text; no AI interpretation in the MVP.
Uncertain hits are "check manually", never a pass.

**Link check.** Every run fetches the privacy policy URL, the cookie policy URL and the target of the reopen-settings
link (same SSRF guard and own-registrable-domain rule as the policy fetch; settings links that only run JS are checked
as present, not followed) and records per URL: reachable (HTTP 2xx after ≤ 3 redirects on the same registrable domain),
the language read, and whether a link to it is found on every tested page. A broken or missing link is a finding with
the page it was missing from.

**Exact basis.** Every finding shows the excerpt it rests on: the sentence or list item (≤ 500 characters), the heading
path above it, and the document hash and fetch date. A "not mentioned" finding has no excerpt, so it cites the terms
searched and the document's readability status.

**Readability.** Each document gets a status shown above its findings:
- `complete` — the whole main text was read;
- `partial` — size cap reached (200 000 characters), content behind a click-to-load control, or parts in an iframe;
  the missing parts are named;
- `unreadable` — PDF, login, HTTP error, bot challenge, non-HTML, or a redirect off the site's registrable domain.

With `partial` or `unreadable`, every "not mentioned" and "element not found" becomes **not verified — policy not fully
read**. Pages that render their text with JavaScript are read through the browser probe (text only) when the plain
fetch returns less than 1 000 characters of main text.

**Fetching.** Public URLs on the site's own registrable domain only, through `assertSafeUrl` with every redirect
re-checked (§11). No scripts in the plain fetch, no forms, nothing behind login. Page hash and fetch date are a
`configured` fact; the full text is discarded after the comparison and only cited excerpts are kept (§11).

### 5.5 No cookies or no banner is not "no consent needed"

Absence of cookies, storage or a banner never produces "no consent needed", "consent-free" or a similar statement.
For each purpose × method the site uses, the report calls `decide()` per market and shows the outcome with rule status,
including cookieless methods:

- **Methods without storage:** `ip_address` (requests to a vendor whose registry entry says it processes IP for a
  purpose, e.g. Google IP-based ads from 2026-08; CortIQ's own aggregate beacon and server-side adapters),
  `device_signals` (only where the vendor registry documents it; CortIQ detects no fingerprinting in the MVP →
  `not_verified`), `server_upload` (declared or read from the Ads API).
- **Storage without cookies:** `sessionStorage` / `localStorage` keys are inventoried like cookies (`storage_key`).
- The report states what was observed ("no cookies or storage observed in N states on M pages") separately from the
  `decide()` result per market. Without an approved rule the baseline (opt-in) is shown, with the rule id it would need.

## 6. Registries and records in code

### 6.1 Cookie identity
`cookie:<name>@<domain><path>[#partitioned:<top-level-site>]`. The probe captures path and the partitioned flag
(§8.1). Name-only matching is used for registry lookup, never for identity.

### 6.2 Cookie registry
`_shared/cookie-registry.ts` (new, replaces the three legacy lists): pattern, vendor id, category, purposes, method,
documented lifetime, renewed-on-activity, source URL + checked date. `cookieCategory()` moves here. A test fails when a
vendor's cookie pattern has no entry.

### 6.3 Methods and signals
See §7.2. Each cookie, request type and upload maps to one or more methods.

### 6.4 Vendor registry
`_shared/tracking-vendors.ts` gains: `legalEntity` (contracting entity per region where it differs),
`processingCountries`, `storageCountries`, `remoteAccessCountries`, `transfer: { dpf, scc, other, checked, source }`,
`retention` (where documented), `privacyUrl`, `termsRefs` (ids into the vendor-terms pack), `callData` (for call
reporting: which caller data the vendor documents processing — e.g. area code, full number, call times — per feature,
with source and checked date). `null` = unknown, shown as unknown; an unknown `callData` with call conversions in use
becomes a question to the vendor, never an assumed answer.

### 6.5 Legal assessments
Fields: scope (purposes × methods × vendors × markets), responsible role, author kind (`customer`, `customer_counsel`,
`cortiq_counsel`, `ai_agent`), date, `valid_until`, document reference, kind (LIA, DPIA, TIA — same kinds as the v2
`assessmentRef`). An `ai_agent` assessment is shown as "AI agent review — not a legal approval" and never changes a
rule's effect.

## 7. Rule layers, purposes, methods and vendor signals

### 7.1 Three levels kept apart

| Level | Question | Lives in |
|---|---|---|
| **Purpose** | Why is the data processed? | jurisdiction engine `PURPOSES` |
| **Method** | How? | new `METHODS` in the engine (`_shared/jurisdiction/methods.ts`) |
| **Vendor signal** | How does the integration carry the visitor's choice? | `_shared/vendor-signals.ts` |

Rules are written on purpose (+ optional method filter). Signals are an implementation check, never a purpose.

### 7.2 Purposes and methods

Purposes added now: `ad_measurement` (conversion measurement and reporting for ad platforms) and
`ad_personalization` (remarketing, audiences, personalised ads; = v2's `retargeting`, renamed in PR #214).
`statistics`, `conversion`, `attribution`, `agent_measurement` unchanged. `ad_platform_sharing` stays as it is for now
(existing rules, GPC floor) and is resolved in v2; new rules use the two new purposes with method `server_upload`.
v2's `account_advertising` and `company_identification` (ABM) come with v2. Enhanced Conversions is **not** a purpose:
it is method `hashed_contact` serving `ad_measurement`. New purposes start at baseline `needs_opt_in`.

Methods: `cookie_or_storage`, `ip_address`, `click_id`, `hashed_contact`, `server_upload`, `device_signals` (detected
on sites, never used by CortIQ). Rules may carry `methods` (absent = all methods). Values reach SQL CHECKs through the
ontology generator.

### 7.3 Vendor signals

Many-to-many map from (purpose, method) to each vendor's signals. Google Consent Mode:

| Signal | Meaning (Google) | Typical purposes/methods |
|---|---|---|
| `ad_storage` | storage/access of ad-related identifiers | `cookie_or_storage` for ad purposes |
| `ad_user_data` | sending user data to Google for advertising | `hashed_contact`, `server_upload`, other user data — broader than EC |
| `ad_personalization` | personalised advertising | `ad_personalization` |
| `analytics_storage` | storage of analytics identifiers | `statistics` |

Meta (`fbq('consent', …)`, LDU) and others follow later; TCF is read where present.

### 7.4 Vendor-terms layer

Same engine, same `Rule` shape plus `vendor`, `kind: 'vendor_terms'` and optional `requirements` (checks against
observed behaviour, not outcomes). Status ladder and review as for law rules. Customers cannot relax vendor terms.
Starting rules (all `draft`), from Google's EU user consent policy help page (checked 2026-12-02):

| Rule | Markets | Content |
|---|---|---|
| `google.eucp.personalization` | eu, uk, ch | `ad_personalization` needs consent (all methods incl. IP) |
| `google.eucp.measurement` | eu, uk, ch | `ad_measurement` needs consent *where legally required* → outcome `allowed`, so the law layer decides |
| `google.consent_signals` | **eu only** | requirement: advertiser sends verified consent signals (Consent Mode or TCF). Google states it has no such expectation for UK or Swiss traffic; any CortIQ check there is labelled "CortIQ recommendation" |
| `google.ip_based_ads` | eu, uk, ch, from 2026-08 | Google began launching IP-based ads measurement and personalization; IP addresses received via tags and SDKs are used for these purposes → method `ip_address` under both purposes; lawyer question (§12) |
| `google.ec_terms` | all | `hashed_contact` needs Google's customer data terms accepted and a notice mention |

`decide()` returns `{ law, vendorTerms[], result, decidingLayer }`; strictest wins as today.

### 7.5 Banner

MVP: purposes, methods, signal map and per-purpose storage (`cookie_consents.purposes`, nullable) are prepared; the
banner UI is unchanged. Where one choice grants several purposes (CortIQ banner marketing → three Google signals;
same pattern detected on other CMPs), the report shows "several purposes under one choice — needs review" with PTS's
guidance on specific consent per purpose and equally easy withdrawal as source. Separate toggles = phase 2 after
lawyer review of texts in 13 languages.

### 7.6 Information-requirements catalogue (prepared, no generation)

`_shared/jurisdiction/information-requirements.ts`, versioned as a pack next to the law pack, with the same status
ladder (`draft` → `reviewed_agent` → `approved_internal` → `reviewed_counsel`) and the same `sources` / `uncertainties`
fields:

```
{ id: 'eu.gdpr.13.1.c', markets: ['eu'], law: null, document: 'privacy',
  element: 'purposes_and_legal_basis', appliesWhen: 'collected_from_subject',   // art. 14 entries: 'not_from_subject'
  concepts: ['purpose.*', 'legal_basis.*'],                                       // term ids in policy-terms.ts
  sources: [...], status: 'draft', uncertainties: [...] }
```

- MVP fill: GDPR art. 13(1)–(2) and 14(1)–(2) for `eu`; UK GDPR for `uk` (same elements, own sources). Entries for `ch`
  (revFADP art. 19), `us_ca` (CCPA notice at collection), `ca_qc` (Law 25) and `br` (LGPD art. 9) are added as `draft`
  with sources and shown as "draft requirement list" until reviewed.
- Elements are selected by the site's markets, its processing (art. 14 entries only when the site declares data not
  obtained from the visitor) and `appliesWhen`. An element whose condition is not met is `not_applicable` with the fact
  cited.
- Used only by the policy comparison (§5.4, third level). Full privacy policy generation stays out of scope.
- Lawyer question L11 covers the catalogue (§12).

### 7.7 Preconditions: an approved rule is not automatically room

A rule may carry `preconditions` from a fixed catalogue in code, each checked against this customer's current facts:

| Precondition | Met when |
|---|---|
| `profile:<law>=<answer>` | the `site_legal_profiles` answer matches (e.g. CCPA thresholds `no`) |
| `assessment:<kind>` | a valid assessment (§6.5) of that kind covers the purpose × method × market; `ai_agent` never counts |
| `notice:<concept>` | the policy comparison shows the concept **mentioned** in a `complete` document |
| `opt_out_channel` | a declared or observed working opt-out exists for the purpose |
| `gpc_honoured` | the GPC state shows the purpose stops (verified, from the test location) |
| `vendor_terms_allow` | no vendor-terms rule for the vendors involved is stricter |
| `coverage_sufficient` | coverage is `sufficient` for the market |

Room → opportunity requires an approved rule (`approved_internal` or above) **and** every precondition met by current,
non-stale facts. Any precondition that is unmet, `not_verified` or `insufficient_coverage` → "Possible room — missing:
…". Hard floors and the customer's own tighten settings always win. Preconditions affect the report only; `decide()` at
runtime is unchanged in the MVP and nothing is relaxed.

## 8. Collectors

### 8.1 Browser tests (Tracking Check, extended)

| Change | Why |
|---|---|
| `tracking_check_runs.site_id` (nullable FK) + run manifest | Facts belong to a site; absence needs scope |
| Cookie observations add `lifetimeDays` (rounded), `session`, `path`, `partitioned`; values never leave the probe | Q3, identity |
| State `withdraw`: accept → reload → withdraw via adapter (CortIQ banner, Cookiebot, OneTrust; else `not_automated`) → reload; record requests, cookies kept/removed, consent update | Withdrawal as easy and effective |
| State `return_visit`: accept → new page load in the same context; banner not shown again, consent update before tags fire | Stored consent honoured |
| State `gpc`: fresh context, `Sec-GPC: 1` + `navigator.globalPrivacyControl` | US markets (§9) |
| Consent `default` `region` arrays recorded | Regional configuration (Q5) |
| Facts written after assessment by one writer function | Single path into the registry |

The true browser location is stated everywhere (`browser-access.ts` and `tracking-check-start` still say Browserless
USA while `browserless.ts` says self-hosted Germany — fixed in PR 0).

### 8.2 Real traffic (no new collection)

Nightly job: answers and acceptance per purpose and market, GPC share, coverage, shadow decisions → `observed_traffic`
with a period. Counts only, from data collected for its own purpose, country only with `geo_source = 'ip'`, markets
above threshold only.

### 8.3 Configuration

- **CortIQ banner settings** → `configured`.
- **Cookiebot / OneTrust public declarations:** fetched server-side when the customer has configured or the test has
  detected the CMP id; declared cookies, categories, lifetimes. Stored with the file's SHA-256. Unknown format →
  "declaration not read", never a guess.

### 8.4 Google Ads API

Read-only GAQL on the customer's own connection. **First plan task: feasibility check** of which fields API v26
returns for enhanced conversions, customer data terms and call conversion settings. Unconfirmed fields become
customer-declared questions. GA4 Admin API = phase 2.

### 8.5 Customer-declared and assessments

Form driven by the attribute catalogue (GA4 retention, Google signals, customer lists, call reporting, DPA per detected
vendor with date, privacy-notice URL, contact for privacy questions). Assessments per §6.5.

Rev 5 adds questions the lawyer asks for the privacy policy (art. 13/14), answered by the customer and never observed:
privacy contact kind (formally appointed DPO / privacy contact); personal data obtained from other sources (credit
reference agencies, registers, partners) — which data and from where; data required for a quote, order or contract and
the consequence of not giving it (art. 13.2 e); recipient categories beyond the observed vendors; login cookies (name,
purpose, lifetime) for sites with a login; call tracking in use and in which form (call ads, call extensions, website
number swap). Call tracking is also detected where possible: call conversion actions via the Google Ads API (§8.4) and
a Google number swap seen in the browser test (`configured`). Unanswered questions go to "Questions for the business"
(§5.2 appendix A).

## 9. GPC

GPC is, for example in California, an opt-out of sale and of sharing for cross-context behavioural advertising. It
does not make every ad-related request unlawful. Each request seen in the GPC state is classified by vendor registry
and request type:

`contextual_ads` · `ad_measurement` · `ad_personalization` · `possible_sale_or_share` · `unknown`

The report never states a legal violation from GPC results. Outcomes: "continues under GPC — needs review" (with the
classification and why), or "stops under GPC". When CortIQ cannot tell which processing happens, the result is
**needs review**. The existing hard floor (GPC stops CortIQ's own sharing purposes) is unchanged.

## 10. Customer configuration

Every customer configures its own Privacy Intelligence settings per site. RLS through `sites` as for all tables; no
client names, domains or IDs in code.

| Setting | Stored in | Notes |
|---|---|---|
| Establishment, markets, law-applicability answers | `site_legal_profiles` (existing) | Same form as Rules by market |
| Tighten per purpose | `site_jurisdiction_tighten` (existing) | Only tighten in this phase |
| Test pages (paths, labelled: home, landing, conversion, …) | `privacy_intel_settings.test_pages` | Within Tracking Check quotas; paths without query |
| CMP (auto-detect / CortIQ / Cookiebot / OneTrust / other) + public id | `privacy_intel_settings.cmp` | Overrides detection |
| Ad and analytics platforms in use; Google Ads connection to use | `privacy_intel_settings.platforms` + existing connection | Drives which questions are asked |
| Processing inventory: purpose × method × vendor the customer says it uses | facts, `customer_declared` | Compared against observations |
| Declared facts and assessments | `privacy_facts` | §8.5, §6.5 |
| Privacy policy URL; cookie policy URL (optional) | `gdpr_settings.privacy_policy_url` (existing); `privacy_intel_settings.policy_urls.cookie` | Public pages on the site's own registrable domain only (§5.4) |
| Controller details: legal name, org number, address, contact email, privacy contact and its kind (`appointed_dpo` / `privacy_contact`) | `privacy_intel_settings.controller` | Used in the cookie policy draft (§5.2, B10); missing → placeholder |
| Cookie policy: languages (sv / en), link or method that reopens cookie settings | `privacy_intel_settings.policy` | §5.2 sections 7 and 0 |
| Legal basis per necessary purpose, legitimate interest description | facts, `customer_declared` | Never defaulted (§5.2) |
| Coverage thresholds | `privacy_intel_settings.thresholds` | Raise only |
| Test schedule | `tracking_check_schedules` (existing, gains `site_id`) | Weekly/monthly |
| Share defaults (expiry ≤ 90 d) | `privacy_intel_settings.share` | Per link still required |

Not configurable by customers: law rules, vendor terms, hard floors, attribute catalogue, difference rules, minimum
thresholds, the observation boundaries (§11). Settings changes are logged (who/when) like `site_legal_profiles`.

## 11. What we may observe — boundaries

1. **Synthetic sessions only**, against pages the site owner configured. No script in real visitors' browsers reads
   cookies or storage for inventory; no change to `spa-tracking.js` or the banner for this purpose.
2. **Aggregates only from real traffic**, from data already collected for its own documented purpose.
3. **Sanitised before logging and transfer.** The probe strips query values, masks emails, tokens and long IDs in
   paths (rules shared with `_shared/aggregate.js`) and drops headers **before** anything is logged or sent from the
   browser worker. No cookie or storage values leave the probe.
4. **No form submissions, logins or purchases** in the MVP.
5. **Basic auth and query paths stay blocked.**
6. **Public CMP configuration only.**
7. **Retention:** raw observations 90 days (existing); facts and snapshots follow the site's retention (default
   365 days) and are deleted with the site. Snapshots are immutable for users; a service-role procedure handles
   correction (appended correction note) and erasure (redacts personal data in place and logs the redaction), so
   history never blocks GDPR rights.
8. **Shares:** expiry required (≤ 90 d), revocable immediately (`revoked_at`, checked on every request); token of
   ≥ 128 random bits, compared in constant time; nothing in the body that §4.6 marks as not shareable.
9. **Server-side fetches** (policy pages, CMP declarations): `assertSafeUrl` on the first URL and on every redirect;
   DNS resolved before each hop and again after the response; a private answer either time discards the response.
   Supabase Edge `fetch` cannot be pinned to an address, so a rebinding window of one DNS TTL remains (known
   limitation; strict pinning where the fetch runs in browser-service); private, loopback, link-local and metadata ranges
   blocked for IPv4 and IPv6 (incl. mapped addresses); IDN normalised to punycode before the domain check; response
   size and time capped.
10. **Policy text and excerpts:** the full fetched text lives only in memory during the comparison. Only cited excerpts
    (≤ 500 characters) are stored, inside facts and snapshots, and follow their retention. Excerpts are sanitised like
    observations (emails, phone numbers and long IDs masked). When a fact is superseded and no snapshot refers to it,
    the retention job deletes its excerpt.
11. **Customer isolation:** every new table and RPC is covered by isolation tests (AC15). Service-role writers take
    `site_id` only from a run or setting already owned by that site, never from request input.

## 12. Lawyer questions before the first customer run

An AI lawyer agent may prepare material for each question; that is `reviewed_agent`, never approval. A human lawyer
answers the high-priority questions before the first customer run (production gate, §15). Human review is also
required before any more permissive rule is activated or a disputed position is shown as approved — above all for the
US market profile.

| # | Question | Priority |
|---|---|---|
| L1 | May CortIQ fetch and store a customer's public CMP declaration? | High |
| L2 | May existing consent aggregates be used for this audit (purpose limitation), and does the DPA need a line (DPA 1.8)? | High |
| L3 | How may "room" / "possible room" be worded so it is not advice to lower protection? | High |
| L4 | Roles of CortIQ and the customer in the technical audit (processor vs own controller for test data) | High |
| L5 | What must be added to the DPA? | High |
| L6 | How must ad measurement and ad personalization be separated in the banner (PTS specificity, withdrawal)? | High |
| L7 | How do Google's IP-based ads measurement and personalization (from Aug 2026) affect the rule packs and notices? | High |
| L8 | When can legitimate interest be used for company identification in the US (input to v2 ABM purposes)? | High |
| L9 | Retention of test evidence and audit history | High |
| L10 | How to assess Enhanced Conversions and international transfers (DPF vs SCC + TIA) | High |
| L11 | Is the information-requirements catalogue (§7.6) complete and correctly conditioned per market, and how may "element not found" be worded? | High |
| L12 | Necessary cookies: how to word the storage exemption (LEK 9 kap. 28 § andra stycket, other EU national rules) apart from the GDPR legal basis, and which cookie types the exemption covers (consent record, login, load balancing, security). Agent review 2026-12-04 left open: third-party bot protection (reCAPTCHA and similar), long-lived preference cookies, how long a lifetime the exemption allows, and a new review of B3/B4 if the Digital Omnibus moves the cookie rule into the GDPR | High |
| L13 | Review of the fixed cookie policy blocks in Swedish and English (`2026-12-04-cookie-policy-blocks.md`, `reviewed_agent` 2026-12-04) and of the consent-state sentences (§5.2). First question: may cookieless requests with denied signals (B4b) be sent before consent? Also the vendor role for enhanced conversions (B5, with L10) | High |

## 13. Test environment: fixtures, CI browser harness and live pilot

No separate public lab domain (decided 2026-12-02). Three layers:

### 13.1 Observation fixtures (unit tests)

Versioned, synthetic `StateObservation`s, CMP declarations (synthetic Cookiebot declaration, synthetic OneTrust domain
JSON), Ads API responses and policy texts written by hand. The engine is deterministic from observations, so every case
that needs a deliberately bad setup lives here: cookie before consent, a vendor continuing under GPC, a conflicting CMP
declaration, a tag gone for one and for two runs, region-specific defaults, Swedish and English policies with gaps, a
truncated and an unreadable policy.

### 13.2 CI browser harness (synthetic pages on a local HTTP server)

The whole browser probe is tested, not only the engine. A CI job starts:
- a static HTTP server on `127.0.0.1` serving synthetic sites from `tests/fixtures/privacy-sites/`: CortIQ banner,
  WP-style banner, Cookiebot-like and OneTrust-like banners, no banner, fake vendor tags that set cookies and storage
  and send requests, consent defaults with `region`, GPC-aware and GPC-ignoring tags, a JS-rendered policy page;
- `browser-service/` (the production code) with Chrome's host resolver mapping the fake vendor hosts (`*.test`) to the
  local server and every other host to "not found", so CI makes no external request.

The harness calls the browser service with `buildProbeSource()` directly. The production path (`runBrowserProbe` with
`assertSafeUrl`) is not changed or bypassed, and no flag that allows loopback exists in Edge code. Assertions run on
probe output → assessment → facts → report. The job runs on every PR that touches the probe, assessment, registries or
Privacy Intelligence code.

### 13.3 Live pilot on our own sites (read-only)

Expandtalk is the first customer, configured through the normal settings (§10) under one company. We are the
controller of these sites, so lawyer questions L1, L2, L4 and L5 do not block the pilot. Nothing is changed on the
sites for test purposes, and nothing is broken on a live site to prove an AC.

**Data protection preconditions (documented before the first pilot run, pilot gate §15):** being controller does not
remove the paperwork. One internal note per pilot covers: purpose of the test processing and its legal basis (a
legitimate-interest assessment for testing our own sites); the entry in our records of processing; which personal
data the runs can touch (no visitor data; the browser service's egress IP and session data in its own synthetic
sessions; stored observations sanitised per AC16); retention (§9); the browser service's location and processor
terms; and who may start a run. The note is reviewed by the jurist agent and labelled as such.

| Site | What it covers (checked 2026-12-02) |
|---|---|
| cortiq.se | CortIQ banner (`consent-banner.js`), tracker 5.5.24 cookieless + aggregate, own CSP |
| sentrisk.se | CortIQ banner loaded from the site's JS bundle (not in the HTML), other stack |
| xn--itskerhet-x2a.com (itsäkerhet.com) | WP plugin's built-in banner, 5.5.24, full mode + sessionStorage, IDN; GA4 tag in the HTML |
| xn--btguide-exa.nu (båtguide.nu) | WP plugin's built-in banner, 5.5.24, cookieless, IDN |
| expandtalk.se | Site's own banner (`cookie-banner`), `spa-tracking.js` cookieless |
| vikingage.se | No banner, aggregate measurement only |

The static HTML on 2026-12-02 shows no Google Ads, Meta or LinkedIn tag on any pilot site and GA4 only on
itsäkerhet.com. Tags loaded from JS bundles are confirmed in the first pilot run (reject state only) before any
accept-state run.

**Test traffic must not affect our statistics, ad conversions or audiences:**

- **CortIQ ingestion — verified marker.** The probe adds a header `X-CortIQ-Test-Run` only to requests whose host is a
  CortIQ ingestion host (the Supabase functions host and cortiq.se endpoints), via request interception. Requests to
  the site and to every third party go out unchanged. Value: `v1.<run_id>.<site_id>.<exp>.<hmac>`, HMAC-SHA-256 with
  `PRIVACY_CHECK_MARKER_SECRET` (held only by the browser worker and Edge Functions), expiry ≤ 2 h, bound to a run that
  is running for that site. `_shared/test-traffic.ts` verifies it in every ingest function. Valid → the hit is dropped
  and counted as filtered. Missing, invalid, expired, other site or finished run → processed as normal traffic and
  counted as `test_marker_invalid`. The response to the page is byte-identical in both paths, so the tested behaviour
  cannot depend on the marker. A forged marker is rejected; a replayed one can at most drop hits for its own site and
  run for two hours.
- **The marker never changes what is tested.** The CI harness runs each synthetic site with and without the marker and
  asserts identical cookies, storage keys, requests (host + path + parameter names) and consent commands. The existing
  `CortIQ-TrackingCheck` UA token stays — automated tests are never disguised. A site that behaves differently for it
  is outside what CortIQ can test, and the report's limitations say so.
- **GA4:** the browser service's egress IP is defined as internal traffic in each pilot site's GA4 property and the
  internal-traffic data filter is first set to **Testing**. One reject-state run (no GA4 hits expected) and one
  accept-state run on a page without conversions follow; the filter is set to **Active** only after GA4 shows those
  hits matched by the filter (the test data filter dimension in reports or explorations). Active filters are
  permanent for the data they exclude, so a wrong IP range is caught in Testing. Only then do further accept-state
  runs start. This keeps test traffic out of GA4 reports and GA4 audiences.
- **Ad conversions:** no form submits, logins or purchases (§11). Conversion destination pages (CortIQ goal URLs; Ads
  conversion actions with URL rules where readable) are not loaded in accept states on the live pilot; their coverage
  is `insufficient_coverage` with "covered by CI harness".
- **Ad audiences:** no accept-state run on a live site that has an ad platform tag which cannot exclude the test IP
  (e.g. Google Ads or Meta remarketing). Those states are covered by the CI harness and shown as
  `insufficient_coverage`. Each run's report lists the vendors that received requests per state, so any slip is
  visible.
- **Post-run check (first run and after any site change):** zero test hits stored in CortIQ for the run window (the
  filtered counter equals the marked hits sent), and no conversion attributable to test traffic in CortIQ or the Ads
  API — matched on the run's window, test pages, egress IP (CortIQ) and the run's click/session ids where any exist.
  Real conversions by visitors in the same window are expected and are not a failure. Because platforms report late,
  the Ads part is checked at run end and again after 7 days; the run's isolation result stays `pending` until then.
- Runs at most weekly per site, configured test pages only.
- **Cookiebot / OneTrust** against real deployments: the existing Tracking Check against public sites that use them,
  during development only; results are not stored as facts. Real verification comes with the first customer using each
  CMP.

## 13a. CMP categories, our two banners and sites without a banner

- **Categories are only those the site uses.** Our banners already show only the configured categories
  (`data-categories`, WP settings); this stays. The report never asks for a category the site has no use for.
- **`_shared/cmp-categories.ts`:** maps each CMP's categories to purposes (and Consent Mode signals where the CMP sets
  them): CortIQ banner and WP plugin banner (necessary, analytics, marketing, preferences), Cookiebot (necessary,
  preferences, statistics, marketing), OneTrust standard groups (C0001 strictly necessary, C0002 performance, C0003
  functional, C0004 targeting, C0005 social media; custom group ids mapped via the domain JSON). The "several purposes
  under one choice" finding (§7.5) uses this map for every CMP, not only ours.
- **The site's actual CMP configuration wins over the default map.** Where CortIQ can read it — the CortIQ banner's
  `data-categories`, the WP plugin settings, the Cookiebot declaration, the OneTrust domain JSON (group names,
  purposes, custom groups) — that configuration decides which categories exist and what each covers. The default map
  fills only what the configuration does not say, and every mapping taken from it is labelled "default mapping —
  not read from the site's configuration".
- **Adapters:** the browser test handles both CortIQ banners (`consent-banner.js` and the WP plugin's built-in banner)
  per category, and OneTrust moves from accept/reject-only to per-category choices in the MVP.
- **Sites without a banner** (aggregate-only, e.g. vikingage.se): no automatic "banner missing" finding and no "no
  consent needed" statement. The report shows what was observed (cookies, storage, tags, requests, with coverage) and,
  per §5.5, the `decide()` result per market for every purpose × method found, including cookieless and IP-based ones
  (the aggregate beacon is `statistics` × `ip_address`). A `needs_opt_in` result with nothing collecting consent is a
  configuration mismatch; a result resting on a draft rule is "needs lawyer review".

## 14. MVP scope and acceptance criteria

**In:** §4–§11, §13 and §13a, Google Ads API limited to confirmed fields. **Out:** see §1 "Later"; nothing beyond this list is added to the MVP.

**Where each AC is proven.** *Observation fixtures (§13.1):* AC3, AC4, AC5, AC6, AC8, AC9, AC13, AC14, AC15, AC16,
AC18, AC19, AC23, AC24, AC26, AC28, AC29, AC30. *CI browser harness (§13.2):* AC2 bad tag, AC11, AC12, AC20, AC21, AC22, AC25, AC29, AC30,
AC27 (marker parts). *Live pilot (§13.3):* AC1, AC2 inventory, AC7, AC10, AC17, AC20, AC21, AC22, AC27 (post-run
check). Nothing is broken on a live site to prove an AC.

1. **AC1 Law-firm question coverage.** For each pilot site with a banner the export answers Q2–Q9 with at least one
   fact each, each answer showing its verification label, sources, dates and evidence; Q1 listed as out of scope with
   the fact list. A question that does not apply to the site (e.g. Q6–Q7 without an Ads account) is `not_applicable`
   with its cited fact. A "Not verified" section lists what remains (e.g. hashing in a completed conversion). Synthetic
   facts are never mixed into a real report: fixture facts live only in tests and the CI harness, and the fact store
   rejects a fixture-sourced fact for a real site. Q6–Q7 answers backed by facts are proven on fixtures, separately.
2. **AC2 Inventory.** Every cookie set in any state appears with identity incl. path/partition, observed and documented
   lifetime, vendor, category, states; the bad tag's cookie is "set before consent".
3. **AC3 Comparison classes.** Fixture yields one `expected_difference` (Chrome cap, used in the draft with both values
   and reason), one `configuration_mismatch` and one `conflict` (neither used in the draft; both in Open items).
4. **AC4 Context.** The same cookie behaving differently in two consent states or markets produces no conflict.
5. **AC5 Absence.** With the bad tag gone for one comparable run its cookie is **no longer observed**; for two, **not
   observed in 2 comparable runs** with dates. No output says "removed" unless a customer-declared removal fact
   exists, and then it is labelled declared. A smaller-scope run marks it **not tested**.
6. **AC6 Coverage and no-answer states.** A market below threshold is `insufficient_coverage`: no draft sentence, no
   opportunity. Fixtures produce each of `not_applicable` (with its cited fact), `not_verified` and
   `insufficient_coverage`; a `not_applicable` without a cited fact is rejected.
7. **AC7 Market verification.** DE (tested from DE) = technically tested. Other EEA countries = partly verified: the
   rules are the same, but behaviour that can differ by country (geo-based banners, Consent Mode `region` defaults)
   was not tested from there; a country becomes technically tested only from a test location in it. US with regional
   defaults + traffic = partly verified with the fixed wording; BR = not verified. No row claims tested behaviour for
   a country no run came from.
8. **AC8 Google layer.** EU shows the consent-signal requirement from Google; UK and CH do not (a CortIQ check there is
   labelled "CortIQ recommendation"); `google.ip_based_ads` appears for eu/uk/ch with its lawyer question.
9. **AC9 Purpose/method/signal.** An `ad_user_data`-granted request without hashed contact data is not reported as
   Enhanced Conversions; EC is reported only from `hashed_contact` evidence.
10. **AC10 Bundling.** CortIQ banner site shows "several purposes under one choice — needs review"; no text implies the
    banner is approved.
11. **AC11 Withdrawal + return visit.** Withdraw state shows which tags/cookies stop or remain; return visit shows
    stored consent honoured (or not) with the order of consent update vs first tag request.
12. **AC12 GPC.** A vendor continuing under GPC is classified and shown as "needs review"; no output says violation.
13. **AC13 Snapshots + diff.** Before/after snapshots show the removed tag's cookie and requests; all versions (§4.6)
    are recorded; evidence remains readable after the raw observations are deleted (test simulates pruning).
14. **AC14 Share link.** Requires expiry, revocation takes effect on the next request, and the body excludes the policy
    draft, draft rules, declared contract details and user ids.
15. **AC15 Isolation.** RLS tests: user A cannot read or write B's facts, settings, snapshots or shares via tables or
    RPCs; anon gets nothing except a valid unrevoked share.
16. **AC16 Boundaries.** Tests fail if stored or logged observation data contains query values, emails, tokens or cookie
    values; if the tracker or banner gains inventory code; if the fake `cookie-importer` path still exists.
17. **AC17 Customer configuration.** A customer configures markets, test pages, CMP and platforms for one site; a second
    site of another customer is unaffected; thresholds cannot be set below defaults.
18. **AC18 Copy.** Banned-phrase guard covers all new UI, export and share strings; `DISCLAIMER` on dashboard view,
    export and share page; AI agent reviews labelled as such.
19. **AC19 Ads API honesty.** Only feasibility-confirmed Ads fields are shown as `configured`; others are declared
    questions; fixtures cover both.
20. **AC20 CMP categories.** `cmp-categories.ts` maps CortIQ banner, WP plugin banner, Cookiebot and OneTrust
    (C0001–C0005 + a custom group from the fixture domain JSON); the browser test makes per-category choices on both
    CortIQ banners and OneTrust; no finding asks for a category the site does not use. A fixture where the site's
    configuration maps a category differently from the default map uses the configuration; a mapping taken from the
    default map is labelled as such.
21. **AC21 Site without a banner.** vikingage.se gets no automatic "banner missing" finding and no "no consent needed"
    text; it shows observations with coverage and the `decide()` result per market for `statistics` × `ip_address`.
    The harness variant with a non-necessary cookie, and the fixture variant where `decide()` returns `needs_opt_in`,
    each yield a configuration mismatch.
22. **AC22 Policy comparison.** For each pilot site with a policy URL the report shows, per document (privacy /
    cookie), its readability status and the three levels separately (presence, factual consistency, information
    requirements). Harness policies in Swedish and in English each yield an observed-but-not-mentioned vendor, a
    mentioned-but-not-observed cookie, an inconsistent lifetime and an `expected_difference` lifetime, each with its
    exact excerpt, heading path and document hash. A truncated and a PDF policy turn "not mentioned" into "not
    verified — policy not fully read". Nothing says a policy is complete, fulfilled or compliant.
23. **AC23 Information-requirements catalogue.** The catalogue validates (unique ids, valid markets and statuses,
    concepts exist in `policy-terms.ts`, every entry has a source). Art. 13 vs 14 and market selection work on
    fixtures. Every element shows "draft requirement list" while its entry is below `approved_internal`. No output
    generates policy text from it.
29. **AC29 Cookie policy draft.** On fixtures and the harness, in Swedish and in English: every generated sentence
    appears in the Fact basis appendix with fact ids and verification label; a tag active in `reject` gives no
    "blocked until consent" sentence for its category and an Open item; cookieless requests with denied signals give
    the cookieless variant and a lawyer question; no retention value, legal basis, vendor role or transfer basis appears
    without a fact or sourced registry value (a `_gcl_au` row shows the registry lifetime, never a template default);
    missing controller details and an undeclared necessary-cookie legal basis give placeholders and Open items; the
    necessary category states the storage exemption and the legal basis separately; the EC subsection appears only
    with `hashed_contact` evidence or a declared EC fact; every fixed block below `approved_internal` is listed in Open
    items; the self-check (§5.4 run on the draft) passes; the AC18 guard covers the Swedish strings.
30. **AC30 Rev 5 questions.** On fixtures and the harness: each category shows its longest lifetime with the cookie
    name, and a category with an unknown lifetime says "of the cookies with a known lifetime" plus an Open item; a site
    flagged with a login and no declared login cookies gets "Login cookies not tested"; B10 says "Dataskyddsombud" only
    for `appointed_dpo`; a harness page missing the reopen-settings link and a policy URL answering 404 each give a
    link finding naming the page; call conversions in use with `callData` null give a vendor question, never a
    statement; an unanswered art. 14 question appears under "Questions for the business" with its article; Q10–Q16
    each get an answer with a verification label.
24. **AC24 Preconditions.** An approved rule with one unmet precondition shows "Possible room — missing: …", not an
    opportunity; with all preconditions met by current, sufficient facts it shows an opportunity. An `ai_agent`
    assessment never meets `assessment:*`. A tighten setting or hard floor always wins.
25. **AC25 Cookieless and IP methods.** A harness site with no cookies but an IP-processing vendor and sessionStorage
    shows the storage keys and a `decide()` row per market for `ip_address`; no output says consent is not needed.
26. **AC26 Test marker.** A valid marker drops the hit and counts it. A missing, tampered, expired, other-site or
    finished-run marker is processed normally and counted as `test_marker_invalid`. The response is byte-identical in
    both paths. The secret never appears in logs or responses.
27. **AC27 Test traffic isolation.** The harness shows identical observations with and without the marker, and the
    marker header reaches only CortIQ ingestion hosts. After the first pilot run: zero test hits stored in CortIQ for
    the run window; no conversion attributable to test traffic in CortIQ or the Ads API at run end and again after
    7 days (real visitor conversions in the window are not a failure); the GA4 internal-traffic filter verified in
    Testing before it was set to Active on every pilot property with GA4; and no accept-state run on a site with a
    remarketing tag that cannot exclude the test IP.
28. **AC28 Security baseline (PR 0).** SSRF tests (redirect to a private IP, IPv6 loopback and mapped addresses, DNS
    rebinding, metadata IP, IDN tricks, oversize response) fail closed for every server-side fetcher. Isolation tests
    cover the existing Tracking Check tables and `gdpr_settings`. Existing Tracking Check share links require an expiry
    and can be revoked. A contract test fails if a table holding observation evidence or policy excerpts has no
    retention rule.

## 15. Delivery order and production gate

Separate PRs, each with its own tests:

| PR | Content |
|---|---|
| 0 — security (independent, first) | Probe-side sanitisation before log/transfer; inventory + sanitise or delete existing stored URLs; remove fake `cookie-importer` and its UI call; fix browser-location wording; SSRF review + tests for every server-side fetcher (`safe-url.ts`, `fetch-probe.ts`, `uptime.ts`, form-detector); isolation tests on existing Tracking Check tables and `gdpr_settings`; required expiry + revocation on existing Tracking Check share links; retention contract test for evidence and excerpts (AC28) |
| 1 — engine | Purposes, methods, vendor-signal map, vendor-terms layer + Google draft rules, `decide()` layers, rule `preconditions` (§7.7), information-requirements catalogue (§7.6); ontology SQL; aligned with PR #214 |
| 2 — registries | Cookie registry, vendor registry fields (incl. IP processing per purpose), difference rules, attribute catalogue, `cmp-categories.ts`, `policy-terms.ts` (sv + en) |
| 3 — fact store | `privacy_facts`, `privacy_intel_settings`, RPCs, RLS + isolation tests, staleness, absence wording (§4.5), no-answer states (§4.4), excerpt retention |
| 4 — collectors | Tracking Check extensions (site link, lifetimes, path/partition, storage keys, withdraw, return visit, GPC, regions, both CortIQ banners + OneTrust per category), signed test marker + `_shared/test-traffic.ts` in every ingest function, CI browser harness (§13.2), fact writer, traffic job, CMP declarations, policy page fetch, Ads API after feasibility |
| 5 — outputs | Inventory, cookie policy draft sv + en with fixed blocks and consent-state rules (§5.2, AC29, AC30), link check (§5.4), per-market report (§5.5 cookieless rows, §7.7 preconditions), policy comparison (§5.4), customer settings UI |
| 6 — snapshots | Snapshots, comparison, export, share links with revocation |

**Pilot gate** — the live pilot starts when PR 0–4 are merged, the data protection note (§13.3) is written, and the
GA4 internal-traffic filters are verified in Testing; accept-state runs continue once the filters are Active and the
first run's post-run check (AC27) is green. Until the production gate, Privacy Intelligence runs only on our own six
pilot sites (§13.3, admin-flagged, as with `jurisdiction_test_sites`).

**Production gate** — no customer run until: PR 0 merged and existing data cleaned; AC1–AC30 pass in their
environments (fixtures, CI harness, pilot); L1–L13 answered by a human lawyer and the DPA updated if required; RLS
isolation tests green; runbook written.

---
*These are CortIQ's technical defaults, not legal advice.*
