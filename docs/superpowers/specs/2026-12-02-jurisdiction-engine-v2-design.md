# Jurisdiction Engine v2 — establishment, finer purposes, ABM boundaries

Date: 2026-12-02 · Status: draft for review · Builds on `2026-11-18-jurisdiction-aware-measurement-design.md`
(phase 3 engine) and `2026-11-21-banner-mode-per-market-design.md`.

Nothing in this spec is a legal conclusion. Every market row, purpose outcome and legal basis below is a
**hypothesis** until its rule is `approved_internal` after jurist review (reviewed commit, never an admin
button). Copy rules from CLAUDE.md apply: "CortIQ's technical defaults, not legal advice"; never
"GDPR-compliant without consent", "no banner needed" or "no consent needed".

## Why

A Swedish company selling to the US wants account-based marketing (ABM), IP-based company advertising and as
little banner friction as allowed for US visitors, without breaching GDPR or Swedish/EU ePrivacy rules.
Engine v1 cannot express that:

1. `decide()` ignores `CustomerProfile.establishment` (`_shared/jurisdiction/types.ts`). Markets come from the
   visitor's country and the customer's declared markets only, so a Swedish controller's US visitor and a US
   controller's US visitor get the same answer.
2. Purposes are coarse (`statistics`, `conversion`, `attribution`, `ad_platform_sharing`, `agent_measurement`).
   A public-site heatmap, a logged-in product heatmap and company identification all fall under `statistics`.
3. The decision does not know how data is collected (browser storage, server log, IP lookup), only the
   storage/identifier technique.

## 1. Establishment in `decide()`

- Input: `customer.establishment` (ISO country, already in `site_legal_profiles`). Unknown → treated as EU
  (fail closed).
- GDPR art. 3(1) follows the controller: an EU-established controller's processing is in scope of GDPR for
  **every** visitor, wherever the visitor is. Hypothesis to confirm: the visitor-market rules (US state
  opt-out etc.) are then *added* on top of the EU baseline, never replace it.
- The ePrivacy/LEK terminal-equipment rule (storage/read on the device) is the open question for US visitors of
  an EU controller (see jurist questions). Until answered, the EU opt-in baseline applies to storage/read for
  those visitors.
- New field on `Decision`: `controllerRegime: 'eu' | 'non_eu' | 'unknown'`, logged in
  `jurisdiction_decisions_daily` so shadow numbers show what establishment changes.

## 2. Purposes v2

| v2 purpose | Today | Notes |
|---|---|---|
| `statistics` | `statistics` | Page views, sources, visits on the public site |
| `public_heatmap` | `statistics` | Clicks/scroll on public pages (see product-heatmap spec) |
| `product_heatmap` | — (excluded via `excludePaths`) | Logged-in app pages; own legal basis, P2 |
| `product_analytics` | — | Feature usage in the customer's own app; P2 |
| `conversion` | `conversion` | |
| `attribution` | `attribution` | |
| `company_identification` | — | IP → organisation; blocked until jurist review (pre-study #206) |
| `account_intent` | — | Aggregates per identified account (pages, topics); depends on `company_identification` |
| `account_advertising` | — | Sending account lists to ad platforms (no person data) |
| `retargeting` | `ad_platform_sharing` (part) | Person-level ad audiences; marketing consent everywhere in the EU |
| `ad_platform_sharing` | `ad_platform_sharing` | Conversion uploads (click IDs, hashed email) |
| `agent_measurement` | `agent_measurement` | Unchanged (server-side, GPC = objection) |

Migration: new purposes start with the baseline (opt-in) everywhere. Existing logged rows keep their v1
purpose; the decisions table gets the new values through the ontology/SQL generator, not by hand.

## 3. Collection method in the decision context

```ts
type CollectionMethod = 'browser_storage' | 'browser_no_storage' | 'server_log' | 'ip_lookup' | 'import';
interface DecideInputV2 extends DecideInput { method: CollectionMethod } // controllerRegime is derived, never passed in
```

Rules may then be scoped by method (e.g. `server_log` without device access vs `browser_storage`). The
technique (`storage`, `identifiers`) stays; method answers "does this touch the terminal equipment at all".

## 4. Banner presentation modes

| Mode | Exists today | What it is |
|---|---|---|
| EU consent (`opt_in`) | Yes | Current banner, 13 languages |
| US privacy choice (`notice_opt_out`) | Designed (banner-mode spec, part C), not live | Notice + opt-out link; GPC honoured; only where an approved rule says `allowed_unless_opt_out` |
| Aggregate only | Yes (`aggregate_measurement`, no banner by CortIQ) | Daily totals, designed to not require consent |
| Hybrid | No | Aggregate beacon for everyone + EU consent banner for EU-regime visitors + US notice for the rest; needs §1 |

The mode is chosen per visitor by `decide()` (strictest over the site's purposes), never by the customer
alone. The customer can always pick a stricter mode.

## 5. Market matrix (hypotheses)

| Visitor / controller | Analytics with storage | Company identification | Account advertising | Person retargeting |
|---|---|---|---|---|
| EU visitor, Swedish controller | Opt-in | Blocked pending review | Account lists only, no person data | Marketing consent |
| US visitor, Swedish controller | Opt-in until LEK question answered; GDPR applies (art. 3(1)) | Blocked pending review (GDPR LI assessment needed) | Account lists only | Marketing consent (GDPR) + state opt-out |
| US visitor, US controller | Notice + opt-out where state law allows; GPC stops sharing | State B2B rules; opt-out | Opt-out, GPC respected | Opt-out; sensitive data / minors excluded |

A US subsidiary as controller is a customer setup choice, not something CortIQ infers. It only changes the
row if the subsidiary really decides purposes and means; CortIQ records the declared establishment and the
assessment reference, nothing more.

## 6. ABM levels — what CortIQ will and won't do

| Level | What | CortIQ |
|---|---|---|
| 1. Target accounts | Customer's own account list (companies, domains) | Yes — no visitor data involved |
| 2. Company identification | Visit → organisation from IP | Pre-study #206 only. Not built until jurist answer. Constraints if built: no raw IP stored, no persistent IP hash (daily salt at most), network classification (corporate vs ISP/mobile/VPN — residential never resolved), confidence levels, counts below a threshold suppressed, no person data |
| 3. Account intent | Pages/topics per identified account, aggregated | Depends on level 2; aggregate per account and day, small-count suppression |
| 4. Account advertising | Account lists to LinkedIn/Google (company targeting) | Lists of companies only; no device or person IDs |
| 5. Individual retargeting | Person audiences, pixels | Only with marketing consent (EU regime); existing `ad_platform_sharing` path; never from levels 2–4 |

## 7. Emergency stop

- An admin-only stop per purpose, market or function that forces `blocked` (or `opt_in`) immediately.
- **Stopping never allows more.** The stop can only tighten; lifting it returns to the reviewed rules, not to
  anything looser.
- Approving or relaxing a rule stays a reviewed commit with jurist review. No admin button relaxes anything.
- Logged with who, when and why; visible in the Compliance Center (parallel PR) and in
  `jurisdiction_decisions_daily` (`reason = 'emergency_stop'`).

## 8. Legal register — reuse what exists

No new parallel register. Rules, sources, uncertainties and approvals already live in the rule packs
(`_shared/jurisdiction/packs.ts`, `Rule.sources`, `uncertainties`, `approval`). Customer side:
`site_legal_profiles` + `site_legal_profile_log`, `jurisdiction_exceptions` (assessment ref, approver,
expiry), `site_jurisdiction_tighten`, `jurisdiction_test_sites`. Additions only where something is missing:

- `assessmentRef` kinds: `lia` (legitimate-interest assessment), `dpia`, `tia` (transfer impact assessment).
- A rule version history view (pack version + rule version) for the Compliance Center.

## 9. Transfers

The EU–US Data Privacy Framework (DPF) is not the only transfer mechanism. For a sub-processor or customer
destination that is not DPF-certified, Standard Contractual Clauses (SCCs, Commission Decision 2021/914) plus a
transfer impact assessment apply. DPA update: list the mechanism per sub-processor and say what happens if DPF
falls (SCCs as fallback where signed).

## 10. Jurist-agent questions

1. LEK (lag (2022:482) om elektronisk kommunikation; verify chapter/section for the cookie rule) for **US
   visitors of a Swedish controller**: does the terminal-equipment consent rule apply to devices outside the
   EU/EEA when the controller is Swedish? Which supervisory view (PTS/IMY) exists?
2. IP → company identification on **legitimate interest** (art. 6(1)(f)): is an IP that resolves to a
   corporate network personal data in this context, and can an LIA hold with the §6 constraints? Opt-out route?
3. **EDPB Guidelines 2/2023** on the technical scope of art. 5(3) ePrivacy (verify final version and date): do
   server-side IP lookups and the aggregate beacon fall inside the "gaining access" scope?
4. **EDPB guidelines on legitimate interest** (Guidelines 1/2024 on art. 6(1)(f); verify the current version
   and date before citing — the advisor text named a v2.0 of 10 Nov 2026, not verified): what do they mean for
   company identification and account intent?
5. **US state privacy laws, B2B exemptions:** which states exempt business-contact data, which (e.g.
   California since 2023) do not; what notice/opt-out does a Swedish controller need for US visitors?
6. **DPIA:** is a DPIA required for company identification / account intent (systematic monitoring,
   combination of datasets)?
7. **Employee / product analytics:** logged-in users of a customer's app who are employees of the customer's
   customer — legal basis, information duty, works-council-style limits; see the product-heatmap spec.

## 11. Test matrix

For every new purpose × method × controllerRegime × visitor market:
- outcome, permit and constraints (unit, `node --test`), including fail-closed on unknown establishment/geo;
- customer Off and emergency stop always win;
- GPC stops sharing purposes (`account_advertising`, `retargeting`, `ad_platform_sharing`) in every regime;
- no relax path without an `ApprovedException`;
- SQL CHECKs generated from the ontology stay in sync (`ontology-sql` test).

## 12. Phases

| Phase | Content | Status / gate |
|---|---|---|
| P0 | Tracker 5.5.25 `excludePaths` covers every capture (#212); app heatmap rows deleted; AI aggregate card (#213) | Done 2026-12-02 |
| 1 | Engine v2: establishment, purposes v2, method, emergency stop; shadow only | This spec; jurist questions 1, 3 |
| 2 | Compliance Center (read-only admin view: rules × markets, shadow outcome, test sites, unwired collectors) | Parallel PR; emergency stop added in phase 1 |
| 3 | Hybrid banner mode + US privacy choice | Approved US rule + DPA bump |
| 4 | Company identification / account intent | Jurist answers 2, 4, 5, 6; LIA + DPIA; pre-study #206 |
| P2 | Product analytics / product heatmap | `2026-12-02-product-heatmap-design.md`; jurist question 7 |

## Out of scope

Raw IP storage, persistent IP hashes, fingerprinting, person-level ABM from IP, any copy claiming compliance.
