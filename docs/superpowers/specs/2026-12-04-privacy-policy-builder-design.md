# Privacy policy draft builder

Status: draft 2026-12-04 · owner: Daniel · docs only, nothing built.
Builds on: `2026-12-02-privacy-intelligence-fact-registry-design.md` rev 5 (the "Later: full privacy policy draft" in
§1), the cookie policy draft (§5.2) and its blocks (`2026-12-04-cookie-policy-blocks.md`), the
information-requirements catalogue (§7.6) and the declared form (§8.5).
Reference text: CortIQ's own rewritten privacy policy (`src/content/privacy.ts`, `privacy-sv.ts`, December 2026). That
rewrite showed which parts a generator can fill from facts and which only the business or its lawyer can answer.

Copy rule, unchanged: *"These are CortIQ's technical defaults, not legal advice."* (`DISCLAIMER`). No "compliant", no
compliance score, no "no consent needed", no "meets art. 13".

---

## 1. Problem and goal

The cookie policy draft (§5.2) covers what the browser does. The lawyer also needs the privacy policy: who the
controller is, every processing activity with purpose, data, legal basis and retention, sources, recipients, transfers,
rights and contact. Today the customer writes it from a template that does not match what the site actually does, and
the policy comparison (§5.4) then reports the gaps.

**Goal:** CortIQ produces a **complete draft privacy policy** in Swedish and English for the customer's lawyer, built
from the same fact registry, the customer's answers and reviewed fixed blocks. Every element the catalogue (§7.6)
requires for the site's markets is either written from a fact or answer, or left as a placeholder with an Open item.
The lawyer edits and approves it; CortIQ never publishes it.

**Not the goal:**
- A policy for the whole business. The draft covers the website and what the site's forms, tags and declared systems
  process. Other activities (HR, suppliers, CCTV) appear only when the customer declares them, and the draft says it
  is limited to what was declared.
- A legal basis, legitimate-interest assessment, retention period or transfer basis chosen by CortIQ.
- Publishing, hosting, versioning on the live site or drift alerts (as for the cookie policy: later).

## 2. What can be filled from facts and what cannot

From the rewrite of CortIQ's own policy:

| Element (art. 13/14) | Source | Label |
|---|---|---|
| Controller identity and contact (13.1 a) | controller settings (§10) | declared |
| DPO contact (13.1 b) | controller settings, kind `appointed_dpo` only | declared |
| Purposes of website tracking (13.1 c) | inventory, vendor registry purposes, CMP categories | verified / configured |
| Purposes of other activities (forms, CRM, newsletter, orders) | processing register (§4) | declared |
| Legal basis (13.1 c) | consent categories: art. 6.1 a framing (as §5.2). Everything else: register answers only | declared |
| Legitimate interests (13.1 d) | register answer per activity, in the customer's own words | declared |
| Recipients (13.1 e) | observed vendors + register recipients; role per function from `Vendor.privacy` | verified + documented / declared |
| Transfers and safeguards (13.1 f) | `Vendor.privacy` transfer basis with source and checked date; else placeholder | documented / open |
| Retention (13.2 a) | cookie lifetimes (link to cookie policy); vendor retention declared or documented; register retention | verified / documented / declared |
| Rights (13.2 b–d) | fixed blocks per market | fixed |
| Statutory or contractual requirement, consequence (13.2 e) | register answer per form | declared |
| Automated decisions and profiling (13.2 f) | `ad_personalization` in inventory (profiling block); other profiling declared | verified / declared |
| Sources when not from the subject (14.2 f) | register answer | declared |
| Data categories when not from the subject (14.1 d) | register answer | declared |

Lessons that become rules:
- **Provider log retention** is usually not published and changes with the plan (Supabase 1–90 days by plan, Worker
  logs ≤ 7 days). The draft states a documented maximum with source and checked date, or "the provider's own
  retention" plus an Open item. Never a guessed number.
- **Transfer basis** needs a verified value per vendor. A vendor that offers a DPA only on a higher plan, or names
  neither SCC nor DPF, gets a placeholder and a high-priority Open item. Where the service runs is not where data is
  stored: the registry holds both, and only the storage location counts for transfers.
- **Language clause.** "The English version prevails" is never generated. Which version applies is a lawyer
  question (L16).
- **Layering.** A short summary first, then the full text (EDPB/WP29 transparency guidelines, WP260 rev.01). The
  summary has only generated sentences that also appear in the full text.

## 3. Document structure

Swedish and English, chosen per export. Same two kinds of text as §5.2: fixed blocks (`policy-blocks.ts`, pack
`privacy`) and generated sentences that cite fact ids. No fact → placeholder `[Fyll i: …]` / `[Fill in: …]` + Open item.

| # | Section | Kind | Content and rules |
|---|---|---|---|
| 0 | Header | generated | Controller, site URL, "Senast uppdaterad" = export date, draft label (P0) |
| 1 | Summary | generated | 4–8 sentences: who, which groups of people, what needs consent, where data is stored, how to use rights. Only sentences that also appear below |
| 2 | Who we are | fixed + generated | Controller details; DPO only for `appointed_dpo`, otherwise "contact for data protection questions"; joint controllers only when declared |
| 3 | Groups of people | generated | One subsection per declared or observed group: website visitors, people who fill in forms, customers, newsletter subscribers, other declared groups |
| 3.x | Activity table per group | generated | One row per processing activity: purpose · data · legal basis · retention. Website tracking rows from the inventory (one row per consent category, referring to the cookie policy for cookie details); other rows from the register. A cell without an answer is a placeholder |
| 4 | Where the data comes from | generated | Only for activities with `source ≠ subject` (art. 14): source and data categories. Left out when every activity collects from the subject |
| 5 | Required data | generated | Per form or contract: which fields are required and the consequence of not giving them (13.2 e). Placeholder for every detected form without an answer (`form_registry`) |
| 6 | Profiling and automated decisions | fixed + generated | Profiling block when `ad_personalization` is in the inventory or declared; art. 22 decisions only when declared, otherwise a fixed sentence that none are declared |
| 7 | Recipients | generated | Per vendor: function, role (processor / independent controller) from `Vendor.privacy`; register recipient categories. Heading "Mottagare" / "Recipients", never "Personuppgiftsbiträden" for all |
| 8 | Transfers outside the EU/EEA | generated | Per vendor with a non-EEA storage location: country, basis (DPF / SCC / adequacy) with checked date; else placeholder + Open item. "How to get a copy of the safeguards" from settings |
| 9 | Retention | generated | Per activity from §3.x; cookies → cookie policy; vendor retention per §5.2 section 5 rules |
| 10 | Security | fixed | Short block; no claims about measures CortIQ cannot see. Specific measures only when declared |
| 11 | Your rights | fixed per market | Same rights blocks as the cookie policy (B9, B9a), plus art. 20 portability for consent and contract activities, and withdrawal of consent |
| 12 | Market notices | fixed per market, status-gated | UK GDPR (same elements, ICO); CH revFADP, US-CA notice at collection, BR LGPD, CA-QC Law 25 only from `reviewed_agent` packs and labelled "draft requirement list" until `approved_internal` |
| 13 | Cookies | generated | One paragraph and a link to the cookie policy (or the cookie policy as an annex when the customer chooses one document) |
| 14 | Changes | fixed | How changes are announced |
| 15 | Contact and complaints | fixed + generated | Contact from settings; supervisory authority from establishment (IMY for SE) and art. 77.1 |
| 16 | Version | generated | Draft version, snapshot id, pack versions, catalogue version |
| A | Open items (appendix) | generated | As §5.2 appendix A, plus every catalogue element without text. Group "Frågor till verksamheten" / "Questions for the business" exportable on its own |
| B | Fact basis (appendix) | generated | Per generated sentence: fact ids, label, source, date |
| C | Requirement map (appendix) | generated | Per applicable catalogue element: section it is in, or "placeholder", with the element id. Removed before publishing |

**Never generated:** a legal basis or legitimate interest the customer did not give; a retention value without a fact
or answer; a vendor role or transfer basis without a verified registry value; approval wording; "we do not sell your
data" or other US-law statements without a declared answer and an approved pack; security measures not declared.

## 4. Processing register (declared input)

The §8.5 declared form grows into a short register. It is the customer's own record; CortIQ does not judge it.

```
{ id, group: 'visitors' | 'form_submitters' | 'customers' | 'subscribers' | 'other:<label>',
  purpose: '<customer text>', purposeIds: ['analytics', …],        // optional link to PURPOSES
  dataCategories: ['contact', 'order', …],                          // fixed list + 'other:<label>'
  source: 'subject' | 'other', sourceDetail?: '<text>',              // art. 14
  legalBasis: '6.1.a' | '6.1.b' | '6.1.c' | '6.1.e' | '6.1.f' | null,
  legitimateInterest?: '<customer text>',                            // required when 6.1.f
  retention: '<customer text>' | null,
  recipients: [{ vendorId? , category, role? }],
  requiredFields?: { formId, fields, consequence },                  // art. 13.2 e
  systems?: ['hubspot', …] }                                         // links to vendor registry
```

- Stored as `customer_declared` facts in `privacy_facts`, one per field, so the fact basis can cite each answer.
- Prefill only from observations, and only as a suggestion the customer confirms: a detected HubSpot form → a
  `form_submitters` activity with HubSpot as recipient; a newsletter form → `subscribers`. Legal basis and retention are
  never prefilled.
- Free-text answers are shown in the draft as the customer wrote them, inside the generated sentence frame, and are
  labelled declared in the fact basis. The AC18 approval-wording guard runs on them too and flags hits as an Open item.
- Comparison with observations: an observed vendor no activity names as recipient → Open item; a declared system
  never observed → "declared, not observed" (not an error; many systems are server-side).

## 5. Requirement coverage and self-check

- The catalogue (§7.6) selects the applicable elements from markets, groups and `source`. The builder must place every
  applicable element: text, placeholder, or `not_applicable` with the fact cited.
- **Self-check before export:** the draft runs through the policy comparison (§5.4, all three levels) as if it were the
  site's privacy policy. Every applicable element must be "element found" or a listed placeholder; every observed
  vendor must be "mentioned"; no factual inconsistency. A failure blocks the export and is a bug.
- The requirement map (appendix C) is the self-check result, readable by the lawyer.

## 6. Fixed blocks

Wording in a separate doc (`2026-12-xx-privacy-policy-blocks.md`) with sv + en and a jurist-agent review, same rules
as the cookie policy blocks. Block ids:

| Id | Condition |
|---|---|
| P0 `header.draft_label` | always |
| P1 `who_we_are` | always |
| P1a `dpo` / P1b `privacy_contact` | by declared kind; neither → placeholder |
| P1c `joint_controllers` | declared joint controllership |
| P2 `groups.intro` | always |
| P3 `legal_basis.consent` / `.contract` / `.legal_obligation` / `.legitimate_interest` | one sentence frame per basis used |
| P4 `sources.other` | an activity with `source = other` |
| P5 `required_data` | a form or contract with required fields |
| P6 `profiling` (reuses B9a) / P6a `no_automated_decisions_declared` | as §3 row 6 |
| P7 `recipients.intro` | always |
| P8 `transfers.intro` / P8a `transfers.copy` | a non-EEA storage location |
| P9 `security` | always |
| P10 `rights.eu` (reuses B9) / P10a `portability` / P10b `withdraw_consent` | eu market; portability for 6.1 a/b; withdraw for 6.1 a |
| P11 `rights.uk` | uk market |
| P12 `changes` | always |
| P13 `complaint` | always, authority from establishment |

Reuse is literal: a block shared with the cookie policy has one entry in `policy-blocks.ts` and one review.

## 7. Customer configuration (additions to §10)

| Setting | Stored in |
|---|---|
| Processing register | `privacy_facts` (`customer_declared`) |
| Groups covered; "limited to the website" statement on/off | `privacy_intel_settings.privacy_policy` |
| One document or separate cookie policy | `privacy_intel_settings.privacy_policy` |
| How to get a copy of transfer safeguards (email or URL) | `privacy_intel_settings.controller` |

## 8. Boundaries

- Export only, never in share links (same as AC14).
- Register answers are the customer's data: RLS through `sites`, never in stats, never sent to an AI model. No AI
  writes or rewrites any sentence in the MVP of this builder.
- No new collection. Forms are known from `form_registry` and the browser test; form content is never read.
- CortIQ's role for the register and the draft (processor or own service to the customer) follows the answer to L4.

## 9. Lawyer questions

| # | Question | Priority |
|---|---|---|
| L14 | Review of the privacy policy blocks P0–P13 (sv + en) and the sentence frames for each legal basis | High |
| L15 | May CortIQ offer a generated policy draft at all without it counting as legal advice, and which disclaimer and terms (ToS, DPA) does that need? Liability if a customer publishes the draft unedited | High |
| L16 | Language versions: may a draft say one version prevails, and what applies to Swedish consumers (art. 12)? | Medium |
| L17 | Should the draft carry the customer's legitimate-interest text as written, or only a reference to its own assessment? | Medium |
| L18 | Is "limited to what was declared" a sound way to scope the draft, or does a partial policy create risk of its own? | Medium |

## 10. Acceptance criteria

31. **AC31 Coverage.** On fixtures (EU-only site; EU + UK site; site with an art. 14 source), every applicable catalogue
    element is placed as text, placeholder or `not_applicable` with a cited fact; appendix C lists all of them.
32. **AC32 No defaults.** A register without legal bases or retention yields placeholders for every such cell and no
    `6.1.f`, retention number or transfer basis anywhere in the text (string test, sv + en).
33. **AC33 Self-check.** The exported draft, compared as the site's privacy policy (§5.4), has no "element not found"
    outside listed placeholders, no unmentioned observed vendor and no inconsistency. A planted mismatch blocks export.
34. **AC34 Vendor facts.** A vendor with a run location in the EEA and storage in the US is listed under transfers;
    a vendor without a verified transfer basis gets a placeholder and a high-priority Open item.
35. **AC35 Guards.** AC18 approval-wording guard and the "no consent needed" guard pass on every block, generated
    sentence and free-text answer, in sv and en.

## 11. Delivery

After PR 5 of the Privacy Intelligence plan (cookie policy draft) and its production gate.

| PR | Content |
|---|---|
| 7 — register | Register form and facts (§4), prefill suggestions, observed-vs-declared comparison |
| 8 — blocks | `privacy` block pack sv + en at `reviewed_agent`, catalogue at `reviewed_agent` for eu + uk |
| 9 — builder | Generator, appendices A–C, self-check, export (sv/en, docx + PDF via the existing export path) |

**Gate:** no customer export until P-blocks and the eu/uk catalogue are `approved_internal`, L14 and L15 are answered by
a human lawyer, and AC31–AC35 pass. Until then the builder runs only on our own sites, and its first output is compared
with CortIQ's own reviewed policy as a check.
