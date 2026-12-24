# Context-based privacy risk analysis

Status: rev 1 — design approved in brainstorming 2026-12-12 · owner: Daniel
Part of Privacy Intelligence (`2026-12-02-privacy-intelligence-fact-registry-design.md`, "PI spec" below). Reuses its
fact model (§4), vendor registry (§6.4), boundaries (§11), lawyer questions (§12) and test layers (§13).

Copy rule for everything below: *"These are CortIQ's technical defaults, not legal advice."* (`DISCLAIMER`). The levels
are "CortIQ's technical risk assessment" — never "unlawful", "violates GDPR", "processes special-category data" or a
compliance score.

---

## 1. Problem and goal

Privacy Intelligence inventories cookies, requests and consent behaviour. The same tracking mechanism carries very
different privacy risk depending on what the page is about: a Meta pixel on a furniture shop and the same pixel on an
IVF clinic's booking page are technically identical. Under GDPR art. 9 and CJEU C-252/21 (*Meta Platforms v
Bundeskartellamt*, 4 July 2023), data from visits to websites whose subject matter relates to a special category can
itself be special-category data when such information can be inferred from it — whether or not the inference is
correct, and whether it concerns the visitor or another person. C-184/20 (*OT*, 1 August 2022) holds that data which
reveals a special category *indirectly* is covered.

Goal: classify every observation from a CortIQ browser test into one of five risk levels, using two separate axes —
*what was observed* and *in what context* — so the same observation can be "high" on an ordinary site and "very high"
on a site or page about health, sex life or sexual orientation, political opinions, religion, trade-union membership,
ethnic origin, or genetic/biometric data. Typical sectors: healthcare, fertility treatment, political organisations,
religious communities, dating.

Out of scope (later): Claude-based sensitivity suggestions from page text; form submissions and logged-in pages (PI
spec §11.4); content typed by users.

## 2. Model

### 2.1 Axis 1 — observation class

Derived from the facts of one Tracking Check run, per consent state (`none`, `reject`, `accept`).

| Class | Condition (all observed in a synthetic session) | Base level |
|---|---|---|
| `preexisting_cookie` | External cookie present before the first page load or carried from an earlier session, not set by this visit | 1 Information point |
| `unknown_identifier` | Persistent key (cookie or localStorage) with long lifetime and a high-entropy value, not in the cookie registry | 2 Needs investigation |
| `request_before_consent` | Request to a third-party host before consent; vendor unknown, or known with an unestablished purpose | 3 Needs purpose analysis |
| `tracking_before_consent` | Request before consent to a vendor the registry classes as statistics or marketing, carrying an identifier or hitting a known measurement endpoint (`/g/collect`, `/tr`, …) | 4 High |
| `sensitive_transfer` | Request to a third party from a page suggested or confirmed as sensitive (§3), carrying the page URL, title or an event name (§4.2) | 5 Very high (see §2.3) |

The entropy test never stores or logs the value: the probe computes the length and a character-class estimate in the
browser worker and sends only the verdict (PI spec §11.3).

### 2.2 Axis 2 — context

- **Page sensitivity:** `none` · `suggested` (term match, not confirmed) · `confirmed` (customer confirmed a path, or
  an industry preset applies), each with an art. 9 category.
- **Recipient role:** new field `VendorPrivacy.recipientRole`: `own_purposes` (uses data for its own purposes or can
  link visits across sites — Meta, Google Ads/DoubleClick, TikTok, LinkedIn, …) · `processor` (acts only for the site —
  self-hosted Matomo, CortIQ cookieless, CDN without identifiers) · `null` = unknown. Every non-null value has a source
  and checked date like the other `VendorPrivacy` fields.
- **Identifier:** whether the request carries a persistent identifier (cookie, storage key or known ID parameter).

### 2.3 Level function

`_shared/privacy-intel/risk.ts` exports a pure, table-driven `assessRisk({ cls, sensitivity, role, hasIdentifier,
consentState })` → `{ level: 1..5, confirmed: boolean, ruleId, version }`.

- Classes 1–4 take their base level from the table in §2.1.
- `sensitive_transfer`:
  - role `own_purposes` or unknown → **5 Very high**;
  - role `processor` with a persistent identifier → **4 High**;
  - role `processor` without identifier → **3 Needs purpose analysis**.
- Unknown role is treated as `own_purposes`: uncertainty never lowers a level.
- Sensitivity `suggested` keeps the level but sets `confirmed: false`; the UI shows "Very high (unconfirmed — review)".
- Consent state never lowers the level of `sensitive_transfer`: consent under art. 6 is not the *explicit* consent of
  art. 9(2)(a). The consent state is shown next to the level.
- `RISK_RULES_VERSION` is stored with every assessment.

Each assessment keeps its evidence: host, endpoint path (sanitised), parameter names that carried the page, consent
state, matched term and category, rule id and version. No cookie, storage or query values (PI spec §11.3).

## 3. Sensitivity suggestions (CortIQ suggests, the customer confirms)

### 3.1 Term list

`_shared/privacy-intel/sensitivity-terms.ts`: one entry per art. 9 category, Swedish and English terms, literal
whole-word matching (same approach as `policy-terms.ts` and `cmp-categories.ts`). Each term is `strong` or `weak`.
Matched against the tested page's URL path segments, `<title>` and first `<h1>`.

- Strong match → suggestion with the matched term and where it matched.
- Weak match only, or a language outside sv/en → `check_manually`, never a suggestion on its own.
- Examples (strong): `ivf`, `fertilitet`, `fertility`, `hiv`, `abort`, `abortion`, `psykiatri`, `psychiatry`,
  `missbruk`, `församling`, `parish`, `fackförbund`, `trade union`. Weak examples: `hälsa`, `health`, `dating`
  (dating sites are covered by the preset "sex life or sexual orientation", §3.2).
- Political party and religious community names are not in the list (sensitive in themselves and a maintenance
  burden); the industry preset covers those sites.

### 3.2 Industry preset

`sites.sensitive_industry` (null or an art. 9 category), set by the customer in Setup → Site settings. When set, every
tested page counts as `confirmed` with that category.

### 3.3 Confirmation

Table `site_sensitive_paths`: `site_id`, `path_pattern` (prefix or `*` glob, normalised like the probe paths),
`category`, `status` (`suggested` | `confirmed` | `rejected`), `source` (`term` | `customer`), `matched_term`,
`decided_by`, `decided_at`. RLS via `sites`, isolation-tested (PI spec AC15). A rejected path is not suggested again
for the same category. Suggestions are written by the Tracking Check worker (service role, `site_id` only from the
run, PI spec §11.11).

## 4. Collection

### 4.1 Probe changes

`PageObservation` gains `title` and `h1`: the site's own page text, max 200 characters each, sanitised like excerpts
(emails, phone numbers and long IDs masked; PI spec §11.10). Requests keep only parameter names (values are already
stripped).

### 4.2 How a page leak is detected

Browsers default to `strict-origin-when-cross-origin`, so a cross-site `Referer` carries only the origin. The page is
revealed through explicit parameters. New vendor field `pageParams: string[]` (e.g. GA4 `dl` `dt` `page_location`
`page_title`; Meta `dl` `rl`; TikTok `url`), sourced and dated. Evidence reads "the request carries parameter `dl`".

The `Referer` counts as well when the page sends `Referrer-Policy: unsafe-url` or `no-referrer-when-downgrade`
(header or `<meta name="referrer">`), which the probe records per page.

A vendor without `pageParams` gives "cannot determine whether the page address is sent", never "not sent". Event
names are checked only for vendors that send them in a known parameter (`ev`, `en`), and the name itself is never
stored — only whether it matched a strong term.

*Note (2026-12-12, phase 2):* `pageParams` match query parameter names only. A vendor that sends the page
address in a POST body (TikTok `/api/v2/pixel`) is still "cannot determine" until request bodies are inspected
by name. The probe records the effective referrer policy (last valid header token, overridden by
`<meta name="referrer">`; legacy meta keywords mapped). Per-element `referrerpolicy` attributes are not read.

## 5. Where it is shown

| Surface | Levels 1–4 | Sensitivity axis, level 5, suggestions |
|---|---|---|
| Public Tracking Check (any site) | yes, own report heading | never |
| Logged-in Privacy Intelligence (site owner) | yes | yes |

Reason: levels 1–4 rest on technical observations only. A public statement that a named site may leak health data to
Meta would rest on a guess about the site's subject matter. A boundary test enforces this (§7).

Logged-in UI: risk list per page and consent state; "Suggested sensitive pages" with confirm / reject and the matched
term; industry preset in Setup. Text: "N pages tested. Sensitive pages not tested are not included." — never "no
sensitive transfers".

## 6. Edge cases

- **False positive** (`hälsa` on a supplements shop): only a suggestion; reject removes it for that path.
- **Untested pages:** stated in the report as above.
- **Vendor not in the registry:** role unknown → treated as `own_purposes`; no `pageParams` → "cannot determine".
- **Several consent states:** assessed per state; level 5 after `accept` stays level 5 (§2.3).
- **Industry preset without term hits:** all tested pages are confirmed sensitive.
- **Rule changes:** `RISK_RULES_VERSION` explains old reports.

## 7. Tests

Foundation (no network):
- `sensitivity-terms`: every category has sv and en terms; whole-word matching (`ivf` does not match `motivfoto`);
  weak → `check_manually`; positive and negative fixture pages.
- `observation-classes`: synthetic runs (PI spec §13.1) → expected classes and evidence. Fixtures are invented, never
  a customer site.
- `risk.ts`: table test over every class × sensitivity × role × identifier × consent state; unknown role never below
  `own_purposes`; `accept` never below `reject` for `sensitive_transfer`.
- Public boundary: the public Tracking Check report type and page contain no sensitivity field, level 5 or
  suggestion (like `reported-channel-boundaries.test.mjs`).
- Copy: forbidden phrases rejected in UI and report text.
- Registry: every `recipientRole` and `pageParams` value has a source and checked date.
- `site_sensitive_paths`: RLS isolation test.

CI browser harness (PI spec §13.2): a synthetic "clinic" page (`/fertilitet/ivf/`) with a Meta-like pixel that sends
`dl` must yield `sensitive_transfer` at level 5, unconfirmed; the same page with a processor tag without identifier
yields level 3.

## 8. Legal review before any customer sees it

1. Jurist agent reviews level names, report text and the legal reasoning (art. 9; C-252/21 on inferring special
   categories from visits to websites; C-184/20 on indirect revealing — paragraph references to be verified in that
   review). Focus: every sentence describes a risk, none states a fact about the site. Result is `reviewed_agent`,
   never approval.
2. The term list, especially health, sex life and religion terms.
3. New lawyer questions for PI spec §12:
   - **CR-L14** May an *unconfirmed* suggestion be shown to the customer at "very high", and how must it be worded?
   - **CR-L15** How should the customer be told that art. 6 consent is not art. 9(2)(a) explicit consent when level 5 is
     shown after accept?
   - **CR-L16** Does a network request without storage/access on the device need consent (LEK 9:28 vs GDPR art. 6), and
     the reputational risk of publishing the assessment about any third-party site on foreign markets (shared report
     links; marketing the tool for competitor analysis needs a lawyer first).

Public copy (levels 1–4): jurist agent 2026-12-13 — `reviewed_agent`, changes required and applied: consent-class
titles say "no matching consent in the test", class texts name the test browser and CortIQ's categories, level 4
"High – check first" without red, own section footer (`RISK_DISCLAIMER`), pages-tested scope and empty-result
lines, partial-state labels.

## 9. Delivery order

1. Pure code: `sensitivity-terms.ts`, `observation-classes.ts`, `risk.ts`, vendor fields `recipientRole` and
   `pageParams` (with sources), tests. No SQL. — **built 2026-12-12** (branch feat/context-privacy-risk-phase1).
2. Probe: `title`, `h1`, referrer policy; public Tracking Check report section for levels 1–4. — **built 2026-12-13**
   (branch feat/context-privacy-risk-phase2). Preexisting cookies wait for PI PR 4's return visit state; the
   event-name flag moves to step 3.
3. Logged-in: migration (`site_sensitive_paths`, `sites.sensitive_industry`), worker writes suggestions, UI list,
   Setup preset. Jurist-agent review before merge.
4. Store assessments as facts in `privacy_facts` once PI PR 3 lands (subject_kind `request`, attribute `risk_level`).
