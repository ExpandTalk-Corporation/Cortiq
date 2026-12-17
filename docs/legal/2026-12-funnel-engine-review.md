# Funnel engine — legal text review

- **Date:** 17 December 2026
- **Reviewer:** jurist agent (checked the texts against the code: `20261231200028_session_events.sql`, retention
  `20261231200030`, erasure `20261231200033`, runbook `docs/runbooks/funnel-engine.md`). GDPR articles were cited from
  the agent's own knowledge, not checked against EUR-Lex in this session.
- **Texts reviewed:** Privacy policy (en `src/content/privacy.ts`, sv `src/content/privacy-sv.ts`, visitor analytics list
  and retention table), DPA 1.9 (`DPA.md`, data categories row and "Changes in 1.9"), customer template `GDPR.md`.

## Findings

1. **DPA, "visits kept in memory only are not included" was wrong.** `record_session_event` stores events for
   page-scope visits too and records the scope; only the reports leave them out. Read as a data category, the sentence
   understated the processing.
2. **DPA, masking was overstated.** Product and form identifiers are masked only when they look like an email address;
   price, quantity and value are never masked. "Values that look like … identifiers masked" was broader than the code.
3. **DPA, the non-materiality reason was too strong.** "No new category of personal data is collected" does not hold
   for event properties: free values the Customer chooses, not stored before. The conclusion holds, the reason needed
   rewording.
4. **Privacy policy (en/sv) did not mention event properties** (art. 12–13 transparency), and the retention table did
   not name funnel steps.
5. **GDPR.md "of a funnel you set up"** suggested storage depends on a configured funnel; rows are written for every
   consented visit. It also said nothing about properties or page-scope visits.
6. **Accurate as written:** "Reports count visits, not people", the analytics-consent gate, the Customer's Off,
   retention per site and erasure. The texts do not promise anonymity, which is correct: rows link to the session and,
   in full mode, to the visitor profile.

## Materiality under Terms of Service section 12

Section 12 does not define "material" (material = 30 days' notice by email; other changes apply on publication).
Assessment: **not material, low to medium risk** — purpose (a), consent, retention and Off are unchanged; the automatic
part restructures data already processed; event properties depend on the Customer's own instruction. The risk is not
zero: unlike 1.7 and 1.8, storage in `session_events` starts for every existing customer without action from them
(art. 28(3)(a), documented instructions). Recommendation: a short courtesy email or changelog note on release, even
though the 30-day period does not apply. No lawyer needed for this point.

## Changes applied

- `DPA.md` data categories row: event name, time, path without query, up to 1 kB of flat properties the Customer sends;
  email-, identifier- and token-like values masked, product and form identifiers only when they look like an email
  address; click IDs, email addresses, phone numbers and transaction, order, user or visitor IDs never stored.
- `DPA.md` "Changes in 1.9": in-memory visits are stored but left out of funnel reports; the Customer can turn the
  purpose off; non-materiality reason reworded (event name, path and time already processed under purpose (a);
  properties only on the Customer's documented instruction).
- `src/content/privacy.ts` / `privacy-sv.ts`: funnel item names what is stored and the masking; "funnel steps" /
  "trattsteg" added to the visitor analytics retention row.
- `GDPR.md`: stored for every consented visit, what is stored, in-memory visits left out of reports, retention and
  erasure.
- Release note: courtesy changelog entry / email to existing customers at release (runbook release step).
